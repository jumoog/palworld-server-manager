# Palworld Server Manager

A desktop app for Windows and Linux that makes running one or more **Palworld dedicated
servers** simple — no command line, no editing config files by hand. Install it, point it at
a server (new or existing), and manage everything from a clean interface.

---

## Screenshots

| Your worlds | World overview |
| --- | --- |
| ![Home](preview/Home.png) | ![World Overview](preview/World%20Overview.png) |

| Settings editor | Admin |
| --- | --- |
| ![World Settings](preview/World%20Settings.png) | ![World Admin](preview/World%20Admin.png) |

| Mods | |
| --- | --- |
| ![Mods](preview/Mods.png) | |

---

## What it does

- **Provision new servers** via SteamCMD, or **adopt an existing** Palworld dedicated
  server install (it keeps your world, settings, and admin password).
- **Cross-platform hosting** — provision a **Windows** or **Linux** server regardless of
  the host OS, and run a Windows-target server on a Linux machine through **Wine** (per-world
  Wine binary, prefix, and launch flags). This is how you run Windows-only mods while
  self-hosting on Linux. (Requires Wine on the Linux host; a Linux-target world can't run
  on Windows.)
- **Start / stop / restart / update** each world with one click. A crash guardian can
  automatically restart a server that goes down, and an optional **auto-update** keeps a
  world on the latest Palworld build — warning players in-game before it restarts to apply.
- **Full settings editor** — every option from `PalWorldSettings.ini` (100+ settings)
  grouped into readable sections, with search, per-field reset, and community-tested
  presets. Only the settings you change are written, so nothing else is disturbed.
- **Players** — see who's online; kick / ban / unban through the official REST API.
- **Live Map** — plot online players on the world map in real time.
- **Console** — live server log stream.
- **Backups** — take, restore, and schedule world backups.
- **Schedule** — automatic restarts / backups on an interval or at a set time.
- **Mods** — import and toggle Steam Workshop mods, install **UE4SS**, and install
  **PalSchema** plus its JSON content mods (the kind published on Nexus) — one-click
  framework install, import, enable/disable, and remove, all from the Mods tab.
- **Chat & Broadcast** — read in-game chat live and send announcements to players.
- **Discord notifications** — post server events (start, stop, restart, crash, backup,
  update) to Discord and relay in-game chat. Add several webhook **channels** per world
  and route each event to whichever channel you want.
