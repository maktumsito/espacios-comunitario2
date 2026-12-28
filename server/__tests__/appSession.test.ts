import crypto from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { AppSessions, requireReservationWriter } from '../appSession';
import type { UserAccount } from '../../src/services/authService';

const account = { username: 'reader', name: 'Usuario Lector', role: 'Auxiliar', initials: 'UL', avatarColor: 'bg-blue-600', email: 'reader@example.com',
  passwordHash: 'scrypt$'+'01'.repeat(16)+'$'+crypto.scryptSync('password','01'.repeat(16),64).toString('hex'),
  canCreateReservations: false, canEditReservations: false, canDeleteReservations: false } as UserAccount;
afterEach(() => vi.useRealTimers());
async function withSession(run: (base: string, read: ReturnType<typeof vi.fn>) => Promise<void>, google?: (token: string) => Promise<string | null>, directory = vi.fn(async () => [account]), migrate?: (account: UserAccount, password: string) => Promise<UserAccount>, findGoogleUsername?: (email: string) => Promise<string | null>) {
  const read = vi.fn(async () => account);
  const sessions = new AppSessions(read, 'test-session-key-at-least-32-characters', google, migrate);
  const app = express(); app.use(express.json()); sessions.register(app, directory, findGoogleUsername);
  app.get('/protected', sessions.requireAuth, (req, res) => res.json((req as any).user));
  app.post('/write', sessions.requireAuth, requireReservationWriter, (_req, res) => res.json({ success: true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, read); }
  finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}
const login = async (base: string, password = 'password') => {
  const response = await fetch(`${base}/api/auth/session`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reader', password, role: 'Administrador' }) });
  return { status: response.status, ...await response.json() };
};

it('lists selectable users without a session while withholding secrets and permissions', async () => {
  await withSession(async base => {
    const response = await fetch(`${base}/api/auth/users`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ success: true, users: [{ username: 'reader', name: 'Usuario Lector', initials: 'UL', avatarColor: 'bg-blue-600' }] });
    expect((await fetch(`${base}/protected`)).status).toBe(401);
    expect((await login(base, 'wrong')).status).toBe(401);
  });
});

it('reports a failed directory read instead of returning an empty list', async () => {
  const directory = vi.fn().mockRejectedValue(new Error('Database unavailable'));
  await withSession(async base => {
    const response = await fetch(`${base}/api/auth/users`);
    expect(response.status).toBe(503);
    expect((await response.json()).success).toBe(false);
  }, undefined, directory);
});

it('keeps Cristian Shute in the directory and omits only the lowercase Google account', async () => {
  const primary = { ...account, username: 'cristian shute', name: 'Cristian Shute' };
  const google = { ...account, username: 'cristianshute@gmail.com', name: 'cristian shute' };
  await withSession(async base => {
    const response = await fetch(`${base}/api/auth/users`);
    const { users } = await response.json();
    expect(users.map((user: UserAccount) => user.username)).toEqual([primary.username, account.username]);
  }, undefined, vi.fn(async () => [google, account, primary]));
});

it('rejects legacy client tokens and tampering, and never treats a password hash as the password', async () => {
  await withSession(async base => {
    const forged = Buffer.from(JSON.stringify({ u: 'reader', r: 'Administrador', t: Date.now() })).toString('base64');
    for (const token of [forged, 'arbitrary-long-token-with-more-than-20-characters']) {
      expect((await fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
    }
    expect((await login(base, account.passwordHash)).status).toBe(401);
    const session = await login(base);
    expect(session.user).not.toHaveProperty('passwordHash');
    expect((await fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${session.token}tampered` } })).status).toBe(401);
    expect((await fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${session.token}` } })).status).toBe(200);
    expect((await fetch(`${base}/write`, { method: 'POST', headers: { Authorization: `Bearer ${session.token}` } })).status).toBe(403);
  });
});

it('deduplicates account reads, rechecks revocation and expires sessions', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  await withSession(async (base, read) => {
    const session = await login(base);
    read.mockImplementation(async () => { await new Promise(resolve => setTimeout(resolve, 30)); return account; });
    await Promise.all(Array.from({ length: 6 }, () => fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${session.token}` } })));
    expect(read).toHaveBeenCalledTimes(2);
    read.mockResolvedValueOnce(null as any);
    expect((await fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${session.token}` } })).status).toBe(401);
    vi.advanceTimersByTime(60 * 60_000);
    expect((await fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${session.token}` } })).status).toBe(401);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

it('limits repeated failed passwords on the server', async () => {
  await withSession(async base => {
    for (let count = 0; count < 5; count++) expect((await login(base, 'wrong')).status).toBe(401);
    expect((await login(base)).status).toBe(429);
  });
});

it('reports an exhausted Firestore quota, throttles failed checks and never authorizes with stale permissions', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const logging = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await withSession(async (base, read) => {
      const session = await login(base);
      const headers = { Authorization: `Bearer ${session.token}` };
      read.mockRejectedValue(Object.assign(new Error('Read quota exceeded'), { code: 8 }));
      const response = await fetch(`${base}/protected`, { headers });
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('60');
      expect(await response.json()).toMatchObject({ success: false, code: 'auth-backend-quota-exceeded', error: expect.stringContaining('cuota') });
      await Promise.all(Array.from({ length: 5 }, () => fetch(`${base}/write`, { method: 'POST', headers })));
      expect(read).toHaveBeenCalledTimes(2);
      expect(logging).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60_000);
      read.mockResolvedValue(account);
      expect((await fetch(`${base}/protected`, { headers })).status).toBe(200);
      expect((await fetch(`${base}/write`, { method: 'POST', headers })).status).toBe(403);
    });
  } finally { logging.mockRestore(); }
});

it('distinguishes missing server database permissions from invalid client credentials', async () => {
  const logging = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await withSession(async (base, read) => {
      const session = await login(base);
      read.mockRejectedValue(Object.assign(new Error('Service account denied'), { code: 7 }));
      const response = await fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${session.token}` } });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'auth-backend-permission-denied', error: expect.stringContaining('servidor') });
      expect((await fetch(`${base}/protected`, { headers: { Authorization: 'Bearer invalid' } })).status).toBe(401);
    });
  } finally { logging.mockRestore(); }
});

