import { afterEach, expect, it, vi } from 'vitest';
import { LiveAccountStore, accountDocId } from '../liveAccountStore';
import type { UserAccount } from '../../src/services/authService';

const makeAccount = (username: string, role: string, extra: Partial<UserAccount> = {}): UserAccount => ({
  username,
  name: username.toUpperCase(),
  role: role as any,
  initials: username.slice(0, 2).toUpperCase(),
  avatarColor: 'bg-blue-600',
  passwordHash: 'hash',
  ...extra,
});

afterEach(() => vi.useRealTimers());

it('serves reads and directory from the single live snapshot with zero fallback reads after confirmation', async () => {
  let onNext!: (snapshot: any) => void;
  const unsub = vi.fn();
  const onSnapshot = vi.fn((next: any) => {
    onNext = next;
    return unsub;
  });
  const db: any = { collection: vi.fn(() => ({ onSnapshot })) };
  const fallbackReadAccount = vi.fn(async () => null);
  const fallbackListDirectory = vi.fn(async () => []);

  const store = new LiveAccountStore(() => db, { fallbackReadAccount, fallbackListDirectory });
  store.start();
  expect(onSnapshot).toHaveBeenCalledTimes(1);
  expect(store.isConfirmed()).toBe(false);

  // Before confirmation, falls back to direct read
  await store.readAccount('admin');
  expect(fallbackReadAccount).toHaveBeenCalledTimes(1);

  // Confirm initial snapshot
  const admin = makeAccount('admin', 'Administrador');
  onNext({
    docs: [{ id: accountDocId('admin'), data: () => admin }],
  });
  expect(store.isConfirmed()).toBe(true);

  // Subsequent reads and directory listing hit memory only (0 extra fallback calls)
  expect(await store.readAccount('ADMIN')).toEqual(admin);
  expect(await store.readAccount('missing')).toBeNull();
  const dir = await store.listDirectory();
  expect(dir).toEqual([{ username: 'admin', name: 'ADMIN', initials: 'AD', avatarColor: 'bg-blue-600' }]);
  expect(fallbackReadAccount).toHaveBeenCalledTimes(1);
  expect(fallbackListDirectory).toHaveBeenCalledTimes(0);

  store.close();
  expect(unsub).toHaveBeenCalledTimes(1);
  expect(store.isConfirmed()).toBe(false);
});

it('reflects permission updates and account deletions immediately from snapshot updates', async () => {
  let onNext!: (snapshot: any) => void;
  const db: any = { collection: () => ({ onSnapshot: (next: any) => { onNext = next; return vi.fn(); } }) };
  const store = new LiveAccountStore(() => db, {
    fallbackReadAccount: vi.fn(async () => null),
    fallbackListDirectory: vi.fn(async () => []),
  });
  store.start();

  onNext({ docs: [{ id: accountDocId('alice'), data: () => makeAccount('alice', 'Coordinador') }] });
  expect((await store.readAccount('alice'))?.role).toBe('Coordinador');

  // Role downgraded
  onNext({ docs: [{ id: accountDocId('alice'), data: () => makeAccount('alice', 'Auxiliar') }] });
  expect((await store.readAccount('alice'))?.role).toBe('Auxiliar');

  // Account deleted
  onNext({ docs: [] });
  expect(await store.readAccount('alice')).toBeNull();
  store.close();
});

it('falls back to direct reads and propagates quota/permission errors if the listener disconnects', async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let onError!: (err: any) => void;
  let onNext!: (snap: any) => void;
  const onSnapshot = vi.fn((next: any, err: any) => {
    onNext = next;
    onError = err;
    return vi.fn();
  });
  const db: any = { collection: () => ({ onSnapshot }) };
  const quotaErr = Object.assign(new Error('Quota exceeded'), { code: 8 });
  const fallbackReadAccount = vi.fn().mockRejectedValue(quotaErr);

  try {
    const store = new LiveAccountStore(() => db, {
      fallbackReadAccount,
      fallbackListDirectory: vi.fn(async () => { throw quotaErr; }),
      retryDelayMs: 30_000,
    });
    store.start();
    onNext({ docs: [{ id: accountDocId('admin'), data: () => makeAccount('admin', 'Administrador') }] });
    expect(store.isConfirmed()).toBe(true);

    // Listener disconnects with error
    onError(quotaErr);
    expect(store.isConfirmed()).toBe(false);

    // Must fall back and propagate the real error instead of serving stale memory
    await expect(store.readAccount('admin')).rejects.toThrow('Quota exceeded');
    expect(fallbackReadAccount).toHaveBeenCalledTimes(1);
    expect(onSnapshot).toHaveBeenCalledTimes(1);

    // After cooldown expires, listener reconnects
    vi.advanceTimersByTime(30_000);
    await expect(store.readAccount('admin')).rejects.toThrow('Quota exceeded');
    expect(onSnapshot).toHaveBeenCalledTimes(2);
    store.close();
  } finally {
    warn.mockRestore();
  }
});
