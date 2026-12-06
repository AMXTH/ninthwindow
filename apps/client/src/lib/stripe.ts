/**
 * Stripe.js, loaded only when an order page needs it (Confirm your card), never at page load. The publishable key is
 * the build's VITE_STRIPE_PUBLISHABLE_KEY. Only `confirmCardPayment` is used: it finishes a hold whose PaymentIntent
 * needs the client (3-D Secure, or a card that has to be confirmed again).
 */

type ConfirmResult = { error?: { message?: string }; paymentIntent?: { status?: string } };
type StripeApi = { confirmCardPayment(clientSecret: string, data?: { payment_method: string }): Promise<ConfirmResult> };
declare global {
  interface Window { Stripe?: (key: string) => StripeApi }
}

const SCRIPT = 'https://js.stripe.com/v3';
let load: Promise<StripeApi> | null = null;

export class StripeUnavailable extends Error {
  constructor(readonly reason: 'unconfigured' | 'network') {
    super(`stripe_${reason}`);
  }
}

function stripe(): Promise<StripeApi> {
  const key = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;
  if (!key) return Promise.reject(new StripeUnavailable('unconfigured'));
  if (window.Stripe) return Promise.resolve(window.Stripe(key));
  load ??= new Promise<StripeApi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    const fail = () => { load = null; s.remove(); reject(new StripeUnavailable('network')); };
    s.onload = () => (window.Stripe ? resolve(window.Stripe(key)) : fail());
    s.onerror = fail;
    document.head.append(s);
  });
  return load;
}

/**
 * Confirms the order's hold with Stripe.js, using the card already on the order when there is one. Resolves with the
 * error message Stripe gives the client (safe to show), or null when the card was confirmed.
 */
export async function confirmHold(clientSecret: string, paymentMethod: string | null): Promise<string | null> {
  const s = await stripe();
  const r = await s.confirmCardPayment(clientSecret, paymentMethod ? { payment_method: paymentMethod } : undefined);
  return r.error ? r.error.message || "Your card couldn't be confirmed." : null;
}
