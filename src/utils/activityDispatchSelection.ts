import { addDays, format, parseISO, startOfWeek } from 'date-fns';
import type { Reservation } from '../types';
import type { EmailDispatchFilterMode } from '../services/gmailDispatchService';

export function getSantiagoDateStr(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Weekend reminders are advanced to Friday, collapsing coincident notices. */
export function importantReminderDates(dispatchDateStr: string): string[] {
  const date = new Date(`${dispatchDateStr}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return [];
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) return [];
  const offsets = weekday === 5 ? [1, 2, 3, 4, 5] : [1, 3];
  return offsets.map(days => {
    const activityDate = new Date(date);
    activityDate.setUTCDate(activityDate.getUTCDate() + days);
    return activityDate.toISOString().slice(0, 10);
  });
}

export function nextImportantDispatchDate(dateStr: string): string {
  const date = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  const weekday = date.getUTCDay();
  if (weekday === 6) date.setUTCDate(date.getUTCDate() + 2);
  if (weekday === 0) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function importantReminderLabel(date: string, referenceDate: string): string {
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${referenceDate}T00:00:00Z`)) / 86400000);
  return days === 1 ? 'Mañana' : `En ${days} días`;
}

/** Monday through Sunday, using a calendar date rather than the host timezone. */
export function filterDatesToDispatchWeek(dates: string[], referenceDate = getSantiagoDateStr()): string[] {
  const parsed = parseISO(referenceDate);
  if (isNaN(parsed.getTime())) return [];
  const monday = startOfWeek(parsed, { weekStartsOn: 1 });
  const first = format(monday, 'yyyy-MM-dd');
  const last = format(addDays(monday, 6), 'yyyy-MM-dd');
  return [...new Set(dates)].filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= first && date <= last).sort();
}

export function isDispatchableReservation(reservation: Pick<Reservation, 'estado'>): boolean {
  return !['cancelada', 'rechazada', 'eliminada'].includes((reservation.estado || '').trim().toLowerCase());
}

export function isDispatchLoan(reservation: { tipoPrestamo?: string; tipoActividad?: string }): boolean {
  return Boolean(reservation.tipoPrestamo?.trim()) || /pr[eé]stamo/i.test(reservation.tipoActividad || '');
}

/** The same source of truth for previews, email bodies and PDF attachments. */
export function selectDispatchReservations(
  reservations: Reservation[],
  options: {
    dates: string[];
    referenceDate?: string;
    filterMode: EmailDispatchFilterMode;
    selectedActivityTypes?: string[];
    selectedActivityIds?: string[];
  }
): Reservation[] {
  const dates = new Set([...new Set(options.dates)].filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)));
  const types = new Set((options.selectedActivityTypes ?? ['ALL']).map(type => type.trim().toUpperCase()));
  const ids = options.selectedActivityIds === undefined ? undefined : new Set(options.selectedActivityIds);
  return reservations.filter(reservation => {
    if (!dates.has(reservation.fecha) || !isDispatchableReservation(reservation)) return false;
    if (ids && !ids.has(reservation.id)) return false;
    const loan = isDispatchLoan(reservation);
    const selectedType = types.has((reservation.tipoActividad || '').trim().toUpperCase());
    switch (options.filterMode) {
      case 'solo_importantes': return reservation.importante === 'Sí' && (types.has('ALL') || selectedType);
      case 'solo_prestamos': return loan;
      case 'prestamos_y_seleccionadas': return loan || selectedType;
      case 'actividades_seleccionadas':
      case 'todas': return types.has('ALL') || selectedType;
      default: return false;
    }
  }).sort((a, b) => a.fecha.localeCompare(b.fecha) || (a.horaInicio || '').localeCompare(b.horaInicio || ''));
}
