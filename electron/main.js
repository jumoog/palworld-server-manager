// electron/main.js
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu, Tray, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn } = require("child_process");
const http = require("http");

const isDev = process.env.NODE_ENV === "development";
const PORT = 4317;
let mainWindow = null;
let nextProc = null;
let serverReady = false;
let tray = null;

// Set the moment a real quit is requested (tray Quit, or before-quit) so the window's
// close handler knows to actually close instead of hiding to the tray.
let quitting = false;

// True when the app was launched at login rather than opened by hand — used to start
// straight to the tray without a window (feature: autostart to tray). Set in main().
let launchedHidden = false;

// ---------------------------------------------------------------------------
// PORTABLE MODE — keep everything next to the .exe, leaving no trace elsewhere.
// electron-builder's portable target sets PORTABLE_EXECUTABLE_DIR to the folder
// the portable .exe was launched from. When present, relocate Electron's whole
// userData tree (our SQLite DB, backups, SteamCMD, logs — plus Chromium's cache)
// into a "PSM-Data" folder beside the .exe, so the app is fully self-contained.
// The installed (NSIS) build has no such env var and keeps using %APPDATA%.
// This must run before app is ready and before anything reads a user path.
// ---------------------------------------------------------------------------
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  const portableData = path.join(process.env.PORTABLE_EXECUTABLE_DIR, "PSM-Data");
  try { fs.mkdirSync(portableData, { recursive: true }); } catch {}
  try { app.setPath("userData", portableData); } catch {}
}

// ---------------------------------------------------------------------------
// SERVICE CLI — must run BEFORE the single-instance lock below. These flags are
// a one-shot command, not an app launch: if they went through the lock, running
// one while the app is open would merely focus the existing window and exit.
//
// The real work lives in the PowerShell scripts, which this only launches
// elevated. electron-builder produces a GUI-subsystem binary, so anything we
// printed here would go nowhere — a console window with real output and exit
// codes is the whole point.
// ---------------------------------------------------------------------------
const SERVICE_FLAGS = ["--install-service", "--uninstall-service", "--service-status"];
const serviceFlag = process.argv.find((a) => SERVICE_FLAGS.includes(a));

if (serviceFlag) {
  app.whenReady().then(() => runServiceCommand(serviceFlag));
} else {
  // -------------------------------------------------------------------------
  // SINGLE INSTANCE LOCK — prevents the "infinite windows" cascade.
  // If a second copy launches, focus the existing window instead of spawning one.
  // -------------------------------------------------------------------------
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on("second-instance", () => {
      // A second launch (e.g. clicking the shortcut again) reveals the running app,
      // creating the window if it started to the tray.
      showWindow();
    });
    main();
  }
}

function dataDir() {
  return app.getPath("userData");
}

function resourcePath() {
  // In a packaged app, the standalone server lives under resources/app.
  return path.join(process.resourcesPath, "app");
}

