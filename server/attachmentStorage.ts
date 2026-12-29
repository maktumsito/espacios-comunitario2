import { createHash } from 'node:crypto';
import { getStorage } from 'firebase-admin/storage';
import config from '../firebase-applet-config.json';
import { isEmulatorDatabaseEnabled, isServerDatabaseEnabled, serverApp } from './database';
import { MAX_ATTACHMENT_BYTES, verifyAttachmentMagicBytes } from '../src/utils/attachmentSecurity';
import type { CommitmentLetterAttachment } from '../src/types';

export const STORAGE_PATH_REGEX = /^commitment_letters\/[\w.-]+\/[\w.-]+$/;
const DATA_URL_REGEX = /^data:(application\/pdf|image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

export function isAttachmentStorageEnabled(): boolean {
  return (
    !isEmulatorDatabaseEnabled() &&
    isServerDatabaseEnabled() &&
    Boolean(config.storageBucket) &&
    process.env.ENABLE_ATTACHMENT_STORAGE !== 'false'
  );
}

function getBucket() {
  return getStorage(serverApp()).bucket(config.storageBucket);
}

function sanitizeSegment(raw: string, maxLen = 80): string {
  const cleaned = raw.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'file').slice(0, maxLen);
}

export function buildCommitmentLetterPath(reservationId: string, filename: string, buffer: Buffer): string {
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const safeResId = sanitizeSegment(reservationId, 80);
  const safeName = sanitizeSegment(filename, 80);
  return `commitment_letters/${safeResId}/${hash}_${safeName}`;
}

/**
 * Offloads a base64 commitment letter attachment from Firestore to Cloud Storage.
 * Falls back safely to inline storage if Cloud Storage is disabled or upload fails,
 * so reservation saves are never blocked by bucket IAM misconfiguration.
 */
export async function offloadCommitmentLetter(
  reservationId: string,
  attachment: CommitmentLetterAttachment,
  options?: { bucket?: any; enabled?: boolean },
): Promise<CommitmentLetterAttachment> {
  const enabled = options?.enabled ?? isAttachmentStorageEnabled();
  if (!enabled || !attachment?.dataUrl || attachment.storagePath) {
    return attachment;
  }

  const match = DATA_URL_REGEX.exec(attachment.dataUrl.trim());
  if (!match) return attachment;

  const mime = match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > MAX_ATTACHMENT_BYTES) {
    return attachment;
  }
  if (!verifyAttachmentMagicBytes(new Uint8Array(buffer.subarray(0, 16)), mime)) {
    return attachment;
  }

  const storagePath = buildCommitmentLetterPath(reservationId, attachment.name || 'carta.pdf', buffer);
  try {
    const bucket = options?.bucket ?? getBucket();
    await bucket.file(storagePath).save(buffer, {
      contentType: mime,
      resumable: false,
      metadata: {
        cacheControl: 'private, max-age=31536000',
        metadata: { reservationId },
      },
    });
    return {
      ...attachment,
      dataUrl: '',
      storagePath,
    };
  } catch (err) {
    console.warn('[AttachmentStorage] Upload failed; keeping attachment inline:', (err as Error)?.message || err);
    return attachment;
  }
}

export async function downloadCommitmentLetterAsDataUrl(
  storagePath: string,
  fallbackMime = 'application/pdf',
  options?: { bucket?: any },
): Promise<string> {
  if (!STORAGE_PATH_REGEX.test(storagePath)) {
    throw new Error('Ruta de archivo adjunto no válida.');
  }
  const bucket = options?.bucket ?? getBucket();
  const file = bucket.file(storagePath);
  const [buffer] = await file.download();
  let mime = fallbackMime;
  if (typeof file.getMetadata === 'function') {
    try {
      const [meta] = await file.getMetadata();
      if (typeof meta?.contentType === 'string' && meta.contentType) {
        mime = meta.contentType;
      }
    } catch {
      // Keep fallback mime
    }
  }
  return `data:${mime};base64,${Buffer.from(buffer).toString('base64')}`;
}

export async function deleteCommitmentLetter(
  storagePath: string | undefined,
  options?: { bucket?: any },
): Promise<void> {
  if (!storagePath || !STORAGE_PATH_REGEX.test(storagePath)) return;
  try {
    const bucket = options?.bucket ?? getBucket();
    await bucket.file(storagePath).delete({ ignoreNotFound: true });
  } catch (err) {
    console.warn('[AttachmentStorage] Best-effort delete failed:', (err as Error)?.message || err);
  }
}
