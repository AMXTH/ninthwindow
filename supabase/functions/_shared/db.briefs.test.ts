import { assertEquals } from 'jsr:@std/assert@1';
import { createDb } from './db.ts';

Deno.test('uploadBriefPdf writes to the private briefs bucket with x-upsert: true', async () => {
  const calls: { url: string; method: string; upsert: string | null; type: string | null }[] = [];
  const f = ((input: Request | string, init?: RequestInit) => {
    const r = new Request(input, init);
    calls.push({ url: r.url, method: r.method, upsert: r.headers.get('x-upsert'), type: r.headers.get('content-type') });
    return Promise.resolve(Response.json({ Key: 'briefs/o/v1.pdf' }));
  }) as unknown as typeof fetch;
  const db = createDb('https://proj.supabase.co', 'service-key', f);
  await db.uploadBriefPdf('11111111-2222-3333-4444-555555555555/v2.pdf', new TextEncoder().encode('%PDF-1.7'));
  assertEquals(calls.length, 1);
  assertEquals(calls[0]!.url, 'https://proj.supabase.co/storage/v1/object/briefs/11111111-2222-3333-4444-555555555555/v2.pdf');
  assertEquals(calls[0]!.upsert, 'true');
  assertEquals(calls[0]!.type, 'application/pdf');
});
