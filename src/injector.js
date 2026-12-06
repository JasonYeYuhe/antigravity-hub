'use strict';

const { discoverCdpTargets, evaluateInTarget } = require('./cdp');

/**
 * Build a self-contained Shadow DOM floating Context Pill injected into Antigravity via CDP.
 * Zero disk/ASAR writes — safe for macOS code signing.
 */
function buildFloatingPillScript(apiBaseUrl) {
  const safeUrl = JSON.stringify(apiBaseUrl);
  return `(() => {
    const HOST_ID = 'ag-good-ui-pill-host';
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = \`
      <style>
        .pill {
          display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:999px;
          background:rgba(24,24,27,0.88);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
          border:1px solid rgba(255,255,255,0.12);color:#f4f4f5;font-size:12px;font-weight:500;
          box-shadow:0 8px 24px rgba(0,0,0,0.35);cursor:pointer;user-select:none;transition:transform .15s ease;
        }
        .pill:hover { transform: translateY(-1px); border-color: rgba(56,189,248,0.45); }
        .dot { width:8px;height:8px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981; }
        .dot.warn { background:#f59e0b;box-shadow:0 0 8px #f59e0b; }
        .dot.crit { background:#ef4444;box-shadow:0 0 8px #ef4444; }
        .muted { color:rgba(244,244,245,0.62);font-variant-numeric:tabular-nums; }
      </style>
      <div class="pill" id="pill" title="Click to open Antigravity Good UI Dashboard">
        <span class="dot" id="dot"></span>
        <span id="pct">Ctx --%</span>
        <span class="muted" id="cost">$0.00</span>
      </div>
    \`;

    document.documentElement.appendChild(host);

    const apiBase = ${safeUrl};
    const pill = shadow.getElementById('pill');
    const dot = shadow.getElementById('dot');
    const pctEl = shadow.getElementById('pct');
    const costEl = shadow.getElementById('cost');

    pill.addEventListener('click', () => {
      window.open(apiBase, '_blank', 'noopener');
    });

    async function refresh() {
      try {
        const res = await fetch(apiBase + '/api/snapshot', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        const active = data.activeSession;
        const pct = active ? active.contextPct : 0;
        pctEl.textContent = 'Ctx ' + pct.toFixed(1) + '%';
        costEl.textContent = '$' + (data.summary?.today?.costUsd ?? 0).toFixed(2) + ' today';
        dot.className = 'dot' + (pct >= 85 ? ' crit' : pct >= 60 ? ' warn' : '');
      } catch {}
    }

    refresh();
    setInterval(refresh, 4000);
    return 'injected';
  })();`;
}

async function injectLivePill(apiBaseUrl, ports) {
  const targets = await discoverCdpTargets(ports);
  if (targets.length === 0) {
    return { injected: 0, targets: [] };
  }
  const script = buildFloatingPillScript(apiBaseUrl);
  const results = [];
  for (const target of targets) {
    try {
      const value = await evaluateInTarget(target.webSocketDebuggerUrl, script);
      results.push({ ...target, ok: true, value });
    } catch (err) {
      results.push({ ...target, ok: false, error: err.message });
    }
  }
  return {
    injected: results.filter((r) => r.ok).length,
    targets: results
  };
}

module.exports = {
  buildFloatingPillScript,
  injectLivePill
};
