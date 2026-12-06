import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { createStripe, formEncode, STRIPE_API_VERSION, signStripePayload, StripeError, verifyStripeSignature } from './stripe.ts';

const SECRET = 'whsec_test_secret';
const NOW = 1_796_000_000;

Deno.test('signature: valid, any v1 matches, wrong secret, tampered body, stale or future timestamp, junk header', async () => {
  const body = '{"id":"evt_1"}';
  const header = await signStripePayload(body, SECRET, NOW);
  assert(await verifyStripeSignature(body, header, SECRET, NOW));
  assert(await verifyStripeSignature(body, `t=${NOW},v1=${'0'.repeat(64)},${header.split(',')[1]}`, SECRET, NOW), 'second v1 accepted');
  assert(await verifyStripeSignature(body, header, SECRET, NOW + 300), 'tolerance is 300 s');
  assert(!(await verifyStripeSignature(body, header, SECRET, NOW + 301)), 'stale');
  assert(!(await verifyStripeSignature(body, header, SECRET, NOW - 301)), 'future');
  assert(!(await verifyStripeSignature(body, header, 'whsec_other', NOW)));
  assert(!(await verifyStripeSignature(body + ' ', header, SECRET, NOW)));
  assert(!(await verifyStripeSignature(body, header.replace('v1=', 'v0='), SECRET, NOW)), 'v0 is ignored');
  for (const h of [null, '', 'garbage', `t=abc,v1=${'a'.repeat(64)}`, `v1=${header.split('v1=')[1]}`]) {
    assert(!(await verifyStripeSignature(body, h, SECRET, NOW)), `rejects ${h}`);
  }
  assert(!(await verifyStripeSignature(body, header, '', NOW)), 'empty secret never verifies');
});

Deno.test('formEncode flattens nested objects and arrays like Stripe expects', () => {
  const p = formEncode({ mode: 'payment', line_items: [{ quantity: 1, price_data: { unit_amount: 1500 } }], off_session: true, skip: undefined });
  assertEquals([...p.entries()], [
    ['mode', 'payment'], ['line_items[0][quantity]', '1'], ['line_items[0][price_data][unit_amount]', '1500'], ['off_session', 'true'],
  ]);
});

Deno.test('client: bearer key, form body, Idempotency-Key, 402 carries the payment_intent, ids are validated', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const f = ((url: string, init: RequestInit) => {
    seen.push({ url, init });
    if (init.method === 'POST') {
      return Promise.resolve(Response.json({ error: { type: 'card_error', code: 'card_declined', payment_intent: { id: 'pi_x', status: 'requires_payment_method' } } }, { status: 402 }));
    }
    return Promise.resolve(Response.json({ id: 'pi_x', status: 'requires_capture' }));
  }) as unknown as typeof fetch;
  const s = createStripe('sk_test_123', f);
  assertEquals((await s.retrievePaymentIntent('pi_x')).status, 'requires_capture');
  const err = await assertRejects(() => s.createPaymentIntent({ amount: 100 }, 'hold-1'), StripeError);
  assertEquals([err.status, err.code, err.paymentIntent?.id], [402, 'card_declined', 'pi_x']);
  assert(!err.message.includes('sk_test'));
  const h = seen[1].init.headers as Record<string, string>;
  assertEquals(h.authorization, 'Bearer sk_test_123');
  assertEquals(h['idempotency-key'], 'hold-1');
  assertEquals(h['stripe-version'], STRIPE_API_VERSION);
  assertEquals((seen[0].init.headers as Record<string, string>)['stripe-version'], STRIPE_API_VERSION);
  assertEquals(h['content-type'], 'application/x-www-form-urlencoded');
  assertEquals(seen[1].init.body, 'amount=100');
  await assertRejects(() => s.retrievePaymentIntent('../customers/cus_1'));
});
