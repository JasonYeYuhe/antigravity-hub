#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { getAppDataDir, getBrainDir, detectInstalledClients, buildLaunchSpec, openUrlInBrowser } = require('../src/platform');
const { discoverCdpTargets } = require('../src/cdp');
const { collectSnapshot } = require('../src/collector');
const { createDashboardServer } = require('../src/server');
const { injectLivePill } = require('../src/injector');
const { startWatchDaemon } = require('../src/watcher');
const { enableAutostart, disableAutostart, getAutostartStatus } = require('../src/autostart');

function parseFlags(args) {
  const flags = { positional: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--open') flags.open = true;
    else if (arg === '--port' && args[i + 1]) {
      flags.port = Number(args[++i]);
    } else if (arg.startsWith('--port=')) {
      flags.port = Number(arg.slice('--port='.length));
    } else if (!arg.startsWith('-')) {
      flags.positional.push(arg);
    }
  }
  return flags;
}

function printHelp() {
  console.log(`antigravity-good-ui (agy-ui)

Usage:
  agy-ui check                      Check OS paths, Antigravity client, CDP & autostart status
  agy-ui summary                    Print token, context, cache & cost summary in terminal
  agy-ui serve [--port 3789]        Start the local Web Dashboard (--open to launch browser)
  agy-ui live  [--port 3789]        Start server + one-shot CDP pill injection
  agy-ui watch [--port 3789]        Daemon: keep watching & auto re-injecting on restart/reload
  agy-ui autostart enable|disable|status
                                    Manage login autostart (macOS LaunchAgent / Win / Linux)
`);
}

async function cmdCheck() {
  const appDataDir = getAppDataDir();
  const brainDir = getBrainDir();
  const clients = detectInstalledClients();
  const cdpTargets = await discoverCdpTargets();
  const snapshot = collectSnapshot({ brainDir });
  const autostart = getAutostartStatus();

  console.log(JSON.stringify({
    platform: process.platform,
    node: process.version,
    appDataDir,
    brainDirExists: fs.existsSync(brainDir),
    sessionCount: snapshot.sessionCount,
    installedClients: clients,
    autostart,
    cdpTargets: cdpTargets.map((t) => ({ port: t.port, title: t.title, url: t.url }))
  }, null, 2));
}

function cmdSummary() {
  const snap = collectSnapshot();
  const active = snap.activeSession;
  console.log(`Sessions: ${snap.sessionCount}`);
  if (active) {
    console.log(`Active:   ${active.title} (${active.primaryModel})`);
    console.log(`Context:  ${active.contextPct}% (${active.latestContextTokens.toLocaleString()} / ${active.contextWindow.toLocaleString()})`);
    if (active.cacheHealth) {
      console.log(`Cache:    ${active.cacheHealth.state.toUpperCase()} (TTL ${active.cacheHealth.ttlRemainingSec}s · Hit ${active.cacheHealth.hitRate}%)`);
    }
  }
  console.log(`Today:    ${(snap.summary.today.inputTokens + snap.summary.today.cacheReadTokens + snap.summary.today.outputTokens).toLocaleString()} tokens ($${snap.summary.today.costUsd.toFixed(4)})`);
  console.log(`Month:    ${(snap.summary.month.inputTokens + snap.summary.month.cacheReadTokens + snap.summary.month.outputTokens).toLocaleString()} tokens ($${snap.summary.month.costUsd.toFixed(4)})`);
  console.log(`All-Time: ${(snap.summary.all.inputTokens + snap.summary.all.cacheReadTokens + snap.summary.all.outputTokens).toLocaleString()} tokens ($${snap.summary.all.costUsd.toFixed(4)}, saved $${snap.summary.all.savedUsd.toFixed(4)})`);
}

async function cmdServe(flags, withLiveInject = false) {
  const srv = createDashboardServer({ port: flags.port ?? 3789 });
  const info = await srv.start();
  console.log(`Antigravity Good UI running at ${info.url}`);

  if (flags.open) {
    openUrlInBrowser(info.url);
  }

  if (withLiveInject) {
    const res = await injectLivePill(info.url);
    if (res.injected > 0) {
      console.log(`Injected floating Context Pill into ${res.injected} Antigravity window(s).`);
    } else {
      const clients = detectInstalledClients();
      console.log('No Antigravity CDP window found on ports 9222/9223/9224/9229/9333.');
      if (clients[0]) {
        const spec = buildLaunchSpec(clients[0], 9222);
        console.log(`Launch Antigravity with debugging enabled:\n  ${spec.command} ${spec.args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`);
      }
      console.log(`Web Dashboard remains available at ${info.url}`);
    }
  }
}

async function cmdWatch(flags) {
  await startWatchDaemon({ port: flags.port ?? 3789 });
}

function cmdAutostart(flags) {
  const sub = flags.positional[0] || 'status';
  if (sub === 'enable') {
    const res = enableAutostart({ port: flags.port ?? 3789 });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (sub === 'disable') {
    const res = disableAutostart();
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(JSON.stringify(getAutostartStatus(), null, 2));
}

async function main() {
  const [cmd = 'help', ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  if (cmd === 'check') return cmdCheck();
  if (cmd === 'summary') return cmdSummary();
  if (cmd === 'serve') return cmdServe(flags, false);
  if (cmd === 'live') return cmdServe(flags, true);
  if (cmd === 'watch') return cmdWatch(flags);
  if (cmd === 'autostart') return cmdAutostart(flags);
  printHelp();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
