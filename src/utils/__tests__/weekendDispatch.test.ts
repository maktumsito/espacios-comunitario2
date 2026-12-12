import { describe, expect, it } from 'vitest';
import { isWeekendDispatchDue, normalizeWeekendSchedule } from '../weekendDispatch';
import { calculateActivityDatesForDispatchDate } from '../../services/gmailDispatchService';

describe('Friday weekend dispatch', () => {
  it('prepares an inactive Friday schedule without an expiration', () => {
    expect(normalizeWeekendSchedule()).toMatchObject({
      enabled: false, diasSemana: [5], horaEnvio: '08:30',
      fechaInicio: '', fechaFin: '', alcanceActividades: 'fin_de_semana',
      diasActividadesEspecificos: [6, 0], attachDailyPdfs: true
    });
  });

  it('preserves configured weekdays, scope, PDF preference and delivery state', () => {
    const normalized = normalizeWeekendSchedule({
      enabled: true, diasSemana: [1, 3], horaEnvio: '10:15',
      fechaInicio: '2025-01-01', fechaFin: '2025-04-01', duracionMeses: 3,
      alcanceActividades: 'semana_en_curso', diasActividadesEspecificos: [1],
      attachDailyPdfs: false, ultimoEnvio: '2026-11-27T13:15:00Z',
      ...{ ultimaFechaDespacho: '2026-11-27' }
    });
    expect(normalized).toMatchObject({
      enabled: true, diasSemana: [1, 3], horaEnvio: '10:15',
      fechaInicio: '2025-01-01', fechaFin: '2025-04-01', alcanceActividades: 'semana_en_curso',
      diasActividadesEspecificos: [1], attachDailyPdfs: false,
      ultimoEnvio: '2026-11-27T13:15:00Z', ultimaFechaDespacho: '2026-11-27'
    });
    expect(isWeekendDispatchDue(normalized, new Date('2026-12-04T13:15:00Z'))).toBe(false);
    expect(isWeekendDispatchDue(normalized, new Date('2026-12-02T13:15:00Z'))).toBe(true);
  });

  it('uses Friday and the configured time in Santiago in summer and winter', () => {
    const schedule = normalizeWeekendSchedule({ enabled: true });
    expect(isWeekendDispatchDue(schedule, new Date('2026-12-04T11:29:00Z'))).toBe(false);
    expect(isWeekendDispatchDue(schedule, new Date('2026-12-04T11:30:00Z'))).toBe(true);
    expect(isWeekendDispatchDue(schedule, new Date('2026-07-03T12:29:00Z'))).toBe(false);
    expect(isWeekendDispatchDue(schedule, new Date('2026-07-03T12:30:00Z'))).toBe(true);
    expect(isWeekendDispatchDue(schedule, new Date('2026-12-03T15:00:00Z'))).toBe(false);
    expect(isWeekendDispatchDue(schedule, new Date('2026-12-05T15:00:00Z'))).toBe(false);
    expect(isWeekendDispatchDue(schedule, new Date('2026-12-05T01:00:00Z'))).toBe(true);
    expect(isWeekendDispatchDue(normalizeWeekendSchedule(), new Date('2026-12-04T11:30:00Z'))).toBe(false);
  });

  it('deduplicates using the Santiago delivery date or legacy timestamp', () => {
    const now = new Date('2026-12-04T15:00:00Z');
    expect(isWeekendDispatchDue(normalizeWeekendSchedule({ enabled: true, ...{ ultimaFechaDespacho: '2026-12-04' } }), now)).toBe(false);
    expect(isWeekendDispatchDue(normalizeWeekendSchedule({ enabled: true, ultimoEnvio: '2026-12-04T11:30:00Z' }), now)).toBe(false);
    expect(isWeekendDispatchDue(normalizeWeekendSchedule({ enabled: true, ultimoEnvio: '2026-12-04T01:00:00Z' }), now)).toBe(true);
  });

  it('selects the immediately following Saturday and Sunday across month and year boundaries', () => {
    expect(calculateActivityDatesForDispatchDate('2026-12-04', 'fin_de_semana')).toEqual(['2026-12-05', '2026-12-06']);
    expect(calculateActivityDatesForDispatchDate('2026-07-31', 'fin_de_semana')).toEqual(['2026-08-01', '2026-08-02']);
    expect(calculateActivityDatesForDispatchDate('2027-12-31', 'fin_de_semana')).toEqual(['2028-01-01', '2028-01-02']);
    expect(isWeekendDispatchDue(normalizeWeekendSchedule({ enabled: true }), new Date('2027-12-31T11:30:00Z'))).toBe(true);
  });
});
