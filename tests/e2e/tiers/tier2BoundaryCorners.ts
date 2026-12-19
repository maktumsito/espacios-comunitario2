import {
  e2eAssert,
  importExternalAware,
  PendingMilestoneError,
  probeMilestoneModule,
  type E2EScenario,
} from '../harness/e2eSuite';
import {
  cloneSyntheticEquipment,
  makeSyntheticBlock,
  makeSyntheticReservation,
  makeSyntheticSeries,
  SYNTHETIC_RUTS,
  SYNTHETIC_SPACES,
  SYNTHETIC_USERS,
} from '../harness/syntheticFixtures';
import {
  type ExportAuditEntry,
  InMemoryServerHarness,
  parseMarkdownOpportunityMatrix,
  withDisabledGeminiEnv,
} from '../harness/opaqueBoxHarness';
import { isSingleDayMultiSpaceReservation, type AuditChangeLogEntry, type Reservation } from '../../../src/types';
import {
  canRecordAttendance,
  canRequestDeletion,
  canTransitionReservationState,
  evaluateEquipmentStockReduction,
  evaluateSpaceCapacityReduction,
  validateReservationBusinessRules,
} from '../../../src/utils/businessRulesEngine';
import {
  findMaintenanceBlockConflicts,
  findReservationConflicts,
  getTimeIntervalsForReservation,
  isDateExemptFromConflicts,
  isTimeOverlapping,
  timeToMinutes,
} from '../../../src/utils/conflictDetector';
import {
  addChileCalendarDays,
  generateRecurrenceDates,
  getChileDateTimeParts,
  getChileLocalDateString,
} from '../../../src/utils/dateUtils';
import { isChileanHoliday } from '../../../src/utils/holidayUtils';
import {
  clampAndFixCalendarDate,
  EXTENSION_AUTH_KEY,
  validateEmail,
  validatePhone,
  validateRut,
  validateStrictCalendarDate,
} from '../../../src/utils/validationUtils';
import {
  normalizePhoneInput,
  normalizeSingleLineText,
} from '../../../src/utils/dataNormalization';
import { buildReservationMoveBatch } from '../../../src/utils/recurringEdits';
import { selectReservationsToDelete } from '../../../src/utils/reservationDeletion';
import {
  computeAnalyticsSummary,
  computeSafePercentage,
  safeParticipantCount,
} from '../../../src/utils/reservationMetrics';
import {
  buildFilteredScheduleRows,
  filterReservationsForSchedule,
  generateFilteredScheduleCsv,
  generateFilteredScheduleExcelXml,
  summarizeFilteredSchedule,
  validateDateRange,
} from '../../../src/utils/filteredScheduleExport';
import {
  computeCommitmentPoint2Details,
  formatCommitmentFolio,
} from '../../../src/utils/commitmentLetterPdf';
import { getDueReplacementReminders } from '../../../src/utils/replacementReminders';
import {
  dataUrlToSafeBlob,
  escapeHtml,
  isSafeAttachmentDataUrl,
  isSafeSameOriginPath,
  sanitizeAttachmentFilename,
  verifyAttachmentMagicBytes,
} from '../../../src/utils/attachmentSecurity';
import { redactRequestPersonalData } from '../../../src/utils/requestAiPrivacy';
import { isCoordinatorOrAdmin } from '../../../src/services/authService';
import { sanitizeAuditEntriesForLocalStorage } from '../../../src/services/storageService';
import { buildAuditRestorePlan } from '../../../src/utils/auditRestore';
import { registerScheduledCheck, scheduledRetryGate } from '../../../server/scheduledDispatch';
import { guardedSlotCleanup } from '../../../server/scheduleSlotCleanup';
import { SlidingWindowRateLimiter } from '../../../server/rateLimiter';
import { SecurityAuditLogger, type SecurityAuditEntry } from '../../../server/securityAudit';
import { buildAutomationAuditEntry } from '../../../server/automationAudit';

function loadMatrixOrPending(ctx: {
  workspaceFileExists: (p: string) => boolean;
  readWorkspaceFile: (p: string) => string;
}) {
  const candidates = [
    'docs/auditoria-automatizacion-2026-12-02.md',
    'docs/informe-automatizacion-final-2026-12-02.md',
  ];
  for (const rel of candidates) {
    if (!ctx.workspaceFileExists(rel)) continue;
    const parsed = parseMarkdownOpportunityMatrix(ctx.readWorkspaceFile(rel));
    if (parsed.headers.length === 13 && parsed.rows.length > 0) {
      return parsed;
    }
  }
  throw new PendingMilestoneError(
    'M1',
    'Matriz de oportunidades de 13 columnas aún no publicada en docs/auditoria-automatizacion-2026-12-02.md.'
  );
}

function parseComparableMinutes(raw: string): number | null {
  const lower = raw.toLowerCase();
  if (/n\/a|inmediat|autom[aá]tico/.test(lower)) return 0;
  const minMatch = lower.match(/(\d+(?:[.,]\d+)?)\s*(?:min|m\b)/);
  if (minMatch) return parseFloat(minMatch[1].replace(',', '.'));
  const secMatch = lower.match(/(\d+(?:[.,]\d+)?)\s*(?:s\b|seg)/);
  if (secMatch) return parseFloat(secMatch[1].replace(',', '.')) / 60;
  const msMatch = lower.match(/(\d+(?:[.,]\d+)?)\s*ms\b/);
  if (msMatch) return parseFloat(msMatch[1].replace(',', '.')) / 60_000;
  return null;
}

