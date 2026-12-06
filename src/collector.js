'use strict';

const fs = require('fs');
const path = require('path');
const { getBrainDir } = require('./platform');
const { getContextWindowForModel, estimateCallCost } = require('./pricing');
const { analyzeSessionCache } = require('./cache-advisor');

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
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  const cleaned = text
    .replace(/<\/?[a-zA-Z_]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 72);
}

/**
 * Parse a single transcript.jsonl file into normalized turn & summary metrics.
 */
function parseTranscriptFile(filePath, conversationId) {
  let raw = '';
  let stat = null;
  try {
    stat = fs.statSync(filePath);
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const lines = raw.split('\n');
  const modelTurns = [];
  let title = '';
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalCostUsd = 0;
  let totalSavedUsd = 0;
  let toolCallCount = 0;
  let primaryModel = '';
  let latestTimestamp = stat ? stat.mtimeMs : Date.now();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (!title && String(entry.source || '').toLowerCase() === 'user' && entry.content) {
      title = extractTitleFromContent(entry.content);
    }

    const ts = entry.created_at ? Date.parse(entry.created_at) : NaN;
    if (!Number.isNaN(ts)) {
      latestTimestamp = Math.max(latestTimestamp, ts);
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
      const calls = Array.isArray(entry.tool_calls) ? entry.tool_calls.length : 0;

      totalInput += inputTokens;
      totalCacheRead += cacheReadTokens;
      totalOutput += outputTokens;
      toolCallCount += calls;

      const cost = estimateCallCost({ model, inputTokens, cacheReadTokens, outputTokens });
      totalCostUsd += cost.totalUsd;
      totalSavedUsd += cost.savedUsd;

      modelTurns.push({
        stepIndex: entry.step_index ?? modelTurns.length,
        createdAt: entry.created_at || new Date(latestTimestamp).toISOString(),
        timestampMs: Number.isNaN(ts) ? latestTimestamp : ts,
        model,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        contextTokens: inputTokens + cacheReadTokens,
        toolCalls: calls,
        costUsd: cost.totalUsd
      });
    }
  }

  const latestTurn = modelTurns.length > 0 ? modelTurns[modelTurns.length - 1] : null;
  const contextWindow = getContextWindowForModel(primaryModel);
  const latestContextTokens = latestTurn ? latestTurn.contextTokens : 0;
  const contextPct = contextWindow > 0 ? Math.min(100, Number(((latestContextTokens / contextWindow) * 100).toFixed(2))) : 0;
  const totalPromptTokens = totalInput + totalCacheRead;
  const cacheHitRate = totalPromptTokens > 0 ? Number(((totalCacheRead / totalPromptTokens) * 100).toFixed(1)) : 0;

  return {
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
    cacheHitRate,
    estimatedCostUsd: Number(totalCostUsd.toFixed(4)),
    cacheSavedUsd: Number(totalSavedUsd.toFixed(4)),
    turns: modelTurns
  };
}

/**
 * Scan the local Antigravity brain directory and aggregate sessions, models, and daily heatmap.
 */
function collectSnapshot(options = {}) {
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
      const parsed = parseTranscriptFile(transcriptPath, dir.name);
      if (parsed) sessions.push(parsed);
    }
  }

  sessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs);

  const summary = {
    all: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, savedUsd: 0, turns: 0 },
    month: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, savedUsd: 0, turns: 0 },
    today: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, savedUsd: 0, turns: 0 }
  };

  const modelMap = new Map();
  const dailyMap = new Map();
  const recentRequests = [];

  for (const session of sessions) {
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

      const mKey = turn.model || 'legacy-unrecorded';
      if (!modelMap.has(mKey)) {
        modelMap.set(mKey, {
          model: mKey,
          contextWindow: getContextWindowForModel(mKey),
          turns: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          costUsd: 0
        });
      }
      const mStat = modelMap.get(mKey);
      mStat.turns += 1;
      mStat.inputTokens += turn.inputTokens;
      mStat.cacheReadTokens += turn.cacheReadTokens;
      mStat.outputTokens += turn.outputTokens;
      mStat.costUsd += turn.costUsd;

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
      return {
        ...m,
        costUsd: Number(m.costUsd.toFixed(4)),
        cacheHitRate: totalPrompt > 0 ? Number(((m.cacheReadTokens / totalPrompt) * 100).toFixed(1)) : 0
      };
    })
    .sort((a, b) => b.turns - a.turns);

  const heatmap = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  const activeSession = sessions[0]
    ? {
        ...sessions[0],
        cacheHealth: analyzeSessionCache(sessions[0], now),
        turns: sessions[0].turns.slice(-40)
      }
    : null;

  return {
    generatedAt: new Date(now).toISOString(),
    brainDir,
    sessionCount: sessions.length,
    activeSession,
    sessions: sessions.map(({ turns, ...rest }) => rest),
    summary: {
      all: { ...summary.all, costUsd: Number(summary.all.costUsd.toFixed(4)), savedUsd: Number(summary.all.savedUsd.toFixed(4)) },
      month: { ...summary.month, costUsd: Number(summary.month.costUsd.toFixed(4)) },
      today: { ...summary.today, costUsd: Number(summary.today.costUsd.toFixed(4)) }
    },
    models,
    heatmap,
    recentRequests: recentRequests.slice(0, 60)
  };
}

module.exports = {
  parseTranscriptFile,
  collectSnapshot
};
