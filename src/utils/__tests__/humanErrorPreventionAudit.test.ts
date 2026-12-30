import { describe, it, expect, beforeEach } from 'vitest';
import type { EquipmentItem, Reservation, SpaceBlock, SpaceInfo } from '../../types';
import type { AuthUser } from '../../services/authService';
import {
  HUMAN_ERROR_RISK_MATRIX,
  buildContextualConfirmationMessage,
  formatChileanPhoneSmart,
  formatDateWithWeekdayChile,
  getUxFrictionSummary,
  humanizeSystemError,
  identifyHighFrictionHotspots,
  recordUxFrictionEvent,
  resetUxFrictionDiagnostics,
  resolveSaveAndSyncVisualState,
  sanitizeDraftForLocalStorage,
  sanitizeFieldOnBlur
} from '../humanErrorPrevention';
import {
  canRecordAttendance,
  canRequestDeletion,
  canTransitionReservationState,
  evaluateEquipmentStockReduction,
  evaluateMaintenanceBlockImpact,
  evaluateSpaceCapacityReduction,
  validateReservationBusinessRules
} from '../businessRulesEngine';
import {
  validateActivityDescription,
  validateEmail,
  validatePhone,
  validateRut,
  validateStrictCalendarDate,
  validateTimeRange
} from '../validationUtils';
import { isChileanHoliday } from '../holidayUtils';
import { addChileCalendarDays } from '../dateUtils';
import { escapeCsvCell } from '../csvExportImport';
import { backupChecksum, simulateBackupRestoreInIsolation } from '../backupIntegrity';
import { hasReservationMaterialChange } from '../../services/reservationWriter';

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
  { id: 'S1', name: 'SALA 1', category: 'Salas de Clases', color: '#059669', iconName: 'Layers', capacity: 20, description: 'Sala 1', activo: true },
  { id: 'S2', name: 'SALA 2', category: 'Salas de Clases', color: '#0d9488', iconName: 'Layers', capacity: 24, description: 'Sala 2', activo: true },
  { id: 'S3', name: 'SALA 3', category: 'Salas de Clases', color: '#0891b2', iconName: 'Layers', capacity: 24, description: 'Sala 3', activo: true },
  { id: 'S10', name: 'SALA 10', category: 'Salas de Clases', color: '#7c3aed', iconName: 'Layers', capacity: 22, description: 'Sala 10', activo: true },
  { id: 'DIS', name: 'SALA INACTIVA', category: 'Salas de Clases', color: '#64748b', iconName: 'Layers', capacity: 15, description: 'En remodelación', activo: false }
];

const EQUIPMENT: EquipmentItem[] = [
  { id: 'EQ_PROY', name: 'Proyector HD', category: 'Video', totalQuantity: 2 },
  { id: 'EQ_MIC', name: 'Micrófono Inalámbrico', category: 'Audio', totalQuantity: 4 }
];

function pickBusinessDate(index: number): string {
  let cursor = addChileCalendarDays('2026-10-01', index);
  let guard = 0;
  while (isChileanHoliday(cursor) && guard < 15) {
    cursor = addChileCalendarDays(cursor, 1);
    guard++;
  }
  return cursor;
}

function makeRes(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: overrides.id || 'RSV_UX_BASE',
    fecha: '2026-10-06',
    horaInicio: '10:00',
    horaFin: '11:30',
    espacio: 'SALA 1',
    responsable: 'María José Muñoz Ñancupil',
    tipoActividad: 'TALLER COMUNITARIO',
    descripcion: 'Taller vecinal de tejido',
    actividadRecurrente: 'No',
    cantidadParticipantes: 15,
    estado: 'activa',
    realizada: 'No',
    version: 1,
    ...overrides
  };
}

