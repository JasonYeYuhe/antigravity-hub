'use strict';

const fs = require('fs');
const path = require('path');
const { getBrainDir } = require('./platform');
const { getContextWindowForModel, estimateCallCost } = require('./pricing');
const { analyzeSessionCache } = require('./cache-advisor');
const { loadConfig } = require('./config');

// Incremental file parse cache keyed by absolute transcript path.
const transcriptCache = new Map();
let cacheHits = 0;
let cacheMisses = 0;

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function clearTranscriptCache() {
  transcriptCache.clear();
  cacheHits = 0;
  cacheMisses = 0;
}

function getCacheStats() {
  return { entries: transcriptCache.size, hits: cacheHits, misses: cacheMisses };
}

function toDateKey(isoOrMs) {
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function extractTitleFromContent(content) {
  if (!content) return '';
  let text = typeof content === 'string' ? content : JSON.stringify(content);
  const userReqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (userReqMatch && userReqMatch[1]) {
    text = userReqMatch[1];
  }
  const cleaned = text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ')
    .replace(/<\/?[a-zA-Z0-9_:-]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 72);
}

function extractToolNames(entry) {
  if (!Array.isArray(entry.tool_calls)) return [];
  return entry.tool_calls
    .map((tc) => {
      if (!tc) return '';
      if (typeof tc === 'string') return tc;
      return String(tc.name || tc.function?.name || tc.tool || '').trim();
    })
    .filter(Boolean);
}

function extractReferencedIds(entry, selfId, referencedSet) {
  const textCandidates = [];
  if (typeof entry.content === 'string') textCandidates.push(entry.content);
  if (typeof entry.conversation_id === 'string') textCandidates.push(entry.conversation_id);
  if (typeof entry.subagent_conversation_id === 'string') textCandidates.push(entry.subagent_conversation_id);
  if (Array.isArray(entry.tool_calls)) {
    for (const tc of entry.tool_calls) {
      if (tc && tc.args) textCandidates.push(typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args));
      if (tc && tc.result) textCandidates.push(typeof tc.result === 'string' ? tc.result : JSON.stringify(tc.result));
    }
  }
  for (const text of textCandidates) {
    if (!text) continue;
    const matches = text.match(UUID_RE);
    if (matches) {
      for (const m of matches) {
        const lower = m.toLowerCase();
        if (lower !== String(selfId).toLowerCase()) referencedSet.add(lower);
      }
    }
    const cidMatches = text.matchAll(/"conversationId"\s*:\s*"([a-zA-Z0-9_-]{4,64})"/g);
    for (const m of cidMatches) {
      if (m[1] && m[1] !== selfId) referencedSet.add(m[1].toLowerCase());
    }
  }
}

/**
 * Parse a single transcript.jsonl file into normalized turn, bloat & summary metrics.
 * Uses an in-memory (mtimeMs, size, pricingHash) cache to avoid re-reading unchanged files.
 */
