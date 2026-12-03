import { describe, expect, it } from 'vitest';
import {
  canManageAutomationControl,
  canModifyAutomationSecurityPolicy,
  createDefaultAutomationControlState,
  formatSantiagoControlTimestamp,
  getEffectiveRuleStatus,
  isAutomationExecutionAllowed,
  setGlobalKillSwitch,
  setRuleControlStatus,
} from '../automationControl';
import { AUTOMATION_RULES_CATALOG } from '../automationRuleRegistry';
import { sanitizeAuditEntriesForLocalStorage } from '../../services/storageService';
import type { AuditChangeLogEntry } from '../../types';

const ADMIN_USER = { username: 'admin.demo', name: 'Admin Demo', role: 'Administrador', isMasterAdmin: true };
const COORD_USER = { username: 'coord.demo', name: 'Coord Demo', role: 'Coordinador' };
const CRISTIAN_SHUTE = {
  username: 'cristian shute',
  name: 'Cristian Shute',
  role: 'Administrador',
  isMasterAdmin: true,
};
const AUXILIAR_USER = { username: 'aux.demo', name: 'Auxiliar Demo', role: 'Auxiliar' };
const RECEPCION_USER = { username: 'recep.demo', name: 'Recepción Demo', role: 'Recepción' };

describe('automationControl & audit backward compatibility', () => {
  it('enforces RBAC for kill-switch, per-rule control, and cristian shute security policy boundary', () => {
    expect(canManageAutomationControl(ADMIN_USER)).toBe(true);
    expect(canManageAutomationControl(COORD_USER)).toBe(true);
    expect(canManageAutomationControl(AUXILIAR_USER)).toBe(false);
    expect(canManageAutomationControl(RECEPCION_USER)).toBe(false);
    expect(canManageAutomationControl(null)).toBe(false);

    expect(canModifyAutomationSecurityPolicy(CRISTIAN_SHUTE)).toBe(true);
    expect(canModifyAutomationSecurityPolicy(ADMIN_USER)).toBe(false);
    expect(canModifyAutomationSecurityPolicy({ username: 'cristian shute', role: 'Auxiliar' })).toBe(false);

    let state = createDefaultAutomationControlState();
    expect(formatSantiagoControlTimestamp(new Date('2026-12-02T15:30:00Z'))).toContain(
      '[America/Santiago]'
    );

    expect(() => setGlobalKillSwitch(state, AUXILIAR_USER, true, 'Intento')).toThrow();
    expect(() => setRuleControlStatus(state, RECEPCION_USER, 'AUTO-RES-01', 'pausada')).toThrow();
    expect(() =>
      setRuleControlStatus(state, COORD_USER, 'AUTO-UNKNOWN', 'pausada', 'test', AUTOMATION_RULES_CATALOG)
    ).toThrow();

    state = setRuleControlStatus(
      state,
      COORD_USER,
      'AUTO-RES-01',
      'pausada',
      'Mantenimiento',
      AUTOMATION_RULES_CATALOG
    );
    expect(getEffectiveRuleStatus(AUTOMATION_RULES_CATALOG[0], state)).toBe('pausada');
    expect(isAutomationExecutionAllowed('AUTO-RES-01', state, AUTOMATION_RULES_CATALOG)).toEqual({
      allowed: false,
      reason: 'RULE_PAUSED',
    });

    state = setGlobalKillSwitch(state, ADMIN_USER, true, 'Contingencia');
    expect(isAutomationExecutionAllowed('AUTO-ESP-01', state, AUTOMATION_RULES_CATALOG)).toEqual({
      allowed: false,
      reason: 'GLOBAL_KILL_SWITCH',
    });

    state = setGlobalKillSwitch(state, ADMIN_USER, false);
    expect(state.killSwitchReason).toBeUndefined();
    expect(isAutomationExecutionAllowed('AUTO-ESP-01', state, AUTOMATION_RULES_CATALOG)).toEqual({
      allowed: true,
    });
  });

  it('preserves actorType and automationRuleId in sanitizeAuditEntriesForLocalStorage while remaining legacy-compatible', () => {
    const entries: AuditChangeLogEntry[] = [
      {
        id: 'AUDIT_AUTO_1',
        timestamp: '2026-12-02T12:00:00.000Z',
        user: 'Sistema',
        userRole: 'Sistema',
        actorType: 'system',
        automationRuleId: 'AUTO-CLN-01',
        action: 'AUTOMATION_EXECUTION',
        description: 'Purga de slots vacíos',
        reservaId: 'AUTO-CLN-01',
      },
      {
        id: 'AUDIT_LEGACY_1',
        timestamp: '2026-11-01T10:00:00.000Z',
        user: 'Operador',
        userRole: 'Coordinador',
        action: 'CREATE',
        description: 'Reserva manual legada',
        reservaId: 'res-legacy',
      },
    ];

    const sanitized = sanitizeAuditEntriesForLocalStorage(entries);
    expect(sanitized[0].actorType).toBe('system');
    expect(sanitized[0].automationRuleId).toBe('AUTO-CLN-01');
    expect(sanitized[1].actorType).toBeUndefined();
    expect(sanitized[1].automationRuleId).toBeUndefined();
  });
});
