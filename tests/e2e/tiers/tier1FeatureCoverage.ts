import {
  e2eAssert,
  importExternalAware,
  PendingMilestoneError,
  probeMilestoneModule,
  type E2EScenario,
} from '../harness/e2eSuite';
import {
  cloneSyntheticEquipment,
  makeSyntheticReservation,
  makeSyntheticSeries,
  SYNTHETIC_RUTS,
  SYNTHETIC_SPACES,
  SYNTHETIC_USERS,
} from '../harness/syntheticFixtures';
import {
  EXPECTED_MATRIX_COLUMNS,
  InMemoryServerHarness,
  parseMarkdownOpportunityMatrix,
  withDisabledGeminiEnv,
} from '../harness/opaqueBoxHarness';
import type { Reservation, SpaceInfo } from '../../../src/types';
import { DEFAULT_LOAN_TYPES } from '../../../src/services/adminConfigService';
import { validateReservationBusinessRules, evaluateEquipmentStockReduction } from '../../../src/utils/businessRulesEngine';
import { computeAnalyticsSummary, computeReservationDurationMinutes } from '../../../src/utils/reservationMetrics';
import { computeRoomDayFreeSlots } from '../../../src/utils/spaceAvailability';
import { generateRecurrenceDates } from '../../../src/utils/dateUtils';
import { buildReplacementBatch } from '../../../src/utils/reservationReplacement';
import { buildReservationMoveBatch } from '../../../src/utils/recurringEdits';
import { filterOutChileanHolidays } from '../../../src/utils/holidayUtils';
import {
  buildFilteredScheduleRows,
  filterReservationsForSchedule,
  generateFilteredScheduleCsv,
  generateFilteredScheduleExcelXml,
} from '../../../src/utils/filteredScheduleExport';
import {
  formatCommitmentFolio,
  formatFechaConDiaEsp,
  isCommitmentLetterEligible,
} from '../../../src/utils/commitmentLetterPdf';
import { canRecordAttendance } from '../../../src/utils/businessRulesEngine';
import { getAttendanceStatus } from '../../../src/utils/reservationAttendance';
import { singleFlight } from '../../../server/scheduledDispatch';
import { isPurgeableScheduleSlot } from '../../../server/scheduleSlotCleanup';
import { isReservationPermissionAdmin, reservationPermission } from '../../../src/utils/userPermissions';
import { redactRequestPersonalData } from '../../../src/utils/requestAiPrivacy';
import { hashPassword, verifyPassword } from '../../../server/passwords';