function parseTranscriptFile(filePath, conversationId, options = {}) {
  const pricingOverrides = options.pricingOverrides || null;
  const pricingHash = pricingOverrides ? JSON.stringify(pricingOverrides) : '';

  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }

  const cached = transcriptCache.get(filePath);
  if (
    !options.noCache &&
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size &&
    cached.pricingHash === pricingHash
  ) {
    cacheHits += 1;
    return cached.parsed;
  }

  let raw = '';
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  cacheMisses += 1;

  const lines = raw.split('\n');
  const modelTurns = [];
  const toolStatsMap = new Map();
  const referencedIds = new Set();

  let title = '';
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalCostUsd = 0;
  let totalSavedUsd = 0;
  let toolCallCount = 0;
  let primaryModel = '';
  let latestTimestamp = 0;
  let prevContextTokens = 0;
  let prevTurnTools = [];
  let sawSubagentCall = false;
  let prevStepTimestampMs = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    const srcLower = String(entry.source || '').toLowerCase();
    if (!title && (srcLower === 'user' || srcLower.includes('user')) && entry.content) {
      title = extractTitleFromContent(entry.content);
    }

    const ts = entry.created_at ? Date.parse(entry.created_at) : NaN;
    if (!Number.isNaN(ts)) {
      latestTimestamp = Math.max(latestTimestamp, ts);
    }

    const toolNames = extractToolNames(entry);
    if (toolNames.some((n) => n === 'invoke_subagent' || n === 'send_message')) {
      sawSubagentCall = true;
    }
    if (sawSubagentCall || String(entry.content || '').includes('conversationId') || entry.subagent_conversation_id) {
      extractReferencedIds(entry, conversationId, referencedIds);
    }

    const hasTokens =
      typeof entry.input_tokens === 'number' ||
      typeof entry.cache_read_tokens === 'number' ||
      typeof entry.output_tokens === 'number';

    if (hasTokens || entry.model) {
      const model = String(entry.model || primaryModel || 'legacy-unrecorded');
      if (entry.model) primaryModel = String(entry.model);

      const inputTokens = Number(entry.input_tokens) || 0;
      const cacheReadTokens = Number(entry.cache_read_tokens) || 0;
      const outputTokens = Number(entry.output_tokens) || 0;
      const calls = toolNames.length;
      const contextTokens = inputTokens + cacheReadTokens;
      const deltaContextTokens = modelTurns.length === 0 ? contextTokens : Math.max(0, contextTokens - prevContextTokens);

      // Attribute context growth on this turn to tools executed in the preceding turn.
      const triggerTools = modelTurns.length > 0 && prevTurnTools.length > 0 ? prevTurnTools : [];
      if (deltaContextTokens > 0 && triggerTools.length > 0) {
        const share = Math.round(deltaContextTokens / triggerTools.length);
        for (const tName of triggerTools) {
          if (!toolStatsMap.has(tName)) {
            toolStatsMap.set(tName, { name: tName, calls: 0, attributedTokens: 0 });
          }
          toolStatsMap.get(tName).attributedTokens += share;
        }
      }

      for (const tName of toolNames) {
        if (!toolStatsMap.has(tName)) {
          toolStatsMap.set(tName, { name: tName, calls: 0, attributedTokens: 0 });
        }
        toolStatsMap.get(tName).calls += 1;
      }

      totalInput += inputTokens;
      totalCacheRead += cacheReadTokens;
      totalOutput += outputTokens;
      toolCallCount += calls;

      const cost = estimateCallCost({ model, inputTokens, cacheReadTokens, outputTokens, pricingOverrides });
      totalCostUsd += cost.totalUsd;
      totalSavedUsd += cost.savedUsd;

      const turnTs = Number.isNaN(ts) ? latestTimestamp : ts;
      let durationMs = null;
      let tokPerSec = null;
      if (prevStepTimestampMs !== null && !Number.isNaN(ts)) {
        const delta = ts - prevStepTimestampMs;
        if (delta >= 200 && delta <= 300_000) {
          durationMs = delta;
          if (outputTokens > 0) {
            tokPerSec = Number((outputTokens / (delta / 1000)).toFixed(1));
          }
        }
      }

      modelTurns.push({
        stepIndex: entry.step_index ?? modelTurns.length,
        createdAt: entry.created_at || new Date(latestTimestamp).toISOString(),
        timestampMs: turnTs,
        durationMs,
        tokPerSec,
        model,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        contextTokens,
        deltaContextTokens,
        toolCalls: calls,
        toolNames,
        triggerTools,
        costUsd: cost.totalUsd
      });

      prevContextTokens = contextTokens;
      prevTurnTools = toolNames;
    }

    if (!Number.isNaN(ts)) {
      prevStepTimestampMs = ts;
    }
  }

  if (latestTimestamp === 0) {
    latestTimestamp = stat ? stat.mtimeMs : Date.now();
  }

  const latestTurn = modelTurns.length > 0 ? modelTurns[modelTurns.length - 1] : null;
  const contextWindow = getContextWindowForModel(primaryModel, pricingOverrides);
  const latestContextTokens = latestTurn ? latestTurn.contextTokens : 0;
  const contextPct = contextWindow > 0 ? Math.min(100, Number(((latestContextTokens / contextWindow) * 100).toFixed(2))) : 0;
  const totalPromptTokens = totalInput + totalCacheRead;
  const cacheHitRate = totalPromptTokens > 0 ? Number(((totalCacheRead / totalPromptTokens) * 100).toFixed(1)) : 0;

  const toolBreakdown = Array.from(toolStatsMap.values())
    .map((t) => ({
      ...t,
      avgTokensPerCall: t.calls > 0 ? Math.round(t.attributedTokens / t.calls) : 0
    }))
    .sort((a, b) => b.attributedTokens - a.attributedTokens || b.calls - a.calls);

  const topSpikes = modelTurns
    .filter((t, idx) => idx > 0 && t.deltaContextTokens > 0)
    .sort((a, b) => b.deltaContextTokens - a.deltaContextTokens)
    .slice(0, 5)
    .map((t) => ({
      stepIndex: t.stepIndex,
      createdAt: t.createdAt,
      model: t.model,
      deltaContextTokens: t.deltaContextTokens,
      contextTokens: t.contextTokens,
      triggerTools: t.triggerTools
    }));

  const parsed = {
    conversationId,
    title: title || conversationId.slice(0, 8),
    updatedAt: new Date(latestTimestamp).toISOString(),
    updatedAtMs: latestTimestamp,
    primaryModel: primaryModel || 'legacy-unrecorded',
    contextWindow,
    latestContextTokens,
    contextPct,
    turnCount: modelTurns.length,
    toolCallCount,
    totalInputTokens: totalInput,
    totalCacheReadTokens: totalCacheRead,
    totalOutputTokens: totalOutput,
    totalTokens: totalInput + totalCacheRead + totalOutput,
    cacheHitRate,
    estimatedCostUsd: Number(totalCostUsd.toFixed(4)),
    cacheSavedUsd: Number(totalSavedUsd.toFixed(4)),
    bloat: {
      toolBreakdown,
      topSpikes
    },
    referencedIds: Array.from(referencedIds),
    turns: modelTurns
  };

  if (!options.noCache) {
    transcriptCache.set(filePath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      pricingHash,
      parsed
    });
  }

  return parsed;
}

