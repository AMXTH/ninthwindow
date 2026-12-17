import type { Page, Route } from '@playwright/test';

export const FUNCTIONS = 'https://fn.test/functions/v1';
export const AUTH = 'https://sb.test/auth/v1';
export const ACCESS_TOKEN = 'e2e-owner-access-token';

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization, apikey, x-client-info, x-supabase-api-version',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
};
const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });

const USER = {
  id: '11111111-2222-3333-4444-555555555555', aud: 'authenticated', role: 'authenticated', email: 'owner@example.test',
  app_metadata: {}, user_metadata: {}, created_at: '2026-12-01T00:00:00Z',
};
const session = () => ({
  access_token: ACCESS_TOKEN, refresh_token: 'e2e-refresh', token_type: 'bearer', expires_in: 3600,
  expires_at: 4_000_000_000, user: USER, // far ahead: a test may fix the page clock (page.clock.install) years from now
});

/** A call the app made to a mocked owner function or to Supabase Auth. */
export type Call = { path: string; method: string; auth: string | null; body: unknown };
type Reply = { status?: number; json?: unknown };

/**
 * Replaces the browser's fingerprint prompt (WebAuthn) with a stub that answers at once, as if the owner touched the
 * sensor: no real authenticator is ever needed. Supabase Auth's passkey endpoints are mocked by `mockAuth`.
 */
const WEBAUTHN_STUB = `
(() => {
  const b64 = (s) => btoa(s).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  const fake = (json) => Object.assign(Object.create(PublicKeyCredential.prototype), { toJSON: () => json });
  navigator.credentials.get = async () => {
    if (window.__passkeyCancel) throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');
    return fake({ id: 'cred-1', rawId: 'cred-1', type: 'public-key', clientExtensionResults: {},
      response: { authenticatorData: b64('a'), clientDataJSON: b64('{}'), signature: b64('s'), userHandle: b64('u') } });
  };
  navigator.credentials.create = async () => fake({ id: 'cred-1', rawId: 'cred-1', type: 'public-key', clientExtensionResults: {},
    response: { attestationObject: b64('o'), clientDataJSON: b64('{}'), transports: ['internal'] } });
})();`;

export type AuthOpts = {
  /** What Supabase says to a passkey sign-in: a session (default), or passkeys not switched on. */
  passkey?: 'ok' | 'disabled';
  /** The account's passkeys (GET /passkeys), for the offer after an email-link sign-in. */
  passkeys?: unknown[];
};

