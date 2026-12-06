'use strict';

const I18N = {
  zh: {
    subtitle: '纯净版上下文与 Token 监控看板',
    activeContext: '当前会话上下文',
    todayUsage: '今日用量',
    monthUsage: '本月用量',
    allUsage: '累计用量',
    heatmapTitle: '活跃热力图（近 20 周）',
    modelBreakdown: '按模型统计',
    recentRequests: '最近模型请求',
    colModel: '模型',
    colTurns: '轮次',
    colCache: '缓存命中',
    colCost: '参考费用',
    colTime: '时间',
    colSession: '会话',
    colContext: '上下文',
    colOutput: '输出'
  },
  en: {
    subtitle: 'Clean Context & Token Dashboard',
    activeContext: 'Active Session Context',
    todayUsage: 'Today',
    monthUsage: 'This Month',
    allUsage: 'All Time',
    heatmapTitle: 'Activity Heatmap (20 Weeks)',
    modelBreakdown: 'Models',
    recentRequests: 'Recent Model Calls',
    colModel: 'Model',
    colTurns: 'Turns',
    colCache: 'Cache Hit',
    colCost: 'Cost',
    colTime: 'Time',
    colSession: 'Session',
    colContext: 'Context',
    colOutput: 'Output'
  }
};

let lang = localStorage.getItem('ag_good_ui_lang') || 'zh';
let theme = localStorage.getItem('ag_good_ui_theme') || 'dark';
let selectedSessionId = null;
let latestSnapshot = null;

document.documentElement.dataset.theme = theme;

function fmtNum(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(2) + 'M';
  if (num >= 1_000) return (num / 1_000).toFixed(1) + 'K';
  return String(num);
}

function fmtUsd(n) {
  return '$' + (Number(n) || 0).toFixed(4);
}

function fmtModel(name) {
  if (!name || name === 'legacy-unrecorded' || name === 'unknown') {
    return lang === 'zh' ? '旧版未记录模型' : 'Legacy (unrecorded)';
  }
  return name;
}

function applyI18n() {
  const dict = I18N[lang] || I18N.en;
  document.getElementById('subtitle').textContent = dict.subtitle;
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (dict[key]) el.textContent = dict[key];
  }
}

function renderSessionContext(session) {
  const titleEl = document.getElementById('sessionTitle');
  const barEl = document.getElementById('contextBar');
  const pctEl = document.getElementById('contextPct');
  const metaEl = document.getElementById('contextMeta');
  const sparkEl = document.getElementById('turnSpark');

  if (!session) {
    titleEl.textContent = lang === 'zh' ? '暂无本地会话记录' : 'No local sessions found';
    barEl.style.width = '0%';
    pctEl.textContent = '0.0%';
    metaEl.innerHTML = '';
    sparkEl.innerHTML = '';
    return;
  }

  titleEl.textContent = `${session.title} · ${fmtModel(session.primaryModel)}`;
  const pct = Math.min(100, Number(session.contextPct) || 0);
  barEl.style.width = pct + '%';
  barEl.className = 'meter-bar' + (pct >= 85 ? ' crit' : pct >= 60 ? ' warn' : '');
  pctEl.textContent = pct.toFixed(1) + '%';

  metaEl.innerHTML = [
    `<span>Context: <b>${fmtNum(session.latestContextTokens)}</b> / ${fmtNum(session.contextWindow)}</span>`,
    `<span>Output: <b>${fmtNum(session.totalOutputTokens)}</b></span>`,
    `<span>Cache Hit: <b>${session.cacheHitRate}%</b></span>`,
    `<span>Turns: <b>${session.turnCount}</b></span>`,
    `<span>Cost: <b>${fmtUsd(session.estimatedCostUsd)}</b></span>`
  ].join('');

  const turns = Array.isArray(session.turns) ? session.turns.slice(-40) : [];
  const maxCtx = Math.max(1, ...turns.map((t) => t.contextTokens || 0));
  sparkEl.innerHTML = turns
    .map((t) => {
      const h = Math.max(8, Math.round(((t.contextTokens || 0) / maxCtx) * 100));
      return `<div class="spark-bar" style="height:${h}%" title="${t.model}: ${fmtNum(t.contextTokens)} ctx"></div>`;
    })
    .join('');
}

function renderHeatmap(heatmapList) {
  const container = document.getElementById('heatmap');
  const rangeEl = document.getElementById('heatmapRange');
  const map = new Map((heatmapList || []).map((d) => [d.date, d]));

  const days = 140;
  const end = new Date();
  const start = new Date(end.getTime() - (days - 1) * 86400000);
  rangeEl.textContent = `${start.toISOString().slice(0, 10)} → ${end.toISOString().slice(0, 10)}`;

  const values = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const item = map.get(key);
    values.push({ date: key, tokens: item ? item.tokens : 0, turns: item ? item.turns : 0 });
  }

  const maxTok = Math.max(1, ...values.map((v) => v.tokens));
  container.innerHTML = values
    .map((v) => {
      let level = 0;
      if (v.tokens > 0) {
        const ratio = v.tokens / maxTok;
        level = ratio > 0.75 ? 4 : ratio > 0.45 ? 3 : ratio > 0.2 ? 2 : 1;
      }
      return `<div class="heat-cell ${level ? 'heat-' + level : ''}" title="${v.date}: ${fmtNum(v.tokens)} tokens (${v.turns} turns)"></div>`;
    })
    .join('');
}

