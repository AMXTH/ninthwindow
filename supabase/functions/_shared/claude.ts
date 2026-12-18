const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-haiku-5-5';
const TOOL = 'submit_cards';

/**
 * The content-free code for a refused call: claude_credit when the account is out of credit,
 * claude_limit when it hit its monthly spend limit, else
 * claude_http_<status> (e.g. claude_http_400, claude_http_401, claude_http_429, claude_http_529). Reads only the
 * API's own error message, never logs it.
 */
export async function httpCode(res: Response): Promise<string> {
  let msg = '';
  try {
    const body = await res.json();
    msg = typeof body?.error?.message === 'string' ? body.error.message : '';
  } catch { /* no body */ }
  if (/credit balance/i.test(msg)) return 'claude_credit';
  if (/usage limit|spend limit|spending limit/i.test(msg)) return 'claude_limit';
  return `claude_http_${Number.isInteger(res.status) ? res.status : 0}`;
}

/**
 * One forced tool call to Claude; returns the tool_use input, or throws on any failure
 * (error message is a content-free code: claude_no_key | claude_credit | claude_limit | claude_http_<status> | claude_timeout | claude_network | claude_invalid). Never logs the key, prompts or responses.
 * The key comes from ANTHROPIC_API_KEY via `apiKey` (the handler reads env).
 */
export async function callClaude(
  system: string,
  user: string,
  schema: object,
  fetchFn: typeof fetch = fetch,
  apiKey: string = Deno.env.get('ANTHROPIC_API_KEY') ?? '',
  timeoutMs = 20_000,
): Promise<unknown> {
  if (!apiKey) throw new Error('claude_no_key');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetchFn(ENDPOINT, {
        method: 'POST',
        signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 4096,
          system,
          messages: [{ role: 'user', content: user }],
          tools: [{ name: TOOL, description: 'Return the summary cards.', input_schema: schema }],
          tool_choice: { type: 'tool', name: TOOL },
        }),
      });
    } catch (e) {
      const n = (e as { name?: string })?.name;
      throw new Error(n === 'AbortError' || n === 'TimeoutError' ? 'claude_timeout' : 'claude_network');
    }
    if (!res.ok) throw new Error(await httpCode(res));
    let data: { content?: unknown };
    try {
      data = await res.json();
    } catch {
      throw new Error('claude_invalid');
    }
    const block = (Array.isArray(data?.content) ? data.content : []).find(
      (b: { type?: string; name?: string }) => b?.type === 'tool_use' && b?.name === TOOL,
    );
    if (!block || typeof block.input !== 'object' || block.input === null) throw new Error('claude_invalid');
    return block.input;
  } finally {
    clearTimeout(timer);
  }
}

/** The server-side refusal fallback (with `fallbacks: 'default'` in the body). */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * One structured-output call (no tools: forced tool_choice is a 400 on the newer models): adaptive thinking, the
 * answer as JSON matching `schema` through output_config.format, and the server-side refusal fallback. Returns the
 * parsed JSON of the text block. Throws the same content-free codes as callClaude, plus claude_refusal
 * (stop_reason 'refusal') and claude_truncated (stop_reason 'max_tokens'). Never logs the key, prompts or responses.
 */
export async function callClaudeJson(
  o: { model: string; system: string; content: unknown[]; schema: object; maxTokens: number; effort: 'low' | 'medium' | 'high'; timeoutMs: number },
  fetchFn: typeof fetch = fetch,
  apiKey: string = Deno.env.get('ANTHROPIC_API_KEY') ?? '',
): Promise<unknown> {
  if (!apiKey) throw new Error('claude_no_key');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetchFn(ENDPOINT, {
        method: 'POST',
        signal: ctl.signal,
        headers: {
          'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-beta': FALLBACK_BETA,
        },
        body: JSON.stringify({
          model: o.model,
          max_tokens: o.maxTokens,
          system: o.system,
          messages: [{ role: 'user', content: o.content }],
          thinking: { type: 'adaptive' },
          output_config: { effort: o.effort, format: { type: 'json_schema', schema: o.schema } },
          fallbacks: 'default',
        }),
      });
    } catch (e) {
      const n = (e as { name?: string })?.name;
      throw new Error(n === 'AbortError' || n === 'TimeoutError' ? 'claude_timeout' : 'claude_network');
    }
    if (!res.ok) throw new Error(await httpCode(res));
    let data: { stop_reason?: unknown; content?: unknown };
    try {
      data = await res.json();
    } catch (e) {
      const n = (e as { name?: string })?.name;
      throw new Error(n === 'AbortError' || n === 'TimeoutError' ? 'claude_timeout' : 'claude_invalid');
    }
    if (data?.stop_reason === 'refusal') throw new Error('claude_refusal');
    if (data?.stop_reason === 'max_tokens') throw new Error('claude_truncated');
    // thinking blocks may come first; the answer is the text block
    const block = (Array.isArray(data?.content) ? data.content : []).find((b: { type?: string }) => b?.type === 'text');
    if (!block || typeof block.text !== 'string') throw new Error('claude_invalid');
    try {
      return JSON.parse(block.text);
    } catch {
      throw new Error('claude_invalid');
    }
  } finally {
    clearTimeout(timer);
  }
}
