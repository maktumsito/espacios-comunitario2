import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readStorageJson,
  readStorageString,
  removeStorageItem,
  writeStorageJson,
  writeStorageString,
} from '../safeStorage';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (key) => (store.has(key) ? store.get(key)! : null),
    key: (index) => Array.from(store.keys())[index] ?? null,
    removeItem: (key) => { store.delete(key); },
    setItem: (key, value) => { store.set(key, String(value)); },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('safeStorage', () => {
  it('reads and writes strings and JSON', () => {
    vi.stubGlobal('localStorage', createMemoryStorage());

    expect(writeStorageString('k', 'v')).toBe(true);
    expect(readStorageString('k')).toBe('v');

    expect(writeStorageJson('json', { a: 1 })).toBe(true);
    expect(readStorageJson('json', null)).toEqual({ a: 1 });

    expect(removeStorageItem('k')).toBe(true);
    expect(readStorageString('k')).toBeNull();
  });

  it('returns the fallback when JSON is corrupt', () => {
    const memory = createMemoryStorage();
    memory.setItem('broken', '{not-json');
    vi.stubGlobal('localStorage', memory);

    expect(readStorageJson('broken', ['fallback'])).toEqual(['fallback']);
  });

  it('never throws when storage is unavailable or quota is exceeded', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(readStorageString('k')).toBeNull();
    expect(readStorageJson('k', { ok: true })).toEqual({ ok: true });
    expect(writeStorageString('k', 'v')).toBe(false);
    expect(writeStorageJson('k', {})).toBe(false);
    expect(removeStorageItem('k')).toBe(false);

    const failing = createMemoryStorage();
    failing.setItem = () => { throw new Error('QuotaExceededError'); };
    vi.stubGlobal('localStorage', failing);
    expect(writeStorageString('k', 'v')).toBe(false);
    expect(writeStorageJson('k', { a: 1 })).toBe(false);
  });

  it('supports session storage explicitly', () => {
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    expect(writeStorageString('s', '1', 'session')).toBe(true);
    expect(readStorageString('s', 'session')).toBe('1');
    expect(readStorageString('s', 'local')).toBeNull();
  });
});