- **Discord bot** — run a world from your own bot with slash commands: `/start`,
  `/stop`, `/restart`, `/broadcast`, `/backup`, `/status`, `/kick`, and
  `/player-location` (posts the live map with each online player's dot and name). You
  choose who may use each command; the bot only ever answers its own commands.
- **Languages** — use the app in English, Spanish, Japanese, or Chinese, switched from
  Settings and applied instantly. Install more community translation packs from GitHub
  in one click, or bring your own — no restart needed.
- **Customize** each world with a profile icon, banner, and accent color.
- **Export / Import** settings and full world profiles as zip files, for sharing or
  moving between machines.
- **Multiple worlds** side by side, each with its own ports (auto-assigned to avoid
  collisions).
- **Safe deletes** — removing a server's files, a mod, or a save moves them to the
  Recycle Bin (Windows) or Trash (Linux), so a mistake stays recoverable.

---

## Download

Grab the latest installer from the
[**Releases**](https://github.com/PrakashMandal-IV/palworld-server-manager/releases/latest) page:

- **Windows (installer):** `Palworld Server Manager Setup <version>.exe`
- **Windows (portable, no install):** `PalworldServerManager-<version>-portable.exe` — runs
  without installing and keeps all its data in a `PSM-Data` folder next to the `.exe`, so
  you can carry it (and your worlds) on a USB stick or between PCs.
- **Linux:** `Palworld Server Manager-<version>.AppImage`

> The Windows builds are not yet code-signed, so SmartScreen may show an
> "unrecognized app" warning. Click **More info → Run anyway** to proceed. Some
> antivirus products also flag the bundled service wrapper (WinSW) on heuristics,
> for the ordinary reason that registering services is what installers do.

---

## Getting started

1. **Install** the app using the provided installer (Windows) or AppImage (Linux).
2. On first launch you'll see **Your worlds**. Click **New world** to create one, or use
   **Use existing** to adopt a server you already have (for example under
   `Steam\steamapps\common\PalServer`).
3. Once a world is listed, click **Start**. The first launch may take a moment while the
   server initializes.
4. Open a world and use the tabs — Overview, Players, Broadcast, Chat, Console, Settings,
   Backups, Schedule, Mods, Discord, Admin — to manage it.

---

## Connecting to your server

Open a world and look at the **Connect** box on the Overview tab. On the same PC, players
join with:

```
127.0.0.1:<game port>     (e.g. 127.0.0.1:8211)
```

In Palworld: **Join Multiplayer → Connect via IP** and paste the address.

### Letting friends join over the internet
By default your server is only reachable on your local network. To open it up you can port
forward on your router, or use a free tunneling service. The app includes a step-by-step
guide for **playit.gg** (a free option that needs no router changes) under the **Info**
section. This is a recommendation, not a requirement.

---

## Dedicated vs community servers

A **community server** is the same as a dedicated server, except it also appears in
Palworld's in-game public server browser so anyone can find and join it. It's toggled with
a launch flag. A **private/dedicated** server is joined by IP only. Either way, the app manages it the same — toggle it per world in the Admin tab.

---

## A note on settings

Palworld only applies server settings **when the server boots**, so after changing settings
you must **restart** the world for them to take effect. The app writes a minimal config
(only what you change), matching how Palworld itself stores settings — so your existing
values and any in-game choices are preserved.

Ports, the REST API, and the admin password are managed by the app automatically and aren't
shown in the settings editor, so they can't be broken by accident.

---

## Data & storage

The app stores its registry (your list of worlds and their metadata) in your user data
folder:

- **Windows (installer):** `%APPDATA%\palworld-server-manager\`
- **Windows (portable):** a `PSM-Data` folder next to the portable `.exe`
- **Linux:** `~/.config/palworld-server-manager/`

Your actual Palworld worlds, saves, and settings stay in each server's own install folder —
the app never moves them.

---

## Running as a Windows service

On a machine that exists to host servers — a home server, a VPS, a spare box in a
cupboard — the desktop app is the wrong shape. It needs somebody signed in, and signing
out takes the worlds down with it.

Installing the manager as a **Windows service** fixes that:

- Worlds start at boot, before anyone logs in, and keep running after you sign out.
- Scheduled restarts, backups, auto-updates and the crash guardian all run headless.
- `sc stop` and a normal Windows shutdown stop your worlds **cleanly**, giving Palworld
  time to save instead of killing it.
- The desktop app still works — open it and it attaches to the running service.

### Before you install

**Install the app for all users** (or into `C:\Program Files\Palworld Server Manager`).
The installer's default is a per-user folder under `C:\Users\...`, and the installer script
will refuse to register a service from there: the service runs as `LocalSystem`, and anyone
who can write to that folder could then replace the executable and run code as SYSTEM.

Quit the desktop app first, if it's running — the service and the app must not open the
world registry at the same time.

### Install

Right-click **`install-service.cmd`** in the app's `resources\service\` folder and let it
elevate, or from an **administrator** PowerShell:

```bash
& "C:\Program Files\Palworld Server Manager\resources\service\Install-Service.ps1"
```

It will create and lock down `C:\ProgramData\palworld-server-manager`, copy your existing
worlds and backups over from `%APPDATA%` (a copy — the originals are left alone), register
the service, start it, and add firewall rules for each world's game and query ports.

Check on it any time with:

```bash
sc query PalworldServerManager
```

### Reaching the UI

The service listens on **127.0.0.1 only**, deliberately. The app has no login screen —
anyone who can reach port 4317 can browse the filesystem, change server settings and run
console commands. **Do not expose it to a network.**

To manage the server from another machine, either use Remote Desktop, or forward the port
over SSH and open `http://127.0.0.1:4317` in your local browser:

```bash
ssh -L 4317:127.0.0.1:4317 user@your-server
```

### Things worth knowing

- **Put world installs on a local path** such as `C:\PalworldServers`. A SYSTEM service has
  no mapped network drives and no OneDrive sync folder, so worlds installed to either will
  fail to start.
- **Stop the service before updating the app** (`sc stop PalworldServerManager`). The
  installer will try to do this for you, but it can only succeed when it's running elevated.
- **The portable build attaches too.** If you run the portable `.exe` on a machine where
  the service is running, it connects to the service and shows the service's worlds — not
  the ones in its own `PSM-Data` folder. Two servers can't share port 4317, so this is the
  only sensible behaviour, but it's worth knowing before you go looking for missing worlds.
- **Logs live in two places.** The service writes to
  `C:\ProgramData\palworld-server-manager\logs\service\`; the desktop app's own launcher log
  stays at `%APPDATA%\palworld-server-manager\launcher.log`.
- **"Start automatically at login" is suppressed** while the service is installed — the
  worlds are already running, so launching the GUI at every sign-in would be redundant. Your
  setting is remembered and comes back if you uninstall the service.
- The installer raises the machine-wide `WaitToKillServiceTimeout` to 60 seconds so worlds
  can finish saving during a Windows shutdown. Pass `-SkipShutdownTimeout` to opt out.

### Going back to desktop-only

```bash
& "C:\Program Files\Palworld Server Manager\resources\service\Uninstall-Service.ps1"
```

Your data is not deleted. Note that the service's worlds live in `C:\ProgramData\...`, while
the desktop app reads `%APPDATA%\...` — the uninstaller prints what to copy if you want to
carry them back over.

---

## Requirements

- Windows 10/11 (64-bit), Windows Server 2016 or newer, or a modern 64-bit Linux
  distribution.
- To run as a Windows service: .NET Framework 4.6.1+, which ships in-box with every
  Windows version listed above (the installer checks and tells you if it's missing).
- Enough disk space for the Palworld dedicated server and its saves.
- For provisioning new servers: an internet connection (SteamCMD downloads the server).

---

## Building from source

Requires Node.js 22.5+.

```bash
npm install
npm run dist:win      # Windows installer + portable .exe -> release/
npm run dist:linux    # Linux AppImage                    -> release/
npm run pack          # unpacked build for testing        -> release/
```

On Windows, run the first packaging build from a terminal opened **as Administrator** (or
with Developer Mode enabled) so electron-builder can extract its tooling.

---

## Tech

Electron shell wrapping a self-contained Next.js server (App Router). Data is stored in
SQLite via a pure-WASM backend, so the app needs no native modules or database install.
All Palworld administration uses the official REST API; the deprecated RCON protocol is off
by default and opt-in only.