const legacyAccount = { ...account, passwordHash: crypto.createHash('sha256').update('espacios_community_salt_2026:password').digest('hex') };
it('upgrades a correctly verified legacy password before issuing a session without widening permissions', async () => {
  const upgraded = { ...account, sessionVersion: 1 };
  const migrate = vi.fn(async () => upgraded);
  await withSession(async (base, read) => {
    read.mockResolvedValue(legacyAccount);
    expect((await login(base, 'wrong')).status).toBe(401);
    expect((await login(base, legacyAccount.passwordHash)).status).toBe(401);
    expect(migrate).not.toHaveBeenCalled();
    const confirmed = await login(base);
    expect(confirmed.status).toBe(200);
    expect(migrate).toHaveBeenCalledExactlyOnceWith(legacyAccount, 'password');
    expect(confirmed.user.canEditReservations).toBe(false);
    expect(confirmed.user).not.toHaveProperty('passwordHash');
    read.mockResolvedValue(upgraded);
    expect((await fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${confirmed.token}` } })).status).toBe(200);
    expect((await fetch(`${base}/write`, { method: 'POST', headers: { Authorization: `Bearer ${confirmed.token}` } })).status).toBe(403);
  }, undefined, undefined, migrate);
});

it('does not issue a session if migration persistence fails', async () => {
  const migrate = vi.fn().mockRejectedValue(new Error('Database unavailable'));
  await withSession(async (base, read) => {
    read.mockResolvedValue(legacyAccount);
    const result = await login(base);
    expect(result.status).toBe(503);
    expect(result).not.toHaveProperty('token');
  }, undefined, undefined, migrate);
});

it('rejects legacy credentials when no migration is configured', async () => {
  await withSession(async (base, read) => {
    read.mockResolvedValue(legacyAccount);
    expect((await login(base)).status).toBe(401);
  });
});

it('renews an active session beyond twelve hours but rejects an unrenewed credential after one hour', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  await withSession(async base => {
    let { token } = await login(base);
    let expiresAt = 0;
    for (let count = 0; count < 16; count++) {
      vi.advanceTimersByTime(50 * 60_000);
      const response = await fetch(`${base}/api/auth/session/refresh`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      expect(response.status).toBe(200);
      ({ token, expiresAt } = await response.json());
    }
    expect(expiresAt - Date.now()).toBe(60 * 60_000);
    vi.advanceTimersByTime(60 * 60_000);
    expect((await fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
  });
});

it('issues Google sessions only for verified identities with the registered exact email', async () => {
  const verify = vi.fn().mockResolvedValueOnce('attacker@example.com').mockResolvedValueOnce('reader@example.com');
  await withSession(async base => {
    const request = () => fetch(`${base}/api/auth/google-session`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reader', idToken: 'verified-by-provider' }) });
    expect((await request()).status).toBe(403);
    const confirmed = await (await request()).json();
    expect(confirmed.user.canEditReservations).toBe(false);
    expect(confirmed.user).not.toHaveProperty('passwordHash');
    expect(confirmed.token).toContain('.');
  }, verify);
});

it('identifies missing server credentials during login without exposing internal error details', async () => {
  await withSession(async (base, read) => {
    read.mockRejectedValue(new Error('Could not load the default credentials. Internal path /private/key.json'));
    const result = await login(base);
    expect(result.status).toBe(503);
    expect(result.code).toBe('credentials-missing');
    expect(JSON.stringify(result)).not.toContain('/private/key.json');
  });
});

it('resolves Google login by verified email when the existing username differs', async () => {
  const findGoogleUsername = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(account.username);
  await withSession(async base => {
    const request = () => fetch(`${base}/api/auth/google-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: 'verified-by-provider' }),
    });
    expect((await request()).status).toBe(403);
    const confirmed = await (await request()).json();
    expect(findGoogleUsername).toHaveBeenCalledWith(account.email);
    expect(confirmed.user).toMatchObject({ username: account.username, role: account.role });
    expect(confirmed.user).not.toHaveProperty('passwordHash');
  }, async () => account.email ?? null, undefined, undefined, findGoogleUsername);
});
