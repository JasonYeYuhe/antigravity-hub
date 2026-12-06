'use strict';

const DEFAULT_CACHE_TTL_SEC = 300; // 5-minute typical prompt cache TTL

/**
 * Analyze a session's turns to estimate prompt-cache warmth, detect cache-busting
 * events (model switches, cold-cache drops), and produce actionable tips.
 */
function analyzeSessionCache(session, nowMs = Date.now(), ttlSec = DEFAULT_CACHE_TTL_SEC, options = {}) {
  const contextWarnPct = Number(options.contextWarnPct ?? 65);
  const coolingThresholdSec = Math.min(ttlSec, Math.max(30, Number(options.coolingThresholdSec ?? 60)));

  if (!session || !Array.isArray(session.turns) || session.turns.length === 0) {
    return {
      state: 'cold',
      idleSec: null,
      ttlRemainingSec: 0,
      modelSwitches: 0,
      cacheDrops: 0,
      hitRate: 0,
      tips: []
    };
  }

  const turns = session.turns;
  const lastTurn = turns[turns.length - 1];
  const idleSec = Math.max(0, Math.floor((nowMs - (lastTurn.timestampMs || nowMs)) / 1000));
  const ttlRemainingSec = Math.max(0, ttlSec - idleSec);
  const state = ttlRemainingSec > coolingThresholdSec ? 'warm' : ttlRemainingSec > 0 ? 'cooling' : 'cold';

  let modelSwitches = 0;
  let cacheDrops = 0;
  let prevModel = null;

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (prevModel && t.model && t.model !== prevModel) {
      modelSwitches += 1;
    }
    if (t.model) prevModel = t.model;

    if (i > 0 && t.contextTokens >= 20000) {
      const turnHit = t.contextTokens > 0 ? t.cacheReadTokens / t.contextTokens : 0;
      if (turnHit < 0.3) {
        cacheDrops += 1;
      }
    }
  }

  const tips = [];
  if (modelSwitches > 0) {
    tips.push({
      id: 'model_switch',
      zh: `本会话中途切换了 ${modelSwitches} 次模型，切换模型会使前置缓存失效；建议同一任务固定单一模型。`,
      en: `Switched models ${modelSwitches} time(s) mid-session, which invalidates prompt cache. Stick to one model per thread.`
    });
  }
  if (state === 'cooling') {
    tips.push({
      id: 'ttl_cooling',
      zh: `缓存即将在 ${ttlRemainingSec}s 后过期，此时继续追问可复用前置缓存。`,
      en: `Prompt cache expires in ~${ttlRemainingSec}s — sending a follow-up now reuses cached prefix.`
    });
  }
  if (session.contextPct >= contextWarnPct) {
    tips.push({
      id: 'high_context',
      zh: `当前上下文已达 ${session.contextPct}%，建议阶段性使用 /compact 或新开会话以降低单轮未命中开销。`,
      en: `Context is at ${session.contextPct}%. Consider /compact or starting a fresh thread to keep cache misses cheap.`
    });
  }
  if (cacheDrops > 0 && modelSwitches === 0) {
    tips.push({
      id: 'cache_drops',
      zh: `检测到 ${cacheDrops} 次大上下文缓存未命中（通常由静置超 ${Math.round(ttlSec / 60)} 分钟或工具集变更引起）。`,
      en: `Detected ${cacheDrops} large-context cache drop(s) (usually idle >${Math.round(ttlSec / 60)} min or tool/prompt changes).`
    });
  }

  return {
    state,
    idleSec,
    ttlRemainingSec,
    modelSwitches,
    cacheDrops,
    hitRate: session.cacheHitRate || 0,
    tips
  };
}

module.exports = {
  DEFAULT_CACHE_TTL_SEC,
  analyzeSessionCache
};
