import { assertEquals } from 'jsr:@std/assert@1';

/**
 * Deployed code imports npm:/jsr: packages only at an exact version (deno.json has lock:false because the edge runtime
 * cannot read Deno's v5 lock file, so the specifier is the only pin). A floating `@2` would let each deploy bundle
 * whatever release is newest. Test files are not deployed and may float.
 */
Deno.test('every npm:/jsr: import in deployed function code is pinned to an exact version', async () => {
  const root = new URL('..', import.meta.url);
  const floating: string[] = [];
  for await (const dir of Deno.readDir(root)) {
    if (!dir.isDirectory) continue;
    for await (const f of Deno.readDir(new URL(`${dir.name}/`, root))) {
      if (!f.isFile || !f.name.endsWith('.ts') || f.name.endsWith('.test.ts') || f.name === 'orderTestKit.ts') continue;
      const src = await Deno.readTextFile(new URL(`${dir.name}/${f.name}`, root));
      for (const m of src.matchAll(/['"]((?:npm|jsr):(?:@[^/'"]+\/)?[^@'"]+)@([^'"/]+)/g)) {
        if (!/^\d+\.\d+\.\d+$/.test(m[2])) floating.push(`${dir.name}/${f.name}: ${m[1]}@${m[2]}`);
      }
      for (const m of src.matchAll(/['"]((?:npm|jsr):(?:@[^/'"]+\/)?[^@'"/]+)['"]/g)) floating.push(`${dir.name}/${f.name}: ${m[1]} (no version)`);
    }
  }
  assertEquals(floating, []);
});
