import { getAttendanceStatus } from './reservationAttendance';
import type { ActivityTypeItem, Reservation, SpaceInfo } from '../types';
import { ACTIVITY_TYPES, SPACES_LIST } from '../data/spacesData';
import { canonicalizeReservationStatus } from './dataNormalization';
import {
  getTimeIntervalsForReservation,
  isReservationActiveForAvailability,
  normalizeSpace
} from './conflictDetector';

export interface ComputedSpaceMetric extends SpaceInfo {
  count: number;
  participants: number;
  percentage: string;
}

export interface ComputedActivityMetric {
  type: string;
  count: number;
  percentage: string;
}

export interface ComputedResponsibleMetric {
  name: string;
  count: number;
  workshopsCount: number;
}

export interface AnalyticsSummary {
  total: number;
  importantes: number;
  recurrentes: number;
  totalParticipantes: number;
  realizadasCount: number;
  noAsistidasCount: number;
  canceladasCount: number;
  rechazadasCount: number;
  promedioParticipantes: number;
  dateRangeLabel: string;
  spaceCounts: ComputedSpaceMetric[];
  activityCounts: ComputedActivityMetric[];
  topResponsibles: ComputedResponsibleMetric[];
}

/**
 * Single source of truth for whether a reservation counts toward active metrics,
 * availability, directory summaries, and hourly occupancy.
 */
export function isReservationCountableAsActive(
  reservation?: Partial<Reservation> | null,
  deletedIds?: ReadonlySet<string>
): boolean {
  return isReservationActiveForAvailability(reservation, deletedIds);
}

/**
 * Deduplicates reservation arrays by ID, keeping the newest/first canonical row.
 */
export function deduplicateReservationsById(reservations: readonly Reservation[]): Reservation[] {
  const seen = new Set<string>();
  const result: Reservation[] = [];
  for (let i = 0; i < reservations.length; i++) {
    const r = reservations[i];
    if (!r) continue;
    if (r.id) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
    }
    result.push(r);
  }
  return result;
}

/**
 * Safely sanitizes participant counts to non-negative integers (returns 0 for NaN/negative/null).
 */
export function safeParticipantCount(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

/**
 * Safe division percentage formatter guarded against division by zero and NaN.
 */
export function computeSafePercentage(part: number, total: number, decimals = 1): string {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(part) || part <= 0) {
    return (0).toFixed(decimals);
  }
  const pct = Math.min(100, Math.max(0, (part / total) * 100));
  return pct.toFixed(decimals);
}

/**
 * Computes exact reservation duration in minutes, accurately accounting for overnight
 * crossings (terminaDiaSiguiente) and 00:00 / 24:00 end times.
 */
export function computeReservationDurationMinutes(reservation: Partial<Reservation>): number {
  const intervals = getTimeIntervalsForReservation(reservation);
  if (intervals.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < intervals.length; i++) {
    const span = intervals[i].endMin - intervals[i].startMin;
    if (span > 0) total += span;
  }
  return total;
}

function normalizeActivityKey(val: string): string {
  return val.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
}

/**
 * Centralized, deterministic analytics computation used across AnalyticsView and exports.
 * Excludes deleted, cancelled, rejected, and locally deleted reservations, deduplicates by ID,
 * prevents NaN/negative participant distortion, and preserves custom/historical activity types.
 */
