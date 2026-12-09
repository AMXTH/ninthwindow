import { describe, expect, it } from 'vitest';
import { MAX_BYTES, MAX_FILES, base64Of, dropFile, filePath, keepFile, keptFile, pickable, safeName, sizeWords } from './attachments.ts';

const file = (name: string, size: number) => new File([new Uint8Array(size)], name);

describe('attachments', () => {
  it('makes names safe for a repo path, keeping the extension', () => {
    expect(safeName('Screen shot 1 (final).PNG')).toBe('screen-shot-1-final.png');
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('.env')).toBe('env');
    expect(safeName('😀.jpg')).toBe('file.jpg');
  });

  it('puts each file under its day, note and id', () => {
    expect(filePath('n1', { id: 'f2', name: 'A B.pdf', type: '', size: 1 }, Date.parse('2026-12-09T23:00:00Z'))).toBe('notes/2026-12-09/n1-f2-a-b.pdf');
  });

  it('says sizes in KB or MB', () => {
    expect(sizeWords(40_000)).toBe('39 KB');
    expect(sizeWords(10)).toBe('1 KB');
    expect(sizeWords(2_500_000)).toBe('2.4 MB');
  });

  it(`takes at most ${MAX_FILES} files a note, each up to 10 MB, and says what it left out`, () => {
    const big = file('huge.mov', MAX_BYTES + 1);
    const r = pickable([file('a.png', 10), big, file('b.png', 10), file('c.png', 10)], 3);
    expect(r.ok.map((f) => f.name)).toEqual(['a.png', 'b.png']);
    expect(r.refused).toBe('Left out huge.mov: over 10.0 MB; 1 more: 5 files a note at most');
    expect(pickable([file('a.png', 10)], 0).refused).toBe('');
  });

  it('keeps a file on the device until it is dropped', async () => {
    await keepFile('n1', 'f1', new Blob(['hello']));
    expect(await (await keptFile('n1', 'f1'))?.text()).toBe('hello');
    await dropFile('n1', 'f1');
    expect(await keptFile('n1', 'f1')).toBeUndefined();
  });

  it('reads a file as base64 for GitHub', async () => {
    expect(await base64Of(new Blob(['png-bytes']))).toBe(btoa('png-bytes'));
  });
});
