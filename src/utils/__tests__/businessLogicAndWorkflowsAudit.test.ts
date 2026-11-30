import { describe, it, expect } from 'vitest';
import type {
  EquipmentItem,
  Reservation,
  SpaceBlock,
  SpaceInfo
} from '../../types';
import type { AuthUser } from '../../services/authService';
import {
  canRecordAttendance,
  canRequestDeletion,
  canTransitionReservationState,
  detectAllEquipmentShortages,
  evaluateEquipmentStockReduction,
  evaluateMaintenanceBlockImpact,
  evaluateSpaceCapacityReduction,
  validateReservationBusinessRules
} from '../businessRulesEngine';
import {
  detectAllConflicts,
  detectBatchConflicts,
  findMaintenanceBlockConflicts
} from '../conflictDetector';
import { findDailyBirthdayLimitViolations } from '../birthdayLimit';
import { addChileCalendarDays } from '../dateUtils';
import { isChileanHoliday } from '../holidayUtils';
import { computeAnalyticsSummary } from '../reservationMetrics';
import {
  buildReplacementBatch,
  preserveReplacementExceptions
} from '../reservationReplacement';
import { calculateEquipmentAvailability } from '../../services/equipmentService';
import { ReservationVersionError } from '../../services/reservationWriter';
import { backupChecksum, simulateBackupRestoreInIsolation } from '../backupIntegrity';
import { escapeCsvCell } from '../csvExportImport';
import { validateStrictCalendarDate } from '../validationUtils';

const ADMIN_USER: AuthUser = {
  username: 'cristian shute',
  name: 'Admin Institucional',
  role: 'Administrador',
  initials: 'AI',
  avatarColor: '#2563eb',
  isMasterAdmin: true,
  canCreateReservations: true,
  canEditReservations: true,
  canDeleteReservations: true
};

const COORD_USER: AuthUser = {
  username: 'coord.ccd',
  name: 'Coordinador CCD',
  role: 'Coordinador',
  initials: 'CC',
  avatarColor: '#059669',
  canCreateReservations: true,
  canEditReservations: true,
  canDeleteReservations: true
};

const AUX_USER: AuthUser = {
  username: 'aux.ccd',
  name: 'Auxiliar Turno',
  role: 'Auxiliar',
  initials: 'AT',
  avatarColor: '#d97706',
  canCreateReservations: true,
  canEditReservations: true,
  canDeleteReservations: false
};

const SPACES: SpaceInfo[] = [
  { id: 'AUD', name: 'AUDITORIO', category: 'Eventos', color: '#2563eb', iconName: 'Building', capacity: 120, description: 'Auditorio', activo: true },
  { id: 'SN', name: 'SALÓN NORTE', category: 'Salas de Clases', color: '#0284c7', iconName: 'Layers', capacity: 35, description: 'Salón Norte', activo: true },
  { id: 'S1', name: 'SALA 1', category: 'Salas de Clases', color: '#059669', iconName: 'Layers', capacity: 20, description: 'Sala 1', activo: true },
  { id: 'S10', name: 'SALA 10', category: 'Salas de Clases', color: '#7c3aed', iconName: 'Layers', capacity: 22, description: 'Sala 10', activo: true },
  { id: 'S2', name: 'SALA 2', category: 'Salas de Clases', color: '#0d9488', iconName: 'Layers', capacity: 24, description: 'Sala 2', activo: true },
  { id: 'S3', name: 'SALA 3', category: 'Salas de Clases', color: '#0891b2', iconName: 'Layers', capacity: 24, description: 'Sala 3', activo: true },
  { id: 'DIS', name: 'SALA INACTIVA', category: 'Salas de Clases', color: '#64748b', iconName: 'Layers', capacity: 15, description: 'En remodelación', activo: false }
];

const EQUIPMENT: EquipmentItem[] = [
  { id: 'EQ_PROY', name: 'Proyector HD', category: 'Video', totalQuantity: 2 },
  { id: 'EQ_MIC', name: 'Micrófono Inalámbrico', category: 'Audio', totalQuantity: 4 },
  { id: 'EQ_MESA', name: 'Mesas Plegables', category: 'Mobiliario', totalQuantity: 6 }
];

