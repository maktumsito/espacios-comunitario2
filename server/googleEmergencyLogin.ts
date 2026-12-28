import { createHash, randomBytes } from 'node:crypto';
import type { Express, Request } from 'express';
import type { AppSessions } from './appSession';
import { SlidingWindowRateLimiter } from './rateLimiter';
import { extractClientIp } from './securityAudit';

const ROOT = '/api/auth/google';
const FLOW_COOKIE = '__Host-calendario-google-flow';
const SESSION_COOKIE = '__Host-calendario-google-session';
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
const googleTimeoutMs = 8_000;

type GoogleEmergencyConfig = { clientId: string; clientSecret: string; redirectUri: string };

export function googleEmergencyConfig(): GoogleEmergencyConfig | null {
  const clientId = process.env.GOOGLE_EMERGENCY_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_EMERGENCY_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_EMERGENCY_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    if (url.protocol !== 'https:' || url.pathname !== ROOT + '/callback' ||
        url.search || url.hash || url.username || url.password) return null;
    return { clientId, clientSecret, redirectUri };
  } catch {
    return null;
  }
}

function cookie(req: Request, name: string): string {
  return req.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(name + '='))?.slice(name.length + 1) ?? '';
}

export function registerGoogleEmergencyLogin(app: Express, config: GoogleEmergencyConfig,
  sessions: AppSessions, findUsername: (email: string) => Promise<string | null>, request = fetch) {
  const origin = new URL(config.redirectUri).origin;
  const rateLimiter = new SlidingWindowRateLimiter(5000);
  app.use(ROOT, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  app.get(ROOT + '/start', (req, res) => {
    if (!rateLimiter.check(extractClientIp(req), 15, 60_000).allowed) {
      return res.status(429).send('Demasiados intentos. Vuelve a intentarlo en un minuto.');
    }
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    res.cookie(FLOW_COOKIE, [state, verifier, Date.now() + 10 * 60_000].join('.'), { ...cookieOptions, maxAge: 10 * 60_000 });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      response_type: 'code',
      scope: 'openid email',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    res.redirect(303, url.toString());
  });

  app.get(ROOT + '/callback', async (req, res) => {
    const [state, verifier, expiresAt] = cookie(req, FLOW_COOKIE).split('.');
    res.clearCookie(FLOW_COOKIE, cookieOptions);
    const finish = (status: 'ready' | 'cancelled' | 'denied' | 'failed') => {
      res.redirect(303, '/?googleAccess=' + status);
    };
    if (!state || !verifier || !Number.isFinite(Number(expiresAt)) || Number(expiresAt) <= Date.now() ||
        state !== req.query.state) return finish('failed');
    if (req.query.error === 'access_denied') return finish('cancelled');
    const code = req.query.code;
    if (typeof code !== 'string' || !code || code.length > 4096) return finish('failed');
    try {
      const tokens = await request('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: config.redirectUri,
          client_id: config.clientId, client_secret: config.clientSecret,
        }),
        signal: AbortSignal.timeout(googleTimeoutMs),
      });
      if (!tokens.ok) return finish('failed');
      const { access_token: accessToken } = await tokens.json();
      if (typeof accessToken !== 'string' || !accessToken) return finish('failed');
      const profile = await request('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(googleTimeoutMs),
      });
      if (!profile.ok) return finish('failed');
      const { email, email_verified: verified } = await profile.json();
      if (verified !== true || typeof email !== 'string') return finish('denied');
      const session = await sessions.createGoogleSession(email, findUsername, req);
      if (!session) return finish('denied');
      res.cookie(SESSION_COOKIE, session.token, { ...cookieOptions, maxAge: 60_000 });
      finish('ready');
    } catch {
      finish('failed');
    }
  });

  app.post(ROOT + '/complete', (req, res, next) => {
    if (req.get('origin') !== origin) return res.sendStatus(403);
    const token = cookie(req, SESSION_COOKIE);
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    if (!token) return res.sendStatus(401);
    req.headers.authorization = `Bearer ${token}`;
    next();
  }, sessions.requireAuth, (req, res) => {
    const session = req as Request & {
      user?: import('../src/services/authService').AuthUser & { u: string; r: string };
      sessionStartedAt?: number;
    };
    if (!session.user || !session.sessionStartedAt || Date.now() - session.sessionStartedAt > 60_000) return res.sendStatus(401);
    const { u: _username, r: _role, ...user } = session.user;
    res.json({ success: true, user, token: req.get('authorization')!.slice('Bearer '.length) });
  });
}
