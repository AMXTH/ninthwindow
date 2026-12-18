// AI spend warnings (owner, 2026-12-18): record what each Claude call cost in ai_spend (0042), and ring ai_limit the
// moment Anthropic refuses for credit or the monthly limit. Neither may ever fail or change the caller's answer; logs
// carry reason codes only.
import type { AiSpendSource, Deps, NewAiSpend } from './db.ts';
import type { ClaudeMeter } from './claude.ts';
import { raiseAlert } from './alerts.ts';
import { priceUsd } from './aiPrice.ts';

/** The failure codes that mean Anthropic is refusing us for money: out of credit, the monthly spend limit, or 429. */
export const AI_LIMIT_CODES: ReadonlySet<string> = new Set(['claude_credit', 'claude_limit', 'claude_http_429']);

export const AI_LIMIT_TITLE = 'AI limit reached: Anthropic is refusing calls (credit or monthly limit). Check console Spend limits.';

/** Writes one ai_spend row; a failure is logged (`ai_spend_record_failed`) and swallowed. */
export async function recordAiSpend(deps: Pick<Deps, 'db'>, r: NewAiSpend): Promise<void> {
  try {
    await deps.db.addAiSpend(r);
  } catch {
    console.warn('ai_spend_record_failed', r.source);
  }
}

/** Rings ai_limit, at most once a UTC day (key ai_limit:<YYYY-MM-DD>); never throws. */
export async function raiseAiLimit(deps: Deps): Promise<void> {
  try {
    await raiseAlert(deps, {
      orderId: null, kind: 'ai_limit', dedupeKey: `ai_limit:${deps.now().toISOString().slice(0, 10)}`, order: null, title: AI_LIMIT_TITLE,
    });
  } catch {
    console.warn('alert_failed', 'ai_limit');
  }
}

/**
 * The meter for one Claude call: a billed answer is priced (by the answering model) and recorded under `source` and
 * `ref`; a call refused for credit, the monthly limit or 429 rings ai_limit. Any other failure records nothing.
 */
export function aiMeter(deps: Deps, source: AiSpendSource, ref: string | null = null): ClaudeMeter {
  return async (e) => {
    if ('error' in e) {
      if (AI_LIMIT_CODES.has(e.error)) await raiseAiLimit(deps);
      return;
    }
    const model = e.model.slice(0, 80) || null;
    await recordAiSpend(deps, { source, ref: ref ? ref.slice(0, 80) : null, model, costUsd: priceUsd(e.model, e.usage) });
  };
}