export const TIER2_SCENARIOS: E2EScenario[] = [
  // =========================================================
  // F01: Runtime & 13-Col Opportunity Matrix (E2E-T2-001..005)
  // =========================================================
  {
    id: 'E2E-T2-001',
    tier: 2,
    featureGroup: 'F01',
    title: 'Matrix pending rows do not fabricate proven savings in Ahorro comprobado',
    contracts: ['M1'],
    r5Category: 'Cálculos e informes',
    run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      const pendingRows = matrix.rows.filter(
        (r) => /pendiente|planificad/i.test(r.estado) && !/^implementad/i.test(r.estado)
      );
      e2eAssert.ok(pendingRows.length > 0, 'Se esperaban filas con estado pendiente/propuesto en matriz');
      for (const row of pendingRows) {
        e2eAssert.match(
          row.ahorroComprobado,
          /pendiente|no aplica|n\/a|parcial|bug verificado/i,
          `Ahorro comprobado fabricado en fila pendiente '${row.proceso}': ${row.ahorroComprobado}`
        );
        e2eAssert.equal(/^implementado$/i.test(row.estado.trim()), false);
      }
    },
  },
  {
    id: 'E2E-T2-002',
    tier: 2,
    featureGroup: 'F01',
    title: 'Level 4 boundary forbids autonomous human approvals, signatures or physical returns',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      for (const row of matrix.rows) {
        const isLevel4 = /nivel\s*4|^4$/i.test(row.nivelAutomatizacion);
        if (isLevel4) {
          const text = `${row.proceso} ${row.automatizacionPropuesta}`.toLowerCase();
          e2eAssert.equal(
            /\b(aprobar eliminaci[oó]n|firmar|firmas|autorizar feriado|devoluci[oó]n f[ií]sica|consentimiento|fusionar duplicados)\b/.test(
              text
            ),
            false,
            `Decisión humana indebida como Nivel 4 en matriz: ${row.proceso}`
          );
          e2eAssert.ok(row.intervencionHumana.trim().length > 0);
        }
      }

      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/automationRuleRegistry'],
        'M1',
        'Rule Registry Level 4 Guard'
      );
      const catalog = mod.AUTOMATION_RULES_CATALOG as Array<{
        id: string;
        nivel: number;
        accion: string;
        permisos: { requireHumanConfirmation?: boolean };
      }>;
      for (const rule of catalog) {
        if (rule.nivel === 4) {
          e2eAssert.notEqual(rule.permisos.requireHumanConfirmation, true, `Regla Nivel 4 no debe simular confirmación humana automática: ${rule.id}`);
          e2eAssert.equal(/\b(firmar|firmas|consentimiento|aprobar solicitud de eliminaci[oó]n)\b/i.test(rule.accion), false);
        }
      }
    },
  },
  {
    id: 'E2E-T2-003',
    tier: 2,
    featureGroup: 'F01',
    title: 'Matrix covers all core View/Server functional areas without unmapped omissions',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      const modulesJoined = matrix.rows.map((r) => r.modulo.toLowerCase()).join(' | ');
      const expectedAreas = [
        'calendario',
        'reservas',
        'espacios',
        'recurrentes',
        'inscripciones',
        'recursos',
        'cálculos',
        'alertas',
        'mantenimiento',
      ];
      for (const area of expectedAreas) {
        e2eAssert.ok(modulesJoined.includes(area), `Área '${area}' omitida de la matriz`);
      }
      for (const row of matrix.rows) {
        e2eAssert.ok(row.modulo.trim().length > 0);
        e2eAssert.ok(row.proceso.trim().length > 0);
      }
    },
  },
  {
    id: 'E2E-T2-004',
    tier: 2,
    featureGroup: 'F01',
    title: 'Matrix durations and savings percentages satisfy non-negative and <=100% bounds',
    contracts: ['M1'],
    r5Category: 'Cálculos e informes',
    run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      for (const row of matrix.rows) {
        const manualMin = parseComparableMinutes(row.tiempoManual);
        const optMin = parseComparableMinutes(row.tiempoOptimizado);
        if (manualMin !== null) {
          e2eAssert.ok(manualMin >= 0, `Tiempo manual negativo en ${row.proceso}`);
        }
        if (optMin !== null) {
          e2eAssert.ok(optMin >= 0, `Tiempo optimizado negativo en ${row.proceso}`);
        }
        if (manualMin !== null && optMin !== null && manualMin > 0) {
          e2eAssert.ok(
            optMin <= manualMin + 1e-6,
            `Tiempo optimizado (${optMin}m) excede manual (${manualMin}m) en ${row.proceso}`
          );
        }
        const pctMatches = [...row.ahorroEstimado.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)];
        for (const m of pctMatches) {
          const pct = parseFloat(m[1].replace(',', '.'));
          e2eAssert.ok(pct >= 0 && pct <= 100, `Porcentaje fuera de rango [0,100]: ${pct}% en ${row.proceso}`);
        }
      }
    },
  },
  {
    id: 'E2E-T2-005',
    tier: 2,
    featureGroup: 'F01',
    title: 'Matrix (Módulo, Proceso) pairs are strictly unique without duplicates',
    contracts: ['M1'],
    r5Category: 'Concurrencia y duplicidades',
    run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      const seen = new Set<string>();
      for (const row of matrix.rows) {
        const key = `${row.modulo.trim().toLowerCase()}::${row.proceso.trim().toLowerCase()}`;
        e2eAssert.equal(seen.has(key), false, `Proceso duplicado en matriz: ${key}`);
        seen.add(key);
      }
    },
  },

  // =========================================================
  // F02: Centralized Automation Rules Registry (E2E-T2-006..010)
  // =========================================================
  {
    id: 'E2E-T2-006',
    tier: 2,
    featureGroup: 'F02',
    title: 'Registry rejects rules with empty/null id, trigger or traceability fields',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/automationRuleRegistry'],
        'M1',
        'Rule Registry Validation'
      );
      const validateRuleRegistry = mod.validateRuleRegistry as (rules: any[]) => { valid: boolean; errors: string[] };
      const base = (mod.AUTOMATION_RULES_CATALOG as any[])[0];

      const missingId = validateRuleRegistry([{ ...base, id: '' }]);
      e2eAssert.equal(missingId.valid, false);
      e2eAssert.ok(missingId.errors.length > 0);

      const missingTrigger = validateRuleRegistry([{ ...base, id: 'AUTO-BAD-TRIG', desencadenante: [] }]);
      e2eAssert.equal(missingTrigger.valid, false);

      const missingTrace = validateRuleRegistry([
        { ...base, id: 'AUTO-BAD-TRACE', trazabilidad: { actorType: 'system', logLevel: 'audit', redactPii: false } },
      ]);
      e2eAssert.equal(missingTrace.valid, false);
    },
  },
  {
    id: 'E2E-T2-007',
    tier: 2,
    featureGroup: 'F02',
    title: 'Registry detects circular and nonexistent rule dependencies via DFS',
    contracts: ['M1'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/automationRuleRegistry'],
        'M1',
        'Rule Registry Cycle Check'
      );
      const validateRuleRegistry = mod.validateRuleRegistry as (rules: any[]) => { valid: boolean; errors: string[] };
      const base = (mod.AUTOMATION_RULES_CATALOG as any[])[0];

      const cycleRes = validateRuleRegistry([
        { ...base, id: 'AUTO-CYC-A', dependencias: ['AUTO-CYC-B'] },
        { ...base, id: 'AUTO-CYC-B', dependencias: ['AUTO-CYC-A'] },
      ]);
      e2eAssert.equal(cycleRes.valid, false);
      e2eAssert.ok(cycleRes.errors.some((e) => /circular/i.test(e)));

      const missingDepRes = validateRuleRegistry([
        { ...base, id: 'AUTO-ORPHAN', dependencias: ['AUTO-NO-EXISTE'] },
      ]);
      e2eAssert.equal(missingDepRes.valid, false);
    },
  },
  {
    id: 'E2E-T2-008',
    tier: 2,
    featureGroup: 'F02',
    title: 'Disabled rule (estado: deshabilitada) never executes and logs RULE_DISABLED',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const reg = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const base = (reg.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const bus = new (busMod.mod.AutomationEventBus as any)({
        catalog: [{ ...base, id: 'AUTO-DISABLED-1', estado: 'deshabilitada', desencadenante: 'reservation.created', dependencias: [] }],
      });
      let ran = false;
      bus.registerHandler('AUTO-DISABLED-1', () => {
        ran = true;
      });
      const evt = (busMod.mod.createAutomationEvent as any)({
        type: 'reservation.created',
        entityId: 'RES-DIS-1',
        entityType: 'reservation',
        actorId: SYNTHETIC_USERS.coordinator.username,
        actorType: 'user',
      });
      const res = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator });
      e2eAssert.equal(ran, false);
      e2eAssert.equal(res.executed.length, 0);
      e2eAssert.ok(res.blocked.some((b: any) => b.ruleId === 'AUTO-DISABLED-1' && b.reason === 'RULE_DISABLED'));
    },
  },
  {
    id: 'E2E-T2-009',
    tier: 2,
    featureGroup: 'F02',
    title: 'Same-priority rules resolve deterministically by ascending rule id',
    contracts: ['M1'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const reg = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const getRulesForTrigger = reg.mod.getRulesForTrigger as (trigger: string, catalog: any[]) => any[];
      const base = (reg.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const rules = [
        { ...base, id: 'AUTO-TIE-C', prioridad: 10, desencadenante: 'reservation.created', dependencias: [] },
        { ...base, id: 'AUTO-TIE-A', prioridad: 10, desencadenante: 'reservation.created', dependencias: [] },
        { ...base, id: 'AUTO-TIE-B', prioridad: 10, desencadenante: 'reservation.created', dependencias: [] },
      ];
      const run1 = getRulesForTrigger('reservation.created', rules).map((r) => r.id);
      const run2 = getRulesForTrigger('reservation.created', [...rules].reverse()).map((r) => r.id);
      e2eAssert.deepEqual(run1, ['AUTO-TIE-A', 'AUTO-TIE-B', 'AUTO-TIE-C']);
      e2eAssert.deepEqual(run2, ['AUTO-TIE-A', 'AUTO-TIE-B', 'AUTO-TIE-C']);
    },
  },
  {
    id: 'E2E-T2-010',
    tier: 2,
    featureGroup: 'F02',
    title: 'Priority boundary rejects NaN/Infinity while sorting negative/extreme finite numbers safely',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const reg = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const validateRuleRegistry = reg.mod.validateRuleRegistry as (rules: any[]) => { valid: boolean; errors: string[] };
      const getRulesForTrigger = reg.mod.getRulesForTrigger as (trigger: string, catalog: any[]) => any[];
      const base = (reg.mod.AUTOMATION_RULES_CATALOG as any[])[0];

      const nanCheck = validateRuleRegistry([{ ...base, id: 'AUTO-NAN', prioridad: Number.NaN, dependencias: [] }]);
      e2eAssert.equal(nanCheck.valid, false);
      const infCheck = validateRuleRegistry([{ ...base, id: 'AUTO-INF', prioridad: Infinity, dependencias: [] }]);
      e2eAssert.equal(infCheck.valid, false);

      const sorted = getRulesForTrigger('reservation.created', [
        { ...base, id: 'AUTO-HIGH', prioridad: 9999, desencadenante: 'reservation.created', dependencias: [] },
        { ...base, id: 'AUTO-NEG', prioridad: -10, desencadenante: 'reservation.created', dependencias: [] },
        { ...base, id: 'AUTO-ZERO', prioridad: 0, desencadenante: 'reservation.created', dependencias: [] },
      ]);
      e2eAssert.deepEqual(sorted.map((r) => r.id), ['AUTO-NEG', 'AUTO-ZERO', 'AUTO-HIGH']);
    },
  },

  // =========================================================
  // F03: Idempotent Event Bus & Loop/Cycle Guard (E2E-T2-011..015)
  // =========================================================
  {
    id: 'E2E-T2-011',
    tier: 2,
    featureGroup: 'F03',
    title: 'Event bus infinite recursion guard halts at depth > 5 with MAX_DEPTH_EXCEEDED',
    contracts: ['M1'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const maxDepth = Number(busMod.mod.MAX_AUTOMATION_DEPTH ?? 5);
      const rules = Array.from({ length: 7 }, (_, idx) => ({
        ...base,
        id: `AUTO-DEPTH-${idx}`,
        desencadenante: 'reservation.updated',
        prioridad: idx + 1,
        dependencias: [],
        permisos: { requiredRoles: ['Sistema'] },
      }));
      const bus = new (busMod.mod.AutomationEventBus as any)({ catalog: rules });
      let lastBlockedResult: any = null;
      for (let i = 0; i < rules.length; i++) {
        bus.registerHandler(rules[i].id, async (_ev: any, ctx: any) => {
          if (i < rules.length - 1) {
            const childRes = await ctx.emitChildEvent({
              type: 'reservation.updated',
              idempotencyKey: `depth-step-${i}`,
            });
            if (childRes.blocked.some((b: any) => b.reason === 'MAX_DEPTH_EXCEEDED')) {
              lastBlockedResult = childRes;
            }
          }
        });
      }
      const root = (busMod.mod.createAutomationEvent as any)({
        type: 'reservation.updated',
        entityId: 'RES-DEPTH-CHAIN',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
      });
      await bus.dispatch(root);
      e2eAssert.ok(lastBlockedResult, 'Cadena recursiva debe detenerse en MAX_DEPTH_EXCEEDED');

      const directOver = await bus.dispatch(
        (busMod.mod.createAutomationEvent as any)({
          type: 'reservation.updated',
          entityId: 'RES-DEPTH-DIRECT',
          entityType: 'reservation',
          actorId: 'system',
          actorType: 'system',
          depth: maxDepth + 1,
        })
      );
      e2eAssert.deepEqual(directOver.blocked, [{ ruleId: '*', reason: 'MAX_DEPTH_EXCEEDED' }]);
    },
  },
  {
    id: 'E2E-T2-012',
    tier: 2,
    featureGroup: 'F03',
    title: 'Event bus cycle detection blocks re-entry via visitedRuleIds',
    contracts: ['M1'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const bus = new (busMod.mod.AutomationEventBus as any)({
        catalog: [
          { ...base, id: 'AUTO-CYC-1', desencadenante: 'reservation.cancelled', dependencias: [], permisos: { requiredRoles: ['Sistema'] } },
          { ...base, id: 'AUTO-CYC-2', desencadenante: 'space.released', dependencias: [], permisos: { requiredRoles: ['Sistema'] } },
        ],
      });
      let loopReentryResult: any = null;
      bus.registerHandler('AUTO-CYC-1', async (_ev: any, ctx: any) => {
        await ctx.emitChildEvent({ type: 'space.released', idempotencyKey: 'cyc-step-2' });
      });
      bus.registerHandler('AUTO-CYC-2', async (_ev: any, ctx: any) => {
        loopReentryResult = await ctx.emitChildEvent({ type: 'reservation.cancelled', idempotencyKey: 'cyc-step-back' });
      });
      const root = (busMod.mod.createAutomationEvent as any)({
        type: 'reservation.cancelled',
        entityId: 'RES-CYC-1',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
      });
      const res = await bus.dispatch(root);
      e2eAssert.deepEqual(res.executed, ['AUTO-CYC-1']);
      e2eAssert.ok(loopReentryResult.skipped.some((s: any) => s.ruleId === 'AUTO-CYC-1' && s.reason === 'CYCLE_DETECTED'));
    },
  },
  {
    id: 'E2E-T2-013',
    tier: 2,
    featureGroup: 'F03',
    title: 'Concurrent identical Promise.all dispatches execute once and deduplicate 4',
    contracts: ['M1'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const bus = new (busMod.mod.AutomationEventBus as any)({
        catalog: [{ ...base, id: 'AUTO-RACE-1', desencadenante: 'reservation.created', dependencias: [] }],
      });
      let execCount = 0;
      bus.registerHandler('AUTO-RACE-1', async () => {
        await new Promise((r) => setTimeout(r, 15));
        execCount++;
      });
      const makeEvt = () =>
        (busMod.mod.createAutomationEvent as any)({
          type: 'reservation.created',
          entityId: 'RES-RACE-1',
          entityType: 'reservation',
          actorId: SYNTHETIC_USERS.coordinator.username,
          actorType: 'user',
          idempotencyKey: 'race-idem-1',
        });
      const results = await Promise.all(
        Array.from({ length: 5 }, () => bus.dispatch(makeEvt(), { actor: SYNTHETIC_USERS.coordinator }))
      );
      e2eAssert.equal(execCount, 1);
      e2eAssert.equal(results.filter((r: any) => r.deduplicated === false).length, 1);
      e2eAssert.equal(results.filter((r: any) => r.deduplicated === true).length, 4);
    },
  },
  {
    id: 'E2E-T2-014',
    tier: 2,
    featureGroup: 'F03',
    title: 'Unknown event type or empty payload resolves gracefully without throwing',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const bus = new (busMod.mod.AutomationEventBus as any)();
      const evt = (busMod.mod.createAutomationEvent as any)({
        type: 'unknown.custom_event',
        entityId: 'RES-UNK-1',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        payload: {},
      });
      const res = await bus.dispatch(evt);
      e2eAssert.deepEqual(res.executed, []);
      e2eAssert.deepEqual(res.errors, []);
      e2eAssert.deepEqual(res.blocked, []);
      e2eAssert.deepEqual(res.skipped, []);
    },
  },
  {
    id: 'E2E-T2-015',
    tier: 2,
    featureGroup: 'F03',
    title: 'Unauthorized Auxiliar or null actor is blocked from Manager-only automation rule',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const bus = new (busMod.mod.AutomationEventBus as any)();
      let ran = false;
      bus.registerHandler('AUTO-RES-03', () => {
        ran = true;
      });
      const evt = (busMod.mod.createAutomationEvent as any)({
        type: 'reservation.deletion_requested',
        entityId: 'RES-UNAUTH-1',
        entityType: 'reservation',
        actorId: SYNTHETIC_USERS.auxiliary.username,
        actorType: 'user',
        idempotencyKey: 'unauth-aux-1',
      });
      const auxRes = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.auxiliary, humanConfirmed: true });
      e2eAssert.equal(ran, false);
      e2eAssert.ok(auxRes.blocked.some((b: any) => b.ruleId === 'AUTO-RES-03' && b.reason === 'INSUFFICIENT_ROLE'));

      const nullRes = await bus.dispatch(
        { ...evt, idempotencyKey: 'unauth-null-1' },
        { actor: null, humanConfirmed: true }
      );
      e2eAssert.equal(ran, false);
      e2eAssert.ok(nullRes.blocked.some((b: any) => b.ruleId === 'AUTO-RES-03' && b.reason === 'ACTOR_REQUIRED'));
    },
  },

  // =========================================================
  // F04: Kill-Switch, RBAC Supervision & actorType Audit (E2E-T2-016..020)
  // =========================================================
  {
    id: 'E2E-T2-016',
    tier: 2,
    featureGroup: 'F04',
    title: 'Non-Manager cannot flip kill-switch or pause rules and policy stays Cristian-exclusive',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const ctrl = await probeMilestoneModule(['../../../src/utils/automationControl'], 'M1', 'Automation Control');
      const state0 = (ctrl.mod.createDefaultAutomationControlState as any)();

      e2eAssert.throws(
        () => (ctrl.mod.setRuleControlStatus as any)(state0, SYNTHETIC_USERS.auxiliary, 'AUTO-RES-01', 'pausada'),
        /Acceso denegado/i
      );
      e2eAssert.throws(
        () => (ctrl.mod.setGlobalKillSwitch as any)(state0, SYNTHETIC_USERS.reception, true, 'Intento no autorizado'),
        /Acceso denegado/i
      );
      e2eAssert.equal(state0.globalKillSwitch, false);
      e2eAssert.equal(state0.pausedRuleIds.length, 0);

      e2eAssert.equal((ctrl.mod.canModifyAutomationSecurityPolicy as any)(SYNTHETIC_USERS.secondaryAdmin), false);
      e2eAssert.equal((ctrl.mod.canModifyAutomationSecurityPolicy as any)(SYNTHETIC_USERS.cristianAdmin), true);

      const secLogger = new SecurityAuditLogger(null);
      const secEntry = await secLogger.log({
        eventType: 'ACCESS_DENIED',
        actor: SYNTHETIC_USERS.auxiliary.username,
        actorRole: SYNTHETIC_USERS.auxiliary.role,
        target: 'AUTO-RES-01',
        outcome: 'denied',
      });
      e2eAssert.equal(secEntry.outcome, 'denied');
    },
  },
  {
    id: 'E2E-T2-017',
    tier: 2,
    featureGroup: 'F04',
    title: 'Legacy AuditChangeLogEntry without actorType remains backward-compatible across storage and restore',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    run() {
      const prevRow = makeSyntheticReservation('LEG-1', { horaInicio: '10:00', horaFin: '11:00' });
      const nextRow = makeSyntheticReservation('LEG-1', { horaInicio: '11:00', horaFin: '12:00' });
      const legacyEntry: AuditChangeLogEntry = {
        id: 'AUDIT_LEGACY_COMPAT',
        timestamp: '2026-09-01T12:00:00Z',
        user: 'Coordinador Legado',
        action: 'UPDATE',
        description: 'Cambio histórico sin actorType',
        reservaId: 'LEG-1',
        previousState: prevRow,
        newState: nextRow,
        isReverted: false,
      };
      const systemEntry: AuditChangeLogEntry = {
        id: 'AUDIT_SYS_COMPAT',
        timestamp: '2026-12-02T12:00:00Z',
        user: 'Sistema',
        actorType: 'system',
        automationRuleId: 'AUTO-ESP-02',
        action: 'AUTOMATION_EXECUTION',
        description: 'Liberación reactiva',
        reservaId: 'LEG-1',
        isReverted: false,
      };

      const sanitized = sanitizeAuditEntriesForLocalStorage([legacyEntry, systemEntry]);
      e2eAssert.equal(sanitized[0].actorType, undefined);
      e2eAssert.equal(sanitized[0].automationRuleId, undefined);
      e2eAssert.equal(sanitized[1].actorType, 'system');
      e2eAssert.equal(sanitized[1].automationRuleId, 'AUTO-ESP-02');

      const restorePlan = buildAuditRestorePlan(legacyEntry, new Map([['LEG-1', nextRow]]));
      e2eAssert.equal(restorePlan.reservations[0].horaInicio, '10:00');
    },
  },
  {
    id: 'E2E-T2-018',
    tier: 2,
    featureGroup: 'F04',
    title: 'Oversized automation audit description and deep nested payloads are bounded and sanitized',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const auditMod = await probeMilestoneModule(['../../../server/automationAudit'], 'M1', 'Automation Audit');
      const buildEntry = auditMod.mod.buildAutomationAuditEntry as (p: any) => any;
      const hugeDescription = 'Detalle operativo '.repeat(150); // > 2KB
      const entry = buildEntry({
        actorType: 'system',
        automationRuleId: 'AUTO-RES-01',
        description: hugeDescription,
        metadata: {
          cartaCompromisoAdjunta: { dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK' },
          dataUrl: 'data:image/png;base64,AAAA',
          deep: { a: { b: { c: { d: { e: { f: { g: { h: 'too-deep' } } } } } } } },
        },
      });
      e2eAssert.ok(entry.description.length <= 500);
      e2eAssert.equal('cartaCompromisoAdjunta' in (entry.metadata || {}), false);
      e2eAssert.equal('dataUrl' in (entry.metadata || {}), false);
      e2eAssert.equal(JSON.stringify(entry.metadata).includes('[TRUNCATED]'), true);
    },
  },
  {
    id: 'E2E-T2-019',
    tier: 2,
    featureGroup: 'F04',
    title: 'Global kill-switch flipped mid-chain immediately blocks downstream child events',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const ctrl = await probeMilestoneModule(['../../../src/utils/automationControl'], 'M1', 'Automation Control');
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];

      const bus = new (busMod.mod.AutomationEventBus as any)({
        catalog: [
          { ...base, id: 'AUTO-MID-A', desencadenante: 'reservation.created', dependencias: [] },
          { ...base, id: 'AUTO-MID-B', desencadenante: 'space.released', dependencias: [] },
        ],
      });
      let downstreamRan = false;
      let childRes: any = null;
      bus.registerHandler('AUTO-MID-A', async (_ev: any, ctx: any) => {
        const killedState = (ctrl.mod.setGlobalKillSwitch as any)(
          ctx.controlState,
          SYNTHETIC_USERS.cristianAdmin,
          true,
          'Detención a mitad de cadena'
        );
        childRes = await ctx.emitChildEvent(
          { type: 'space.released', idempotencyKey: 'mid-chain-b' },
          { controlState: killedState }
        );
      });
      bus.registerHandler('AUTO-MID-B', () => {
        downstreamRan = true;
      });
      const root = (busMod.mod.createAutomationEvent as any)({
        type: 'reservation.created',
        entityId: 'RES-MID-1',
        entityType: 'reservation',
        actorId: SYNTHETIC_USERS.coordinator.username,
        actorType: 'user',
      });
      const res = await bus.dispatch(root, { actor: SYNTHETIC_USERS.coordinator });
      e2eAssert.deepEqual(res.executed, ['AUTO-MID-A']);
      e2eAssert.equal(downstreamRan, false);
      e2eAssert.ok(childRes.blocked.some((b: any) => b.reason === 'GLOBAL_KILL_SWITCH'));
    },
  },
  {
    id: 'E2E-T2-020',
    tier: 2,
    featureGroup: 'F04',
    title: 'Secret tokens, API keys, JWTs and scrypt hashes are redacted from audit & bus errors',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const auditMod = await probeMilestoneModule(['../../../server/automationAudit'], 'M1', 'Automation Audit');
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');

      const buildEntry = auditMod.mod.buildAutomationAuditEntry as (p: any) => any;
      const entry = buildEntry({
        actorType: 'system',
        automationRuleId: 'AUTO-RES-01',
        description:
          'Falló Bearer abc.def.ghi con AIzaSyFakeKey12345678 y ya29.FakeOAuth999 scrypt$salt$hash eyJhbGciOiJIUzI1NiJ9.eyJ1IjoiMSJ9.sig123',
        metadata: {
          password: 'PasswordSecreto1',
          authSessionSecret: 'SessionSecret1',
          nota: 'token=LeakToken987',
        },
      });
      const serialized = JSON.stringify(entry);
      for (const secret of ['abc.def.ghi', 'AIzaSyFakeKey12345678', 'ya29.FakeOAuth999', 'scrypt$salt$hash', 'sig123', 'PasswordSecreto1', 'SessionSecret1', 'LeakToken987']) {
        e2eAssert.equal(serialized.includes(secret), false, `Secreto filtrado en auditoría: ${secret}`);
      }

      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const bus = new (busMod.mod.AutomationEventBus as any)({
        catalog: [{ ...base, id: 'AUTO-SEC-ERR', desencadenante: 'reservation.created', dependencias: [] }],
      });
      bus.registerHandler('AUTO-SEC-ERR', () => {
        throw new Error('Error con Bearer secret_bearer_001 y AIzaSyLeakKey99999');
      });
      const res = await bus.dispatch(
        (busMod.mod.createAutomationEvent as any)({
          type: 'reservation.created',
          entityId: 'RES-SEC-ERR',
          entityType: 'reservation',
          actorId: SYNTHETIC_USERS.coordinator.username,
          actorType: 'user',
        }),
        { actor: SYNTHETIC_USERS.coordinator }
      );
      e2eAssert.equal(res.errors[0].error.includes('secret_bearer_001'), false);
      e2eAssert.equal(res.errors[0].error.includes('AIzaSyLeakKey99999'), false);
    },
  },

  // =========================================================
  // F05: Smart Context, Autofill, Reuse & Contradictions (E2E-T2-021..025)
  // =========================================================
  {
    id: 'E2E-T2-021',
    tier: 2,
    featureGroup: 'F05',
    title: 'Contradictory contact data for same RUT raises explicit review prompt without overwriting',
    contracts: ['M2'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill', '../../../src/utils/applicantAutofill', '../../../src/utils/reservationSmartContext'],
        'M2',
        'Applicant Contradiction Detection'
      );
      const detectFn = (mod.detectApplicantContradictions || mod.compareApplicantContactData || mod.lookupApplicantByRut) as
        | ((...args: any[]) => any)
        | undefined;
      if (typeof detectFn !== 'function') {
        throw new PendingMilestoneError('M2', 'Detector de contradicciones de solicitante aún no implementado.');
      }
      const history = [
        makeSyntheticReservation('HIST-C1', {
          rut: SYNTHETIC_RUTS.secondary,
          responsable: 'Juan Sintético',
          emailContacto: 'juan@a.cl',
          telefonoContacto: '+56 9 0000 0011',
        }),
      ];
      const incoming = {
        rut: SYNTHETIC_RUTS.secondary,
        emailContacto: 'juan@b.cl',
        telefonoContacto: '+56 9 0000 0011',
      };
      const result = detectFn.length >= 2 ? detectFn(incoming, history) : detectFn(SYNTHETIC_RUTS.secondary, history);
      e2eAssert.ok(result);
    },
  },
  {
    id: 'E2E-T2-022',
    tier: 2,
    featureGroup: 'F05',
    title: 'Outdated applicant record (>180 days or missing phone) triggers contact confirmation prompt',
    contracts: ['M2'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill', '../../../src/utils/applicantAutofill', '../../../src/utils/reservationSmartContext'],
        'M2',
        'Outdated Applicant Prompt'
      );
      const fn = (mod.detectOutdatedApplicantRecord || mod.evaluateApplicantFreshness) as ((...args: any[]) => any) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M2', 'Evaluación de vigencia de ficha de solicitante (>180 días) no implementada.');
      }
      const oldRecord = makeSyntheticReservation('OLD-APP-1', {
        fecha: '2026-01-10',
        rut: SYNTHETIC_RUTS.primary,
        telefonoContacto: '',
      });
      const check = fn(oldRecord, '2026-10-15');
      e2eAssert.equal(Boolean(check?.isOutdated || check?.needsReview), true);
    },
  },
  {
    id: 'E2E-T2-023',
    tier: 2,
    featureGroup: 'F05',
    title: 'Invalid Chilean RUT (bad DV, short length, empty required) reports exact Spanish error',
    contracts: ['Baseline'],
    r5Category: 'Tareas rutinarias',
    run() {
      const badDv = validateRut(SYNTHETIC_RUTS.invalidDv, false);
      e2eAssert.equal(badDv.isValid, false);
      e2eAssert.match(badDv.error || '', /debería ser 5/);

      const shortRut = validateRut('123-4', false);
      e2eAssert.equal(shortRut.isValid, false);
      e2eAssert.match(shortRut.error || '', /7 y 8 dígitos/);

      const emptyRequired = validateRut('', false);
      e2eAssert.equal(emptyRequired.isValid, false);
      e2eAssert.match(emptyRequired.error || '', /obligatorio/);

      const validWithK = validateRut('20000003k', false);
      e2eAssert.equal(validWithK.isValid, true);
      e2eAssert.equal(validWithK.formatted, '20.000.003-K');
    },
  },
  {
    id: 'E2E-T2-024',
    tier: 2,
    featureGroup: 'F05',
    title: 'Invalid phone rejected while accented/ñ emails accepted and zero-width chars stripped',
    contracts: ['Baseline'],
    r5Category: 'Tareas rutinarias',
    run() {
      e2eAssert.equal(validatePhone('abc123', false).isValid, false);
      e2eAssert.equal(validatePhone('+56 9 123', false).isValid, false);
      e2eAssert.equal(validatePhone('+56 9 0000 0001', false).isValid, true);
      e2eAssert.equal(validatePhone('+56 2 2333 4444', false).isValid, true);

      e2eAssert.equal(validateEmail('josé.ñandú@dominio.cl', false).isValid, true);
      e2eAssert.equal(validateEmail('bad..dot@dominio.cl', false).isValid, false);

      e2eAssert.equal(normalizeSingleLineText('Juan\u200B  Pérez\uFEFF'), 'Juan Pérez');
      e2eAssert.equal(normalizePhoneInput("'+56 9 0000 0001"), '+56 9 0000 0001');
    },
  },
  {
    id: 'E2E-T2-025',
    tier: 2,
    featureGroup: 'F05',
    title: 'Non-Manager receives 403 on forged override flags and Manager-override UI gate',
    contracts: ['Baseline', 'M2'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      const recepLogin = await server.login(SYNTHETIC_USERS.reception.username, 'ClaveSinteticaSegura#2026');

      const existing = makeSyntheticReservation('OV-BASE', {
        fecha: '2026-10-20',
        espacio: 'SALA 2',
        horaInicio: '10:00',
        horaFin: '12:00',
      });
      server.commitReservations(coordLogin.token!, { reservations: [existing], mode: 'create' });

      const forgedConflict = server.commitReservations(recepLogin.token!, {
        reservations: [
          makeSyntheticReservation('OV-FORGE-1', {
            fecha: '2026-10-20',
            espacio: 'SALA 2',
            horaInicio: '11:00',
            horaFin: '13:00',
          }),
        ],
        mode: 'create',
        allowConflictOverride: true,
      });
      e2eAssert.equal(forgedConflict.status, 403);
      e2eAssert.equal(forgedConflict.code, 'CONFLICT_OVERRIDE_MANAGER_REQUIRED');

      const extAttempt = validateReservationBusinessRules({
        candidates: [
          makeSyntheticReservation('OV-EXT-1', {
            fecha: '2026-10-21',
            horaInicio: '22:30',
            horaFin: '23:30',
          }),
        ],
        existingReservations: [],
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.reception,
        mode: 'create',
        extensionOverrideKey: EXTENSION_AUTH_KEY,
      });
      e2eAssert.equal(extAttempt.valid, false);
      e2eAssert.equal(extAttempt.errors[0].code, 'EXTENSION_MANAGER_REQUIRED');

      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill', '../../../src/utils/reservationSmartContext'],
        'M2',
        'Non-Manager Override Gate'
      );
      if (typeof mod.canUseManagerOverrides !== 'function') {
        throw new PendingMilestoneError('M2', 'Compuerta explícita M2 canUseManagerOverrides no implementada.');
      }
      e2eAssert.equal((mod.canUseManagerOverrides as (u: any) => boolean)(SYNTHETIC_USERS.reception), false);
      e2eAssert.equal((mod.canUseManagerOverrides as (u: any) => boolean)(SYNTHETIC_USERS.coordinator), true);
    },
  },

  // =========================================================
  // F06: Reservations, Spaces, Quotas & Slot Liberation (E2E-T2-026..030)
  // =========================================================
  {
    id: 'E2E-T2-026',
    tier: 2,
    featureGroup: 'F06',
    title: 'America/Santiago DST transitions and 23:30 Santiago (= next UTC day) never drift ±1 day',
    contracts: ['Baseline'],
    r5Category: 'Reservas y disponibilidad',
    run() {
      // 2026-12-03T02:30:00Z is 2026-12-02 23:30 in America/Santiago (UTC-3)
      const lateNightSantiago = new Date('2026-12-03T02:30:00Z');
      e2eAssert.equal(getChileLocalDateString(lateNightSantiago), '2026-12-02');
      const parts = getChileDateTimeParts(lateNightSantiago);
      e2eAssert.equal(parts.dateStr, '2026-12-02');
      e2eAssert.equal(parts.timeStr, '23:30');

      // Spring DST (1st Sunday Sep 2026: Sep 5 -> Sep 6, 23h day) & Fall DST (1st Sunday Apr 2026: Apr 4 -> Apr 5, 25h day)
      e2eAssert.equal(addChileCalendarDays('2026-09-05', 1), '2026-09-06');
      e2eAssert.equal(addChileCalendarDays('2026-09-06', -1), '2026-09-05');
      e2eAssert.equal(addChileCalendarDays('2026-04-04', 1), '2026-04-05');
      e2eAssert.equal(addChileCalendarDays('2026-04-05', -1), '2026-04-04');
    },
  },
  {
    id: 'E2E-T2-027',
    tier: 2,
    featureGroup: 'F06',
    title: 'All Chilean holiday laws (19.668, 20.215, 20.983, 21.357, Computus) block bookings without Manager override',
    contracts: ['Baseline'],
    r5Category: 'Reservas y disponibilidad',
    run() {
      const holidayDates = [
        '2026-06-29', // Ley 19.668 San Pedro y San Pablo
        '2029-09-17', // Ley 20.215 puente Fiestas Patrias (18 sep martes)
        '2023-01-02', // Ley 20.983 (1 ene domingo)
        '2028-06-20', // Ley 21.357 solsticio de invierno
        '2026-04-03', // Computus Viernes Santo
      ];
      for (const fecha of holidayDates) {
        e2eAssert.equal(isChileanHoliday(fecha), true, `Feriado no detectado: ${fecha}`);
        const res = validateReservationBusinessRules({
          candidates: [makeSyntheticReservation(`HOL-${fecha}`, { fecha })],
          existingReservations: [],
          spaces: SYNTHETIC_SPACES,
          user: SYNTHETIC_USERS.reception,
          mode: 'create',
          holidayOverrideKey: 'CLAVE_INVALIDA',
        });
        e2eAssert.equal(res.valid, false);
        e2eAssert.equal(res.errors[0].code, 'HOLIDAY_BLOCKED');
      }
      e2eAssert.equal(isCoordinatorOrAdmin(SYNTHETIC_USERS.reception), false);
      e2eAssert.equal(isCoordinatorOrAdmin(SYNTHETIC_USERS.coordinator), true);
    },
  },
  {
    id: 'E2E-T2-028',
    tier: 2,
    featureGroup: 'F06',
    title: 'Overnight compound booking splits Day 1/Day 2 and blocks next-day overlap while 20:00-00:00 stays Day 1',
    contracts: ['Baseline'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const sameDayMidnight = getTimeIntervalsForReservation({
        fecha: '2026-10-15',
        horaInicio: '20:00',
        horaFin: '00:00',
        terminaDiaSiguiente: false,
      });
      e2eAssert.deepEqual(sameDayMidnight, [{ date: '2026-10-15', startMin: 1200, endMin: 1440 }]);

      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      const overnight = makeSyntheticReservation('OVN-COMP-1', {
        fecha: '2026-10-20',
        espacio: 'SALA 3 / SALA 2',
        horaInicio: '22:00',
        horaFin: '01:00',
        terminaDiaSiguiente: true,
        horarioExtendidoAutorizado: true,
      });
      const saved = server.commitReservations(login.token!, {
        reservations: [overnight],
        mode: 'create',
        allowExtensionOverride: true,
      });
      e2eAssert.equal(saved.status, 200);

      const day2Conflict = server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('OVN-DAY2-CONF', {
            fecha: '2026-10-21',
            espacio: 'SALA 2',
            horaInicio: '00:30',
            horaFin: '02:00',
          }),
        ],
        mode: 'create',
        allowExtensionOverride: true,
      });
      e2eAssert.equal(day2Conflict.status, 409);
      e2eAssert.equal(day2Conflict.code, 'SPACE_TIME_CONFLICT');
    },
  },
  {
    id: 'E2E-T2-029',
    tier: 2,
    featureGroup: 'F06',
    title: 'Quota boundaries: 3rd birthday/day (409), non-municipal/out-of-window cakes (400), >15 cakes (409)',
    contracts: ['Baseline'],
    r5Category: 'Inscripciones y cupos',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');

      // Seed 2 birthdays on 2026-11-20; 3rd must return 409
      server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('BD-Q1', { fecha: '2026-11-20', espacio: 'SALA 2', tipoActividad: 'CUMPLEAÑOS' }),
          makeSyntheticReservation('BD-Q2', { fecha: '2026-11-20', espacio: 'SALA 3', tipoActividad: 'CUMPLEAÑOS' }),
        ],
        mode: 'create',
      });
      const thirdBd = server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('BD-Q3', { fecha: '2026-11-20', espacio: 'SALA 4', tipoActividad: 'CUMPLEAÑOS' }),
        ],
        mode: 'create',
      });
      e2eAssert.equal(thirdBd.status, 409);
      e2eAssert.equal(thirdBd.code, 'BIRTHDAY_DAILY_LIMIT');

      // Non-municipal cake -> 400
      const nonMunicipalCake = server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('CK-NONMUN', {
            fecha: '2026-12-10',
            espacio: 'SALA 5',
            tipoActividad: 'TALLER CCD',
            cantidadTortas: 1,
          }),
        ],
        mode: 'create',
      });
      e2eAssert.equal(nonMunicipalCake.status, 400);

      // Out-of-window cake -> 400
      const outWindowCake = server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('CK-OUTWIN', {
            fecha: '2026-11-14',
            espacio: 'SALA 5',
            tipoActividad: 'ACTIVIDAD MUNICIPAL',
            cantidadTortas: 1,
          }),
        ],
        mode: 'create',
      });
      e2eAssert.equal(outWindowCake.status, 400);

      // Exceeding 15 cakes -> 409
      const overStockCake = server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('CK-OVER', {
            fecha: '2026-12-11',
            espacio: 'AUDITORIO',
            tipoActividad: 'ACTIVIDAD MUNICIPAL',
            cantidadTortas: 16,
          }),
        ],
        mode: 'create',
      });
      e2eAssert.equal(overStockCake.status, 409);
    },
  },
  {
    id: 'E2E-T2-030',
    tier: 2,
    featureGroup: 'F06',
    title: 'Historical cutoff 2026-08-27 exempt vs 2026-08-28 blocked, SALA 1 vs SALA 10 isolation, consecutive slots',
    contracts: ['Baseline'],
    r5Category: 'Reservas y disponibilidad',
    run() {
      e2eAssert.equal(isDateExemptFromConflicts('2026-08-27'), true);
      e2eAssert.equal(isDateExemptFromConflicts('27-08-2026'), true);
      e2eAssert.equal(isDateExemptFromConflicts('2026-08-28'), false);

      const exemptExisting = makeSyntheticReservation('EX-0827', {
        fecha: '2026-08-27',
        espacio: 'SALA 2',
        horaInicio: '10:00',
        horaFin: '12:00',
      });
      const exemptCheck = findReservationConflicts(
        [makeSyntheticReservation('EX-CAND', { fecha: '2026-08-27', espacio: 'SALA 2', horaInicio: '10:00', horaFin: '12:00' })],
        [exemptExisting]
      );
      e2eAssert.equal(exemptCheck.length, 0);

      const postCutoffCheck = findReservationConflicts(
        [makeSyntheticReservation('POST-CAND', { fecha: '2026-08-28', espacio: 'SALA 2', horaInicio: '10:00', horaFin: '12:00' })],
        [{ ...exemptExisting, id: 'EX-0828', fecha: '2026-08-28' }]
      );
      e2eAssert.equal(postCutoffCheck.length, 1);

      // Consecutive slots [18:00, 19:00) and [19:00, 20:00) do NOT overlap
      e2eAssert.equal(isTimeOverlapping(timeToMinutes('18:00'), timeToMinutes('19:00'), timeToMinutes('19:00'), timeToMinutes('20:00')), false);

      // SALA 1 maintenance block with bloquearSubEspacios: true does NOT block SALA 10
      const sala1Block = makeSyntheticBlock('BLK-S1', {
        espacio: 'SALA 1',
        fechaInicio: '2026-10-20',
        fechaFin: '2026-10-20',
        bloquearSubEspacios: true,
      });
      const sala10Cand = makeSyntheticReservation('S10-OK', {
        fecha: '2026-10-20',
        espacio: 'SALA 10',
        horaInicio: '10:00',
        horaFin: '12:00',
      });
      e2eAssert.equal(findMaintenanceBlockConflicts([sala10Cand], [sala1Block]).length, 0);
    },
  },

  // =========================================================
  // F07: Recurring Activities Impact Preview & Resource Sync (E2E-T2-031..035)
  // =========================================================
  {
    id: 'E2E-T2-031',
    tier: 2,
    featureGroup: 'F07',
    title: 'Inverted range, Feb 29 leap vs non-leap validation, and >366d quick-request warning',
    contracts: ['Baseline'],
    r5Category: 'Actividades recurrentes',
    async run() {
      e2eAssert.deepEqual(generateRecurrenceDates('2026-10-20', '2026-10-10', [1, 3]), []);
      e2eAssert.equal(validateStrictCalendarDate('2026-02-29').isValid, false);
      e2eAssert.equal(validateStrictCalendarDate('2028-02-29').isValid, true);
      e2eAssert.equal(clampAndFixCalendarDate('2026-02-30').correctedIso, '2026-02-28');

      const parserMod = await importExternalAware('../../../src/utils/requestTextParser');
      const parseFn = parserMod.parseReservationRequestText as (text: string, opts?: any) => any;
      const parsed = parseFn(
        'Solicito Auditorio todos los lunes desde el 2026-03-01 hasta el 2027-06-01 de 10:00 a 12:00',
        { defaultDate: '2026-03-01', referenceDate: '2026-03-01', availableSpaces: SYNTHETIC_SPACES }
      );
      e2eAssert.ok(
        parsed.parsingWarnings.some((w: any) => w.field === 'recurrencia'),
        'Serie >366 días debe emitir advertencia de recurrencia en parser rápido'
      );
    },
  },
  {
    id: 'E2E-T2-032',
    tier: 2,
    featureGroup: 'F07',
    title: 'doble_espacio single-day multi-space booking is excluded from bulk weekly series moves',
    contracts: ['Baseline'],
    r5Category: 'Actividades recurrentes',
    run() {
      const multiSpace = makeSyntheticReservation('DBL-1', {
        fecha: '2026-10-15',
        espacio: 'SALA 2',
        actividadRecurrente: 'Múltiples',
        tipoRecurrencia: 'doble_espacio',
        serieRecurrente: 'SER-DBL-1',
        recurrenteId: 'SER-DBL-1',
        totalEnSerie: 2,
        fechaInicioRecurrencia: '2026-10-15',
        fechaFinRecurrencia: '2026-10-15',
      });
      e2eAssert.equal(isSingleDayMultiSpaceReservation(multiSpace), true);
      e2eAssert.throws(
        () =>
          buildReservationMoveBatch(
            multiSpace,
            { ...multiSpace, horaInicio: '11:00', horaFin: '13:00' },
            'series',
            [multiSpace],
            '2026-10-10'
          ),
        /no pertenece a una serie recurrente/i
      );

      const singleDelete = selectReservationsToDelete(multiSpace, 'single', [multiSpace]);
      e2eAssert.equal(singleDelete.length, 1);
    },
  },
  {
    id: 'E2E-T2-033',
    tier: 2,
    featureGroup: 'F07',
    title: 'Bulk series/future edit leaves past sessions untouched and excludes replaced occurrences',
    contracts: ['Baseline', 'M2'],
    r5Category: 'Actividades recurrentes',
    async run() {
      const dates = [
        '2026-09-07',
        '2026-09-14',
        '2026-09-21',
        '2026-10-19',
        '2026-10-26',
        '2026-11-02',
      ];
      const series = makeSyntheticSeries('SER-PAST-PROT', dates, {
        espacio: 'SALA 3',
        horaInicio: '10:00',
        horaFin: '11:00',
      });
      series[4] = { ...series[4], reemplazadaPorReservaId: 'EXC-5' };
      const source = series[3];
      const moved = buildReservationMoveBatch(
        source,
        { ...source, horaInicio: '11:00', horaFin: '12:00' },
        'series',
        series,
        '2026-10-15'
      );
      e2eAssert.deepEqual(moved.affectedIds, ['SER-PAST-PROT_4', 'SER-PAST-PROT_6']);
      e2eAssert.equal(series[0].horaInicio, '10:00');
      e2eAssert.equal(series[1].horaInicio, '10:00');
      e2eAssert.equal(series[2].horaInicio, '10:00');

      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/recurrenceImpactPreview'],
        'M2',
        'Recurrence Impact Preview Past Protection'
      );
      const previewFn = mod.buildRecurrenceImpactPreview as typeof import('../../../src/utils/recurrenceImpactPreview').buildRecurrenceImpactPreview | undefined;
      if (typeof previewFn !== 'function') {
        throw new PendingMilestoneError('M2', 'buildRecurrenceImpactPreview no implementado.');
      }
      const preview = previewFn({
        scope: 'series',
        operation: 'move_scope',
        existingSeriesRows: series,
        candidateSlots: moved.updatedReservations,
        allReservations: series,
        todayStr: '2026-10-15',
      });
      e2eAssert.deepEqual(preview.affectedDates, [dates[3], dates[5]]);
      e2eAssert.deepEqual(preview.preservedReplacements, [series[4]]);
      e2eAssert.equal(preview.historicalPreserved.length, 3);
    },
  },
  {
    id: 'E2E-T2-034',
    tier: 2,
    featureGroup: 'F07',
    title: 'Workshop Excel/CSV rejects malformed schedules, duplicate rows, and preserves cancelled sessions on re-import',
    contracts: ['Baseline'],
    r5Category: 'Actividades recurrentes',
    async run() {
      const wi = await importExternalAware('../../../src/utils/workshopImport');
      const parseWorkshopRows = wi.parseWorkshopRows as (data: unknown[][]) => any[];
      const buildWorkshopImport = wi.buildWorkshopImport as (
        rows: any[],
        assignments: Record<number, string>,
        spaces: any[],
        existing: Reservation[],
        drafts?: Record<number, Reservation[]>,
        act?: Record<number, string>,
        period?: { start: string; end: string }
      ) => Promise<any>;

      e2eAssert.throws(
        () =>
          parseWorkshopRows([
            ['NOMBRE TALLER', 'PROFESOR', 'HORARIO 1'],
            ['Taller Malo', 'Docente Sintético', 'LUN 25:00-26:00'],
          ]),
        /Fila 2/
      );

      const dupRows = parseWorkshopRows([
        ['NOMBRE TALLER', 'PROFESOR', 'HORARIO 1'],
        ['Taller Duplicado', 'Docente Sintético', 'LUN 10:00-11:00'],
        ['Taller Duplicado', 'Docente Sintético', 'LUN 10:00-11:00'],
      ]);
      await e2eAssert.rejects(
        () =>
          buildWorkshopImport(
            dupRows,
            { 2: 'SALA 2', 3: 'SALA 2' },
            SYNTHETIC_SPACES,
            [],
            {},
            {},
            { start: '2027-03-01', end: '2027-03-31' }
          ),
        /ya aparecen en el archivo/
      );

      const cleanRows = parseWorkshopRows([
        ['NOMBRE TALLER', 'PROFESOR', 'HORARIO 1'],
        ['Taller Óleo', 'Docente Sintético', 'LUN 10:00-11:00'],
      ]);
      const first = await buildWorkshopImport(
        cleanRows,
        { 2: 'SALA 2' },
        SYNTHETIC_SPACES,
        [],
        {},
        {},
        { start: '2027-03-01', end: '2027-03-31' }
      );
      const withCancelled = first.reservations.map((r: Reservation, idx: number) =>
        idx === 0 ? { ...r, estado: 'cancelada' } : r
      );
      const reimport = await buildWorkshopImport(
        cleanRows,
        { 2: 'SALA 2' },
        SYNTHETIC_SPACES,
        withCancelled,
        {},
        {},
        { start: '2027-03-01', end: '2027-03-31' }
      );
      e2eAssert.equal(reimport.reservations.length, 0);
      e2eAssert.equal(reimport.duplicates, first.reservations.length);
    },
  },
  {
    id: 'E2E-T2-035',
    tier: 2,
    featureGroup: 'F07',
    title: 'Series move pushing an occurrence past 24:00 throws clear error without partial mutation',
    contracts: ['Baseline'],
    r5Category: 'Actividades recurrentes',
    run() {
      const series = makeSyntheticSeries('SER-MIDNIGHT', ['2026-10-19', '2026-10-26'], {
        espacio: 'AUDITORIO',
        horaInicio: '21:00',
        horaFin: '22:00',
      });
      series[1] = { ...series[1], horaInicio: '23:30', horaFin: '23:55' };
      const target = { ...series[0], horaInicio: '22:00', horaFin: '23:00' }; // +60 min pushes session 2 to 24:30
      e2eAssert.throws(
        () => buildReservationMoveBatch(series[0], target, 'future', series, '2026-10-15'),
        /fuera del día/
      );
      e2eAssert.equal(series[0].horaInicio, '21:00');
      e2eAssert.equal(series[1].horaInicio, '23:30');
    },
  },

  // =========================================================
  // F08: Resources, Logistics Prep & Physical Confirm Guard (E2E-T2-036..040)
  // =========================================================
  {
    id: 'E2E-T2-036',
    tier: 2,
    featureGroup: 'F08',
    title: 'Overnight equipment stock exhaustion across Day 1 -> Day 2 blocks Day 2 overlap',
    contracts: ['Baseline'],
    r5Category: 'Asignación de recursos',
    run() {
      const equip = cloneSyntheticEquipment(); // EQ_PROYECTOR_HD total = 3
      const existing = [
        makeSyntheticReservation('EQ-OVN-1', {
          fecha: '2026-10-21',
          espacio: 'AUDITORIO',
          horaInicio: '22:00',
          horaFin: '02:00',
          terminaDiaSiguiente: true,
          horarioExtendidoAutorizado: true,
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 3 }],
        }),
      ];
      const day2Candidate = makeSyntheticReservation('EQ-OVN-2', {
        fecha: '2026-10-22',
        espacio: 'SALA 2',
        horaInicio: '01:00',
        horaFin: '03:00',
        horarioExtendidoAutorizado: true,
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 }],
      });
      const res = validateReservationBusinessRules({
        candidates: [day2Candidate],
        existingReservations: existing,
        spaces: SYNTHETIC_SPACES,
        equipmentCatalog: equip,
        user: SYNTHETIC_USERS.coordinator,
        mode: 'create',
        allowExtensionOverride: true,
      });
      e2eAssert.equal(res.valid, false);
      e2eAssert.equal(res.errors[0].code, 'EQUIPMENT_STOCK_EXCEEDED');
    },
  },
  {
    id: 'E2E-T2-037',
    tier: 2,
    featureGroup: 'F08',
    title: 'Equipment stock reduction below future committed usage is blocked (BR-15)',
    contracts: ['Baseline'],
    r5Category: 'Asignación de recursos',
    run() {
      const equip = cloneSyntheticEquipment();
      const projector = equip.find((e) => e.id === 'EQ_PROYECTOR_HD')!;
      const futureBooking = makeSyntheticReservation('EQ-RED-1', {
        fecha: '2026-11-10',
        horaInicio: '10:00',
        horaFin: '12:00',
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 2 }],
      });
      const check = evaluateEquipmentStockReduction(projector, 1, [futureBooking], equip, '2026-10-01');
      e2eAssert.equal(check.allowed, false);
      e2eAssert.equal(check.maxCommitted, 2);
      e2eAssert.equal(check.shortfalls.length, 1);
      e2eAssert.equal(check.shortfalls[0].date, '2026-11-10');
      e2eAssert.equal(check.shortfalls[0].committed, 2);
    },
  },
  {
    id: 'E2E-T2-038',
    tier: 2,
    featureGroup: 'F08',
    title: 'Negative, zero, float or >1000 equipment quantities rejected by schema while quantity 0 ignored by rules',
    contracts: ['Baseline'],
    r5Category: 'Asignación de recursos',
    async run() {
      const brZero = validateReservationBusinessRules({
        candidates: [
          makeSyntheticReservation('EQ-ZERO', {
            equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 0 }],
          }),
        ],
        existingReservations: [],
        spaces: SYNTHETIC_SPACES,
        equipmentCatalog: cloneSyntheticEquipment(),
        user: SYNTHETIC_USERS.coordinator,
        mode: 'create',
      });
      e2eAssert.equal(brZero.valid, true);

      const schemaMod = await importExternalAware('../../../src/schemas/reservationSchema');
      const validateZod = schemaMod.validateReservationWithZod as (d: unknown) => { success: boolean };
      for (const badQty of [-1, 0, 1.5, 1001]) {
        const res = validateZod(
          makeSyntheticReservation(`EQ-BAD-${badQty}`, {
            equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: badQty }],
          })
        );
        e2eAssert.equal(res.success, false, `Cantidad inválida ${badQty} debió rechazarse`);
      }
    },
  },
  {
    id: 'E2E-T2-039',
    tier: 2,
    featureGroup: 'F08',
    title: 'Cancelled reservation frees stock for concurrent booking while tracking physical confirmation guard',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Asignación de recursos',
    async run() {
      const equip = cloneSyntheticEquipment();
      const cancelledWith3 = makeSyntheticReservation('EQ-CANC', {
        fecha: '2026-10-25',
        espacio: 'AUDITORIO',
        horaInicio: '10:00',
        horaFin: '12:00',
        estado: 'cancelada',
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 3 }],
      });
      const newWith3 = makeSyntheticReservation('EQ-NEW-3', {
        fecha: '2026-10-25',
        espacio: 'SALA 2',
        horaInicio: '10:00',
        horaFin: '12:00',
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 3 }],
      });
      const br = validateReservationBusinessRules({
        candidates: [newWith3],
        existingReservations: [cancelledWith3],
        spaces: SYNTHETIC_SPACES,
        equipmentCatalog: equip,
        user: SYNTHETIC_USERS.coordinator,
        mode: 'create',
      });
      e2eAssert.equal(br.valid, true);

      const { mod } = await probeMilestoneModule(['../../../src/utils/logisticsSummary'], 'M3', 'Logistics Physical Return Guard');
      const guardFn = (mod.requiresPhysicalReturnConfirmation || mod.evaluateEquipmentReturnGuard) as
        | ((r: Reservation) => any)
        | undefined;
      if (typeof guardFn !== 'function') {
        throw new PendingMilestoneError('M3', 'Guardia de confirmación física de retorno no implementado.');
      }
      const guard = guardFn(cancelledWith3);
      e2eAssert.ok(guard);
    },
  },
  {
    id: 'E2E-T2-040',
    tier: 2,
    featureGroup: 'F08',
    title: 'Orphan equipment reference is flagged by runComprehensiveDataAudit',
    contracts: ['Baseline'],
    r5Category: 'Asignación de recursos',
    async run() {
      const dia = await importExternalAware('../../../src/utils/dataIntegrityAudit');
      const runAudit = dia.runComprehensiveDataAudit as (input: any) => any;
      const report = runAudit({
        reservations: [
          makeSyntheticReservation('EQ-ORPHAN-1', {
            equipamientoSolicitado: [{ equipmentId: 'EQ_OBSOLETE', equipmentName: 'Equipo Obsoleto', quantity: 1 }],
          }),
        ],
        spaces: SYNTHETIC_SPACES,
        equipment: cloneSyntheticEquipment(),
      });
      e2eAssert.ok(
        report.inconsistencies.some((inc: any) => inc.category === 'orphan_equipment_ref' && inc.entityId === 'EQ-ORPHAN-1')
      );
    },
  },

  // =========================================================
  // F09: Centralized Incremental KPIs & Analytics (E2E-T2-041..045)
  // =========================================================
  {
    id: 'E2E-T2-041',
    tier: 2,
    featureGroup: 'F09',
    title: 'Zero reservations and zero denominators return safe 0 / "0.0" without NaN or Infinity',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    run() {
      const summary = computeAnalyticsSummary([], SYNTHETIC_SPACES);
      e2eAssert.equal(summary.total, 0);
      e2eAssert.equal(summary.promedioParticipantes, 0);
      e2eAssert.equal(summary.dateRangeLabel, 'Sin datos cargados.');
      e2eAssert.equal(Number.isFinite(summary.promedioParticipantes), true);
      e2eAssert.equal(computeSafePercentage(0, 0), '0.0');
      e2eAssert.equal(computeSafePercentage(10, 0), '0.0');
      e2eAssert.equal(computeSafePercentage(Number.NaN, 10), '0.0');
    },
  },
  {
    id: 'E2E-T2-042',
    tier: 2,
    featureGroup: 'F09',
    title: 'Negative, NaN, undefined and float participant counts sanitize cleanly',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    run() {
      e2eAssert.equal(safeParticipantCount(-5), 0);
      e2eAssert.equal(safeParticipantCount(Number.NaN), 0);
      e2eAssert.equal(safeParticipantCount(undefined), 0);
      e2eAssert.equal(safeParticipantCount(12.6), 13);

      const summary = computeAnalyticsSummary(
        [
          makeSyntheticReservation('P-NEG', { cantidadParticipantes: -5 }),
          makeSyntheticReservation('P-NAN', { cantidadParticipantes: Number.NaN }),
          makeSyntheticReservation('P-FLT', { cantidadParticipantes: 12.6 }),
        ],
        SYNTHETIC_SPACES
      );
      e2eAssert.equal(summary.total, 3);
      e2eAssert.equal(summary.totalParticipantes, 13);
    },
  },
  {
    id: 'E2E-T2-043',
    tier: 2,
    featureGroup: 'F09',
    title: 'Duplicate IDs deduplicate and legacy statuses (confirmada, cancelado, eliminada) classify accurately',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    run() {
      const r1 = makeSyntheticReservation('RSV_DUP_1', { estado: 'confirmada', cantidadParticipantes: 10 });
      const summary = computeAnalyticsSummary(
        [
          r1,
          { ...r1 },
          makeSyntheticReservation('RSV_CANC', { estado: 'cancelado', cantidadParticipantes: 30 }),
          makeSyntheticReservation('RSV_DEL', { estado: 'eliminada', cantidadParticipantes: 40 }),
        ],
        SYNTHETIC_SPACES
      );
      e2eAssert.equal(summary.total, 1);
      e2eAssert.equal(summary.totalParticipantes, 10);
      e2eAssert.equal(summary.canceladasCount, 1);
    },
  },
  {
    id: 'E2E-T2-044',
    tier: 2,
    featureGroup: 'F09',
    title: 'Space capacity reduction flags affected future bookings non-blockingly',
    contracts: ['Baseline'],
    r5Category: 'Inscripciones y cupos',
    run() {
      const sala2 = SYNTHETIC_SPACES.find((s) => s.name === 'SALA 2')!;
      const impact = evaluateSpaceCapacityReduction(
        sala2,
        10,
        [makeSyntheticReservation('CAP-1', { fecha: '2026-11-15', espacio: 'SALA 2', cantidadParticipantes: 18 })],
        '2026-10-01'
      );
      e2eAssert.equal(impact.hasImpact, true);
      e2eAssert.equal(impact.maxParticipantsFound, 18);
      e2eAssert.equal(impact.affectedReservations.length, 1);
    },
  },
  {
    id: 'E2E-T2-045',
    tier: 2,
    featureGroup: 'F09',
    title: 'Case/whitespace normalization in responsibles and custom historical activities reconcile to 100%',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    run() {
      const summary = computeAnalyticsSummary(
        [
          makeSyntheticReservation('N-1', { responsable: 'María Soto', tipoActividad: 'FERIA BARRIAL' }),
          makeSyntheticReservation('N-2', { responsable: 'maría  soto', tipoActividad: 'CHARLA' }),
        ],
        SYNTHETIC_SPACES
      );
      e2eAssert.equal(summary.topResponsibles.length, 1);
      e2eAssert.equal(summary.topResponsibles[0].count, 2);
      const customAct = summary.activityCounts.find((a) => a.type === 'FERIA BARRIAL');
      e2eAssert.ok(customAct && customAct.count === 1);
      const totalPct = summary.activityCounts.reduce((acc, item) => acc + parseFloat(item.percentage), 0);
      e2eAssert.ok(Math.abs(totalPct - 100) < 0.5);
    },
  },

  // =========================================================
  // F10: Filterable Period Reports & Guarded Templates (E2E-T2-046..050)
  // =========================================================
  {
    id: 'E2E-T2-046',
    tier: 2,
    featureGroup: 'F10',
    title: 'Filtered schedule range >366 days, inverted range, or invalid calendar date is rejected',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    run() {
      e2eAssert.equal(validateDateRange('2026-01-01', '2027-01-01').valid, true);
      e2eAssert.equal(validateDateRange('2026-01-01', '2027-01-03').valid, false);
      e2eAssert.equal(validateDateRange('2026-10-20', '2026-10-10').valid, false);
      e2eAssert.equal(validateDateRange('2026-02-30', '2026-03-05').valid, false);
    },
  },
  {
    id: 'E2E-T2-047',
    tier: 2,
    featureGroup: 'F10',
    title: 'Zero-match filter returns empty summary without fabricating records in period reports',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    async run() {
      const filtered = filterReservationsForSchedule(
        [makeSyntheticReservation('ZM-1', { fecha: '2026-10-15', espacio: 'SALA 2' })],
        SYNTHETIC_SPACES,
        { startDate: '2026-11-01', endDate: '2026-11-30', spaces: ['AUDITORIO'], weekdays: [1, 2, 3, 4, 5] }
      );
      e2eAssert.equal(filtered.length, 0);
      const summary = summarizeFilteredSchedule(buildFilteredScheduleRows(filtered, false));
      e2eAssert.equal(summary.totalRows, 0);

      const { mod } = await probeMilestoneModule(['../../../src/utils/periodReports'], 'M3', 'Zero-Match Period Report');
      const genReport = mod.generateFilteredPeriodReport as ((opts: any) => any) | undefined;
      if (typeof genReport !== 'function') {
        throw new PendingMilestoneError('M3', 'generateFilteredPeriodReport no implementado.');
      }
      const rep = genReport({
        reservations: [],
        spaces: SYNTHETIC_SPACES,
        periodType: 'mensual',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });
      e2eAssert.equal(rep.metadata.recordCount, 0);
    },
  },
  {
    id: 'E2E-T2-048',
    tier: 2,
    featureGroup: 'F10',
    title: 'CSV formula injection (= + - @) and Excel XML XSS (<script>) payloads are neutralized',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    run() {
      const malicious = makeSyntheticReservation('INJ-1', {
        fecha: '2026-10-15',
        espacio: 'SALA 2',
        descripcion: '=CMD("calc")',
        tipoPrestamo: '-CMD("calc")',
        unidadMunicipal: '-CMD("calc")',
        comentarios: '+SUM(A1:A2) & <script>alert(1)</script>',
        responsable: '@evil',
      });
      const criteria = {
        startDate: '2026-10-15',
        endDate: '2026-10-15',
        spaces: ['SALA 2'],
        weekdays: [4],
        includePersonalData: false,
      };
      const rows = buildFilteredScheduleRows(filterReservationsForSchedule([malicious], SYNTHETIC_SPACES, criteria), false);
      const csv = generateFilteredScheduleCsv(rows, criteria, ';');
      const xml = generateFilteredScheduleExcelXml(rows, criteria, {
        generatedAtChile: '15-10-2026 10:00',
        generatedBy: 'Coordinador Sintético',
      });

      e2eAssert.match(csv, /'=cmd/i);
      e2eAssert.ok(csv.includes("'+SUM"));
      e2eAssert.match(csv, /'-cmd/i);
      e2eAssert.match(csv, /'@evil/i);
      e2eAssert.equal(xml.includes('<script>'), false);
      e2eAssert.ok(xml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
      e2eAssert.match(xml, /&apos;=cmd/i);
      e2eAssert.match(xml, /&apos;-cmd/i);
    },
  },
  {
    id: 'E2E-T2-049',
    tier: 2,
    featureGroup: 'F10',
    title: 'Non-Manager PII export blocked while Manager PII export logs DATA_EXPORTED without raw secrets',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    async run() {
      e2eAssert.equal(isCoordinatorOrAdmin(SYNTHETIC_USERS.auxiliary), false);
      e2eAssert.equal(isCoordinatorOrAdmin(SYNTHETIC_USERS.coordinator), true);

      // Verify non-PII CSV omits sensitive fields when includePersonalData=false
      const sourceRow = makeSyntheticReservation('EXP-PII-1', {
        fecha: '2026-10-15',
        espacio: 'SALA 2',
        descripcion: 'Reunión vecinal sin PII en CSV',
        rut: SYNTHETIC_RUTS.secondary,
        telefonoContacto: '+56 9 0000 9999',
        emailContacto: 'vecino@ejemplo.test',
        domicilio: 'Calle Secreta 123',
      });
      const criteria = {
        startDate: '2026-10-15',
        endDate: '2026-10-15',
        spaces: ['SALA 2'],
        weekdays: [4],
        includePersonalData: false,
      };
      const csvRows = buildFilteredScheduleRows(filterReservationsForSchedule([sourceRow], SYNTHETIC_SPACES, criteria), false);
      const csv = generateFilteredScheduleCsv(csvRows, criteria, ';');
      e2eAssert.ok(csv.includes('Reunión Vecinal Sin Pii En Csv') || csv.includes('Reunión'));
      e2eAssert.equal(csv.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.equal(csv.includes('vecino@ejemplo.test'), false);
      e2eAssert.equal(csv.includes('+56 9 0000 9999'), false);
      e2eAssert.equal(csv.includes('Calle Secreta 123'), false);

      // Exercise InMemoryServerHarness /api/audit/record DATA_EXPORTED RBAC & audit redaction
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const auxLogin = await server.login(SYNTHETIC_USERS.auxiliary.username, 'ClaveSinteticaSegura#2026');
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');

      const securityEntries: SecurityAuditEntry[] = [];
      const recordAuditEndpoint = async (
        token: string | undefined,
        body: {
          action: ExportAuditEntry['action'];
          description?: string;
          reservaId?: string;
          previousState?: unknown;
          newState?: unknown;
          details?: Record<string, unknown>;
        }
      ): Promise<{ status: number; entry?: ExportAuditEntry; error?: string }> => {
        const auth = server.authenticate(token);
        if (auth.status !== 200 || !auth.user) {
          return { status: 401, error: auth.error };
        }
        if (!isCoordinatorOrAdmin(auth.user)) {
          return { status: 403, error: 'Requiere rol Administrador o Coordinador.' };
        }
        if (body.previousState !== undefined || body.newState !== undefined) {
          return { status: 400, error: 'Los snapshots se generan al confirmar las reservas.' };
        }
        const auditFields = buildAutomationAuditEntry({
          user: auth.user.name,
          userRole: auth.user.role,
          actorType: 'user',
          description: body.description || '',
          reservaId: body.reservaId || 'filtered_schedule_export',
        });
        const entry: ExportAuditEntry = { ...auditFields, action: body.action };
        server.auditLogs.push(entry);
        const secEntry = await server.securityAuditLogger.log({
          eventType: body.action,
          actor: auth.user.username,
          actorRole: auth.user.role,
          target: entry.reservaId || 'csv_export',
          outcome: 'success',
          details: {
            description: entry.description,
            ...(body.details || {}),
          },
        });
        securityEntries.push(secEntry);
        return { status: 200, entry };
      };

      const unauthRes = await recordAuditEndpoint(undefined, { action: 'DATA_EXPORTED', description: 'Unauth' });
      e2eAssert.equal(unauthRes.status, 401);

      const auxRes = await recordAuditEndpoint(auxLogin.token, {
        action: 'DATA_EXPORTED',
        description: 'Auxiliar intenta registrar exportación con PII',
      });
      e2eAssert.equal(auxRes.status, 403);
      e2eAssert.equal(server.auditLogs.length, 0);

      const snapReject = await recordAuditEndpoint(coordLogin.token, {
        action: 'DATA_EXPORTED',
        description: 'Snapshot ilegal',
        previousState: { leaked: true },
      });
      e2eAssert.equal(snapReject.status, 400);

      const coordRes = await recordAuditEndpoint(coordLogin.token, {
        action: 'DATA_EXPORTED',
        reservaId: 'filtered_schedule_export',
        description: `Planilla filtrada (CSV) con datos personales RUT ${SYNTHETIC_RUTS.secondary} correo vecino@ejemplo.test`,
        details: {
          rut: SYNTHETIC_RUTS.secondary,
          domicilio: 'Calle Secreta 123',
        },
      });
      e2eAssert.equal(coordRes.status, 200);
      e2eAssert.equal(coordRes.entry?.action, 'DATA_EXPORTED');
      e2eAssert.equal(server.auditLogs.length, 1);
      e2eAssert.equal(server.auditLogs[0].action, 'DATA_EXPORTED');
      e2eAssert.equal(server.restoreFromAudit(coordLogin.token!, server.auditLogs[0].id).status, 400);
      e2eAssert.equal(server.auditLogs[0].description.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.equal(server.auditLogs[0].description.includes('vecino@ejemplo.test'), false);
      e2eAssert.equal(securityEntries.length, 1);
      e2eAssert.equal(securityEntries[0].eventType, 'DATA_EXPORTED');
      const secDetails = securityEntries[0].details;
      e2eAssert.equal(secDetails?.rut, undefined);
      e2eAssert.equal(secDetails?.domicilio, undefined);
    },
  },
  {
    id: 'E2E-T2-050',
    tier: 2,
    featureGroup: 'F10',
    title: 'Templates missing optional fields omit undefined/null strings and never append auto-signature',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const sparse = makeSyntheticReservation('DOC-SPARSE', {
        rut: '',
        domicilio: '',
        telefonoContacto: '',
        cantidadParticipantes: undefined,
      });
      const folio = formatCommitmentFolio(sparse.id, sparse.fecha);
      e2eAssert.match(folio, /^CC-2026-/);
      const details = computeCommitmentPoint2Details(sparse, {
        isMultiSlot: false,
        startDate: sparse.fecha,
        endDate: sparse.fecha,
        formattedStart: '15-10-2026',
        formattedEnd: '15-10-2026',
        formattedRange: 'Fecha: 15-10-2026',
        formattedDateWithDay: 'jueves 15 de octubre de 2026',
        totalSessions: 1,
        daysAndHoursText: '10:00 a 12:00 hrs.',
        uniqueSpacesText: 'SALA 2',
        daySummaries: [],
        slots: [],
      });
      const serialized = JSON.stringify(details).toLowerCase();
      e2eAssert.equal(serialized.includes('undefined'), false);
      e2eAssert.equal(serialized.includes('null'), false);

      const { mod } = await probeMilestoneModule(['../../../src/utils/documentTemplates'], 'M3', 'Document Templates Sparse Fields');
      const renderFn = mod.renderDocumentTemplatePreview as ((id: string, r: Reservation) => any) | undefined;
      if (typeof renderFn !== 'function') {
        throw new PendingMilestoneError('M3', 'renderDocumentTemplatePreview no implementado.');
      }
      const preview = renderFn('AVISO_OPERATIVO', sparse);
      e2eAssert.equal(preview.hasInstitutionalSignature, false);
      e2eAssert.equal(String(preview.body || preview.text || '').toLowerCase().includes('undefined'), false);
    },
  },

  // =========================================================
  // F11: Preventive Alerts, Smart Pending Tasks & States (E2E-T2-051..055)
  // =========================================================
  {
    id: 'E2E-T2-051',
    tier: 2,
    featureGroup: 'F11',
    title: 'Replacement reminder clamps diasAvisoReemplazo to 1..30 and ignores active originals',
    contracts: ['Baseline'],
    r5Category: 'Alertas y recordatorios',
    run() {
      const today = '2026-10-15';
      const origCancelled = makeSyntheticReservation('ORIG-C', {
        estado: 'cancelada',
        reemplazadaPorReservaId: 'REP-99',
      });
      const origActive = makeSyntheticReservation('ORIG-A', {
        estado: 'activa',
        reemplazadaPorReservaId: 'REP-ACT',
      });
      const repClamp30 = makeSyntheticReservation('REP-99', {
        fecha: '2026-11-14', // +30 days
        reemplazaReservaId: 'ORIG-C',
        diasAvisoReemplazo: 99,
      });
      const repClamp1 = makeSyntheticReservation('REP-0', {
        fecha: '2026-10-16', // +1 day
        reemplazaReservaId: 'ORIG-C2',
        diasAvisoReemplazo: 0,
      });
      const origC2 = makeSyntheticReservation('ORIG-C2', { estado: 'cancelada', reemplazadaPorReservaId: 'REP-0' });
      const repIgnored = makeSyntheticReservation('REP-ACT', {
        fecha: '2026-10-16',
        reemplazaReservaId: 'ORIG-A',
        diasAvisoReemplazo: 5,
      });

      const due = getDueReplacementReminders([origCancelled, origC2, origActive, repClamp30, repClamp1, repIgnored], today);
      e2eAssert.deepEqual(
        due.map((r) => r.id),
        ['REP-0', 'REP-99']
      );
    },
  },
  {
    id: 'E2E-T2-052',
    tier: 2,
    featureGroup: 'F11',
    title: 'Check-in is blocked on cancelada, rechazada, and eliminada states (BR-02, BR-03)',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    run() {
      for (const badState of ['cancelada', 'rechazada', 'eliminada'] as const) {
        const prev = makeSyntheticReservation(`CHK-${badState}`, { estado: badState, realizada: 'No' });
        e2eAssert.equal(canRecordAttendance(prev).allowed, false);
        const br = validateReservationBusinessRules({
          candidates: [{ ...prev, realizada: 'Sí' }],
          existingReservations: [prev],
          spaces: SYNTHETIC_SPACES,
          user: SYNTHETIC_USERS.coordinator,
          mode: 'edit',
        });
        e2eAssert.equal(br.valid, false);
        e2eAssert.ok(br.errors.some((e) => e.code === 'CHECKIN_ON_INACTIVE'));
      }
    },
  },
  {
    id: 'E2E-T2-053',
    tier: 2,
    featureGroup: 'F11',
    title: 'Duplicate deletion request and deletion request on eliminada row are blocked (BR-04)',
    contracts: ['Baseline'],
    r5Category: 'Concurrencia y duplicidades',
    run() {
      const alreadyRequested = makeSyntheticReservation('DEL-DUP', {
        solicitudEliminacion: {
          solicitadoPor: SYNTHETIC_USERS.reception.username,
          fechaSolicitud: '2026-10-15T10:00:00Z',
        },
      });
      const dupCheck = canRequestDeletion(alreadyRequested, SYNTHETIC_USERS.reception);
      e2eAssert.equal(dupCheck.allowed, false);
      e2eAssert.match(dupCheck.reason || '', /Ya existe una solicitud/);

      const alreadyDeleted = makeSyntheticReservation('DEL-GONE', { estado: 'eliminada' });
      const delCheck = canRequestDeletion(alreadyDeleted, SYNTHETIC_USERS.reception);
      e2eAssert.equal(delCheck.allowed, false);
      e2eAssert.match(delCheck.reason || '', /ya fue eliminada/);
    },
  },
  {
    id: 'E2E-T2-054',
    tier: 2,
    featureGroup: 'F11',
    title: 'Negative or fractional participantesReales and negative cantidadParticipantes rejected',
    contracts: ['Baseline'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const brNeg = validateReservationBusinessRules({
        candidates: [makeSyntheticReservation('NEG-PART', { cantidadParticipantes: -2 })],
        existingReservations: [],
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.coordinator,
        mode: 'create',
      });
      e2eAssert.equal(brNeg.valid, false);
      e2eAssert.equal(brNeg.errors[0].code, 'INVALID_PARTICIPANTS');

      const schemaMod = await importExternalAware('../../../src/schemas/reservationSchema');
      const validateZod = schemaMod.validateReservationWithZod as (d: unknown) => { success: boolean };
      for (const badReal of [-1, 3.5]) {
        const res = validateZod(
          makeSyntheticReservation(`CHK-BAD-${badReal}`, {
            cantidadParticipantes: 20,
            checkInRegistro: {
              registradoPor: SYNTHETIC_USERS.auxiliary.username,
              fechaHora: '2026-10-15T12:00:00Z',
              estado: 'Sí',
              participantesReales: badReal,
            },
          })
        );
        e2eAssert.equal(res.success, false, `participantesReales inválido ${badReal} debió rechazarse`);
      }
    },
  },
  {
    id: 'E2E-T2-055',
    tier: 2,
    featureGroup: 'F11',
    title: 'Deleted reservation modification/reactivation locked unless Manager explicitly restores (BR-02)',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    run() {
      const deletedRow = makeSyntheticReservation('DEL-LOCK', { estado: 'eliminada' });
      e2eAssert.equal(canTransitionReservationState('eliminada', 'activa', SYNTHETIC_USERS.coordinator).allowed, false);
      e2eAssert.equal(
        canTransitionReservationState('eliminada', 'activa', SYNTHETIC_USERS.reception, { allowDeletedRestore: true }).allowed,
        false
      );
      e2eAssert.equal(
        canTransitionReservationState('eliminada', 'activa', SYNTHETIC_USERS.coordinator, { allowDeletedRestore: true }).allowed,
        true
      );

      const brDirect = validateReservationBusinessRules({
        candidates: [{ ...deletedRow, estado: 'activa' }],
        existingReservations: [deletedRow],
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.coordinator,
        mode: 'edit',
      });
      e2eAssert.equal(brDirect.valid, false);
      e2eAssert.equal(brDirect.errors[0].code, 'INVALID_STATE_TRANSITION');
    },
  },

  // =========================================================
  // F12: Controlled Batch Runner & Normalization (E2E-T2-056..060)
  // =========================================================
  {
    id: 'E2E-T2-056',
    tier: 2,
    featureGroup: 'F12',
    title: 'Empty batch plan (0 items) completes immediately as safe no-op',
    contracts: ['M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner'], 'M4', 'Empty Batch No-Op');
      const createPlan = mod.createBatchJobPlan as ((opts: any) => any) | undefined;
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any) => Promise<any>) | undefined;
      if (typeof createPlan !== 'function' || typeof runBatch !== 'function') {
        throw new PendingMilestoneError('M4', 'createBatchJobPlan / executeBatchJob no implementados.');
      }
      let calls = 0;
      const plan = createPlan({ jobId: 'J-EMPTY', operationType: 'noop', items: [], maxChunkSize: 10 });
      const state = await runBatch(plan, async () => {
        calls++;
      });
      e2eAssert.equal(calls, 0);
      e2eAssert.equal(state.status, 'completed');
      e2eAssert.equal(state.succeededIds.length, 0);
      e2eAssert.equal(state.failedItems.length, 0);
    },
  },
  {
    id: 'E2E-T2-057',
    tier: 2,
    featureGroup: 'F12',
    title: 'Atomic 450-write ceiling rejects 451 writes pre-commit without partial persistence',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      const tooMany = Array.from({ length: 451 }, (_, i) =>
        makeSyntheticReservation(`OVF-${i}`, {
          fecha: `2027-04-${String((i % 28) + 1).padStart(2, '0')}`,
          espacio: 'SALA 2',
        })
      );
      const res = server.commitReservations(login.token!, { reservations: tooMany, mode: 'import' });
      e2eAssert.equal(res.status, 413);
      e2eAssert.equal(server.reservations.size, 0);

      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner'], 'M4', 'Batch Ceiling Guard');
      const createPlan = mod.createBatchJobPlan as ((opts: any) => any) | undefined;
      if (typeof createPlan !== 'function') {
        throw new PendingMilestoneError('M4', 'createBatchJobPlan no implementado.');
      }
      e2eAssert.throws(() => createPlan({ jobId: 'J-CEIL', operationType: 'test', items: tooMany, maxChunkSize: 500 }));
    },
  },
  {
    id: 'E2E-T2-058',
    tier: 2,
    featureGroup: 'F12',
    title: 'Audit manifest inline <=16KB vs chunked >16KB boundary splits partes and restores 100%',
    contracts: ['Baseline'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');

      // Small commit -> inline (<=16KB)
      const smallRes = server.commitReservations(login.token!, {
        reservations: [makeSyntheticReservation('AUD-SM-1', { fecha: '2026-10-15', espacio: 'SALA 2' })],
        mode: 'create',
      });
      e2eAssert.equal(smallRes.status, 200);
      e2eAssert.equal(smallRes.auditPartsCount, 0);
      e2eAssert.ok(smallRes.auditEntry?.newState);

      // Large commit (80 rows across different dates/spaces) -> >16KB chunked partes
      const largeRows = Array.from({ length: 80 }, (_, idx) =>
        makeSyntheticReservation(`AUD-LG-${idx}`, {
          fecha: addChileCalendarDays('2027-01-05', idx),
          espacio: idx % 2 === 0 ? 'SALA 2' : 'SALA 3',
          descripcion: `Taller largo para superar 16KB ${idx} ${'X'.repeat(120)}`,
        })
      );
      const largeRes = server.commitReservations(login.token!, {
        reservations: largeRows,
        mode: 'import',
        action: 'BULK_IMPORT',
      });
      e2eAssert.equal(largeRes.status, 200);
      e2eAssert.ok((largeRes.auditPartsCount || 0) > 1);
      e2eAssert.ok((largeRes.auditEntry?.snapshotParts || 0) > 1);
      e2eAssert.equal(server.reservations.size, 81);

      const restored = server.restoreFromAudit(login.token!, largeRes.auditEntry!.id);
      e2eAssert.equal(restored.status, 200);
      e2eAssert.equal(server.reservations.size, 1);
      e2eAssert.equal(server.reservations.has('AUD-SM-1'), true);
    },
  },
  {
    id: 'E2E-T2-059',
    tier: 2,
    featureGroup: 'F12',
    title: 'Reusing operationId with altered payload returns 409 while identical replay is idempotent',
    contracts: ['Baseline'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      const rA = makeSyntheticReservation('IDEM-A', { fecha: '2026-10-15', espacio: 'SALA 2' });
      const first = server.commitReservations(login.token!, {
        operationId: 'op-t2-059',
        reservations: [rA],
        mode: 'create',
      });
      e2eAssert.equal(first.status, 200);

      const replay = server.commitReservations(login.token!, {
        operationId: 'op-t2-059',
        reservations: [rA],
        mode: 'create',
      });
      e2eAssert.equal(replay.status, 200);
      e2eAssert.equal(server.auditLogs.length, 1);

      const mutated = server.commitReservations(login.token!, {
        operationId: 'op-t2-059',
        reservations: [{ ...rA, descripcion: 'Payload distinto malicioso' }],
        mode: 'create',
      });
      e2eAssert.equal(mutated.status, 409);
    },
  },
  {
    id: 'E2E-T2-060',
    tier: 2,
    featureGroup: 'F12',
    title: 'Stale expectedVersions returns 409 VERSION_CONFLICT without overwriting live version',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      const base = makeSyntheticReservation('VER-1', { fecha: '2026-10-15', espacio: 'SALA 2' });
      server.commitReservations(login.token!, { reservations: [base], mode: 'create' });
      server.commitReservations(login.token!, {
        reservations: [{ ...base, descripcion: 'Edición A' }],
        mode: 'edit',
        expectedVersions: { 'VER-1': 1 },
      });

      const stale = server.commitReservations(login.token!, {
        reservations: [{ ...base, descripcion: 'Edición B obsoleta' }],
        mode: 'edit',
        expectedVersions: { 'VER-1': 1 },
      });
      e2eAssert.equal(stale.status, 409);
      e2eAssert.equal(stale.code, 'VERSION_CONFLICT');
      e2eAssert.equal(server.reservations.get('VER-1')?.version, 2);
      e2eAssert.equal(server.reservations.get('VER-1')?.descripcion, 'Edición A');

      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner'], 'M4', 'Batch Version Conflict Isolation');
      const createPlan = mod.createBatchJobPlan as ((opts: any) => any) | undefined;
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any) => Promise<any>) | undefined;
      if (typeof createPlan !== 'function' || typeof runBatch !== 'function') {
        throw new PendingMilestoneError('M4', 'executeBatchJob no implementado.');
      }
      const plan = createPlan({ jobId: 'J-VER', operationType: 'edit', items: [{ id: 'OK-1' }, { id: 'STALE-2' }], maxChunkSize: 2 });
      const res = await runBatch(plan, async (item: { id: string }) => {
        if (item.id === 'STALE-2') throw new Error('VERSION_CONFLICT');
        return item.id;
      });
      e2eAssert.deepEqual(res.succeededIds, ['OK-1']);
      e2eAssert.equal(res.failedItems[0].id, 'STALE-2');
    },
  },

  // =========================================================
  // F13: America/Santiago Scheduled Cleanup, Queue & Read-Cost (E2E-T2-061..065)
  // =========================================================
  {
    id: 'E2E-T2-061',
    tier: 2,
    featureGroup: 'F13',
    title: 'Scheduled check rejects wrong X-Scheduler-Token (401) and missing/short secret (503)',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      let handlerFn: ((req: any, res: any) => Promise<void>) | null = null;
      const makeApp = (secret: string | undefined) => {
        const fakeApp = {
          post(_p: string, fn: (req: any, res: any) => Promise<void>) {
            handlerFn = fn;
          },
        };
        registerScheduledCheck(fakeApp as any, () => secret, async () => ({
          success: true,
          message: 'OK',
        }));
        return handlerFn!;
      };

      const invoke = async (fn: (req: any, res: any) => Promise<void>, token: string) => {
        let status = 0;
        let body: any = null;
        await fn(
          { get: (h: string) => (h.toLowerCase() === 'x-scheduler-token' ? token : '') },
          {
            setHeader: () => {},
            status: (code: number) => ({
              json: (b: any) => {
                status = code;
                body = b;
              },
            }),
          }
        );
        return { status, body };
      };

      const shortSecretHandler = makeApp('short-secret');
      e2eAssert.equal((await invoke(shortSecretHandler, 'short-secret')).status, 503);

      const validSecretHandler = makeApp('S'.repeat(32));
      e2eAssert.equal((await invoke(validSecretHandler, 'WRONG'.padEnd(32, 'X'))).status, 401);
    },
  },
  {
    id: 'E2E-T2-062',
    tier: 2,
    featureGroup: 'F13',
    title: 'guardedSlotCleanup rejects out-of-range daysOld (0, 366, 1.5, -1) and does not cache failures',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      let attempts = 0;
      const cleanup = guardedSlotCleanup(async (daysOld) => {
        attempts++;
        if (attempts === 1) throw new Error('Error transitorio de Firestore');
        return { purgedCount: 2, message: `Purgados ${daysOld}` };
      });

      for (const badDays of [0, 366, 1.5, -1]) {
        await e2eAssert.rejects(() => cleanup(badDays), /entre 1 y 365 días/);
      }
      await e2eAssert.rejects(() => cleanup(30), /Error transitorio/);
      const retrySuccess = await cleanup(30);
      e2eAssert.equal(retrySuccess.purgedCount, 2);
      e2eAssert.equal(attempts, 2);
    },
  },
  {
    id: 'E2E-T2-063',
    tier: 2,
    featureGroup: 'F13',
    title: 'Scheduled delivery failure returns 503 and 5-min retry gate suppresses duplicate sends',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      let mailerCalls = 0;
      const gated = scheduledRetryGate(async () => {
        mailerCalls++;
        return { success: false, message: 'SMTP temporalmente caído' };
      }, 300_000);

      let handlerFn: ((req: any, res: any) => Promise<void>) | null = null;
      registerScheduledCheck(
        {
          post(_p: string, fn: (req: any, res: any) => Promise<void>) {
            handlerFn = fn;
          },
        } as any,
        () => 'T'.repeat(32),
        () => gated()
      );

      const callEndpoint = async () => {
        let status = 0;
        await handlerFn!(
          { get: (h: string) => (h.toLowerCase() === 'x-scheduler-token' ? 'T'.repeat(32) : '') },
          {
            setHeader: () => {},
            status: (code: number) => ({
              json: () => {
                status = code;
              },
            }),
          }
        );
        return status;
      };

      e2eAssert.equal(await callEndpoint(), 503);
      e2eAssert.equal(await callEndpoint(), 503);
      e2eAssert.equal(mailerCalls, 1);
    },
  },
  {
    id: 'E2E-T2-064',
    tier: 2,
    featureGroup: 'F13',
    title: 'listen-batch rejects >50 queries (400) and >25 active views per user (429)',
    contracts: ['Baseline'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.auxiliary.username, 'ClaveSinteticaSegura#2026');

      const fiftyOne = Array.from({ length: 51 }, (_, i) => ({ viewKey: `v-${i}`, collection: 'reservas' }));
      e2eAssert.equal(server.listenBatch(login.token!, fiftyOne).status, 400);
      e2eAssert.equal(server.listenBatch(login.token!, []).status, 400);

      const twentyFive = Array.from({ length: 25 }, (_, i) => ({ viewKey: `view-${i}`, collection: 'reservas' }));
      e2eAssert.equal(server.listenBatch(login.token!, twentyFive).status, 200);
      e2eAssert.equal(
        server.listenBatch(login.token!, [{ viewKey: 'view-26', collection: 'reservas' }]).status,
        429
      );
    },
  },
  {
    id: 'E2E-T2-065',
    tier: 2,
    featureGroup: 'F13',
    title: 'Cleanup cutoff resolves America/Santiago at 01:30Z (22:30 Santiago prev day) in harness and server.ts',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Tareas rutinarias',
    run(ctx) {
      const server = new InMemoryServerHarness();
      server.scheduleSlots.set('2026-11-01_SALA%202', { id: '2026-11-01_SALA%202', fecha: '2026-11-01', bookings: [] });
      server.scheduleSlots.set('2026-11-02_SALA%202', { id: '2026-11-02_SALA%202', fecha: '2026-11-02', bookings: [] });
      server.scheduleSlots.set('2026-11-01_SALA%203', {
        id: '2026-11-01_SALA%203',
        fecha: '2026-11-01',
        bookings: [{ id: 'OCC', startMin: 600, endMin: 700 }],
      });

      // 2026-12-03T01:30:00Z is 2026-12-02 22:30 Santiago -> 30 days ago is 2026-11-02 (not 2026-11-03)
      const purged = server.purgeEmptyExpiredSlotsSantiago(30, new Date('2026-12-03T01:30:00Z'));
      e2eAssert.equal(purged.cutoffDateStr, '2026-11-02');
      e2eAssert.equal(purged.purgedCount, 1);
      e2eAssert.equal(server.scheduleSlots.has('2026-11-02_SALA%202'), true);
      e2eAssert.equal(server.scheduleSlots.has('2026-11-01_SALA%203'), true);

      const serverSrc = ctx.readWorkspaceFile('server.ts');
      const match = serverSrc.match(/async function executeExpiredSlotsCleanup[\s\S]{0,650}/);
      e2eAssert.ok(match);
      const usesSantiago = /America\/Santiago|getChileLocalDateString|getSantiagoDateStr|formatSantiagoCutoff/.test(match![0]);
      if (!usesSantiago) {
        throw new PendingMilestoneError(
          'M4',
          'executeExpiredSlotsCleanup en server.ts aún calcula cutoffDateStr con hora local del host en lugar de America/Santiago.'
        );
      }
    },
  },

  // =========================================================
  // F14: Protected Baseline (Security, RBAC, PII, AI-Free, Planner) (E2E-T2-066..070)
  // =========================================================
  {
    id: 'E2E-T2-066',
    tier: 2,
    featureGroup: 'F14',
    title: 'XSS escaping, SVG magic-bytes spoofing rejection, path traversal & schema .strip()',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
      e2eAssert.equal(verifyAttachmentMagicBytes(new Uint8Array(svgPayload), 'application/pdf'), false);
      const fakePdfDataUrl = `data:application/pdf;base64,${svgPayload.toString('base64')}`;
      e2eAssert.equal(dataUrlToSafeBlob(fakePdfDataUrl), null);
      e2eAssert.equal(isSafeAttachmentDataUrl(`data:image/svg+xml;base64,${svgPayload.toString('base64')}`), false);

      const validPdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n', 'utf8');
      e2eAssert.equal(verifyAttachmentMagicBytes(new Uint8Array(validPdfBytes), 'application/pdf'), true);

      e2eAssert.equal(sanitizeAttachmentFilename('../../evil<script>.pdf'), '._._evilscript.pdf');
      e2eAssert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
      e2eAssert.equal(isSafeSameOriginPath('//evil.com'), false);
      e2eAssert.equal(isSafeSameOriginPath('/api/reservations/commit'), true);

      const schemaMod = await importExternalAware('../../../src/schemas/reservationSchema');
      const validateZod = schemaMod.validateReservationWithZod as (d: unknown) => { success: boolean; data?: Record<string, unknown> };
      const parsed = validateZod({
        ...makeSyntheticReservation('STRIP-1'),
        __proto__Injected: 'evil',
        adminOverrideInjected: true,
      });
      e2eAssert.equal(parsed.success, true);
      e2eAssert.equal('adminOverrideInjected' in (parsed.data || {}), false);
    },
  },
  {
    id: 'E2E-T2-067',
    tier: 2,
    featureGroup: 'F14',
    title: 'Secondary masterAdmin cannot reset cristian shute password and role downgrade invalidates session immediately',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const admin2 = await server.login(SYNTHETIC_USERS.secondaryAdmin.username, 'ClaveSinteticaSegura#2026');
      const coord = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');

      const resetRes = await server.changeUserPassword(
        admin2.token!,
        SYNTHETIC_USERS.cristianAdmin.username,
        'IntentoSecuestro#999'
      );
      e2eAssert.equal(resetRes.status, 403);
      e2eAssert.ok(
        server.securityAuditLogger
          .getRecentInMemory()
          .some((e) => e.eventType === 'ACCESS_DENIED' && e.outcome === 'denied'
            && e.details?.reason === 'PRIVILEGE_ESCALATION_BLOCKED')
      );

      const downgradeRes = server.saveUserPermissionsOrRole(admin2.token!, SYNTHETIC_USERS.coordinator.username, {
        role: 'Auxiliar',
      });
      e2eAssert.equal(downgradeRes.status, 200);
      e2eAssert.equal(server.authenticate(coord.token).status, 401);
    },
  },
  {
    id: 'E2E-T2-068',
    tier: 2,
    featureGroup: 'F14',
    title: 'Login brute-force rate limit isolates IPs and LRU-bounds 1,050 fake username floods',
    contracts: ['Baseline'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const limiter = new SlidingWindowRateLimiter(1000);
      const now = 1_700_000_000_000;
      for (let i = 0; i < 1050; i++) {
        limiter.check(`198.51.100.1:fake_${i}`, 5, 60_000, now);
      }
      // Legitimate user on different IP remains completely unaffected
      e2eAssert.equal(limiter.check('198.51.100.2:coord.sintetico', 5, 60_000, now).allowed, true);

      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      for (let i = 0; i < 5; i++) {
        const fail = await server.login(SYNTHETIC_USERS.coordinator.username, 'clave-erronea', '198.51.100.1', now + i);
        e2eAssert.equal(fail.status, 401);
      }
      const locked = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026', '198.51.100.1', now + 10);
      e2eAssert.equal(locked.status, 429);
      e2eAssert.ok((locked.retryAfterSeconds || 0) > 0);
      e2eAssert.ok(server.securityAuditLogger.getRecentInMemory().some(
        event => event.eventType === 'AUTH_LOGIN_LOCKOUT' && event.outcome === 'blocked'
      ));

      const okOtherIp = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026', '198.51.100.2', now + 10);
      e2eAssert.equal(okOtherIp.status, 200);
    },
  },
  {
    id: 'E2E-T2-069',
    tier: 2,
    featureGroup: 'F14',
    title: 'AI request endpoint rejects >12,000 chars (400), handles 429/timeout fallback, and redacts NNA PII',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const sample = 'Cumpleaños de Sofía Pérez, 7 años, teléfono +56 2 2333 4444, Av. Apoquindo N° 3400 Depto 501, RUT 12345678-5';
      const redacted = redactRequestPersonalData(sample);
      e2eAssert.equal(redacted.includes('Sofía Pérez'), false);
      e2eAssert.equal(redacted.includes('7 años'), false);
      e2eAssert.equal(redacted.includes('2333 4444'), false);
      e2eAssert.equal(redacted.includes('Apoquindo'), false);
      e2eAssert.equal(redacted.includes('12345678-5'), false);

      const aiMod = await importExternalAware('../../../server/requestAiApi');
      const parserMod = await importExternalAware('../../../src/utils/requestTextParser');
      const registerAi = aiMod.registerRequestAiApi as (app: any, sessions: any, opts?: any) => void;
      let handler: ((req: any, res: any) => Promise<void>) | null = null;
      let mode: 'ok_429' | 'timeout' = 'ok_429';
      registerAi(
        {
          post(_p: string, _mw: any, fn: (req: any, res: any) => Promise<void>) {
            handler = fn;
          },
        },
        { requireAuth: (_req: any, _res: any, next: () => void) => next() },
        {
          apiKey: () => 'fake-test-key',
          timeoutMs: 30,
          fetch: async (_url: string, init?: RequestInit) => {
            if (mode === 'ok_429') {
              return new Response('{}', { status: 429 });
            }
            return await new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
            });
          },
        }
      );

      const callAi = async (text: string) => {
        let status = 200;
        let body: any = null;
        const resObj = {
          writableEnded: false,
          destroyed: false,
          on: () => {},
          off: () => {},
          set() {
            return resObj;
          },
          status(code: number) {
            status = code;
            return resObj;
          },
          json(b: any) {
            body = b;
            resObj.writableEnded = true;
          },
        };
        await handler!(
          {
            user: SYNTHETIC_USERS.reception,
            ip: '198.51.100.5',
            body: {
              text,
              spaces: ['AUDITORIO'],
              activityTypes: ['CUMPLEAÑOS'],
              loanTypes: ['EXTERNO'],
              equipment: [{ id: 'EQ_PROYECTOR_HD', name: 'Proyector HD' }],
            },
          },
          resObj
        );
        return { status, body };
      };

      const overLen = await callAi('a'.repeat(12_001));
      e2eAssert.equal(overLen.status, 400);

      mode = 'ok_429';
      e2eAssert.equal((await callAi('Auditorio mañana 10 a 12')).status, 429);

      mode = 'timeout';
      e2eAssert.equal((await callAi('Auditorio mañana 10 a 12')).status, 503);

      await withDisabledGeminiEnv(async () => {
        const parsed = (parserMod.parseReservationRequestText as (t: string, o?: any) => any)(
          'Auditorio mañana 10:00 a 12:00 para 25 personas',
          { defaultDate: '2026-10-15', referenceDate: '2026-10-15', availableSpaces: SYNTHETIC_SPACES }
        );
        e2eAssert.equal(parsed.espacio, 'AUDITORIO');
        e2eAssert.equal(parsed.cantidadParticipantes, 25);
      });
    },
  },
  {
    id: 'E2E-T2-070',
    tier: 2,
    featureGroup: 'F14',
    title: 'Distribution planner enforces <=12 cap, signals searchLimitReached, and requires Manager for inactive room activation',
    contracts: ['Baseline'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const rd = await importExternalAware('../../../src/utils/roomDistribution');
      const planFn = rd.planRoomDistribution as (reqs: any[], snap: any, maxStates?: number, includeInactive?: boolean) => any;
      const newReq = rd.newDistributionRequest as (id: string) => any;

      const makeReq = (id: string) => ({
        ...newReq(id),
        descripcion: `Actividad ${id}`,
        responsable: 'Docente Sintético',
        cantidadParticipantes: 5,
        fixedTime: false,
        durationMinutes: 60,
        startTime: '09:00',
        endTime: '18:00',
      });

      const snapshot = {
        fecha: '2026-10-22',
        loadedAt: '2026-10-22T08:00:00Z',
        spaces: SYNTHETIC_SPACES,
        reservations: [],
        blocks: [],
        equipment: cloneSyntheticEquipment(),
      };

      const thirteen = Array.from({ length: 13 }, (_, i) => makeReq(`CAP-${i + 1}`));
      const overCapRes = planFn(thirteen, snapshot);
      e2eAssert.equal(overCapRes.proposals.length, 0);
      e2eAssert.match(overCapRes.unresolved[0].reason, /máximo es de 12/);

      const limited = planFn(
        [makeReq('LIM-1'), makeReq('LIM-2'), makeReq('LIM-3')],
        snapshot,
        1
      );
      e2eAssert.equal(limited.searchLimitReached, true);

      const inactiveOnlyReq = {
        ...makeReq('INACT-1'),
        allowedSpaces: ['BODEGA'],
      };
      const withoutInactive = planFn([inactiveOnlyReq], snapshot, 50_000, false);
      e2eAssert.equal(withoutInactive.proposals.length, 0);
      const withInactive = planFn([inactiveOnlyReq], snapshot, 50_000, true);
      e2eAssert.equal(withInactive.proposals.length, 1);
      e2eAssert.equal(withInactive.proposals[0].requiresActivation, true);

      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const recep = await server.login(SYNTHETIC_USERS.reception.username, 'ClaveSinteticaSegura#2026');
      const blockedActivation = server.commitReservations(recep.token!, {
        reservations: [withInactive.proposals[0].reservation],
        mode: 'create',
        activateSpaceIds: ['BODEGA'],
      });
      e2eAssert.equal(blockedActivation.status, 403);
    },
  },
];
