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
/** Accept preferences saved by earlier versions. Reminder dates are always exact. */
export const importantEmailConfigSchema = z.union([currentEmailConfigSchema, legacyEmailConfigSchema])
  .refine(value => !value.enabled || value.recipients.length > 0, 'Agrega destinatarios antes de activar el envío.');
export function importantEmailMigrationNotice(value: unknown): string | undefined {
  if (!legacyEmailConfigSchema.safeParse(value).success) return undefined;
  return 'Esta programación anterior ahora avisará exactamente 3 días y 1 día antes de cada actividad importante. Revisa los destinatarios y guarda la configuración.';
}
export type ImportantEmailConfig = z.infer<typeof importantEmailConfigSchema>;
export interface ImportantEmailState { lastDispatchDate?: string; lastSentAt?: string }

export function defaultImportantEmailConfig(): ImportantEmailConfig {
  return { enabled: false, recipients: [], sendTime: '08:30', leadDays: 7,
    fields: ['fecha', 'horaInicio', 'horaFin', 'espacio', 'tipoActividad', 'descripcion', 'responsable'] };
}

export function resolveImportantEmailRange(config: ImportantEmailConfig, today = getSantiagoDateStr()) {
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 3);
  if (!Number.isFinite(end.getTime()) || end.getUTCFullYear() > 9999) throw new RangeError('El rango de días es demasiado grande.');
  const tomorrow = new Date(`${today}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return { from: tomorrow.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const displayDate = (value: string) => value.split('-').reverse().join('/');

export function buildImportantReservationsEmail(config: ImportantEmailConfig, reservations: Reservation[], today = getSantiagoDateStr()) {
  const range = resolveImportantEmailRange(config, today);
  const selected = reservations.filter(r => r.importante === 'Sí' && isDispatchableReservation(r)
    && (r.fecha === range.from || r.fecha === range.to))
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.horaInicio.localeCompare(b.horaInicio) || a.id.localeCompare(b.id));
  const subject = `Avisos de actividades importantes · ${displayDate(today)}`;
  const intro = selected.length ? `${selected.length} actividad(es) importante(s) para mañana o dentro de 3 días.` : 'No hay actividades importantes para avisar mañana o dentro de 3 días.';
  const cards = selected.map(r => config.fields.flatMap(field => {
    const raw = String(r[field] ?? '').trim();
    return raw ? [{ label: IMPORTANT_EMAIL_FIELDS[field], value: field === 'fecha' ? displayDate(raw) : raw }] : [];
  }));
  const text = [subject, intro, ...cards.map((fields, index) => `${selected[index].fecha === range.from ? 'Mañana' : 'En 3 días'} · Reserva ${index + 1}\n${fields.map(f => `${f.label}: ${f.value}`).join('\n')}`)].join('\n\n');
  const html = `<div lang="es" style="font-family:Arial,sans-serif;color:#1e293b;max-width:680px;margin:auto;background:#fff">
    <div style="background:#183c68;color:#fff;padding:26px 28px">
      <p style="margin:0 0 9px;font-size:12px;font-weight:bold;letter-spacing:.04em">CENTRO COMUNITARIO DIAGUITAS</p>
      <h1 style="margin:0;font-size:24px;line-height:1.3">Actividades importantes</h1>
      <p style="margin:9px 0 0;color:#d6e6fb">Avisos para coordinación · ${displayDate(today)}</p>
    </div>
    <div style="padding:24px 28px"><p style="font-size:14px">${intro}</p>
      ${cards.map((fields, index) => `<section style="margin:22px 0">
        <h2 style="font-size:13px;color:#8b5a0c;margin:0 0 10px">${selected[index].fecha === range.from ? 'MAÑANA' : 'EN 3 DÍAS'} · ${displayDate(selected[index].fecha)}</h2>
        <div style="border:1px solid #e0e7f0;border-radius:12px;padding:17px">
          <h3 style="font-size:18px;margin:0 0 10px">${escapeHtml(selected[index].tipoActividad || 'Actividad')}</h3>
          ${fields.filter(f => f.label !== 'Actividad').map(f => `<p style="margin:6px 0;font-size:13px;line-height:1.45;overflow-wrap:anywhere"><strong>${f.label}:</strong> ${escapeHtml(f.value).replace(/\r?\n/g, '<br>')}</p>`).join('')}
        </div></section>`).join('')}
    </div><div style="background:#f5f7fb;color:#627086;padding:16px 28px;font-size:12px">Sistema de Gestión de Espacios Comunitarios</div>
  </div>`;
  return { subject, text, html, range, total: selected.length };
}

export function importantEmailDue(config: ImportantEmailConfig, state: ImportantEmailState, now = new Date()): boolean {
  const today = getSantiagoDateStr(now);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  return config.enabled && time >= config.sendTime && state.lastDispatchDate !== today;
}
