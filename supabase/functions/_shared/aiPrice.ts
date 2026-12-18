// Our own estimate of what one Claude call cost, from the token counts the Messages API returns (AI spend warnings,
// 2026-12-18). Per-million-token prices; a cache write is priced at 1.25x input. An unknown model is priced as Opus
// (the dearest), so the estimate errs high, never low.

/** The usage block of a Messages API answer; a missing count is 0. */
export interface ClaudeUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

/** US dollars per million tokens. */
export const AI_PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
const FALLBACK = 'claude-opus-5-5';
const CACHE_WRITE = 1.25;

/** The price row for a model id: an exact id or a dated one (`claude-haiku-5-5-20261001`), else Opus. */
export function priceFor(model: string): { input: number; output: number; cacheRead: number } {
  const key = Object.keys(AI_PRICES).find((k) => model === k || model.startsWith(`${k}-`));
  return AI_PRICES[key ?? FALLBACK];
}

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The API's usage object, read safely (anything missing or odd counts 0); null when there is no usage object. */
export function readUsage(v: unknown): ClaudeUsage | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const u = v as Record<string, unknown>;
  return {
    input_tokens: count(u.input_tokens), output_tokens: count(u.output_tokens),
    cache_read_input_tokens: count(u.cache_read_input_tokens), cache_creation_input_tokens: count(u.cache_creation_input_tokens),
  };
}

/** One call's cost in US dollars, to 4 decimal places (ai_spend.cost_usd), at most 100. */
export function priceUsd(model: string, u: ClaudeUsage): number {
  const p = priceFor(model);
  const micro = u.input_tokens * p.input + u.output_tokens * p.output + u.cache_read_input_tokens * p.cacheRead
    + u.cache_creation_input_tokens * p.input * CACHE_WRITE;
  return Math.min(100, Math.round(micro / 100) / 10_000);
}
