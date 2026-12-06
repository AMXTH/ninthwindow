const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-haiku-5-5';
const TOOL = 'submit_cards';

/**
 * One forced tool call to Claude; returns the tool_use input, or throws on any failure
 * (error message is a content-free code: claude_no_key | claude_http | claude_timeout | claude_network | claude_invalid). Never logs the key, prompts or responses.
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
    if (!res.ok) throw new Error('claude_http');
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
