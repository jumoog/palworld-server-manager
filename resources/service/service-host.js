// resources/service/service-host.js
// ---------------------------------------------------------------------------
// HEADLESS ENTRY POINT — the Windows service runs this instead of Electron.
//
// WinSW invokes it as:
//   "<install>\Palworld Server Manager.exe" "<install>\resources\service\service-host.js"
// with ELECTRON_RUN_AS_NODE=1, which makes the Electron binary behave as plain
// Node (the same trick electron/main.js uses to run the Next server as a child).
//
// It loads the Next standalone server IN-PROCESS rather than spawning it. That's
// deliberate, and load-bearing:
//
//   * lib/ is webpack-bundled into Next's server chunks — it is not loose source
//     under resources/app. Nothing outside this process can reach boot(),
//     __PAL_BOOTED or the shutdown hook. Sharing a process means sharing
//     globalThis, which is the only channel we have.
//   * On Windows child.kill("SIGTERM") is TerminateProcess — no signal is
//     delivered — so a child could never be asked to shut down gracefully.
//   * One process means one SQLite handle and one lock directory. See
//     lib/sqlite.js clearStaleLock(): a second opener destroys the live lock.
//
// Run it by hand to test without registering a service:
//   $env:ELECTRON_RUN_AS_NODE=1
//   & "<install>\Palworld Server Manager.exe" "<install>\resources\service\service-host.js"
// ---------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");

// resources/app in a packaged install. PSM_APP_DIR points it at ./dist-standalone
// so the host can be exercised from a source checkout without packaging first.
const APP_DIR = process.env.PSM_APP_DIR
  ? path.resolve(process.env.PSM_APP_DIR)
  : path.join(__dirname, "..", "app");
const DATA_DIR = process.env.PALWORLD_MANAGER_DATA_DIR
  || path.join(process.env.ProgramData || "C:\\ProgramData", "palworld-server-manager");
const PORT = Number(process.env.PORT) || 4317;

function log(msg) {
  // stdout is captured by WinSW into logs/service/psm-service.out.log.
  console.log(`[${new Date().toISOString()}] [service] ${msg}`);
}

