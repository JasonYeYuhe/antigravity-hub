'use strict';

const { discoverCdpTargets, evaluateInTarget } = require('./cdp');
const { buildFloatingPillScript } = require('./injector');
const { createDashboardServer } = require('./server');

const CHECK_HOST_EXPR = 'Boolean(document.getElementById("ag-good-ui-pill-host"))';

/**
 * Start the dashboard server and continuously watch for Antigravity CDP windows,
 * automatically re-injecting the floating pill whenever Antigravity restarts or reloads.
 */
async function startWatchDaemon(options = {}) {
  const port = Number(options.port ?? 3789);
  const intervalMs = Math.max(2000, Number(options.intervalMs ?? 5000));
  const cdpPorts = options.cdpPorts;
  const onLog = typeof options.onLog === 'function' ? options.onLog : console.log;

  const srv = createDashboardServer({ port, brainDir: options.brainDir });
  const info = await srv.start();
  onLog(`[watch] Antigravity Good UI server listening at ${info.url}`);

  let busy = false;
  async function syncOnce() {
    if (busy) return { checked: 0, injected: 0 };
    busy = true;
    try {
      const targets = await discoverCdpTargets(cdpPorts);
      let injected = 0;
      const script = buildFloatingPillScript(info.url);

      for (const target of targets) {
        try {
          const exists = await evaluateInTarget(target.webSocketDebuggerUrl, CHECK_HOST_EXPR, 2500);
          if (!exists) {
            await evaluateInTarget(target.webSocketDebuggerUrl, script, 4000);
            injected += 1;
            onLog(`[watch] Injected pill into "${target.title || target.url}" (port ${target.port})`);
          }
        } catch {
          // Window may be navigating or closing; retry on next tick
        }
      }
      return { checked: targets.length, injected };
    } finally {
      busy = false;
    }
  }

  await syncOnce();
  const timer = setInterval(() => {
    syncOnce().catch(() => {});
  }, intervalMs);

  return {
    info,
    syncOnce,
    async stop() {
      clearInterval(timer);
      await srv.stop();
    }
  };
}

module.exports = {
  startWatchDaemon
};
