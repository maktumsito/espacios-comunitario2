import type { AuthUser } from '../src/services/authService';

/**
 * Context attached to every request by the session middleware.
 * Typing it here removes the need for repeated `(req as any)` casts across the API.
 */
declare global {
  namespace Express {
    interface Request {
      /** Set by the session middleware on every authenticated route. */
      user: AuthUser & { u?: string; r?: string };
      correlationId?: string;
      sessionStartedAt?: number;
      sessionBinding?: string;
      sessionJti?: string;
      sessionExp?: number;
    }
  }
}

export {};