// Version normally comes from Electron's app.getVersion(); with no Electron app
// object we read the stamp scripts/prepare-standalone.js writes at build time.
// lib/appversion.js prefers this env var and its package.json fallback resolves
// relative to cwd, which won't find anything useful here.
function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(APP_DIR, "app-version.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

// ---------------------------------------------------------------------------
// Environment parity with electron/main.js startNextServer(). Set BEFORE the
// server is required — Next reads PORT/HOSTNAME at module load, and lib/paths.js
// resolves the data dir on first use.
// ---------------------------------------------------------------------------
process.env.PORT = String(PORT);
process.env.HOSTNAME = "127.0.0.1";        // loopback only; the app has no login screen
process.env.NODE_ENV = "production";
process.env.PALWORLD_MANAGER_DATA_DIR = DATA_DIR;
process.env.PALWORLD_APP_VERSION = readVersion();
process.env.PALWORLD_SQLITE_BACKEND = "wasm";
process.env.PSM_SERVICE = "1";             // "we're in session 0" — see lib/trash.js
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ""} --no-warnings`.trim();

// Tell lib/db.js not to process.exit(0) out from under us on a signal: stopping
// the worlds is async and we own the exit.
globalThis.__PAL_SHUTDOWN_OWNER = true;

fs.mkdirSync(DATA_DIR, { recursive: true });
process.chdir(APP_DIR);

log(`starting v${process.env.PALWORLD_APP_VERSION} — data: ${DATA_DIR}, port: ${PORT}`);
require(path.join(APP_DIR, "server.js")); // begins listening on require

// ---------------------------------------------------------------------------
// Small HTTP helpers (no fetch dependency — this must run on whatever Node the
// Electron binary carries).
// ---------------------------------------------------------------------------
function get(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => { req.destroy(new Error("timeout")); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForListen(url, maxMs) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const ok = await get(url, 1500).then((c) => c > 0).catch(() => false);
    if (ok) return true;
    await sleep(400);
  }
  return false;
}

// ---------------------------------------------------------------------------
// CONTROL SERVER — how `sc stop` reaches us (see service-stop.js).
//
// It is deliberately NOT a Next API route. The app ships no authentication, so
// an unauthenticated /api/service/shutdown on the shared port would let any page
// in any browser on this machine stop the game servers. Instead: an ephemeral
// port, a random token, and a handshake file only SYSTEM and Administrators can
// read (the install script ACLs the data dir).
// ---------------------------------------------------------------------------
const CONTROL_FILE = path.join(DATA_DIR, "service-control.json");
let controlServer = null;

function startControlServer() {
  const token = crypto.randomBytes(32).toString("hex");
  controlServer = http.createServer((req, res) => {
    const ok = req.method === "POST"
      && req.url === "/stop"
      && typeof req.headers["x-psm-token"] === "string"
      && req.headers["x-psm-token"].length === token.length
      && crypto.timingSafeEqual(Buffer.from(req.headers["x-psm-token"]), Buffer.from(token));
    if (!ok) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    log("stop requested via control server");
    gracefulExit();
  });
  controlServer.listen(0, "127.0.0.1", () => {
    const { port } = controlServer.address();
    fs.writeFileSync(CONTROL_FILE, JSON.stringify({ pid: process.pid, port, token }));
    log(`control server on 127.0.0.1:${port}`);
  });
  controlServer.on("error", (e) => log(`control server error: ${e.message}`));
}

let exiting = false;
async function gracefulExit(code = 0) {
  if (exiting) return;
  exiting = true;
  try { if (controlServer) controlServer.close(); } catch {}
  try { fs.rmSync(CONTROL_FILE, { force: true }); } catch {}

  const hook = globalThis.__PAL_SHUTDOWN; // published by lib/bootstrap.js boot()
  if (typeof hook === "function") {
    try { await hook(); }
    catch (e) { log(`shutdown hook failed: ${e && e.message}`); }
  } else {
    log("no shutdown hook (never booted) — exiting without stopping worlds");
  }
  // Give stdout a tick to flush into WinSW's log before the process disappears.
  setTimeout(() => process.exit(code), 250);
}

// Backup path for a console run (Ctrl+C) and for any WinSW build that does manage
// to deliver a signal. The primary path is the control server above.
function installSignalHandlers() {
  for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) {
    try { process.on(sig, () => { log(`${sig} received`); gracefulExit(); }); } catch {}
  }
}

async function main() {
  // FIRST, before any await. lib/db.js registers its own SIGINT/SIGTERM listeners
  // as soon as a request loads it, and those return early because we set
  // __PAL_SHUTDOWN_OWNER — and a registered listener suppresses Node's default
  // terminate-on-signal. Installing ours late would leave a window (up to the full
  // boot-retry loop) in which Ctrl+C does nothing at all.
  installSignalHandlers();

  if (!await waitForListen(`http://127.0.0.1:${PORT}/api/tray`, 120000)) {
    throw new Error("the bundled web server never started listening");
  }
  log("web server listening");

  // boot() — the scheduler, crash guardian, metrics sampler, presence poller and
  // per-world autostart — only runs inside an API route handler. With no browser
  // open, nothing would ever start it. /api/tray is DB-only and does NOT boot, so
  // we hit /api/worlds, which does. boot() deliberately leaves __PAL_BOOTED unset
  // when the registry read fails (e.g. a transiently locked DB), so retry.
  for (let i = 0; i < 20 && !globalThis.__PAL_BOOTED; i++) {
    await get(`http://127.0.0.1:${PORT}/api/worlds`, 15000).catch(() => {});
    if (globalThis.__PAL_BOOTED) break;
    await sleep(1500);
  }

  if (globalThis.__PAL_BOOTED) {
    log("booted — scheduler, crash guardian and world autostart are running");
  } else {
    // Keep serving rather than exiting: a broken registry shouldn't make the
    // service flap through its restart policy, and the UI is the way to fix it.
    log("WARNING: boot() did not complete — background engines are NOT running. "
      + "Open http://127.0.0.1:4317 to see the error.");
  }

  startControlServer();
}

main().catch((e) => {
  log(`fatal: ${e && e.stack ? e.stack : e}`);
  process.exit(1);
});
