export class ImageFormatError extends Error {}
/** The internal representation is a data URL; old raw-base64 histories remain readable. */
export function imagePayload(input: string): {mime: string; base64: string; dataUrl: string} {
  const encoded = input.startsWith('data:') ? /^data:[^,]*;base64,([\s\S]*)$/i.exec(input)?.[1] : input;
  if (!encoded) throw new ImageFormatError('Missing base64 image data.');
  const base64 = encoded.replace(/[\t\n\r ]/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1)
    throw new ImageFormatError('Invalid base64 image data.');
  let header: string;
  try { header = atob(base64.slice(0, 24).replace(/=+$/, '')); }
  catch { throw new ImageFormatError('Invalid base64 image data.'); }
  const mime = header.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png'
    : header.startsWith('\xff\xd8\xff') ? 'image/jpeg'
    : header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP' ? 'image/webp' : null;
  if (!mime) throw new ImageFormatError('Unsupported image format. Use PNG, JPEG, or WebP.');
  return {mime, base64, dataUrl:`data:${mime};base64,${base64}`};
}
