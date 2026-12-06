import { describe, expect, it } from 'vitest';
import { prepareImage } from './images.ts';

async function canvasFile(w: number, h: number, type: string, name: string): Promise<File> {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3ccf9a';
  g.fillRect(0, 0, w, h);
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), type, 0.95));
  return new File([blob], name, { type });
}

/** Inserts a fake Exif APP1 segment (with GPS-ish text) right after the JPEG SOI marker. */
async function withExif(f: File): Promise<File> {
  const src = new Uint8Array(await f.arrayBuffer());
  const payload = new TextEncoder().encode('Exif\0\0GPSLatitude=51.5');
  const len = payload.length + 2;
  const seg = new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...payload]);
  const out = new Uint8Array(src.length + seg.length);
  out.set(src.subarray(0, 2));
  out.set(seg, 2);
  out.set(src.subarray(2), 2 + seg.length);
  return new File([out], 'photo.jpg', { type: 'image/jpeg' });
}

const ascii = (b: Uint8Array) => Array.from(b, (x) => String.fromCharCode(x)).join('');

describe('prepareImage', () => {
  it('resizes a 3000x2000 PNG to 1600x1067 JPEG', async () => {
    const r = await prepareImage(await canvasFile(3000, 2000, 'image/png', 'a.png'));
    if ('error' in r) throw new Error(r.error);
    expect([r.width, r.height]).toEqual([1600, 1067]);
    expect(r.blob.type).toBe('image/jpeg');
    const head = new Uint8Array(await r.blob.arrayBuffer());
    expect([head[0], head[1]]).toEqual([0xff, 0xd8]);
  });

  it('does not upscale small images', async () => {
    const r = await prepareImage(await canvasFile(400, 300, 'image/png', 's.png'));
    if ('error' in r) throw new Error(r.error);
    expect([r.width, r.height]).toEqual([400, 300]);
  });

  it('refuses non-image types', async () => {
    const r = await prepareImage(new File([new Uint8Array(10)], 'a.pdf', { type: 'application/pdf' }));
    expect(r).toEqual({ error: 'type' });
  });

  it('falls back to the extension when type is empty, and flattens transparency on white', async () => {
    const c = document.createElement('canvas');
    c.width = 20; c.height = 20; // fully transparent
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    const r = await prepareImage(new File([blob], 't.png', { type: '' }));
    if ('error' in r) throw new Error(r.error);
    const bmp = await createImageBitmap(r.blob);
    const g = Object.assign(document.createElement('canvas'), { width: 20, height: 20 }).getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    expect(Array.from(g.getImageData(10, 10, 1, 1).data.slice(0, 3)).every((v) => v > 240)).toBe(true);
    expect(await prepareImage(new File([new Uint8Array(5)], 'x.pdf', { type: '' }))).toEqual({ error: 'type' });
  });

  it('refuses files over 10 MB', async () => {
    const r = await prepareImage(new File([new Uint8Array(40 * 1024 * 1024)], 'big.png', { type: 'image/png' }));
    expect(r).toEqual({ error: 'size' });
  });

  it('strips EXIF/GPS from the output', async () => {
    const input = await withExif(await canvasFile(800, 600, 'image/jpeg', 'p.jpg'));
    expect(ascii(new Uint8Array(await input.arrayBuffer()).subarray(0, 200))).toContain('Exif');
    const r = await prepareImage(input);
    if ('error' in r) throw new Error(r.error);
    const all = ascii(new Uint8Array(await r.blob.arrayBuffer()));
    expect(all).not.toContain('Exif');
    expect(all).not.toContain('GPSLatitude');
  });

  it('returns decode for undecodable data (HEIC in Chromium)', async () => {
    const r = await prepareImage(new File([new Uint8Array(100)], 'x.heic', { type: 'image/heic' }));
    expect(r).toMatchObject({ error: 'decode', message: 'Please share it as a JPEG or screenshot' });
  });
});
