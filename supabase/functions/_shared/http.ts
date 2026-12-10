// 5173: vite dev server, 4173: vite preview (the built site, locally)
export const ALLOWED_ORIGINS = ['https://ninthwindow.app', 'http://localhost:5173', 'http://localhost:4173'];

/** Which request origins get CORS headers. */
export type OriginRule = (origin: string) => boolean;
export const isSiteOrigin: OriginRule = (o) => ALLOWED_ORIGINS.includes(o);

/** A client app's origin: `https://nw-xxxxxxxxxx.pages.dev` or a preview/branch alias `https://<x>.nw-xxxxxxxxxx.pages.dev`.
 * Group 2 is the app's slug (the Cloudflare Pages project). Only `client-notes` accepts these origins. */
export const APP_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)?(nw-[a-z]{10})\.pages\.dev$/;
export const isAppOrigin: OriginRule = (o) => APP_ORIGIN_RE.test(o);
/** The app slug behind an app origin, or null when the origin is not a client app's. */
export function appSlugFromOrigin(origin: string | null | undefined): string | null {
  return origin ? APP_ORIGIN_RE.exec(origin)?.[2] ?? null : null;
}

export function corsHeaders(origin?: string | null, methods = 'POST, OPTIONS', allow: OriginRule = isSiteOrigin): Record<string, string> {
  const h: Record<string, string> = { Vary: 'Origin' };
  if (origin && allow(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Headers'] = 'content-type, authorization, apikey';
    h['Access-Control-Allow-Methods'] = methods;
  }
  return h;
}

/** JSON response. Pass the request Origin to get CORS headers (allowed origins only: the site's, or `allow`'s). */
export function json(body: unknown, status = 200, origin?: string | null, allow: OriginRule = isSiteOrigin): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...corsHeaders(origin, undefined, allow) },
  });
}

export function clientIp(req: Request): string {
  return req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0].trim()
    ?? 'unknown';
}

const MAX_BODY = 256 * 1024;

/** Parses a JSON object body; returns null if missing, longer than `max` characters or not an object. Never logs it. */
export async function readJson(req: Request, max = MAX_BODY): Promise<Record<string, unknown> | null> {
  try {
    const text = await req.text();
    if (text.length > max) return null;
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** Wraps a POST handler (`{ get: true }`: GET as well) with preflight, method check and a no-detail 500 on unexpected errors.
 * `origins` replaces the site's origins for CORS (client-notes: client app origins only). */
export function endpoint(
  name: string, fn: (req: Request, origin: string | null) => Promise<Response>, opts: { get?: boolean; origins?: OriginRule } = {},
) {
  const allow = opts.origins ?? isSiteOrigin;
  return async (req: Request): Promise<Response> => {
    const origin = req.headers.get('origin');
    const methods = opts.get ? 'GET, POST, OPTIONS' : 'POST, OPTIONS';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(origin, methods, allow) });
    if (req.method !== 'POST' && !(opts.get && req.method === 'GET')) return json({ error: 'method_not_allowed' }, 405, origin, allow);
    try {
      return await fn(req, origin);
    } catch {
      console.error('fn_error', name); // never the error message, body, token or email
      return json({ error: 'server_error' }, 500, origin, allow);
    }
  };
}
