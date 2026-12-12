import fs from 'node:fs';
import path from 'node:path';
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
  InMemoryServerHarness,
  withDisabledGeminiEnv,
} from '../harness/opaqueBoxHarness';
import type { DistributionRequest, Reservation, SpaceInfo } from '../../../src/types';
import { DEFAULT_LOAN_TYPES } from '../../../src/services/adminConfigService';
import {
  canRecordAttendance,
} from '../../../src/utils/businessRulesEngine';
import {
  formatCommitmentFolio,
  formatFechaConDiaEsp,
  isCommitmentLetterEligible,
} from '../../../src/utils/commitmentLetterPdf';
import { getChileLocalDateString } from '../../../src/utils/dateUtils';
import {
  buildFilteredScheduleRows,
  filterReservationsForSchedule,
  generateFilteredScheduleCsv,
  generateFilteredScheduleExcelXml,
} from '../../../src/utils/filteredScheduleExport';
import { getChileanHolidayInfo, isChileanHoliday } from '../../../src/utils/holidayUtils';
import { getDueReplacementReminders } from '../../../src/utils/replacementReminders';
import { redactRequestPersonalData } from '../../../src/utils/requestAiPrivacy';
import { computeAnalyticsSummary } from '../../../src/utils/reservationMetrics';
import { buildReplacementBatch } from '../../../src/utils/reservationReplacement';
import { computeRoomDayFreeSlots } from '../../../src/utils/spaceAvailability';
import { filterDatesToDispatchWeek, getSantiagoDateStr } from '../../../src/utils/activityDispatchSelection';
import { registerScheduledCheck, scheduledRetryGate, singleFlight } from '../../../server/scheduledDispatch';
import { isPurgeableScheduleSlot } from '../../../server/scheduleSlotCleanup';
import { buildAutomationAuditEntry } from '../../../server/automationAudit';

const TEST_PASS = 'ClaveSinteticaSegura#2026';

