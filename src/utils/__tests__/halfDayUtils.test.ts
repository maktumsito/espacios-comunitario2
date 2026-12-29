import { describe, it, expect, beforeEach } from 'vitest';
import {
  HALF_DAY_CUTOFF_TIME,
  getChileanHalfDayInfo,
  getChileanHolidayInfo,
  getOfficialChileanHalfDays,
  isReservationBlockedByHalfDay,
  isReservationHalfDayCleanupTarget,
  isScheduleAfterHalfDayCutoff,
  setManualHalfDays,
} from '../holidayUtils';
import { computeRoomDayFreeSlots } from '../spaceAvailability';
import type { Reservation } from '../../types';

const makeReservation = (overrides: Partial<Reservation> = {}): Reservation => ({
  id: 'res_test_1',
  fecha: '2026-12-24',
  horaInicio: '14:00',
  horaFin: '16:00',
  espacio: 'SALÓN AUDITÓRIUM',
  responsable: 'Equipo Municipal',
  tipoActividad: 'Reunión',
  tipoPrestamo: 'Institucional',
  descripcion: 'Actividad de prueba',
  actividadRecurrente: 'No',
  estado: 'activa',
  ...overrides,
});

describe('Chilean public-sector half-days (media jornada 13:30)', () => {
  beforeEach(() => {
    setManualHalfDays([]);
  });

  it('includes the 3 statutory Chilean dates (17 Sep, 24 Dec, 31 Dec) when 17 Sep is not a full holiday', () => {
    // In 2026, Sep 18 is Friday -> Sep 17 is NOT a full holiday, so it is a statutory half-day.
    const official2026 = getOfficialChileanHalfDays(2026);
    expect(official2026.map((d) => d.date)).toEqual(['2026-09-17', '2026-12-24', '2026-12-31']);
    expect(official2026.every((d) => d.cutoffTime === HALF_DAY_CUTOFF_TIME)).toBe(true);
  });

  it('lets full national holidays take precedence over 17 Sep when Ley 20.215 makes Sep 17 a full holiday', () => {
    // In 2029, Sep 18 is Tuesday -> Sep 17 is a full holiday (Fiestas Patrias puente).
    expect(getChileanHolidayInfo('2029-09-17')).not.toBeNull();
    expect(getChileanHalfDayInfo('2029-09-17')).toBeNull();
    expect(getOfficialChileanHalfDays(2029).map((d) => d.date)).toEqual(['2029-12-24', '2029-12-31']);
  });

  it('supports adding and removing manual half-day dates while keeping full holiday precedence', () => {
    setManualHalfDays([
      { id: 'm1', date: '2026-04-02', name: 'Jornada Administrativa Interna' },
      { id: 'm2', date: '2026-12-25', name: 'No debe sobreescribir Navidad' },
    ]);

    const manual = getChileanHalfDayInfo('2026-04-02');
    expect(manual).not.toBeNull();
    expect(manual?.source).toBe('manual');
    expect(manual?.name).toBe('Jornada Administrativa Interna');
    expect(manual?.cutoffTime).toBe('13:30');

    // Dec 25 is Christmas (full holiday) -> never treated as half-day
    expect(getChileanHolidayInfo('2026-12-25')).not.toBeNull();
    expect(getChileanHalfDayInfo('2026-12-25')).toBeNull();
  });

  it('blocks scheduling after 13:30 while allowing reservations ending at or before 13:30', () => {
    expect(isScheduleAfterHalfDayCutoff('09:00', '13:30')).toBe(false);
    expect(isScheduleAfterHalfDayCutoff('08:30', '12:00')).toBe(false);
    expect(isScheduleAfterHalfDayCutoff('12:00', '14:00')).toBe(true);
    expect(isScheduleAfterHalfDayCutoff('13:30', '15:00')).toBe(true);
    expect(isScheduleAfterHalfDayCutoff('11:00', '01:00', true)).toBe(true);

    expect(isReservationBlockedByHalfDay({ fecha: '2026-12-24', horaInicio: '09:00', horaFin: '13:30' })).toBeNull();
    expect(isReservationBlockedByHalfDay({ fecha: '2026-12-24', horaInicio: '12:00', horaFin: '14:00' })).not.toBeNull();
    expect(isReservationBlockedByHalfDay({ fecha: '2026-12-24', horaInicio: '13:30', horaFin: '15:00' })).not.toBeNull();
    expect(isReservationBlockedByHalfDay({ fecha: '2026-12-23', horaInicio: '14:00', horaFin: '16:00' })).toBeNull();
  });

  it('targets ONLY active unauthorized reservations starting at or after 13:30 for automatic cleanup', () => {
    // Starts at 13:30 -> DELETE
    expect(isReservationHalfDayCleanupTarget(makeReservation({ horaInicio: '13:30', horaFin: '15:00' }))).toBe(true);
    // Starts after 13:30 -> DELETE
    expect(isReservationHalfDayCleanupTarget(makeReservation({ horaInicio: '15:00', horaFin: '17:00' }))).toBe(true);
    // Starts BEFORE 13:30 and ends after 13:30 (e.g. 12:00-15:00) -> DO NOT DELETE (user choice)
    expect(isReservationHalfDayCleanupTarget(makeReservation({ horaInicio: '12:00', horaFin: '15:00' }))).toBe(false);
    // Authorized with CCD -> DO NOT DELETE
    expect(
      isReservationHalfDayCleanupTarget(makeReservation({ horaInicio: '14:00', horaFin: '16:00', mediaJornadaAutorizada: true })),
    ).toBe(false);
    // Cancelled reservation -> DO NOT DELETE
    expect(
      isReservationHalfDayCleanupTarget(makeReservation({ horaInicio: '14:00', horaFin: '16:00', estado: 'cancelada' })),
    ).toBe(false);
    // Normal working day -> DO NOT DELETE
    expect(
      isReservationHalfDayCleanupTarget(makeReservation({ fecha: '2026-12-23', horaInicio: '14:00', horaFin: '16:00' })),
    ).toBe(false);
  });

  it('caps computed free availability slots at 13:30 on half-day dates', () => {
    const summary = computeRoomDayFreeSlots('SALÓN AUDITÓRIUM', '2026-12-24', [], []);
    expect(summary.isHalfDay).toBe(true);
    expect(summary.halfDayCutoffTime).toBe('13:30');
    expect(summary.slots).toHaveLength(1);
    expect(summary.slots[0].startTime).toBe('08:30');
    expect(summary.slots[0].endTime).toBe('13:30');
  });
});
