import {
  TEXT_EXTENSIONS, BINARY_EXTENSIONS, classifyExtension, extensionForAttachment,
  GENERIC_BINARY_MIME, safeAttachmentExt, isGenericBinary, isInlineServableMime,
} from '../../shared/artifact-kinds.mjs';
export {
  TEXT_EXTENSIONS, BINARY_EXTENSIONS, classifyExtension, extensionForAttachment,
  GENERIC_BINARY_MIME, safeAttachmentExt, isGenericBinary, isInlineServableMime,
};

const PDF_HEADER_WINDOW = 1024;

export function sniffMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 3) return null;
  if (buf.length >= 8
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'image/png';
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff && buf[3] >= 0xc0) return 'image/jpeg';
  if (buf.length >= 6) {
    const head6 = buf.toString('latin1', 0, 6);
    if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  }
  if (buf.length >= 12
    && buf.toString('latin1', 0, 4) === 'RIFF'
    && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 5) {
    const at = buf.toString('latin1', 0, Math.min(buf.length, PDF_HEADER_WINDOW + 5)).indexOf('%PDF-');
    if (at !== -1 && at <= PDF_HEADER_WINDOW) return 'application/pdf';
  }
  return null;
}