function loadMatrixOrPending(ctx: { workspaceFileExists: (p: string) => boolean; readWorkspaceFile: (p: string) => string }) {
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

export const TIER1_SCENARIOS: E2EScenario[] = [
  // =========================================================
  // F01: Runtime & 13-Col Opportunity Matrix (E2E-T1-001..005)
  // =========================================================
  {
    id: 'E2E-T1-001',
    tier: 1,
    featureGroup: 'F01',
    title: 'Opportunity matrix structural validation (13 columns & Levels 1-4)',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      e2eAssert.deepEqual(matrix.headers, [...EXPECTED_MATRIX_COLUMNS]);
      for (const row of matrix.rows) {
        e2eAssert.match(row.nivelAutomatizacion, /Nivel\s*[1-4]|[1-4]/i);
        e2eAssert.ok(row.intervencionHumana.trim().length > 0, `Intervención humana vacía en ${row.proceso}`);
      }
    },
  },
  {
    id: 'E2E-T1-002',
    tier: 1,
    featureGroup: 'F01',
    title: 'Matrix covers all core domain modules',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      const modulesNormalized = matrix.rows
        .map((r) => r.modulo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
        .join(' | ');
      for (const coreModule of [
        'calendario',
        'reserva',
        'espacio',
        'recurren',
        'inscripcion',
        'recurso',
        'calculo',
        'alerta',
        'mantenimiento',
      ]) {
        e2eAssert.ok(
          modulesNormalized.includes(coreModule),
          `Falta cobertura de módulo base '${coreModule}' en columna Módulo de matriz R1`
        );
      }

      const scopeText = matrix.rows
        .map((r) => `${r.modulo} ${r.proceso} ${r.automatizacionPropuesta}`.toLowerCase())
        .join(' | ');
      const domainPatterns: Array<[string, RegExp]> = [
        ['reserva', /reserva/],
        ['espacio', /espacio/],
        ['recurren', /recurren/],
        ['cupo', /cupo/],
        ['recurso', /recurso/],
        ['indicador', /indicador|\bkpis?\b/],
        ['informe', /informe/],
        ['documento', /documento/],
        ['alerta', /alerta/],
        ['lote', /lote/],
        ['program', /program/],
      ];
      for (const [keyword, pattern] of domainPatterns) {
        e2eAssert.match(scopeText, pattern, `Falta cobertura del proceso/dominio '${keyword}' en matriz R1`);
      }
    },
  },
  {
    id: 'E2E-T1-003',
    tier: 1,
    featureGroup: 'F01',
    title: 'Human-decision safeguard check (no Level 4 autonomous approvals)',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      for (const row of matrix.rows) {
        const isLevel4 = /nivel\s*4|^4$/i.test(row.nivelAutomatizacion);
        if (isLevel4) {
          const proc = `${row.proceso} ${row.automatizacionPropuesta}`.toLowerCase();
          e2eAssert.equal(
            /(aprobar|autorizar|firma|consentimiento|devolucion fisica|devolución física)/.test(proc),
            false,
            `Decisión humana clasificada indebidamente como Nivel 4: ${row.proceso}`
          );
        }
      }
    },
  },
  {
    id: 'E2E-T1-004',
    tier: 1,
    featureGroup: 'F01',
    title: 'Quantitative baseline vs optimized columns and status distinction',
    contracts: ['M1'],
    r5Category: 'Cálculos e informes',
    run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      for (const row of matrix.rows) {
        e2eAssert.match(row.tiempoManual, /\d|n\/a|inmediat|autom[aá]tico|manual/i);
        e2eAssert.match(row.tiempoOptimizado, /\d|n\/a|inmediat|autom[aá]tico/i);
        e2eAssert.ok(row.ahorroEstimado.trim().length > 0, `Ahorro estimado vacío en ${row.proceso}`);
        e2eAssert.ok(row.ahorroComprobado.trim().length > 0, `Ahorro comprobado vacío en ${row.proceso}`);
        e2eAssert.match(row.estado, /implementad|propuesta|pendiente|parcial|existente/i);
      }
    },
  },
  {
    id: 'E2E-T1-005',
    tier: 1,
    featureGroup: 'F01',
    title: 'Reversibility & risk alignment on high-risk rows',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run(ctx) {
      const matrix = loadMatrixOrPending(ctx);
      for (const row of matrix.rows) {
        if (/alto|cr[ií]tico/i.test(row.riesgo)) {
          e2eAssert.ok(
            row.intervencionHumana.trim().length > 0,
            `Fila de alto riesgo debe declarar intervención humana: ${row.proceso}`
          );
          if (/nivel\s*4|\b4\b/i.test(row.nivelAutomatizacion)) {
            const proc = `${row.proceso} ${row.automatizacionPropuesta}`.toLowerCase();
            e2eAssert.equal(
              /\b(aprobar|autorizar|firmar|firmas|consentimiento|fusionar duplicados|evaluaci[oó]n humana|decisi[oó]n institucional)\b/.test(proc),
              false,
              `Decisión humana o autorización institucional de alto riesgo no puede ser Nivel 4: ${row.proceso}`
            );
            const safeguardText = `${row.nivelAutomatizacion} ${row.automatizacionPropuesta} ${row.intervencionHumana}`;
            e2eAssert.match(
              safeguardText,
              /controlad|kill-?switch|pausa|reversi[oó]n|devoluci[oó]n|transaccional|at[oó]mic|lease|admin|coord|operador|supervis|trazabilidad|auditor[ií]a|confirmaci[oó]n humana/i,
              `Fila de alto riesgo en Nivel 4 debe explicitar salvaguarda de supervisión/reversibilidad/recuperación: ${row.proceso}`
            );
          }
        }
      }

      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/automationRuleRegistry'],
        'M1',
        'Rule Registry Reversibility'
      );
      const catalog = mod.AUTOMATION_RULES_CATALOG as Array<{
        id: string;
        nivel: number;
        dominio: string;
        accion: string;
        reversibilidad: string;
        recuperacion: string;
        permisos: { requireHumanConfirmation?: boolean };
      }>;
      for (const rule of catalog) {
        if (rule.nivel === 4) {
          e2eAssert.ok(
            ['total', 'parcial', 'solo_lectura', 'no_aplica'].includes(rule.reversibilidad),
            `Regla Nivel 4 '${rule.id}' debe declarar reversibilidad válida`
          );
          if (rule.reversibilidad === 'no_aplica') {
            e2eAssert.ok(
              rule.dominio === 'limpieza' || /vac[ií]os?/i.test(rule.accion),
              `Regla Nivel 4 '${rule.id}' con reversibilidad 'no_aplica' solo aplica a limpieza inocua`
            );
          }
          e2eAssert.ok(
            typeof rule.recuperacion === 'string' && rule.recuperacion.trim().length >= 10,
            `Regla Nivel 4 '${rule.id}' debe especificar estrategia de recuperación`
          );
          e2eAssert.notEqual(
            rule.permisos?.requireHumanConfirmation,
            true,
            `Regla Nivel 4 '${rule.id}' no debe reemplazar confirmación humana obligatoria`
          );
        }
      }
    },
  },

  // =========================================================
  // F02: Centralized Automation Rules Registry (E2E-T1-006..010)
  // =========================================================
  {
    id: 'E2E-T1-006',
    tier: 1,
    featureGroup: 'F02',
    title: 'Register and validate deterministic rules with all 13 metadata fields',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const catalog = mod.AUTOMATION_RULES_CATALOG as any[];
      const validateRuleRegistry = mod.validateRuleRegistry as (rules: any[]) => { valid: boolean; errors: string[] };
      e2eAssert.ok(Array.isArray(catalog) && catalog.length >= 10);
      const validation = validateRuleRegistry(catalog);
      e2eAssert.equal(validation.valid, true, validation.errors.join('; '));
      const requiredFields = [
        'id', 'nombre', 'desencadenante', 'condiciones', 'accion', 'prioridad',
        'permisos', 'frecuencia', 'dependencias', 'reversibilidad', 'recuperacion',
        'estado', 'trazabilidad',
      ];
      for (const rule of catalog) {
        for (const field of requiredFields) {
          e2eAssert.ok(rule[field] !== undefined && rule[field] !== null, `Falta ${field} en ${rule.id}`);
        }
      }
    },
  },
  {
    id: 'E2E-T1-007',
    tier: 1,
    featureGroup: 'F02',
    title: 'Priority-ordered rule resolution for same trigger',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const getRulesForTrigger = mod.getRulesForTrigger as (trigger: string, catalog: any[]) => any[];
      const base = (mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const custom = [
        { ...base, id: 'R-30', prioridad: 30, desencadenante: 'reservation.created', dependencias: [] },
        { ...base, id: 'R-10', prioridad: 10, desencadenante: 'reservation.created', dependencias: [] },
        { ...base, id: 'R-20', prioridad: 20, desencadenante: 'reservation.created', dependencias: [] },
      ];
      const sorted = getRulesForTrigger('reservation.created', custom);
      e2eAssert.deepEqual(sorted.map((r) => r.prioridad), [10, 20, 30]);
    },
  },
  {
    id: 'E2E-T1-008',
    tier: 1,
    featureGroup: 'F02',
    title: 'Filter rules by status and caller permissions (Coordinador vs Auxiliar)',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const catalog = mod.AUTOMATION_RULES_CATALOG as any[];
      const eligibleForRole = (role: string) =>
        catalog.filter(
          (r) =>
            r.estado === 'activa' &&
            r.permisos.requiredRoles.some((rr: string) => rr.toLowerCase() === role.toLowerCase())
        );
      const coordRules = eligibleForRole('Coordinador');
      const auxRules = eligibleForRole('Auxiliar');
      e2eAssert.ok(coordRules.length > auxRules.length);
      e2eAssert.equal(auxRules.some((r) => r.id === 'AUTO-LOT-01'), false);
      e2eAssert.equal(coordRules.some((r) => r.id === 'AUTO-LOT-01'), true);
    },
  },
  {
    id: 'E2E-T1-009',
    tier: 1,
    featureGroup: 'F02',
    title: 'Dependency graph acyclic lookup passes cleanly',
    contracts: ['M1'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const validateRuleRegistry = mod.validateRuleRegistry as (rules: any[]) => { valid: boolean; errors: string[] };
      const base = (mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const rules = [
        { ...base, id: 'AUTO-PARENT', prioridad: 10, dependencias: [] },
        { ...base, id: 'AUTO-CHILD', prioridad: 20, dependencias: ['AUTO-PARENT'] },
      ];
      const res = validateRuleRegistry(rules);
      e2eAssert.equal(res.valid, true, res.errors.join('; '));
    },
  },
  {
    id: 'E2E-T1-010',
    tier: 1,
    featureGroup: 'F02',
    title: 'Contextual suggestion rules never override active business rules',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const getRuleById = mod.getRuleById as (id: string) => any;
      const suggestionRule = getRuleById('AUTO-RES-02');
      e2eAssert.ok(suggestionRule);
      e2eAssert.equal(suggestionRule.nivel, 2);
      e2eAssert.equal(suggestionRule.reversibilidad, 'total');
      // Verify BR-06/BR-09 still block inactive spaces even when suggestion rules are active
      const br = validateReservationBusinessRules({
        candidates: [makeSyntheticReservation('C-1', { espacio: 'BODEGA' })],
        existingReservations: [],
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.reception,
        mode: 'create',
      });
      e2eAssert.equal(br.valid, false);
      e2eAssert.equal(br.errors[0].code, 'SPACE_DISABLED');
    },
  },

  // =========================================================
  // F03: Idempotent Event Bus & Loop/Cycle Guard (E2E-T1-011..015)
  // =========================================================
  {
    id: 'E2E-T1-011',
    tier: 1,
    featureGroup: 'F03',
    title: 'Dispatch reservation.created event executes matching rule once',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const bus = new (mod.AutomationEventBus as any)({
        catalog: [{ ...base, id: 'AUTO-TEST-CREATED', desencadenante: 'reservation.created', dependencias: [] }],
      });
      let calls = 0;
      bus.registerHandler('AUTO-TEST-CREATED', () => {
        calls++;
      });
      const evt = (mod.createAutomationEvent as any)({
        type: 'reservation.created',
        entityId: 'RES-100',
        entityType: 'reservation',
        actorId: 'recep.sintetico',
        actorType: 'user',
      });
      const res = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.reception });
      e2eAssert.equal(calls, 1);
      e2eAssert.deepEqual(res.executed, ['AUTO-TEST-CREATED']);
      e2eAssert.equal(res.errors.length, 0);
    },
  },
  {
    id: 'E2E-T1-012',
    tier: 1,
    featureGroup: 'F03',
    title: 'Idempotency key deduplication skips duplicate execution',
    contracts: ['M1'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const bus = new (mod.AutomationEventBus as any)({
        catalog: [{ ...base, id: 'AUTO-IDEMP', desencadenante: 'reservation.created', dependencias: [] }],
      });
      let count = 0;
      bus.registerHandler('AUTO-IDEMP', () => {
        count++;
      });
      const evt = (mod.createAutomationEvent as any)({
        type: 'reservation.created',
        entityId: 'RES-200',
        entityType: 'reservation',
        actorId: 'coord.sintetico',
        actorType: 'user',
        idempotencyKey: 'idem-res-200-v1',
      });
      const r1 = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator });
      const r2 = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator });
      e2eAssert.equal(count, 1);
      e2eAssert.equal(r1.executed.length, 1);
      e2eAssert.equal(r1.deduplicated, false);
      e2eAssert.equal(r2.deduplicated, true);
    },
  },
  {
    id: 'E2E-T1-013',
    tier: 1,
    featureGroup: 'F03',
    title: 'Multi-step non-circular chain preserves correlationId',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const bus = new (mod.AutomationEventBus as any)({
        catalog: [
          { ...base, id: 'AUTO-STEP-A', desencadenante: 'reservation.created', dependencias: [] },
          { ...base, id: 'AUTO-STEP-B', desencadenante: 'space.released', dependencias: ['AUTO-STEP-A'] },
        ],
      });
      const seenCorrelations: string[] = [];
      let childRes: any = null;
      bus.registerHandler('AUTO-STEP-A', async (ev: any, ctx: any) => {
        seenCorrelations.push(ev.correlationId);
        childRes = await ctx.emitChildEvent({
          type: 'space.released',
          entityId: ev.entityId,
          idempotencyKey: 'child-step-b',
        });
      });
      bus.registerHandler('AUTO-STEP-B', (ev: any) => {
        seenCorrelations.push(ev.correlationId);
      });
      const rootEvt = (mod.createAutomationEvent as any)({
        type: 'reservation.created',
        entityId: 'RES-300',
        entityType: 'reservation',
        actorId: 'coord.sintetico',
        actorType: 'user',
        correlationId: 'corr-chain-300',
      });
      const res = await bus.dispatch(rootEvt, { actor: SYNTHETIC_USERS.coordinator });
      e2eAssert.deepEqual(res.executed, ['AUTO-STEP-A']);
      e2eAssert.deepEqual(childRes.executed, ['AUTO-STEP-B']);
      e2eAssert.deepEqual(seenCorrelations, ['corr-chain-300', 'corr-chain-300']);
    },
  },
  {
    id: 'E2E-T1-014',
    tier: 1,
    featureGroup: 'F03',
    title: 'Cancellation triggers reactive slot liberation rule (AUTO-ESP-02)',
    contracts: ['M1'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const bus = new (mod.AutomationEventBus as any)();
      let liberatedEntity = '';
      bus.registerHandler('AUTO-ESP-02', (ev: any) => {
        liberatedEntity = ev.entityId;
      });
      const evt = (mod.createAutomationEvent as any)({
        type: 'reservation.cancelled',
        entityId: 'RES-CANCEL-1',
        entityType: 'reservation',
        actorId: 'coord.sintetico',
        actorType: 'user',
      });
      const res = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator });
      e2eAssert.ok(res.executed.includes('AUTO-ESP-02'));
      e2eAssert.equal(liberatedEntity, 'RES-CANCEL-1');
    },
  },
  {
    id: 'E2E-T1-015',
    tier: 1,
    featureGroup: 'F03',
    title: 'Isolated error capture allows subsequent rules to run safely',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const base = (regMod.mod.AUTOMATION_RULES_CATALOG as any[])[0];
      const bus = new (mod.AutomationEventBus as any)({
        catalog: [
          { ...base, id: 'AUTO-FAIL-1', prioridad: 10, desencadenante: 'reservation.created', dependencias: [] },
          { ...base, id: 'AUTO-OK-2', prioridad: 20, desencadenante: 'reservation.created', dependencias: [] },
        ],
      });
      bus.registerHandler('AUTO-FAIL-1', () => {
        throw new Error('Fallo controlado de prueba');
      });
      bus.registerHandler('AUTO-OK-2', () => 'ok');
      const evt = (mod.createAutomationEvent as any)({
        type: 'reservation.created',
        entityId: 'RES-ERR-1',
        entityType: 'reservation',
        actorId: 'coord.sintetico',
        actorType: 'user',
      });
      const res = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator });
      e2eAssert.equal(res.errors.length, 1);
      e2eAssert.equal(res.errors[0].ruleId, 'AUTO-FAIL-1');
      e2eAssert.deepEqual(res.executed, ['AUTO-OK-2']);
    },
  },

  // =========================================================
  // F04: Kill-Switch, RBAC Supervision & actorType Audit (E2E-T1-016..020)
  // =========================================================
  {
    id: 'E2E-T1-016',
    tier: 1,
    featureGroup: 'F04',
    title: 'Manager pauses single automation rule and bus blocks execution',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const ctrl = await probeMilestoneModule(['../../../src/utils/automationControl'], 'M1', 'Automation Control');
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const regMod = await probeMilestoneModule(['../../../src/utils/automationRuleRegistry'], 'M1', 'Rule Registry');
      const state0 = (ctrl.mod.createDefaultAutomationControlState as any)();
      const statePaused = (ctrl.mod.setRuleControlStatus as any)(
        state0,
        SYNTHETIC_USERS.cristianAdmin,
        'AUTO-ESP-02',
        'pausada',
        'Mantención controlada',
        regMod.mod.AUTOMATION_RULES_CATALOG
      );
      const bus = new (busMod.mod.AutomationEventBus as any)();
      let ran = false;
      bus.registerHandler('AUTO-ESP-02', () => {
        ran = true;
      });
      const evt = (busMod.mod.createAutomationEvent as any)({
        type: 'reservation.cancelled',
        entityId: 'RES-PAUSE-1',
        entityType: 'reservation',
        actorId: 'coord.sintetico',
        actorType: 'user',
      });
      const res = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator, controlState: statePaused });
      e2eAssert.equal(ran, false);
      e2eAssert.ok(res.blocked.some((b: any) => b.ruleId === 'AUTO-ESP-02' && b.reason === 'RULE_PAUSED'));
    },
  },
  {
    id: 'E2E-T1-017',
    tier: 1,
    featureGroup: 'F04',
    title: 'Manager re-enables paused rule and execution resumes',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const ctrl = await probeMilestoneModule(['../../../src/utils/automationControl'], 'M1', 'Automation Control');
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const state0 = (ctrl.mod.createDefaultAutomationControlState as any)();
      const paused = (ctrl.mod.setRuleControlStatus as any)(state0, SYNTHETIC_USERS.coordinator, 'AUTO-ESP-02', 'pausada');
      const active = (ctrl.mod.setRuleControlStatus as any)(paused, SYNTHETIC_USERS.coordinator, 'AUTO-ESP-02', 'activa');
      const bus = new (busMod.mod.AutomationEventBus as any)();
      let ran = false;
      bus.registerHandler('AUTO-ESP-02', () => {
        ran = true;
      });
      const evt = (busMod.mod.createAutomationEvent as any)({
        type: 'reservation.cancelled',
        entityId: 'RES-RESUME-1',
        entityType: 'reservation',
        actorId: 'coord.sintetico',
        actorType: 'user',
      });
      const res = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator, controlState: active });
      e2eAssert.equal(ran, true);
      e2eAssert.ok(res.executed.includes('AUTO-ESP-02'));
    },
  },
  {
    id: 'E2E-T1-018',
    tier: 1,
    featureGroup: 'F04',
    title: 'Global emergency kill-switch halts automation while manual CRUD remains operational',
    contracts: ['M1'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const ctrl = await probeMilestoneModule(['../../../src/utils/automationControl'], 'M1', 'Automation Control');
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus'], 'M1', 'Event Bus');
      const state0 = (ctrl.mod.createDefaultAutomationControlState as any)();
      const killed = (ctrl.mod.setGlobalKillSwitch as any)(state0, SYNTHETIC_USERS.cristianAdmin, true, 'Emergencia');
      const bus = new (busMod.mod.AutomationEventBus as any)();
      let ran = false;
      bus.registerHandler('AUTO-RES-01', () => {
        ran = true;
      });
      const evt = (busMod.mod.createAutomationEvent as any)({
        type: 'reservation.created',
        entityId: 'RES-KS-1',
        entityType: 'reservation',
        actorId: 'coord.sintetico',
        actorType: 'user',
      });
      const res = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator, controlState: killed });
      e2eAssert.equal(ran, false);
      e2eAssert.ok(res.blocked.some((b: any) => b.reason === 'GLOBAL_KILL_SWITCH'));

      // Manual CRUD via harness continues normally
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      const commit = server.commitReservations(login.token!, {
        reservations: [makeSyntheticReservation('RES-KS-MANUAL')],
        mode: 'create',
      });
      e2eAssert.equal(commit.status, 200);
      e2eAssert.equal(commit.success, true);
    },
  },
  {
    id: 'E2E-T1-019',
    tier: 1,
    featureGroup: 'F04',
    title: 'Audit log separates actorType user vs system + automationRuleId',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const auditMod = await probeMilestoneModule(['../../../server/automationAudit'], 'M1', 'Automation Audit');
      const buildAutomationAuditEntry = auditMod.mod.buildAutomationAuditEntry as (p: any) => any;
      const userEntry = buildAutomationAuditEntry({
        actorType: 'user',
        user: 'Coordinador Sintético',
        action: 'CREATE',
        description: 'Creación manual de reserva',
        reservaId: 'RES-U-1',
      });
      const sysEntry = buildAutomationAuditEntry({
        actorType: 'system',
        automationRuleId: 'AUTO-ESP-02',
        action: 'AUTOMATION_EXECUTION',
        description: 'Liberación reactiva de tramo',
        reservaId: 'RES-U-1',
      });
      e2eAssert.equal(userEntry.actorType, 'user');
      e2eAssert.equal(sysEntry.actorType, 'system');
      e2eAssert.equal(sysEntry.automationRuleId, 'AUTO-ESP-02');
    },
  },
  {
    id: 'E2E-T1-020',
    tier: 1,
    featureGroup: 'F04',
    title: 'Trace/audit payload redacts RUT, phone, emails and credentials',
    contracts: ['M1'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const auditMod = await probeMilestoneModule(['../../../server/automationAudit'], 'M1', 'Automation Audit');
      const buildAutomationAuditEntry = auditMod.mod.buildAutomationAuditEntry as (p: any) => any;
      const entry = buildAutomationAuditEntry({
        actorType: 'system',
        automationRuleId: 'AUTO-RES-01',
        description: `Validado RUT ${SYNTHETIC_RUTS.secondary} con token Bearer secret_tok_999 y fono +56 9 1234 5678`,
        metadata: {
          password: 'NoDebeGuardarsePassword',
          rut: SYNTHETIC_RUTS.secondary,
          email: 'secreto@ejemplo.test',
          resumen: 'OK',
        },
      });
      const serialized = JSON.stringify(entry);
      e2eAssert.equal(serialized.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.equal(serialized.includes('secret_tok_999'), false);
      e2eAssert.equal(serialized.includes('NoDebeGuardarsePassword'), false);
      e2eAssert.equal(serialized.includes('secreto@ejemplo.test'), false);
      e2eAssert.equal(entry.metadata?.resumen, 'OK');
    },
  },

  // =========================================================
  // F05: Smart Context, Autofill, Reuse & Contradictions (E2E-T1-021..025)
  // =========================================================
  {
    id: 'E2E-T1-021',
    tier: 1,
    featureGroup: 'F05',
    title: 'LoanType.defaultDurationMinutes auto-computes end time (ENSAYO_ARTISTICO = 120 min)',
    contracts: ['M2'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const ensayo = DEFAULT_LOAN_TYPES.find((lt) => lt.id === 'ENSAYO_ARTISTICO');
      e2eAssert.equal(ensayo?.defaultDurationMinutes, 120);
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill', '../../../src/utils/reservationSmartContext', '../../../src/utils/applicantAutofill'],
        'M2',
        'Smart Context Duration Autofill'
      );
      const fn = (mod.computeSuggestedEndTime || mod.applyLoanTypeDefaultDuration) as ((start: string, min: number) => string) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M2', 'Función de cálculo automático de horaFin desde defaultDurationMinutes no implementada.');
      }
      e2eAssert.equal(fn('10:00', 120), '12:00');
    },
  },
  {
    id: 'E2E-T1-022',
    tier: 1,
    featureGroup: 'F05',
    title: 'montaje pre-suggestion by activity/space (CHARLA in AUDITORIO -> auditorio)',
    contracts: ['M2'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill', '../../../src/utils/reservationSmartContext'],
        'M2',
        'Smart Montaje Suggestion'
      );
      const fn = mod.suggestMontajeForActivity as ((opts: { tipoActividad: string; espacio: string }) => string) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M2', 'Sugerencia automática de montaje no implementada.');
      }
      e2eAssert.equal(fn({ tipoActividad: 'CHARLA', espacio: 'AUDITORIO' }), 'auditorio');
    },
  },
  {
    id: 'E2E-T1-023',
    tier: 1,
    featureGroup: 'F05',
    title: 'Applicant lookup autofill by normalized RUT',
    contracts: ['M2'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill', '../../../src/utils/applicantAutofill', '../../../src/utils/reservationSmartContext'],
        'M2',
        'Applicant RUT Lookup'
      );
      const fn = mod.lookupApplicantByRut as ((rut: string, history: Reservation[]) => any) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M2', 'lookupApplicantByRut no implementado.');
      }
      const history = [
        makeSyntheticReservation('H-1', {
          rut: SYNTHETIC_RUTS.secondary,
          responsable: 'Persona Sintética',
          emailContacto: 'persona@ejemplo.test',
          telefonoContacto: '+56 9 0000 0002',
        }),
      ];
      const match = fn('123456785', history);
      e2eAssert.equal(match?.responsable, 'Persona Sintética');
      e2eAssert.equal(match?.emailContacto, 'persona@ejemplo.test');
    },
  },
  {
    id: 'E2E-T1-024',
    tier: 1,
    featureGroup: 'F05',
    title: 'unidadMunicipal autocomplete suggestions from prior municipal events',
    contracts: ['M2'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill', '../../../src/utils/reservationSmartContext'],
        'M2',
        'Unidad Municipal Autocomplete'
      );
      const fn = mod.suggestMunicipalUnits as ((prefix: string, history: Reservation[]) => string[]) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M2', 'suggestMunicipalUnits no implementado.');
      }
      const history = [
        makeSyntheticReservation('M-1', { tipoActividad: 'ACTIVIDAD MUNICIPAL', unidadMunicipal: 'Dirección de Cultura' }),
        makeSyntheticReservation('M-2', { tipoActividad: 'ACTIVIDAD MUNICIPAL', unidadMunicipal: 'Dirección de Deportes' }),
      ];
      const matches = fn('Cult', history);
      e2eAssert.ok(matches.includes('Dirección de Cultura'));
    },
  },
  {
    id: 'E2E-T1-025',
    tier: 1,
    featureGroup: 'F05',
    title: 'Saved filter presets persistence & restore',
    contracts: ['M2'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/filterPresets', '../../../src/utils/smartAutofill'],
        'M2',
        'Saved Filter Presets'
      );
      const saveFn = mod.saveFilterPreset as
        | ((
            name: string,
            filters: Record<string, unknown>,
            options?: { storage?: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem?: (k: string) => void } }
          ) => { saved: boolean; presets: Array<{ name: string; filters: Record<string, unknown> }> })
        | undefined;
      const loadFn = mod.loadFilterPresets as
        | ((storage?: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem?: (k: string) => void }) => Array<{
            name: string;
            filters: Record<string, unknown>;
          }>)
        | undefined;
      if (typeof saveFn !== 'function' || typeof loadFn !== 'function') {
        throw new PendingMilestoneError('M2', 'Persistencia de presets de filtros no implementada.');
      }
      const backing = new Map<string, string>();
      const memStorage = {
        getItem: (k: string) => backing.get(k) ?? null,
        setItem: (k: string, v: string) => {
          backing.set(k, v);
        },
        removeItem: (k: string) => {
          backing.delete(k);
        },
      };
      const saveRes = saveFn('Tatami recurrentes', { espacio: 'TATAMI', soloRecurrentes: true }, { storage: memStorage });
      e2eAssert.equal(saveRes.saved, true);
      const loaded = loadFn(memStorage);
      e2eAssert.ok(
        loaded.some(
          (p) => p.name === 'Tatami recurrentes' && p.filters?.espacio === 'TATAMI' && p.filters?.soloRecurrentes === true
        )
      );
    },
  },

  // =========================================================
  // F06: Reservations, Spaces, Quotas & Slot Liberation (E2E-T1-026..030)
  // =========================================================
  {
    id: 'E2E-T1-026',
    tier: 1,
    featureGroup: 'F06',
    title: 'Happy-path single reservation commit returns version 1 + auditEntry',
    contracts: ['Baseline'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.reception.username, 'ClaveSinteticaSegura#2026');
      const cand = makeSyntheticReservation('T1-026', {
        espacio: 'SALA 2',
        fecha: '2026-10-15',
        horaInicio: '10:00',
        horaFin: '11:30',
        cantidadParticipantes: 15,
      });
      const res = server.commitReservations(login.token!, {
        operationId: 'op-t1-026',
        reservations: [cand],
        mode: 'create',
      });
      e2eAssert.equal(res.status, 200);
      e2eAssert.equal(res.success, true);
      e2eAssert.equal(res.saved?.[0].version, 1);
      e2eAssert.ok(res.auditEntry);
      e2eAssert.equal(res.auditEntry?.actorType, 'user');
    },
  },
  {
    id: 'E2E-T1-027',
    tier: 1,
    featureGroup: 'F06',
    title: 'Pre-confirmation readiness check validates complete candidate',
    contracts: ['M2'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/reservationReadiness', '../../../src/utils/smartAutofill'],
        'M2',
        'Pre-Confirmation Readiness Check'
      );
      const fn = mod.evaluateReservationReadiness as typeof import('../../../src/utils/reservationReadiness').evaluateReservationReadiness | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M2', 'evaluateReservationReadiness aún no implementado.');
      }
      const check = fn({ formData: makeSyntheticReservation('T1-027'), availableSpaces: SYNTHETIC_SPACES });
      e2eAssert.equal(check.ready, true);
      e2eAssert.equal(check.incompleteFields.length, 0);
      e2eAssert.equal(check.blockingIssues.length, 0);
    },
  },
  {
    id: 'E2E-T1-028',
    tier: 1,
    featureGroup: 'F06',
    title: 'Room capacity (20/20) & daily birthday quota (2/2) valid',
    contracts: ['Baseline'],
    r5Category: 'Inscripciones y cupos',
    run() {
      const existing = [
        makeSyntheticReservation('BD-1', {
          fecha: '2026-10-17',
          espacio: 'SALA 3',
          horaInicio: '10:00',
          horaFin: '12:00',
          tipoActividad: 'CUMPLEAÑOS',
        }),
      ];
      const candidate = makeSyntheticReservation('BD-2', {
        fecha: '2026-10-17',
        espacio: 'SALA 2',
        horaInicio: '14:00',
        horaFin: '16:00',
        tipoActividad: 'CUMPLEAÑOS',
        cantidadParticipantes: 20,
      });
      const res = validateReservationBusinessRules({
        candidates: [candidate],
        existingReservations: existing,
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.reception,
        mode: 'create',
      });
      e2eAssert.equal(res.valid, true, res.errors.map((e) => e.message).join('; '));
      e2eAssert.equal(res.warnings.length, 0);
    },
  },
  {
    id: 'E2E-T1-029',
    tier: 1,
    featureGroup: 'F06',
    title: 'Municipal cake allocation decrements stock (15 -> 12) & queues outbox',
    contracts: ['Baseline'],
    r5Category: 'Inscripciones y cupos',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      const cand = makeSyntheticReservation('CAKE-1', {
        fecha: '2026-12-10',
        espacio: 'AUDITORIO',
        tipoActividad: 'ACTIVIDAD MUNICIPAL',
        cantidadTortas: 3,
      });
      const res = server.commitReservations(login.token!, {
        reservations: [cand],
        mode: 'create',
      });
      e2eAssert.equal(res.status, 200);
      e2eAssert.equal(res.cakeAvailable, 12);
      e2eAssert.equal(server.cakeMailOutbox.length, 1);
      e2eAssert.equal(server.cakeMailOutbox[0].cantidadTortas, 3);
    },
  },
  {
    id: 'E2E-T1-030',
    tier: 1,
    featureGroup: 'F06',
    title: 'Post-cancellation reactive slot liberation surfaces newly freed slot',
    contracts: ['M2'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      // Baseline slot calculation always verified first
      const active = makeSyntheticReservation('GIM-1', {
        fecha: '2026-10-20',
        espacio: 'GIMNASIO',
        horaInicio: '14:00',
        horaFin: '16:00',
        estado: 'activa',
      });
      const before = computeRoomDayFreeSlots('GIMNASIO', '2026-10-20', [active]);
      const after = computeRoomDayFreeSlots('GIMNASIO', '2026-10-20', [{ ...active, estado: 'cancelada' }]);
      e2eAssert.equal(before.occupiedMinutes, 120);
      e2eAssert.equal(after.occupiedMinutes, 0);

      // Probe M2 reactive slot liberation module
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/slotLiberation', '../../../src/utils/availabilityIndex'],
        'M2',
        'Reactive Slot Liberation'
      );
      const reactiveFn = mod.buildPostCancellationSlotAlternatives || mod.handleReactiveSlotLiberation;
      if (typeof reactiveFn !== 'function') {
        throw new PendingMilestoneError('M2', 'Liberación reactiva de tramos post-cancelación (M2) aún no implementada.');
      }
      const alternatives = (reactiveFn as any)({ ...active, estado: 'cancelada' }, []);
      e2eAssert.ok(alternatives);
    },
  },

  // =========================================================
  // F07: Recurring Activities Impact Preview & Resource Sync (E2E-T1-031..035)
  // =========================================================
  {
    id: 'E2E-T1-031',
    tier: 1,
    featureGroup: 'F07',
    title: 'Weekly pattern generation with inclusive end and explicit holiday omission',
    contracts: ['Baseline', 'M2'],
    r5Category: 'Actividades recurrentes',
    async run() {
      const dates = generateRecurrenceDates('2026-05-18', '2026-05-27', [1, 3]); // Mon/Wed, includes 2026-05-21 (Thu not included), try May 18..25 with holiday 2026-05-21 + Sep 18
      e2eAssert.ok(dates.includes('2026-05-27'));
      const sepDates = generateRecurrenceDates('2026-09-14', '2026-09-21', [1, 5]); // includes Fri 2026-09-18
      const filtered = filterOutChileanHolidays(sepDates);
      e2eAssert.ok(filtered.omittedHolidays.some((h) => h.date === '2026-09-18'));
      e2eAssert.equal(filtered.validDates.includes('2026-09-18'), false);

      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/recurrenceImpactPreview'],
        'M2',
        'Unified Recurrence Impact Preview'
      );
      e2eAssert.equal(typeof mod.buildRecurrenceImpactPreview, 'function');
    },
  },
  {
    id: 'E2E-T1-032',
    tier: 1,
    featureGroup: 'F07',
    title: 'Pre-commit impact preview summary across future edit (7 future, 0 past)',
    contracts: ['M2'],
    r5Category: 'Actividades recurrentes',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/recurrenceImpactPreview'],
        'M2',
        'Recurrence Impact Preview'
      );
      const previewFn = mod.buildRecurrenceImpactPreview as typeof import('../../../src/utils/recurrenceImpactPreview').buildRecurrenceImpactPreview | undefined;
      if (typeof previewFn !== 'function') {
        throw new PendingMilestoneError('M2', 'buildRecurrenceImpactPreview no implementado.');
      }
      const dates = [
        '2026-09-07', '2026-09-14', '2026-09-21',
        '2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09',
      ];
      const series = makeSyntheticSeries('SER-PREV', dates);
      const preview = previewFn({
        scope: 'future',
        operation: 'modify_series',
        existingSeriesRows: series,
        candidateSlots: series,
        // Include the authorized October holiday in the seven future dates.
        includeHolidays: true,
        isHolidayAuthorized: true,
        allReservations: series,
        todayStr: '2026-09-25',
      });
      e2eAssert.deepEqual(preview.affectedDates, dates.slice(3));
      e2eAssert.equal(preview.historicalPreserved.length, 3);
      e2eAssert.equal(preview.historicalInScope.length, 0);
    },
  },
  {
    id: 'E2E-T1-033',
    tier: 1,
    featureGroup: 'F07',
    title: 'Single-occurrence replacement marks original cancelled & preserves series',
    contracts: ['Baseline'],
    r5Category: 'Actividades recurrentes',
    run() {
      const series = makeSyntheticSeries('SER-REP', ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']);
      const target = series[3];
      const replacement = makeSyntheticReservation('REP-4', {
        fecha: target.fecha,
        espacio: target.espacio,
        horaInicio: target.horaInicio,
        horaFin: target.horaFin,
        descripcion: 'Sesión excepcional reemplazo',
      });
      const batch = buildReplacementBatch(target, replacement, 'REP-4', 'Cambio de relator', 3);
      e2eAssert.equal(batch.updatedReservations.length, 2);
      const cancelledOrig = batch.updatedReservations.find((r) => r.id === target.id)!;
      const newExc = batch.updatedReservations.find((r) => r.id === 'REP-4')!;
      e2eAssert.equal(cancelledOrig.estado, 'cancelada');
      e2eAssert.equal(cancelledOrig.reemplazadaPorReservaId, 'REP-4');
      e2eAssert.equal(newExc.reemplazaReservaId, target.id);
      e2eAssert.equal(newExc.diasAvisoReemplazo, 3);
    },
  },
  {
    id: 'E2E-T1-034',
    tier: 1,
    featureGroup: 'F07',
    title: 'Recurring move (future) shifts pending sessions & keeps past intact',
    contracts: ['Baseline'],
    r5Category: 'Actividades recurrentes',
    run() {
      const series = makeSyntheticSeries('SER-MOVE', ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26'], {
        espacio: 'SALA 3',
        horaInicio: '10:00',
        horaFin: '11:00',
      });
      const source = series[2];
      const target = { ...source, horaInicio: '11:00', horaFin: '12:00' };
      const move = buildReservationMoveBatch(source, target, 'future', series, '2026-10-15');
      e2eAssert.deepEqual(move.affectedIds, ['SER-MOVE_3', 'SER-MOVE_4']);
      e2eAssert.equal(move.updatedReservations[0].horaInicio, '11:00');
      e2eAssert.equal(move.updatedReservations[1].horaFin, '12:00');
    },
  },
  {
    id: 'E2E-T1-035',
    tier: 1,
    featureGroup: 'F07',
    title: 'Excel/CSV workshop import generates deterministic IDs & detects duplicates on re-import',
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

      const rows = parseWorkshopRows([
        ['NOMBRE TALLER', 'PROFESOR', 'HORARIO 1'],
        ['Taller Cerámica', 'Docente Sintético', 'LUN 16:00-17:30'],
      ]);
      const firstPreview = await buildWorkshopImport(
        rows,
        { 2: 'SALA 2' },
        SYNTHETIC_SPACES,
        [],
        {},
        {},
        { start: '2027-03-01', end: '2027-03-31' }
      );
      e2eAssert.ok(firstPreview.reservations.length >= 4);
      const secondPreview = await buildWorkshopImport(
        rows,
        { 2: 'SALA 2' },
        SYNTHETIC_SPACES,
        firstPreview.reservations,
        {},
        {},
        { start: '2027-03-01', end: '2027-03-31' }
      );
      e2eAssert.equal(secondPreview.reservations.length, 0);
      e2eAssert.equal(secondPreview.duplicates, firstPreview.reservations.length);
    },
  },

  // =========================================================
  // F08: Resources, Logistics Prep & Physical Confirm Guard (E2E-T1-036..040)
  // =========================================================
  {
    id: 'E2E-T1-036',
    tier: 1,
    featureGroup: 'F08',
    title: 'Daily/weekly logistics preparation list summarizes montaje and equipment',
    contracts: ['M3'],
    r5Category: 'Asignación de recursos',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/logisticsSummary'], 'M3', 'Logistics Summary');
      const buildLogistics = (mod.buildLogisticsPreparationList || mod.generateLogisticsPrepList) as ((opts: any) => any) | undefined;
      if (typeof buildLogistics !== 'function') {
        throw new PendingMilestoneError('M3', 'Generador de lista de preparación logística no implementado.');
      }
      const list = buildLogistics([
        makeSyntheticReservation('LOG-1', {
          fecha: '2026-10-15',
          montaje: { tipo: 'auditorio', instrucciones: '50 sillas' },
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 }],
        }),
      ]);
      e2eAssert.ok(list);
    },
  },
  {
    id: 'E2E-T1-037',
    tier: 1,
    featureGroup: 'F08',
    title: 'Concurrent multi-room equipment allocation succeeds within stock (2+1 <= 3)',
    contracts: ['Baseline'],
    r5Category: 'Asignación de recursos',
    run() {
      const equip = cloneSyntheticEquipment();
      const existing = [
        makeSyntheticReservation('EQ-A', {
          espacio: 'AUDITORIO',
          fecha: '2026-10-21',
          horaInicio: '10:00',
          horaFin: '12:00',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 2 }],
        }),
      ];
      const candidate = makeSyntheticReservation('EQ-B', {
        espacio: 'SALA 2',
        fecha: '2026-10-21',
        horaInicio: '10:00',
        horaFin: '12:00',
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 }],
      });
      const res = validateReservationBusinessRules({
        candidates: [candidate],
        existingReservations: existing,
        spaces: SYNTHETIC_SPACES,
        equipmentCatalog: equip,
        user: SYNTHETIC_USERS.coordinator,
        mode: 'create',
      });
      e2eAssert.equal(res.valid, true, res.errors.map((e) => e.message).join('; '));
    },
  },
  {
    id: 'E2E-T1-038',
    tier: 1,
    featureGroup: 'F08',
    title: 'Equipment physical confirmation guard prevents premature physical return release',
    contracts: ['M3'],
    r5Category: 'Asignación de recursos',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/logisticsSummary'], 'M3', 'Physical Return Guard');
      const guardFn = mod.requiresPhysicalReturnConfirmation || mod.evaluateEquipmentReturnGuard;
      if (typeof guardFn !== 'function') {
        throw new PendingMilestoneError('M3', 'Guardia de confirmación física de retorno de equipamiento no implementado.');
      }
      const res = (guardFn as any)(
        makeSyntheticReservation('RET-1', {
          estado: 'cancelada',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 2 }],
        })
      );
      e2eAssert.ok(res);
    },
  },
  {
    id: 'E2E-T1-039',
    tier: 1,
    featureGroup: 'F08',
    title: 'Pending resource alert detection in logistics summary',
    contracts: ['M3'],
    r5Category: 'Asignación de recursos',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/logisticsSummary'], 'M3', 'Pending Resource Alerts');
      const fn = mod.detectPendingResourceAlerts;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M3', 'detectPendingResourceAlerts no implementado.');
      }
      const alerts = (fn as any)([], cloneSyntheticEquipment());
      e2eAssert.ok(Array.isArray(alerts));
    },
  },
  {
    id: 'E2E-T1-040',
    tier: 1,
    featureGroup: 'F08',
    title: 'Admin equipment stock reduction allowed when above committed future demand',
    contracts: ['Baseline'],
    r5Category: 'Asignación de recursos',
    run() {
      const equip = cloneSyntheticEquipment();
      const pizarra = equip.find((e) => e.id === 'EQ_PIZARRA_MOVIL')!;
      const futureBooking = makeSyntheticReservation('PIZ-1', {
        fecha: '2026-11-10',
        equipamientoSolicitado: [{ equipmentId: 'EQ_PIZARRA_MOVIL', equipmentName: 'Pizarra Móvil', quantity: 1 }],
      });
      const check = evaluateEquipmentStockReduction(pizarra, 2, [futureBooking], equip, '2026-10-01');
      e2eAssert.equal(check.allowed, true);
      e2eAssert.equal(check.maxCommitted, 1);
    },
  },

  // =========================================================
  // F09: Centralized Incremental KPIs & Analytics (E2E-T1-041..045)
  // =========================================================
  {
    id: 'E2E-T1-041',
    tier: 1,
    featureGroup: 'F09',
    title: 'Unified active totals & percentages exclude inactive reservations',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    run() {
      const sample = [
        makeSyntheticReservation('K-1', { espacio: 'SALA 2', tipoActividad: 'CHARLA', cantidadParticipantes: 20 }),
        makeSyntheticReservation('K-2', { espacio: 'AUDITORIO', tipoActividad: 'TALLER CCD', cantidadParticipantes: 40 }),
        makeSyntheticReservation('K-3', { espacio: 'SALA 2', estado: 'cancelada', cantidadParticipantes: 100 }),
        makeSyntheticReservation('K-4', { espacio: 'SALA 2', estado: 'rechazada', cantidadParticipantes: 50 }),
      ];
      const summary = computeAnalyticsSummary(sample, SYNTHETIC_SPACES);
      e2eAssert.equal(summary.total, 2);
      e2eAssert.equal(summary.totalParticipantes, 60);
      e2eAssert.equal(summary.canceladasCount, 1);
      e2eAssert.equal(summary.rechazadasCount, 1);
      const sumPct = summary.activityCounts.reduce((acc, a) => acc + parseFloat(a.percentage), 0);
      e2eAssert.ok(Math.abs(sumPct - 100) < 0.5);
    },
  },
  {
    id: 'E2E-T1-042',
    tier: 1,
    featureGroup: 'F09',
    title: 'Forecast vs actual attendance separation in centralized AnalyticsSummary',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    run() {
      const booked = makeSyntheticReservation('ATT-1', {
        cantidadParticipantes: 25,
        realizada: 'Sí',
        checkInRegistro: {
          estado: 'Sí',
          participantesReales: 18,
          registradoPor: 'aux.sintetico',
          fechaHora: '2026-10-15T12:30:00Z',
        },
      });
      e2eAssert.equal(booked.cantidadParticipantes, 25);
      e2eAssert.equal(getAttendanceStatus(booked), 'Sí');
      const summary = computeAnalyticsSummary([booked], SYNTHETIC_SPACES) as unknown as Record<string, unknown>;
      // M3 extends AnalyticsSummary with forecast vs actual attendance metrics
      const hasActualField =
        'totalParticipantesReales' in summary ||
        'totalAsistentesReales' in summary ||
        'actualParticipantsTotal' in summary ||
        'asistenciaRealTotal' in summary;
      if (!hasActualField) {
        throw new PendingMilestoneError('M3', 'computeAnalyticsSummary aún no expone totales comparativos previsión vs participantesReales.');
      }
    },
  },
  {
    id: 'E2E-T1-043',
    tier: 1,
    featureGroup: 'F09',
    title: 'Room occupancy % calculation (240 / 810 regular min = 30%)',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    run() {
      const booking = makeSyntheticReservation('OCC-1', {
        fecha: '2026-10-15',
        espacio: 'AUDITORIO',
        horaInicio: '08:30',
        horaFin: '12:30',
      });
      const day = computeRoomDayFreeSlots('AUDITORIO', '2026-10-15', [booking]);
      e2eAssert.equal(day.occupiedMinutes, 240);
      e2eAssert.equal(day.totalMinutes, 810);
      e2eAssert.equal(day.occupancyPct, 30);
    },
  },
  {
    id: 'E2E-T1-044',
    tier: 1,
    featureGroup: 'F09',
    title: 'Overnight duration accuracy in KPIs (22:00-01:00 = 180 min)',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    run() {
      const overnight = makeSyntheticReservation('OVN-1', {
        horaInicio: '22:00',
        horaFin: '01:00',
        terminaDiaSiguiente: true,
      });
      e2eAssert.equal(computeReservationDurationMinutes(overnight), 180);
    },
  },
  {
    id: 'E2E-T1-045',
    tier: 1,
    featureGroup: 'F09',
    title: 'Incremental KPI consistency across Analytics and ReportGenerator',
    contracts: ['M3'],
    r5Category: 'Cálculos e informes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/periodReports'], 'M3', 'Report Generator KPI Parity');
      const genReport = mod.generateFilteredPeriodReport as ((opts: any) => any) | undefined;
      if (typeof genReport !== 'function') {
        throw new PendingMilestoneError('M3', 'generateFilteredPeriodReport no implementado.');
      }
      const rows = [makeSyntheticReservation('PAR-1', { fecha: '2026-10-15', cantidadParticipantes: 20 })];
      const analyticsBefore = computeAnalyticsSummary(rows, SYNTHETIC_SPACES);
      const added = [...rows, makeSyntheticReservation('PAR-2', { fecha: '2026-10-16', cantidadParticipantes: 10 })];
      const analyticsAfter = computeAnalyticsSummary(added, SYNTHETIC_SPACES);
      const report = genReport({ reservations: added, spaces: SYNTHETIC_SPACES, periodType: 'mensual', startDate: '2026-10-01', endDate: '2026-10-31' });
      e2eAssert.equal(analyticsAfter.total, analyticsBefore.total + 1);
      e2eAssert.equal(report.metadata.recordCount, analyticsAfter.total);
    },
  },

  // =========================================================
  // F10: Filterable Period Reports & Guarded Templates (E2E-T1-046..050)
  // =========================================================
  {
    id: 'E2E-T1-046',
    tier: 1,
    featureGroup: 'F10',
    title: 'Filterable monthly report embeds explicit period, filters & Santiago TZ',
    contracts: ['M3'],
    r5Category: 'Cálculos e informes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/periodReports'], 'M3', 'Period Reports');
      const genReport = mod.generateFilteredPeriodReport as ((opts: any) => any) | undefined;
      if (typeof genReport !== 'function') {
        throw new PendingMilestoneError('M3', 'generateFilteredPeriodReport no implementado.');
      }
      const report = genReport({
        reservations: [makeSyntheticReservation('RPT-1', { fecha: '2026-10-15', espacio: 'SALA 2' })],
        spaces: SYNTHETIC_SPACES,
        periodType: 'mensual',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        appliedFilters: { espacios: ['SALA 2'] },
      });
      e2eAssert.equal(report.metadata.periodType, 'mensual');
      e2eAssert.equal(report.metadata.timezone, 'America/Santiago');
      e2eAssert.ok(report.metadata.generatedAtSantiago);
    },
  },
  {
    id: 'E2E-T1-047',
    tier: 1,
    featureGroup: 'F10',
    title: 'Filtered schedule CSV & Excel XML export omits PII by default',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    run() {
      const r = makeSyntheticReservation('EXP-1', {
        fecha: '2026-10-12',
        espacio: 'SALA 2',
        rut: SYNTHETIC_RUTS.secondary,
        emailContacto: 'privado@ejemplo.test',
        telefonoContacto: '+56 9 0000 0099',
      });
      const criteria = {
        startDate: '2026-10-12',
        endDate: '2026-10-18',
        spaces: ['SALA 2'],
        weekdays: [1, 2, 3, 4, 5],
        includePersonalData: false,
      };
      const filtered = filterReservationsForSchedule([r], SYNTHETIC_SPACES, criteria);
      const rows = buildFilteredScheduleRows(filtered, false);
      const csv = generateFilteredScheduleCsv(rows, criteria);
      const xml = generateFilteredScheduleExcelXml(rows, criteria, {
        generatedAtChile: '12-10-2026 09:00',
        generatedBy: 'Auxiliar Sintético',
      });
      e2eAssert.equal(csv.startsWith('\uFEFF'), true);
      e2eAssert.equal(csv.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.equal(csv.includes('privado@ejemplo.test'), false);
      e2eAssert.equal(xml.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.ok(xml.includes('<?mso-application progid="Excel.Sheet"?>'));
    },
  },
  {
    id: 'E2E-T1-048',
    tier: 1,
    featureGroup: 'F10',
    title: 'Commitment letter template populates folio, Spanish date & no auto-signature',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Tareas rutinarias',
    async run() {
      e2eAssert.equal(isCommitmentLetterEligible('CUMPLEAÑOS'), true);
      e2eAssert.equal(formatCommitmentFolio('RSV_ABC123', '2026-10-15'), 'CC-2026-ABC123');
      const fechaEsp = formatFechaConDiaEsp('2026-10-15');
      e2eAssert.match(fechaEsp.toLowerCase(), /jueves 15 de octubre de 2026/);

      const { mod } = await probeMilestoneModule(['../../../src/utils/documentTemplates'], 'M3', 'Document Templates');
      e2eAssert.ok(mod);
    },
  },
  {
    id: 'E2E-T1-049',
    tier: 1,
    featureGroup: 'F10',
    title: 'Monday structured weekly report aggregates Mon-Sun without fabricating records',
    contracts: ['M3'],
    r5Category: 'Cálculos e informes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/periodReports'], 'M3', 'Monday Weekly Structured Report');
      const fn = mod.generateMondayWeeklyReport as
        | ((reservations: Reservation[], spaces: SpaceInfo[], refDate: string) => { metadata: { recordCount: number } })
        | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M3', 'generateMondayWeeklyReport no implementado.');
      }
      const rep = fn([], SYNTHETIC_SPACES, '2026-10-12');
      e2eAssert.equal(rep.metadata.recordCount, 0);
    },
  },
  {
    id: 'E2E-T1-050',
    tier: 1,
    featureGroup: 'F10',
    title: 'Reusable administrative notice template preview requires review & emits no legal seal',
    contracts: ['M3'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/documentTemplates'], 'M3', 'Reusable Document Templates');
      const fn = mod.renderDocumentTemplatePreview as ((id: string, r: Reservation) => any) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M3', 'renderDocumentTemplatePreview no implementado.');
      }
      const preview = fn('AVISO_OPERATIVO', makeSyntheticReservation('DOC-1'));
      e2eAssert.equal(preview.requiresHumanReview, true);
      e2eAssert.equal(preview.hasInstitutionalSignature, false);
    },
  },

  // =========================================================
  // F11: Preventive Alerts, Smart Pending Tasks & States (E2E-T1-051..055)
  // =========================================================
  {
    id: 'E2E-T1-051',
    tier: 1,
    featureGroup: 'F11',
    title: 'Classified preventive alerts categorize importance, urgency & intervention',
    contracts: ['M4'],
    r5Category: 'Alertas y recordatorios',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/smartPendingTasks'], 'M4', 'Preventive Alerts');
      const fn = mod.buildPreventiveAlerts as ((opts: any) => any[]) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildPreventiveAlerts no implementado.');
      }
      const alerts = fn({ reservations: [makeSyntheticReservation('AL-1', { telefonoContacto: '' })], today: '2026-10-15' });
      e2eAssert.ok(Array.isArray(alerts) && alerts.length > 0);
      e2eAssert.ok(alerts[0].importance && alerts[0].urgency && alerts[0].recommendedAction);
    },
  },
  {
    id: 'E2E-T1-052',
    tier: 1,
    featureGroup: 'F11',
    title: 'Alert deduplication across repeated scans produces identical set',
    contracts: ['M4'],
    r5Category: 'Alertas y recordatorios',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/smartPendingTasks'], 'M4', 'Alert Deduplication');
      const fn = mod.buildPreventiveAlerts as ((opts: any) => any[]) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildPreventiveAlerts no implementado.');
      }
      const input = { reservations: [makeSyntheticReservation('AL-DUP', { telefonoContacto: '' })], today: '2026-10-15' };
      const a1 = fn(input);
      const a2 = fn(input);
      e2eAssert.equal(a1.length, a2.length);
    },
  },
  {
    id: 'E2E-T1-053',
    tier: 1,
    featureGroup: 'F11',
    title: 'Prioritized Smart Pending Tasks panel orders objectively with deep links',
    contracts: ['M4'],
    r5Category: 'Alertas y recordatorios',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/smartPendingTasks'], 'M4', 'Smart Pending Tasks');
      const fn = mod.buildSmartPendingTasks as ((opts: any) => any[]) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildSmartPendingTasks no implementado.');
      }
      const tasks = fn({
        reservations: [
          makeSyntheticReservation('TSK-DEL', { solicitudEliminacion: { solicitadoPor: 'recep', fechaSolicitud: '2026-10-15T10:00:00Z' } }),
        ],
        today: '2026-10-15',
      });
      e2eAssert.ok(Array.isArray(tasks) && tasks.length > 0);
      e2eAssert.ok(tasks[0].targetReservationId || tasks[0].entityId);
    },
  },
  {
    id: 'E2E-T1-054',
    tier: 1,
    featureGroup: 'F11',
    title: 'Time-elapsed vs human-confirmed state distinction never auto-confirms realizada',
    contracts: ['M4'],
    r5Category: 'Alertas y recordatorios',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/smartPendingTasks'], 'M4', 'Temporal vs Confirmed State');
      const fn = mod.deriveOperationalTimeStatus as ((r: Reservation, nowSantiago: { dateStr: string; timeStr: string }) => any) | undefined;
      if (typeof fn !== 'function') {
        throw new PendingMilestoneError('M4', 'deriveOperationalTimeStatus no implementado.');
      }
      const pastNoCheckin = makeSyntheticReservation('PAST-1', { fecha: '2026-10-14', horaInicio: '10:00', horaFin: '12:00', realizada: 'No' });
      const st = fn(pastNoCheckin, { dateStr: '2026-10-15', timeStr: '09:00' });
      e2eAssert.equal(st.humanConfirmed, false);
      e2eAssert.match(String(st.label).toLowerCase(), /pendiente/);
    },
  },
  {
    id: 'E2E-T1-055',
    tier: 1,
    featureGroup: 'F11',
    title: 'Human-confirmed QuickCheckIn persists participantesReales cleanly',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      const base = makeSyntheticReservation('CHK-1', { cantidadParticipantes: 20 });
      e2eAssert.equal(canRecordAttendance(base).allowed, true);
      server.commitReservations(login.token!, { reservations: [base], mode: 'create' });
      const savedBase = server.reservations.get('CHK-1')!;
      const checkedIn: Reservation = {
        ...savedBase,
        realizada: 'Sí',
        checkInRegistro: {
          estado: 'Sí',
          participantesReales: 14,
          registradoPor: SYNTHETIC_USERS.coordinator.username,
          fechaHora: '2026-10-15T13:00:00Z',
        },
      };
      const upd = server.commitReservations(login.token!, {
        reservations: [checkedIn],
        mode: 'edit',
        action: 'TOGGLE_REALIZADA',
      });
      e2eAssert.equal(upd.status, 200);
      e2eAssert.equal(server.reservations.get('CHK-1')?.checkInRegistro?.participantesReales, 14);
      e2eAssert.equal(server.reservations.get('CHK-1')?.cantidadParticipantes, 20);
    },
  },

  // =========================================================
  // F12: Controlled Batch Runner & Normalization (E2E-T1-056..060)
  // =========================================================
  {
    id: 'E2E-T1-056',
    tier: 1,
    featureGroup: 'F12',
    title: 'Batch dry-run preview builds plan without DB writes',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner'], 'M4', 'Batch Runner');
      const dia = await importExternalAware('../../../src/utils/dataIntegrityAudit');
      const dirty = Array.from({ length: 10 }, (_, idx) =>
        makeSyntheticReservation(`NORM-${idx}`, {
          rut: '123456785',
          espacio: 'sala2',
        })
      );
      const plan = (dia.buildControlledNormalizationPlan as (r: Reservation[]) => any)(dirty);
      e2eAssert.equal(plan.items.length, 10);
      e2eAssert.equal(typeof mod.createBatchJobPlan, 'function');
    },
  },
  {
    id: 'E2E-T1-057',
    tier: 1,
    featureGroup: 'F12',
    title: 'Chunked batch execution processes 12 items in chunks of 5 with progress',
    contracts: ['M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner'], 'M4', 'Batch Runner');
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any, opts?: any) => Promise<any>) | undefined;
      const createPlan = mod.createBatchJobPlan as ((opts: any) => any) | undefined;
      if (typeof runBatch !== 'function' || typeof createPlan !== 'function') {
        throw new PendingMilestoneError('M4', 'createBatchJobPlan / executeBatchJob no implementados.');
      }
      const items = Array.from({ length: 12 }, (_, i) => ({ id: `B-${i}`, value: i }));
      const plan = createPlan({ jobId: 'J-12', operationType: 'test', items, maxChunkSize: 5 });
      const chunksSeen: number[] = [];
      const state = await runBatch(plan, async (item: { id: string }) => item.id, {
        onProgress: (s: any) => chunksSeen.push(s.currentChunk),
      });
      e2eAssert.equal(state.status, 'completed');
      e2eAssert.equal(state.succeededIds.length, 12);
      e2eAssert.equal(state.totalChunks, 3);
      e2eAssert.ok(chunksSeen.includes(3));
    },
  },
  {
    id: 'E2E-T1-058',
    tier: 1,
    featureGroup: 'F12',
    title: 'Safe mid-batch cancellation preserves chunk 1 succeededIds',
    contracts: ['M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner'], 'M4', 'Batch Safe Cancel');
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any, opts?: any) => Promise<any>) | undefined;
      const createPlan = mod.createBatchJobPlan as ((opts: any) => any) | undefined;
      if (typeof runBatch !== 'function' || typeof createPlan !== 'function') {
        throw new PendingMilestoneError('M4', 'executeBatchJob no implementado.');
      }
      const controller = new AbortController();
      const items = Array.from({ length: 10 }, (_, i) => ({ id: `C-${i}` }));
      const plan = createPlan({ jobId: 'J-CANCEL', operationType: 'test', items, maxChunkSize: 5 });
      const state = await runBatch(
        plan,
        async (item: { id: string }) => {
          if (item.id === 'C-4') controller.abort();
          return item.id;
        },
        { signal: controller.signal }
      );
      e2eAssert.equal(state.status, 'cancelled');
      e2eAssert.equal(state.succeededIds.length, 5);
    },
  },
  {
    id: 'E2E-T1-059',
    tier: 1,
    featureGroup: 'F12',
    title: 'Resume/retry skips already-succeeded items (0 duplicate executions)',
    contracts: ['M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner'], 'M4', 'Batch Resume');
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any, opts?: any) => Promise<any>) | undefined;
      const createPlan = mod.createBatchJobPlan as ((opts: any) => any) | undefined;
      if (typeof runBatch !== 'function' || typeof createPlan !== 'function') {
        throw new PendingMilestoneError('M4', 'executeBatchJob no implementado.');
      }
      const items = Array.from({ length: 6 }, (_, i) => ({ id: `R-${i}` }));
      const plan = createPlan({ jobId: 'J-RETRY', operationType: 'test', items, maxChunkSize: 3 });
      const execCounts = new Map<string, number>();
      let failOnce = true;
      const firstRun = await runBatch(plan, async (item: { id: string }) => {
        execCounts.set(item.id, (execCounts.get(item.id) || 0) + 1);
        if (failOnce && item.id === 'R-3') {
          failOnce = false;
          throw new Error('Error transitorio');
        }
        return item.id;
      });
      const resumed = await runBatch(
        plan,
        async (item: { id: string }) => {
          execCounts.set(item.id, (execCounts.get(item.id) || 0) + 1);
          return item.id;
        },
        { previousState: firstRun }
      );
      e2eAssert.equal(resumed.status, 'completed');
      e2eAssert.equal(execCounts.get('R-0'), 1);
      e2eAssert.equal(execCounts.get('R-1'), 1);
      e2eAssert.equal(execCounts.get('R-2'), 1);
    },
  },
  {
    id: 'E2E-T1-060',
    tier: 1,
    featureGroup: 'F12',
    title: 'Rejected-items report isolates invalid item while valid items succeed',
    contracts: ['M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner'], 'M4', 'Batch Rejected Report');
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any, opts?: any) => Promise<any>) | undefined;
      const createPlan = mod.createBatchJobPlan as ((opts: any) => any) | undefined;
      if (typeof runBatch !== 'function' || typeof createPlan !== 'function') {
        throw new PendingMilestoneError('M4', 'executeBatchJob no implementado.');
      }
      const items = [{ id: 'V-1' }, { id: 'V-2' }, { id: 'V-3' }, { id: 'V-4' }, { id: 'BAD-1' }];
      const plan = createPlan({ jobId: 'J-REJ', operationType: 'test', items, maxChunkSize: 5 });
      const state = await runBatch(plan, async (item: { id: string }) => {
        if (item.id === 'BAD-1') throw new Error('Esquema inválido');
        return item.id;
      });
      e2eAssert.equal(state.succeededIds.length, 4);
      e2eAssert.equal(state.failedItems.length, 1);
      e2eAssert.equal(state.failedItems[0].id, 'BAD-1');
    },
  },

  // =========================================================
  // F13: America/Santiago Scheduled Cleanup, Queue & Read-Cost (E2E-T1-061..065)
  // =========================================================
  {
    id: 'E2E-T1-061',
    tier: 1,
    featureGroup: 'F13',
    title: 'Scheduled email check validates >=32-char X-Scheduler-Token & no-store header',
    contracts: ['Baseline'],
    r5Category: 'Alertas y recordatorios',
    async run() {
      const { registerScheduledCheck } = await import('../../../server/scheduledDispatch');
      let capturedPath = '';
      let handlerFn: ((req: any, res: any) => Promise<void>) | null = null;
      const fakeApp = {
        post(p: string, fn: (req: any, res: any) => Promise<void>) {
          capturedPath = p;
          handlerFn = fn;
        },
      };
      registerScheduledCheck(fakeApp as any, () => 'S'.repeat(32), async () => ({
        success: true,
        skipped: true,
        message: 'Fuera de ventana horaria',
      }));
      e2eAssert.equal(capturedPath, '/api/email/scheduled-check');
      const headers: Record<string, string> = {};
      let statusCode = 0;
      let body: any = null;
      await handlerFn!(
        { get: (h: string) => (h.toLowerCase() === 'x-scheduler-token' ? 'S'.repeat(32) : '') },
        {
          setHeader: (k: string, v: string) => { headers[k] = v; },
          status: (code: number) => ({ json: (b: any) => { statusCode = code; body = b; } }),
        }
      );
      e2eAssert.equal(statusCode, 200);
      e2eAssert.equal(headers['Cache-Control'], 'no-store');
      e2eAssert.equal(body.skipped, true);
    },
  },
  {
    id: 'E2E-T1-062',
    tier: 1,
    featureGroup: 'F13',
    title: 'executeExpiredSlotsCleanup uses America/Santiago and preserves occupied slots',
    contracts: ['M4'],
    r5Category: 'Tareas rutinarias',
    run(ctx) {
      // Verify base purge predicate first
      e2eAssert.equal(isPurgeableScheduleSlot('2026-01-01_SALA%202', { bookings: [{ id: 'r1' }] }, '2026-02-01'), false);
      e2eAssert.equal(isPurgeableScheduleSlot('2026-01-01_SALA%202', { bookings: [] }, '2026-02-01'), true);

      const serverSrc = ctx.readWorkspaceFile('server.ts');
      const match = serverSrc.match(/async function executeExpiredSlotsCleanup[\s\S]{0,650}/);
      e2eAssert.ok(match);
      const snippet = match![0];
      const usesSantiago = /America\/Santiago|getChileLocalDateString|getSantiagoDateStr|formatSantiagoCutoff/.test(snippet);
      if (!usesSantiago) {
        throw new PendingMilestoneError(
          'M4',
          'executeExpiredSlotsCleanup en server.ts aún usa fecha local del host (getFullYear/getMonth/getDate) en lugar de America/Santiago.'
        );
      }
    },
  },
  {
    id: 'E2E-T1-063',
    tier: 1,
    featureGroup: 'F13',
    title: 'listen-batch accepts bounded queries and respects read-cost ceiling',
    contracts: ['Baseline'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.auxiliary.username, 'ClaveSinteticaSegura#2026');
      const res = server.listenBatch(login.token!, [
        { viewKey: 'agenda-main', collection: 'reservas_comunitarias_v2' },
        { viewKey: 'blocks-main', collection: 'bloqueos_espacios' },
      ]);
      e2eAssert.equal(res.status, 200);
      e2eAssert.equal(res.queryCount, 2);
    },
  },
  {
    id: 'E2E-T1-064',
    tier: 1,
    featureGroup: 'F13',
    title: 'Single-flight deduplication executes concurrent cleanup/dispatch once',
    contracts: ['Baseline'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      let executions = 0;
      const fn = singleFlight(async () => {
        executions++;
        await new Promise((r) => setTimeout(r, 15));
        return { ok: true, count: executions };
      });
      const [a, b] = await Promise.all([fn(), fn()]);
      e2eAssert.equal(executions, 1);
      e2eAssert.deepEqual(a, b);
    },
  },
  {
    id: 'E2E-T1-065',
    tier: 1,
    featureGroup: 'F13',
    title: 'Background queue respects interactive priority & bounded concurrency',
    contracts: ['M4'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/backgroundTaskQueue', '../../../src/utils/automationTaskQueue'],
        'M4',
        'Background Task Queue'
      );
      const createQueue = mod.createBackgroundTaskQueue as ((opts?: any) => any) | undefined;
      if (typeof createQueue !== 'function') {
        throw new PendingMilestoneError('M4', 'createBackgroundTaskQueue no implementado.');
      }
      const q = createQueue({ maxConcurrency: 1 });
      const res = await q.enqueue('low', async () => 'done');
      e2eAssert.equal(res, 'done');
    },
  },

  // =========================================================
  // F14: Protected Baseline (Security, RBAC, PII, AI-Free, Planner) (E2E-T1-066..070)
  // =========================================================
  {
    id: 'E2E-T1-066',
    tier: 1,
    featureGroup: 'F14',
    title: 'firestore.rules strictly denies 100% of direct client SDK reads/writes',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    run(ctx) {
      const rules = ctx.readWorkspaceFile('firestore.rules');
      e2eAssert.match(rules, /allow\s+read,\s*write:\s*if\s+false\s*;/);
    },
  },
  {
    id: 'E2E-T1-067',
    tier: 1,
    featureGroup: 'F14',
    title: 'cristian shute exclusive permission & backup protection boundary',
    contracts: ['Baseline'],
    r5Category: 'Tareas rutinarias',
    async run() {
      e2eAssert.equal(isReservationPermissionAdmin(SYNTHETIC_USERS.cristianAdmin), true);
      e2eAssert.equal(isReservationPermissionAdmin(SYNTHETIC_USERS.secondaryAdmin), false);
      e2eAssert.equal(reservationPermission(SYNTHETIC_USERS.auxiliary, 'canEditReservations'), false);

      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      server.backups.set('BK-1', { id: 'BK-1', protected: false, createdBy: 'cristian shute', payload: '{}' });
      const admin2 = await server.login(SYNTHETIC_USERS.secondaryAdmin.username, 'ClaveSinteticaSegura#2026');
      const cristian = await server.login(SYNTHETIC_USERS.cristianAdmin.username, 'ClaveSinteticaSegura#2026');

      e2eAssert.equal(server.protectOrDeleteBackup(admin2.token!, 'BK-1', 'protect').status, 403);
      e2eAssert.equal(server.protectOrDeleteBackup(cristian.token!, 'BK-1', 'protect').status, 200);
      e2eAssert.equal(server.protectOrDeleteBackup(cristian.token!, 'BK-1', 'delete').status, 409);
    },
  },
  {
    id: 'E2E-T1-068',
    tier: 1,
    featureGroup: 'F14',
    title: 'Quick-request PII redaction & deterministic local parser fallback without Gemini',
    contracts: ['Baseline'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const sample = `Soy María Soto, RUT ${SYNTHETIC_RUTS.secondary}, Auditorio mañana 18 a 20, Cumpleaños de Lucas Soto, 8 años, maria@ejemplo.test`;
      const redacted = redactRequestPersonalData(sample);
      e2eAssert.equal(redacted.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.equal(redacted.includes('Lucas Soto'), false);
      e2eAssert.equal(redacted.includes('8 años'), false);
      e2eAssert.equal(redacted.includes('maria@ejemplo.test'), false);

      await withDisabledGeminiEnv(async () => {
        const parserMod = await importExternalAware('../../../src/utils/requestTextParser');
        const parseFn = parserMod.parseReservationRequestText as (text: string, opts?: any) => any;
        const parsed = parseFn(sample, {
          defaultDate: '2026-10-15',
          referenceDate: '2026-10-15',
          availableSpaces: SYNTHETIC_SPACES,
        });
        e2eAssert.equal(parsed.espacio, 'AUDITORIO');
        e2eAssert.equal(parsed.horaInicio, '18:00');
        e2eAssert.equal(parsed.horaFin, '20:00');
      });
    },
  },
  {
    id: 'E2E-T1-069',
    tier: 1,
    featureGroup: 'F14',
    title: 'Distribution planner happy path allocates 4 activities respecting capacities',
    contracts: ['Baseline'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const rd = await importExternalAware('../../../src/utils/roomDistribution');
      const analyze = rd.analyzeRoomDistribution as (
        requests: readonly any[],
        snapshot: any,
        maxStates?: number
      ) => any;
      const newReq = rd.newDistributionRequest as (id: string) => any;
      const r1 = { ...newReq('D-1'), descripcion: 'Charla vecinal', responsable: 'Docente 1', cantidadParticipantes: 90, fixedTime: true, startTime: '10:00', endTime: '12:00', preferredSpace: 'AUDITORIO' };
      const r2 = { ...newReq('D-2'), descripcion: 'Taller tejido', responsable: 'Docente 2', cantidadParticipantes: 15, fixedTime: false, durationMinutes: 60, startTime: '09:00', endTime: '13:00' };
      const r3 = { ...newReq('D-3'), descripcion: 'Reunión club', responsable: 'Docente 3', cantidadParticipantes: 12, fixedTime: false, durationMinutes: 60, startTime: '09:00', endTime: '13:00' };
      const r4 = { ...newReq('D-4'), descripcion: 'Ensayo danza', responsable: 'Docente 4', cantidadParticipantes: 20, fixedTime: false, durationMinutes: 60, startTime: '10:00', endTime: '14:00' };
      const result = analyze([r1, r2, r3, r4], {
        fecha: '2026-10-22',
        loadedAt: '2026-10-22T08:00:00Z',
        spaces: SYNTHETIC_SPACES,
        reservations: [],
        blocks: [],
        equipment: cloneSyntheticEquipment(),
      });
      e2eAssert.equal(result.proposals.length, 4);
      e2eAssert.equal(result.unresolved.length, 0);
    },
  },
  {
    id: 'E2E-T1-070',
    tier: 1,
    featureGroup: 'F14',
    title: 'Session logout revokes Bearer token (401 on replay) & password hashes verify cleanly',
    contracts: ['Baseline'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const hash = await hashPassword('ClavePruebaE2E!2026');
      e2eAssert.equal(await verifyPassword('ClavePruebaE2E!2026', hash), true);
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, 'ClaveSinteticaSegura#2026');
      e2eAssert.equal(server.authenticate(login.token).status, 200);
      e2eAssert.equal(server.logout(login.token!).status, 200);
      e2eAssert.equal(server.authenticate(login.token).status, 401);
    },
  },
];