function logToFile(msg) {
  try {
    fs.appendFileSync(path.join(dataDir(), "launcher.log"), `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}

// ---------------------------------------------------------------------------
// WINDOWS SERVICE INTEGRATION
//
// When the manager is installed as a service (resources/service/), a LocalSystem
// process already runs the Next server against C:\ProgramData and keeps the game
// servers alive with nobody logged in. This app then becomes a front-end for it:
// it attaches to the running server instead of starting a second one.
//
// That is not a nicety. Two processes on one registry.sqlite corrupt the WASM
// backend's lock (lib/sqlite.js clearStaleLock removes the lock directory on
// every open), and a second server would read %APPDATA% — a different, empty
// world registry that looks exactly like data loss to the user.
//
// Install-Service.ps1 writes the marker; Uninstall-Service.ps1 removes it.
// ---------------------------------------------------------------------------
function serviceMarkerPath() {
  return path.join(process.env.ProgramData || "C:\\ProgramData", "palworld-server-manager", "service.json");
}

function readServiceMarker() {
  if (process.platform !== "win32") return null;
  try {
    const m = JSON.parse(fs.readFileSync(serviceMarkerPath(), "utf8"));
    return m && m.installed ? m : null;
  } catch {
    return null;
  }
}

// True when this launch is talking to a server it did not start (the service, or
// another copy of the app). Set by startNextServer().
let attachedToRunningServer = false;

// Hand a service flag to the matching PowerShell script, elevated. We only launch
// it — UAC consent and all output belong to that console window, not to us.
function runServiceCommand(flag) {
  const dir = path.join(process.resourcesPath, "service");
  if (flag === "--service-status") {
    const marker = readServiceMarker();
    dialog.showMessageBoxSync({
      type: marker ? "info" : "warning",
      title: "Palworld Server Manager service",
      message: marker ? "The Windows service is installed." : "The Windows service is not installed.",
      detail: marker
        ? `Install directory: ${marker.installDir}\nPort: ${marker.port}\nVersion: ${marker.version}\n\n` +
          `Run "sc query PalworldServerManager" to see whether it is currently running.`
        : `Install it by running, as an administrator:\n${path.join(dir, "Install-Service.ps1")}`,
    });
    app.exit(0);
    return;
  }

  const script = flag === "--install-service" ? "Install-Service.ps1" : "Uninstall-Service.ps1";
  const scriptPath = path.join(dir, script);
  if (!fs.existsSync(scriptPath)) {
    dialog.showErrorBox("Service scripts missing", `Could not find ${scriptPath}. This build was packaged without the Windows service files.`);
    app.exit(1);
    return;
  }

  const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-File", scriptPath];
  if (flag === "--install-service") {
    // Pass this user's APPDATA explicitly — after elevation it would resolve to
    // the elevating account, and the data migration would find nothing.
    args.push("-SourceDataDir", path.join(app.getPath("appData"), "palworld-server-manager"));
  }
  const inner = args.map((a) => `'${String(a).replace(/'/g, "''")}'`).join(",");

  try {
    spawn("powershell.exe", [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
      `Start-Process powershell -Verb RunAs -ArgumentList ${inner}`,
    ], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch (e) {
    dialog.showErrorBox("Could not elevate", `Failed to launch the elevated installer: ${e.message}`);
    app.exit(1);
    return;
  }
  app.exit(0);
}

// ---------------------------------------------------------------------------
// LAUNCH ON STARTUP — on by default, both for a fresh install and for anyone
// upgrading from a version that predates this setting (no persisted choice
// yet reads as "on"). Once the user picks a value in Settings it's persisted
// here and sticks across restarts and future updates.
//
// Windows uses Electron's own Run-key API. Linux has no Electron equivalent,
// so we manage a .desktop file under ~/.config/autostart ourselves. (No macOS
// build is shipped, so it's left untouched with a best-effort fallback.)
// ---------------------------------------------------------------------------
const LINUX_AUTOSTART_FILE = path.join(os.homedir(), ".config", "autostart", "com.palworld.servermanager.desktop");

function autostartConfigPath() {
  return path.join(dataDir(), "autostart.json");
}

function readAutostartPref() {
  try {
    const v = JSON.parse(fs.readFileSync(autostartConfigPath(), "utf8")).enabled;
    return typeof v === "boolean" ? v : null;
  } catch {
    return null; // never chosen yet
  }
}

function writeAutostartPref(enabled) {
  try { fs.writeFileSync(autostartConfigPath(), JSON.stringify({ enabled })); } catch (e) { logToFile(`Failed to persist autostart pref: ${e.message}`); }
}

function applyAutostart(enabled) {
  if (process.platform === "linux") {
    try {
      if (enabled) {
        fs.mkdirSync(path.dirname(LINUX_AUTOSTART_FILE), { recursive: true });
        // Prefer the original AppImage path (electron-builder sets $APPIMAGE at
        // launch) over process.execPath, which for an AppImage points at the
        // extracted runtime binary rather than the file the user actually has.
        const exe = process.env.APPIMAGE || process.execPath;
        // --hidden makes the login launch start straight to the tray (no window). A
        // manual launch from the menu carries no such flag, so it opens normally.
        const entry = [
          "[Desktop Entry]",
          "Type=Application",
          "Name=Palworld Server Manager",
          `Exec="${exe}" --hidden`,
          "X-GNOME-Autostart-enabled=true",
          "",
        ].join("\n");
        fs.writeFileSync(LINUX_AUTOSTART_FILE, entry);
      } else {
        fs.rmSync(LINUX_AUTOSTART_FILE, { force: true });
      }
    } catch (e) { logToFile(`Linux autostart update failed: ${e.message}`); }
    return;
  }
  // Windows (and, best-effort, any other platform): Electron owns this natively.
  // args:["--hidden"] so the login launch starts to the tray; openAsHidden covers the
  // platforms that honour it. A hand-launched copy gets neither and opens a window.
  try { app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: enabled, args: ["--hidden"] }); } catch (e) { logToFile(`setLoginItemSettings failed: ${e.message}`); }
}

function initAutostart({ serviceActive = false } = {}) {
  let enabled = readAutostartPref();
  if (enabled === null) {
    enabled = true; // fresh install, or an upgrade that predates this setting
    writeAutostartPref(enabled);
  }
  // With the Windows service installed the worlds are already running before
  // anyone signs in, so a login item would only add a redundant process. Suppress
  // it at runtime WITHOUT touching the stored preference, so uninstalling the
  // service restores whatever the user actually chose.
  applyAutostart(serviceActive ? false : enabled);
}

