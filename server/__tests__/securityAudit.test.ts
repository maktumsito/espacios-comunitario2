import express from 'express';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { AppSessions, requireReservationWriter } from '../appSession';
import { accountId, registerDataApi } from '../dataApi';
import { hashPassword } from '../passwords';
import { SecurityAuditLogger } from '../securityAudit';
import { SlidingWindowRateLimiter } from '../rateLimiter';
import {
  requireAuthHeaderBeforeLargeBody,
  requireSameOriginForBrowserWrites,
  securityHeadersMiddleware,
} from '../securityHeaders';

const TEST_SECRET = 'synthetic-test-session-secret-32-chars-min';
const TEST_PASS = 'Fictitious-Pass-2026!';

async function createSecurityHarness() {
  const passwordHash = await hashPassword(TEST_PASS);
  const rows = new Map<string, any>([
    ['cristian shute', 'Administrador', true],
    ['other.master', 'Administrador', true],
    ['coordinator', 'Coordinador', false],
    ['reception', 'Recepción', false],
    ['reader', 'Auxiliar', false],
  ].map(([username, role, isMasterAdmin]) => [
    `usuarios_sistema/${accountId(String(username))}`,
    {
      username,
      name: String(username),
      role,
      initials: 'TS',
      avatarColor: 'bg-blue-600',
      email: `${String(username).replace(/\s+/g, '.')}@example.invalid`,
      phone: '+56900000000',
      isMasterAdmin,
      passwordHash,
      sessionVersion: 1,
    },
  ]));

  const snapshot = (path: string): any => ({
    id: path.split('/').at(-1),
    ref: { path },
    exists: rows.has(path),
    data: () => rows.get(path),
    get: (key: string) => rows.get(path)?.[key],
  });
  const read = async (ref: any): Promise<any> =>
    ref.path.split('/').length % 2 === 0
      ? snapshot(ref.path)
      : { docs: [...rows.keys()].filter((p) => p.startsWith(ref.path + '/')).map(snapshot) };

  const db: any = {
    doc: (path: string) => ({
      path,
      id: path.split('/').at(-1),
      get: () => read({ path }),
      set: async (data: any) => { rows.set(path, data); },
    }),
    collection: (path: string) => ({
      path,
      get: () => read({ path }),
      orderBy: () => ({ limit: () => ({ get: () => read({ path }) }) }),
      where: () => ({ get: () => read({ path }) }),
    }),
    getAll: async (...refs: any[]) => Promise.all(refs.map((r) => read(r))),
    batch: () => {
      const ops: (() => void)[] = [];
      return {
        set: (ref: any, data: any, opts?: any) => ops.push(() => rows.set(ref.path, opts?.merge ? { ...rows.get(ref.path), ...data } : data)),
        update: (ref: any, data: any) => ops.push(() => rows.set(ref.path, { ...rows.get(ref.path), ...data })),
        delete: (ref: any) => ops.push(() => rows.delete(ref.path)),
        commit: async () => { ops.forEach((op) => op()); },
      };
    },
    runTransaction: async (cb: any) => {
      const ops: (() => void)[] = [];
      const result = await cb({
        get: read,
        set: (ref: any, data: any) => ops.push(() => rows.set(ref.path, data)),
        update: (ref: any, data: any) => ops.push(() => rows.set(ref.path, { ...rows.get(ref.path), ...data })),
        delete: (ref: any) => ops.push(() => rows.delete(ref.path)),
      });
      ops.forEach((op) => op());
      return result;
    },
  };

  const audit = new SecurityAuditLogger(db);
  const sessions = new AppSessions(
    async (name) => rows.get(`usuarios_sistema/${accountId(name)}`) || null,
    TEST_SECRET,
    undefined,
    undefined,
    audit,
  );
  const app = express();
  app.use(securityHeadersMiddleware({ isProduction: true }));
  app.use(requireSameOriginForBrowserWrites(['https://app.example.invalid']));
  app.use('/api/data/write', requireAuthHeaderBeforeLargeBody, express.json({ limit: '50mb' }));
  app.use(express.json());
  sessions.register(app, async () => [...rows.values()]);
  const stop = registerDataApi(app, db, sessions, audit);
  app.post('/test-writer', sessions.requireAuth, requireReservationWriter, (_req, res) => res.json({ ok: true }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const post = async (path: string, body: any, token = '', headers: Record<string, string> = {}) => {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let json: any = {};
    try { json = text.startsWith('{') ? JSON.parse(text) : {}; } catch { /* ignore */ }
    return { status: response.status, headers: response.headers, ...json };
  };

  const login = (username: string, password = TEST_PASS) =>
    post('/api/auth/session', { username, password });

  return {
    base,
    post,
    login,
    rows,
    audit,
    close: async () => {
      stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Security Audit — Server Controls', () => {
  it('revokes session token immediately upon /api/auth/logout and logs event', async () => {
    const h = await createSecurityHarness();
    try {
      const session = await h.login('reader');
      expect(session.status).toBe(200);
      expect((await h.post('/api/data/read', { path: 'reservas', kind: 'query' }, session.token)).status).toBe(200);

      const logout = await h.post('/api/auth/logout', {}, session.token);
      expect(logout.status).toBe(200);
      expect((await h.post('/api/data/read', { path: 'reservas', kind: 'query' }, session.token)).status).toBe(401);
      expect((await h.post('/api/auth/session/refresh', {}, session.token)).status).toBe(401);
      expect(h.audit.getRecentInMemory().some((e) => e.eventType === 'AUTH_LOGOUT' && e.actor === 'reader')).toBe(true);
    } finally {
      await h.close();
    }
  });

  it('prevents another master admin from resetting Cristian Shute password (SEC-003)', async () => {
    const h = await createSecurityHarness();
    try {
      const otherMaster = await h.login('other.master');
      const res = await h.post('/api/users/password', {
        username: 'cristian shute',
        newPassword: 'Hijacked-Password-999!',
        override: true,
      }, otherMaster.token);
      expect(res.status).toBe(403);
      const stillValid = await h.login('cristian shute', TEST_PASS);
      expect(stillValid.status).toBe(200);
    } finally {
      await h.close();
    }
  });

  it('invalidates existing sessions immediately when user role or permissions are downgraded', async () => {
    const h = await createSecurityHarness();
    try {
      const cristian = await h.login('cristian shute');
      const coord = await h.login('coordinator');
      expect((await h.post('/test-writer', {}, coord.token)).status).toBe(200);

      const downgrade = await h.post('/api/users/save', {
        user: {
          username: 'coordinator',
          name: 'coordinator',
          role: 'Auxiliar',
          canCreateReservations: false,
          canEditReservations: false,
          canDeleteReservations: false,
        },
        originalUsername: 'coordinator',
      }, cristian.token);
      expect(downgrade.status).toBe(200);
      expect((await h.post('/test-writer', {}, coord.token)).status).toBe(401);
    } finally {
      await h.close();
    }
  });

  it('minimizes other users PII for non-manager accounts while preserving self profile', async () => {
    const h = await createSecurityHarness();
    try {
      const reader = await h.login('reader');
      const res = await h.post('/api/data/read', { path: 'usuarios_sistema', kind: 'query' }, reader.token);
      expect(res.status).toBe(200);
      const other = res.docs.find((d: any) => d.data?.username === 'coordinator');
      const self = res.docs.find((d: any) => d.data?.username === 'reader');
      expect(other.data).not.toHaveProperty('email');
      expect(other.data).not.toHaveProperty('phone');
      expect(other.data.passwordHash).toBe('');
      expect(self.data.email).toBe('reader@example.invalid');
    } finally {
      await h.close();
    }
  });

  it('blocks direct writes to security_audit_logs, fcm_notificaciones deletions by non-managers, and cross-origin writes', async () => {
    const h = await createSecurityHarness();
    try {
      const reader = await h.login('reader');
      const reception = await h.login('reception');

      expect((await h.post('/api/data/write', {
        writes: [{ type: 'set', path: 'security_audit_logs/fake', data: { forged: true } }],
      }, reader.token)).status).toBe(403);

      expect((await h.post('/api/data/write', {
        writes: [{ type: 'delete', path: 'fcm_notificaciones/n1' }],
      }, reception.token)).status).toBe(403);

      expect((await h.post('/api/data/write', {
        writes: [{ type: 'set', path: 'fcm_tokens/dev1', data: { token: 't', deviceId: 'd' } }],
      }, reception.token, { Origin: 'https://evil.example.invalid' })).status).toBe(403);

      expect((await h.post('/api/data/write', { writes: [] })).status).toBe(401);
    } finally {
      await h.close();
    }
  });

  it('enforces security response headers including CSP and COOP allow-popups', async () => {
    const h = await createSecurityHarness();
    try {
      const res = await h.post('/api/auth/session', { username: 'reader', password: 'wrong' });
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    } finally {
      await h.close();
    }
  });

  it('prevents global brute-force DoS on unrelated accounts with bounded sliding window limiter', () => {
    const limiter = new SlidingWindowRateLimiter(10);
    for (let i = 0; i < 10; i++) {
      limiter.check(`attacker-${i}`, 5, 60_000, 1000);
    }
    const legit = limiter.check('legit-user', 5, 60_000, 1000);
    expect(legit.allowed).toBe(true);
  });

  it('detects brute-force anomalies and redacts secrets from security audit entries', async () => {
    const audit = new SecurityAuditLogger(null);
    for (let i = 0; i < 5; i++) {
      const entry = await audit.log({
        eventType: 'AUTH_LOGIN_FAILURE',
        actor: 'target-user',
        outcome: 'failure',
        ip: '198.51.100.10',
        details: { password: 'should-never-appear', token: 'secret-token', attempt: i + 1 },
      });
      expect(JSON.stringify(entry)).not.toContain('should-never-appear');
      expect(JSON.stringify(entry)).not.toContain('secret-token');
      if (i === 4) expect(entry.anomaly).toBe(true);
    }
  });
});
