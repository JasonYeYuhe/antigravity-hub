'use strict';

const { discoverCdpTargets, evaluateInTarget } = require('./cdp');

/**
 * Build a self-contained Shadow DOM floating Context Pill + expandable In-App Drawer
 * injected into Antigravity via CDP. Zero disk/ASAR writes — safe for macOS code signing.
 */
function buildFloatingPillScript(apiBaseUrl) {
  const safeUrl = JSON.stringify(apiBaseUrl);
  return `(() => {
    const HOST_ID = 'ag-good-ui-pill-host';
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;right:20px;bottom:112px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = \`
      <style>
        * { box-sizing: border-box; }
        .wrap { display:flex; flex-direction:column; align-items:flex-end; gap:10px; }
        .drawer {
          display:none; width:368px; max-height:72vh; overflow-y:auto;
          background:rgba(20,22,28,0.94); backdrop-filter:blur(18px); -webkit-backdrop-filter:blur(18px);
          border:1px solid rgba(255,255,255,0.12); border-radius:14px;
          color:#f4f4f5; padding:14px 16px; box-shadow:0 16px 40px rgba(0,0,0,0.48);
          font-size:12px; line-height:1.45;
        }
        .drawer.open { display:block; }
        .d-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:10px; }
        .d-title { font-weight:600; font-size:13px; display:flex; align-items:center; gap:6px; }
        .d-actions { display:flex; gap:6px; }
        .icon-btn {
          border:1px solid rgba(255,255,255,0.12); background:rgba(255,255,255,0.06);
          color:#e4e4e7; border-radius:6px; padding:3px 8px; font-size:11px; cursor:pointer;
        }
        .icon-btn:hover { border-color:#38bdf8; color:#fff; }
        .sec { margin-top:10px; padding-top:10px; border-top:1px solid rgba(255,255,255,0.08); }
        .bar-wrap { height:7px; border-radius:999px; background:rgba(255,255,255,0.08); overflow:hidden; margin:6px 0; }
        .bar { height:100%; border-radius:999px; background:#10b981; transition:width .25s ease; }
        .bar.warn { background:#f59e0b; }
        .bar.crit { background:#ef4444; }
        .kv-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin-top:8px; }
        .kv { background:rgba(255,255,255,0.04); border-radius:8px; padding:7px 8px; }
        .kv-label { font-size:10px; color:rgba(244,244,245,0.58); }
        .kv-val { font-size:13px; font-weight:600; font-variant-numeric:tabular-nums; margin-top:2px; }
        .row { display:flex; justify-content:space-between; gap:8px; padding:3px 0; font-variant-numeric:tabular-nums; }
        .muted { color:rgba(244,244,245,0.62); font-variant-numeric:tabular-nums; }
        .cache-bar {
          display:flex; align-items:center; justify-content:space-between;
          background:rgba(56,189,248,0.08); border:1px solid rgba(56,189,248,0.18);
          border-radius:8px; padding:6px 9px; margin-top:8px; font-size:11px;
        }
        .cache-bar.cooling { background:rgba(245,158,11,0.12); border-color:rgba(245,158,11,0.3); }
        .cache-bar.cold { background:rgba(255,255,255,0.04); border-color:rgba(255,255,255,0.08); }
        .tip { margin-top:6px; font-size:11px; color:rgba(244,244,245,0.75); background:rgba(255,255,255,0.03); padding:6px 8px; border-radius:6px; }
        .pill {
          display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:999px;
          background:rgba(24,24,27,0.9);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
          border:1px solid rgba(255,255,255,0.12);color:#f4f4f5;font-size:12px;font-weight:500;
          box-shadow:0 8px 24px rgba(0,0,0,0.35);cursor:pointer;user-select:none;transition:transform .15s ease;
        }
        .pill:hover { transform: translateY(-1px); border-color: rgba(56,189,248,0.45); }
        .dot { width:8px;height:8px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981; }
        .dot.warn { background:#f59e0b;box-shadow:0 0 8px #f59e0b; }
        .dot.crit { background:#ef4444;box-shadow:0 0 8px #ef4444; }
      </style>
      <div class="wrap">
        <div class="drawer" id="drawer">
          <div class="d-head">
            <div class="d-title">Antigravity Good UI</div>
            <div class="d-actions">
              <button class="icon-btn" id="openFull" type="button">Full UI ↗</button>
              <button class="icon-btn" id="closeDrawer" type="button">×</button>
            </div>
          </div>
          <div id="sessionName" class="muted">Loading...</div>
          <div class="bar-wrap"><div class="bar" id="dBar" style="width:0%"></div></div>
          <div class="row"><span id="dCtxText">0 / 0</span><span id="dCtxPct">0.0%</span></div>
          <div class="cache-bar" id="dCacheBar">
            <span id="dCacheState">Cache --</span>
            <span id="dCacheHit">Hit --%</span>
          </div>
          <div id="dTips"></div>
          <div class="kv-grid">
            <div class="kv"><div class="kv-label">Today</div><div class="kv-val" id="dToday">$0.00</div></div>
            <div class="kv"><div class="kv-label">Month</div><div class="kv-val" id="dMonth">$0.00</div></div>
            <div class="kv"><div class="kv-label">Saved</div><div class="kv-val" id="dSaved">$0.00</div></div>
          </div>
          <div class="sec" id="dModels"></div>
        </div>
        <div class="pill" id="pill" title="Click to toggle Good UI panel">
          <span class="dot" id="dot"></span>
          <span id="pct">Ctx --%</span>
          <span class="muted" id="cost">$0.00</span>
        </div>
      </div>
    \`;

    document.documentElement.appendChild(host);

    const apiBase = ${safeUrl};
    const pill = shadow.getElementById('pill');
    const drawer = shadow.getElementById('drawer');
    const dot = shadow.getElementById('dot');
    const pctEl = shadow.getElementById('pct');
    const costEl = shadow.getElementById('cost');

    function fmtNum(n) {
      const v = Number(n) || 0;
      if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
      if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
      return String(v);
    }

    function fmtModel(name) {
      if (!name || name === 'legacy-unrecorded' || name === 'unknown') return '旧版未记录模型';
      return name;
    }

    function fmtTtl(sec) {
      const s = Math.max(0, Number(sec) || 0);
      const m = Math.floor(s / 60);
      const r = s % 60;
      return m > 0 ? m + 'm ' + String(r).padStart(2, '0') + 's' : r + 's';
    }

    pill.addEventListener('click', () => {
      drawer.classList.toggle('open');
    });
    shadow.getElementById('closeDrawer').addEventListener('click', () => {
      drawer.classList.remove('open');
    });
    shadow.getElementById('openFull').addEventListener('click', () => {
      window.open(apiBase, '_blank', 'noopener');
    });

    async function refresh() {
      try {
        const res = await fetch(apiBase + '/api/snapshot', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        const active = data.activeSession;
        const pct = active ? active.contextPct : 0;
        const lvl = pct >= 85 ? ' crit' : pct >= 60 ? ' warn' : '';

        pctEl.textContent = 'Ctx ' + pct.toFixed(1) + '%';
        costEl.textContent = '$' + (data.summary?.today?.costUsd ?? 0).toFixed(2) + ' today';
        dot.className = 'dot' + lvl;

        shadow.getElementById('sessionName').textContent = active ? (active.title + ' · ' + fmtModel(active.primaryModel)) : 'No active session';
        const dBar = shadow.getElementById('dBar');
        dBar.style.width = Math.min(100, pct) + '%';
        dBar.className = 'bar' + lvl;
        shadow.getElementById('dCtxText').textContent = active ? (fmtNum(active.latestContextTokens) + ' / ' + fmtNum(active.contextWindow)) : '0 / 0';
        shadow.getElementById('dCtxPct').textContent = pct.toFixed(1) + '%';

        const ch = active && active.cacheHealth ? active.cacheHealth : null;
        const cacheBar = shadow.getElementById('dCacheBar');
        if (ch) {
          cacheBar.className = 'cache-bar ' + ch.state;
          const label = ch.state === 'warm' ? ('缓存热态 · 剩余 ' + fmtTtl(ch.ttlRemainingSec))
            : ch.state === 'cooling' ? ('缓存即将过期 · ' + fmtTtl(ch.ttlRemainingSec))
            : '缓存已冷却 (Cold)';
          shadow.getElementById('dCacheState').textContent = label;
          shadow.getElementById('dCacheHit').textContent = '命中 ' + ch.hitRate + '%';
          shadow.getElementById('dTips').innerHTML = (ch.tips || []).slice(0, 2).map((t) =>
            '<div class="tip">' + (t.zh || t.en) + '</div>'
          ).join('');
        }

        shadow.getElementById('dToday').textContent = '$' + (data.summary?.today?.costUsd ?? 0).toFixed(2);
        shadow.getElementById('dMonth').textContent = '$' + (data.summary?.month?.costUsd ?? 0).toFixed(2);
        shadow.getElementById('dSaved').textContent = '$' + (data.summary?.all?.savedUsd ?? 0).toFixed(2);

        const models = (data.models || []).slice(0, 4);
        shadow.getElementById('dModels').innerHTML = models.map((m) =>
          '<div class="row"><span class="muted">' + fmtModel(m.model) + '</span><span>' + m.cacheHitRate + '% · $' + m.costUsd.toFixed(2) + '</span></div>'
        ).join('');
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
