import { describe, expect, it } from 'vitest';
import type { Reservation } from '../../types';
import { buildImportantReservationsEmail, defaultImportantEmailConfig, importantEmailConfigSchema, importantEmailDue, resolveImportantEmailRange } from '../importantReservationsEmail';

const config = () => ({ ...defaultImportantEmailConfig(), enabled: true, recipients: ['ana@example.cl'] });
const booking = (id: string, patch: Partial<Reservation> = {}): Reservation => ({ id, fecha: '2026-12-04', horaInicio: '09:00', horaFin: '10:00', espacio: 'Sala', responsable: 'Ana', tipoActividad: 'Taller', descripcion: 'Actividad', importante: 'Sí', actividadRecurrente: 'No', ...patch });

describe('important reservations email', () => {
  it('resolves inclusive ranges across weeks, years and leap days', () => {
    expect(resolveImportantEmailRange(config(), '2026-12-29')).toEqual({ from: '2026-12-29', to: '2027-01-05' });
    expect(resolveImportantEmailRange({ ...config(), leadDays: 2 }, '2028-02-28').to).toBe('2028-03-01');
    expect(resolveImportantEmailRange({ ...config(), leadDays: 0 }, '2026-12-04').to).toBe('2026-12-04');
    expect(() => resolveImportantEmailRange({ ...config(), leadDays: Number.MAX_SAFE_INTEGER }, '2026-12-04')).toThrow(RangeError);
  });

  it('validates recipient, day, time, date and field selections', () => {
    for (const patch of [ { recipients: [] }, { recipients: ['invalid'] }, { sendTime: '24:00' }, { fields: [] }, { fields: ['cantidadParticipantes'] }, { fields: ['fecha', 'fecha'] }, { leadDays: -1 }, { leadDays: 1.5 }, { leadDays: NaN } ]) {
      expect(importantEmailConfigSchema.safeParse({ ...config(), ...patch }).success, JSON.stringify(patch)).toBe(false);
    }
    expect(importantEmailConfigSchema.parse({ ...config(), recipients: [' ANA@example.cl ', 'ana@example.cl'] }).recipients).toEqual(['ana@example.cl']);
    expect(importantEmailConfigSchema.safeParse(defaultImportantEmailConfig()).success).toBe(true);
  });

  it('selects only valid important bookings across weeks and sorts by date, time and ID', () => {
    const report = buildImportantReservationsEmail({ ...config(), leadDays: 10, fields: ['descripcion'] }, [
      booking('b', { descripcion: 'SECOND' }), booking('a', { descripcion: 'FIRST' }),
      booking('later', { fecha: '2026-12-14', descripcion: 'LAST' }),
      ...['cancelada', 'rechazada', 'eliminada', ' CANCELADA '].map(estado => booking(estado, { estado })),
      booking('past', { fecha: '2026-12-03' }), booking('normal', { importante: 'No' }), booking('outside', { fecha: '2026-12-15' })
    ], '2026-12-04');
    expect(report.total).toBe(3);
    expect(report.text.indexOf('FIRST')).toBeLessThan(report.text.indexOf('SECOND'));
    expect(report.text.indexOf('SECOND')).toBeLessThan(report.text.indexOf('LAST'));
    expect(report.text).not.toMatch(/cancelada|outside|normal|past/);
  });

  it('renders only selected populated fields for each booking and escapes HTML', () => {
    const report = buildImportantReservationsEmail({ ...config(), fields: ['comentarios', 'responsable', 'telefonoContacto'] }, [
      booking('a', { comentarios: '  ', telefonoContacto: '123', descripcion: 'PRIVATE', cantidadParticipantes: 50 }),
      booking('b', { responsable: '<script>alert("x")</script>', comentarios: 'Primera\nSegunda', telefonoContacto: '' })
    ], '2026-12-04');
    expect(report.text).not.toMatch(/PRIVATE|50|Descripción|Actividad:/);
    expect(report.text.match(/Observaciones:/g)).toHaveLength(1);
    expect(report.text.match(/Teléfono:/g)).toHaveLength(1);
    expect(report.html).not.toContain('<script>');
    expect(report.html).toContain('&lt;script&gt;');
    expect(report.html).toContain('Primera<br>Segunda');
    expect(report.text.indexOf('Observaciones:')).toBeLessThan(report.text.indexOf('Responsable: <script>'));
  });

  it('produces an empty-range notice instead of an empty table', () => {
    const report = buildImportantReservationsEmail(config(), [], '2026-12-04');
    expect(report.total).toBe(0);
    expect(report.text).toContain('No hay reservas importantes');
    expect(report.html).not.toContain('<section');
    expect(report.subject).toContain('04/12/2026 al 11/12/2026');
  });

  it('uses Santiago day and time in summer and winter and prevents same-day delivery', () => {
    const summer = new Date('2026-12-04T11:30:00Z'); // Friday 08:30 Santiago
    expect(importantEmailDue(config(), {}, summer)).toBe(true);
    expect(importantEmailDue(config(), {}, new Date('2026-12-04T11:29:00Z'))).toBe(false);
    expect(importantEmailDue(config(), { lastDispatchDate: '2026-12-04' }, summer)).toBe(false);
    expect(importantEmailDue({ ...config(), enabled: false }, {}, summer)).toBe(false);
    expect(importantEmailDue(config(), {}, new Date('2026-12-05T12:00:00Z'))).toBe(true);
    expect(importantEmailDue(config(), {}, new Date('2026-07-03T12:30:00Z'))).toBe(true);
    expect(importantEmailDue(config(), {}, new Date('2026-12-05T01:00:00Z'))).toBe(true); // Still Friday
  });
  it('starts at the exact lead day, repeats through the event day and stops afterward', () => {
    const event = booking('event', { fecha: '2026-12-20' });
    for (const [today, total] of [['2026-12-12', 0], ['2026-12-13', 1], ['2026-12-19', 1], ['2026-12-20', 1], ['2026-12-21', 0]] as const) {
      expect(buildImportantReservationsEmail(config(), [event], today).total).toBe(total);
    }
    expect(buildImportantReservationsEmail({ ...config(), leadDays: 0 }, [event], '2026-12-19').total).toBe(0);
    expect(buildImportantReservationsEmail({ ...config(), leadDays: 0 }, [event], '2026-12-20').total).toBe(1);
  });
  it('migrates saved ranges while preserving recipients, enablement, time and selected fields', () => {
    const { leadDays, ...common } = config();
    const old = { ...common, daysOfWeek: [1, 5], range: { mode: 'next_days', days: 7 } };
    expect(importantEmailConfigSchema.parse(old)).toEqual({ ...common, leadDays: 6 });
    expect(importantEmailConfigSchema.parse({ ...old, range: { mode: 'next_days', days: 1 } }).leadDays).toBe(0);
    expect(importantEmailConfigSchema.parse({ ...old, range: { mode: 'fixed', from: '2020-01-01', to: '2020-02-01' } }).leadDays).toBe(7);
    expect(importantEmailConfigSchema.safeParse({ ...old, range: { mode: 'fixed', from: '2026-02-30', to: '2026-03-01' } }).success).toBe(false);
  });

});