export function computeAnalyticsSummary(
  reservations: readonly Reservation[],
  spaces: readonly SpaceInfo[] = SPACES_LIST,
  activityTypes?: readonly ActivityTypeItem[]
): AnalyticsSummary {
  const uniqueReservations = deduplicateReservationsById(reservations);
  const activeReservations = uniqueReservations.filter((r) => isReservationCountableAsActive(r));

  const totalCount = activeReservations.length;
  let impCount = 0;
  let recCount = 0;
  let totalPart = 0;
  let realizadasCount = 0;
  let noAsistidasCount = 0;
  let canceladasCount = 0;
  let rechazadasCount = 0;
  let minDate = '';
  let maxDate = '';

  for (const row of uniqueReservations) {
    const status = canonicalizeReservationStatus(row.estado);
    if (status === 'cancelada' || status === 'suspendida') canceladasCount++;
    else if (status === 'rechazada') rechazadasCount++;
  }

  const catalogSpaces = spaces.length > 0 ? spaces : SPACES_LIST;
  const exactRooms = new Map(catalogSpaces.map((space) => [space.name.trim().toUpperCase(), space.id]));
  const normalizedRooms = new Map<string, string | null>();
  for (const space of catalogSpaces) {
    const key = normalizeSpace(space.name);
    normalizedRooms.set(key, normalizedRooms.has(key) ? null : space.id);
  }

  const spaceAgg = new Map<string, { count: number; participants: number }>();
  const activityAgg = new Map<string, { displayLabel: string; count: number }>();
  const responsibleMap = new Map<string, { displayName: string; count: number; workshops: Set<string> }>();

  for (let i = 0; i < activeReservations.length; i++) {
    const r = activeReservations[i];
    if (r.importante === 'Sí') impCount++;
    if (r.actividadRecurrente === 'Sí') recCount++;
    const attendance = getAttendanceStatus(r);
    if (attendance === 'Sí') realizadasCount++;
    else if (attendance === 'No') noAsistidasCount++;
    const part = safeParticipantCount(r.cantidadParticipantes);
    totalPart += part;

    if (r.fecha) {
      if (!minDate || r.fecha < minDate) minDate = r.fecha;
      if (!maxDate || r.fecha > maxDate) maxDate = r.fecha;
    }

    const rooms = (r.espacio || '').split(/[+/]/);
    const countedRooms = new Set<string>();
    for (const room of rooms) {
      const key = exactRooms.get(room.trim().toUpperCase()) ?? normalizedRooms.get(normalizeSpace(room));
      if (!key || countedRooms.has(key)) continue;
      countedRooms.add(key);
      const prev = spaceAgg.get(key);
      if (prev) {
        prev.count += 1;
        prev.participants += part;
      } else {
        spaceAgg.set(key, { count: 1, participants: part });
      }
    }

    const rawAct = (r.tipoActividad || '').trim();
    if (rawAct) {
      const actKey = normalizeActivityKey(rawAct);
      const existingAct = activityAgg.get(actKey);
      if (existingAct) {
        existingAct.count += 1;
      } else {
        activityAgg.set(actKey, { displayLabel: rawAct, count: 1 });
      }
    }

    const rawName = (r.responsable || '').trim() || 'No especificado';
    const respKey = rawName.normalize('NFC').replace(/\s+/g, ' ').toLocaleLowerCase('es');
    let respEntry = responsibleMap.get(respKey);
    if (!respEntry) {
      respEntry = { displayName: rawName, count: 0, workshops: new Set() };
      responsibleMap.set(respKey, respEntry);
    }
    respEntry.count += 1;
    if (r.descripcion) respEntry.workshops.add(r.descripcion.trim());
  }

  const computedSpaceCounts: ComputedSpaceMetric[] = catalogSpaces
    .map((space) => {
      const agg = spaceAgg.get(space.id);
      const count = agg?.count || 0;
      const participants = agg?.participants || 0;
      return {
        ...space,
        count,
        participants,
        percentage: computeSafePercentage(count, totalCount, 1),
      };
    })
    .filter((space) => space.activo !== false || space.count > 0)
    .sort((a, b) => b.count - a.count);

  const catalogActivityNames =
    activityTypes && activityTypes.length > 0 ? activityTypes.map((item) => item.name) : [...ACTIVITY_TYPES];
  const seenActivityKeys = new Set<string>();
  const computedActivityCounts: ComputedActivityMetric[] = [];

  for (const type of catalogActivityNames) {
    const actKey = normalizeActivityKey(type);
    seenActivityKeys.add(actKey);
    const count = activityAgg.get(actKey)?.count || 0;
    computedActivityCounts.push({
      type,
      count,
      percentage: computeSafePercentage(count, totalCount, 1),
    });
  }

  // Include non-catalog historical/custom activity types so totals always reconcile 100%
  for (const [actKey, entry] of activityAgg.entries()) {
    if (!seenActivityKeys.has(actKey) && entry.count > 0) {
      computedActivityCounts.push({
        type: entry.displayLabel,
        count: entry.count,
        percentage: computeSafePercentage(entry.count, totalCount, 1),
      });
    }
  }
  computedActivityCounts.sort((a, b) => b.count - a.count);

  const computedTopResponsibles: ComputedResponsibleMetric[] = Array.from(responsibleMap.values())
    .map((data) => ({
      name: data.displayName,
      count: data.count,
      workshopsCount: data.workshops.size,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  return {
    total: totalCount,
    importantes: impCount,
    recurrentes: recCount,
    totalParticipantes: totalPart,
    realizadasCount,
    noAsistidasCount,
    canceladasCount,
    rechazadasCount,
    promedioParticipantes:
      totalCount > 0 ? Math.round((totalPart / totalCount) * 10) / 10 : 0,
    dateRangeLabel: minDate && maxDate ? `Fechas: ${minDate} a ${maxDate}.` : 'Sin datos cargados.',
    spaceCounts: computedSpaceCounts,
    activityCounts: computedActivityCounts,
    topResponsibles: computedTopResponsibles,
  };
}