// ---------------------------------------------------------------------------
// CLOSE TO TRAY — when on (the default), the window's close button hides the app
// to the system tray instead of quitting, so servers keep running in the
// background. Off makes the close button quit as before. Persisted next to the
// other launcher prefs so it survives updates.
// ---------------------------------------------------------------------------
function closeToTrayConfigPath() {
  return path.join(dataDir(), "closetotray.json");
}
function readCloseToTrayPref() {
  try {
    const v = JSON.parse(fs.readFileSync(closeToTrayConfigPath(), "utf8")).enabled;
    return typeof v === "boolean" ? v : true;
  } catch {
    return true; // default on
  }
}
function writeCloseToTrayPref(enabled) {
  try { fs.writeFileSync(closeToTrayConfigPath(), JSON.stringify({ enabled: !!enabled })); }
  catch (e) { logToFile(`Failed to persist close-to-tray pref: ${e.message}`); }
}

// ---------------------------------------------------------------------------
// SYSTEM TRAY — a persistent icon whose menu opens the app, jumps straight to a
// specific world, or quits. On Linux tray support depends on a StatusNotifier
// host (libappindicator); if creating it throws, we swallow it and carry on
// without a tray rather than failing to launch.
// ---------------------------------------------------------------------------
function trayIconPath() {
  const base = isDev
    ? path.join(__dirname, "..", "public")
    : path.join(process.resourcesPath, "app", "public");
  // .ico carries the multiple sizes Windows' tray wants; PNG elsewhere.
  return path.join(base, process.platform === "win32" ? "icon.ico" : "icon.png");
}

// Pull the world list from the local server for the tray menu. DB-only endpoint, so
// it's cheap to call on every menu refresh. Never rejects — a failure yields [].
function fetchWorlds() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/api/tray`, (res) => {
      let data = "";
      res.on("data", (d) => (data += d));
      res.on("end", () => {
        try { const j = JSON.parse(data); resolve(Array.isArray(j.worlds) ? j.worlds : []); }
        catch { resolve([]); }
      });
    });
    req.on("error", () => resolve([]));
    req.setTimeout(1500, () => { req.destroy(); resolve([]); });
  });
}

// Show the main window (creating it if the app started to the tray), optionally
// navigating to a specific world first.
function showWindow(worldId) {
  if (!serverReady) return;
  if (!mainWindow) createWindow();
  const win = mainWindow;
  if (!win) return;
  const go = () => {
    if (worldId) {
      const base = isDev ? process.env.ELECTRON_START_URL : `http://127.0.0.1:${PORT}`;
      win.loadURL(`${base}/worlds/${encodeURIComponent(worldId)}`);
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  // A window created just now isn't ready to navigate yet; wait for first paint.
  if (win.webContents.isLoading() && worldId) win.webContents.once("did-finish-load", go);
  else go();
}