/**
 * Link parent sessions and subagent sessions using referenced conversation IDs,
 * and compute task rollup totals for parent sessions.
 */
function linkSubagentSessions(sessions) {
  const byLowerId = new Map();
  for (const s of sessions) {
    byLowerId.set(s.conversationId.toLowerCase(), s);
    s.parentConversationId = null;
    s.subagentIds = [];
    s.rollup = null;
  }

  for (const parent of sessions) {
    for (const ref of parent.referencedIds || []) {
      const child = byLowerId.get(ref);
      if (!child || child.conversationId === parent.conversationId) continue;
      if (child.parentConversationId) continue;
      // Avoid cycles
      if (parent.parentConversationId === child.conversationId) continue;
      child.parentConversationId = parent.conversationId;
      parent.subagentIds.push(child.conversationId);
    }
  }

  for (const s of sessions) {
    if (s.subagentIds.length === 0) continue;
    const visited = new Set([s.conversationId]);
    const queue = [...s.subagentIds];
    let subagentCount = 0;
    let totalTokens = s.totalTokens;
    let totalTurns = s.turnCount;
    let totalCostUsd = s.estimatedCostUsd;
    let totalSavedUsd = s.cacheSavedUsd;

    while (queue.length > 0) {
      const cid = queue.shift();
      if (visited.has(cid)) continue;
      visited.add(cid);
      const child = byLowerId.get(cid.toLowerCase());
      if (!child) continue;
      subagentCount += 1;
      totalTokens += child.totalTokens;
      totalTurns += child.turnCount;
      totalCostUsd += child.estimatedCostUsd;
      totalSavedUsd += child.cacheSavedUsd;
      for (const grandChild of child.subagentIds || []) {
        queue.push(grandChild);
      }
    }

    s.rollup = {
      subagentCount,
      totalTokens,
      totalTurns,
      totalCostUsd: Number(totalCostUsd.toFixed(4)),
      totalSavedUsd: Number(totalSavedUsd.toFixed(4))
    };
  }
}

/**
 * Scan the local Antigravity brain directory and aggregate sessions, models, bloat, subagents, and heatmap.
 */
