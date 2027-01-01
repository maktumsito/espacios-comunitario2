// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
const journal = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../reservationOperationJournal', () => ({readPendingOperations: journal.read}));
import { getCleanableCacheEntries, purgeLocalStorageCache } from '../storageService';
import {
  RESERVATION_CACHE_KEY,
  RESERVATION_CACHE_META_KEY,
  RESERVATION_LEGACY_CACHE_KEYS,
} from '../../utils/cacheKeys';
beforeEach(() => {localStorage.clear(); journal.read.mockResolvedValue([]);});

it('previews and removes only disposable cache keys, preserving sessions, drafts, imports and audit', async () => {
  const preserved = [
    'espacios_auth_user',
    'espacios_auth_token_v2',
    'reservation_pending_operations_v1',
    'reservation_draft_new',
    'cc_audit_changelog_v1',
    'cc_temp_import_cache',
    'other_application',
  ];
  preserved.forEach(key => localStorage.setItem(key, 'preserve'));
  const cleanable = [
    RESERVATION_CACHE_KEY,
    RESERVATION_CACHE_META_KEY,
    RESERVATION_LEGACY_CACHE_KEYS[0],
    'reservations_cache',
  ];
  cleanable.forEach(key => localStorage.setItem(key, 'disposable cache'));

  expect(getCleanableCacheEntries().map(entry => entry.key).sort()).toEqual([...cleanable].sort());
  const result = await purgeLocalStorageCache();
  expect(result.freedBytes).toBeGreaterThan(0);
  cleanable.forEach(key => expect(localStorage.getItem(key)).toBeNull());
  preserved.forEach(key => expect(localStorage.getItem(key)).toBe('preserve'));
});

it('refuses cleanup when pending writes exist or the journal cannot be read', async () => {
  localStorage.setItem(RESERVATION_CACHE_KEY, 'preserve until checked');
  journal.read.mockResolvedValueOnce([{id:'pending'}]);
  await expect(purgeLocalStorageCache()).rejects.toThrow('pendientes');
  journal.read.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
  await expect(purgeLocalStorageCache()).rejects.toThrow('IndexedDB unavailable');
  expect(localStorage.getItem(RESERVATION_CACHE_KEY)).toBe('preserve until checked');
});
