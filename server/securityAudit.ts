import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { Firestore } from 'firebase-admin/firestore';

export type SecurityEventType =
  | 'AUTH_LOGIN_SUCCESS'
  | 'AUTH_LOGIN_FAILURE'
  | 'AUTH_LOGIN_LOCKOUT'
  | 'AUTH_LOGOUT'
  | 'AUTH_GOOGLE_SUCCESS'
  | 'AUTH_GOOGLE_FAILURE'
  | 'ACCESS_DENIED'
  | 'USER_CREATED'
  | 'USER_UPDATED'
  | 'USER_DELETED'
  | 'PERMISSIONS_CHANGED'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_MASTER_RESET'
  | 'BACKUP_RESTORE_VALIDATED'
  | 'BACKUP_RESTORED'
  | 'EMAIL_SENT'
  | 'GMAIL_CONNECTED'
  | 'GMAIL_DISCONNECTED'
  | 'CONFIG_UPDATED'
  | 'DATA_EXPORTED'
  | 'MASS_DELETION'
  | 'SECURITY_ANOMALY';

export type SecurityEventOutcome = 'success' | 'denied' | 'failure' | 'blocked';

export interface SecurityAuditEntry {
  id: string;
  correlationId: string;
  timestamp: string;
  eventType: SecurityEventType;
  actor: string;
  actorRole?: string;
  target?: string;
  outcome: SecurityEventOutcome;
  ip?: string;
  anomaly: boolean;
  anomalyReason?: string;
  reviewRequired?: boolean;
  details?: Record<string, unknown>;
}

const SENSITIVE_DETAIL_KEYS = new Set([
  'password',
  'passwordhash',
  'currentpassword',
  'newpassword',
  'token',
  'idtoken',
  'accesstoken',
  'refreshtoken',
  'secret',
  'authorization',
  'cookie',
  'rut',
  'domicilio',
  'dataurl',
  'cartacompromisoadjunta',
]);

function sanitizeDetails(input?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_DETAIL_KEYS.has(k.toLowerCase())) continue;
    if (v === undefined) continue;
    if (typeof v === 'string') {
      out[k] = v.slice(0, 300);
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 20).map((item) => (typeof item === 'string' ? item.slice(0, 100) : item));
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function extractCorrelationId(req?: Pick<Request, 'get'>): string {
  const raw = req?.get?.('x-correlation-id');
  if (typeof raw === 'string' && /^[\w-]{8,64}$/.test(raw.trim())) {
    return raw.trim();
  }
  return randomUUID();
}

export function extractClientIp(req?: Pick<Request, 'ip' | 'socket'>): string {
  const ip = req?.ip || req?.socket?.remoteAddress || 'unknown';
  return String(ip).slice(0, 80);
}

/**
 * Append-only security audit logger with lightweight sliding-window anomaly
 * detection. Persists to the protected `security_audit_logs` Firestore
 * collection (never writable via `/api/data/write`).
 */
export class SecurityAuditLogger {
  private failureBuckets = new Map<string, number[]>();
  private deniedBuckets = new Map<string, number[]>();
  private recentEvents: SecurityAuditEntry[] = [];
  private db: Firestore | null;

  constructor(db: Firestore | null = null) {
    this.db = db;
  }

  disablePersistence(): void {
    this.db = null;
  }

  private countInWindow(buckets: Map<string, number[]>, key: string, windowMs: number, now: number): number {
    if (buckets.size >= 2000) {
      const oldest = buckets.keys().next().value;
      if (oldest !== undefined) buckets.delete(oldest);
    }
    const cutoff = now - windowMs;
    const list = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    list.push(now);
    buckets.set(key, list);
    return list.length;
  }

  async log(input: {
    eventType: SecurityEventType;
    actor: string;
    actorRole?: string;
    target?: string;
    outcome: SecurityEventOutcome;
    ip?: string;
    correlationId?: string;
    details?: Record<string, unknown>;
  }): Promise<SecurityAuditEntry> {
    const now = Date.now();
    const windowMs = 5 * 60_000;
    let anomaly = false;
    let anomalyReason: string | undefined;
    let reviewRequired = false;

    if (input.eventType === 'AUTH_LOGIN_FAILURE' || input.eventType === 'AUTH_GOOGLE_FAILURE' || input.eventType === 'AUTH_LOGIN_LOCKOUT') {
      const ipHits = input.ip ? this.countInWindow(this.failureBuckets, `ip:${input.ip}`, windowMs, now) : 0;
      const userHits = input.actor ? this.countInWindow(this.failureBuckets, `user:${input.actor}`, windowMs, now) : 0;
      if (ipHits >= 5 || userHits >= 5 || input.eventType === 'AUTH_LOGIN_LOCKOUT') {
        anomaly = true;
        anomalyReason = 'Múltiples intentos fallidos de autenticación en ventana de 5 minutos.';
        reviewRequired = true;
      }
    } else if (input.eventType === 'ACCESS_DENIED') {
      const key = `${input.actor || 'anon'}:${input.ip || 'unknown'}`;
      const hits = this.countInWindow(this.deniedBuckets, key, windowMs, now);
      if (hits >= 10) {
        anomaly = true;
        anomalyReason = 'Múltiples denegaciones de acceso consecutivas (posible sondeo de permisos).';
        reviewRequired = true;
      }
    } else if (
      input.eventType === 'PASSWORD_MASTER_RESET' ||
      input.eventType === 'BACKUP_RESTORED' ||
      input.eventType === 'MASS_DELETION' ||
      input.eventType === 'SECURITY_ANOMALY'
    ) {
      reviewRequired = true;
      if (input.eventType === 'SECURITY_ANOMALY') anomaly = true;
    }

    const entry: SecurityAuditEntry = {
      id: `SEC_${randomUUID()}`,
      correlationId: input.correlationId || randomUUID(),
      timestamp: new Date(now).toISOString(),
      eventType: input.eventType,
      actor: (input.actor || 'anonymous').slice(0, 150),
      ...(input.actorRole ? { actorRole: String(input.actorRole).slice(0, 60) } : {}),
      ...(input.target ? { target: String(input.target).slice(0, 180) } : {}),
      outcome: input.outcome,
      ...(input.ip ? { ip: String(input.ip).slice(0, 80) } : {}),
      anomaly,
      ...(anomalyReason ? { anomalyReason } : {}),
      ...(reviewRequired ? { reviewRequired: true } : {}),
      ...(sanitizeDetails(input.details) ? { details: sanitizeDetails(input.details) } : {}),
    };

    this.recentEvents.unshift(entry);
    if (this.recentEvents.length > 200) {
      this.recentEvents.length = 200;
    }

    if (anomaly) {
      console.warn('[SecurityAudit][ANOMALY]', JSON.stringify({
        eventType: entry.eventType,
        actor: entry.actor,
        ip: entry.ip,
        reason: entry.anomalyReason,
        correlationId: entry.correlationId,
      }));
    }

    if (this.db) {
      try {
        const expiresAt = new Date(now + 180 * 24 * 60 * 60 * 1000);
        await this.db.doc(`security_audit_logs/${entry.id}`).set({ ...entry, expiresAt });
      } catch (err) {
        console.warn('[SecurityAudit] Could not persist security audit entry:', (err as Error)?.message || err);
      }
    }

    return entry;
  }

  getRecentInMemory(): SecurityAuditEntry[] {
    return [...this.recentEvents];
  }
}
