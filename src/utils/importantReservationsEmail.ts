import { z } from 'zod';
import type { Reservation } from '../types';
import { getSantiagoDateStr, isDispatchableReservation } from './activityDispatchSelection';

export const IMPORTANT_EMAIL_FIELDS = {
  fecha: 'Fecha', horaInicio: 'Hora de inicio', horaFin: 'Hora de término',
  espacio: 'Espacio', tipoActividad: 'Actividad', descripcion: 'Descripción',
  responsable: 'Responsable', telefonoContacto: 'Teléfono', emailContacto: 'Correo', comentarios: 'Observaciones'
} as const;
export type ImportantEmailField = keyof typeof IMPORTANT_EMAIL_FIELDS;
const fieldKeys = Object.keys(IMPORTANT_EMAIL_FIELDS) as [ImportantEmailField, ...ImportantEmailField[]];
const calendarDate = z.string().refine(value => /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value, 'Fecha inválida.');
const commonEmailFields = {
  enabled: z.boolean(),
  recipients: z.array(z.string().trim().email('Correo destinatario inválido.')).transform(values => [...new Set(values.map(v => v.toLowerCase()))]),
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida.'),
  fields: z.array(z.enum(fieldKeys)).min(1, 'Selecciona al menos un campo.').refine(values => new Set(values).size === values.length)
};
const currentEmailConfigSchema = z.object({
  ...commonEmailFields,
  leadDays: z.number().int().min(0, 'La anticipación debe ser de cero días o más.').max(Number.MAX_SAFE_INTEGER)
}).strict();
const legacyEmailConfigSchema = z.object({
  ...commonEmailFields,
  daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).refine(values => new Set(values).size === values.length),
  range: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('next_days'), days: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict(),
    z.object({ mode: z.literal('fixed'), from: calendarDate, to: calendarDate }).strict()
      .refine(value => value.from <= value.to, 'La fecha inicial debe ser anterior o igual a la final.')
  ])
}).strict().transform(({ daysOfWeek: _days, range, ...rest }) => ({
  ...rest, leadDays: range.mode === 'next_days' ? range.days - 1 : 7
}));
/** Accept old saved preferences, but always persist the daily reminder format. */
export const importantEmailConfigSchema = z.union([currentEmailConfigSchema, legacyEmailConfigSchema])
  .refine(value => !value.enabled || value.recipients.length > 0, 'Agrega destinatarios antes de activar el envío.');
export function importantEmailMigrationNotice(value: unknown): string | undefined {
  if (!legacyEmailConfigSchema.safeParse(value).success) return undefined;
  return (value as { range: { mode: string } }).range.mode === 'fixed'
    ? 'La programación anterior usaba fechas fijas. Ahora se enviará todos los días con 7 días de anticipación. Revisa el plazo y guarda esta configuración.'
    : 'La programación anterior ahora se enviará todos los días hasta la fecha de cada evento. Se conserva el alcance de días anterior; revisa y guarda la configuración.';
}
export type ImportantEmailConfig = z.infer<typeof importantEmailConfigSchema>;
export interface ImportantEmailState { lastDispatchDate?: string; lastSentAt?: string }

export function defaultImportantEmailConfig(): ImportantEmailConfig {
  return { enabled: false, recipients: [], sendTime: '08:30', leadDays: 7,
    fields: ['fecha', 'horaInicio', 'horaFin', 'espacio', 'tipoActividad', 'descripcion', 'responsable'] };
}

export function resolveImportantEmailRange(config: ImportantEmailConfig, today = getSantiagoDateStr()) {
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + config.leadDays);
  if (!Number.isFinite(end.getTime()) || end.getUTCFullYear() > 9999) throw new RangeError('El rango de días es demasiado grande.');
  return { from: today, to: end.toISOString().slice(0, 10) };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const displayDate = (value: string) => value.split('-').reverse().join('/');

export function buildImportantReservationsEmail(config: ImportantEmailConfig, reservations: Reservation[], today = getSantiagoDateStr()) {
  const range = resolveImportantEmailRange(config, today);
  const selected = reservations.filter(r => r.importante === 'Sí' && isDispatchableReservation(r)
    && r.fecha >= range.from && r.fecha <= range.to)
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.horaInicio.localeCompare(b.horaInicio) || a.id.localeCompare(b.id));
  const subject = `Reservas importantes · ${displayDate(range.from)} al ${displayDate(range.to)}`;
  const intro = selected.length ? `${selected.length} reserva(s) importante(s) en el rango consultado.` : 'No hay reservas importantes en el rango consultado.';
  const cards = selected.map(r => config.fields.flatMap(field => {
    const raw = String(r[field] ?? '').trim();
    return raw ? [{ label: IMPORTANT_EMAIL_FIELDS[field], value: field === 'fecha' ? displayDate(raw) : raw }] : [];
  }));
  const text = [subject, intro, ...cards.map((fields, index) => `Reserva ${index + 1}\n${fields.map(f => `${f.label}: ${f.value}`).join('\n')}`)].join('\n\n');
  const html = `<div lang="es" style="font-family:Arial,sans-serif;color:#1e293b;max-width:680px;margin:auto"><h1 style="font-size:20px">${escapeHtml(subject)}</h1><p>${intro}</p>${cards.map((fields, index) => `<section style="border:1px solid #cbd5e1;border-radius:8px;padding:16px;margin:16px 0"><h2 style="font-size:16px;margin-top:0">Reserva ${index + 1}</h2>${fields.map(f => `<p style="margin:6px 0;overflow-wrap:anywhere"><strong>${f.label}:</strong> ${escapeHtml(f.value).replace(/\r?\n/g, '<br>')}</p>`).join('')}</section>`).join('')}</div>`;
  return { subject, text, html, range, total: selected.length };
}

export function importantEmailDue(config: ImportantEmailConfig, state: ImportantEmailState, now = new Date()): boolean {
  const today = getSantiagoDateStr(now);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  return config.enabled && time >= config.sendTime && state.lastDispatchDate !== today;
}