export const TIER4_SCENARIOS: E2EScenario[] = [
  // =========================================================
  // E2E-T4-001: Lunes Operativo de Recepción
  // =========================================================
  {
    id: 'E2E-T4-001',
    tier: 4,
    featureGroup: 'F05, F06, F10, F14',
    title: 'Lunes Operativo de Recepción: Solicitud WhatsApp sin Gemini, Reuso/Contradicción y Carta de Compromiso',
    contracts: ['Baseline', 'M2', 'M3'],
    r5Category: 'Tareas rutinarias',
    async run(ctx) {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const recepLogin = await server.login(SYNTHETIC_USERS.reception.username, TEST_PASS);
      e2eAssert.equal(recepLogin.status, 200);

      // Seed historical applicant record for RUT 12.345.678-5 + 1 existing birthday on 2026-10-24
      const historical = makeSyntheticReservation('T401-HIST', {
        fecha: '2026-09-12',
        espacio: 'SALA 3',
        responsable: 'Camila Rojas Sintética',
        rut: SYNTHETIC_RUTS.secondary,
        telefonoContacto: '+56 9 0000 0002',
        emailContacto: 'camila.historica@ejemplo.test',
        domicilio: 'Av. Colón 200, Las Condes',
      });
      const existingBirthday = makeSyntheticReservation('T401-BD1', {
        fecha: '2026-10-24',
        espacio: 'SALA 3',
        horaInicio: '10:00',
        horaFin: '12:00',
        tipoActividad: 'CUMPLEAÑOS',
        responsable: 'Vecino Previo',
        rut: SYNTHETIC_RUTS.primary,
      });
      server.commitReservations(recepLogin.token!, {
        reservations: [historical, existingBirthday],
        mode: 'create',
      });

      // Step 1: WhatsApp text paste -> PII redaction & deterministic local parser fallback (no Gemini)
      const whatsappText =
        `Hola! Necesito reservar SALA 2 el 2026-10-24 de 15:00 a 17:00 para el Cumpleaños de Mateo Silva, 9 años. ` +
        `Soy Camila Rojas, RUT ${SYNTHETIC_RUTS.secondary}, fono +56 9 8765 4321, correo camila.nueva@ejemplo.test`;

      const redacted = redactRequestPersonalData(whatsappText);
      e2eAssert.equal(redacted.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.equal(redacted.includes('Mateo Silva'), false);
      e2eAssert.equal(redacted.includes('9 años'), false);
      e2eAssert.equal(redacted.includes('camila.nueva@ejemplo.test'), false);

      const parsed = await withDisabledGeminiEnv(async () => {
        const parserMod = await importExternalAware('../../../src/utils/requestTextParser');
        const parseFn = parserMod.parseReservationRequestText as (text: string, opts?: unknown) => {
          espacio: string;
          fecha: string;
          horaInicio: string;
          horaFin: string;
          tipoActividad: string;
          requiereCartaCompromiso: boolean;
        };
        return parseFn(whatsappText, {
          defaultDate: '2026-10-24',
          referenceDate: '2026-10-19',
          availableSpaces: SYNTHETIC_SPACES,
        });
      });

      e2eAssert.equal(parsed.espacio, 'SALA 2');
      e2eAssert.equal(parsed.fecha, '2026-10-24');
      e2eAssert.equal(parsed.horaInicio, '15:00');
      e2eAssert.equal(parsed.horaFin, '17:00');

      // Step 2: [M2] LoanType default duration + RUT lookup + contradiction review alert
      const celebLoan = DEFAULT_LOAN_TYPES.find((lt) => lt.id === 'EVENTO_CELEBRACION');
      e2eAssert.equal(celebLoan?.defaultDurationMinutes, 240);

      const smartMod = await probeMilestoneModule(
        [
          '../../../src/utils/smartAutofill.ts',
          '../../../src/utils/applicantAutofill.ts',
          '../../../src/utils/reservationSmartContext.ts',
        ],
        'M2',
        'Smart Autofill & Contradiction Detection'
      );
      const durationFn = (smartMod.mod.computeSuggestedEndTime || smartMod.mod.applyLoanTypeDefaultDuration) as
        | ((start: string, min: number) => string)
        | undefined;
      const lookupFn = smartMod.mod.lookupApplicantByRut as
        | ((rut: string, history: Reservation[]) => Partial<Reservation> | null | undefined)
        | undefined;
      const contradictionFn = (smartMod.mod.detectApplicantContradictions ||
        smartMod.mod.compareApplicantWithHistory ||
        smartMod.mod.evaluateApplicantContradictions) as
        | ((incoming: Partial<Reservation>, history: Reservation[]) => { hasContradictions?: boolean; contradictions?: unknown[] })
        | undefined;

      if (typeof durationFn !== 'function' || typeof lookupFn !== 'function' || typeof contradictionFn !== 'function') {
        throw new PendingMilestoneError(
          'M2',
          'Smart Autofill requiere computeSuggestedEndTime, lookupApplicantByRut y detector de contradicciones.'
        );
      }

      e2eAssert.equal(durationFn('15:00', 120), '17:00');
      const matched = lookupFn('123456785', [...server.reservations.values()]);
      e2eAssert.equal(matched?.telefonoContacto, '+56 9 0000 0002');
      const contradictionCheck = contradictionFn(
        {
          rut: SYNTHETIC_RUTS.secondary,
          telefonoContacto: '+56 9 8765 4321',
          emailContacto: 'camila.nueva@ejemplo.test',
        },
        [...server.reservations.values()]
      );
      const hasContradictions =
        Boolean(contradictionCheck?.hasContradictions) ||
        (Array.isArray(contradictionCheck?.contradictions) && contradictionCheck.contradictions.length > 0);
      e2eAssert.equal(hasContradictions, true, 'Debe alertar contradicción entre teléfono/correo histórico y nuevo.');
      // Historical record was not silently overwritten
      e2eAssert.equal(server.reservations.get('T401-HIST')?.telefonoContacto, '+56 9 0000 0002');

      // Step 3: Reception confirms updated phone, checks birthday quota (2/2 ok, 3/2 blocked), commits
      const newBirthday = makeSyntheticReservation('T401-BD2', {
        fecha: '2026-10-24',
        espacio: parsed.espacio,
        horaInicio: parsed.horaInicio,
        horaFin: parsed.horaFin,
        tipoActividad: 'CUMPLEAÑOS',
        tipoPrestamo: celebLoan?.name,
        responsable: 'Camila Rojas Sintética',
        rut: SYNTHETIC_RUTS.secondary,
        telefonoContacto: '+56 9 8765 4321',
        emailContacto: 'camila.nueva@ejemplo.test',
        cantidadParticipantes: 18,
      });
      const commitRes = server.commitReservations(recepLogin.token!, {
        operationId: 'op-t4-001-bd2',
        reservations: [newBirthday],
        mode: 'create',
      });
      e2eAssert.equal(commitRes.status, 200);
      e2eAssert.equal(commitRes.auditEntry?.actorType, 'user');

      // 3rd distinct birthday on same date must be rejected (409)
      const thirdBirthday = makeSyntheticReservation('T401-BD3', {
        fecha: '2026-10-24',
        espacio: 'SALA 4',
        horaInicio: '10:00',
        horaFin: '12:00',
        tipoActividad: 'CUMPLEAÑOS',
        rut: SYNTHETIC_RUTS.tertiary,
      });
      const rejectedBd = server.commitReservations(recepLogin.token!, {
        reservations: [thirdBirthday],
        mode: 'create',
      });
      e2eAssert.equal(rejectedBd.status, 409);

      // Step 4: Commitment letter eligibility, folio, Spanish weekday & [M3] guarded preview
      const savedBd = commitRes.saved![0];
      e2eAssert.equal(isCommitmentLetterEligible(savedBd.tipoActividad), true);
      e2eAssert.equal(formatCommitmentFolio(savedBd.id, savedBd.fecha), 'CC-2026-401BD2');
      e2eAssert.match(formatFechaConDiaEsp(savedBd.fecha).toLowerCase(), /sábado 24 de octubre de 2026/);

      const docMod = await probeMilestoneModule(
        ['../../../src/utils/documentTemplates.ts'],
        'M3',
        'Document Templates'
      );
      const renderFn = docMod.mod.renderDocumentTemplatePreview as
        | ((templateId: string, r: Reservation) => { requiresHumanReview: boolean; hasInstitutionalSignature: boolean; content?: string })
        | undefined;
      if (typeof renderFn !== 'function') {
        throw new PendingMilestoneError('M3', 'renderDocumentTemplatePreview aún no implementado.');
      }
      const preview = renderFn('CARTA_COMPROMISO', savedBd);
      e2eAssert.equal(preview.requiresHumanReview, true);
      e2eAssert.equal(preview.hasInstitutionalSignature, false);

      const tmpDir = ctx.createTempDir('t4-001-');
      const draftPath = path.join(tmpDir, 'carta-borrador.txt');
      fs.writeFileSync(draftPath, preview.content || formatCommitmentFolio(savedBd.id, savedBd.fecha), 'utf8');
      e2eAssert.equal(fs.existsSync(draftPath), true);
    },
  },

  // =========================================================
  // E2E-T4-002: Importación Anual de Talleres CCD y Sincronización de Recursos
  // =========================================================
  {
    id: 'E2E-T4-002',
    tier: 4,
    featureGroup: 'F06, F07, F08',
    title: 'Importación Anual de Talleres CCD, Feriados Chilenos, Conflicto en Sala y Re-importación Sin Duplicados',
    contracts: ['Baseline', 'M2'],
    r5Category: 'Actividades recurrentes',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, TEST_PASS);
      e2eAssert.equal(coordLogin.status, 200);

      // Seed existing blocking booking in SALA 3 on Monday 2027-03-08 16:00-17:30
      const blocker = makeSyntheticReservation('T402-BLOCK', {
        fecha: '2027-03-08',
        espacio: 'SALA 3',
        horaInicio: '16:00',
        horaFin: '17:30',
        descripcion: 'Asamblea previa en SALA 3',
      });
      e2eAssert.equal(
        server.commitReservations(coordLogin.token!, { reservations: [blocker], mode: 'create' }).status,
        200
      );

      const wi = await importExternalAware('../../../src/utils/workshopImport');
      const parseWorkshopRows = wi.parseWorkshopRows as (data: unknown[][]) => Array<{ row: number; name: string }>;
      const buildWorkshopImport = wi.buildWorkshopImport as (
        rows: unknown[],
        assignments: Record<number, string>,
        spaces: SpaceInfo[],
        existing: Reservation[],
        drafts?: Record<number, Reservation[]>,
        act?: Record<number, string>,
        period?: { start: string; end: string }
      ) => Promise<{
        reservations: Reservation[];
        omittedHolidays: Array<{ date: string; name: string; sessions: number }>;
        duplicates: number;
        total: number;
      }>;

      const sheet: unknown[][] = [
        ['NOMBRE TALLER', 'PROFESOR', 'HORARIO 1'],
        ['Taller Cerámica Vecinal', 'Docente Uno', 'LUN 16:00-17:30'],
        ['Taller Coro Municipal', 'Docente Dos', 'MAR 10:00-11:30'],
        ['Taller Yoga Suave', 'Docente Tres', 'MIE 09:00-10:30'],
        ['Taller Dibujo Juvenil', 'Docente Cuatro', 'JUE 15:00-16:30'],
        ['Taller Danza Folklórica', 'Docente Cinco', 'VIE 10:00-11:30'],
        ['Taller Ajedrez Barrial', 'Docente Seis', 'SAB 11:00-12:30'],
      ];
      const rows = parseWorkshopRows(sheet);
      e2eAssert.equal(rows.length, 6);

      const period = { start: '2027-03-01', end: '2027-11-30' };
      const initialAssignments: Record<number, string> = {
        2: 'SALA 3', // collides with T402-BLOCK on 2027-03-08
        3: 'SALA 2',
        4: 'TATAMI',
        5: 'SALA 4',
        6: 'SALA DE ESPEJOS',
        7: 'BIBLIOTECA',
      };

      const previewConflict = await buildWorkshopImport(rows, initialAssignments, SYNTHETIC_SPACES, [], {}, {}, period);
      // Verify Chilean holidays in 2027 (e.g., 2027-05-21 Viernes, 2027-09-18 Sábado, 2027-11-01 Lunes) omitted
      const omittedDates = previewConflict.omittedHolidays.map((h) => h.date);
      e2eAssert.ok(omittedDates.includes('2027-05-21'), 'Debe omitir 21 de mayo');
      e2eAssert.ok(omittedDates.includes('2027-09-18'), 'Debe omitir 18 de septiembre');
      e2eAssert.ok(omittedDates.includes('2027-11-01'), 'Debe omitir 1 de noviembre');

      // Collision blocks commit
      const blockedCommit = server.commitReservations(coordLogin.token!, {
        reservations: previewConflict.reservations,
        mode: 'import',
      });
      e2eAssert.equal(blockedCommit.status, 409);

      // [M2] Unified Recurrence Impact Preview before commit
      const previewMod = await probeMilestoneModule(
        ['../../../src/utils/recurrenceImpactPreview.ts'],
        'M2',
        'Recurrence Impact Preview'
      );
      const previewFn = previewMod.mod.buildRecurrenceImpactPreview as typeof import('../../../src/utils/recurrenceImpactPreview').buildRecurrenceImpactPreview | undefined;
      if (typeof previewFn !== 'function') {
        throw new PendingMilestoneError('M2', 'buildRecurrenceImpactPreview no implementado.');
      }

      // Reassign conflicting workshop from SALA 3 -> SALA 6 and attach 2 portable speakers (stock: 3)
      const resolvedAssignments: Record<number, string> = {
        ...initialAssignments,
        2: 'SALA 6',
      };
      const cleanPreview = await buildWorkshopImport(rows, resolvedAssignments, SYNTHETIC_SPACES, [], {}, {}, period);
      const withResources = cleanPreview.reservations.map((r) =>
        r.espacio === 'SALA 6'
          ? {
              ...r,
              equipamientoSolicitado: [{ equipmentId: 'EQ_PARLANTE_PORTATIL', equipmentName: 'Parlante Portátil', quantity: 2 }],
            }
          : r
      );

      const impact = previewFn({
        scope: 'series',
        operation: 'workshop_import',
        candidateSlots: withResources,
        allReservations: [],
        todayStr: '2027-03-01',
      });
      e2eAssert.ok(impact.affectedDates.length > 0);

      // Commit cleanly in chunked batches <= 450 writes and confirm chunked >16KB audit manifest
      const chunkSize = 120;
      let totalAuditParts = 0;
      for (let i = 0; i < withResources.length; i += chunkSize) {
        const chunk = withResources.slice(i, i + chunkSize);
        const res = server.commitReservations(coordLogin.token!, {
          operationId: `op-t4-002-chunk-${i}`,
          reservations: chunk,
          mode: 'import',
          action: 'BULK_IMPORT',
        });
        e2eAssert.equal(res.status, 200);
        totalAuditParts += res.auditPartsCount || 0;
      }
      e2eAssert.ok(totalAuditParts > 0, 'Importación anual masiva >16KB debe generar partes de auditoría reconstruibles.');

      // Cancel 1 June session, then re-import exact same file -> 0 duplicates & cancelled session remains cancelled
      const juneSession = [...server.reservations.values()].find(
        (r) => r.espacio === 'SALA 6' && r.fecha.startsWith('2027-06-')
      );
      e2eAssert.ok(juneSession);
      const cancelRes = server.commitReservations(coordLogin.token!, {
        reservations: [{ ...juneSession!, estado: 'cancelada' }],
        mode: 'edit',
      });
      e2eAssert.equal(cancelRes.status, 200);

      const reimport = await buildWorkshopImport(
        rows,
        resolvedAssignments,
        SYNTHETIC_SPACES,
        [...server.reservations.values()],
        {},
        {},
        period
      );
      e2eAssert.equal(reimport.reservations.length, 0);
      e2eAssert.equal(reimport.duplicates, withResources.length);
      e2eAssert.equal(server.reservations.get(juneSession!.id)?.estado, 'cancelada');
    },
  },

  // =========================================================
  // E2E-T4-003: Jornada Crítica de Distribución de Salas, Activación Temporal y Logística
  // =========================================================
  {
    id: 'E2E-T4-003',
    tier: 4,
    featureGroup: 'F06, F08, F09, F11, F14',
    title: 'Jornada Crítica: Planificación de 8 Actividades, Activación de Sala Inactiva, Logística y Check-In Real',
    contracts: ['Baseline', 'M3', 'M4'],
    r5Category: 'Asignación de recursos',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();

      // Add inactive large hall to synthetic server and snapshot
      const tempHall: SpaceInfo = {
        id: 'SALON_EVENTOS_TEMP',
        name: 'SALON EVENTOS TEMP',
        capacity: 80,
        category: 'Eventos',
        iconName: 'Building2',
        color: '#9333ea',
        description: 'Salón temporal inactivo para contingencia de aforo.',
        activo: false,
      };
      server.spaces.push(tempHall);

      const adminLogin = await server.login(SYNTHETIC_USERS.cristianAdmin.username, TEST_PASS);
      const recepLogin = await server.login(SYNTHETIC_USERS.reception.username, TEST_PASS);
      const targetDate = '2026-10-29';

      // Occupy all active rooms with capacity >= 60 between 10:00 and 12:00 so inactive hall must be recommended
      const existingLargeBookings = ['AUDITORIO', 'MULTICANCHA', 'GIMNASIO', 'SALA 6', 'PATIO EXTERIOR'].map((space, idx) =>
        makeSyntheticReservation(`T403-OCC-${idx}`, {
          fecha: targetDate,
          espacio: space,
          horaInicio: '10:00',
          horaFin: '12:00',
          descripcion: `Evento base ${space}`,
        })
      );
      e2eAssert.equal(
        server.commitReservations(adminLogin.token!, { reservations: existingLargeBookings, mode: 'create' }).status,
        200
      );

      const rd = await importExternalAware('../../../src/utils/roomDistribution');
      const analyze = rd.analyzeRoomDistribution as (
        requests: readonly DistributionRequest[],
        snapshot: unknown
      ) => {
        proposals: Array<{ requestId: string; reservation: Reservation; requiresActivation?: boolean }>;
        activationRecommendations: Array<{ spaceId: string; name: string; requestIds: string[] }>;
        unresolved: Array<{ requestId: string; reason: string }>;
      };
      const newReq = rd.newDistributionRequest as (id: string) => DistributionRequest;

      const requests: DistributionRequest[] = [
        {
          ...newReq('DIST-1'),
          descripcion: 'Taller masivo adulto mayor',
          responsable: 'Coord. Adulto Mayor',
          cantidadParticipantes: 65,
          fixedTime: true,
          startTime: '10:00',
          endTime: '12:00',
          equipment: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 }],
        },
        {
          ...newReq('DIST-2'),
          descripcion: 'Charla vecinal mañana',
          responsable: 'Relator A',
          cantidadParticipantes: 25,
          fixedTime: true,
          startTime: '10:00',
          endTime: '12:00',
          equipment: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 }],
        },
        {
          ...newReq('DIST-3'),
          descripcion: 'Capacitación digital',
          responsable: 'Relator B',
          cantidadParticipantes: 18,
          fixedTime: true,
          startTime: '10:00',
          endTime: '12:00',
          equipment: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 }],
        },
        { ...newReq('DIST-4'), descripcion: 'Taller tejido', responsable: 'Monitor 4', cantidadParticipantes: 15, fixedTime: false, durationMinutes: 60, startTime: '09:00', endTime: '13:00' },
        { ...newReq('DIST-5'), descripcion: 'Reunión comité', responsable: 'Monitor 5', cantidadParticipantes: 12, fixedTime: false, durationMinutes: 60, startTime: '13:00', endTime: '17:00' },
        { ...newReq('DIST-6'), descripcion: 'Ensayo canto', responsable: 'Monitor 6', cantidadParticipantes: 15, fixedTime: false, durationMinutes: 60, startTime: '14:00', endTime: '18:00' },
        { ...newReq('DIST-7'), descripcion: 'Lectura barrial', responsable: 'Monitor 7', cantidadParticipantes: 14, fixedTime: false, durationMinutes: 60, startTime: '15:00', endTime: '19:00' },
        { ...newReq('DIST-8'), descripcion: 'Atención social', responsable: 'Monitor 8', cantidadParticipantes: 6, fixedTime: false, durationMinutes: 60, startTime: '09:00', endTime: '12:00' },
      ];

      const distResult = analyze(requests, {
        fecha: targetDate,
        spaces: server.spaces,
        reservations: [...server.reservations.values()],
        blocks: [],
        equipment: cloneSyntheticEquipment(),
      });

      e2eAssert.equal(distResult.proposals.length, 8);
      e2eAssert.equal(distResult.unresolved.length, 0);
      e2eAssert.ok(
        distResult.activationRecommendations.some((a) => a.spaceId === 'SALON_EVENTOS_TEMP'),
        'Debe recomendar activar la sala temporal para cubrir el taller de 65 personas.'
      );

      const plannedReservations = distResult.proposals.map((p, idx) => ({
        ...p.reservation,
        id: `T403-PLAN-${idx + 1}`,
        montaje: p.reservation.montaje || { tipo: 'mesas' as const, instrucciones: 'Disposición estándar' },
      }));

      // Non-Manager cannot activate inactive space
      const blockedRecep = server.commitReservations(recepLogin.token!, {
        reservations: plannedReservations,
        mode: 'create',
        activateSpaceIds: ['SALON_EVENTOS_TEMP'],
      });
      e2eAssert.equal(blockedRecep.status, 403);

      // Admin confirms activation + commits all 8 reservations + equipment in 1 atomic transaction
      const atomicSave = server.commitReservations(adminLogin.token!, {
        operationId: 'op-t4-003-dist',
        reservations: plannedReservations,
        mode: 'create',
        activateSpaceIds: ['SALON_EVENTOS_TEMP'],
      });
      e2eAssert.equal(atomicSave.status, 200);
      e2eAssert.equal(server.spaces.find((s) => s.id === 'SALON_EVENTOS_TEMP')?.activo, true);

      // [M3] Daily Logistics Prep List summarizes montaje and 3 simultaneous projectors
      const logMod = await probeMilestoneModule(
        ['../../../src/utils/logisticsSummary.ts'],
        'M3',
        'Logistics Summary'
      );
      const buildLogistics = (logMod.mod.buildLogisticsPreparationList || logMod.mod.generateLogisticsPrepList) as
        | ((rows: Reservation[]) => unknown)
        | undefined;
      if (typeof buildLogistics !== 'function') {
        throw new PendingMilestoneError('M3', 'buildLogisticsPreparationList no implementado.');
      }
      const logisticsList = buildLogistics([...server.reservations.values()].filter((r) => r.fecha === targetDate));
      e2eAssert.ok(logisticsList);

      // Record real Check-In attendance (58 actual vs 65 forecast) and verify M3 KPI + M4 task clearing
      const tall65 = server.reservations.get('T403-PLAN-1')!;
      e2eAssert.equal(canRecordAttendance(tall65).allowed, true);
      const checkedIn: Reservation = {
        ...tall65,
        realizada: 'Sí',
        checkInRegistro: {
          estado: 'Sí',
          participantesReales: 58,
          registradoPor: SYNTHETIC_USERS.auxiliary.username,
          fechaHora: `${targetDate}T12:15:00Z`,
        },
      };
      const chkCommit = server.commitReservations(adminLogin.token!, {
        reservations: [checkedIn],
        mode: 'edit',
        action: 'TOGGLE_REALIZADA',
      });
      e2eAssert.equal(chkCommit.status, 200);
      e2eAssert.equal(server.reservations.get('T403-PLAN-1')?.cantidadParticipantes, 65);
      e2eAssert.equal(server.reservations.get('T403-PLAN-1')?.checkInRegistro?.participantesReales, 58);

      const analytics = computeAnalyticsSummary([...server.reservations.values()], server.spaces) as unknown as Record<string, unknown>;
      const hasActualField =
        'totalParticipantesReales' in analytics ||
        'totalAsistentesReales' in analytics ||
        'actualParticipantsTotal' in analytics ||
        'asistenciaRealTotal' in analytics;
      if (!hasActualField) {
        throw new PendingMilestoneError('M3', 'computeAnalyticsSummary no expone aún asistencia real vs previsión.');
      }

      const tasksMod = await probeMilestoneModule(
        ['../../../src/utils/smartPendingTasks.ts'],
        'M4',
        'Smart Pending Tasks'
      );
      const buildTasks = tasksMod.mod.buildSmartPendingTasks as ((opts: unknown) => unknown[]) | undefined;
      if (typeof buildTasks !== 'function') {
        throw new PendingMilestoneError('M4', 'buildSmartPendingTasks no implementado.');
      }
      const tasks = buildTasks({ reservations: [...server.reservations.values()], today: targetDate });
      e2eAssert.ok(Array.isArray(tasks));
    },
  },

  // =========================================================
  // E2E-T4-004: Cancelación de Último Minuto, Liberación Reactiva y Reemplazo con Recordatorio
  // =========================================================
  {
    id: 'E2E-T4-004',
    tier: 4,
    featureGroup: 'F03, F06, F07, F08, F11',
    title: 'Cancelación de Último Minuto: Bus Idempotente, Liberación Reactiva, Guardia Física y Recordatorio de Reemplazo',
    contracts: ['M1', 'M2', 'M3', 'M4'],
    r5Category: 'Reservas y disponibilidad',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, TEST_PASS);

      const audBooking = makeSyntheticReservation('T404-AUD', {
        fecha: '2026-10-22',
        espacio: 'AUDITORIO',
        horaInicio: '18:00',
        horaFin: '20:00',
        equipamientoSolicitado: [{ equipmentId: 'EQ_MICRO_INALAMBRICO', equipmentName: 'Micrófono Inalámbrico', quantity: 2 }],
      });
      const series = makeSyntheticSeries('T404-SER', ['2026-10-21', '2026-10-24', '2026-10-28', '2026-11-04'], {
        espacio: 'SALA 2',
        horaInicio: '15:00',
        horaFin: '17:00',
      });
      e2eAssert.equal(
        server.commitReservations(coordLogin.token!, { reservations: [audBooking, ...series], mode: 'create' }).status,
        200
      );

      // Step 1: Cancel AUDITORIO booking & dispatch idempotent Event Bus twice
      const cancelledAud: Reservation = { ...server.reservations.get('T404-AUD')!, estado: 'cancelada' };
      e2eAssert.equal(
        server.commitReservations(coordLogin.token!, { reservations: [cancelledAud], mode: 'edit' }).status,
        200
      );

      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus.ts'], 'M1', 'Automation Event Bus');
      const bus = new (busMod.mod.AutomationEventBus as new () => {
        registerHandler: (ruleId: string, fn: (e: unknown) => unknown) => void;
        dispatch: (e: unknown, opts?: unknown) => Promise<{ executed: string[]; deduplicated: boolean }>;
      })();
      let liberationRuns = 0;
      bus.registerHandler('AUTO-ESP-02', () => {
        liberationRuns++;
      });
      const cancelEvt = (busMod.mod.createAutomationEvent as (p: unknown) => unknown)({
        type: 'reservation.cancelled',
        entityId: cancelledAud.id,
        entityType: 'reservation',
        actorId: SYNTHETIC_USERS.coordinator.username,
        actorType: 'user',
        idempotencyKey: 'cancel-t404-aud-v1',
      });
      const d1 = await bus.dispatch(cancelEvt, { actor: SYNTHETIC_USERS.coordinator });
      const d2 = await bus.dispatch(cancelEvt, { actor: SYNTHETIC_USERS.coordinator });
      e2eAssert.equal(liberationRuns, 1);
      e2eAssert.equal(d1.deduplicated, false);
      e2eAssert.equal(d2.deduplicated, true);

      // Baseline free slot check + [M2] reactive slot liberation
      const freeAfter = computeRoomDayFreeSlots('AUDITORIO', '2026-10-22', [...server.reservations.values()]);
      e2eAssert.equal(freeAfter.occupiedMinutes, 0);

      const slotMod = await probeMilestoneModule(
        [
          '../../../src/utils/slotLiberation.ts',
          '../../../src/utils/availabilityIndex.ts',
        ],
        'M2',
        'Reactive Slot Liberation'
      );
      const reactiveFn = (slotMod.mod.buildPostCancellationSlotAlternatives || slotMod.mod.handleReactiveSlotLiberation) as
        | ((cancelled: Reservation, waiting: Reservation[]) => unknown)
        | undefined;
      if (typeof reactiveFn !== 'function') {
        throw new PendingMilestoneError('M2', 'Liberación reactiva de franja tras cancelación (M2) aún no implementada.');
      }
      e2eAssert.ok(reactiveFn(cancelledAud, []));

      // [M3] Physical return confirmation guard for the 2 wireless microphones
      const logMod = await probeMilestoneModule(
        ['../../../src/utils/logisticsSummary.ts'],
        'M3',
        'Physical Return Guard'
      );
      const returnGuardFn = (logMod.mod.requiresPhysicalReturnConfirmation || logMod.mod.evaluateEquipmentReturnGuard) as
        | ((r: Reservation) => unknown)
        | undefined;
      if (typeof returnGuardFn !== 'function') {
        throw new PendingMilestoneError('M3', 'Guardia de confirmación física de equipos no implementado.');
      }
      e2eAssert.ok(returnGuardFn(cancelledAud));

      // Step 3: Series exception replacement with diasAvisoReemplazo: 3 + [M4] preventive alerts
      const origTarget = server.reservations.get('T404-SER_2')!;
      const repDraft = makeSyntheticReservation('T404-REP-2', {
        fecha: origTarget.fecha,
        espacio: origTarget.espacio,
        horaInicio: origTarget.horaInicio,
        horaFin: origTarget.horaFin,
        descripcion: 'Sesión excepcional con relator invitado',
      });
      const repBatch = buildReplacementBatch(origTarget, repDraft, 'T404-REP-2', 'Licencia docente', 3);
      e2eAssert.equal(
        server.commitReservations(coordLogin.token!, { reservations: repBatch.updatedReservations, mode: 'edit' }).status,
        200
      );

      const due = getDueReplacementReminders([...server.reservations.values()], '2026-10-22');
      e2eAssert.equal(due.length, 1);
      e2eAssert.equal(due[0].id, 'T404-REP-2');

      const tasksMod = await probeMilestoneModule(
        ['../../../src/utils/smartPendingTasks.ts'],
        'M4',
        'Preventive Alerts'
      );
      const alertsFn = tasksMod.mod.buildPreventiveAlerts as ((opts: unknown) => unknown[]) | undefined;
      if (typeof alertsFn !== 'function') {
        throw new PendingMilestoneError('M4', 'buildPreventiveAlerts no implementado.');
      }
      const alerts = alertsFn({ reservations: [...server.reservations.values()], today: '2026-10-22' });
      e2eAssert.ok(Array.isArray(alerts) && alerts.length > 0);
    },
  },

  // =========================================================
  // E2E-T4-005: Actividad Municipal con Tortas, Horario Nocturno y Feriado Nacional
  // =========================================================
  {
    id: 'E2E-T4-005',
    tier: 4,
    featureGroup: 'F04, F06, F08, F14',
    title: 'Actividad Municipal en Feriado Nacional (2026-12-08), Horario Nocturno (21:00–01:00), Tortas y Cruce Día 2',
    contracts: ['Baseline'],
    r5Category: 'Inscripciones y cupos',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const recepLogin = await server.login(SYNTHETIC_USERS.reception.username, TEST_PASS);
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, TEST_PASS);

      e2eAssert.equal(isChileanHoliday('2026-12-08'), true);
      e2eAssert.ok(getChileanHolidayInfo('2026-12-08')?.name);

      const galaMunicipal = makeSyntheticReservation('T405-GALA', {
        fecha: '2026-12-08',
        espacio: 'AUDITORIO',
        horaInicio: '21:00',
        horaFin: '01:00',
        terminaDiaSiguiente: true,
        tipoActividad: 'ACTIVIDAD MUNICIPAL',
        cantidadTortas: 4,
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 2 }],
      });

      // Step 1: Reception blocked on holiday + extended hours (both without flag -> 400 and forged flag -> 403)
      const recepNoAuth = server.commitReservations(recepLogin.token!, {
        reservations: [galaMunicipal],
        mode: 'create',
      });
      e2eAssert.equal(recepNoAuth.status, 400);
      e2eAssert.equal(server.cakeStock.available, 15);

      const recepForged = server.commitReservations(recepLogin.token!, {
        reservations: [{ ...galaMunicipal, horarioExtendidoAutorizado: true }],
        mode: 'create',
      });
      e2eAssert.equal(recepForged.status, 403);
      e2eAssert.equal(server.cakeStock.available, 15);

      // Step 2: Coordinator authorizes holiday & overnight extension -> succeeds, cakes 15 -> 11, mail outbox queued
      const coordSave = server.commitReservations(coordLogin.token!, {
        reservations: [galaMunicipal],
        mode: 'create',
        allowHolidayOverride: true,
        allowExtensionOverride: true,
      });
      e2eAssert.equal(coordSave.status, 200);
      e2eAssert.equal(coordSave.cakeAvailable, 11);
      e2eAssert.equal(server.cakeMailOutbox.length, 1);
      e2eAssert.equal(server.cakeMailOutbox[0].cantidadTortas, 4);
      e2eAssert.equal(coordSave.auditEntry?.actorType, 'user');

      // Step 3: Next-day early morning 2026-12-09 00:30-02:00 collides on AUDITORIO & shared projector stock
      const day2SameRoom = makeSyntheticReservation('T405-D2-ROOM', {
        fecha: '2026-12-09',
        espacio: 'AUDITORIO',
        horaInicio: '00:30',
        horaFin: '02:00',
      });
      const day2RoomConflict = server.commitReservations(coordLogin.token!, {
        reservations: [day2SameRoom],
        mode: 'create',
        allowExtensionOverride: true,
      });
      e2eAssert.equal(day2RoomConflict.status, 409);

      const day2ExceedEquip = makeSyntheticReservation('T405-D2-EQ-FAIL', {
        fecha: '2026-12-09',
        espacio: 'SALA 2',
        horaInicio: '00:30',
        horaFin: '02:00',
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 2 }], // 2+2 > 3
      });
      const eqConflict = server.commitReservations(coordLogin.token!, {
        reservations: [day2ExceedEquip],
        mode: 'create',
        allowExtensionOverride: true,
      });
      e2eAssert.equal(eqConflict.status, 409);

      const day2ValidEquip = makeSyntheticReservation('T405-D2-EQ-OK', {
        fecha: '2026-12-09',
        espacio: 'SALA 2',
        horaInicio: '00:30',
        horaFin: '02:00',
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector HD', quantity: 1 }], // 2+1 = 3
      });
      e2eAssert.equal(
        server.commitReservations(coordLogin.token!, {
          reservations: [day2ValidEquip],
          mode: 'create',
          allowExtensionOverride: true,
        }).status,
        200
      );
    },
  },

  // =========================================================
  // E2E-T4-006: Cierre Mensual de Indicadores, Reporte Estructurado del Lunes y Exportación Segura
  // =========================================================
  {
    id: 'E2E-T4-006',
    tier: 4,
    featureGroup: 'F09, F10, F14',
    title: 'Cierre Mensual: Paridad de Indicadores, Reporte Estructurado del Lunes y Defensa CSV/XML PII',
    contracts: ['Baseline', 'M3'],
    r5Category: 'Cálculos e informes',
    async run(ctx) {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, TEST_PASS);

      const octReservations = [
        makeSyntheticReservation('T406-1', {
          fecha: '2026-10-13',
          espacio: 'AUDITORIO',
          cantidadParticipantes: 30,
          realizada: 'Sí',
          checkInRegistro: {
            estado: 'Sí',
            participantesReales: 24,
            registradoPor: SYNTHETIC_USERS.coordinator.username,
            fechaHora: '2026-10-13T15:00:00Z',
          },
        }),
        makeSyntheticReservation('T406-2', {
          fecha: '2026-10-14',
          espacio: 'SALA 2',
          responsable: '@malicioso',
          rut: SYNTHETIC_RUTS.secondary,
          emailContacto: 'confidencial@ejemplo.test',
          comentarios: '=CMD("calc") & <script>alert(1)</script>',
          cantidadParticipantes: 15,
        }),
        makeSyntheticReservation('T406-3', {
          fecha: '2026-10-15',
          espacio: 'SALA 3',
          estado: 'cancelada',
          cantidadParticipantes: 50,
        }),
      ];
      e2eAssert.equal(
        server.commitReservations(coordLogin.token!, { reservations: octReservations, mode: 'create' }).status,
        200
      );

      const dataset = [...server.reservations.values()];
      const criteriaPublic = {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        spaces: [],
        weekdays: [],
        includePersonalData: false,
      };
      const filtered = filterReservationsForSchedule(dataset, SYNTHETIC_SPACES, criteriaPublic);
      e2eAssert.equal(filtered.length, 2, 'Canceladas deben quedar fuera de la exportación por defecto.');

      // Auxiliar CSV export without PII + formula neutralization
      const publicRows = buildFilteredScheduleRows(filtered, false);
      const csv = generateFilteredScheduleCsv(publicRows, criteriaPublic);
      e2eAssert.equal(csv.startsWith('\uFEFF'), true);
      e2eAssert.equal(csv.includes(SYNTHETIC_RUTS.secondary), false);
      e2eAssert.equal(csv.includes('confidencial@ejemplo.test'), false);
      e2eAssert.ok(csv.includes("'=CMD"));
      e2eAssert.match(csv, /'@malicioso/i);

      // Coordinador Excel XML export with PII + XSS/formula escaping + security audit event
      const piiCriteria = { ...criteriaPublic, includePersonalData: true };
      const piiRows = buildFilteredScheduleRows(filtered, true);
      const xml = generateFilteredScheduleExcelXml(piiRows, piiCriteria, {
        generatedAtChile: '31-10-2026 18:00',
        generatedBy: SYNTHETIC_USERS.coordinator.name,
      });
      e2eAssert.ok(xml.includes(SYNTHETIC_RUTS.secondary));
      e2eAssert.ok(xml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
      e2eAssert.equal(xml.includes('<script>'), false);
      e2eAssert.ok(xml.includes('&apos;=CMD'));

      await server.securityAuditLogger.log({
        eventType: 'DATA_EXPORTED',
        actor: SYNTHETIC_USERS.coordinator.username,
        outcome: 'success',
        details: { includePersonalData: true, rowCount: piiRows.length },
      });
      const tmpDir = ctx.createTempDir('t4-006-');
      fs.writeFileSync(path.join(tmpDir, 'cierre-octubre.xml'), xml, 'utf8');

      // [M3] KPI parity across computeAnalyticsSummary, FilteredPeriodReport, and MondayWeeklyReport
      const analytics = computeAnalyticsSummary(dataset, SYNTHETIC_SPACES);
      e2eAssert.equal(analytics.total, 2);
      e2eAssert.equal(analytics.canceladasCount, 1);
      e2eAssert.equal(analytics.totalParticipantes, 45);

      const repMod = await probeMilestoneModule(
        ['../../../src/utils/periodReports.ts'],
        'M3',
        'Report Generator'
      );
      const genPeriod = repMod.mod.generateFilteredPeriodReport as
        | ((opts: unknown) => { metadata: { periodType: string; timezone: string; generatedAtSantiago: string; recordCount: number } })
        | undefined;
      const genMonday = repMod.mod.generateMondayWeeklyReport as
        | ((reservations: Reservation[], spaces: SpaceInfo[], refDate: string) => { metadata: { recordCount: number } })
        | undefined;
      if (typeof genPeriod !== 'function' || typeof genMonday !== 'function') {
        throw new PendingMilestoneError('M3', 'generateFilteredPeriodReport / generateMondayWeeklyReport no implementados.');
      }

      const monthlyReport = genPeriod({
        reservations: dataset,
        spaces: SYNTHETIC_SPACES,
        periodType: 'mensual',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });
      e2eAssert.equal(monthlyReport.metadata.periodType, 'mensual');
      e2eAssert.equal(monthlyReport.metadata.timezone, 'America/Santiago');
      e2eAssert.ok(monthlyReport.metadata.generatedAtSantiago);
      e2eAssert.equal(monthlyReport.metadata.recordCount, analytics.total);

      const mondayDates = filterDatesToDispatchWeek(
        dataset.filter((r) => r.estado === 'activa').map((r) => r.fecha),
        '2026-10-12'
      );
      const mondayReport = genMonday(dataset, SYNTHETIC_SPACES, '2026-10-12');
      e2eAssert.equal(mondayReport.metadata.recordCount, mondayDates.length);
    },
  },

  // =========================================================
  // E2E-T4-007: Saneamiento Controlado por Lotes con Falla Simulada, Cancelación y Reanudación
  // =========================================================
  {
    id: 'E2E-T4-007',
    tier: 4,
    featureGroup: 'F04, F12',
    title: 'Saneamiento por Lotes: Vista Previa, Falla Simulada en Chunk 2, Reanudación Sin Reprocesar y Cancelación Segura',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Procesamiento por lotes',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const adminLogin = await server.login(SYNTHETIC_USERS.cristianAdmin.username, TEST_PASS);

      const dirtyValid = Array.from({ length: 15 }, (_, idx) =>
        makeSyntheticReservation(`T407-V-${idx + 1}`, {
          // Start after the 1 November holiday. Only the injected failure should need retry.
          fecha: `2026-11-${String(idx + 2).padStart(2, '0')}`,
          rut: '123456785',
          espacio: 'sala2',
        })
      );
      const corruptInvalid = makeSyntheticReservation('T407-BAD', {
        fecha: '2026-99-99',
        horaInicio: '25:99',
        responsable: '  Registro Corrupto  ',
        rut: '123456785',
        espacio: 'sala2',
      });

      // Step 1: Dry-run normalization plan builds 15 valid + 1 skipped invalid with 0 server writes
      const dia = await importExternalAware('../../../src/utils/dataIntegrityAudit');
      const buildPlan = dia.buildControlledNormalizationPlan as (r: Reservation[]) => {
        items: Array<{ before: Reservation; after: Reservation; changedFields: string[] }>;
        skippedInvalidIds: string[];
      };
      const plan = buildPlan([...dirtyValid, corruptInvalid]);
      e2eAssert.equal(plan.items.length, 15);
      e2eAssert.ok(plan.skippedInvalidIds.includes('T407-BAD'));
      e2eAssert.equal(server.reservations.size, 0);

      // Step 2: [M4] Batch Runner in chunks of 5 with transient failure in chunk 2, then resume
      const batchMod = await probeMilestoneModule(
        ['../../../src/utils/batchAutomationRunner.ts'],
        'M4',
        'Batch Automation Runner'
      );
      const createPlan = batchMod.mod.createBatchJobPlan as ((opts: unknown) => unknown) | undefined;
      const executeBatch = batchMod.mod.executeBatchJob as
        | ((plan: unknown, handler: (item: { id: string; after: Reservation }) => Promise<string>, opts?: unknown) => Promise<{
            status: string;
            succeededIds: string[];
            failedItems: Array<{ id: string; reason: string }>;
          }>)
        | undefined;
      if (typeof createPlan !== 'function' || typeof executeBatch !== 'function') {
        throw new PendingMilestoneError('M4', 'createBatchJobPlan / executeBatchJob no implementados.');
      }

      const batchItems = plan.items.map((item) => ({ id: item.after.id, after: item.after }));
      const jobPlan = createPlan({
        jobId: 'BATCH-T4-007',
        operationType: 'normalization',
        items: batchItems,
        maxChunkSize: 5,
      });

      const executionCounts = new Map<string, number>();
      let failChunk2Once = true;
      const firstRun = await executeBatch(jobPlan, async (item) => {
        executionCounts.set(item.id, (executionCounts.get(item.id) || 0) + 1);
        if (failChunk2Once && item.id === 'T407-V-7') {
          failChunk2Once = false;
          throw new Error('Error transitorio simulado en chunk 2');
        }
        const commit = server.commitReservations(adminLogin.token!, {
          operationId: `norm-${item.id}`,
          reservations: [item.after],
          mode: 'import',
          actorType: 'user',
          action: 'UPDATE',
          description: `Normalización controlada ${item.id}`,
        });
        e2eAssert.equal(commit.status, 200);
        return item.id;
      });
      e2eAssert.deepEqual(firstRun.failedItems.map(f => f.id), ['T407-V-7']);

      const resumed = await executeBatch(
        jobPlan,
        async (item) => {
          executionCounts.set(item.id, (executionCounts.get(item.id) || 0) + 1);
          const commit = server.commitReservations(adminLogin.token!, {
            operationId: `norm-${item.id}`,
            reservations: [item.after],
            mode: 'import',
            actorType: 'user',
            action: 'UPDATE',
            description: `Normalización controlada ${item.id}`,
          });
          e2eAssert.equal(commit.status, 200);
          return item.id;
        },
        { previousState: firstRun }
      );
      e2eAssert.equal(resumed.status, 'completed');
      e2eAssert.equal(resumed.succeededIds.length, 15);
      // Chunk 1 items must never be re-executed on resume
      for (let i = 1; i <= 5; i++) {
        e2eAssert.equal(executionCounts.get(`T407-V-${i}`), 1);
      }

      // Step 3: Second batch cancelled safely after chunk 1
      const cancelController = new AbortController();
      const cancelItems = Array.from({ length: 10 }, (_, idx) => ({ id: `CXL-${idx + 1}`, after: dirtyValid[idx] }));
      const cancelPlan = createPlan({
        jobId: 'BATCH-T4-007-CANCEL',
        operationType: 'normalization',
        items: cancelItems,
        maxChunkSize: 5,
      });
      const cancelled = await executeBatch(
        cancelPlan,
        async (item) => {
          if (item.id === 'CXL-5') cancelController.abort();
          return item.id;
        },
        { signal: cancelController.signal }
      );
      e2eAssert.equal(cancelled.status, 'cancelled');
      e2eAssert.equal(cancelled.succeededIds.length, 5);
    },
  },

  // =========================================================
  // E2E-T4-008: Incidente de Seguridad, Kill-Switch y Supervisión Exclusiva de cristian shute
  // =========================================================
  {
    id: 'E2E-T4-008',
    tier: 4,
    featureGroup: 'F04, F14',
    title: 'Incidente de Seguridad: Protección Exclusiva de cristian shute, Invalidación por Degradación y Kill-Switch Global',
    contracts: ['Baseline', 'M1', 'M4'],
    r5Category: 'Fallos/recuperación/reversión',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      server.backups.set('BK-PROT', { id: 'BK-PROT', protected: true, createdBy: 'cristian shute', payload: '{}' });
      server.backups.set('BK-OPEN', { id: 'BK-OPEN', protected: false, createdBy: 'cristian shute', payload: '{}' });

      const secAdminLogin = await server.login(SYNTHETIC_USERS.secondaryAdmin.username, TEST_PASS);
      const cristianLogin = await server.login(SYNTHETIC_USERS.cristianAdmin.username, TEST_PASS);
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, TEST_PASS);

      // Step 1: Secondary master admin blocked from changing cristian shute's password or deleting protected backup
      const pwdEscalation = await server.changeUserPassword(secAdminLogin.token!, 'cristian shute', 'IntentoHack#99');
      e2eAssert.equal(pwdEscalation.status, 403);
      e2eAssert.equal(server.protectOrDeleteBackup(secAdminLogin.token!, 'BK-PROT', 'delete').status, 403);
      e2eAssert.equal(server.protectOrDeleteBackup(cristianLogin.token!, 'BK-PROT', 'delete').status, 409);
      e2eAssert.equal(server.protectOrDeleteBackup(cristianLogin.token!, 'BK-OPEN', 'delete').status, 200);

      // Step 2: Role downgrade Coordinator -> Auxiliar immediately invalidates active token (401)
      e2eAssert.equal(server.authenticate(coordLogin.token).status, 200);
      const downgrade = server.saveUserPermissionsOrRole(cristianLogin.token!, SYNTHETIC_USERS.coordinator.username, {
        role: 'Auxiliar',
      });
      e2eAssert.equal(downgrade.status, 200);
      e2eAssert.equal(server.authenticate(coordLogin.token).status, 401);

      // Step 3: [M1] Kill-Switch halts anomalous rule & zero secrets in security/automation audit
      const ctrlMod = await probeMilestoneModule(['../../../src/utils/automationControl.ts'], 'M1', 'Automation Control');
      const busMod = await probeMilestoneModule(['../../../src/utils/automationEventBus.ts'], 'M1', 'Automation Event Bus');
      const createState = ctrlMod.mod.createDefaultAutomationControlState as () => unknown;
      const setKill = ctrlMod.mod.setGlobalKillSwitch as (s: unknown, u: unknown, on: boolean, reason?: string) => unknown;
      const canSecPolicy = ctrlMod.mod.canModifyAutomationSecurityPolicy as (u: unknown) => boolean;

      e2eAssert.equal(canSecPolicy(SYNTHETIC_USERS.cristianAdmin), true);
      e2eAssert.equal(canSecPolicy(SYNTHETIC_USERS.secondaryAdmin), false);
      e2eAssert.throws(() => setKill(createState(), SYNTHETIC_USERS.auxiliary, true, 'Intento no autorizado'));

      const killedState = setKill(createState(), SYNTHETIC_USERS.cristianAdmin, true, 'Anomalía de regla detectada');
      const bus = new (busMod.mod.AutomationEventBus as new () => {
        registerHandler: (id: string, fn: () => void) => void;
        dispatch: (e: unknown, opts?: unknown) => Promise<{ executed: string[]; blocked: Array<{ reason: string }> }>;
      })();
      let ruleRan = false;
      bus.registerHandler('AUTO-RES-01', () => {
        ruleRan = true;
      });
      const evt = (busMod.mod.createAutomationEvent as (p: unknown) => unknown)({
        type: 'reservation.created',
        entityId: 'T408-EVT',
        entityType: 'reservation',
        actorId: 'cristian shute',
        actorType: 'user',
      });
      const blocked = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.cristianAdmin, controlState: killedState });
      e2eAssert.equal(ruleRan, false);
      e2eAssert.ok(blocked.blocked.some((b) => b.reason === 'GLOBAL_KILL_SWITCH'));

      // Verify security audit + automation audit redact secrets
      const secLogs = JSON.stringify(server.securityAuditLogger.getRecentInMemory());
      e2eAssert.equal(secLogs.includes('IntentoHack#99'), false);
      const autoAudit = buildAutomationAuditEntry({
        actorType: 'user',
        automationRuleId: 'AUTO-RES-01',
        action: 'AUTOMATION_CONTROL',
        description: 'Kill-switch activado por Bearer SecretToken123',
      });
      e2eAssert.equal(autoAudit.description.includes('SecretToken123'), false);

      // Re-enable automation and verify recovery
      const restoredState = setKill(killedState, SYNTHETIC_USERS.cristianAdmin, false);
      const resumed = await bus.dispatch(evt, { actor: SYNTHETIC_USERS.cristianAdmin, controlState: restoredState });
      e2eAssert.equal(ruleRan, true);
      e2eAssert.ok(resumed.executed.includes('AUTO-RES-01'));

      // [M4] Supervision / Smart Pending Tasks integration available cleanly
      const tasksMod = await probeMilestoneModule(
        ['../../../src/utils/smartPendingTasks.ts'],
        'M4',
        'Supervision Alerts & Tasks'
      );
      e2eAssert.equal(typeof tasksMod.mod.buildSmartPendingTasks, 'function');
    },
  },

  // =========================================================
  // E2E-T4-009: Operación Automática Desatendida en America/Santiago (Despacho + Purga DST)
  // =========================================================
  {
    id: 'E2E-T4-009',
    tier: 4,
    featureGroup: 'F11, F13',
    title: 'Operación Automática Desatendida en America/Santiago: Despacho Semanal DST, Single-Flight y Purga de Slots',
    contracts: ['Baseline', 'M4'],
    r5Category: 'Alertas y recordatorios',
    async run(ctx) {
      // Step 1: Santiago DST & late-night UTC boundary (2026-12-03T01:30Z = 2026-12-02 22:30 Santiago)
      const utcNextDayInstant = new Date('2026-12-03T01:30:00Z');
      e2eAssert.equal(getChileLocalDateString(utcNextDayInstant), '2026-12-02');
      e2eAssert.equal(getSantiagoDateStr(utcNextDayInstant), '2026-12-02');

      const dstPreMidnight = new Date('2026-09-06T03:30:00Z'); // 2026-09-05 23:30 CLT (UTC-4 pre-DST)
      e2eAssert.equal(getChileLocalDateString(dstPreMidnight), '2026-09-05');
      const dstSpringPost = new Date('2026-09-06T04:30:00Z'); // 2026-09-06 01:30 CLST (UTC-3 post-DST)
      e2eAssert.equal(getChileLocalDateString(dstSpringPost), '2026-09-06');

      const weekDates = filterDatesToDispatchWeek(
        ['2026-11-29', '2026-11-30', '2026-12-02', '2026-12-06', '2026-12-07'],
        '2026-12-02'
      );
      e2eAssert.deepEqual(weekDates, ['2026-11-30', '2026-12-02', '2026-12-06']);

      // Step 2: /api/email/scheduled-check token validation, singleFlight & 503 retry gate
      let dispatchExecutions = 0;
      let shouldFail = false;
      const gatedDispatch = scheduledRetryGate(async () => {
        dispatchExecutions++;
        if (shouldFail) {
          return { success: false, message: 'SMTP caído temporalmente' };
        }
        return { success: true, skipped: false, message: 'Despacho semanal enviado' };
      }, 60_000);

      let postHandler: ((req: unknown, res: unknown) => Promise<void>) | null = null;
      registerScheduledCheck(
        {
          post(_p: string, fn: (req: unknown, res: unknown) => Promise<void>) {
            postHandler = fn;
          },
        } as never,
        () => 'T'.repeat(32),
        () => gatedDispatch()
      );

      const invokeCheck = async (token: string) => {
        const headers: Record<string, string> = {};
        let status = 0;
        let body: unknown = null;
        await postHandler!(
          { get: (h: string) => (h.toLowerCase() === 'x-scheduler-token' ? token : '') },
          {
            setHeader: (k: string, v: string) => {
              headers[k] = v;
            },
            status: (code: number) => ({
              json: (b: unknown) => {
                status = code;
                body = b;
              },
            }),
          }
        );
        return { status, headers, body };
      };

      const badAuth = await invokeCheck('invalid-token');
      e2eAssert.equal(badAuth.status, 401);

      const [c1, c2] = await Promise.all([invokeCheck('T'.repeat(32)), invokeCheck('T'.repeat(32))]);
      e2eAssert.equal(c1.status, 200);
      e2eAssert.equal(c2.status, 200);
      e2eAssert.equal(c1.headers['Cache-Control'], 'no-store');
      e2eAssert.equal(dispatchExecutions, 1, 'singleFlight debe ejecutar una sola vez en concurrencia.');

      shouldFail = true;
      const fail1 = await invokeCheck('T'.repeat(32));
      const fail2 = await invokeCheck('T'.repeat(32));
      e2eAssert.equal(fail1.status, 503);
      e2eAssert.equal(fail2.status, 503);
      e2eAssert.equal(dispatchExecutions, 2, 'Retry gate debe evitar reintentar dentro de ventana de espera.');

      // Verify singleFlight helper directly as well
      let sfRuns = 0;
      const sf = singleFlight(async () => {
        sfRuns++;
        return sfRuns;
      });
      await Promise.all([sf(), sf()]);
      e2eAssert.equal(sfRuns, 1);

      // Step 3: Santiago expired slots cleanup preserves occupied slots & [M4] server.ts TZ fix + queue
      const server = new InMemoryServerHarness();
      server.scheduleSlots.set('2026-11-01_SALA%202', { id: '2026-11-01_SALA%202', fecha: '2026-11-01', bookings: [] });
      server.scheduleSlots.set('2026-11-01_AUDITORIO', {
        id: '2026-11-01_AUDITORIO',
        fecha: '2026-11-01',
        bookings: [{ id: 'HIST-1', startMin: 600, endMin: 720 }],
      });
      server.scheduleSlots.set('2026-11-02_SALA%202', { id: '2026-11-02_SALA%202', fecha: '2026-11-02', bookings: [] });

      e2eAssert.equal(isPurgeableScheduleSlot('2026-11-01_AUDITORIO', { bookings: [{ id: 'HIST-1' }] }, '2026-11-02'), false);
      const purged = server.purgeEmptyExpiredSlotsSantiago(30, utcNextDayInstant);
      e2eAssert.equal(purged.cutoffDateStr, '2026-11-02');
      e2eAssert.equal(purged.purgedCount, 1);
      e2eAssert.equal(server.scheduleSlots.has('2026-11-01_AUDITORIO'), true);
      e2eAssert.equal(server.scheduleSlots.has('2026-11-02_SALA%202'), true);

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

      const qMod = await probeMilestoneModule(
        [
          '../../../src/utils/backgroundTaskQueue.ts',
          '../../../src/utils/automationTaskQueue.ts',
        ],
        'M4',
        'Background Task Queue'
      );
      const createQ = qMod.mod.createBackgroundTaskQueue as ((opts?: unknown) => { enqueue: (p: string, fn: () => Promise<string>) => Promise<string> }) | undefined;
      if (typeof createQ !== 'function') {
        throw new PendingMilestoneError('M4', 'createBackgroundTaskQueue no implementado.');
      }
      const q = createQ({ maxConcurrency: 1 });
      e2eAssert.equal(await q.enqueue('low', async () => 'ok'), 'ok');
    },
  },

  // =========================================================
  // E2E-T4-010: Concurrencia Multi-Estación: Ediciones Simultáneas, Red Inestable y Restauración
  // =========================================================
  {
    id: 'E2E-T4-010',
    tier: 4,
    featureGroup: 'F03, F06, F12, F14',
    title: 'Concurrencia Multi-Estación: Conflicto Optimista de Versión, Idempotencia de Red Inestable y Restauración de Auditoría',
    contracts: ['Baseline'],
    r5Category: 'Concurrencia y duplicidades',
    async run() {
      const server = new InMemoryServerHarness();
      await server.seedDefaultUsers();
      const coordLogin = await server.login(SYNTHETIC_USERS.coordinator.username, TEST_PASS);

      // Seed reservation and advance to version 3
      const base = makeSyntheticReservation('T410-MULTI', {
        fecha: '2026-10-27',
        espacio: 'SALA 2',
        horaInicio: '10:00',
        horaFin: '12:00',
      });
      e2eAssert.equal(server.commitReservations(coordLogin.token!, { reservations: [base], mode: 'create' }).status, 200);
      e2eAssert.equal(
        server.commitReservations(coordLogin.token!, {
          reservations: [{ ...server.reservations.get('T410-MULTI')!, descripcion: 'Edición v2' }],
          mode: 'edit',
        }).status,
        200
      );
      e2eAssert.equal(
        server.commitReservations(coordLogin.token!, {
          reservations: [{ ...server.reservations.get('T410-MULTI')!, descripcion: 'Edición v3' }],
          mode: 'edit',
        }).status,
        200
      );

      // Step 1: Station A & Station B both read version 3
      const snapshotForA = { ...server.reservations.get('T410-MULTI')! };
      const draftForB = { ...server.reservations.get('T410-MULTI')!, horaInicio: '14:00', horaFin: '16:00' };
      e2eAssert.equal(snapshotForA.version, 3);

      // Station A commits first -> version 4
      const commitA = server.commitReservations(coordLogin.token!, {
        operationId: 'op-t410-station-a',
        reservations: [{ ...snapshotForA, horaInicio: '11:00', horaFin: '13:00' }],
        mode: 'edit',
        expectedVersions: { 'T410-MULTI': 3 },
      });
      e2eAssert.equal(commitA.status, 200);
      e2eAssert.equal(commitA.saved?.[0].version, 4);

      // Station B submits with stale version 3 -> 409 VERSION_CONFLICT without corrupting server or losing local draft
      const commitBStale = server.commitReservations(coordLogin.token!, {
        operationId: 'op-t410-station-b-stale',
        reservations: [draftForB],
        mode: 'edit',
        expectedVersions: { 'T410-MULTI': 3 },
      });
      e2eAssert.equal(commitBStale.status, 409);
      e2eAssert.equal(commitBStale.code, 'VERSION_CONFLICT');
      e2eAssert.equal(server.reservations.get('T410-MULTI')?.version, 4);
      e2eAssert.equal(draftForB.horaInicio, '14:00');

      // Station B reloads version 4 and saves cleanly -> version 5
      const reloaded = server.reservations.get('T410-MULTI')!;
      const commitBRetry = server.commitReservations(coordLogin.token!, {
        operationId: 'op-t410-station-b-ok',
        reservations: [{ ...reloaded, horaInicio: draftForB.horaInicio, horaFin: draftForB.horaFin }],
        mode: 'edit',
        expectedVersions: { 'T410-MULTI': 4 },
      });
      e2eAssert.equal(commitBRetry.status, 200);
      e2eAssert.equal(commitBRetry.saved?.[0].version, 5);

      // Step 2: Unstable network retry idempotency on multi-session series (same operationId -> 0 duplicates)
      const series = makeSyntheticSeries('T410-NET', ['2026-11-03', '2026-11-10', '2026-11-17'], {
        espacio: 'SALA 4',
        horaInicio: '09:00',
        horaFin: '10:30',
      });
      const net1 = server.commitReservations(coordLogin.token!, {
        operationId: 'journal-t410-net',
        reservations: series,
        mode: 'create',
      });
      const auditCountAfterNet1 = server.auditLogs.length;
      const netRetry = server.commitReservations(coordLogin.token!, {
        operationId: 'journal-t410-net',
        reservations: series,
        mode: 'create',
      });
      e2eAssert.equal(net1.status, 200);
      e2eAssert.equal(netRetry.status, 200);
      e2eAssert.equal(server.auditLogs.length, auditCountAfterNet1, 'Reintento idempotente no debe duplicar auditoría.');

      // Reusing same operationId with tampered payload must fail 409
      const netTampered = server.commitReservations(coordLogin.token!, {
        operationId: 'journal-t410-net',
        reservations: [series[0]],
        mode: 'create',
      });
      e2eAssert.equal(netTampered.status, 409);

      // Step 3: Transactional Audit Restore reverts T410-MULTI and schedule_slots back to 11:00-13:00 then 10:00-12:00
      const restoreB = server.restoreFromAudit(coordLogin.token!, commitBRetry.auditEntry!.id);
      e2eAssert.equal(restoreB.status, 200);
      e2eAssert.equal(server.reservations.get('T410-MULTI')?.horaInicio, '11:00');
      e2eAssert.equal(server.reservations.get('T410-MULTI')?.horaFin, '13:00');

      const slotKey = `2026-10-27_${encodeURIComponent('SALA 2')}`;
      const slotAfterB = server.scheduleSlots.get(slotKey);
      e2eAssert.deepEqual(slotAfterB?.bookings, [{ id: 'T410-MULTI', startMin: 660, endMin: 780 }]);

      const restoreA = server.restoreFromAudit(coordLogin.token!, commitA.auditEntry!.id);
      e2eAssert.equal(restoreA.status, 200);
      e2eAssert.equal(server.reservations.get('T410-MULTI')?.horaInicio, '10:00');
      e2eAssert.equal(server.reservations.get('T410-MULTI')?.horaFin, '12:00');
      e2eAssert.deepEqual(server.scheduleSlots.get(slotKey)?.bookings, [{ id: 'T410-MULTI', startMin: 600, endMin: 720 }]);
    },
  },
];
