'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { getAppDataDir, getClientInstallCandidates, buildLaunchSpec } = require('../src/platform');
const { estimateCallCost, getContextWindowForModel } = require('../src/pricing');
const { collectSnapshot } = require('../src/collector');
const { createDashboardServer } = require('../src/server');
const { buildFloatingPillScript } = require('../src/injector');
const { analyzeSessionCache } = require('../src/cache-advisor');
const { enableAutostart, disableAutostart, getAutostartStatus } = require('../src/autostart');

test('platform resolves cross-platform paths and launch commands', () => {
  assert.equal(getAppDataDir({ ANTIGRAVITY_DATA_DIR: '/tmp/custom-agy' }), path.resolve('/tmp/custom-agy'));

  const macApps = getClientInstallCandidates('darwin', {}, '/Users/tester');
  assert.ok(macApps.includes('/Applications/Antigravity.app'));

  const winApps = getClientInstallCandidates('win32', { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local' }, 'C:\\Users\\t');
  assert.ok(winApps.some((p) => p.includes('Antigravity.exe')));

  const macLaunch = buildLaunchSpec('/Applications/Antigravity.app', 9222, 'darwin');
  assert.equal(macLaunch.command, 'open');
  assert.deepEqual(macLaunch.args, ['-a', '/Applications/Antigravity.app', '--args', '--remote-debugging-port=9222']);
});

test('pricing estimates cost and cache savings accurately', () => {
  assert.equal(getContextWindowForModel('gemini-4-hydrogen'), 1000000);
  assert.equal(getContextWindowForModel('claude-3-7-sonnet'), 200000);

  const cost = estimateCallCost({
    model: 'gemini-3-pro',
    inputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    outputTokens: 100_000
  });
  assert.ok(cost.totalUsd > 2.5 && cost.totalUsd < 2.6);
  assert.ok(cost.savedUsd > 0.9);
});

test('collector parses transcript.jsonl and aggregates metrics', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-good-ui-'));
  const convDir = path.join(tmpDir, 'conv-001', '.system_generated', 'logs');
  fs.mkdirSync(convDir, { recursive: true });

  const nowIso = new Date().toISOString();
  const lines = [
    JSON.stringify({ step_index: 0, source: 'user', created_at: nowIso, content: 'Build a clean dashboard' }),
    JSON.stringify({
      step_index: 1,
      source: 'model',
      created_at: nowIso,
      model: 'gemini-4-hydrogen',
      input_tokens: 10000,
      cache_read_tokens: 40000,
      output_tokens: 1200,
      tool_calls: [{ name: 'write_file' }]
    }),
    'not-valid-json'
  ];
  fs.writeFileSync(path.join(convDir, 'transcript.jsonl'), lines.join('\n'), 'utf8');

  const snap = collectSnapshot({ brainDir: tmpDir, nowMs: Date.now() });
  assert.equal(snap.sessionCount, 1);
  assert.equal(snap.activeSession.title, 'Build a clean dashboard');
  assert.equal(snap.activeSession.latestContextTokens, 50000);
  assert.equal(snap.activeSession.contextPct, 5);
  assert.equal(snap.activeSession.cacheHitRate, 80);
  assert.equal(snap.summary.today.turns, 1);
  assert.equal(snap.models[0].model, 'gemini-4-hydrogen');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('dashboard server serves /api/health and /api/snapshot', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-good-ui-srv-'));
  const srv = createDashboardServer({ port: 0, brainDir: tmpDir });
  const info = await srv.start();

  try {
    const healthRes = await fetch(`${info.url}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const snapRes = await fetch(`${info.url}/api/snapshot`);
    assert.equal(snapRes.status, 200);
    const snap = await snapRes.json();
    assert.equal(snap.sessionCount, 0);

    const htmlRes = await fetch(`${info.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Antigravity Good UI'));
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('injector builds Shadow DOM pill and expandable drawer script', () => {
  const script = buildFloatingPillScript('http://127.0.0.1:3789');
  assert.ok(script.includes('ag-good-ui-pill-host'));
  assert.ok(script.includes('attachShadow'));
  assert.ok(script.includes('drawer'));
  assert.ok(script.includes('dCacheState'));
  assert.ok(script.includes('http://127.0.0.1:3789'));
});

test('cache advisor computes TTL warmth and detects model switches', () => {
  const now = Date.now();
  const health = analyzeSessionCache(
    {
      contextPct: 70,
      cacheHitRate: 45,
      turns: [
        { timestampMs: now - 120_000, model: 'gemini-4-hydrogen-medium', contextTokens: 50000, cacheReadTokens: 40000 },
        { timestampMs: now - 260_000, model: 'gemini-4-neon-medium', contextTokens: 60000, cacheReadTokens: 5000 }
      ]
    },
    now
  );
  assert.equal(health.state, 'cooling');
  assert.equal(health.modelSwitches, 1);
  assert.equal(health.cacheDrops, 1);
  assert.ok(health.tips.some((t) => t.id === 'model_switch'));
  assert.ok(health.tips.some((t) => t.id === 'high_context'));
});

test('autostart creates and removes config cleanly on macOS/Windows/Linux (dryRun)', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-autostart-'));
  try {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const enabled = enableAutostart({ platform, homeDir: tmpHome, dryRun: true, port: 3789 });
      assert.equal(enabled.enabled, true);
      assert.ok(fs.existsSync(enabled.configPath));
      assert.equal(getAutostartStatus({ platform, homeDir: tmpHome }).enabled, true);

      const disabled = disableAutostart({ platform, homeDir: tmpHome, dryRun: true });
      assert.equal(disabled.enabled, false);
      assert.equal(fs.existsSync(enabled.configPath), false);
    }
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
