// lib/bootstrap.js
// Called by API routes to make sure background engines are running.
const dbm = require("./db");
const sup = require("./supervisor");
const { ensureScheduler, clearScheduler } = require("./scheduler");
const { ensureSampler, clearSampler } = require("./metrics");
const { ensurePresence, clearPresence } = require("./presence");
const { ensureBots } = require("./discordbot");

const g = globalThis;

function boot() {
  if (g.__PAL_BOOTED) return;
  try {
    // Before anything can start a world. If the loop below throws part-way (a
    // transiently locked registry — the very case the retry design exists for),
    // some servers are already running, and without the hook a service stop would
    // abandon them mid-save instead of shutting them down.
    publishShutdownHook();

    sup.ensureGuardian();
    ensureScheduler();
    ensureSampler();
    ensurePresence();
    // Reconnect any world's Discord bot. Wrapped because a bot that won't connect —
    // revoked token, no internet — must never stop the app from booting.
    try { ensureBots(); } catch (e) { console.error("discord bot boot", e && e.message); }
    // autostart worlds flagged for it
    for (const w of dbm.listWorlds()) {
      if (w.autostart) {
        sup.startWorld(w.world_id).catch(() => {});
      } else if (w.status === "running") {
        // stale status from a previous run where the process is gone
        if (!sup.pidAlive(w.process_id)) dbm.updateWorld(w.world_id, { status: "stopped", process_id: null });
      }
    }
    // Only mark booted after we successfully read the registry. If the DB was
    // transiently locked, we leave __PAL_BOOTED unset so the next request retries.
    g.__PAL_BOOTED = true;
  } catch (e) {
    console.error("bootstrap error", e && e.message ? e.message : e);
    // do NOT set __PAL_BOOTED — allow a later request to retry cleanly.
  }
}

// ---------------------------------------------------------------------------
// ORDERLY SHUTDOWN — the counterpart to boot(). Published on globalThis rather
// than only exported because the caller that needs it most is the Windows
// service host (resources/service/service-host.js), which lives outside the
// webpack bundle and so cannot require this module. It runs in the same process,
// so the global is the only channel it has.
//
// The desktop app never calls this: closing the window deliberately leaves the
// game servers running. It's the service that must stop them cleanly, because
// `sc stop` and OS shutdown would otherwise leave Palworld no chance to save.
// ---------------------------------------------------------------------------
function publishShutdownHook() {
  if (g.__PAL_SHUTDOWN) return;
  g.__PAL_SHUTDOWN = function shutdownAll() {
    // Idempotent: concurrent callers (the control server and a signal handler
    // can both fire) await the same promise instead of racing two teardowns.
    if (g.__PAL_SHUTTING_DOWN) return g.__PAL_SHUTTING_DOWN;
    g.__PAL_SHUTTING_DOWN = (async () => {
      // 1. Silence the tickers. The guardian goes FIRST — a tick landing while a
      //    world is stopping reads status "crashed" and relaunches it.
      try { sup.clearGuardian(); } catch (e) { console.error("shutdown: guardian", e && e.message); }
      try { clearScheduler(); } catch (e) { console.error("shutdown: scheduler", e && e.message); }
      try { clearSampler(); } catch (e) { console.error("shutdown: sampler", e && e.message); }
      try { clearPresence(); } catch (e) { console.error("shutdown: presence", e && e.message); }

      // 2. Stop every running world, in parallel. waittime is deliberately short:
      //    Windows gives a service a limited budget at OS shutdown, and stopWorld
      //    hard-kills at (waittime + 5)s, so the whole sweep must fit inside it.
      let running = [];
      try {
        running = dbm.listWorlds().filter((w) => sup.isRunning(w.world_id) || sup.pidAlive(w.process_id));
      } catch (e) { console.error("shutdown: listWorlds", e && e.message); }
      if (running.length) {
        console.log(`shutdown: stopping ${running.length} world(s)`);
        await Promise.allSettled(
          running.map((w) => sup.stopWorld(w.world_id, { graceful: true, waittime: 5 }))
        );
      }

      // 3. Release the WASM lock directory, so the next start doesn't have to
      //    clear a stale one (see lib/sqlite.js clearStaleLock).
      try { dbm.closeDb(); } catch (e) { console.error("shutdown: closeDb", e && e.message); }
      console.log("shutdown: complete");
    })();
    return g.__PAL_SHUTTING_DOWN;
  };
}

module.exports = { boot };
