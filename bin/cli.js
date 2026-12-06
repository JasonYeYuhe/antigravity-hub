#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { getAppDataDir, getBrainDir, detectInstalledClients, buildLaunchSpec, openUrlInBrowser } = require('../src/platform');
const { discoverCdpTargets } = require('../src/cdp');
const { collectSnapshot } = require('../src/collector');
const { createDashboardServer } = require('../src/server');
const { injectLivePill } = require('../src/injector');

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--open') flags.open = true;
    else if (arg === '--port' && args[i + 1]) {
      flags.port = Number(args[++i]);
    } else if (arg.startsWith('--port=')) {
      flags.port = Number(arg.slice('--port='.length));
    }
  }
  return flags;
}

function printHelp() {
  console.log(`antigravity-good-ui (agy-ui)

Usage:
  agy-ui check                 Check OS paths, Antigravity client, and CDP status
  agy-ui summary               Print token, context & cost summary in terminal
  agy-ui serve [--port 3789]   Start the local Web Dashboard (--open to launch browser)
  agy-ui live  [--port 3789]   Start server + inject floating Context Pill via CDP
`);
}

async function cmdCheck() {
  const appDataDir = getAppDataDir();
  const brainDir = getBrainDir();
  const clients = detectInstalledClients();
  const cdpTargets = await discoverCdpTargets();
  const snapshot = collectSnapshot({ brainDir });

  console.log(JSON.stringify({
    platform: process.platform,
    node: process.version,
    appDataDir,
    brainDirExists: fs.existsSync(brainDir),
    sessionCount: snapshot.sessionCount,
    installedClients: clients,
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

async function main() {
  const [cmd = 'help', ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  if (cmd === 'check') return cmdCheck();
  if (cmd === 'summary') return cmdSummary();
  if (cmd === 'serve') return cmdServe(flags, false);
  if (cmd === 'live') return cmdServe(flags, true);
  printHelp();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
