'use strict';

/**
 * Reference API pricing (USD per 1M tokens) and context window limits.
 * Supports user-defined pricingOverrides from config.json.
 */
const MODEL_SPECS = [
  { match: /gemini[-_ ]?(4|3\.5|3)[-_ ]?pro|hydrogen|neon/i, label: 'Gemini Pro', contextWindow: 1000000, input: 1.25, cacheRead: 0.3125, output: 10.0 },
  { match: /gemini[-_ ]?(4|3\.8|3\.5|3)[-_ ]?flash/i, label: 'Gemini Flash', contextWindow: 1000000, input: 0.15, cacheRead: 0.0375, output: 0.6 },
  { match: /gemini[-_ ]?2\.5[-_ ]?pro/i, label: 'Gemini 2.5 Pro', contextWindow: 1000000, input: 1.25, cacheRead: 0.3125, output: 10.0 },
  { match: /gemini[-_ ]?2\.5[-_ ]?flash/i, label: 'Gemini 2.5 Flash', contextWindow: 1000000, input: 0.15, cacheRead: 0.0375, output: 0.6 },
  { match: /claude.*opus/i, label: 'Claude Opus', contextWindow: 200000, input: 15.0, cacheRead: 1.5, output: 75.0 },
  { match: /claude.*(sonnet|3[._-]7|4[._-]5)/i, label: 'Claude Sonnet', contextWindow: 200000, input: 3.0, cacheRead: 0.3, output: 15.0 },
  { match: /claude.*haiku/i, label: 'Claude Haiku', contextWindow: 200000, input: 0.8, cacheRead: 0.08, output: 4.0 },
  { match: /gpt[-_ ]?4o[-_ ]?mini/i, label: 'GPT-4o mini', contextWindow: 128000, input: 0.15, cacheRead: 0.075, output: 0.6 },
  { match: /gpt[-_ ]?(4o|4\.1|5)|o3|o4/i, label: 'OpenAI Flagship', contextWindow: 200000, input: 2.5, cacheRead: 1.25, output: 10.0 }
];

const DEFAULT_SPEC = {
  label: 'Unknown Model',
  contextWindow: 1000000,
  input: 1.25,
  cacheRead: 0.3125,
  output: 10.0
};

function matchOverride(raw, pricingOverrides) {
  if (!pricingOverrides || typeof pricingOverrides !== 'object') return null;
  const lower = raw.toLowerCase();
  for (const [pattern, spec] of Object.entries(pricingOverrides)) {
    if (!pattern || !spec) continue;
    if (lower === pattern.toLowerCase() || lower.includes(pattern.toLowerCase())) {
      return { ...DEFAULT_SPEC, ...spec, label: spec.label || raw };
    }
    try {
      if (new RegExp(pattern, 'i').test(raw)) {
        return { ...DEFAULT_SPEC, ...spec, label: spec.label || raw };
      }
    } catch {
      // ignore invalid regex pattern
    }
  }
  return null;
}

function resolveModelSpec(modelName, pricingOverrides = null) {
  const raw = String(modelName || '').trim();
  if (!raw) return DEFAULT_SPEC;
  const custom = matchOverride(raw, pricingOverrides);
  if (custom) return custom;
  for (const spec of MODEL_SPECS) {
    if (spec.match.test(raw)) return spec;
  }
  return { ...DEFAULT_SPEC, label: raw };
}

function getContextWindowForModel(modelName, pricingOverrides = null) {
  return resolveModelSpec(modelName, pricingOverrides).contextWindow;
}

function estimateCallCost({ model, inputTokens = 0, cacheReadTokens = 0, outputTokens = 0, pricingOverrides = null }) {
  const spec = resolveModelSpec(model, pricingOverrides);
  const inCost = (Math.max(0, inputTokens) / 1_000_000) * spec.input;
  const cacheCost = (Math.max(0, cacheReadTokens) / 1_000_000) * spec.cacheRead;
  const outCost = (Math.max(0, outputTokens) / 1_000_000) * spec.output;
  const uncachedCost = (Math.max(0, cacheReadTokens) / 1_000_000) * spec.input;
  return {
    totalUsd: inCost + cacheCost + outCost,
    savedUsd: Math.max(0, uncachedCost - cacheCost)
  };
}

module.exports = {
  MODEL_SPECS,
  resolveModelSpec,
  getContextWindowForModel,
  estimateCallCost
};
