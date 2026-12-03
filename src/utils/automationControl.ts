import type { AuthUser } from '../services/authService';
import type { AutomationRuleDefinition, AutomationRuleStatus } from './automationRuleRegistry';
import { isReservationPermissionAdmin } from './userPermissions';

export interface AutomationControlState {
  globalKillSwitch: boolean;
  killSwitchReason?: string;
  updatedAt: string;
  updatedBy: string;
  pausedRuleIds: string[];
  disabledRuleIds: string[];
  ruleOverrides: Record<string, AutomationRuleStatus>;
}

export interface AutomationExecutionAllowance {
  allowed: boolean;
  reason?: 'GLOBAL_KILL_SWITCH' | 'RULE_DISABLED' | 'RULE_PAUSED';
}

const VALID_RULE_STATUSES: readonly AutomationRuleStatus[] = [
  'activa',
  'pausada',
  'deshabilitada',
];

export function formatSantiagoControlTimestamp(date: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
    const year = get('year');
    const month = get('month');
    const day = get('day');
    const hour = String((parseInt(get('hour'), 10) || 0) % 24).padStart(2, '0');
    const minute = String(parseInt(get('minute'), 10) || 0).padStart(2, '0');
    const second = String(parseInt(get('second'), 10) || 0).padStart(2, '0');
    if (year && month && day) {
      return `${year}-${month}-${day}T${hour}:${minute}:${second}[America/Santiago]`;
    }
  } catch {
    // Fallback below when Intl timezone formatting is unavailable
  }
  const iso = date.toISOString();
  return `${iso.slice(0, 19)}[UTC]`;
}

export function createDefaultAutomationControlState(
  overrides: Partial<AutomationControlState> = {}
): AutomationControlState {
  return {
    globalKillSwitch: Boolean(overrides.globalKillSwitch),
    ...(overrides.killSwitchReason ? { killSwitchReason: overrides.killSwitchReason } : {}),
    updatedAt: overrides.updatedAt || formatSantiagoControlTimestamp(),
    updatedBy: overrides.updatedBy || 'system',
    pausedRuleIds: Array.isArray(overrides.pausedRuleIds) ? [...new Set(overrides.pausedRuleIds)] : [],
    disabledRuleIds: Array.isArray(overrides.disabledRuleIds) ? [...new Set(overrides.disabledRuleIds)] : [],
    ruleOverrides: overrides.ruleOverrides ? { ...overrides.ruleOverrides } : {},
  };
}

export function canManageAutomationControl(user?: Partial<AuthUser> | null): boolean {
  if (!user) return false;
  const role = (user.role || '').trim().toLowerCase();
  return role === 'administrador' || role === 'coordinador';
}

export function canModifyAutomationSecurityPolicy(user?: Partial<AuthUser> | null): boolean {
  return isReservationPermissionAdmin(user);
}

function assertManagerControlAccess(user?: Partial<AuthUser> | null): string {
  if (!canManageAutomationControl(user)) {
    throw new Error('Acceso denegado: solo Administrador o Coordinador pueden controlar reglas de automatización.');
  }
  return (user?.username || user?.name || 'manager').trim();
}

export function setGlobalKillSwitch(
  state: AutomationControlState,
  user: Partial<AuthUser> | null | undefined,
  enabled: boolean,
  reason?: string,
  now: Date = new Date()
): AutomationControlState {
  const actorName = assertManagerControlAccess(user);
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';

  const { killSwitchReason: _prevReason, ...rest } = state;
  return {
    ...rest,
    globalKillSwitch: enabled,
    ...(enabled
      ? { killSwitchReason: cleanReason || 'Detención global activada por supervisión administrativa.' }
      : {}),
    updatedAt: formatSantiagoControlTimestamp(now),
    updatedBy: actorName,
    pausedRuleIds: [...state.pausedRuleIds],
    disabledRuleIds: [...state.disabledRuleIds],
    ruleOverrides: { ...state.ruleOverrides },
  };
}

export function setRuleControlStatus(
  state: AutomationControlState,
  user: Partial<AuthUser> | null | undefined,
  ruleId: string,
  status: AutomationRuleStatus,
  _reason?: string,
  catalog?: readonly AutomationRuleDefinition[],
  now: Date = new Date()
): AutomationControlState {
  const actorName = assertManagerControlAccess(user);
  const cleanRuleId = (ruleId || '').trim();
  if (!cleanRuleId) {
    throw new Error('Identificador de regla inválido.');
  }
  if (!VALID_RULE_STATUSES.includes(status)) {
    throw new Error(`Estado de regla no válido: ${String(status)}`);
  }
  if (catalog && !catalog.some((r) => r.id === cleanRuleId)) {
    throw new Error(`Regla de automatización desconocida: ${cleanRuleId}`);
  }

  const nextPaused = state.pausedRuleIds.filter((id) => id !== cleanRuleId);
  const nextDisabled = state.disabledRuleIds.filter((id) => id !== cleanRuleId);
  if (status === 'pausada') {
    nextPaused.push(cleanRuleId);
  } else if (status === 'deshabilitada') {
    nextDisabled.push(cleanRuleId);
  }

  return {
    ...state,
    updatedAt: formatSantiagoControlTimestamp(now),
    updatedBy: actorName,
    pausedRuleIds: nextPaused,
    disabledRuleIds: nextDisabled,
    ruleOverrides: {
      ...state.ruleOverrides,
      [cleanRuleId]: status,
    },
  };
}

export function getEffectiveRuleStatus(
  rule: AutomationRuleDefinition,
  state?: AutomationControlState | null
): AutomationRuleStatus {
  if (!state) return rule.estado;
  if (state.disabledRuleIds.includes(rule.id)) return 'deshabilitada';
  if (state.pausedRuleIds.includes(rule.id)) return 'pausada';
  const override = state.ruleOverrides?.[rule.id];
  if (override && VALID_RULE_STATUSES.includes(override)) {
    return override;
  }
  return rule.estado;
}

export function isAutomationExecutionAllowed(
  ruleOrId: AutomationRuleDefinition | string,
  state?: AutomationControlState | null,
  catalog?: readonly AutomationRuleDefinition[]
): AutomationExecutionAllowance {
  if (state?.globalKillSwitch === true) {
    return { allowed: false, reason: 'GLOBAL_KILL_SWITCH' };
  }

  const rule =
    typeof ruleOrId === 'string'
      ? catalog?.find((r) => r.id === ruleOrId)
      : ruleOrId;

  if (!rule) {
    if (typeof ruleOrId === 'string') {
      if (state?.disabledRuleIds.includes(ruleOrId)) {
        return { allowed: false, reason: 'RULE_DISABLED' };
      }
      if (state?.pausedRuleIds.includes(ruleOrId)) {
        return { allowed: false, reason: 'RULE_PAUSED' };
      }
      const override = state?.ruleOverrides?.[ruleOrId];
      if (override === 'deshabilitada') return { allowed: false, reason: 'RULE_DISABLED' };
      if (override === 'pausada') return { allowed: false, reason: 'RULE_PAUSED' };
    }
    return { allowed: false, reason: 'RULE_DISABLED' };
  }

  const effectiveStatus = getEffectiveRuleStatus(rule, state);
  if (effectiveStatus === 'deshabilitada') {
    return { allowed: false, reason: 'RULE_DISABLED' };
  }
  if (effectiveStatus === 'pausada') {
    return { allowed: false, reason: 'RULE_PAUSED' };
  }

  return { allowed: true };
}