async function refreshTrayMenu() {
  if (!tray) return;
  const worlds = await fetchWorlds();
  const worldItems = worlds.length
    ? worlds.map((w) => ({
        label: `${w.running ? "● " : "○ "}${w.display_name}`,
        click: () => showWindow(w.world_id),
      }))
    : [{ label: "No worlds yet", enabled: false }];

  const menu = Menu.buildFromTemplate([
    { label: "Open Palworld Server Manager", click: () => showWindow() },
    { type: "separator" },
    { label: "Worlds", enabled: false },
    ...worldItems,
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  if (tray) return true;
  try {
    let img = nativeImage.createFromPath(trayIconPath());
    if (img.isEmpty()) img = nativeImage.createEmpty();
    tray = new Tray(img);
    tray.setToolTip("Palworld Server Manager");
    // Left-click opens the app (Windows/Linux convention); the menu is right-click.
    tray.on("click", () => showWindow());
    refreshTrayMenu();
    // Keep the world list (names, running dots) current without the window open.
    setInterval(() => { refreshTrayMenu().catch(() => {}); }, 20000);
    return true;
  } catch (e) {
    logToFile(`Tray unavailable: ${e.message}`);
    tray = null;
    return false;
  }
}

// Returns "handled" when it has already put an error window on screen and main()
// should stop; anything else means carry on and wait for the server. (Callers must
// not infer this from nextProc being null — a missing server.js also leaves it
// null, and that case still wants the generic timeout error below.)
async function startNextServer() {
  if (isDev) return "dev"; // dev uses `next dev` started by the npm script

  // Something is already serving on our port — the Windows service, most likely.
  // Attach to it rather than starting a rival server on the same database.
  // nextProc stays null, which is what keeps the quit handlers below from
  // killing a server we don't own.
  if (await pingServer(`http://127.0.0.1:${PORT}`)) {
    attachedToRunningServer = true;
    logToFile(`Attached to an existing server on :${PORT} (Windows service or another instance)`);
    return "attached";
  }

  // The service is registered but isn't answering. Starting our own server here
  // would silently fall back to %APPDATA% and show an empty world list, which
  // reads as "all my worlds are gone". Say what's actually wrong instead.
  const marker = readServiceMarker();
  if (marker) {
    logToFile("Service marker present but nothing is listening — refusing to start a second server");
    showErrorWindow(
      "The Palworld Server Manager service is installed, but it isn't running.<br><br>" +
      "Start it from <b>services.msc</b>, or run <code>sc start PalworldServerManager</code> " +
      "in an administrator terminal.<br><br>" +
      "This window will not start a second copy of the server, because it would use a " +
      "different data folder and appear to have lost your worlds."
    );
    return "handled";
  }

  const base = resourcePath();
  const serverPath = path.join(base, "server.js");

  if (!fs.existsSync(serverPath)) {
    logToFile(`server.js NOT FOUND at ${serverPath}`);
    return;
  }

  const env = {
    ...process.env,
    PORT: String(PORT),
    HOSTNAME: "127.0.0.1",
    NODE_ENV: "production",
    PALWORLD_MANAGER_DATA_DIR: dataDir(),
    // Expose the installed app version to the server so the UI can check for updates.
    PALWORLD_APP_VERSION: app.getVersion(),
    // CRITICAL: make the Electron binary behave as plain Node for this child,
    // so it can run the Next standalone server.js.
    ELECTRON_RUN_AS_NODE: "1",
    // Use the pure-WASM SQLite backend, which needs no experimental flag and no
    // specific Node/Electron version — this is what makes the packaged app start
    // reliably regardless of the Electron-bundled Node version.
    PALWORLD_SQLITE_BACKEND: "wasm",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --no-warnings`.trim(),
  };

  nextProc = spawn(process.execPath, [serverPath], {
    env,
    cwd: base,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  nextProc.stdout.on("data", (d) => logToFile(`[next] ${d.toString().trim()}`));
  nextProc.stderr.on("data", (d) => logToFile(`[next:err] ${d.toString().trim()}`));
  nextProc.on("error", (e) => logToFile(`Next server spawn error: ${e.message}`));
  nextProc.on("exit", (code) => logToFile(`Next server exited: ${code}`));
}

function pingServer(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.destroy(); resolve(true); });
    req.on("error", () => resolve(false));
    req.setTimeout(1000, () => { req.destroy(); resolve(false); });
  });
}

async function waitForServer(url, maxMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await pingServer(url)) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function createWindow() {
  if (mainWindow) { mainWindow.focus(); return; } // never create a second window

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 940,
    minHeight: 640,
    backgroundColor: "#1e1f22",
    title: "Palworld Server Manager",
    autoHideMenuBar: true,   // hide File/Edit/View menu bar (Discord-like)
    icon: isDev
      ? path.join(__dirname, "..", "public", process.platform === "win32" ? "icon.ico" : "icon.png")
      : path.join(process.resourcesPath, "app", "public", process.platform === "win32" ? "icon.ico" : "icon.png"),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Remove the application menu entirely (no File/Edit/Window bar).
  Menu.setApplicationMenu(null);
  mainWindow.setMenuBarVisibility(false);

  const url = isDev ? process.env.ELECTRON_START_URL : `http://127.0.0.1:${PORT}`;
  mainWindow.loadURL(url);

  // Don't auto-show when we launched straight to the tray — the window is built so a
  // tray click has something to reveal, but it stays hidden until asked for.
  mainWindow.once("ready-to-show", () => { if (!launchedHidden) mainWindow.show(); });

  // Close-to-tray: unless a real quit is underway (or the pref is off, or there's no
  // tray to hide into), the close button hides the window and leaves the app running.
  mainWindow.on("close", (e) => {
    if (!quitting && tray && readCloseToTrayPref()) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on("closed", () => (mainWindow = null));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
}

function showErrorWindow(message) {
  if (mainWindow) return;
  mainWindow = new BrowserWindow({
    width: 720, height: 420, backgroundColor: "#1e1f22",
    autoHideMenuBar: true, title: "Palworld Server Manager",
  });
  Menu.setApplicationMenu(null);
  const html = `<!doctype html><html><body style="font-family:Segoe UI,system-ui,sans-serif;background:#1e1f22;color:#f2f3f5;padding:40px;line-height:1.6">
    <h2 style="color:#f2a53c">The manager couldn't start its local server</h2>
    <p>${message}</p>
    <p style="color:#949ba4;font-size:13px">A log was written to:<br><code>${path.join(dataDir(), "launcher.log")}</code></p>
    </body></html>`;
  mainWindow.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  mainWindow.on("closed", () => (mainWindow = null));
}

function main() {
  app.whenReady().then(async () => {
    // Ensures Windows uses our icon (not the default Electron one) in the taskbar.
    if (process.platform === "win32") app.setAppUserModelId("com.palworld.servermanager");

    // Did we launch at login (autostart-to-tray) rather than by hand? The .desktop /
    // login-item pass --hidden; Windows also reports it via getLoginItemSettings.
    launchedHidden = process.argv.includes("--hidden");
    try {
      const li = app.getLoginItemSettings();
      if (li.wasOpenedAtLogin || li.wasOpenedAsHidden) launchedHidden = true;
    } catch {}

    const startResult = await startNextServer();

    // After startNextServer, so we know whether a service is in play. When one is,
    // launching this app at every sign-in is pointless — the worlds are already up.
    //
    // Keyed on the marker ALONE, not on attachedToRunningServer: that flag is set
    // by a bare ping, so anything at all answering on :4317 (a stray `next start`,
    // an unrelated app) would otherwise be read as "a service is installed" and
    // silently tear down the user's real autostart entry.
    initAutostart({ serviceActive: !!readServiceMarker() });

    // The "service installed but stopped" case already has its own error window.
    if (startResult === "handled") return;

    const url = isDev ? process.env.ELECTRON_START_URL : `http://127.0.0.1:${PORT}`;
    serverReady = await waitForServer(url);

    if (!serverReady) {
      // A broken server is worth surfacing even on a hidden launch — otherwise the app
      // is silently dead in the tray.
      showErrorWindow("The bundled web server did not respond within 60 seconds. This usually means a file is missing from the install or a security tool blocked it.");
      return;
    }

    const hasTray = createTray();
    // Show a window on a normal launch. On a hidden (login) launch, stay in the tray —
    // but only if we actually have a tray to live in; without one, fall back to showing
    // the window so the app is never both invisible and unreachable.
    if (!launchedHidden || !hasTray) createWindow();

    // On macOS, re-create the window when the dock icon is clicked — but ONLY
    // if there truly is no window AND the server is up. This is the guarded
    // version that prevents the infinite-window cascade.
    app.on("activate", () => {
      if (!mainWindow && serverReady) createWindow();
    });
  });

  // NOTE for both handlers below: the `if (nextProc)` guard is load-bearing, not
  // just defensive. When this app attached to a Windows service (see
  // startNextServer), nextProc is null because we never spawned anything — and
  // that is precisely what stops "quit the window" from taking down a service that
  // is running other people's game servers. Do not "simplify" these into an
  // unconditional kill or a ping-and-kill.
  app.on("window-all-closed", () => {
    // With close-to-tray on, the window hides rather than closes, so this never fires
    // and the app keeps running in the tray. It only fires when the window genuinely
    // closes (close-to-tray off, or no tray) — which is a real quit.
    if (nextProc) { try { nextProc.kill(); } catch {} }
    app.quit();
  });

  app.on("before-quit", () => {
    quitting = true;
    if (tray) { try { tray.destroy(); } catch {} tray = null; }
    if (nextProc) { try { nextProc.kill(); } catch {} }
  });
}

// ---- Native IPC: folder picker + file picker for the renderer ----
ipcMain.handle("pick-directory", async () => {
  const res = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle("pick-zip", async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile"],
    filters: [{ name: "Zip archives", extensions: ["zip"] }],
  });
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle("get-theme", () => (nativeTheme.shouldUseDarkColors ? "dark" : "light"));
ipcMain.handle("get-system-locale", () => app.getLocale() || "en");
ipcMain.handle("open-path", (_e, p) => shell.openPath(p));
ipcMain.handle("get-auto-launch", () => {
  const v = readAutostartPref();
  return v === null ? true : v;
});
ipcMain.handle("set-auto-launch", (_e, enabled) => {
  writeAutostartPref(!!enabled);
  applyAutostart(!!enabled);
  return !!enabled;
});
ipcMain.handle("get-close-to-tray", () => readCloseToTrayPref());
ipcMain.handle("set-close-to-tray", (_e, enabled) => {
  writeCloseToTrayPref(!!enabled);
  return !!enabled;
});