function makeRes(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: overrides.id || 'RSV_BASE',
    fecha: '2026-10-06', // non-holiday Tuesday
    horaInicio: '10:00',
    horaFin: '11:30',
    espacio: 'AUDITORIO',
    responsable: 'María Pérez González',
    tipoActividad: 'TALLER COMUNITARIO',
    descripcion: 'Taller comunitario vecinal',
    actividadRecurrente: 'No',
    cantidadParticipantes: 20,
    estado: 'activa',
    realizada: 'No',
    version: 1,
    ...overrides
  };
}

// Guaranteed non-holiday sequential business dates starting 2026-10-01
function pickBusinessDate(index: number): string {
  let cursor = addChileCalendarDays('2026-10-01', index);
  let guard = 0;
  while (isChileanHoliday(cursor) && guard < 15) {
    cursor = addChileCalendarDays(cursor, 1);
    guard++;
  }
  return cursor;
}

describe('Auditoría Funcional y de Lógica de Negocio — 500 Escenarios de Simulación', () => {
  // =========================================================================
  // 1. 100 FLUJOS HABITUALES
  // =========================================================================
  describe('1. Flujos habituales válidos (100 escenarios)', () => {
    const scenarios = Array.from({ length: 100 }, (_, i) => i);

    it.each(scenarios)('Escenario habitual #%i valida ciclo completo sin errores', (i) => {
      const date = pickBusinessDate(i % 80);
      const spacePool = ['AUDITORIO', 'SALÓN NORTE', 'SALA 1', 'SALA 2'];
      const space = spacePool[i % spacePool.length];
      const startHour = 9 + (i % 10);
      const startStr = `${String(startHour).padStart(2, '0')}:00`;
      const endStr = `${String(startHour + 1).padStart(2, '0')}:00`;
      const actor = i % 3 === 0 ? ADMIN_USER : i % 3 === 1 ? COORD_USER : AUX_USER;

      // Include adjacent earlier non-overlapping booking in same room + one equipment request within stock
      const adjacentEarlier = makeRes({
        id: `PREV_${i}`,
        fecha: date,
        horaInicio: `${String(startHour - 1).padStart(2, '0')}:00`,
        horaFin: startStr,
        espacio: space,
        equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
      });

      const candidate = makeRes({
        id: `HAB_${i}`,
        fecha: date,
        horaInicio: startStr,
        horaFin: endStr,
        espacio: space,
        responsable: `Solicitante Habitual ${i}`,
        cantidadParticipantes: 10 + (i % 10),
        tipoActividad: i % 5 === 0 ? 'CUMPLEAÑOS' : 'TALLER COMUNITARIO',
        equipamientoSolicitado: [
          {
            equipmentId: i % 2 === 0 ? 'EQ_PROY' : 'EQ_MIC',
            equipmentName: i % 2 === 0 ? 'Proyector HD' : 'Micrófono Inalámbrico',
            quantity: i % 2 === 0 ? 1 : 2
          }
        ]
      });

      const validation = validateReservationBusinessRules({
        candidates: [candidate],
        existingReservations: [adjacentEarlier],
        spaces: SPACES,
        spaceBlocks: [],
        equipmentCatalog: EQUIPMENT,
        user: actor,
        mode: 'create'
      });

      expect(validation.valid).toBe(true);
      expect(validation.errors).toHaveLength(0);

      // Attendance check-in must be allowed on active bookings & reconcile metrics
      expect(canRecordAttendance(candidate).allowed).toBe(true);
      const checkedIn = { ...candidate, realizada: 'Sí', cantidadParticipantes: 18 };
      const summary = computeAnalyticsSummary([adjacentEarlier, checkedIn], SPACES);
      expect(summary.total).toBe(2);
      expect(summary.realizadasCount).toBe(1);
    });
  });

  // =========================================================================
  // 2. 100 ENTRADAS INVÁLIDAS, TRANSICIONES Y PERMISOS NO AUTORIZADOS
  // =========================================================================
  describe('2. Entradas inválidas, transiciones de estado y bloqueos de rol (100 escenarios)', () => {
    const scenarios = Array.from({ length: 100 }, (_, i) => i);

    it.each(scenarios)('Escenario inválido/no autorizado #%i bloquea con regla explícita', (i) => {
      const category = i % 10;
      const date = pickBusinessDate(10 + (i % 40));

      if (category === 0) {
        // Unauthenticated actor blocked
        const res = validateReservationBusinessRules({
          candidates: [makeRes({ id: `AUTH_${i}`, fecha: date })],
          existingReservations: [],
          user: null,
          mode: 'create'
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'AUTH_REQUIRED')).toBe(true);
      } else if (category === 1) {
        // Mutating an 'eliminada' record blocked
        const prev = makeRes({ id: `DEL_${i}`, fecha: date, estado: 'eliminada' });
        const res = validateReservationBusinessRules({
          candidates: [{ ...prev, estado: 'activa', descripcion: 'Intento revivir' }],
          existingReservations: [prev],
          user: COORD_USER,
          mode: 'edit',
          previousById: new Map([[prev.id, prev]])
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'INVALID_STATE_TRANSITION')).toBe(true);
      } else if (category === 2) {
        // Auxiliar cannot approve/reactivate 'rechazada' -> 'activa'
        const transition = canTransitionReservationState('rechazada', 'activa', AUX_USER);
        expect(transition.allowed).toBe(false);
      } else if (category === 3) {
        // Check-in blocked on cancelada / rechazada / eliminada
        const states = ['cancelada', 'rechazada', 'eliminada'] as const;
        const inactive = makeRes({ id: `CHK_${i}`, fecha: date, estado: states[i % 3] });
        expect(canRecordAttendance(inactive).allowed).toBe(false);
      } else if (category === 4) {
        // Setting realizada='Sí' directly on cancelled/rejected blocked
        const cand = makeRes({ id: `ACT_INACT_${i}`, fecha: date, estado: 'cancelada', realizada: 'Sí' });
        const res = validateReservationBusinessRules({
          candidates: [cand],
          existingReservations: [],
          user: COORD_USER,
          mode: 'create'
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'CHECKIN_ON_INACTIVE')).toBe(true);
      } else if (category === 5) {
        // Booking disabled room blocked
        const cand = makeRes({ id: `DIS_${i}`, fecha: date, espacio: 'SALA INACTIVA' });
        const res = validateReservationBusinessRules({
          candidates: [cand],
          existingReservations: [],
          spaces: SPACES,
          user: ADMIN_USER,
          mode: 'create'
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'SPACE_DISABLED')).toBe(true);
      } else if (category === 6) {
        // Inverted time without terminaDiaSiguiente blocked
        const cand = makeRes({
          id: `TIME_${i}`,
          fecha: date,
          horaInicio: '18:00',
          horaFin: '16:00',
          terminaDiaSiguiente: false
        });
        const res = validateReservationBusinessRules({
          candidates: [cand],
          existingReservations: [],
          user: COORD_USER,
          mode: 'create'
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'INVALID_TIME_RANGE')).toBe(true);
      } else if (category === 7) {
        // Auxiliar attempting conflict override blocked
        const existing = makeRes({ id: `EX_${i}`, fecha: date, espacio: 'SALA 1', horaInicio: '10:00', horaFin: '12:00' });
        const cand = makeRes({ id: `AUX_OVR_${i}`, fecha: date, espacio: 'SALA 1', horaInicio: '11:00', horaFin: '13:00' });
        const res = validateReservationBusinessRules({
          candidates: [cand],
          existingReservations: [existing],
          user: AUX_USER,
          mode: 'create',
          allowConflictOverride: true
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'CONFLICT_OVERRIDE_MANAGER_REQUIRED')).toBe(true);
      } else if (category === 8) {
        // Duplicate deletion request OR deletion request on deleted record blocked
        const pendingTarget = makeRes({
          id: `REQ_DUP_${i}`,
          fecha: date,
          solicitudEliminacion: {
            solicitadoPor: 'aux.ccd',
            solicitadoPorNombre: 'Auxiliar',
            solicitadoPorRol: 'auxiliar',
            fechaSolicitud: '2026-10-01T10:00:00.000Z'
          }
        });
        expect(canRequestDeletion(pendingTarget, AUX_USER).allowed).toBe(false);
      } else {
        // Chilean holiday without override or non-manager override blocked + negative participants
        const cand = makeRes({
          id: `HOL_${i}`,
          fecha: '2026-12-25',
          cantidadParticipantes: -5,
          responsable: '   '
        });
        const res = validateReservationBusinessRules({
          candidates: [cand],
          existingReservations: [],
          user: AUX_USER,
          mode: 'create'
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'HOLIDAY_BLOCKED')).toBe(true);
        expect(res.errors.some((e) => e.code === 'INVALID_PARTICIPANTS')).toBe(true);
        expect(res.errors.some((e) => e.code === 'REQUIRED_RESPONSIBLE_MISSING')).toBe(true);
      }
    });
  });

  // =========================================================================
  // 3. 100 CASOS LÍMITE EXTREMOS
  // =========================================================================
  describe('3. Casos límite extremos (100 escenarios)', () => {
    const scenarios = Array.from({ length: 100 }, (_, i) => i);

    it.each(scenarios)('Caso límite extremo #%i resuelve con exactitud', (i) => {
      const bucket = i % 10;

      if (bucket === 0) {
        // Overnight equipment overlap across midnight into next day [00:00-02:00]
        const day1 = pickBusinessDate(i % 25);
        const day2 = addChileCalendarDays(day1, 1);
        const overnight = makeRes({
          id: `OVN_${i}`,
          fecha: day1,
          horaInicio: '22:00',
          horaFin: '02:00',
          terminaDiaSiguiente: true,
          horarioExtendidoAutorizado: true,
          espacio: 'AUDITORIO',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const morningDay2 = makeRes({
          id: `MOR_${i}`,
          fecha: day2,
          horaInicio: '01:00',
          horaFin: '03:00',
          horarioExtendidoAutorizado: true,
          espacio: 'SALA 1',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 1 }]
        });
        const res = validateReservationBusinessRules({
          candidates: [morningDay2],
          existingReservations: [overnight],
          spaces: SPACES,
          equipmentCatalog: EQUIPMENT,
          user: ADMIN_USER,
          mode: 'create',
          allowHolidayOverride: true
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'EQUIPMENT_STOCK_EXCEEDED')).toBe(true);
      } else if (bucket === 1) {
        // Extended schedule boundary 08:30 vs 08:29 vs 22:00 vs 22:01
        const earlyEdge = makeRes({
          id: `EDG_${i}`,
          fecha: pickBusinessDate(1 + (i % 20)),
          horaInicio: i % 2 === 0 ? '08:29' : '21:00',
          horaFin: i % 2 === 0 ? '10:00' : '22:01'
        });
        const denied = validateReservationBusinessRules({
          candidates: [earlyEdge],
          existingReservations: [],
          user: COORD_USER,
          mode: 'create'
        });
        expect(denied.valid).toBe(false);
        expect(denied.errors.some((e) => e.code === 'EXTENSION_AUTH_REQUIRED')).toBe(true);
      } else if (bucket === 2) {
        // Daily birthday limit: 2 active ok, 3rd blocked, cancelling 1st unblocks 3rd
        const bDate = pickBusinessDate(5 + (i % 15));
        const b1 = makeRes({ id: `B1_${i}`, fecha: bDate, espacio: 'SALA 1', tipoActividad: 'CUMPLEAÑOS' });
        const b2 = makeRes({ id: `B2_${i}`, fecha: bDate, espacio: 'SALA 2', tipoActividad: 'Cumpleaños' });
        const b3 = makeRes({ id: `B3_${i}`, fecha: bDate, espacio: 'AUDITORIO', tipoActividad: 'CUMPLEAÑOS' });
        expect(findDailyBirthdayLimitViolations([b3], [b1, b2])).toHaveLength(1);
        const b1Cancelled = { ...b1, estado: 'cancelada' as const };
        expect(findDailyBirthdayLimitViolations([b3], [b1Cancelled, b2])).toHaveLength(0);
      } else if (bucket === 3) {
        // Equipment stock reduction below committed future peak must be blocked
        const d = addChileCalendarDays('2027-03-10', i % 20);
        const r1 = makeRes({
          id: `SR1_${i}`,
          fecha: d,
          espacio: 'SALA 1',
          equipamientoSolicitado: [{ equipmentId: 'EQ_MIC', equipmentName: 'Micrófono Inalámbrico', quantity: 2 }]
        });
        const r2 = makeRes({
          id: `SR2_${i}`,
          fecha: d,
          espacio: 'SALA 2',
          equipamientoSolicitado: [{ equipmentId: 'EQ_MIC', equipmentName: 'Micrófono Inalámbrico', quantity: 1 }]
        });
        const blocked = evaluateEquipmentStockReduction(EQUIPMENT[1], 2, [r1, r2], EQUIPMENT, '2027-03-01');
        expect(blocked.allowed).toBe(false);
        expect(blocked.maxCommitted).toBe(3);
        const ok = evaluateEquipmentStockReduction(EQUIPMENT[1], 3, [r1, r2], EQUIPMENT, '2027-03-01');
        expect(ok.allowed).toBe(true);
      } else if (bucket === 4) {
        // Maintenance prefix boundary: SALA 1 block with sub-spaces must NOT collide with SALA 10
        const d = pickBusinessDate(2 + (i % 20));
        const resS10 = makeRes({ id: `S10_${i}`, fecha: d, espacio: 'SALA 10' });
        const blockS1: SpaceBlock = {
          id: `BLK_${i}`,
          espacio: 'SALA 1',
          fechaInicio: d,
          fechaFin: d,
          motivo: 'Mantención',
          descripcion: 'Pintura',
          todoElDia: true,
          bloquearSubEspacios: true,
          activo: true,
          createdBy: 'Admin',
          createdAt: '2026-10-01'
        };
        const impactS10 = evaluateMaintenanceBlockImpact(blockS1, [resS10]);
        expect(impactS10.affectedCount).toBe(0);
        const resS1 = makeRes({ id: `S1_${i}`, fecha: d, espacio: 'SALA 1' });
        expect(evaluateMaintenanceBlockImpact(blockS1, [resS1, resS10]).affectedCount).toBe(1);
      } else if (bucket === 5) {
        // Compound space conflict: SALA 3 / SALA 2 collides with SALA 2 individually
        const d = pickBusinessDate(3 + (i % 20));
        const existingCompound = makeRes({ id: `CMP_${i}`, fecha: d, espacio: 'SALA 3 / SALA 2', horaInicio: '14:00', horaFin: '16:00' });
        const candS2 = makeRes({ id: `S2_${i}`, fecha: d, espacio: 'SALA 2', horaInicio: '15:00', horaFin: '17:00' });
        const res = validateReservationBusinessRules({
          candidates: [candS2],
          existingReservations: [existingCompound],
          spaces: SPACES,
          user: COORD_USER,
          mode: 'create'
        });
        expect(res.valid).toBe(false);
        expect(res.errors.some((e) => e.code === 'SPACE_TIME_CONFLICT')).toBe(true);
      } else if (bucket === 6) {
        // Space capacity advisory warning & reduction impact check
        const d = addChileCalendarDays('2027-04-01', i % 15);
        const crowded = makeRes({ id: `CAP_${i}`, fecha: d, espacio: 'SALA 1', cantidadParticipantes: 32 });
        const val = validateReservationBusinessRules({
          candidates: [crowded],
          existingReservations: [],
          spaces: SPACES,
          user: COORD_USER,
          mode: 'create'
        });
        expect(val.valid).toBe(true);
        expect(val.warnings.some((w) => w.code === 'CAPACITY_EXCEEDED')).toBe(true);
        const shrink = evaluateSpaceCapacityReduction(SPACES[2], 20, [crowded], '2027-04-01');
        expect(shrink.hasImpact).toBe(true);
        expect(shrink.maxParticipantsFound).toBe(32);
      } else if (bucket === 7) {
        // Leap year validation boundary
        expect(validateStrictCalendarDate('2028-02-29').isValid).toBe(true);
        expect(validateStrictCalendarDate('2026-02-29').isValid).toBe(false);
      } else if (bucket === 8) {
        // Adjacent 0-minute gap reuse in same room with full equipment re-use
        const d = pickBusinessDate(8 + (i % 20));
        const first = makeRes({
          id: `ADJ_A_${i}`,
          fecha: d,
          espacio: 'SALÓN NORTE',
          horaInicio: '10:00',
          horaFin: '12:00',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const second = makeRes({
          id: `ADJ_B_${i}`,
          fecha: d,
          espacio: 'SALÓN NORTE',
          horaInicio: '12:00',
          horaFin: '14:00',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const res = validateReservationBusinessRules({
          candidates: [second],
          existingReservations: [first],
          spaces: SPACES,
          equipmentCatalog: EQUIPMENT,
          user: COORD_USER,
          mode: 'create'
        });
        expect(res.valid).toBe(true);
      } else {
        // Inactive/disabled space block does NOT block unrelated historical edit when keeping same untouched disabled space,
        // while moving INTO disabled space is blocked
        const d = pickBusinessDate(4 + (i % 15));
        const movingIntoDisabled = makeRes({ id: `MOV_DIS_${i}`, fecha: d, espacio: 'SALA INACTIVA' });
        const check = validateReservationBusinessRules({
          candidates: [movingIntoDisabled],
          existingReservations: [],
          spaces: SPACES,
          user: ADMIN_USER,
          mode: 'create'
        });
        expect(check.errors.some((e) => e.code === 'SPACE_DISABLED')).toBe(true);
      }
    });
  });

  // =========================================================================
  // 4. 100 CONCURRENCIA, TOPAMIENTOS Y CONTENCIÓN SIMULTÁNEA DE RECURSOS
  // =========================================================================
  describe('4. Concurrencia y contención simultánea de recursos (100 escenarios)', () => {
    const scenarios = Array.from({ length: 100 }, (_, i) => i);

    it.each(scenarios)('Simulación concurrente #%i detecta contención exacta', (i) => {
      const d = pickBusinessDate(i % 35);
      const pattern = i % 4;

      if (pattern === 0) {
        // Simultaneous two different rooms requesting combined > stock (Proyector stock = 2)
        const rA = makeRes({
          id: `CON_A_${i}`,
          fecha: d,
          espacio: 'AUDITORIO',
          horaInicio: '15:00',
          horaFin: '17:00',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const rB = makeRes({
          id: `CON_B_${i}`,
          fecha: d,
          espacio: 'SALA 1',
          horaInicio: '16:00',
          horaFin: '18:00',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 1 }]
        });
        const validation = validateReservationBusinessRules({
          candidates: [rB],
          existingReservations: [rA],
          spaces: SPACES,
          equipmentCatalog: EQUIPMENT,
          user: ADMIN_USER,
          mode: 'create'
        });
        expect(validation.valid).toBe(false);
        expect(validation.errors.some((e) => e.code === 'EQUIPMENT_STOCK_EXCEEDED')).toBe(true);

        const shortages = detectAllEquipmentShortages([rA, rB], EQUIPMENT);
        expect(shortages).toHaveLength(1);
        expect(shortages[0].deficit).toBe(1);
      } else if (pattern === 1) {
        // Intra-batch race condition: two candidates in the SAME batch overlap on room & hour
        const c1 = makeRes({ id: `BAT_1_${i}`, fecha: d, espacio: 'SALA 2', horaInicio: '10:00', horaFin: '11:30' });
        const c2 = makeRes({ id: `BAT_2_${i}`, fecha: d, espacio: 'SALA 2', horaInicio: '11:00', horaFin: '12:30' });
        const conflicts = detectBatchConflicts([c1, c2], []);
        expect(conflicts.length).toBeGreaterThan(0);
        const validation = validateReservationBusinessRules({
          candidates: [c1, c2],
          existingReservations: [],
          spaces: SPACES,
          user: COORD_USER,
          mode: 'create'
        });
        expect(validation.valid).toBe(false);
        expect(validation.errors.some((e) => e.code === 'SPACE_TIME_CONFLICT')).toBe(true);
      } else if (pattern === 2) {
        // Concurrent stale version conflict object preserves remote state identity
        const latest = makeRes({ id: `VER_${i}`, fecha: d, version: 4, descripcion: 'Versión remota más reciente' });
        const versionErr = new ReservationVersionError(latest);
        expect(versionErr.current?.version).toBe(4);
        expect(versionErr.current?.id).toBe(latest.id);
      } else {
        // Partial maintenance overlap on concurrent batch creation rejects immediately
        const block: SpaceBlock = {
          id: `MBLK_${i}`,
          espacio: 'AUDITORIO',
          fechaInicio: d,
          fechaFin: d,
          motivo: 'Obra eléctrica',
          descripcion: 'Corte tablero',
          todoElDia: false,
          horaInicio: '14:00',
          horaFin: '16:00',
          activo: true,
          createdBy: 'Admin',
          createdAt: '2026-10-01'
        };
        const cand = makeRes({ id: `MB_C_${i}`, fecha: d, espacio: 'AUDITORIO', horaInicio: '15:30', horaFin: '17:00' });
        const mConflicts = findMaintenanceBlockConflicts([cand], [block]);
        expect(mConflicts).toHaveLength(1);
        const validation = validateReservationBusinessRules({
          candidates: [cand],
          existingReservations: [],
          spaces: SPACES,
          spaceBlocks: [block],
          user: ADMIN_USER,
          mode: 'create'
        });
        expect(validation.errors.some((e) => e.code === 'MAINTENANCE_BLOCK_CONFLICT')).toBe(true);
      }
    });
  });

  // =========================================================================
  // 5. 100 REGRESIONES CRÍTICAS Y COHERENCIA TRANSVERSAL
  // =========================================================================
  describe('5. Regresiones críticas y coherencia entre módulos (100 escenarios)', () => {
    const scenarios = Array.from({ length: 100 }, (_, i) => i);

    it.each(scenarios)('Regresión crítica #%i garantiza coherencia transversal', async (i) => {
      const mode = i % 5;
      const baseDate = pickBusinessDate(i % 30);

      if (mode === 0) {
        // Cancelled / rejected / deleted records NEVER occupy rooms, equipment, conflicts or analytics totals
        const cancelled = makeRes({
          id: `CAN_${i}`,
          fecha: baseDate,
          espacio: 'SALA 1',
          estado: i % 2 === 0 ? 'cancelada' : 'rechazada',
          cantidadParticipantes: 50,
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const newActive = makeRes({
          id: `NEW_${i}`,
          fecha: baseDate,
          espacio: 'SALA 1',
          cantidadParticipantes: 15,
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const conflicts = detectAllConflicts([cancelled, newActive]);
        expect(conflicts).toHaveLength(0);
        const shortages = detectAllEquipmentShortages([cancelled, newActive], EQUIPMENT);
        expect(shortages).toHaveLength(0);
        const avail = calculateEquipmentAvailability(baseDate, 600, 690, [cancelled], EQUIPMENT);
        expect(avail.find((a) => a.item.id === 'EQ_PROY')?.availableQuantity).toBe(2);
        const summary = computeAnalyticsSummary([cancelled, newActive], SPACES);
        expect(summary.total).toBe(1);
        expect(summary.totalParticipantes).toBe(15);
      } else if (mode === 1) {
        // Replacement exception preservation when bulk-updating series
        const orig = makeRes({
          id: `ORIG_${i}`,
          fecha: baseDate,
          serieRecurrente: `SER_${i}`,
          recurrenteId: `SER_${i}`
        });
        const repl = makeRes({
          id: `REPL_${i}`,
          fecha: baseDate,
          tipoActividad: 'ACTIVIDAD EXCEPCIONAL',
          descripcion: 'Reemplazo único'
        });
        const batch = buildReplacementBatch(orig, repl, repl.id, 'Feria vecinal', 3);
        expect(batch.updatedReservations).toHaveLength(2);
        expect(batch.updatedReservations.find((r) => r.id === orig.id)?.estado).toBe('cancelada');
        const preserved = preserveReplacementExceptions([orig], batch.updatedReservations);
        expect(preserved).toHaveLength(0);
      } else if (mode === 2) {
        // CSV formula neutralization + isolated backup restore does not alter runtime arrays
        const rawFormula = ['=SUM(A1:A2)', '+1234', '-CMD', '@IMPORT'][i % 4];
        const safe = escapeCsvCell(rawFormula);
        expect(safe.startsWith('"=') || safe.startsWith('"') || safe.startsWith("'")).toBe(true);
        const payload = [makeRes({ id: `BKP_${i}`, fecha: baseDate })];
        const backupData = {
          reservas: payload,
          espacios: [],
          tiposPrestamo: [],
          tiposActividad: [],
          equipamiento: [],
          usuarios: [],
          calificaciones: [],
          bloqueos: []
        };
        const serialized = JSON.stringify(backupData);
        const checksum = await backupChecksum(serialized);
        const snapshot = await simulateBackupRestoreInIsolation({
          id: `BKP_${i}`,
          data: backupData,
          checksum,
          tamanoBytes: new TextEncoder().encode(serialized).byteLength,
          totalReservas: 1,
          totalEspacios: 0,
          totalEquipamiento: 0,
          totalUsuarios: 0,
          totalCalificaciones: 0
        });
        expect(snapshot.valid).toBe(true);
        expect(snapshot.entityCounts.reservas).toBe(1);
        expect(checksum.startsWith('SHA256_')).toBe(true);
      } else if (mode === 3) {
        // Editing existing non-schedule fields keeps untouched slot valid without self-conflict
        const existing = makeRes({
          id: `SELF_${i}`,
          fecha: baseDate,
          espacio: 'AUDITORIO',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const edited = { ...existing, comentarios: `Nota actualizada ${i}` };
        const res = validateReservationBusinessRules({
          candidates: [edited],
          existingReservations: [existing],
          spaces: SPACES,
          equipmentCatalog: EQUIPMENT,
          user: COORD_USER,
          mode: 'edit',
          previousById: new Map([[existing.id, existing]]),
          excludeReservationIds: [edited.id]
        });
        expect(res.valid).toBe(true);
      } else {
        // Cross-check: metrics promedioParticipantes handles zero and rounding consistently
        const r1 = makeRes({ id: `M1_${i}`, fecha: baseDate, cantidadParticipantes: 10, realizada: 'Sí' });
        const r2 = makeRes({
          id: 'M2_' + i, fecha: addChileCalendarDays(baseDate, 1), cantidadParticipantes: 15, realizada: 'No',
          checkInRegistro: { estado: 'No', participantesReales: 0, registradoPor: 'Operación QA', fechaHora: baseDate + 'T15:00:00Z' },
        });
        const r3 = makeRes({ id: 'M3_' + i, fecha: addChileCalendarDays(baseDate, 2), estado: 'cancelada', cantidadParticipantes: 100 });
        const summary = computeAnalyticsSummary([r1, r2, r3], SPACES);
        expect(summary.total).toBe(2);
        expect(summary.totalParticipantes).toBe(25);
        expect(summary.promedioParticipantes).toBe(12.5);
        expect(summary.realizadasCount).toBe(1);
        expect(summary.noAsistidasCount).toBe(1);
        expect(summary.canceladasCount).toBe(1);
      }
    });
  });
});
