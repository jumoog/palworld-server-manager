// resources/service/service-stop.js
// ---------------------------------------------------------------------------
// STOP HELPER — WinSW runs this as <stopexecutable> when the service is stopped.
//
// Why it exists: with no stop executable configured, WinSW asks the service
// process to quit by sending a console Ctrl+C event, and falls back to
// TerminateProcess when that can't be delivered. A service-hosted Electron-as-node
// process has no console, so the fallback ALWAYS wins — every Palworld server
// would be hard-killed on `sc stop` and at every reboot, with no chance to save.
//
// So instead: this short-lived process reads the handshake file the host wrote,
// POSTs /stop, and returns. WinSW then waits for the host to exit on its own,
// up to <stoptimeout>, before resorting to a kill.
//
// It exits 0 on EVERY path. A non-zero exit makes WinSW report a failed stop; if
// we can't reach the host (already dead, no handshake file) the right outcome is
// simply to let WinSW proceed to its own timeout.
// ---------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const http = require("http");

const DATA_DIR = process.env.PALWORLD_MANAGER_DATA_DIR
  || path.join(process.env.ProgramData || "C:\\ProgramData", "palworld-server-manager");
const CONTROL_FILE = path.join(DATA_DIR, "service-control.json");

function log(msg) { console.log(`[${new Date().toISOString()}] [service-stop] ${msg}`); }
function done(msg) { log(msg); process.exit(0); }

let ctl;
try {
  ctl = JSON.parse(fs.readFileSync(CONTROL_FILE, "utf8"));
} catch {
  done("no control file — the service host is not running; nothing to stop");
}
if (!ctl || !ctl.port || !ctl.token) done("control file is unreadable — leaving the stop to WinSW");

log(`asking pid ${ctl.pid} to shut down (control port ${ctl.port})`);

const req = http.request({
  host: "127.0.0.1",
  port: ctl.port,
  path: "/stop",
  method: "POST",
  headers: { "x-psm-token": ctl.token, "content-length": 0 },
}, (res) => {
  res.resume();
  res.on("end", () => done(
    res.statusCode === 200
      ? "shutdown accepted — worlds are stopping; waiting on WinSW's stoptimeout"
      : `unexpected status ${res.statusCode} — leaving the stop to WinSW`
  ));
});

req.on("error", (e) => done(`could not reach the service host (${e.message}) — leaving the stop to WinSW`));
// Only covers the handshake; the actual world shutdown runs in the host process
// and is bounded by <stoptimeout> in psm-service.xml, not by this timeout.
req.setTimeout(10000, () => { req.destroy(); done("control server did not answer in 10s"); });
req.end();