function collectSnapshot(options = {}) {
  const config = options.config || loadConfig();
  const brainDir = options.brainDir || getBrainDir();
  const now = options.nowMs || Date.now();
  const todayKey = toDateKey(now);
  const monthPrefix = todayKey ? todayKey.slice(0, 7) : '';

  const sessions = [];
  if (fs.existsSync(brainDir)) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(brainDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      dirs = [];
    }

    for (const dir of dirs) {
      const transcriptPath = path.join(brainDir, dir.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(transcriptPath)) continue;
      const parsed = parseTranscriptFile(transcriptPath, dir.name, {
        pricingOverrides: config.pricingOverrides,
        noCache: options.noCache
      });
      if (parsed) {
        // Shallow clone so linking mutates per-snapshot without polluting cache entry
        sessions.push({ ...parsed });
      }
    }
  }

  sessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  linkSubagentSessions(sessions);

  const summary = {
    all: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, savedUsd: 0, turns: 0 },
    month: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, savedUsd: 0, turns: 0 },
    today: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, savedUsd: 0, turns: 0 }
  };

  const FIVE_HOURS_MS = 5 * 3600 * 1000;
  const SEVEN_DAYS_MS = 7 * 86400 * 1000;
  const fiveHourCutoff = now - FIVE_HOURS_MS;
  const weeklyCutoff = now - SEVEN_DAYS_MS;
  const makeQuotaAcc = () => ({
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    turns: 0,
    oldestTs: null
  });
  const fiveHourAcc = makeQuotaAcc();
  const weeklyAcc = makeQuotaAcc();

  const modelMap = new Map();
  const dailyMap = new Map();
  const globalToolMap = new Map();
  const recentRequests = [];

  for (const session of sessions) {
    for (const tool of session.bloat?.toolBreakdown || []) {
      if (!globalToolMap.has(tool.name)) {
        globalToolMap.set(tool.name, { name: tool.name, calls: 0, attributedTokens: 0 });
      }
      const g = globalToolMap.get(tool.name);
      g.calls += tool.calls;
      g.attributedTokens += tool.attributedTokens;
    }

    for (const turn of session.turns) {
      const dateKey = toDateKey(turn.timestampMs);
      const buckets = [summary.all];
      if (dateKey && monthPrefix && dateKey.startsWith(monthPrefix)) buckets.push(summary.month);
      if (dateKey && todayKey && dateKey === todayKey) buckets.push(summary.today);

      for (const b of buckets) {
        b.inputTokens += turn.inputTokens;
        b.cacheReadTokens += turn.cacheReadTokens;
        b.outputTokens += turn.outputTokens;
        b.costUsd += turn.costUsd;
        b.turns += 1;
      }

      if (turn.timestampMs >= weeklyCutoff && turn.timestampMs <= now + 60_000) {
        weeklyAcc.inputTokens += turn.inputTokens;
        weeklyAcc.cacheReadTokens += turn.cacheReadTokens;
        weeklyAcc.outputTokens += turn.outputTokens;
        weeklyAcc.costUsd += turn.costUsd;
        weeklyAcc.turns += 1;
        if (weeklyAcc.oldestTs === null || turn.timestampMs < weeklyAcc.oldestTs) {
          weeklyAcc.oldestTs = turn.timestampMs;
        }
      }
      if (turn.timestampMs >= fiveHourCutoff && turn.timestampMs <= now + 60_000) {
        fiveHourAcc.inputTokens += turn.inputTokens;
        fiveHourAcc.cacheReadTokens += turn.cacheReadTokens;
        fiveHourAcc.outputTokens += turn.outputTokens;
        fiveHourAcc.costUsd += turn.costUsd;
        fiveHourAcc.turns += 1;
        if (fiveHourAcc.oldestTs === null || turn.timestampMs < fiveHourAcc.oldestTs) {
          fiveHourAcc.oldestTs = turn.timestampMs;
        }
      }

      const mKey = turn.model || 'legacy-unrecorded';
      if (!modelMap.has(mKey)) {
        modelMap.set(mKey, {
          model: mKey,
          contextWindow: getContextWindowForModel(mKey, config.pricingOverrides),
          turns: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          timedTurns: 0,
          timedDurationMs: 0,
          timedOutputTokens: 0
        });
      }
      const mStat = modelMap.get(mKey);
      mStat.turns += 1;
      mStat.inputTokens += turn.inputTokens;
      mStat.cacheReadTokens += turn.cacheReadTokens;
      mStat.outputTokens += turn.outputTokens;
      mStat.costUsd += turn.costUsd;
      if (typeof turn.durationMs === 'number' && turn.durationMs > 0) {
        mStat.timedTurns += 1;
        mStat.timedDurationMs += turn.durationMs;
        mStat.timedOutputTokens += turn.outputTokens;
      }

      if (dateKey) {
        if (!dailyMap.has(dateKey)) {
          dailyMap.set(dateKey, { date: dateKey, tokens: 0, turns: 0, costUsd: 0 });
        }
        const dStat = dailyMap.get(dateKey);
        dStat.tokens += turn.inputTokens + turn.cacheReadTokens + turn.outputTokens;
        dStat.turns += 1;
        dStat.costUsd += turn.costUsd;
      }

      recentRequests.push({
        conversationId: session.conversationId,
        sessionTitle: session.title,
        ...turn
      });
    }
    summary.all.savedUsd += session.cacheSavedUsd;
  }

  recentRequests.sort((a, b) => b.timestampMs - a.timestampMs);

  const models = Array.from(modelMap.values())
    .map((m) => {
      const totalPrompt = m.inputTokens + m.cacheReadTokens;
      const avgTokPerSec = m.timedDurationMs > 0 && m.timedOutputTokens > 0
        ? Number((m.timedOutputTokens / (m.timedDurationMs / 1000)).toFixed(1))
        : null;
      const avgDurationSec = m.timedTurns > 0
        ? Number((m.timedDurationMs / m.timedTurns / 1000).toFixed(1))
        : null;
      return {
        model: m.model,
        contextWindow: m.contextWindow,
        turns: m.turns,
        inputTokens: m.inputTokens,
        cacheReadTokens: m.cacheReadTokens,
        outputTokens: m.outputTokens,
        costUsd: Number(m.costUsd.toFixed(4)),
        cacheHitRate: totalPrompt > 0 ? Number(((m.cacheReadTokens / totalPrompt) * 100).toFixed(1)) : 0,
        avgTokPerSec,
        avgDurationSec
      };
    })
    .sort((a, b) => b.turns - a.turns);

  const globalTools = Array.from(globalToolMap.values())
    .map((t) => ({
      ...t,
      avgTokensPerCall: t.calls > 0 ? Math.round(t.attributedTokens / t.calls) : 0
    }))
    .sort((a, b) => b.attributedTokens - a.attributedTokens || b.calls - a.calls)
    .slice(0, 12);

  const heatmap = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  const computeBurnRate = (session) => {
    const turns = Array.isArray(session.turns) ? session.turns : [];
    const positives = [];
    for (let i = 1; i < turns.length; i++) {
      const delta = (turns[i].contextTokens || 0) - (turns[i - 1].contextTokens || 0);
      if (delta > 0) positives.push(delta);
    }
    const recent = positives.slice(-6);
    const avgDeltaPerTurn = recent.length > 0 ? Math.round(recent.reduce((a, b) => a + b, 0) / recent.length) : 0;
    const windowSize = Number(session.contextWindow) || 1000000;
    const current = Number(session.latestContextTokens) || 0;
    const target85 = Math.round(windowSize * 0.85);
    const rem85 = Math.max(0, target85 - current);
    const remFull = Math.max(0, windowSize - current);
    return {
      avgDeltaPerTurn,
      estTurnsTo85Pct: avgDeltaPerTurn > 0 ? Math.max(0, Math.floor(rem85 / avgDeltaPerTurn)) : null,
      estTurnsToFull: avgDeltaPerTurn > 0 ? Math.max(0, Math.floor(remFull / avgDeltaPerTurn)) : null
    };
  };

  for (let i = 0; i < Math.min(10, sessions.length); i++) {
    sessions[i].burnRate = computeBurnRate(sessions[i]);
    sessions[i].cacheHealth = analyzeSessionCache(sessions[i], now, config.cacheTtlSec, {
      contextWarnPct: config.alerts?.contextWarnPct ?? 75,
      coolingThresholdSec: config.alerts?.cacheCoolingSec ?? 45
    });
  }

  const activeSession = sessions[0]
    ? {
        ...sessions[0],
        turns: sessions[0].turns.slice(-40)
      }
    : null;

  const finalizeQuota = (acc, windowMs, budgetUsd) => {
    const tokens = acc.inputTokens + acc.cacheReadTokens + acc.outputTokens;
    const costUsd = Number(acc.costUsd.toFixed(4));
    const cap = Number(budgetUsd) || 0;
    const usedPct = cap > 0 ? Math.min(100, Number(((costUsd / cap) * 100).toFixed(1))) : 0;
    const remainingPct = cap > 0 ? Math.max(0, Number((100 - usedPct).toFixed(1))) : 100;
    const nextResetAt = acc.oldestTs !== null ? new Date(acc.oldestTs + windowMs).toISOString() : null;
    const nextResetSec = acc.oldestTs !== null ? Math.max(0, Math.floor((acc.oldestTs + windowMs - now) / 1000)) : null;
    return {
      tokens,
      inputTokens: acc.inputTokens,
      cacheReadTokens: acc.cacheReadTokens,
      outputTokens: acc.outputTokens,
      turns: acc.turns,
      costUsd,
      budgetUsd: cap,
      usedPct,
      remainingPct,
      nextResetAt,
      nextResetSec
    };
  };

  const quota = {
    fiveHour: finalizeQuota(fiveHourAcc, FIVE_HOURS_MS, config.quota?.fiveHourBudgetUsd ?? 10),
    weekly: finalizeQuota(weeklyAcc, SEVEN_DAYS_MS, config.quota?.weeklyBudgetUsd ?? 50)
  };

  return {
    generatedAt: new Date(now).toISOString(),
    brainDir,
    sessionCount: sessions.length,
    cacheStats: getCacheStats(),
    activeSession,
    sessions: sessions.map(({ turns, referencedIds, ...rest }) => rest),
    summary: {
      all: { ...summary.all, costUsd: Number(summary.all.costUsd.toFixed(4)), savedUsd: Number(summary.all.savedUsd.toFixed(4)) },
      month: { ...summary.month, costUsd: Number(summary.month.costUsd.toFixed(4)) },
      today: { ...summary.today, costUsd: Number(summary.today.costUsd.toFixed(4)) }
    },
    quota,
    models,
    tools: globalTools,
    heatmap,
    recentRequests: recentRequests.slice(0, 60)
  };
}

