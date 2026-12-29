import type { RequestHandler } from 'express';

export const PRODUCTION_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'self' blob: data:",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "img-src 'self' data: blob: https://*.googleusercontent.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "script-src 'self' https://apis.google.com https://www.gstatic.com",
  "frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com",
  "connect-src 'self' https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://gmail.googleapis.com https://fcm.googleapis.com https://firebaseinstallations.googleapis.com",
  "worker-src 'self'",
].join('; ');

export function securityHeadersMiddleware(options: { isProduction?: boolean; allowIframeEmbed?: boolean } = {}): RequestHandler {
  const allowEmbed = Boolean(options.allowIframeEmbed || process.env.ALLOW_IFRAME_EMBED === 'true');
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (options.isProduction && !allowEmbed) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    // Required so Firebase Auth / Google OAuth popups can communicate back cleanly.
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (req.secure || req.get('x-forwarded-proto') === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (options.isProduction) {
      const csp = allowEmbed
        ? PRODUCTION_CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self' https://*.google.com https://*.googleusercontent.com")
        : PRODUCTION_CSP;
      res.setHeader('Content-Security-Policy', csp);
    }
    next();
  };
}

/**
 * Rejects cross-origin mutating requests from browsers when an Origin header is
 * present and does not match the expected server origin or configured APP_URL.
 * Non-browser API clients without Origin remain unaffected.
 */
export function requireSameOriginForBrowserWrites(allowedOrigins?: string[]): RequestHandler {
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      next();
      return;
    }
    const origin = req.get('origin');
    if (!origin) {
      next();
      return;
    }
    const candidates = new Set<string>(allowedOrigins || []);
    const host = req.get('x-forwarded-host') || req.get('host');
    const proto = (req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
    if (host) {
      candidates.add(`${proto}://${host}`);
      candidates.add(`https://${host}`);
      candidates.add(`http://${host}`);
    }
    const appUrl = process.env.APP_URL;
    if (appUrl && /^https?:\/\//i.test(appUrl)) {
      try {
        candidates.add(new URL(appUrl).origin);
      } catch {
        // ignore invalid APP_URL
      }
    }
    if (!candidates.has(origin)) {
      res.status(403).json({
        success: false,
        error: 'Origen de solicitud no autorizado.',
      });
      return;
    }
    next();
  };
}

/**
 * Lightweight pre-parser guard for large (up to 50mb) JSON endpoints so
 * unauthenticated clients cannot force buffering huge request bodies.
 */
export const requireAuthHeaderBeforeLargeBody: RequestHandler = (req, res, next) => {
  const auth = req.get('authorization') || req.get('x-auth-session') || '';
  if (!auth.trim()) {
    res.status(401).json({
      success: false,
      error: 'Sesión requerida para enviar datos.',
    });
    return;
  }
  next();
};
