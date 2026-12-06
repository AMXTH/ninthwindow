const MAX_BYTES = 10 * 1024 * 1024;
const MAX_EDGE = 1600;
const EXT_TYPES: Record<string, string> = {
  heic: 'image/heic', heif: 'image/heif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
};
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

export type PreparedImage = { blob: Blob; width: number; height: number };
export type ImageError = { error: 'type' | 'size' } | { error: 'decode'; message?: string };

/**
 * Validates, decodes, downsizes (1600 px long edge) and re-encodes as JPEG 0.85.
 * Re-encoding through a canvas drops all metadata, including EXIF and GPS.
 */
export async function prepareImage(file: File): Promise<PreparedImage | ImageError> {
  // Some browsers (notably for HEIC) report an empty type; fall back to the extension.
  const type = file.type.toLowerCase() || (EXT_TYPES[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? '');
  if (!TYPES.includes(type)) return { error: 'type' };
  if (file.size > MAX_BYTES) return { error: 'size' };

  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return { error: 'decode', message: 'Please share it as a JPEG or screenshot' };
  }
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    const width = Math.max(1, Math.round(bmp.width * scale));
    const height = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext('2d');
    if (!g) return { error: 'decode', message: 'Please share it as a JPEG or screenshot' };
    g.fillStyle = '#ffffff'; // JPEG has no alpha: avoid black where PNG/WebP is transparent
    g.fillRect(0, 0, width, height);
    g.drawImage(bmp, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    if (!blob) return { error: 'decode', message: 'Please share it as a JPEG or screenshot' };
    return { blob, width, height };
  } finally {
    bmp.close();
  }
}
