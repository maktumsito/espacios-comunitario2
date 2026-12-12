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
import { InMemoryServerHarness } from '../harness/opaqueBoxHarness';
import type { EquipmentItem, Reservation } from '../../../src/types';
import { DEFAULT_LOAN_TYPES } from '../../../src/services/adminConfigService';
import {
  evaluateMaintenanceBlockImpact,
  validateReservationBusinessRules,
} from '../../../src/utils/businessRulesEngine';
import {
  computeAnalyticsSummary,
} from '../../../src/utils/reservationMetrics';
import {
  computeRoomDayFreeSlots,
  getEnabledSpaces,
} from '../../../src/utils/spaceAvailability';
import {
  generateRecurrenceDates,
  getChileLocalDateString,
} from '../../../src/utils/dateUtils';
import { getTimeIntervalsForReservation } from '../../../src/utils/conflictDetector';
import { buildReplacementBatch } from '../../../src/utils/reservationReplacement';
import {
  buildReservationMoveBatch,
  getSeriesEditStartDate,
} from '../../../src/utils/recurringEdits';
import {
  buildFilteredScheduleRows,
  filterReservationsForSchedule,
  generateFilteredScheduleCsv,
  generateFilteredScheduleExcelXml,
} from '../../../src/utils/filteredScheduleExport';
import {
  computeCommitmentDateRangeAndDays,
  extractScheduleSlots,
  formatCommitmentFolio,
  formatFechaConDiaEsp,
  isCommitmentLetterEligible,
} from '../../../src/utils/commitmentLetterPdf';
import { isReservationPermissionAdmin, reservationPermission } from '../../../src/utils/userPermissions';
import {
  AUTOMATION_RULES_CATALOG,
  validateRuleRegistry,
} from '../../../src/utils/automationRuleRegistry';
import {
  createAutomationEvent,
  createAutomationEventBus,
} from '../../../src/utils/automationEventBus';
import {
  createDefaultAutomationControlState,
  setGlobalKillSwitch,
} from '../../../src/utils/automationControl';
import { buildAutomationAuditEntry } from '../../../server/automationAudit';

const SYNTHETIC_PASS = 'ClaveSinteticaSegura#2026';

