import express from 'express';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { AppSessions } from '../appSession';
import { registerGoogleEmergencyLogin } from '../googleEmergencyLogin';
import type { UserAccount } from '../../src/services/authService';

const account = { username: 'ana', name: 'Ana', role: 'Auxiliar', email: 'ana@example.com', passwordHash: '' } as UserAccount;
const origin = 'https://calendar.example.com';
const redirectUri = origin + '/api/auth/google/callback';

async function withServer(run: (base: string, google: ReturnType<typeof vi.fn>) => Promise<void>) {
  const app = express();
  const google = vi.fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'google-test-token' }))
    .mockResolvedValueOnce(Response.json({ email: account.email, email_verified: true }));
  const sessions = new AppSessions(async name => name === account.username ? account : null, 'local-test-secret');
  registerGoogleEmergencyLogin(app, { clientId: 'test-client', clientSecret: 'test-secret', redirectUri },
    sessions, async email => email === account.email ? account.username : null, google as typeof fetch);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth/google`, google);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

it('redirects to Google and completes an app session for the existing account using its verified email', async () => {
  await withServer(async (base, google) => {
    const start = await fetch(base + '/start', { redirect: 'manual' });
    const url = new URL(start.headers.get('location')!);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('scope')).toBe('openid email');
    expect(url.searchParams.get('redirect_uri')).toBe(redirectUri);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const flow = start.headers.getSetCookie()[0];
    expect(flow).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const query = new URLSearchParams({ code: 'provider-code', state: url.searchParams.get('state')! });
    const callback = await fetch(base + '/callback?' + query, {
      redirect: 'manual', headers: { Cookie: flow.split(';')[0] },
    });
    expect(callback.headers.get('location')).toBe('/?googleAccess=ready');
    expect(google).toHaveBeenCalledTimes(2);
    const cookie = callback.headers.getSetCookie().find(value => value.startsWith('__Host-calendario-google-session='))!;
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const complete = (requestOrigin: string) => fetch(base + '/complete', {
      method: 'POST', headers: { Cookie: cookie.split(';')[0], Origin: requestOrigin },
    });
    expect((await complete('https://another.example.com')).status).toBe(403);
    const response = await complete(origin);
    const session = await response.json();
    expect(response.status).toBe(200);
    expect(session.user).toMatchObject({ username: account.username, role: account.role });
    expect(session.user).not.toHaveProperty('passwordHash');
    expect(response.headers.getSetCookie()[0]).toContain('__Host-calendario-google-session=;');
  });
});

it('rejects an unmatched OAuth state without exchanging the code', async () => {
  await withServer(async (base, google) => {
    const start = await fetch(base + '/start', { redirect: 'manual' });
    const callback = await fetch(base + '/callback?code=provider-code&state=wrong', {
      redirect: 'manual', headers: { Cookie: start.headers.getSetCookie()[0].split(';')[0] },
    });
    expect(callback.headers.get('location')).toBe('/?googleAccess=failed');
    expect(google).not.toHaveBeenCalled();
  });
});
