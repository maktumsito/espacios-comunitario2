import crypto from 'node:crypto';
import type { Express, Request, RequestHandler } from 'express';
import type { AuthUser, UserAccount, LoginAccount } from '../src/services/authService';
import { publicProfile,verifyPassword, verifyLegacyPassword } from './passwords';
import { reservationPermission, reservationPermissionKeys } from '../src/utils/userPermissions';
import { SlidingWindowRateLimiter } from './rateLimiter';
import { extractClientIp, extractCorrelationId, type SecurityAuditLogger } from './securityAudit';

const SESSION_MS = 60 * 60_000;
const MAX_SESSION_MS = 7 * 24 * 60 * 60_000;
const DIRECTORY_CACHE_MS = 15_000;
const LOCKOUT_WINDOW_MS = 60_000;
const USER_SPRAY_WINDOW_MS = 5 * 60_000;

function accountReadFailure(error: unknown) {
  if (/Could not load the default credentials|Unable to detect a Project Id/i.test(String((error as any)?.message || ''))) return {
    code: 'credentials-missing', retryAfter: 60,
    message: 'El servidor necesita credenciales de acceso a Firestore. Revisa la configuración del servidor.',
  };
  const code = String((error as any)?.code ?? '').toLowerCase().replace(/_/g, '-');
  if (['8', 'resource-exhausted', '429'].includes(code)) return {
    code: 'auth-backend-quota-exceeded', retryAfter: 60,
    message: 'Firestore alcanzó su cuota de uso. No se pudo verificar el acceso; la operación sigue pendiente. Reintenta cuando se restablezca la cuota.',
  };
  if (['7', 'permission-denied', '16', 'unauthenticated'].includes(code)) return {
    code: 'auth-backend-permission-denied', retryAfter: 60,
    message: 'El servidor no puede acceder a la base de usuarios. Es necesario revisar sus credenciales y permisos de Firestore. La operación sigue pendiente.',
  };
  return {
    code: 'auth-verification-unavailable', retryAfter: 10,
    message: 'No se pudo verificar el acceso porque la base de usuarios no está disponible. La operación sigue pendiente; intenta nuevamente.',
  };
}