function renderSnapshot(data) {
  latestSnapshot = data;
  const select = document.getElementById('sessionSelect');
  const sessions = data.sessions || [];

  if (!selectedSessionId && sessions[0]) {
    selectedSessionId = sessions[0].conversationId;
  }

  select.innerHTML = sessions
    .map((s) => `<option value="${s.conversationId}" ${s.conversationId === selectedSessionId ? 'selected' : ''}>${s.title.slice(0, 36)} (${s.contextPct}%)</option>`)
    .join('');

  if (data.activeSession && (!selectedSessionId || selectedSessionId === data.activeSession.conversationId)) {
    renderSessionContext(data.activeSession);
  }

  const sum = data.summary || {};
  const t = sum.today || {};
  const m = sum.month || {};
  const a = sum.all || {};

  document.getElementById('todayTokens').textContent = fmtNum((t.inputTokens || 0) + (t.cacheReadTokens || 0) + (t.outputTokens || 0));
  document.getElementById('todayTurns').textContent = `${t.turns || 0} turns`;
  document.getElementById('todayCost').textContent = fmtUsd(t.costUsd);

  document.getElementById('monthTokens').textContent = fmtNum((m.inputTokens || 0) + (m.cacheReadTokens || 0) + (m.outputTokens || 0));
  document.getElementById('monthTurns').textContent = `${m.turns || 0} turns`;
  document.getElementById('monthCost').textContent = fmtUsd(m.costUsd);

  document.getElementById('allTokens').textContent = fmtNum((a.inputTokens || 0) + (a.cacheReadTokens || 0) + (a.outputTokens || 0));
  document.getElementById('allTurns').textContent = `${a.turns || 0} turns`;
  document.getElementById('allCost').textContent = `${fmtUsd(a.costUsd)} · Saved ${fmtUsd(a.savedUsd)}`;

  renderHeatmap(data.heatmap || []);

  const modelsBody = document.querySelector('#modelsTable tbody');
  modelsBody.innerHTML = (data.models || [])
    .map(
      (mod) => `<tr>
        <td class="truncate" title="${fmtModel(mod.model)}">${fmtModel(mod.model)}</td>
        <td>${mod.turns}</td>
        <td>${mod.cacheHitRate}%</td>
        <td>${fmtUsd(mod.costUsd)}</td>
      </tr>`
    )
    .join('');

  const reqBody = document.querySelector('#requestsTable tbody');
  reqBody.innerHTML = (data.recentRequests || [])
    .slice(0, 20)
    .map(
      (r) => `<tr>
        <td>${String(r.createdAt || '').slice(11, 19)}</td>
        <td class="truncate" title="${r.sessionTitle}">${r.sessionTitle}</td>
        <td class="truncate" title="${fmtModel(r.model)}">${fmtModel(r.model)}</td>
        <td>${fmtNum(r.contextTokens)}</td>
        <td>${fmtNum(r.outputTokens)}</td>
        <td>${fmtUsd(r.costUsd)}</td>
      </tr>`
    )
    .join('');
}

async function fetchSnapshot() {
  const res = await fetch('/api/snapshot', { cache: 'no-store' });
  if (!res.ok) return;
  const data = await res.json();
  renderSnapshot(data);
}

async function selectSession(id) {
  selectedSessionId = id;
  if (latestSnapshot && latestSnapshot.activeSession && latestSnapshot.activeSession.conversationId === id) {
    renderSessionContext(latestSnapshot.activeSession);
    return;
  }
  const res = await fetch('/api/session/' + encodeURIComponent(id), { cache: 'no-store' });
  if (res.ok) {
    renderSessionContext(await res.json());
  }
}

document.getElementById('sessionSelect').addEventListener('change', (e) => selectSession(e.target.value));
document.getElementById('refreshBtn').addEventListener('click', fetchSnapshot);
document.getElementById('langBtn').addEventListener('click', () => {
  lang = lang === 'zh' ? 'en' : 'zh';
  localStorage.setItem('ag_good_ui_lang', lang);
  applyI18n();
  if (latestSnapshot) renderSnapshot(latestSnapshot);
});
document.getElementById('themeBtn').addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('ag_good_ui_theme', theme);
  document.documentElement.dataset.theme = theme;
});

applyI18n();
fetchSnapshot();
setInterval(fetchSnapshot, 4000);
