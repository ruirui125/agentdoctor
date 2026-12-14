/**
 * Transparent per-1M-token USD pricing table and cost estimation helpers.
 * Rates reflect published API pricing (uncached input, cached input read, cache write, output).
 */

export interface ModelPricing {
  pattern: string;
  inputPer1M: number;
  cachedInputPer1M: number;
  cacheWritePer1M: number;
  outputPer1M: number;
}

const PRICING_TABLE: ModelPricing[] = [
  // OpenAI / Codex models
  {
    pattern: "gpt-6.3-astra",
    inputPer1M: 2.5,
    cachedInputPer1M: 0.25,
    cacheWritePer1M: 2.5,
    outputPer1M: 15.0,
  },
  {
    pattern: "gpt-5.4",
    inputPer1M: 2.5,
    cachedInputPer1M: 0.25,
    cacheWritePer1M: 2.5,
    outputPer1M: 15.0,
  },
  {
    pattern: "gpt-5.3-codex",
    inputPer1M: 1.75,
    cachedInputPer1M: 0.175,
    cacheWritePer1M: 1.75,
    outputPer1M: 14.0,
  },
  {
    pattern: "gpt-5.2-codex",
    inputPer1M: 1.75,
    cachedInputPer1M: 0.175,
    cacheWritePer1M: 1.75,
    outputPer1M: 14.0,
  },
  {
    pattern: "gpt-5-codex",
    inputPer1M: 1.25,
    cachedInputPer1M: 0.125,
    cacheWritePer1M: 1.25,
    outputPer1M: 10.0,
  },
  {
    pattern: "gpt-5-mini",
    inputPer1M: 0.25,
    cachedInputPer1M: 0.025,
    cacheWritePer1M: 0.25,
    outputPer1M: 2.0,
  },
  {
    pattern: "gpt-5",
    inputPer1M: 1.25,
    cachedInputPer1M: 0.125,
    cacheWritePer1M: 1.25,
    outputPer1M: 10.0,
  },
  {
    pattern: "o3",
    inputPer1M: 2.0,
    cachedInputPer1M: 0.5,
    cacheWritePer1M: 2.0,
    outputPer1M: 8.0,
  },
  {
    pattern: "o4-mini",
    inputPer1M: 1.1,
    cachedInputPer1M: 0.275,
    cacheWritePer1M: 1.1,
    outputPer1M: 4.4,
  },
  {
    pattern: "gpt-4.1",
    inputPer1M: 2.0,
    cachedInputPer1M: 0.5,
    cacheWritePer1M: 2.0,
    outputPer1M: 8.0,
  },
  // Anthropic Claude models
  {
    pattern: "claude-opus",
    inputPer1M: 15.0,
    cachedInputPer1M: 1.5,
    cacheWritePer1M: 18.75,
    outputPer1M: 75.0,
  },
  {
    pattern: "claude-sonnet",
    inputPer1M: 3.0,
    cachedInputPer1M: 0.3,
    cacheWritePer1M: 3.75,
    outputPer1M: 15.0,
  },
  {
    pattern: "claude-haiku",
    inputPer1M: 0.8,
    cachedInputPer1M: 0.08,
    cacheWritePer1M: 1.0,
    outputPer1M: 4.0,
  },
  // Google Gemini models
  {
    pattern: "gemini-3-pro",
    inputPer1M: 2.0,
    cachedInputPer1M: 0.2,
    cacheWritePer1M: 2.0,
    outputPer1M: 12.0,
  },
  {
    pattern: "gemini-3-flash",
    inputPer1M: 0.5,
    cachedInputPer1M: 0.05,
    cacheWritePer1M: 0.5,
    outputPer1M: 3.0,
  },
  {
    pattern: "gemini-2.5-pro",
    inputPer1M: 1.25,
    cachedInputPer1M: 0.125,
    cacheWritePer1M: 1.25,
    outputPer1M: 10.0,
  },
  {
    pattern: "gemini-2.5-flash",
    inputPer1M: 0.3,
    cachedInputPer1M: 0.03,
    cacheWritePer1M: 0.3,
    outputPer1M: 2.5,
  },
];

const DEFAULT_PRICING: ModelPricing = {
  pattern: "default",
  inputPer1M: 2.0,
  cachedInputPer1M: 0.2,
  cacheWritePer1M: 2.5,
  outputPer1M: 10.0,
};

/**
 * Looks up model pricing using longest normalized prefix/substring match.
 */
export function resolvePricing(model: string): ModelPricing {
  const norm = model.toLowerCase().trim();
  let best: ModelPricing | undefined;
  for (const entry of PRICING_TABLE) {
    if (norm.includes(entry.pattern)) {
      if (!best || entry.pattern.length > best.pattern.length) {
        best = entry;
      }
    }
  }
  return best ?? DEFAULT_PRICING;
}

export interface TokenCostInput {
  model: string;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

/**
 * Estimates USD API-equivalent cost from token counts. Never returns negative or NaN values.
 */
export function estimateCostUsd(input: TokenCostInput): number {
  const rates = resolvePricing(input.model);
  const uncached = Math.max(0, input.uncachedInputTokens);
  const cached = Math.max(0, input.cachedInputTokens);
  const write = Math.max(0, input.cacheWriteTokens);
  const out = Math.max(0, input.outputTokens);

  const cost =
    (uncached * rates.inputPer1M +
      cached * rates.cachedInputPer1M +
      write * rates.cacheWritePer1M +
      out * rates.outputPer1M) /
    1_000_000;

  return Number.isFinite(cost) ? Math.max(0, cost) : 0;
}