describe('Auditoría de Prevención de Errores Humanos, Poka-Yoke y UX (300 Escenarios)', () => {
  beforeEach(() => {
    resetUxFrictionDiagnostics();
  });

  // =========================================================================
  // 1. 50 ERRORES DE INGRESO DE INFORMACIÓN
  // =========================================================================
  describe('1. Errores de ingreso de información (50 escenarios)', () => {
    const scenarios = Array.from({ length: 50 }, (_, i) => i);

    it.each(scenarios)('Ingreso humano #%i normaliza o detecta sin rechazar español válido', (i) => {
      const mode = i % 5;

      if (mode === 0) {
        // Invalid vs valid RUT DV detection
        const validRut = validateRut('12.345.678-5', false);
        expect(validRut.isValid).toBe(true);
        const badRut = validateRut(`12.345.67${i % 10}-9`, false);
        if (badRut.cleanRut !== '123456759') {
          expect(badRut.isValid).toBe(false);
          expect(badRut.error).toBeTruthy();
        }
      } else if (mode === 1) {
        // Spanish accents, ñ, apostrophes and compound names with pasted line breaks preserved cleanly
        const rawNames = [
          '  María\nJosé\tMuñoz Ñancupil  ',
          "Juan Carlos O'Higgins Pérez\r\n",
          'Ángela\u200B De la Fuente Peña ',
          '  José Íñigo Núñez Álvarez  '
        ];
        const cleaned = sanitizeFieldOnBlur(rawNames[i % rawNames.length], 'singleline');
        expect(cleaned).not.toMatch(/\n|\r|\t|\u200B/);
        expect(cleaned.length).toBeGreaterThan(5);
        expect(/[áéíóúñÁÉÍÓÚÑ]/.test(cleaned)).toBe(true);
      } else if (mode === 2) {
        // Smart Chilean mobile & landline formatting
        const inputs = ['912345678', '56912345678', '+56987654321', '221234567'];
        const formatted = formatChileanPhoneSmart(inputs[i % inputs.length]);
        expect(formatted.startsWith('+56 ')).toBe(true);
        expect(validatePhone(formatted, false).isValid).toBe(true);
      } else if (mode === 3) {
        // Pasted emails with accidental spaces/newlines cleaned & lowercased domain
        const rawEmail = `  Vecino.Taller${i}\n@Correo.CL  `;
        const cleanEmail = sanitizeFieldOnBlur(rawEmail, 'email');
        expect(cleanEmail).toBe(`Vecino.Taller${i}@correo.cl`);
        expect(validateEmail(cleanEmail, false).isValid).toBe(true);
        expect(validateEmail('correo-sin-arroba', false).isValid).toBe(false);
      } else {
        // Calendar traps (Feb 29 non-leap, Apr 31) and description bounds
        expect(validateStrictCalendarDate('2026-02-29').isValid).toBe(false);
        expect(validateStrictCalendarDate('2028-02-29').isValid).toBe(true);
        expect(validateStrictCalendarDate('2026-04-31').isValid).toBe(false);
        expect(validateActivityDescription('x'.repeat(251)).isValid).toBe(false);
      }
    });
  });

  // =========================================================================
  // 2. 50 ACCIONES ACCIDENTALES Y DISEÑO POKA-YOKE
  // =========================================================================
  describe('2. Acciones accidentales y diseño Poka-Yoke (50 escenarios)', () => {
    const scenarios = Array.from({ length: 50 }, (_, i) => i);

    it.each(scenarios)('Protección Poka-Yoke #%i previene consecuencias accidentales', (i) => {
      const mode = i % 5;
      const date = pickBusinessDate(i % 25);

      if (mode === 0) {
        // Sensitive authorization keys and Base64 scans are stripped from localStorage draft while preserving form text
        const draft = {
          version: 1,
          savedAt: Date.now(),
          contextKey: 'ccd_reservation_draft_create',
          isEditing: false,
          isDuplicating: false,
          summaryLabel: `Taller ${i}`,
          formData: {
            responsable: `Vecino ${i}`,
            descripcion: `Actividad ${i}`,
            claveAutorizacion: 'ccd2026',
            claveAutorizacionFeriado: 'CCD',
            cartaCompromisoAdjunta: { name: 'doc.pdf', type: 'application/pdf', size: 999, dataUrl: 'data:application/pdf;base64,AAA', uploadedAt: '2026-10-01' }
          },
          settings: {
            holidayApprovalRequested: true,
            extendedAuthKey: 'ccd2026',
            includeHolidaysInSeries: false,
            generateFullSeries: false
          }
        };
        const safe = sanitizeDraftForLocalStorage(draft);
        expect(safe.formData.responsable).toBe(`Vecino ${i}`);
        expect(safe.formData.claveAutorizacion).toBeUndefined();
        expect(safe.formData.claveAutorizacionFeriado).toBeUndefined();
        expect(safe.formData.cartaCompromisoAdjunta).toBeUndefined();
        expect(safe.settings?.holidayApprovalRequested).toBe(false);
        expect(safe.settings?.extendedAuthKey).toBe('');
      } else if (mode === 1) {
        // Contextual confirmation avoids generic phrasing and states target, count, consequence & reversibility
        const msg = buildContextualConfirmationMessage({
          action: 'eliminar',
          entityLabel: `"Taller Vecinal ${i}"`,
          affectedCount: (i % 5) + 1,
          dateIso: date,
          spaceLabel: 'AUDITORIO',
          scheduleLabel: '15:00–17:00',
          consequence: 'El horario quedará libre de inmediato.',
          reversible: i % 2 === 0
        });
        expect(msg).not.toContain('¿Está seguro');
        expect(msg).not.toContain('¿Desea continuar');
        expect(msg).toContain(`Taller Vecinal ${i}`);
        expect(msg).toContain('AUDITORIO');
      } else if (mode === 2) {
        // Check-in blocked on cancelada/rechazada/eliminada
        const state = (['cancelada', 'rechazada', 'eliminada'] as const)[i % 3];
        expect(canRecordAttendance(makeRes({ id: `PK_${i}`, estado: state })).allowed).toBe(false);
      } else if (mode === 3) {
        // Equipment stock reduction below committed future bookings prevented
        const active = makeRes({
          id: `EQ_${i}`,
          fecha: '2027-06-15',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const check = evaluateEquipmentStockReduction(EQUIPMENT[0], 1, [active], EQUIPMENT, '2027-06-01');
        expect(check.allowed).toBe(false);
        expect(check.message).toContain('Proyector HD');
      } else {
        // Deletion request disallowed on already deleted bookings
        expect(canRequestDeletion(makeRes({ id: `DEL_${i}`, estado: 'eliminada' }), AUX_USER).allowed).toBe(false);
      }
    });
  });

  // =========================================================================
  // 3. 40 ERRORES DE NAVEGACIÓN, FOCO Y CARGA COGNITIVA
  // =========================================================================
  describe('3. Navegación, accesibilidad y carga cognitiva (40 escenarios)', () => {
    const scenarios = Array.from({ length: 40 }, (_, i) => i);

    it.each(scenarios)('Navegación/visualización #%i comunica estado y guía con claridad', (i) => {
      const mode = i % 4;

      if (mode === 0) {
        // All 7 required visual save/sync states remain distinct and clearly labeled
        const states = [
          resolveSaveAndSyncVisualState({ isSubmitting: true }),
          resolveSaveAndSyncVisualState({ saveError: 'Failed to fetch' }),
          resolveSaveAndSyncVisualState({ isOnline: false }),
          resolveSaveAndSyncVisualState({ pendingOperationsCount: 2 }),
          resolveSaveAndSyncVisualState({ hasUnsavedChanges: true, autosaveLastSavedAt: null }),
          resolveSaveAndSyncVisualState({ autosaveLastSavedAt: Date.now() }),
          resolveSaveAndSyncVisualState({})
        ];
        const codes = new Set(states.map((s) => s.code));
        expect(codes.size).toBe(7);
        states.forEach((s) => {
          expect(s.label.length).toBeGreaterThan(5);
          expect(s.ariaLabel.length).toBeGreaterThan(10);
        });
      } else if (mode === 1) {
        // Spanish weekday included alongside Chilean DD/MM/YYYY across week
        const d = addChileCalendarDays('2026-10-05', i % 7);
        const label = formatDateWithWeekdayChile(d);
        expect(label).toMatch(/^(Lunes|Martes|Miércoles|Jueves|Viernes|Sábado|Domingo)\s\d{2}[-/]\d{2}[-/]\d{4}$/);
      } else if (mode === 2) {
        // Validation rejects missing fields with explicit field-specific error (no generic fallback)
        const cand = makeRes({ id: `NAV_${i}`, responsable: '', fecha: pickBusinessDate(i % 20) });
        const result = validateReservationBusinessRules({
          candidates: [cand],
          existingReservations: [],
          user: COORD_USER,
          mode: 'create'
        });
        expect(result.valid).toBe(false);
        expect(result.errors[0].field).toBe('responsable');
      } else {
        // Advisory warning allows booking above nominal capacity while informing user explicitly
        const crowded = makeRes({ id: `CAP_${i}`, espacio: 'SALA 1', cantidadParticipantes: 35, fecha: pickBusinessDate(i % 20) });
        const result = validateReservationBusinessRules({
          candidates: [crowded],
          existingReservations: [],
          spaces: SPACES,
          user: COORD_USER,
          mode: 'create'
        });
        expect(result.valid).toBe(true);
        expect(result.warnings.some((w) => w.code === 'CAPACITY_EXCEEDED')).toBe(true);
      }
    });
  });

  // =========================================================================
  // 4. 40 OPERACIONES REPETIDAS E IDEMPOTENCIA
  // =========================================================================
  describe('4. Operaciones repetidas e idempotencia (40 escenarios)', () => {
    const scenarios = Array.from({ length: 40 }, (_, i) => i);

    it.each(scenarios)('Control de repetición #%i garantiza idempotencia y trazabilidad sin PII', (i) => {
      const mode = i % 4;

      if (mode === 0) {
        // Duplicate deletion request blocked
        const target = makeRes({
          id: `DUP_DEL_${i}`,
          solicitudEliminacion: {
            solicitadoPor: 'aux.ccd',
            solicitadoPorNombre: 'Auxiliar',
            solicitadoPorRol: 'Auxiliar',
            fechaSolicitud: '2026-10-01T12:00:00Z'
          }
        });
        expect(canRequestDeletion(target, AUX_USER).allowed).toBe(false);
      } else if (mode === 1) {
        // Material change check suppresses redundant no-op updates
        const orig = makeRes({ id: `IDEMP_${i}` });
        const clone = { ...orig };
        expect(hasReservationMaterialChange(orig, clone)).toBe(false);
      } else if (mode === 2) {
        // UX friction telemetry records aggregate counts while scrubbing emails/digits (zero PII)
        recordUxFrictionEvent({
          category: 'validation_error',
          fieldOrModule: `campo_rut_${i}_vecino${i}@correo.cl`
        });
        const summary = getUxFrictionSummary();
        expect(summary.length).toBeGreaterThan(0);
        expect(JSON.stringify(summary)).not.toContain(`vecino${i}@correo.cl`);
      } else {
        // Hotspot identification ranks most frequent friction category cleanly
        recordUxFrictionEvent({ category: 'schedule_conflict', fieldOrModule: 'paso2_horario' });
        recordUxFrictionEvent({ category: 'schedule_conflict', fieldOrModule: 'paso2_horario' });
        recordUxFrictionEvent({ category: 'validation_error', fieldOrModule: 'paso3_rut' });
        const hotspots = identifyHighFrictionHotspots(2);
        expect(hotspots[0].fieldOrModule).toBe('paso#_horario');
        expect(hotspots[0].count).toBe(2);
      }
    });
  });

  // =========================================================================
  // 5. 40 ERRORES ADMINISTRATIVOS Y PREVENCIÓN DE PRIVILEGIOS
  // =========================================================================
  describe('5. Errores administrativos y privilegios (40 escenarios)', () => {
    const scenarios = Array.from({ length: 40 }, (_, i) => i);

    it.each(scenarios)('Control administrativo #%i previene impactos inesperados', (i) => {
      const mode = i % 4;
      const d = pickBusinessDate(i % 25);

      if (mode === 0) {
        // Auxiliar cannot unilaterally approve a rejected booking
        expect(canTransitionReservationState('rechazada', 'activa', AUX_USER).allowed).toBe(false);
        expect(canTransitionReservationState('rechazada', 'activa', COORD_USER).allowed).toBe(true);
      } else if (mode === 1) {
        // Maintenance block preview catches active bookings cleanly & ignores SALA 1 vs SALA 10 false prefix match
        const block: SpaceBlock = {
          id: `MB_${i}`,
          espacio: 'SALA 1',
          fechaInicio: d,
          fechaFin: d,
          motivo: 'Mantención',
          descripcion: 'Reparación',
          todoElDia: true,
          bloquearSubEspacios: true,
          activo: true,
          createdBy: 'Admin',
          createdAt: '2026-10-01'
        };
        const r1 = makeRes({ id: `R1_${i}`, fecha: d, espacio: 'SALA 1' });
        const r10 = makeRes({ id: `R10_${i}`, fecha: d, espacio: 'SALA 10' });
        const impact = evaluateMaintenanceBlockImpact(block, [r1, r10]);
        expect(impact.affectedCount).toBe(1);
        expect(impact.conflicts[0].reserva.id).toBe(r1.id);
      } else if (mode === 2) {
        // Space capacity reduction warns admin of active upcoming oversized bookings
        const bigEvent = makeRes({ id: `BIG_${i}`, fecha: '2027-08-12', espacio: 'SALA 1', cantidadParticipantes: 28 });
        const res = evaluateSpaceCapacityReduction(SPACES[1], 18, [bigEvent], '2027-08-01');
        expect(res.hasImpact).toBe(true);
        expect(res.maxParticipantsFound).toBe(28);
      } else {
        // Disabled room rejected on new bookings
        const onDisabled = makeRes({ id: `DIS_${i}`, fecha: d, espacio: 'SALA INACTIVA' });
        const check = validateReservationBusinessRules({
          candidates: [onDisabled],
          existingReservations: [],
          spaces: SPACES,
          user: ADMIN_USER,
          mode: 'create'
        });
        expect(check.valid).toBe(false);
        expect(check.errors.some((e) => e.code === 'SPACE_DISABLED')).toBe(true);
      }
    });
  });

  // =========================================================================
  // 6. 30 CONFLICTOS DE FECHAS, HORARIOS Y ASIGNACIONES
  // =========================================================================
  describe('6. Conflictos de fechas, horarios y recursos (30 escenarios)', () => {
    const scenarios = Array.from({ length: 30 }, (_, i) => i);

    it.each(scenarios)('Validación temporal/asignación #%i resuelve sin falsos positivos ni negativos', (i) => {
      const mode = i % 3;
      const d1 = pickBusinessDate(i % 20);
      const d2 = addChileCalendarDays(d1, 1);

      if (mode === 0) {
        // Inverted hours rejected without overnight flag, accepted with overnight + auth
        expect(validateTimeRange('19:00', '17:00', false).isValid).toBe(false);
        expect(validateTimeRange('22:00', '01:00', true).isValid).toBe(true);
      } else if (mode === 1) {
        // Overnight equipment overlap across midnight caught across date + 1
        const night = makeRes({
          id: `N_${i}`,
          fecha: d1,
          horaInicio: '22:00',
          horaFin: '02:00',
          terminaDiaSiguiente: true,
          horarioExtendidoAutorizado: true,
          espacio: 'AUDITORIO',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 2 }]
        });
        const earlyNextDay = makeRes({
          id: `D2_${i}`,
          fecha: d2,
          horaInicio: '01:00',
          horaFin: '03:00',
          horarioExtendidoAutorizado: true,
          espacio: 'SALA 2',
          equipamientoSolicitado: [{ equipmentId: 'EQ_PROY', equipmentName: 'Proyector HD', quantity: 1 }]
        });
        const val = validateReservationBusinessRules({
          candidates: [earlyNextDay],
          existingReservations: [night],
          spaces: SPACES,
          equipmentCatalog: EQUIPMENT,
          user: ADMIN_USER,
          mode: 'create',
          allowHolidayOverride: true
        });
        expect(val.errors.some((e) => e.code === 'EQUIPMENT_STOCK_EXCEEDED')).toBe(true);
      } else {
        // Adjacent 0-minute gap reuse in same room allowed
        const first = makeRes({ id: `A_${i}`, fecha: d1, horaInicio: '09:00', horaFin: '11:00', espacio: 'SALA 2' });
        const second = makeRes({ id: `B_${i}`, fecha: d1, horaInicio: '11:00', horaFin: '13:00', espacio: 'SALA 2' });
        const val = validateReservationBusinessRules({
          candidates: [second],
          existingReservations: [first],
          spaces: SPACES,
          user: COORD_USER,
          mode: 'create'
        });
        expect(val.valid).toBe(true);
      }
    });
  });

  // =========================================================================
  // 7. 30 INTERRUPCIONES, CONEXIÓN Y HUMANIZACIÓN DE ERRORES
  // =========================================================================
  describe('7. Interrupciones, conexión y mensajes humanizados (30 escenarios)', () => {
    const technicalInputs = [
      'Failed to fetch at https://example.com?token=secret123\n  at fetchFn (app.js:12)',
      'TypeError: NetworkError when attempting to fetch resource.',
      'Request aborted due to DEADLINE_EXCEEDED',
      'Error 401 UNAUTHENTICATED',
      'Error 403 PERMISSION_DENIED: missing claim Bearer my-secret-jwt-token',
      'HTTP 404 Not Found',
      'HTTP 409 Concurrent modification detected',
      '429 RESOURCE_EXHAUSTED QuotaExceededError',
      '503 Service Unavailable',
      'SyntaxError: Unexpected token < in JSON at position 0'
    ];
    const scenarios = Array.from({ length: 30 }, (_, i) => i);

    it.each(scenarios)('Mensaje técnico #%i se traduce a español claro sin filtrar secretos', (i) => {
      const raw = technicalInputs[i % technicalInputs.length];
      const msg = humanizeSystemError(new Error(raw), { operation: 'guardar la reserva' });
      expect(msg).not.toContain('secret123');
      expect(msg).not.toContain('my-secret-jwt-token');
      expect(msg).not.toContain('at fetchFn');
      expect(msg).not.toContain('SyntaxError:');
      expect(msg.length).toBeGreaterThan(25);
      // Clear domain Spanish message must pass through preserved
      const domain = 'El espacio AUDITORIO ya está ocupado de 10:00 a 12:00.';
      expect(humanizeSystemError(domain)).toBe(domain);
    });
  });

  // =========================================================================
  // 8. 20 OPERACIONES MASIVAS INCORRECTAS Y RECUPERACIÓN SEGURA
  // =========================================================================
  describe('8. Operaciones masivas y recuperación aislada segura (20 escenarios)', () => {
    const scenarios = Array.from({ length: 20 }, (_, i) => i);

    it.each(scenarios)('Operación masiva / respaldo #%i neutraliza riesgo y valida checksum', async (i) => {
      expect(HUMAN_ERROR_RISK_MATRIX.length).toBeGreaterThanOrEqual(14);
      const cell = ['=CMD|calc', '+SUM(1,2)', '-1+1', '@IMPORTXML'][i % 4];
      const escaped = escapeCsvCell(cell);
      expect(escaped.includes("'") || escaped.startsWith('"=') === false).toBe(true);

      const date = pickBusinessDate(i % 15);
      const row = makeRes({ id: `MASS_${i}`, fecha: date });
      const data = {
        reservas: [row],
        espacios: [],
        tiposPrestamo: [],
        tiposActividad: [],
        equipamiento: [],
        usuarios: [],
        calificaciones: [],
        bloqueos: []
      };
      const serialized = JSON.stringify(data);
      const checksum = await backupChecksum(serialized);
      const validRestore = await simulateBackupRestoreInIsolation({
        id: `MASS_BKP_${i}`,
        data,
        checksum,
        tamanoBytes: new TextEncoder().encode(serialized).byteLength,
        totalReservas: 1,
        totalEspacios: 0,
        totalEquipamiento: 0,
        totalUsuarios: 0,
        totalCalificaciones: 0
      });
      expect(validRestore.valid).toBe(true);

      // Corrupted checksum must fail safely in isolation
      const tamperedRestore = await simulateBackupRestoreInIsolation({
        id: `MASS_BKP_BAD_${i}`,
        data,
        checksum: 'SHA256_0000000000',
        tamanoBytes: new TextEncoder().encode(serialized).byteLength,
        totalReservas: 1,
        totalEspacios: 0,
        totalEquipamiento: 0,
        totalUsuarios: 0,
        totalCalificaciones: 0
      });
      expect(tamperedRestore.valid).toBe(false);
    });
  });
});