function filterSessions(sessions, query = {}) {
  const q = String(query.q || '').trim().toLowerCase();
  const model = String(query.model || '').trim().toLowerCase();
  const from = String(query.from || '').trim();
  const to = String(query.to || '').trim();

  return (sessions || []).filter((s) => {
    if (q) {
      const hay = `${s.title || ''} ${s.conversationId || ''} ${s.primaryModel || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (model && model !== 'all') {
      if (!String(s.primaryModel || '').toLowerCase().includes(model)) return false;
    }
    const dateKey = toDateKey(s.updatedAtMs || s.updatedAt);
    if (from && dateKey && dateKey < from) return false;
    if (to && dateKey && dateKey > to) return false;
    return true;
  });
}

function sessionsToCsv(sessions) {
  const headers = [
    'conversationId',
    'title',
    'updatedAt',
    'primaryModel',
    'turnCount',
    'toolCallCount',
    'latestContextTokens',
    'contextPct',
    'totalInputTokens',
    'totalCacheReadTokens',
    'totalOutputTokens',
    'totalTokens',
    'cacheHitRate',
    'estimatedCostUsd',
    'cacheSavedUsd',
    'subagentCount',
    'rollupCostUsd'
  ];
  const esc = (v) => {
    const str = v === null || v === undefined ? '' : String(v);
    if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  };
  const rows = [headers.join(',')];
  for (const s of sessions || []) {
    rows.push(
      [
        s.conversationId,
        s.title,
        s.updatedAt,
        s.primaryModel,
        s.turnCount,
        s.toolCallCount,
        s.latestContextTokens,
        s.contextPct,
        s.totalInputTokens,
        s.totalCacheReadTokens,
        s.totalOutputTokens,
        s.totalTokens,
        s.cacheHitRate,
        s.estimatedCostUsd,
        s.cacheSavedUsd,
        s.rollup ? s.rollup.subagentCount : 0,
        s.rollup ? s.rollup.totalCostUsd : s.estimatedCostUsd
      ]
        .map(esc)
        .join(',')
    );
  }
  return rows.join('\n') + '\n';
}

module.exports = {
  parseTranscriptFile,
  collectSnapshot,
  clearTranscriptCache,
  getCacheStats,
  filterSessions,
  sessionsToCsv,
  extractTitleFromContent
};
