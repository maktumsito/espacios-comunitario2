import { expect, it, vi } from 'vitest';
import {
  STORAGE_PATH_REGEX,
  buildCommitmentLetterPath,
  downloadCommitmentLetterAsDataUrl,
  offloadCommitmentLetter,
} from '../attachmentStorage';
import type { CommitmentLetterAttachment } from '../../src/types';

// Minimal valid PDF header bytes (%PDF-1.4)
const VALID_PDF_BYTES = Buffer.from('%PDF-1.4\n%fake-content-for-unit-test\n', 'latin1');
const VALID_PDF_DATA_URL = `data:application/pdf;base64,${VALID_PDF_BYTES.toString('base64')}`;

const sampleAttachment = (overrides: Partial<CommitmentLetterAttachment> = {}): CommitmentLetterAttachment => ({
  name: 'Carta Firmada.pdf',
  type: 'application/pdf',
  size: VALID_PDF_BYTES.length,
  dataUrl: VALID_PDF_DATA_URL,
  uploadedAt: '2026-12-29T10:00:00.000Z',
  ...overrides,
});

it('builds a safe deterministic Cloud Storage path matching STORAGE_PATH_REGEX', () => {
  const path = buildCommitmentLetterPath('RES/1234', 'Carta Firmada (v2).pdf', VALID_PDF_BYTES);
  expect(path).toMatch(STORAGE_PATH_REGEX);
  expect(path.startsWith('commitment_letters/RES_1234/')).toBe(true);
});

it('offloads a valid PDF attachment to Cloud Storage and clears inline dataUrl', async () => {
  const save = vi.fn(async () => undefined);
  const bucket = { file: vi.fn(() => ({ save })) };
  const result = await offloadCommitmentLetter('RES_1', sampleAttachment(), { bucket, enabled: true });

  expect(save).toHaveBeenCalledTimes(1);
  expect(result.dataUrl).toBe('');
  expect(result.storagePath).toMatch(STORAGE_PATH_REGEX);
  expect(result.name).toBe('Carta Firmada.pdf');
});

it('falls back safely to inline dataUrl if Cloud Storage upload fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const save = vi.fn(async () => {
      throw new Error('Permission denied on bucket');
    });
    const bucket = { file: vi.fn(() => ({ save })) };
    const input = sampleAttachment();
    const result = await offloadCommitmentLetter('RES_1', input, { bucket, enabled: true });

    expect(result).toEqual(input);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

it('downloads a stored commitment letter as a dataUrl and rejects invalid storage paths', async () => {
  const bucket = {
    file: vi.fn(() => ({
      download: vi.fn(async () => [VALID_PDF_BYTES]),
      getMetadata: vi.fn(async () => [{ contentType: 'application/pdf' }]),
    })),
  };

  const dataUrl = await downloadCommitmentLetterAsDataUrl(
    'commitment_letters/RES_1/0123456789abcdef_carta.pdf',
    'application/pdf',
    { bucket },
  );
  expect(dataUrl).toBe(VALID_PDF_DATA_URL);

  await expect(
    downloadCommitmentLetterAsDataUrl('../secret/file.pdf', 'application/pdf', { bucket }),
  ).rejects.toThrow(/no válida/i);
});