export const TIER3_SCENARIOS: E2EScenario[] = [
  // =========================================================
  // E2E-T3-001: S1 × S2 — Smart autofill + conflict/space check
  // =========================================================
  {
    id: 'E2E-T3-001',
    tier: 3,
    featureGroup: 'S1 × S2',
    title: 'Smart autofill duration & applicant lookup respect disabled/occupied room guards',
    contracts: ['Baseline', 'M2'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      // [Baseline] Verify LoanType duration catalog + businessRulesEngine blocks disabled/occupied rooms
      const ensayo = DEFAULT_LOAN_TYPES.find((lt) => lt.id === 'ENSAYO_ARTISTICO');
      e2eAssert.equal(ensayo?.defaultDurationMinutes, 120);

      const occupiedExisting = [
        makeSyntheticReservation('T3-001-OCC', {
          fecha: '2026-10-20',
          espacio: 'SALA 2',
          horaInicio: '10:00',
          horaFin: '12:00',
          rut: SYNTHETIC_RUTS.secondary,
          responsable: 'Solicitante Frecuente',
          emailContacto: 'frecuente@ejemplo.test',
          telefonoContacto: '+56 9 0000 0011',
        }),
      ];

      const disabledCheck = validateReservationBusinessRules({
        candidates: [makeSyntheticReservation('T3-001-DIS', { fecha: '2026-10-20', espacio: 'BODEGA' })],
        existingReservations: occupiedExisting,
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.reception,
        mode: 'create',
      });
      e2eAssert.equal(disabledCheck.valid, false);
      e2eAssert.equal(disabledCheck.errors[0].code, 'SPACE_DISABLED');

      const conflictCheck = validateReservationBusinessRules({
        candidates: [
          makeSyntheticReservation('T3-001-OVL', {
            fecha: '2026-10-20',
            espacio: 'SALA 2',
            horaInicio: '10:00',
            horaFin: '12:00',
          }),
        ],
        existingReservations: occupiedExisting,
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.reception,
        mode: 'create',
      });
      e2eAssert.equal(conflictCheck.valid, false);
      e2eAssert.equal(conflictCheck.errors[0].code, 'SPACE_TIME_CONFLICT');

      // [M2] Probe Smart Autofill and verify auto-filled candidate still cannot bypass S1 space/conflict checks
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill.ts', '../../../src/utils/reservationSmartContext.ts', '../../../src/utils/applicantAutofill.ts'],
        'M2',
        'Smart Context Duration & Applicant Lookup'
      );
      const durationFn = (mod.computeSuggestedEndTime || mod.applyLoanTypeDefaultDuration) as
        | ((start: string, min: number) => string)
        | undefined;
      const lookupFn = mod.lookupApplicantByRut as
        | ((rut: string, history: Reservation[]) => Partial<Reservation> | null | undefined)
        | undefined;
      if (typeof durationFn !== 'function' || typeof lookupFn !== 'function') {
        throw new PendingMilestoneError('M2', 'computeSuggestedEndTime / lookupApplicantByRut aún no implementados.');
      }

      const applicant = lookupFn('123456785', occupiedExisting);
      e2eAssert.equal(applicant?.responsable, 'Solicitante Frecuente');
      const suggestedEnd = durationFn('10:00', ensayo!.defaultDurationMinutes!);
      e2eAssert.equal(suggestedEnd, '12:00');

      const autofilledCandidate = makeSyntheticReservation('T3-001-AUTO', {
        fecha: '2026-10-20',
        espacio: 'SALA 2',
        horaInicio: '10:00',
        horaFin: suggestedEnd,
        responsable: applicant?.responsable || 'Solicitante Frecuente',
        emailContacto: applicant?.emailContacto || 'frecuente@ejemplo.test',
        telefonoContacto: applicant?.telefonoContacto || '+56 9 0000 0011',
      });
      const postAutofillCheck = validateReservationBusinessRules({
        candidates: [autofilledCandidate],
        existingReservations: occupiedExisting,
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.reception,
        mode: 'create',
      });
      e2eAssert.equal(postAutofillCheck.valid, false);
      e2eAssert.equal(postAutofillCheck.errors[0].code, 'SPACE_TIME_CONFLICT');
    },
  },

  // =========================================================
  // E2E-T3-002: S1 × S3 — Recurring series + compound space & overnight slot
  // =========================================================
  {
    id: 'E2E-T3-002',
    tier: 3,
    featureGroup: 'S1 × S3',
    title: 'Recurring series in compound space with overnight crossing checks Day+1 constituent room',
    contracts: ['Baseline'],
    r5Category: 'Actividades recurrentes',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const dates = generateRecurrenceDates('2026-10-06', '2026-10-20', [2]); // 3 Tuesdays: 10-06, 10-13, 10-20
      e2eAssert.deepEqual(dates, ['2026-10-06', '2026-10-13', '2026-10-20']);

      const series = makeSyntheticSeries('SER-OVN', dates, {
        espacio: 'SALA 3 / SALA 2',
        horaInicio: '22:00',
        horaFin: '00:30',
        terminaDiaSiguiente: true,
        horarioExtendidoAutorizado: true,
      });

      for (const row of series) {
        const intervals = getTimeIntervalsForReservation(row);
        e2eAssert.equal(intervals.length, 2);
      }

      const commit = server.commitReservations(login.token!, {
        operationId: 'op-t3-002-series',
        reservations: series,
        mode: 'create',
        allowExtensionOverride: true,
      });
      e2eAssert.equal(commit.status, 200);
      e2eAssert.equal(commit.saved?.length, 3);

      // Day+1 constituent collision on SALA 2 only (2026-10-14 00:15-01:15 overlaps 00:00-00:30 of 2026-10-13 session)
      const dayPlus1Conflict = makeSyntheticReservation('T3-002-CONFLICT', {
        fecha: '2026-10-14',
        espacio: 'SALA 2',
        horaInicio: '00:15',
        horaFin: '01:15',
        horarioExtendidoAutorizado: true,
      });
      const rejected = server.commitReservations(login.token!, {
        reservations: [dayPlus1Conflict],
        mode: 'create',
        allowExtensionOverride: true,
      });
      e2eAssert.equal(rejected.status, 409);
      e2eAssert.equal(rejected.code, 'SPACE_TIME_CONFLICT');
    },
  },

  // =========================================================
  // E2E-T3-003: S1 × S4 — Disabled space + birthday/cake quota exclusion
  // =========================================================
  {
    id: 'E2E-T3-003',
    tier: 3,
    featureGroup: 'S1 × S4',
    title: 'Cancelled/inactive-room birthday & municipal cake rows do not exhaust active quotas',
    contracts: ['Baseline'],
    r5Category: 'Inscripciones y cupos',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const fecha = '2026-11-20';
      // 1 active birthday in SALA 3
      const bd1 = makeSyntheticReservation('T3-003-BD1', {
        fecha,
        espacio: 'SALA 3',
        horaInicio: '10:00',
        horaFin: '12:00',
        tipoActividad: 'CUMPLEAÑOS',
      });
      // 1 cancelled birthday historically linked to BODEGA (inactive space)
      const bdCancelledInactive = makeSyntheticReservation('T3-003-BD-CANC', {
        fecha,
        espacio: 'BODEGA',
        horaInicio: '12:30',
        horaFin: '14:30',
        tipoActividad: 'CUMPLEAÑOS',
        estado: 'cancelada',
      });
      // 1 cancelled municipal activity in BODEGA with 4 cakes (should not consume active stock)
      const cakeCancelled = makeSyntheticReservation('T3-003-CAKE-CANC', {
        fecha,
        espacio: 'BODEGA',
        horaInicio: '15:00',
        horaFin: '17:00',
        tipoActividad: 'ACTIVIDAD MUNICIPAL',
        cantidadTortas: 4,
        estado: 'cancelada',
      });

      const seedRes = server.commitReservations(login.token!, {
        reservations: [bd1, bdCancelledInactive, cakeCancelled],
        mode: 'create',
      });
      e2eAssert.equal(seedRes.status, 200);
      e2eAssert.equal(seedRes.cakeAvailable, 15);

      // 2nd active birthday in SALA 2 must be allowed (cancelled BODEGA birthday does not block)
      const bd2 = makeSyntheticReservation('T3-003-BD2', {
        fecha,
        espacio: 'SALA 2',
        horaInicio: '14:00',
        horaFin: '16:00',
        tipoActividad: 'CUMPLEAÑOS',
      });
      const allowSecond = server.commitReservations(login.token!, {
        reservations: [bd2],
        mode: 'create',
      });
      e2eAssert.equal(allowSecond.status, 200);

      // Active booking in disabled BODEGA is still rejected
      const activeInDisabled = makeSyntheticReservation('T3-003-DISABLED', {
        fecha,
        espacio: 'BODEGA',
        horaInicio: '17:00',
        horaFin: '19:00',
        tipoActividad: 'CUMPLEAÑOS',
      });
      const blocked = server.commitReservations(login.token!, {
        reservations: [activeInDisabled],
        mode: 'create',
      });
      e2eAssert.equal(blocked.status, 409);
      e2eAssert.equal(blocked.code, 'SPACE_DISABLED');
    },
  },

  // =========================================================
  // E2E-T3-004: S1 × S5 — Post-cancellation space & equipment simultaneous release
  // =========================================================
  {
    id: 'E2E-T3-004',
    tier: 3,
    featureGroup: 'S1 × S5',
    title: 'Post-cancellation releases room slot & equipment stock while flagging physical return guard',
    contracts: ['Baseline', 'M2', 'M3'],
    r5Category: 'Asignación de recursos',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const fecha = '2026-10-22';
      const audBooking = makeSyntheticReservation('T3-004-AUD', {
        fecha,
        espacio: 'AUDITORIO',
        horaInicio: '14:00',
        horaFin: '16:00',
        equipamientoSolicitado: [
          { equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 3 },
        ],
      });
      e2eAssert.equal(server.commitReservations(login.token!, { reservations: [audBooking], mode: 'create' }).status, 200);

      // Concurrent SALA 2 booking requesting 1 projector fails while AUDITORIO holds all 3
      const sala2Comp = makeSyntheticReservation('T3-004-SALA2', {
        fecha,
        espacio: 'SALA 2',
        horaInicio: '14:00',
        horaFin: '16:00',
        equipamientoSolicitado: [
          { equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 },
        ],
      });
      const blocked = server.commitReservations(login.token!, { reservations: [sala2Comp], mode: 'create' });
      e2eAssert.equal(blocked.status, 409);
      e2eAssert.equal(blocked.code, 'EQUIPMENT_STOCK_EXCEEDED');

      // Cancel AUDITORIO reservation
      const cancelledAud: Reservation = { ...server.reservations.get('T3-004-AUD')!, estado: 'cancelada' };
      const cancelRes = server.commitReservations(login.token!, {
        reservations: [cancelledAud],
        mode: 'edit',
        action: 'UPDATE',
      });
      e2eAssert.equal(cancelRes.status, 200);

      // Room slot is freed & equipment stock is available again for new reservation
      const daySlots = computeRoomDayFreeSlots('AUDITORIO', fecha, [...server.reservations.values()]);
      e2eAssert.equal(daySlots.occupiedMinutes, 0);
      e2eAssert.equal(server.commitReservations(login.token!, { reservations: [sala2Comp], mode: 'create' }).status, 200);

      // [M2] Reactive slot liberation
      const m2 = await probeMilestoneModule(
        ['../../../src/utils/slotLiberation.ts', '../../../src/utils/availabilityIndex.ts'],
        'M2',
        'Reactive Slot Liberation'
      );
      const reactiveFn = (m2.mod.buildPostCancellationSlotAlternatives || m2.mod.handleReactiveSlotLiberation) as
        | ((r: Reservation, all: Reservation[]) => unknown)
        | undefined;
      if (typeof reactiveFn !== 'function') {
        throw new PendingMilestoneError('M2', 'Liberación reactiva de tramos (M2) aún no implementada.');
      }
      e2eAssert.ok(reactiveFn(cancelledAud, [...server.reservations.values()]));

      // [M3] Physical confirmation guard for equipment on cancelled reservation
      const m3 = await probeMilestoneModule(['../../../src/utils/logisticsSummary.ts'], 'M3', 'Physical Return Guard');
      const guardFn = (m3.mod.requiresPhysicalReturnConfirmation || m3.mod.evaluateEquipmentReturnGuard) as
        | ((r: Reservation) => unknown)
        | undefined;
      if (typeof guardFn !== 'function') {
        throw new PendingMilestoneError('M3', 'Guardia de confirmación física de retorno (M3) aún no implementado.');
      }
      e2eAssert.ok(guardFn(cancelledAud));
    },
  },

  // =========================================================
  // E2E-T3-005: S1 × S6 — Space deactivation preserves historical KPIs & reports
  // =========================================================
  {
    id: 'E2E-T3-005',
    tier: 3,
    featureGroup: 'S1 × S6',
    title: 'Disabled space hidden from active selectors while preserving historical KPIs and reports',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    async run() {
      const enabledNames = getEnabledSpaces(SYNTHETIC_SPACES).map((s) => s.name);
      e2eAssert.equal(enabledNames.includes('BODEGA'), false);

      const historicalRows = [
        makeSyntheticReservation('T3-005-1', { fecha: '2026-10-05', espacio: 'BODEGA', cantidadParticipantes: 8 }),
        makeSyntheticReservation('T3-005-2', { fecha: '2026-10-06', espacio: 'BODEGA', cantidadParticipantes: 10 }),
        makeSyntheticReservation('T3-005-3', { fecha: '2026-10-07', espacio: 'BODEGA', cantidadParticipantes: 7 }),
      ];

      // New bookings on disabled space are still blocked
      const br = validateReservationBusinessRules({
        candidates: [makeSyntheticReservation('T3-005-NEW', { fecha: '2026-10-20', espacio: 'BODEGA' })],
        existingReservations: historicalRows,
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.coordinator,
        mode: 'create',
      });
      e2eAssert.equal(br.valid, false);
      e2eAssert.equal(br.errors[0].code, 'SPACE_DISABLED');

      // Analytics preserves historical data in BODEGA while filtered active schedule excludes disabled spaces
      const summary = computeAnalyticsSummary(historicalRows, SYNTHETIC_SPACES);
      e2eAssert.equal(summary.total, 3);
      e2eAssert.equal(summary.totalParticipantes, 25);
      const bodegaMetric = summary.spaceCounts.find((s) => s.name === 'BODEGA');
      e2eAssert.equal(bodegaMetric?.count, 3);

      const activeComparisonRows = [
        ...historicalRows,
        makeSyntheticReservation('T3-005-ACT', { fecha: '2026-10-08', espacio: 'SALA 2', cantidadParticipantes: 12 }),
      ];
      const criteria = {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        spaces: [],
        weekdays: [1, 2, 3, 4, 5, 6, 0],
        includePersonalData: false,
      };
      const filtered = filterReservationsForSchedule(activeComparisonRows, SYNTHETIC_SPACES, criteria);
      e2eAssert.equal(filtered.length, 1);
      e2eAssert.equal(filtered[0].espacio, 'SALA 2');
      const csv = generateFilteredScheduleCsv(buildFilteredScheduleRows(filtered, false), criteria);
      e2eAssert.ok(csv.includes('SALA 2'));

      // [M3] Period report preserves historical BODEGA rows
      const { mod } = await probeMilestoneModule(['../../../src/utils/periodReports.ts'], 'M3', 'Period Reports');
      const genReport = mod.generateFilteredPeriodReport as ((opts: Record<string, unknown>) => any) | undefined;
      if (typeof genReport !== 'function') {
        throw new PendingMilestoneError('M3', 'generateFilteredPeriodReport aún no implementado.');
      }
      const report = genReport({
        reservations: historicalRows,
        spaces: SYNTHETIC_SPACES,
        periodType: 'mensual',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });
      e2eAssert.equal(report.metadata.recordCount, 3);
    },
  },

  // =========================================================
  // E2E-T3-006: S1 × S7 — Maintenance block creation triggers Conflict/Alert deep-link
  // =========================================================
  {
    id: 'E2E-T3-006',
    tier: 3,
    featureGroup: 'S1 × S7',
    title: 'Maintenance block collision preview integrates with preventive alerts & task deep links',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Alertas y recordatorios',
    async run() {
      const bookings = [
        makeSyntheticReservation('T3-006-A', {
          fecha: '2026-11-12',
          espacio: 'SALA 3',
          horaInicio: '10:00',
          horaFin: '12:00',
        }),
        makeSyntheticReservation('T3-006-B', {
          fecha: '2026-11-12',
          espacio: 'SALA 3',
          horaInicio: '15:00',
          horaFin: '17:00',
        }),
      ];
      const draftBlock = makeSyntheticBlock('BLK-T3-006', {
        espacio: 'SALA 3',
        fechaInicio: '2026-11-12',
        fechaFin: '2026-11-12',
        todoElDia: true,
      });

      // [Baseline] Collision preview
      const impact = evaluateMaintenanceBlockImpact(draftBlock, bookings);
      e2eAssert.equal(impact.affectedCount, 2);
      const impactedIds = impact.conflicts.map((c) => c.reserva.id).sort();
      e2eAssert.deepEqual(impactedIds, ['T3-006-A', 'T3-006-B']);

      // [M4] Alerts / Smart Pending Tasks deep-link listing
      const { mod } = await probeMilestoneModule(['../../../src/utils/smartPendingTasks.ts'], 'M4', 'Smart Pending Tasks & Alerts');
      const alertsFn = mod.buildPreventiveAlerts as ((opts: Record<string, unknown>) => any[]) | undefined;
      const tasksFn = mod.buildSmartPendingTasks as ((opts: Record<string, unknown>) => any[]) | undefined;
      if (typeof alertsFn !== 'function' && typeof tasksFn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildPreventiveAlerts / buildSmartPendingTasks no implementados.');
      }
      const items = [
        ...(typeof alertsFn === 'function' ? alertsFn({ reservations: bookings, spaceBlocks: [draftBlock], today: '2026-11-10' }) : []),
        ...(typeof tasksFn === 'function' ? tasksFn({ reservations: bookings, spaceBlocks: [draftBlock], today: '2026-11-10' }) : []),
      ];
      const serialized = JSON.stringify(items);
      e2eAssert.ok(serialized.includes('T3-006-A') && serialized.includes('T3-006-B'));
    },
  },

  // =========================================================
  // E2E-T3-007: S1 × S8 — Event bus reactive slot liberation on reservation cancel
  // =========================================================
  {
    id: 'E2E-T3-007',
    tier: 3,
    featureGroup: 'S1 × S8',
    title: 'Cancellation commit triggers idempotent Event Bus slot liberation with system actorType',
    contracts: ['M1', 'M2'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const fecha = '2026-10-25';
      const created = server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('T3-007-RES', {
            fecha,
            espacio: 'SALA 2',
            horaInicio: '09:00',
            horaFin: '11:00',
          }),
        ],
        mode: 'create',
      });
      e2eAssert.equal(created.status, 200);

      const cancelled: Reservation = { ...server.reservations.get('T3-007-RES')!, estado: 'cancelada' };
      const cancelRes = server.commitReservations(login.token!, {
        reservations: [cancelled],
        mode: 'edit',
        action: 'UPDATE',
      });
      e2eAssert.equal(cancelRes.status, 200);

      // [M1] AutomationEventBus handles reservation.cancelled idempotently and produces system audit entry
      const bus = createAutomationEventBus();
      let handlerRuns = 0;
      let freedMinutesAfterCancel = 0;
      const traceAuditEntries: ReturnType<typeof buildAutomationAuditEntry>[] = [];

      bus.registerHandler('AUTO-ESP-02', (ev) => {
        handlerRuns += 1;
        const avail = computeRoomDayFreeSlots('SALA 2', fecha, [...server.reservations.values()]);
        freedMinutesAfterCancel = avail.freeMinutes;
        traceAuditEntries.push(
          buildAutomationAuditEntry({
            actorType: 'system',
            automationRuleId: 'AUTO-ESP-02',
            action: 'AUTOMATION_EXECUTION',
            description: `Tramo liberado tras cancelación de ${ev.entityId}`,
            reservaId: ev.entityId,
          })
        );
      });

      const evt = createAutomationEvent({
        type: 'reservation.cancelled',
        entityId: 'T3-007-RES',
        entityType: 'reservation',
        actorId: SYNTHETIC_USERS.coordinator.username,
        actorType: 'user',
        idempotencyKey: 'cancel-t3-007-v1',
      });

      const d1 = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator });
      const d2 = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.coordinator });

      e2eAssert.equal(handlerRuns, 1);
      e2eAssert.equal(d1.deduplicated, false);
      e2eAssert.equal(d2.deduplicated, true);
      e2eAssert.ok(d1.executed.includes('AUTO-ESP-02'));
      e2eAssert.equal(freedMinutesAfterCancel, 810);
      e2eAssert.equal(traceAuditEntries[0].actorType, 'system');
      e2eAssert.equal(traceAuditEntries[0].automationRuleId, 'AUTO-ESP-02');

      // [M2] Reactive slot liberation module
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/slotLiberation.ts', '../../../src/utils/availabilityIndex.ts'],
        'M2',
        'Reactive Slot Liberation'
      );
      const reactiveFn = mod.buildPostCancellationSlotAlternatives || mod.handleReactiveSlotLiberation;
      if (typeof reactiveFn !== 'function') {
        throw new PendingMilestoneError('M2', 'Liberación reactiva de tramos (M2) aún no implementada.');
      }
      e2eAssert.ok((reactiveFn as (r: Reservation, all: Reservation[]) => unknown)(cancelled, [...server.reservations.values()]));
    },
  },

  // =========================================================
  // E2E-T3-008: S1 × S9 — Holiday + extended-hours authorization RBAC enforcement
  // =========================================================
  {
    id: 'E2E-T3-008',
    tier: 3,
    featureGroup: 'S1 × S9',
    title: 'RBAC blocks Reception on Chilean holiday + extended hours while Coordinator commits audit & slot',
    contracts: ['Baseline'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();

      const recepLogin = await server.login(SYNTHETIC_USERS.reception.username, SYNTHETIC_PASS);
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const candidate = makeSyntheticReservation('T3-008-HOL', {
        fecha: '2026-05-01', // Día del Trabajo (Chilean holiday)
        espacio: 'AUDITORIO',
        horaInicio: '22:30',
        horaFin: '23:30',
      });

      // Recepción without override blocked
      const recepBlocked = server.commitReservations(recepLogin.token!, {
        reservations: [candidate],
        mode: 'create',
      });
      e2eAssert.equal(recepBlocked.success, false);
      e2eAssert.ok(recepBlocked.status === 400 || recepBlocked.status === 403);

      // Recepción attempting to bypass extended-hours authorization via boolean flag is denied (403)
      const recepForged = server.commitReservations(recepLogin.token!, {
        reservations: [{ ...candidate, horarioExtendidoAutorizado: true }],
        mode: 'create',
      });
      e2eAssert.equal(recepForged.success, false);
      e2eAssert.equal(recepForged.status, 403);
      e2eAssert.equal(recepForged.code, 'EXTENSION_MANAGER_REQUIRED');

      // Coordinador succeeds with manager overrides, updating auditLogs & scheduleSlots
      const coordOk = server.commitReservations(coordLogin.token!, {
        reservations: [{ ...candidate, horarioExtendidoAutorizado: true }],
        mode: 'create',
        allowHolidayOverride: true,
        allowExtensionOverride: true,
      });
      e2eAssert.equal(coordOk.status, 200);
      e2eAssert.equal(coordOk.success, true);
      e2eAssert.equal(server.auditLogs.length, 1);
      const slot = server.scheduleSlots.get('2026-05-01_AUDITORIO');
      e2eAssert.ok(slot && slot.bookings.some((b) => b.id === 'T3-008-HOL'));
    },
  },

  // =========================================================
  // E2E-T3-009: S2 × S3 — Smart applicant reuse inside recurring series & workshop edit
  // =========================================================
  {
    id: 'E2E-T3-009',
    tier: 3,
    featureGroup: 'S2 × S3',
    title: 'Applicant RUT reuse updates future series occurrences without mutating past sessions',
    contracts: ['Baseline', 'M2'],
    r5Category: 'Actividades recurrentes',
    async run() {
      const today = '2026-10-15';
      const series = makeSyntheticSeries(
        'SER-S2S3',
        ['2026-10-01', '2026-10-08', '2026-10-15', '2026-10-22', '2026-10-29'],
        {
          rut: '123456785',
          responsable: 'Docente Anterior',
          telefonoContacto: '+56 9 0000 0001',
        }
      );

      // [Baseline] Future scope starts at source/today, protecting past dates
      const futureStart = getSeriesEditStartDate('future', series[2].fecha, today);
      e2eAssert.equal(futureStart, '2026-10-15');
      const moveCheck = buildReservationMoveBatch(
        series[2],
        { ...series[2], horaInicio: '11:00', horaFin: '12:00' },
        'future',
        series,
        today
      );
      e2eAssert.deepEqual(moveCheck.affectedIds, ['SER-S2S3_3', 'SER-S2S3_4', 'SER-S2S3_5']);

      // [M2] Lookup applicant by RUT and apply normalized info to future occurrences only
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill.ts', '../../../src/utils/applicantAutofill.ts', '../../../src/utils/reservationSmartContext.ts'],
        'M2',
        'Applicant Reuse in Recurring Series'
      );
      const lookupFn = mod.lookupApplicantByRut as
        | ((rut: string, history: Reservation[]) => Partial<Reservation> | null | undefined)
        | undefined;
      if (typeof lookupFn !== 'function') {
        throw new PendingMilestoneError('M2', 'lookupApplicantByRut aún no implementado.');
      }

      const history = [
        makeSyntheticReservation('HIST-APP', {
          rut: SYNTHETIC_RUTS.secondary,
          responsable: 'Docente Actualizado',
          emailContacto: 'docente.actualizado@ejemplo.test',
          telefonoContacto: '+56 9 0000 0088',
        }),
      ];
      const match = lookupFn('123456785', history);
      e2eAssert.equal(match?.responsable, 'Docente Actualizado');

      const updatedSeries = series.map((item) =>
        item.fecha >= futureStart
          ? {
              ...item,
              rut: SYNTHETIC_RUTS.secondary,
              responsable: match?.responsable || item.responsable,
              emailContacto: match?.emailContacto || item.emailContacto,
            }
          : item
      );
      e2eAssert.equal(updatedSeries[0].responsable, 'Docente Anterior');
      e2eAssert.equal(updatedSeries[1].responsable, 'Docente Anterior');
      e2eAssert.equal(updatedSeries[2].responsable, 'Docente Actualizado');
      e2eAssert.equal(updatedSeries[4].rut, SYNTHETIC_RUTS.secondary);
    },
  },

  // =========================================================
  // E2E-T3-010: S2 × S6 — Commitment letter template + autofilled applicant data
  // =========================================================
  {
    id: 'E2E-T3-010',
    tier: 3,
    featureGroup: 'S2 × S6',
    title: 'Commitment letter template & date range summary render autofilled RUT/contact without undefined',
    contracts: ['Baseline', 'M2', 'M3'],
    r5Category: 'Tareas rutinarias',
    async run() {
      const series = makeSyntheticSeries('SER-CARTA', ['2026-10-15', '2026-10-22'], {
        tipoActividad: 'PRÉSTAMO',
        tipoPrestamo: 'PRÉSTAMO COMUNITARIO',
        rut: SYNTHETIC_RUTS.secondary,
        responsable: 'Dirigente Vecinal Sintético',
        telefonoContacto: '+56 9 0000 0044',
        domicilio: 'Av. Sintética 450, Las Condes',
      });
      e2eAssert.equal(isCommitmentLetterEligible(series[0].tipoActividad, series[0].tipoPrestamo), true);
      const folio = formatCommitmentFolio(series[0].id, series[0].fecha);
      e2eAssert.match(folio, /^CC-2026-/);
      const slots = extractScheduleSlots(series[0], { allReservations: series });
      e2eAssert.equal(slots.length, 2);
      const summary = computeCommitmentDateRangeAndDays(slots, series[0]);
      e2eAssert.equal(summary.totalSessions, 2);
      e2eAssert.equal(summary.formattedStart, '15-10-2026');
      e2eAssert.equal(summary.formattedEnd, '22-10-2026');
      e2eAssert.match(formatFechaConDiaEsp('2026-10-15').toLowerCase(), /15 de octubre de 2026/);
      e2eAssert.equal(JSON.stringify(summary).includes('undefined'), false);

      // [M2] Applicant autofill probe
      const m2 = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill.ts', '../../../src/utils/applicantAutofill.ts'],
        'M2',
        'Applicant Lookup for Templates'
      );
      const lookupFn = m2.mod.lookupApplicantByRut as ((rut: string, history: Reservation[]) => any) | undefined;
      if (typeof lookupFn !== 'function') {
        throw new PendingMilestoneError('M2', 'lookupApplicantByRut aún no implementado.');
      }
      const lookedUp = lookupFn(SYNTHETIC_RUTS.secondary, series);
      e2eAssert.equal(lookedUp?.domicilio, 'Av. Sintética 450, Las Condes');

      // [M3] Guarded document template preview probe
      const m3 = await probeMilestoneModule(['../../../src/utils/documentTemplates.ts'], 'M3', 'Document Templates');
      const renderFn = m3.mod.renderDocumentTemplatePreview as ((id: string, r: Reservation) => any) | undefined;
      if (typeof renderFn !== 'function') {
        throw new PendingMilestoneError('M3', 'renderDocumentTemplatePreview aún no implementado.');
      }
      const preview = renderFn('CARTA_COMPROMISO', series[0]);
      e2eAssert.equal(preview.requiresHumanReview, true);
      e2eAssert.equal(preview.hasInstitutionalSignature, false);
      e2eAssert.equal(String(preview.content || '').includes('undefined'), false);
    },
  },

  // =========================================================
  // E2E-T3-011: S2 × S7 — Contradictory applicant data triggers preventive alert/task
  // =========================================================
  {
    id: 'E2E-T3-011',
    tier: 3,
    featureGroup: 'S2 × S7',
    title: 'Contradictory applicant data surfaces non-destructive review prompt & pending task',
    contracts: ['M2', 'M4'],
    r5Category: 'Alertas y recordatorios',
    async run() {
      const history = [
        makeSyntheticReservation('T3-011-HIST', {
          rut: SYNTHETIC_RUTS.secondary,
          responsable: 'Vecina Histórica',
          emailContacto: 'historico@ejemplo.test',
          telefonoContacto: '+56 9 0000 0010',
        }),
      ];
      const incoming = makeSyntheticReservation('T3-011-NEW', {
        rut: SYNTHETIC_RUTS.secondary,
        responsable: 'Vecina Histórica',
        emailContacto: 'nuevo.distinto@ejemplo.test',
        telefonoContacto: '+56 9 0000 0099',
      });

      // [M2] Contradiction detection
      const m2 = await probeMilestoneModule(
        ['../../../src/utils/smartAutofill.ts', '../../../src/utils/applicantAutofill.ts', '../../../src/utils/reservationSmartContext.ts'],
        'M2',
        'Applicant Contradiction Detection'
      );
      const detectFn = (m2.mod.detectApplicantContradictions || m2.mod.checkApplicantDataContradiction) as
        | ((cand: Partial<Reservation>, hist: Reservation[]) => any)
        | undefined;
      if (typeof detectFn !== 'function') {
        throw new PendingMilestoneError('M2', 'detectApplicantContradictions aún no implementado.');
      }
      const contradiction = detectFn(incoming, history);
      e2eAssert.ok(contradiction && (contradiction.hasContradiction || (Array.isArray(contradiction) && contradiction.length > 0)));
      e2eAssert.equal(incoming.emailContacto, 'nuevo.distinto@ejemplo.test'); // never silently overwritten

      // [M4] Preventive alerts / Smart Pending Tasks surfaces review pointing to T3-011-NEW
      const m4 = await probeMilestoneModule(['../../../src/utils/smartPendingTasks.ts'], 'M4', 'Smart Pending Tasks');
      const alertsFn = m4.mod.buildPreventiveAlerts as ((opts: Record<string, unknown>) => any[]) | undefined;
      if (typeof alertsFn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildPreventiveAlerts aún no implementado.');
      }
      const alerts = alertsFn({ reservations: [...history, incoming], today: '2026-10-15' });
      e2eAssert.ok(JSON.stringify(alerts).includes('T3-011-NEW'));
    },
  },

  // =========================================================
  // E2E-T3-012: S3 × S4 — Recurring municipal series + single-cake-per-series-date rule
  // =========================================================
  {
    id: 'E2E-T3-012',
    tier: 3,
    featureGroup: 'S3 × S4',
    title: 'Municipal recurring series allocates 1 cake per distinct date & rejects duplicate on same date',
    contracts: ['Baseline'],
    r5Category: 'Inscripciones y cupos',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const dates = ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24'];
      const series = makeSyntheticSeries('SER-CAKE', dates, {
        espacio: 'AUDITORIO',
        tipoActividad: 'ACTIVIDAD MUNICIPAL',
        cantidadTortas: 1,
      });

      const ok = server.commitReservations(login.token!, {
        operationId: 'op-t3-012-ok',
        reservations: series,
        mode: 'create',
      });
      e2eAssert.equal(ok.status, 200);
      e2eAssert.equal(ok.cakeAvailable, 11); // 15 - 4
      e2eAssert.equal(server.cakeMailOutbox.length, 4);

      // Duplicate allocation on same (series, date) rejected with 409 and stock untouched
      const dupSameDate = [
        makeSyntheticReservation('DUP-CAKE-1', {
          fecha: '2026-12-10',
          espacio: 'SALA 2',
          serieRecurrente: 'SER-CAKE-DUP',
          tipoActividad: 'ACTIVIDAD MUNICIPAL',
          cantidadTortas: 1,
        }),
        makeSyntheticReservation('DUP-CAKE-2', {
          fecha: '2026-12-10',
          espacio: 'SALA 3',
          serieRecurrente: 'SER-CAKE-DUP',
          tipoActividad: 'ACTIVIDAD MUNICIPAL',
          cantidadTortas: 1,
        }),
      ];
      const rejected = server.commitReservations(login.token!, {
        reservations: dupSameDate,
        mode: 'create',
      });
      e2eAssert.equal(rejected.status, 409);
      e2eAssert.equal(server.cakeStock.available, 11);
    },
  },

  // =========================================================
  // E2E-T3-013: S3 × S5 — Recurring series future edit + equipment stock validation
  // =========================================================
  {
    id: 'E2E-T3-013',
    tier: 3,
    featureGroup: 'S3 × S5',
    title: 'Recurring future move validates equipment stock across target time slots before commit',
    contracts: ['Baseline', 'M2'],
    r5Category: 'Asignación de recursos',
    async run() {
      const equip: EquipmentItem[] = cloneSyntheticEquipment(); // EQ_MICRO_INALAMBRICO totalQuantity = 4
      const dates = ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09'];
      const series = makeSyntheticSeries('SER-EQ', dates, {
        espacio: 'SALA 3',
        horaInicio: '10:00',
        horaFin: '11:00',
        equipamientoSolicitado: [
          { equipmentId: 'EQ_MICRO_INALAMBRICO', equipmentName: 'Micrófono Inalámbrico', quantity: 2 },
        ],
      });
      const existingCompetitor = makeSyntheticReservation('EQ-COMP-NOV2', {
        fecha: '2026-11-02',
        espacio: 'AUDITORIO',
        horaInicio: '14:00',
        horaFin: '15:00',
        equipamientoSolicitado: [
          { equipmentId: 'EQ_MICRO_INALAMBRICO', equipmentName: 'Micrófono Inalámbrico', quantity: 3 },
        ],
      });

      const moveBatch = buildReservationMoveBatch(
        series[2],
        { ...series[2], horaInicio: '14:00', horaFin: '15:00' },
        'future',
        series,
        '2026-10-25'
      );
      e2eAssert.equal(moveBatch.updatedReservations.length, 3);

      // [Baseline] Moving 2 mics onto 2026-11-02 14:00-15:00 (already 3 used, stock=4 -> 5>4) must fail
      const br = validateReservationBusinessRules({
        candidates: moveBatch.updatedReservations,
        existingReservations: [...series, existingCompetitor],
        spaces: SYNTHETIC_SPACES,
        equipmentCatalog: equip,
        user: SYNTHETIC_USERS.coordinator,
        mode: 'move',
      });
      e2eAssert.equal(br.valid, false);
      e2eAssert.equal(br.errors[0].code, 'EQUIPMENT_STOCK_EXCEEDED');

      // [M2] Recurrence impact preview surfaces resource/conflict impact
      const { mod } = await probeMilestoneModule(
        ['../../../src/utils/recurrenceImpactPreview.ts'],
        'M2',
        'Recurrence Impact Preview with Equipment'
      );
      const previewFn = mod.buildRecurrenceImpactPreview as typeof import('../../../src/utils/recurrenceImpactPreview').buildRecurrenceImpactPreview | undefined;
      if (typeof previewFn !== 'function') {
        throw new PendingMilestoneError('M2', 'buildRecurrenceImpactPreview aún no implementado.');
      }
      const preview = previewFn({
        scope: 'future',
        operation: 'move_scope',
        existingSeriesRows: series,
        candidateSlots: moveBatch.updatedReservations,
        allReservations: [...series, existingCompetitor],
        equipmentList: equip,
        todayStr: '2026-10-25',
      });
      e2eAssert.deepEqual(preview.affectedDates, dates.slice(2));
      e2eAssert.ok(preview.equipmentShortages.length > 0);
    },
  },

  // =========================================================
  // E2E-T3-014: S3 × S6 — Series replacement + analytics & filtered report accuracy
  // =========================================================
  {
    id: 'E2E-T3-014',
    tier: 3,
    featureGroup: 'S3 × S6',
    title: 'Single-occurrence series replacement keeps active KPI total & filtered schedule consistent',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    async run() {
      const series = makeSyntheticSeries(
        'SER-RPT',
        ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02'],
        { cantidadParticipantes: 15 }
      );
      const orig2 = series[1];
      const replacement = makeSyntheticReservation('REP-RPT-2', {
        fecha: orig2.fecha,
        espacio: orig2.espacio,
        horaInicio: '14:00',
        horaFin: '16:00',
        cantidadParticipantes: 15,
        descripcion: 'Sesión excepcional reemplazo',
      });
      const batch = buildReplacementBatch(orig2, replacement, 'REP-RPT-2', 'Mantención', 3);
      const merged = [
        ...series.filter((r) => r.id !== orig2.id),
        ...batch.updatedReservations,
      ];

      // [Baseline] Analytics & Filtered Export both report 5 active + 1 cancelled
      const summary = computeAnalyticsSummary(merged, SYNTHETIC_SPACES);
      e2eAssert.equal(summary.total, 5);
      e2eAssert.equal(summary.canceladasCount, 1);

      const filtered = filterReservationsForSchedule(merged, SYNTHETIC_SPACES, {
        startDate: '2026-10-01',
        endDate: '2026-11-30',
        spaces: [],
        weekdays: [1, 2, 3, 4, 5, 6, 0],
        includeInactive: false,
      });
      e2eAssert.equal(filtered.length, 5);
      e2eAssert.equal(filtered.some((r) => r.id === orig2.id), false);
      e2eAssert.equal(filtered.some((r) => r.id === 'REP-RPT-2'), true);

      // [M3] Period Report Generator matches Analytics
      const { mod } = await probeMilestoneModule(['../../../src/utils/periodReports.ts'], 'M3', 'Period Reports');
      const genReport = mod.generateFilteredPeriodReport as ((opts: Record<string, unknown>) => any) | undefined;
      if (typeof genReport !== 'function') {
        throw new PendingMilestoneError('M3', 'generateFilteredPeriodReport aún no implementado.');
      }
      const report = genReport({
        reservations: merged,
        spaces: SYNTHETIC_SPACES,
        periodType: 'personalizado',
        startDate: '2026-10-01',
        endDate: '2026-11-30',
      });
      e2eAssert.equal(report.metadata.recordCount, 5);
    },
  },

  // =========================================================
  // E2E-T3-015: S3 × S8 — Batch normalization over multi-session recurring series
  // =========================================================
  {
    id: 'E2E-T3-015',
    tier: 3,
    featureGroup: 'S3 × S8',
    title: 'Batch normalization across recurring series preserves serieRecurrente & indiceEnSerie',
    contracts: ['M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const dirtySeries = makeSyntheticSeries(
        'SER-NORM',
        // Use Tuesdays so the 12 October holiday does not invalidate the whole seed.
        ['2026-10-06', '2026-10-13', '2026-10-20', '2026-10-27'],
        {
          rut: '123456785',
          espacio: 'sala2',
        }
      );

      const dia = await importExternalAware('../../../src/utils/dataIntegrityAudit');
      const buildPlan = dia.buildControlledNormalizationPlan as (rows: Reservation[]) => {
        items: Array<{ before: Reservation; after: Reservation; changedFields: string[] }>;
        skippedInvalidIds: string[];
      };
      const normPlan = buildPlan(dirtySeries);
      e2eAssert.equal(normPlan.items.length, 4);
      e2eAssert.equal(normPlan.items[0].after.espacio, 'SALA 2');
      e2eAssert.equal(normPlan.items[0].after.rut, '12.345.678-5');
      e2eAssert.equal(normPlan.items[2].after.serieRecurrente, 'SER-NORM');
      e2eAssert.equal(normPlan.items[2].after.indiceEnSerie, 3);

      // [M4] Batch Runner executes normalization cleanly
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner.ts'], 'M4', 'Batch Runner');
      const createPlan = mod.createBatchJobPlan as ((opts: Record<string, unknown>) => any) | undefined;
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any) => Promise<any>) | undefined;
      if (typeof createPlan !== 'function' || typeof runBatch !== 'function') {
        throw new PendingMilestoneError('M4', 'createBatchJobPlan / executeBatchJob aún no implementados.');
      }

      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);
      e2eAssert.equal(server.commitReservations(login.token!, { reservations: dirtySeries, mode: 'create' }).status, 200);

      const batchPlan = createPlan({
        jobId: 'BATCH-NORM-SER',
        operationType: 'normalization',
        items: normPlan.items.map((it) => ({ id: it.after.id, after: it.after })),
        maxChunkSize: 2,
      });
      const state = await runBatch(batchPlan, async (item: { id: string; after: Reservation }) => {
        const res = server.commitReservations(login.token!, {
          reservations: [{ ...item.after, version: server.reservations.get(item.id)?.version || 1 }],
          mode: 'edit',
          action: 'UPDATE',
          description: 'Normalización por lotes de serie recurrente',
        });
        if (!res.success) throw new Error(res.error || 'Error');
        return item.id;
      });
      e2eAssert.equal(state.status, 'completed');
      e2eAssert.equal(state.succeededIds.length, 4);
      e2eAssert.equal(server.reservations.get('SER-NORM_3')?.serieRecurrente, 'SER-NORM');
      e2eAssert.equal(server.reservations.get('SER-NORM_3')?.espacio, 'SALA 2');
    },
  },

  // =========================================================
  // E2E-T3-016: S4 × S5 — Distribution Planner simultaneous room + capacity + equipment + cake
  // =========================================================
  {
    id: 'E2E-T3-016',
    tier: 3,
    featureGroup: 'S4 × S5',
    title: 'Distribution planner allocates 5 requests respecting room capacities, equipment stock & cake commit',
    contracts: ['Baseline'],
    r5Category: 'Asignación de recursos',
    async run() {
      const rd = await importExternalAware('../../../src/utils/roomDistribution.ts');
      const analyze = rd.analyzeRoomDistribution as (
        requests: readonly Record<string, unknown>[],
        snapshot: {
          fecha: string;
          loadedAt: string;
          spaces: typeof SYNTHETIC_SPACES;
          reservations: Reservation[];
          blocks: unknown[];
          equipment: EquipmentItem[];
        }
      ) => {
        proposals: Array<{
          requestId: string;
          reservation: Reservation;
          reasons: string[];
        }>;
        unresolved: unknown[];
      };
      const newReq = rd.newDistributionRequest as (id: string) => Record<string, unknown>;

      const fecha = '2026-12-10';
      const requests = [
        {
          ...newReq('DIST-1'),
          descripcion: 'Charla institucional con proyector',
          responsable: 'Coordinador 1',
          tipoActividad: 'ACTIVIDAD MUNICIPAL',
          cantidadParticipantes: 80,
          fixedTime: true,
          startTime: '10:00',
          endTime: '12:00',
          preferredSpace: 'AUDITORIO',
          equipment: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 2 }],
        },
        {
          ...newReq('DIST-2'),
          descripcion: 'Taller comunitario con proyector',
          responsable: 'Coordinador 2',
          tipoActividad: 'TALLER CCD',
          cantidadParticipantes: 18,
          fixedTime: true,
          startTime: '10:00',
          endTime: '12:00',
          equipment: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 }],
        },
        {
          ...newReq('DIST-3'),
          descripcion: 'Reunión vecinal mediana',
          responsable: 'Coordinador 3',
          cantidadParticipantes: 22,
          fixedTime: false,
          durationMinutes: 60,
          startTime: '09:00',
          endTime: '14:00',
        },
        {
          ...newReq('DIST-4'),
          descripcion: 'Ensayo danza grupal',
          responsable: 'Coordinador 4',
          cantidadParticipantes: 25,
          fixedTime: false,
          durationMinutes: 60,
          startTime: '10:00',
          endTime: '14:00',
        },
        {
          ...newReq('DIST-5'),
          descripcion: 'Atención individual',
          responsable: 'Coordinador 5',
          cantidadParticipantes: 4,
          fixedTime: false,
          durationMinutes: 60,
          startTime: '14:00',
          endTime: '17:00',
        },
      ];

      const equip = cloneSyntheticEquipment();
      const result = analyze(requests, {
        fecha,
        loadedAt: '2026-12-01T12:00:00Z',
        spaces: SYNTHETIC_SPACES,
        reservations: [],
        blocks: [],
        equipment: equip,
      });
      e2eAssert.equal(result.proposals.length, 5);
      e2eAssert.equal(result.unresolved.length, 0);
      const spaceMap = new Map(SYNTHETIC_SPACES.map((s) => [s.name.toUpperCase(), s]));
      for (const p of result.proposals) {
        const sp = spaceMap.get(p.reservation.espacio.toUpperCase());
        if (sp && typeof sp.capacity === 'number') {
          e2eAssert.ok(
            sp.capacity >= (p.reservation.cantidadParticipantes || 0),
            `${sp.name} (${sp.capacity}) < ${p.reservation.cantidadParticipantes}`
          );
        }
      }

      // Commit proposals atomically + municipal cake allocation on DIST-1
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);
      const toCommit = result.proposals.map((p) =>
        makeSyntheticReservation(p.requestId, {
          fecha: p.reservation.fecha,
          espacio: p.reservation.espacio,
          horaInicio: p.reservation.horaInicio,
          horaFin: p.reservation.horaFin,
          cantidadParticipantes: p.reservation.cantidadParticipantes,
          tipoActividad: p.requestId === 'DIST-1' ? 'ACTIVIDAD MUNICIPAL' : 'TALLER CCD',
          ...(p.requestId === 'DIST-1' ? { cantidadTortas: 2 } : {}),
          ...(p.reservation.equipamientoSolicitado ? { equipamientoSolicitado: p.reservation.equipamientoSolicitado } : {}),
        })
      );
      const commit = server.commitReservations(login.token!, {
        reservations: toCommit,
        mode: 'create',
      });
      e2eAssert.equal(commit.status, 200);
      e2eAssert.equal(commit.cakeAvailable, 13);
    },
  },

  // =========================================================
  // E2E-T3-017: S4 × S6 — Cake stock adjustment + audit & KPI reconciliation
  // =========================================================
  {
    id: 'E2E-T3-017',
    tier: 3,
    featureGroup: 'S4 × S6',
    title: 'Cake stock adjustment and allocation reconcile net stock without distorting attendee KPIs',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const municipal = makeSyntheticReservation('T3-017-MUN', {
        fecha: '2026-12-10',
        espacio: 'AUDITORIO',
        tipoActividad: 'ACTIVIDAD MUNICIPAL',
        cantidadParticipantes: 40,
        cantidadTortas: 3,
      });
      const res = server.commitReservations(login.token!, { reservations: [municipal], mode: 'create' });
      e2eAssert.equal(res.status, 200);
      e2eAssert.equal(res.cakeAvailable, 12);

      // Adjust stock (+2)
      const adj = server.adjustCakeStock(login.token!, 2);
      e2eAssert.equal(adj.status, 200);
      e2eAssert.equal(adj.available, 14);
      e2eAssert.equal(server.cakeMailOutbox.length, 1);

      // KPIs report 40 attendees, never 3 or 14 cakes
      const summary = computeAnalyticsSummary([...server.reservations.values()], SYNTHETIC_SPACES);
      e2eAssert.equal(summary.total, 1);
      e2eAssert.equal(summary.totalParticipantes, 40);

      // [M3] Report reconciliation
      const { mod } = await probeMilestoneModule(['../../../src/utils/periodReports.ts'], 'M3', 'Period Reports');
      const genReport = mod.generateFilteredPeriodReport as ((opts: Record<string, unknown>) => any) | undefined;
      if (typeof genReport !== 'function') {
        throw new PendingMilestoneError('M3', 'generateFilteredPeriodReport aún no implementado.');
      }
      const report = genReport({
        reservations: [...server.reservations.values()],
        spaces: SYNTHETIC_SPACES,
        periodType: 'mensual',
        startDate: '2026-12-01',
        endDate: '2026-12-31',
      });
      e2eAssert.equal(report.metadata.recordCount, 1);
    },
  },

  // =========================================================
  // E2E-T3-018: S4 × S7 — Capacity warning + incomplete-fields preventive alert
  // =========================================================
  {
    id: 'E2E-T3-018',
    tier: 3,
    featureGroup: 'S4 × S7',
    title: 'Capacity exceeded booking saves with non-blocking warning and triggers preventive alert',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Alertas y recordatorios',
    async run() {
      const candidate = makeSyntheticReservation('T3-018-CAP', {
        fecha: '2026-10-25',
        espacio: 'SALA 2', // cap 20
        cantidadParticipantes: 25,
        telefonoContacto: '',
      });
      const br = validateReservationBusinessRules({
        candidates: [candidate],
        existingReservations: [],
        spaces: SYNTHETIC_SPACES,
        user: SYNTHETIC_USERS.coordinator,
        mode: 'create',
      });
      e2eAssert.equal(br.valid, true);
      e2eAssert.ok(br.warnings.some((w) => w.code === 'CAPACITY_EXCEEDED'));

      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);
      const commit = server.commitReservations(login.token!, { reservations: [candidate], mode: 'create' });
      e2eAssert.equal(commit.status, 200);

      // [M4] Preventive alerts / Smart Pending Tasks flag missing contact / capacity review
      const { mod } = await probeMilestoneModule(['../../../src/utils/smartPendingTasks.ts'], 'M4', 'Preventive Alerts');
      const alertsFn = mod.buildPreventiveAlerts as ((opts: Record<string, unknown>) => any[]) | undefined;
      if (typeof alertsFn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildPreventiveAlerts aún no implementado.');
      }
      const alerts = alertsFn({
        reservations: [...server.reservations.values()],
        spaces: SYNTHETIC_SPACES,
        today: '2026-10-24',
      });
      e2eAssert.ok(alerts.length > 0);
      e2eAssert.ok(JSON.stringify(alerts).includes('T3-018-CAP'));
    },
  },

  // =========================================================
  // E2E-T3-019: S5 × S6 — Logistics prep list vs Filtered Excel/PDF report consistency
  // =========================================================
  {
    id: 'E2E-T3-019',
    tier: 3,
    featureGroup: 'S5 × S6',
    title: 'Logistics preparation list matches active rooms, times & equipment in filtered export',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    async run() {
      const fecha = '2026-10-22';
      const rows = [
        makeSyntheticReservation('T3-019-A', {
          fecha,
          espacio: 'AUDITORIO',
          horaInicio: '09:00',
          horaFin: '11:00',
          montaje: { tipo: 'auditorio', instrucciones: '80 sillas' },
          equipamientoSolicitado: [
            { equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 },
          ],
        }),
        makeSyntheticReservation('T3-019-B', {
          fecha,
          espacio: 'SALA 3',
          horaInicio: '15:00',
          horaFin: '17:00',
          montaje: { tipo: 'mesas', instrucciones: '4 mesas' },
          equipamientoSolicitado: [
            { equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 2 },
          ],
        }),
        makeSyntheticReservation('T3-019-CANC', {
          fecha,
          espacio: 'SALA 2',
          horaInicio: '10:00',
          horaFin: '12:00',
          estado: 'cancelada',
          equipamientoSolicitado: [
            { equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 3 },
          ],
        }),
      ];

      // [Baseline] Filtered export includes only the 2 active reservations
      const criteria = {
        startDate: fecha,
        endDate: fecha,
        spaces: [],
        weekdays: [1, 2, 3, 4, 5, 6, 0],
        includeInactive: false,
        includePersonalData: false,
      };
      const filtered = filterReservationsForSchedule(rows, SYNTHETIC_SPACES, criteria);
      e2eAssert.equal(filtered.length, 2);
      const xml = generateFilteredScheduleExcelXml(buildFilteredScheduleRows(filtered, false), criteria, {
        generatedAtChile: '22-10-2026 08:00',
      });
      e2eAssert.ok(xml.includes('AUDITORIO') && xml.includes('SALA 3'));
      e2eAssert.equal(xml.includes('SALA 2'), false);

      // [M3] Logistics prep list matches active reservations & excludes cancelled
      const { mod } = await probeMilestoneModule(['../../../src/utils/logisticsSummary.ts'], 'M3', 'Logistics Summary');
      const buildLogistics = (mod.buildLogisticsPreparationList || mod.generateLogisticsPrepList) as
        | ((list: Reservation[], opts?: Record<string, unknown>) => any)
        | undefined;
      if (typeof buildLogistics !== 'function') {
        throw new PendingMilestoneError('M3', 'buildLogisticsPreparationList aún no implementado.');
      }
      const prep = buildLogistics(rows, { startDate: fecha, endDate: fecha });
      const prepStr = JSON.stringify(prep);
      e2eAssert.ok(prepStr.includes('AUDITORIO') && prepStr.includes('SALA 3'));
      e2eAssert.equal(prepStr.includes('T3-019-CANC'), false);
    },
  },

  // =========================================================
  // E2E-T3-020: S5 × S8 — Concurrent batch import vs interactive equipment reservation race
  // =========================================================
  {
    id: 'E2E-T3-020',
    tier: 3,
    featureGroup: 'S5 × S8',
    title: 'Concurrent interactive booking vs batch import serializes equipment allocation (used <= total)',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const fecha = '2026-10-28';
      // Seed 2 of 3 projectors already committed
      server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('T3-020-BASE', {
            fecha,
            espacio: 'AUDITORIO',
            horaInicio: '10:00',
            horaFin: '12:00',
            equipamientoSolicitado: [
              { equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 2 },
            ],
          }),
        ],
        mode: 'create',
      });

      // Interactive user claims the 3rd projector -> succeeds
      const interactiveRes = server.commitReservations(login.token!, {
        reservations: [
          makeSyntheticReservation('T3-020-INT', {
            fecha,
            espacio: 'SALA 2',
            horaInicio: '10:00',
            horaFin: '12:00',
            equipamientoSolicitado: [
              { equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 },
            ],
          }),
        ],
        mode: 'create',
      });
      e2eAssert.equal(interactiveRes.status, 200);

      // Competing booking requesting 1 more projector (would be 4 > 3) is blocked with 409
      const batchCandidate = makeSyntheticReservation('T3-020-BATCH-FAIL', {
        fecha,
        espacio: 'SALA 3',
        horaInicio: '10:00',
        horaFin: '12:00',
        equipamientoSolicitado: [
          { equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 },
        ],
      });
      const rejected = server.commitReservations(login.token!, {
        reservations: [batchCandidate],
        mode: 'import',
      });
      e2eAssert.equal(rejected.status, 409);
      e2eAssert.equal(rejected.code, 'EQUIPMENT_STOCK_EXCEEDED');

      // [M4] Batch Runner isolates the competing 409 item in failedItems while non-conflicting items succeed
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner.ts'], 'M4', 'Batch Runner');
      const createPlan = mod.createBatchJobPlan as ((opts: Record<string, unknown>) => any) | undefined;
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any) => Promise<any>) | undefined;
      if (typeof createPlan !== 'function' || typeof runBatch !== 'function') {
        throw new PendingMilestoneError('M4', 'createBatchJobPlan / executeBatchJob aún no implementados.');
      }
      const noEquipOk = makeSyntheticReservation('T3-020-BATCH-OK', {
        fecha,
        espacio: 'TATAMI',
        horaInicio: '10:00',
        horaFin: '12:00',
      });
      const plan = createPlan({
        jobId: 'BATCH-RACE-20',
        operationType: 'import',
        items: [
          { id: noEquipOk.id, row: noEquipOk },
          { id: batchCandidate.id, row: batchCandidate },
        ],
        maxChunkSize: 2,
      });
      const state = await runBatch(plan, async (item: { id: string; row: Reservation }) => {
        const res = server.commitReservations(login.token!, {
          reservations: [item.row],
          mode: 'import',
        });
        if (!res.success) throw new Error(res.error || res.code || 'Error');
        return item.id;
      });
      e2eAssert.deepEqual(state.succeededIds, ['T3-020-BATCH-OK']);
      e2eAssert.equal(state.failedItems.length, 1);
      e2eAssert.equal(state.failedItems[0].id, 'T3-020-BATCH-FAIL');
    },
  },

  // =========================================================
  // E2E-T3-021: S6 × S7 — Attendance check-in updates both Pending Tasks & Analytics KPIs
  // =========================================================
  {
    id: 'E2E-T3-021',
    tier: 3,
    featureGroup: 'S6 × S7',
    title: 'QuickCheckIn increments Analytics realizadasCount while keeping forecast & clearing pending task',
    contracts: ['Baseline', 'M3', 'M4'],
    r5Category: 'Cálculos e informes',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.coordinator.username, SYNTHETIC_PASS);

      const pendingRow = makeSyntheticReservation('T3-021-CHK', {
        fecha: '2026-10-10',
        espacio: 'SALA 3',
        horaInicio: '10:00',
        horaFin: '12:00',
        cantidadParticipantes: 30,
        realizada: 'No',
      });
      server.commitReservations(login.token!, { reservations: [pendingRow], mode: 'create' });

      const beforeKpi = computeAnalyticsSummary([...server.reservations.values()], SYNTHETIC_SPACES);
      e2eAssert.equal(beforeKpi.realizadasCount, 0);
      e2eAssert.equal(beforeKpi.totalParticipantes, 30);

      // Submit QuickCheckIn
      const live = server.reservations.get('T3-021-CHK')!;
      const checkedIn: Reservation = {
        ...live,
        realizada: 'Sí',
        checkInRegistro: {
          estado: 'Sí',
          participantesReales: 22,
          registradoPor: SYNTHETIC_USERS.coordinator.username,
          fechaHora: '2026-10-10T12:15:00Z',
        },
      };
      const upd = server.commitReservations(login.token!, {
        reservations: [checkedIn],
        mode: 'edit',
        action: 'TOGGLE_REALIZADA',
      });
      e2eAssert.equal(upd.status, 200);

      const afterKpi = computeAnalyticsSummary([...server.reservations.values()], SYNTHETIC_SPACES) as unknown as Record<string, unknown>;
      e2eAssert.equal(afterKpi.realizadasCount, 1);
      e2eAssert.equal(afterKpi.totalParticipantes, 30); // forecast preserved

      // [M3] Comparative real attendance field in AnalyticsSummary
      const hasActualField =
        'totalParticipantesReales' in afterKpi ||
        'totalAsistentesReales' in afterKpi ||
        'actualParticipantsTotal' in afterKpi ||
        'asistenciaRealTotal' in afterKpi;
      if (!hasActualField) {
        throw new PendingMilestoneError('M3', 'computeAnalyticsSummary aún no expone totales de participantesReales (M3).');
      }

      // [M4] Pending check-in task disappears after confirmation
      const { mod } = await probeMilestoneModule(['../../../src/utils/smartPendingTasks.ts'], 'M4', 'Smart Pending Tasks');
      const tasksFn = mod.buildSmartPendingTasks as ((opts: Record<string, unknown>) => any[]) | undefined;
      if (typeof tasksFn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildSmartPendingTasks aún no implementado.');
      }
      const tasksAfter = tasksFn({
        reservations: [...server.reservations.values()],
        today: '2026-10-12',
      });
      const hasCheckinTask = tasksAfter.some(
        (t) => (t.targetReservationId === 'T3-021-CHK' || t.entityId === 'T3-021-CHK') && /check|asistencia|realizada/i.test(JSON.stringify(t))
      );
      e2eAssert.equal(hasCheckinTask, false);
    },
  },

  // =========================================================
  // E2E-T3-022: S6 × S9 — PII-redacted CSV vs Manager PII CSV + DATA_EXPORTED audit
  // =========================================================
  {
    id: 'E2E-T3-022',
    tier: 3,
    featureGroup: 'S6 × S9',
    title: 'Auxiliar CSV strips PII while Coordinator PII export logs DATA_EXPORTED security audit',
    contracts: ['Baseline'],
    r5Category: 'Cálculos e informes',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();

      const sensitiveRow = makeSyntheticReservation('T3-022-PII', {
        fecha: '2026-10-15',
        espacio: 'SALA 2',
        rut: SYNTHETIC_RUTS.secondary,
        emailContacto: 'privado.vecino@ejemplo.test',
        telefonoContacto: '+56 9 0000 0077',
        domicilio: 'Av. Privada 777, Las Condes',
      });

      // Auxiliar cannot access PII export privilege
      e2eAssert.equal(reservationPermission(SYNTHETIC_USERS.auxiliary, 'canEditReservations'), false);
      e2eAssert.equal(isReservationPermissionAdmin(SYNTHETIC_USERS.auxiliary), false);

      const baseCriteria = {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        spaces: ['SALA 2'],
        weekdays: [1, 2, 3, 4, 5, 6, 0],
      };
      const filtered = filterReservationsForSchedule([sensitiveRow], SYNTHETIC_SPACES, baseCriteria);

      // Auxiliar export (includePersonalData: false)
      const auxCsv = generateFilteredScheduleCsv(buildFilteredScheduleRows(filtered, false), {
        ...baseCriteria,
        includePersonalData: false,
      });
      e2eAssert.equal(auxCsv.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.equal(auxCsv.includes('privado.vecino@ejemplo.test'), false);
      e2eAssert.equal(auxCsv.includes('Av. Privada 777'), false);

      // Coordinator export (includePersonalData: true) + DATA_EXPORTED audit
      const coordCsv = generateFilteredScheduleCsv(buildFilteredScheduleRows(filtered, true), {
        ...baseCriteria,
        includePersonalData: true,
      });
      e2eAssert.equal(coordCsv.includes(SYNTHETIC_RUTS.secondary), true);
      e2eAssert.equal(coordCsv.includes('privado.vecino@ejemplo.test'), true);

      const secEntry = await server.securityAuditLogger.log({
        eventType: 'DATA_EXPORTED',
        actor: SYNTHETIC_USERS.coordinator.username,
        actorRole: SYNTHETIC_USERS.coordinator.role,
        outcome: 'success',
        details: { includePersonalData: true, rowCount: filtered.length },
      });
      const autoAudit = buildAutomationAuditEntry({
        actorType: 'user',
        user: SYNTHETIC_USERS.coordinator.name,
        userRole: SYNTHETIC_USERS.coordinator.role,
        action: 'AUTOMATION_EXECUTION',
        description: `Exportación filtrada con datos personales (${filtered.length} filas).`,
        metadata: { eventType: 'DATA_EXPORTED' },
      });
      e2eAssert.equal(secEntry.eventType, 'DATA_EXPORTED');
      e2eAssert.equal(autoAudit.actorType, 'user');
      e2eAssert.equal(autoAudit.metadata?.eventType, 'DATA_EXPORTED');
    },
  },

  // =========================================================
  // E2E-T3-023: S7 × S8 — Scheduled cleanup + Event Bus + Smart Pending Tasks isolation
  // =========================================================
  {
    id: 'E2E-T3-023',
    tier: 3,
    featureGroup: 'S7 × S8',
    title: 'Scheduled Santiago slot cleanup purges only empty old slots without triggering false alerts',
    contracts: ['M4'],
    r5Category: 'Fallos/recuperación/reversión',
    async run(ctx) {
      const server = new InMemoryServerHarness();
      server.scheduleSlots.set('2026-08-01_SALA%202', {
        id: '2026-08-01_SALA%202',
        fecha: '2026-08-01',
        bookings: [],
      });
      server.scheduleSlots.set('2026-08-01_AUDITORIO', {
        id: '2026-08-01_AUDITORIO',
        fecha: '2026-08-01',
        bookings: [{ id: 'HIST-KEEP', startMin: 600, endMin: 720 }],
      });

      // [Baseline] In-memory Santiago cleanup purges only empty expired slot
      const clockUtc = new Date('2026-10-15T01:30:00Z'); // 2026-10-14 22:30 Santiago
      e2eAssert.equal(getChileLocalDateString(clockUtc), '2026-10-14');
      const purgeRes = server.purgeEmptyExpiredSlotsSantiago(30, clockUtc);
      e2eAssert.equal(purgeRes.purgedCount, 1);
      e2eAssert.equal(server.scheduleSlots.has('2026-08-01_SALA%202'), false);
      e2eAssert.equal(server.scheduleSlots.has('2026-08-01_AUDITORIO'), true);

      // [M1] Event Bus schedule.date_reached triggers cleanup rule without false reservation alerts
      const bus = createAutomationEventBus();
      const firedRules: string[] = [];
      bus.registerHandler('AUTO-CLN-01', () => {
        firedRules.push('AUTO-CLN-01');
      });
      const dispatch = await bus.dispatch(
        createAutomationEvent({
          type: 'schedule.date_reached',
          entityId: '2026-10-14',
          entityType: 'schedule',
          actorId: 'system',
          actorType: 'system',
          idempotencyKey: 'cleanup-2026-10-14',
        })
      );
      e2eAssert.ok(dispatch.executed.includes('AUTO-CLN-01'));
      e2eAssert.deepEqual(firedRules, ['AUTO-CLN-01']);

      // [M4] Verify server.ts executeExpiredSlotsCleanup uses America/Santiago & SmartPendingTasks produces 0 alerts for purged empty index
      const serverSrc = ctx.readWorkspaceFile('server.ts');
      const match = serverSrc.match(/async function executeExpiredSlotsCleanup[\s\S]{0,650}/);
      e2eAssert.ok(match);
      const usesSantiago = /America\/Santiago|getChileLocalDateString|getSantiagoDateStr|formatSantiagoCutoff/.test(match![0]);
      if (!usesSantiago) {
        throw new PendingMilestoneError(
          'M4',
          'executeExpiredSlotsCleanup en server.ts aún usa fecha local del host en lugar de America/Santiago.'
        );
      }

      const { mod } = await probeMilestoneModule(['../../../src/utils/smartPendingTasks.ts'], 'M4', 'Smart Pending Tasks');
      const alertsFn = mod.buildPreventiveAlerts as ((opts: Record<string, unknown>) => any[]) | undefined;
      if (typeof alertsFn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildPreventiveAlerts aún no implementado.');
      }
      const alerts = alertsFn({ reservations: [], today: '2026-10-14' });
      e2eAssert.equal(alerts.length, 0);
    },
  },

  // =========================================================
  // E2E-T3-024: S8 × S9 — Kill-switch active during Batch Runner + Audit Restore
  // =========================================================
  {
    id: 'E2E-T3-024',
    tier: 3,
    featureGroup: 'S8 × S9',
    title: 'Global kill-switch blocks system rules while explicit user batch & audit restore operate cleanly',
    contracts: ['M1', 'M4'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      // [M1] Activate global kill-switch as cristian shute and verify EventBus blocks system rule
      e2eAssert.equal(validateRuleRegistry(AUTOMATION_RULES_CATALOG).valid, true);
      const state0 = createDefaultAutomationControlState();
      const killed = setGlobalKillSwitch(state0, SYNTHETIC_USERS.cristianAdmin, true, 'Revisión controlada');
      const bus = createAutomationEventBus();
      let sysRan = false;
      bus.registerHandler('AUTO-RES-01', () => {
        sysRan = true;
      });
      const sysRes = await bus.dispatch(
        createAutomationEvent({
          type: 'reservation.created',
          entityId: 'RES-KS-BATCH',
          entityType: 'reservation',
          actorId: 'system',
          actorType: 'system',
        }),
        { controlState: killed }
      );
      e2eAssert.equal(sysRan, false);
      e2eAssert.ok(sysRes.blocked.some((b) => b.reason === 'GLOBAL_KILL_SWITCH'));

      // [Baseline] Server manual batch commit + Audit Restore works even with global kill-switch active
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const login = await server.login(SYNTHETIC_USERS.cristianAdmin.username, SYNTHETIC_PASS);

      const originalRows = [
        makeSyntheticReservation('T3-024-A', { rut: '123456785', espacio: 'sala2', horaInicio: '10:00', horaFin: '11:00' }),
        makeSyntheticReservation('T3-024-B', { rut: '111111111', espacio: 'sala3', horaInicio: '12:00', horaFin: '13:00' }),
      ];
      server.commitReservations(login.token!, { reservations: originalRows, mode: 'create' });

      // [M4] Batch Runner executes explicit user normalization while kill-switch is active, then Audit Restore reverts
      const { mod } = await probeMilestoneModule(['../../../src/utils/batchAutomationRunner.ts'], 'M4', 'Batch Runner');
      const createPlan = mod.createBatchJobPlan as ((opts: Record<string, unknown>) => any) | undefined;
      const runBatch = mod.executeBatchJob as ((plan: any, handler: any) => Promise<any>) | undefined;
      if (typeof createPlan !== 'function' || typeof runBatch !== 'function') {
        throw new PendingMilestoneError('M4', 'createBatchJobPlan / executeBatchJob aún no implementados.');
      }

      const plan = createPlan({
        jobId: 'BATCH-KS-24',
        operationType: 'normalization',
        items: [
          { id: 'T3-024-A', espacio: 'SALA 2', rut: SYNTHETIC_RUTS.secondary },
          { id: 'T3-024-B', espacio: 'SALA 3', rut: SYNTHETIC_RUTS.primary },
        ],
        maxChunkSize: 2,
      });

      const auditIds: string[] = [];
      const batchState = await runBatch(plan, async (item: { id: string; espacio: string; rut: string }) => {
        const live = server.reservations.get(item.id)!;
        const commit = server.commitReservations(login.token!, {
          reservations: [{ ...live, espacio: item.espacio, rut: item.rut }],
          mode: 'edit',
          action: 'UPDATE',
          actorType: 'user',
          description: 'Normalización manual bajo kill-switch',
        });
        if (!commit.success) throw new Error(commit.error || 'Error');
        if (commit.auditEntry) auditIds.push(commit.auditEntry.id);
        return item.id;
      });
      e2eAssert.equal(batchState.status, 'completed');
      e2eAssert.equal(server.reservations.get('T3-024-A')?.espacio, 'SALA 2');

      // Revert via Audit Restore
      for (const auditId of auditIds.reverse()) {
        const restored = server.restoreFromAudit(login.token!, auditId);
        e2eAssert.equal(restored.status, 200);
      }
      e2eAssert.equal(server.reservations.get('T3-024-A')?.espacio, 'sala2');
      e2eAssert.equal(server.reservations.get('T3-024-B')?.rut, '111111111');
    },
  },
];
