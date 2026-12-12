import type { Reservation, SpaceBlock, SpaceInfo } from '../types';
import { getAttendanceStatus } from './reservationAttendance';
import { addChileCalendarDays, getChileDateTimeParts } from './dateUtils';
import { checkSpaceCapacityWarning } from './validationUtils';
import { evaluateMaintenanceBlockImpact } from './businessRulesEngine';
import { getDueReplacementReminders } from './replacementReminders';
import { applicantKey, detectApplicantContradictions } from './smartAutofill';
import { deduplicateReservationsById, isReservationCountableAsActive } from './reservationMetrics';

interface Scan {
  reservations: readonly Reservation[];
  spaces?: SpaceInfo[];
  spaceBlocks?: readonly SpaceBlock[];
  today?: string;
  time?: string;
}
const actions = {
  maintenance: 'Revisar cruce con mantenimiento',
  deletion: 'Revisar solicitud de eliminación',
  capacity: 'Revisar aforo',
  replacement: 'Verificar reemplazo',
  contradiction: 'Confirmar datos de contacto diferentes',
  contact: 'Confirmar teléfono de contacto',
  checkin: 'Confirmar asistencia',
};
type Reason = keyof typeof actions;
export interface PendingTask {
  id: string;
  targetReservationId: string;
  reason: Reason;
  recommendedAction: string;
  importance: 'alta' | 'media';
  urgency: 'hoy' | 'próxima' | 'posterior';
  priority: number;
  date: string;
  deepLink: string;
}

export function deriveOperationalTimeStatus(row: Reservation, now: { dateStr: string; timeStr: string }) {
  const status = getAttendanceStatus(row);
  const end = row.terminaDiaSiguiente ? addChileCalendarDays(row.fecha, 1) : row.fecha;
  const elapsed = end < now.dateStr || (end === now.dateStr && !!row.horaFin && row.horaFin <= now.timeStr);
  return { elapsed, humanConfirmed: status !== 'Pendiente',
    label: status === 'Sí' ? 'Realizada' : status === 'No' ? 'No realizada' : elapsed ? 'Asistencia pendiente' : 'Programada' };
}

export function buildPreventiveAlerts({ reservations, spaces = [], spaceBlocks = [], today, time }: Scan) {
  const now = getChileDateTimeParts();
  const dateStr = today ?? now.dateStr;
  const timeStr = time ?? (dateStr === now.dateStr ? now.timeStr : '00:00');
  const tomorrow = addChileCalendarDays(dateStr, 1);
  const rows = deduplicateReservationsById(reservations).filter(row => row.id && row.fecha && isReservationCountableAsActive(row));
  rows.sort((a,b) => a.fecha.localeCompare(b.fecha) || a.horaInicio.localeCompare(b.horaInicio) || a.id.localeCompare(b.id));
  const alerts = new Map<string, PendingTask>();
  function add(row: Reservation, reason: Reason) {
    const id = reason + ':' + row.id;
    const high = ['maintenance', 'deletion', 'capacity', 'replacement'].includes(reason);
    const urgency = row.fecha <= dateStr ? 'hoy' : row.fecha <= tomorrow ? 'próxima' : 'posterior';
    alerts.set(id, { id, reason, targetReservationId: row.id, recommendedAction: actions[reason],
      importance: high ? 'alta' : 'media', urgency, date: row.fecha,
      priority: (high ? 4 : 0) + (urgency === 'hoy' ? 2 : urgency === 'próxima' ? 1 : 0),
      deepLink: '#reserva-' + encodeURIComponent(row.id) });
  }
  const previous = new Map<string, Reservation>();
  for (const row of rows) {
    const status = deriveOperationalTimeStatus(row, { dateStr, timeStr });
    if (status.elapsed && !status.humanConfirmed) add(row, 'checkin');
    if (row.solicitudEliminacion && !row.solicitudEliminacion.aprobada) add(row, 'deletion');
    const key = applicantKey(row.rut);
    const last = previous.get(key);
    if (last && detectApplicantContradictions(row, [last]).hasContradiction) add(row, 'contradiction');
    if (key) previous.set(key, row);
    if (!status.elapsed) {
      if (!row.telefonoContacto?.trim()) add(row, 'contact');
      if (spaces.length && checkSpaceCapacityWarning(row.espacio, Number(row.cantidadParticipantes), spaces).hasWarning) add(row, 'capacity');
    }
  }
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const block of spaceBlocks) {
    for (const { reserva } of evaluateMaintenanceBlockImpact(block, rows).conflicts) {
      const row = reserva.id && byId.get(reserva.id);
      if (row) add(row, 'maintenance');
    }
  }
  for (const row of getDueReplacementReminders([...reservations], dateStr)) add(row, 'replacement');
  return [...alerts.values()];
}

export function buildSmartPendingTasks(scan: Scan) {
  return buildPreventiveAlerts(scan).sort((a,b) =>
    b.priority - a.priority || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
