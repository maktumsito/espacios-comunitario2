import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { AuditActionType, AuditChangeLogEntry } from '../src/types';
import { redactRequestPersonalData } from '../src/utils/requestAiPrivacy';

export const AUTOMATION_SENSITIVE_DETAIL_KEYS = new Set([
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
  'apikey',
  'geminiapikey',
  'gmailtoken',
  'smtppass',
  'authsessionsecret',
  'emailschedulersecret',
  'gmailoauthclientsecret',
  'claveautorizacion',
  'claveautorizacionferiado',
  'phone',
  'email',
  'telefono',
  'telefonocontacto',
  'emailcontacto',
  'responsable',
]);

function normalizeKeyForRedaction(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const MAX_REDACTION_DEPTH = 6;
const MAX_STRING_LENGTH = 500;
const MAX_ARRAY_ITEMS = 25;

export function redactAutomationText(value: string): string {
  const maskedSecrets = value
    .replace(/AIza[0-9A-Za-z_-]{8,}/g, '[REDACTED_API_KEY]')
    .replace(/(Bearer|Basic|Digest)\s+\S+/gi, '$1 [REDACTED_TOKEN]')
    .replace(/ya29\.[0-9A-Za-z_-]+/g, '[REDACTED_OAUTH_TOKEN]')
    .replace(/scrypt\$[^\s]+/g, '[REDACTED_HASH]')
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[REDACTED_JWT]')
    .replace(
      /\b(password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
      '$1=[REDACTED]'
    );

  return redactRequestPersonalData(maskedSecrets).slice(0, MAX_STRING_LENGTH);
}

export function redactAutomationPayload<T = unknown>(
  input: T,
  depth = 0,
  ancestors: WeakSet<object> = new WeakSet<object>()
): T {
  if (input === null || input === undefined) {
    return input;
  }
  if (depth > MAX_REDACTION_DEPTH) {
    return '[TRUNCATED]' as unknown as T;
  }
  if (typeof input === 'string') {
    return redactAutomationText(input) as unknown as T;
  }
  if (typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (input instanceof Date) {
    return (Number.isNaN(input.getTime()) ? 'Invalid Date' : input.toISOString()) as unknown as T;
  }
  if (input instanceof Error) {
    return {
      name: redactAutomationText(input.name),
      message: redactAutomationText(input.message),
    } as unknown as T;
  }
  if (Array.isArray(input)) {
    if (ancestors.has(input)) {
      return '[CIRCULAR]' as unknown as T;
    }
    ancestors.add(input);
    try {
      return input
        .slice(0, MAX_ARRAY_ITEMS)
        .map((item) => redactAutomationPayload(item, depth + 1, ancestors)) as unknown as T;
    } finally {
      ancestors.delete(input);
    }
  }
  if (typeof input === 'object') {
    const obj = input as object;
    if (ancestors.has(obj)) {
      return '[CIRCULAR]' as unknown as T;
    }
    ancestors.add(obj);
    try {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
        if (AUTOMATION_SENSITIVE_DETAIL_KEYS.has(normalizeKeyForRedaction(key))) {
          continue;
        }
        if (val === undefined) {
          continue;
        }
        out[key] = redactAutomationPayload(val, depth + 1, ancestors);
      }
      return out as unknown as T;
    } finally {
      ancestors.delete(obj);
    }
  }
  return String(input).slice(0, MAX_STRING_LENGTH) as unknown as T;
}

export interface AutomationAuditParams {
  user?: string;
  userRole?: string;
  actorType?: 'user' | 'system';
  automationRuleId?: string;
  action?: AuditActionType;
  description: string;
  reservaId?: string;
  affectedCount?: number;
  metadata?: Record<string, unknown>;
}

export interface AutomationAuditRecord extends AuditChangeLogEntry {
  actorType: 'user' | 'system';
  automationRuleId?: string;
  metadata?: Record<string, unknown>;
}

function sanitizeRuleId(ruleId?: string): string | undefined {
  if (typeof ruleId !== 'string') return undefined;
  const trimmed = ruleId.trim();
  if (!trimmed || !/^[A-Za-z0-9_-]{1,80}$/.test(trimmed)) return undefined;
  return trimmed;
}

export function buildAutomationAuditEntry(
  params: AutomationAuditParams
): AutomationAuditRecord {
  const actorType: 'user' | 'system' =
    params.actorType === 'user' ? 'user' : 'system';
  const safeRuleId = sanitizeRuleId(params.automationRuleId);
  const sanitizedMetadata =
    params.metadata && typeof params.metadata === 'object'
      ? (redactAutomationPayload(params.metadata) as Record<string, unknown>)
      : undefined;

  const entry: AutomationAuditRecord = {
    id: `AUDIT_AUTO_${randomUUID()}`,
    timestamp: new Date().toISOString(),
    user: (params.user || (actorType === 'system' ? 'Sistema' : 'Operador')).slice(0, 150),
    ...(params.userRole ? { userRole: String(params.userRole).slice(0, 60) } : {}),
    actorType,
    ...(safeRuleId ? { automationRuleId: safeRuleId } : {}),
    action: params.action || 'AUTOMATION_EXECUTION',
    description: redactAutomationText(String(params.description || '')),
    reservaId: String(params.reservaId || safeRuleId || 'AUTOMATION').slice(0, 180),
    ...(typeof params.affectedCount === 'number' && Number.isFinite(params.affectedCount)
      ? { affectedCount: params.affectedCount }
      : {}),
    isReverted: false,
    ...(sanitizedMetadata && Object.keys(sanitizedMetadata).length > 0
      ? { metadata: sanitizedMetadata }
      : {}),
  };

  return entry;
}

export async function recordAutomationAudit(
  db: Firestore | null,
  params: AutomationAuditParams
): Promise<AutomationAuditRecord> {
  const entry = buildAutomationAuditEntry(params);
  if (db) {
    await db.doc(`audit_logs/${entry.id}`).set(entry);
  }
  return entry;
}
