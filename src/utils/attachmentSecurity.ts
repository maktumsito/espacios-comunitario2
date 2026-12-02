export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type AllowedAttachmentMimeType = (typeof ALLOWED_ATTACHMENT_MIME_TYPES)[number];

export const MAX_ATTACHMENT_BYTES = 4.5 * 1024 * 1024;
export const MAX_ATTACHMENT_DATAURL_LENGTH = 850_000;

const SAFE_ATTACHMENT_DATA_URL_REGEX =
  /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,[A-Za-z0-9+/=]+$/;

/**
 * Validates that an attachment Data URL is strictly one of the allowed binary
 * formats (PDF, JPEG, PNG, WEBP) encoded as base64 without HTML/SVG/scripts.
 */
export function isSafeAttachmentDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 30 || value.length > MAX_ATTACHMENT_DATAURL_LENGTH) return false;
  return SAFE_ATTACHMENT_DATA_URL_REGEX.test(value);
}

/**
 * Sanitizes an uploaded or displayed attachment filename, removing path
 * separators, traversal sequences, quotes, and control characters.
 */
export function sanitizeAttachmentFilename(name: unknown): string {
  const raw = typeof name === 'string' ? name : '';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\]+/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/["'<>|:*?]/g, '')
    .trim()
    .slice(0, 200);
  return cleaned || 'documento_adjunto';
}

/**
 * Verifies real binary file signatures (magic bytes) to prevent MIME spoofing
 * (e.g. HTML/SVG renamed to .jpg or .pdf).
 */
export function verifyAttachmentMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
  if (!bytes || bytes.length < 4) return false;
  const normalized = (mimeType || '').toLowerCase().trim();

  if (normalized === 'application/pdf') {
    // %PDF-
    return bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d;
  }
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (normalized === 'image/png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (normalized === 'image/webp') {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  return false;
}

/**
 * Converts a validated attachment Data URL into a typed Blob for safe rendering
 * and download via object URLs without HTML injection.
 */
export function dataUrlToSafeBlob(dataUrl: string): Blob | null {
  if (!isSafeAttachmentDataUrl(dataUrl)) return null;
  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex <= 5) return null;
  const header = dataUrl.slice(5, commaIndex);
  const mimeType = header.split(';')[0];
  const base64 = dataUrl.slice(commaIndex + 1);
  try {
    let bytes: Uint8Array;
    if (typeof atob === 'function') {
      const binary = atob(base64);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
    } else {
      bytes = new Uint8Array(Buffer.from(base64, 'base64'));
    }
    if (!verifyAttachmentMagicBytes(bytes, mimeType)) {
      return null;
    }
    return new Blob([bytes as unknown as BlobPart], { type: mimeType });
  } catch {
    return null;
  }
}

/**
 * Escapes HTML metacharacters to prevent stored/reflected XSS when generating
 * HTML emails or standalone printable HTML documents.
 */
export function escapeHtml(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('`', '&#96;');
}

/**
 * Validates that an email address is safe to embed in a mailto: link without
 * query parameter injection (?cc=, &body=, CRLF, etc.).
 */
export function isSafeMailtoEmail(email: unknown): email is string {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if (/[\r\n\0\s?&#<>\\]/.test(trimmed)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

/**
 * Validates that a navigation path is strictly a relative same-origin path
 * (blocks protocol-relative //evil.com, javascript:, external URLs, and backslashes).
 */
export function isSafeSameOriginPath(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(url)) return false;
  return true;
}