export const requireReservationWriter: RequestHandler = (req, res, next) => {
  const user = (req as any).user as AuthUser | undefined;
  const allowed = reservationPermissionKeys.some(key => reservationPermission(user, key));
  if (!allowed) { res.status(403).json({ success: false, error: 'Esta cuenta tiene acceso de solo lectura.' }); return; }
  next();
};
const equal = (left: string, right: string) => {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** API authorization is issued after password verification, not decoded from client claims. */
export class AppSessions {
  private key: string;
  private accounts = new Map<string, { value: UserAccount | null; expiresAt: number }>();
  private pendingAccounts = new Map<string, Promise<UserAccount | null>>();
  private accountFailures = new Map<string, { error: unknown; expiresAt: number }>();
  private loginLimiter = new SlidingWindowRateLimiter(5000);
  private endpointLimiter = new SlidingWindowRateLimiter(5000);
  private revokedTokens = new Map<string, number>();
  private directoryCache: { users: LoginAccount[]; expiresAt: number } | null = null;

  constructor(private readAccount: (username: string) => Promise<UserAccount | null>, secret?: string,
    private verifyGoogleToken?: (token: string) => Promise<string | null>,
    private migrateLegacyPassword?: (account: UserAccount, password: string) => Promise<UserAccount>,
    private securityAudit?: SecurityAuditLogger) {
    if (secret && secret.trim().length > 0) {
      this.key = secret.length >= 32 ? secret : crypto.createHash('sha256').update(secret).digest('hex');
    } else {
      if (process.env.NODE_ENV === 'production') {
        console.warn('[Auth] AUTH_SESSION_SECRET no configurado en producción; se generó una clave efímera.');
      }
      this.key = crypto.randomBytes(32).toString('base64url');
    }
  }

  async account(username: string): Promise<UserAccount | null> {
    const name = username.trim().toLowerCase();
    const cached = this.accounts.get(name);
    if (cached?.value === null && cached.expiresAt > Date.now()) return null;
    const failure = this.accountFailures.get(name);
    if (failure && failure.expiresAt > Date.now()) throw failure.error;
    const pending = this.pendingAccounts.get(name);
    if (pending) return pending;
    const request = this.readAccount(name).then(value => {
      this.accountFailures.delete(name);
      // Keep this small even when callers submit arbitrary usernames.
      if (this.accounts.size >= 100) this.accounts.delete(this.accounts.keys().next().value!);
      // Positive permissions/passwords are rechecked for every protected request.
      if (value === null) this.accounts.set(name, { value, expiresAt: Date.now() + 60_000 });
      else this.accounts.delete(name);
      return value;
    }).catch(error => {
      const failure = accountReadFailure(error);
      if (this.accountFailures.size >= 100) this.accountFailures.delete(this.accountFailures.keys().next().value!);
      this.accountFailures.set(name, { error, expiresAt: Date.now() + failure.retryAfter * 1000 });
      console.error('[Auth] Account verification read failed', { code: (error as any)?.code, message: (error as any)?.message });
      throw error;
    });
    this.pendingAccounts.set(name, request);
    try { return await request; }
    finally { this.pendingAccounts.delete(name); }
  }

  private pruneRevoked(now = Date.now()) {
    if (this.revokedTokens.size < 200) return;
    for (const [jti, exp] of this.revokedTokens) {
      if (exp <= now) this.revokedTokens.delete(jti);
    }
    while (this.revokedTokens.size >= 5000) {
      const oldest = this.revokedTokens.keys().next().value;
      if (oldest === undefined) break;
      this.revokedTokens.delete(oldest);
    }
  }

  private binding(account: UserAccount): string {
    return crypto.createHmac('sha256',this.key).update(`${account.username}:${account.passwordHash}:${(account as any).sessionVersion||0}`).digest('base64url');
  }
  private issue(user: AuthUser, startedAt = Date.now(), version: string): string {
    const body = Buffer.from(JSON.stringify({ u: user.username, startedAt, v: version,
      jti: crypto.randomUUID(), exp: Date.now() + SESSION_MS })).toString('base64url');
    const signature = crypto.createHmac('sha256', this.key).update(body).digest('base64url');
    return `${body}.${signature}`;
  }

  private verify(token: string): { username: string; startedAt: number; version: string; jti?: string; exp: number } | null {
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra || token.length > 2048) return null;
    if (!equal(signature, crypto.createHmac('sha256', this.key).update(body).digest('base64url'))) return null;
    try {
      const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      const now = Date.now();
      if (typeof claims.jti === 'string' && this.revokedTokens.has(claims.jti)) {
        const exp = this.revokedTokens.get(claims.jti)!;
        if (exp > now) return null;
        this.revokedTokens.delete(claims.jti);
      }
      return typeof claims.u === 'string' && typeof claims.v === 'string' && typeof claims.exp === 'number' && claims.exp > now &&
        typeof claims.startedAt === 'number' && claims.startedAt <= now && (now - claims.startedAt) <= MAX_SESSION_MS
        ? { username: claims.u, startedAt: claims.startedAt, version: claims.v, jti: typeof claims.jti === 'string' ? claims.jti : undefined, exp: claims.exp } : null;
    } catch { return null; }
  }
  revokeToken(token: string): void {
    const claims = this.verify(token.replace(/^Bearer\s+/i, '').trim());
    if (claims?.jti) {
      this.pruneRevoked();
      this.revokedTokens.set(claims.jti, claims.exp);
    }
  }
  invalidateAccount(username: string) {
    const name = username.trim().toLowerCase();
    this.accounts.delete(name);
    this.accountFailures.delete(name);
    this.directoryCache = null;
  }
  acceptsAccount(token: string, account: UserAccount | null): boolean {
    const claims=this.verify(token.replace(/^Bearer\s+/i,'').trim());
    return !!claims && !!account && account.username===claims.username && equal(claims.version,this.binding(account));
  }

  async createGoogleSession(email: string, findUsername: (email: string) => Promise<string | null>, req: Request) {
    const verifiedEmail = email.trim().toLowerCase();
    const username = await findUsername(verifiedEmail);
    const account = username ? await this.account(username) : null;
    if (!account || (account.email || account.username).trim().toLowerCase() !== verifiedEmail) return null;
    const { passwordHash: _password, ...user } = publicProfile(account);
    void this.securityAudit?.log({
      eventType: 'AUTH_GOOGLE_SUCCESS', actor: user.username, actorRole: user.role,
      outcome: 'success', ip: extractClientIp(req), correlationId: extractCorrelationId(req),
    });
    return { user, token: this.issue(user, Date.now(), this.binding(account)) };
  }

  readonly requireAuth: RequestHandler = async (req, res, next) => {
    const correlationId = extractCorrelationId(req);
    res.setHeader('X-Correlation-Id', correlationId);
    (req as any).correlationId = correlationId;
    const header = req.get('authorization') || req.get('x-auth-session') || '';
    const claims = this.verify(header.replace(/^Bearer\s+/i, '').trim());
    if (!claims) { res.status(401).json({ success: false, error: 'Sesión no válida o vencida. Inicia sesión nuevamente.' }); return; }
    try {
      const account = await this.account(claims.username);
      if (!account || !equal(claims.version,this.binding(account))) { res.status(401).json({ success: false, error: 'La cuenta o sus credenciales cambiaron. Inicia sesión nuevamente.' }); return; }
      const {passwordHash:_password,...user}=publicProfile(account);
      (req as any).user = { ...user, u: user.username, r: user.role };
      (req as any).sessionStartedAt = claims.startedAt;
      (req as any).sessionBinding = claims.version;
      (req as any).sessionJti = claims.jti;
      (req as any).sessionExp = claims.exp;
      next();
    } catch (error) {
      const failure = accountReadFailure(error);
      res.set('Retry-After', String(failure.retryAfter)).status(503).json({ success: false, error: failure.message, code: failure.code });
    }
  };

  register(app: Express, readLoginAccounts?: () => Promise<LoginAccount[]>,
    findGoogleUsername?: (verifiedEmail: string) => Promise<string | null>) {
    if (readLoginAccounts) app.get('/api/auth/users', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const ip = extractClientIp(req);
      const limitCheck = this.endpointLimiter.check(`users:${ip}`, 60, LOCKOUT_WINDOW_MS);
      if (!limitCheck.allowed) {
        res.set('Retry-After', String(limitCheck.retryAfterSeconds))
          .status(429).json({ success: false, error: 'Demasiadas consultas de usuarios. Espera un momento.' });
        return;
      }
      try {
        if (this.directoryCache && this.directoryCache.expiresAt > Date.now()) {
          res.json({ success: true, users: this.directoryCache.users });
          return;
        }
        const accounts = await readLoginAccounts();
        const users = accounts
          .filter(({ username, name }) => typeof username === 'string' && username.trim() && typeof name === 'string' && name.trim())
          .filter(({ username, name }) => username !== 'cristianshute@gmail.com' || name !== 'cristian shute')
          .map(({ username, name, initials, avatarColor }) => ({ username, name, initials, avatarColor }));
        users.sort((a, b) => a.name.localeCompare(b.name, 'es'));
        this.directoryCache = { users, expiresAt: Date.now() + DIRECTORY_CACHE_MS };
        res.json({ success: true, users });
      } catch {
        res.status(503).json({ success: false, error: 'No se pudo cargar la lista de usuarios. Intenta nuevamente.' });
      }
    });
    app.post('/api/auth/logout', this.requireAuth, (req, res) => {
      res.set('Cache-Control', 'no-store');
      const header = req.get('authorization') || req.get('x-auth-session') || '';
      this.revokeToken(header);
      res.clearCookie('diaguitas_gmail', { path: '/api/email' });
      const user = (req as any).user as AuthUser;
      void this.securityAudit?.log({
        eventType: 'AUTH_LOGOUT',
        actor: user.username,
        actorRole: user.role,
        outcome: 'success',
        ip: extractClientIp(req),
        correlationId: (req as any).correlationId,
      });
      res.json({ success: true });
    });
    app.post('/api/auth/session/refresh', this.requireAuth, (req, res) => {
      res.set('Cache-Control', 'no-store');
      const { u: _username, r: _role, ...user } = (req as any).user;
      const startedAt = (req as any).sessionStartedAt;
      res.json({ success: true, user, token: this.issue(user, startedAt, (req as any).sessionBinding),
        expiresAt: Date.now() + SESSION_MS });
    });
    app.post('/api/auth/google-session', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const ip = extractClientIp(req);
      const correlationId = extractCorrelationId(req);
      const rateCheck = this.endpointLimiter.check(`google:${ip}`, 15, LOCKOUT_WINDOW_MS);
      if (!rateCheck.allowed) {
        res.set('Retry-After', String(rateCheck.retryAfterSeconds))
          .status(429).json({ success: false, error: 'Demasiados intentos. Espera un minuto.', remainingSeconds: rateCheck.retryAfterSeconds });
        return;
      }
      const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
      const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken : '';
      if ((!username && !findGoogleUsername) || username.length > 150 || !idToken || idToken.length > 10_000) {
        res.status(400).json({ success: false, error: 'Identidad de Google no válida.' }); return;
      }
      if (!this.verifyGoogleToken) { res.status(503).json({ success: false, error: 'Verificación de Google no disponible.' }); return; }
      try {
        const email = await this.verifyGoogleToken(idToken);
        if (!email) {
          void this.securityAudit?.log({ eventType: 'AUTH_GOOGLE_FAILURE', actor: username, outcome: 'failure', ip, correlationId, details: { reason: 'unverified_google_token' } });
          res.status(401).json({ success: false, error: 'Google no confirmó la identidad.' }); return;
        }
        const session = await this.createGoogleSession(email, findGoogleUsername ?? (async () => username), req);
        if (!session) {
          void this.securityAudit?.log({ eventType: 'AUTH_GOOGLE_FAILURE', actor: username, outcome: 'denied', ip, correlationId, details: { reason: 'email_mismatch' } });
          res.status(403).json({ success: false, error: 'La cuenta de Google no tiene acceso asignado.' }); return;
        }
        res.json({ success: true, ...session });
      } catch { res.status(503).json({ success: false, error: 'No se pudo verificar la cuenta de Google.' }); }
    });
    app.post('/api/auth/session', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const ip = extractClientIp(req);
      const correlationId = extractCorrelationId(req);
      const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
      if (!username || username.length > 150 || !password || password.length > 256) {
        res.status(400).json({ success: false, error: 'Usuario y contraseña son obligatorios.' }); return;
      }
      const pairKey = `pair:${ip}:${username}`;
      const ipKey = `ip:${ip}`;
      const userKey = `user:${username}`;
      const pairPeek = this.loginLimiter.peek(pairKey, 5, LOCKOUT_WINDOW_MS);
      const ipPeek = this.loginLimiter.peek(ipKey, 20, LOCKOUT_WINDOW_MS);
      const userPeek = this.loginLimiter.peek(userKey, 15, USER_SPRAY_WINDOW_MS);
      if (!pairPeek.allowed || !ipPeek.allowed || !userPeek.allowed) {
        const retryAfter = Math.max(pairPeek.retryAfterSeconds, ipPeek.retryAfterSeconds, userPeek.retryAfterSeconds, 60);
        void this.securityAudit?.log({ eventType: 'AUTH_LOGIN_LOCKOUT', actor: username, outcome: 'blocked', ip, correlationId, details: { retryAfter } });
        res.set('Retry-After', String(retryAfter)).status(429).json({
          success: false,
          error: 'Demasiados intentos. Espera un minuto.',
          remainingSeconds: retryAfter
        });
        return;
      }
      try {
        let account = await this.account(username);
        const stored = account?.passwordHash || '';
        const legacy = account && this.migrateLegacyPassword && verifyLegacyPassword(password, stored);
        const valid = account && (await verifyPassword(password,stored) || legacy);
        if (!valid) {
          this.loginLimiter.check(pairKey, 5, LOCKOUT_WINDOW_MS);
          this.loginLimiter.check(ipKey, 20, LOCKOUT_WINDOW_MS);
          this.loginLimiter.check(userKey, 15, USER_SPRAY_WINDOW_MS);
          void this.securityAudit?.log({ eventType: 'AUTH_LOGIN_FAILURE', actor: username, outcome: 'failure', ip, correlationId });
          res.status(401).json({ success: false, error: 'Usuario o contraseña incorrectos.' }); return;
        }
        // Never issue a legacy session: persistence must confirm the upgrade first.
        if (legacy) account = await this.migrateLegacyPassword!(account!, password);
        this.loginLimiter.reset(pairKey);
        this.loginLimiter.reset(userKey);
        const { passwordHash: _password, ...user } = publicProfile(account);
        void this.securityAudit?.log({ eventType: 'AUTH_LOGIN_SUCCESS', actor: user.username, actorRole: user.role, outcome: 'success', ip, correlationId });
        res.json({ success: true, user, token: this.issue(user, Date.now(),this.binding(account!)) });
      } catch (error) {
        const failure = accountReadFailure(error);
        res.set('Retry-After', String(failure.retryAfter)).status(503).json({ success: false, error: failure.message, code: failure.code });
      }
    });
  }
}