/** Mocks Supabase Auth (sb.test) and stubs the fingerprint prompt. Returns the calls made. */
export async function mockAuth(page: Page, opts: AuthOpts = {}): Promise<Call[]> {
  const calls: Call[] = [];
  await page.addInitScript(WEBAUTHN_STUB);
  await page.route(`${AUTH}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const path = new URL(req.url()).pathname.replace('/auth/v1', '');
    calls.push({ path, method: req.method(), auth: req.headers()['authorization'] ?? null, body: req.postDataJSON?.() ?? null });
    if (path.startsWith('/passkeys/authentication/') && opts.passkey === 'disabled') {
      return json(route, 404, { code: 404, error_code: 'not_found', msg: 'Not Found' });
    }
    switch (path) {
      case '/passkeys/authentication/options':
        return json(route, 200, { challenge_id: 'ch-1', options: { challenge: 'Y2hhbGxlbmdlLWNoYWxsZW5nZQ', rpId: 'localhost', userVerification: 'required', timeout: 60000 } });
      case '/passkeys/authentication/verify':
        return json(route, 200, session());
      case '/passkeys/registration/options':
        return json(route, 200, { challenge_id: 'ch-2', options: {
          challenge: 'Y2hhbGxlbmdlLWNoYWxsZW5nZQ', rp: { id: 'localhost', name: 'NinthWindow' },
          user: { id: 'dXNlci0x', name: USER.email, displayName: 'Owner' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, timeout: 60000 } });
      case '/passkeys/registration/verify':
        return json(route, 200, { id: 'pk-1', friendly_name: 'Phone', created_at: '2026-12-08T00:00:00Z' });
      case '/passkeys':
        return json(route, 200, opts.passkeys ?? [{ id: 'pk-1' }]);
      case '/user':
        return json(route, 200, USER);
      case '/logout':
        return route.fulfill({ status: 204, headers: cors });
      default:
        return json(route, 404, { msg: 'not mocked' });
    }
  });
  return calls;
}

/** Mocks the owner functions on fn.test. `handlers` answer by function name; unlisted ones answer 200 {}. */
export async function mockFunctions(page: Page, handlers: Record<string, (body: unknown) => Reply> = {}): Promise<Call[]> {
  const calls: Call[] = [];
  await page.route(`${FUNCTIONS}/*`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const name = new URL(req.url()).pathname.split('/').pop()!;
    const body = req.postDataJSON?.() ?? null;
    calls.push({ path: name, method: req.method(), auth: req.headers()['authorization'] ?? null, body });
    const r = handlers[name]?.(body) ?? {};
    return json(route, r.status ?? 200, r.json ?? {});
  });
  return calls;
}

/** The address of an email-link sign-in, as Supabase sends the owner back to /floor/ (implicit flow). */
export const LINK_HASH = `#access_token=${ACCESS_TOKEN}&expires_in=3600&refresh_token=e2e-refresh&token_type=bearer&type=magiclink`;

/** Where the mocked signed URLs of a draft's mockup live (the Supabase origin, allowed for images by the Floor's CSP). */
export const MOCKUP_FILES = 'https://sb.test/storage/v1/object/sign/brief-mockups';
const SHOT = (title: string, accent: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844" viewBox="0 0 390 844">
<rect width="390" height="844" fill="#f4f7f2"/><rect y="0" width="390" height="120" fill="${accent}"/>
<text x="24" y="90" font-family="sans-serif" font-size="34" font-weight="700" fill="#fff">${title}</text>
<rect x="24" y="160" width="342" height="96" rx="18" fill="#fff"/><rect x="24" y="276" width="342" height="96" rx="18" fill="#fff"/>
<rect x="24" y="392" width="342" height="96" rx="18" fill="#fff"/><rect x="24" y="740" width="342" height="64" rx="32" fill="${accent}"/></svg>`;

/**
 * A draft's mockup as owner-order answers it (status running, ready or failed). Ready carries two shots and the
 * designed PDF, served by `mockMockupFiles`.
 */
export const MOCKUP = {
  running: { status: 'running', shots: [], pdfUrl: null, screens: ['Today', 'Shelf'] },
  failed: { status: 'failed', shots: [], pdfUrl: null, screens: ['Today', 'Shelf'] },
  ready: {
    status: 'ready', shots: [`${MOCKUP_FILES}/o/d7-b3/shot-1.png?token=t1`, `${MOCKUP_FILES}/o/d7-b3/shot-2.png?token=t2`],
    pdfUrl: `${MOCKUP_FILES}/o/d7-b3/brief.pdf?token=t3`, screens: ['Today', 'Shelf'],
  },
} as const;

/** Serves the mockup's signed files: each shot a small phone screen picture, the PDF a stub. Returns the paths asked for. */
export async function mockMockupFiles(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route(`${MOCKUP_FILES}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    asked.push(path);
    if (path.endsWith('.pdf')) return route.fulfill({ status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.7\n%%EOF\n' });
    const n = path.endsWith('shot-1.png') ? 0 : 1;
    return route.fulfill({ status: 200, headers: { 'content-type': 'image/svg+xml' }, body: SHOT(['Today', 'Shelf'][n]!, ['#2f7d4f', '#3b6ea8'][n]!) });
  });
  return asked;
}
