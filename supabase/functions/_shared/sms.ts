import type { Deps } from './db.ts';

export type TextKind = 'brief_ready' | 'brief_updated' | 'hold_lapsed' | 'app_delivered' | 'round_delivered' | 'app_handover';
export type SmsOutcome = 'sent' | 'skipped' | 'opted_out' | 'failed';

/** The client's texts. `link` is their order page. (app_delivered, round_delivered, app_handover: placeholder wording, Task 14.) */
export function textBody(kind: TextKind, link: string): string {
  switch (kind) {
    case 'brief_ready': return `NinthWindow: your brief is ready. Read and approve it here: ${link}`;
    case 'brief_updated': return `NinthWindow: your brief was updated. Read it here: ${link}`;
    case 'hold_lapsed': return `NinthWindow: your card hold ran out. Confirm your card to keep your order: ${link}`;
    case 'app_delivered': return `NinthWindow: your app is ready. Install it from your order page: ${link}`;
    case 'round_delivered': return `NinthWindow: your changes are in your app. Details: ${link}`;
    case 'app_handover': return `NinthWindow: your app is finished. Download it here: ${link}`;
  }
}

/** Twilio's "this number has replied STOP" error. */
const TWILIO_UNSUBSCRIBED = 21610;

/**
 * Sends one order-update text through Twilio, if the owner has texts on and the client gave a number and consent and
 * has not opted out. Never throws. Every outcome writes an order event `sms_<outcome>` that holds no phone and no body
 * (only, for a failure, Twilio's status and error code).
 */
export async function sendText(
  deps: Deps,
  o: { orderId: string; phone: string | null; consentAt: string | null; optedOutAt: string | null },
  body: string,
): Promise<SmsOutcome> {
  const done = async (outcome: SmsOutcome, detail: Record<string, unknown> = {}): Promise<SmsOutcome> => {
    await deps.db.addOrderEvent(o.orderId, `sms_${outcome}`, detail).catch(() => {});
    return outcome;
  };
  try {
    if (o.optedOutAt) return await done('opted_out');
    if (!o.phone || !o.consentAt) return await done('skipped');
    if (!(await deps.db.getOwnerSettings()).smsEnabled) return await done('skipped');
    const sid = deps.env('TWILIO_ACCOUNT_SID');
    const token = deps.env('TWILIO_AUTH_TOKEN');
    const from = deps.env('TWILIO_FROM');
    if (!sid || !token || !from) return await done('skipped');

    const res = await deps.fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${sid}:${token}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: o.phone, From: from, Body: body }).toString(),
      signal: AbortSignal.timeout(10_000), // a hung Twilio must not hold up the caller: a timeout is 'failed'
    });
    if (res.ok) return await done('sent');
    const code = ((await res.json().catch(() => null)) as { code?: unknown } | null)?.code;
    if (code === TWILIO_UNSUBSCRIBED) {
      await deps.db.markSmsOptedOut(o.orderId);
      return await done('opted_out');
    }
    console.error('sms_failed', res.status, code ?? '');
    return await done('failed', { status: res.status, ...(typeof code === 'number' ? { code } : {}) });
  } catch {
    console.error('sms_failed', 'exception');
    return await done('failed');
  }
}
