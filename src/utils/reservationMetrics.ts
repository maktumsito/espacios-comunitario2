import { getAttendanceStatus } from './reservationAttendance';
import type {
  ActivityTypeItem,
  ApplicantSummary,
  Reservation,
  SpaceInfo,
  SpaceRating,
} from '../types';
import { ACTIVITY_TYPES, SPACES_LIST } from '../data/spacesData';
import { canonicalizeReservationStatus } from './dataNormalization';
import {
  getTimeIntervalsForReservation,
  isReservationActiveForAvailability,
  normalizeSpace,
} from './conflictDetector';
import { isChileanHoliday } from './holidayUtils';
import { CAKE_CAPACITY, CAKE_END, CAKE_START, isMunicipalActivity } from './reservationCakes';
import { normalizeActivityType } from './reservationVisuals';
import type { AutomationEventBus } from './automationEventBus';

export const REGULAR_WINDOW_MINUTES_PER_DAY = 810; // 08:30 (510) to 22:00 (1320)
export const MAX_DAILY_BIRTHDAYS_QUOTA = 2;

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

export interface ComputeAnalyticsOptions {
  activityTypes?: readonly ActivityTypeItem[];
  startDate?: string;
  endDate?: string;
  targetDate?: string;
  cakeStockAvailable?: number;
  deletedIds?: ReadonlySet<string>;
  useCache?: boolean;
}

export interface AttendanceComparisonMetrics {
  forecastParticipantsTotal: number;
  forecastParticipantsWithCheckIn: number;
  actualParticipantsTotal: number;
  checkedInWithActualCount: number;
  averageForecastParticipants: number;
  averageActualParticipants: number;
  participationVsForecastPct: string;
  attendanceRatePct: string;
  pendingCheckInCount: number;
}

export interface SpaceOccupancyMetric {
  spaceId: string;
  spaceName: string;
  bookedMinutes: number;
  bookedHours: number;
  occupancyPct: string;
}

export interface OccupancyMetrics {
  totalBookedMinutes: number;
  totalBookedHours: number;
  totalAvailableRegularMinutes: number;
  overallOccupancyPct: string;
  daysCovered: number;
  bySpace: SpaceOccupancyMetric[];
  hourlyDistribution: Array<{ hour: string; count: number }>;
}

export interface FrequencyAndDistributionMetrics {
  uniqueDatesCount: number;
  averageReservationsPerActiveDay: number;
  averageReservationsPerWeek: number;
  recurringPercentage: string;
  importantPercentage: string;
  weekdayDistribution: Array<{
    dayIndex: number;
    label: string;
    count: number;
    percentage: string;
  }>;
  holidayReservationsCount: number;
}

export interface OperationalQuotasMetrics {
  enabledSpacesCount: number;
  totalSpaceCapacity: number;
  targetDate: string;
  birthdaysOnTargetDate: number;
  birthdaysDailyLimit: number;
  birthdaysRemainingOnTargetDate: number;
  cakesRequestedInPeriod: number;
  cakesCapacity: number;
  cakesRemainingEstimated: number;
  equipmentRequestsCount: number;
  equipmentUnitsRequested: number;
}

export interface AnalyticsSummary {
  // Preserved legacy fields (13 fields)
  total: number;
  importantes: number;
  recurrentes: number;
  totalParticipantes: number;
  actualParticipantsTotal: number;
  realizadasCount: number;
  noAsistidasCount: number;
  canceladasCount: number;
  rechazadasCount: number;
  promedioParticipantes: number;
  dateRangeLabel: string;
  spaceCounts: ComputedSpaceMetric[];
  activityCounts: ComputedActivityMetric[];
  topResponsibles: ComputedResponsibleMetric[];

  // New M3 centralized KPI fields
  attendanceSummary: AttendanceComparisonMetrics;
  occupancySummary: OccupancyMetrics;
  frequencySummary: FrequencyAndDistributionMetrics;
  quotaSummary: OperationalQuotasMetrics;
  cacheHit?: boolean;
}

export interface ApplicantDirectoryMetrics {
  totalApplicants: number;
  applicantsWithIncidents: number;
  totalHours: number;
  categoryCounts: {
    prestamos: number;
    ensayos: number;
    cumpleanos: number;
    otros: number;
  };
}

export interface FilteredScheduleMetrics {
  totalRows: number;
  uniqueDates: number;
  uniqueSpaces: number;
  holidayCount: number;
  weekdayCounts: Record<number, number>;
  spaceCounts: Record<string, number>;
  totalForecastParticipants: number;
  totalActualParticipants: number;
  totalMinutes: number;
  totalHours: number;
}

export interface RatingsKpiSummary {
  total: number;
  incidents: number;
  averageScore: number | null;
  pending: number;
}

// ==========================================
// PURE AMERICA/SANTIAGO DATE HELPERS
// (Zero date-fns / npm dependencies for Node 22 strip-types)
// ==========================================

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_LABELS_ES: readonly { dayIndex: number; label: string }[] = [
  { dayIndex: 1, label: 'Lunes' },
  { dayIndex: 2, label: 'Martes' },
  { dayIndex: 3, label: 'Miércoles' },
  { dayIndex: 4, label: 'Jueves' },
  { dayIndex: 5, label: 'Viernes' },
  { dayIndex: 6, label: 'Sábado' },
  { dayIndex: 0, label: 'Domingo' },
];

export function parseIsoCalendarUtcMsPure(dateStr?: string): number | null {
  const match = String(dateStr || '').trim().split('T')[0].match(ISO_DATE_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day, 12, 0, 0);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

export function getWeekdayFromIsoPure(dateStr?: string): number | null {
  const utcMs = parseIsoCalendarUtcMsPure(dateStr);
  if (utcMs === null) return null;
  return new Date(utcMs).getUTCDay();
}

export function addCalendarDaysIsoPure(dateStr: string, days: number): string {
  const utcMs = parseIsoCalendarUtcMsPure(dateStr);
  if (utcMs === null || !Number.isFinite(days)) return dateStr;
  const next = new Date(utcMs + Math.trunc(days) * 86_400_000);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, '0');
  const d = String(next.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function countInclusiveDaysIsoPure(startDate?: string, endDate?: string): number {
  const startMs = parseIsoCalendarUtcMsPure(startDate);
  const endMs = parseIsoCalendarUtcMsPure(endDate);
  if (startMs === null || endMs === null || endMs < startMs) return 0;
  return Math.round((endMs - startMs) / 86_400_000) + 1;
}

export function formatIsoToSlashDatePure(dateStr?: string): string {
  const match = String(dateStr || '').trim().split('T')[0].match(ISO_DATE_RE);
  if (!match) return dateStr || '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function getSantiagoDateTimePartsPure(date: Date = new Date()): {
  dateStr: string;
  timeStr: string;
  secondStr: string;
  dayOfWeek: number;
  year: number;
  month: number;
  day: number;
} {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
    const yearStr = get('year');
    const monthStr = get('month');
    const dayStr = get('day');
    const hour = String((parseInt(get('hour'), 10) || 0) % 24).padStart(2, '0');
    const minute = String(parseInt(get('minute'), 10) || 0).padStart(2, '0');
    const second = String(parseInt(get('second'), 10) || 0).padStart(2, '0');
    const dateStr = `${yearStr}-${monthStr}-${dayStr}`;
    const dayOfWeek = getWeekdayFromIsoPure(dateStr) ?? 0;
    return {
      dateStr,
      timeStr: `${hour}:${minute}`,
      secondStr: `${hour}:${minute}:${second}`,
      dayOfWeek,
      year: Number(yearStr),
      month: Number(monthStr),
      day: Number(dayStr),
    };
  } catch {
    const iso = date.toISOString();
    const dateStr = iso.slice(0, 10);
    return {
      dateStr,
      timeStr: iso.slice(11, 16),
      secondStr: iso.slice(11, 19),
      dayOfWeek: getWeekdayFromIsoPure(dateStr) ?? 0,
      year: Number(dateStr.slice(0, 4)),
      month: Number(dateStr.slice(5, 7)),
      day: Number(dateStr.slice(8, 10)),
    };
  }
}

export function getSantiagoLocalDateStringPure(date: Date = new Date()): string {
  return getSantiagoDateTimePartsPure(date).dateStr;
}

export function formatSantiagoTimestampPure(date: Date = new Date()): string {
  const { dateStr, secondStr } = getSantiagoDateTimePartsPure(date);
  return `${dateStr} ${secondStr} [America/Santiago]`;
}

// ==========================================
// CORE ATOMIC METRIC HELPERS
// ==========================================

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

function parseMinutesFast(timeStr: string | undefined): number | null {
  if (!timeStr) return null;
  const parts = timeStr.trim().split(':');
  if (parts.length !== 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 24 || m < 0 || m > 59) {
    return null;
  }
  if (h === 24 && m > 0) return null;
  return h * 60 + m;
}

/**
 * Centralized O(N) difference-array hourly distribution (08:00..22:00),
 * aligned with D3HourlyOccupancyChart semantics.
 */
export function computeHourlyOccupancySeries(
  reservations: readonly Pick<Reservation, 'id' | 'horaInicio' | 'horaFin' | 'estado' | 'terminaDiaSiguiente'>[],
  deletedIds?: ReadonlySet<string>
): Array<{ hour: string; count: number }> {
  const diff = new Int32Array(16); // index 0 -> 08:00, index 14 -> 22:00, index 15 sentinel
  const seenIds = new Set<string>();

  for (let i = 0; i < reservations.length; i++) {
    const r = reservations[i];
    if (!r) continue;
    if (r.id) {
      if (seenIds.has(r.id)) continue;
      seenIds.add(r.id);
    }
    if (!isReservationCountableAsActive(r, deletedIds)) continue;

    const startMin = parseMinutesFast(r.horaInicio);
    const rawEndMin = parseMinutesFast(r.horaFin);
    if (startMin === null || rawEndMin === null) continue;

    const endsNextDay =
      r.terminaDiaSiguiente || rawEndMin < startMin || (rawEndMin === 0 && startMin > 0);
    const endMin = endsNextDay ? 24 * 60 : rawEndMin;

    const firstHour = Math.max(8, Math.floor(startMin / 60));
    const lastExclusiveHour = Math.min(23, Math.ceil(endMin / 60));

    if (lastExclusiveHour > firstHour) {
      diff[firstHour - 8] += 1;
      diff[lastExclusiveHour - 8] -= 1;
    }
  }

  const output: Array<{ hour: string; count: number }> = [];
  let active = 0;
  for (let idx = 0; idx < 15; idx++) {
    active += diff[idx];
    const hourNum = idx + 8;
    output.push({
      hour: `${String(hourNum).padStart(2, '0')}:00`,
      count: active,
    });
  }
  return output;
}

// ==========================================
// SNAPSHOT-KEYED INCREMENTAL CACHE (AUTO-CAL-01)
// ==========================================

const analyticsWeakCache = new WeakMap<readonly Reservation[], Map<string, AnalyticsSummary>>();
let analyticsCacheEpoch = 0;
const MAX_CACHE_VARIANTS_PER_ARRAY = 24;

export function invalidateAnalyticsMetricsCache(): void {
  analyticsCacheEpoch += 1;
}

export function computeReservationsSnapshotVersion(reservations: readonly Reservation[]): string {
  let hash = 2166136261;
  const mix = (str: string) => {
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  };
  mix(`len:${reservations.length}`);
  for (let i = 0; i < reservations.length; i++) {
    const r = reservations[i];
    if (!r) continue;
    const eqLen = r.equipamientoSolicitado?.length ?? 0;
    const actualPart =
      typeof r.checkInRegistro?.participantesReales === 'number'
        ? r.checkInRegistro.participantesReales
        : '';
    mix(
      `${r.id}|${r.version ?? ''}|${r.updatedAt ?? ''}|${r.estado ?? ''}|${r.realizada ?? ''}|${r.checkInRegistro?.estado ?? ''}|${actualPart}|${r.cantidadParticipantes ?? ''}|${r.cantidadTortas ?? ''}|${r.fecha}|${r.horaInicio}|${r.horaFin}|${r.espacio}|${eqLen};`
    );
  }
  return `${reservations.length}:${hash.toString(16)}`;
}

function buildOptionsCacheKey(
  reservations: readonly Reservation[],
  spaces: readonly SpaceInfo[],
  activityTypes: readonly ActivityTypeItem[] | undefined,
  options: ComputeAnalyticsOptions,
  targetDate: string
): string {
  const resSig = computeReservationsSnapshotVersion(reservations);
  const spacesSig = spaces.map((s) => `${s.id}:${s.activo !== false ? 1 : 0}:${s.capacity ?? ''}`).join(',');
  const actSig = activityTypes ? activityTypes.map((a) => a.name).join(',') : 'DEFAULT';
  const deletedSig = options.deletedIds ? Array.from(options.deletedIds).sort().join(',') : '';
  return [
    `ep=${analyticsCacheEpoch}`,
    `r=${resSig}`,
    `s=${spacesSig}`,
    `a=${actSig}`,
    `sd=${options.startDate || ''}`,
    `ed=${options.endDate || ''}`,
    `td=${targetDate}`,
    `ck=${options.cakeStockAvailable ?? ''}`,
    `del=${deletedSig}`,
  ].join('|');
}

function isArrayOptions(
  arg?: readonly ActivityTypeItem[] | ComputeAnalyticsOptions
): arg is readonly ActivityTypeItem[] {
  return Array.isArray(arg);
}

/**
 * Centralized, deterministic, memoized analytics computation used across
 * AnalyticsView, ApplicantDirectoryView, FilteredScheduleModal, and Reports.
 * Preserves 100% backward compatibility with positional (reservations, spaces, activityTypes)
 * and supports (reservations, spaces, options) or (reservations, spaces, activityTypes, options).
 */
export function computeAnalyticsSummary(
  reservations: readonly Reservation[],
  spaces: readonly SpaceInfo[] = SPACES_LIST,
  activityTypesOrOptions?: readonly ActivityTypeItem[] | ComputeAnalyticsOptions,
  maybeOptions?: ComputeAnalyticsOptions
): AnalyticsSummary {
  const activityTypes = isArrayOptions(activityTypesOrOptions)
    ? activityTypesOrOptions
    : activityTypesOrOptions?.activityTypes;
  const options: ComputeAnalyticsOptions = isArrayOptions(activityTypesOrOptions)
    ? maybeOptions || {}
    : activityTypesOrOptions || maybeOptions || {};

  const catalogSpaces = spaces.length > 0 ? spaces : SPACES_LIST;
  const targetDate = options.targetDate || getSantiagoLocalDateStringPure();
  const useCache = options.useCache !== false;

  const cacheKey = useCache
    ? buildOptionsCacheKey(reservations, catalogSpaces, activityTypes, options, targetDate)
    : '';

  if (useCache) {
    const variants = analyticsWeakCache.get(reservations);
    const hit = variants?.get(cacheKey);
    if (hit) {
      return { ...hit, cacheHit: true };
    }
  }

  const dedupedAll = deduplicateReservationsById(reservations);
  const periodFiltered =
    options.startDate || options.endDate
      ? dedupedAll.filter((r) => {
          if (!r.fecha) return false;
          if (options.startDate && r.fecha < options.startDate) return false;
          if (options.endDate && r.fecha > options.endDate) return false;
          return true;
        })
      : dedupedAll;

  const activeReservations = periodFiltered.filter((r) =>
    isReservationCountableAsActive(r, options.deletedIds)
  );

  const totalCount = activeReservations.length;
  let impCount = 0;
  let recCount = 0;
  let totalPart = 0;
  let realizadasCount = 0;
  let noAsistidasCount = 0;
  let pendingCheckInCount = 0;
  let canceladasCount = 0;
  let rechazadasCount = 0;
  let minDate = '';
  let maxDate = '';

  let forecastWithCheckIn = 0;
  let actualParticipantsTotal = 0;
  let checkedInWithActualCount = 0;
  let holidayReservationsCount = 0;
  let cakesRequestedInPeriod = 0;
  let equipmentRequestsCount = 0;
  let equipmentUnitsRequested = 0;

  for (const row of periodFiltered) {
    const status = canonicalizeReservationStatus(row.estado);
    if (status === 'cancelada' || status === 'suspendida') canceladasCount++;
    else if (status === 'rechazada') rechazadasCount++;
  }

  const exactRooms = new Map(catalogSpaces.map((space) => [space.name.trim().toUpperCase(), space.id]));
  const normalizedRooms = new Map<string, string | null>();
  for (const space of catalogSpaces) {
    const key = normalizeSpace(space.name);
    normalizedRooms.set(key, normalizedRooms.has(key) ? null : space.id);
  }

  const spaceAgg = new Map<string, { count: number; participants: number; bookedMinutes: number }>();
  const activityAgg = new Map<string, { displayLabel: string; count: number }>();
  const responsibleMap = new Map<string, { displayName: string; count: number; workshops: Set<string> }>();
  const uniqueDates = new Set<string>();
  const weekdayCounts = new Map<number, number>([
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 0],
    [4, 0],
    [5, 0],
    [6, 0],
  ]);

  let totalBookedMinutes = 0;
  const birthdayKeysOnTargetDate = new Set<string>();

  for (let i = 0; i < activeReservations.length; i++) {
    const r = activeReservations[i];
    if (r.importante === 'Sí') impCount++;
    if (r.actividadRecurrente === 'Sí') recCount++;

    const attendance = getAttendanceStatus(r);
    if (attendance === 'Sí') realizadasCount++;
    else if (attendance === 'No') noAsistidasCount++;
    else pendingCheckInCount++;

    const forecast = safeParticipantCount(r.cantidadParticipantes);
    totalPart += forecast;

    const hasActualNumber =
      typeof r.checkInRegistro?.participantesReales === 'number' &&
      Number.isFinite(r.checkInRegistro.participantesReales);
    if (r.checkInRegistro?.estado === 'Sí' || hasActualNumber) {
      forecastWithCheckIn += forecast;
    }
    if (hasActualNumber) {
      actualParticipantsTotal += safeParticipantCount(r.checkInRegistro!.participantesReales);
      checkedInWithActualCount += 1;
    }

    const durationMin = computeReservationDurationMinutes(r);

    if (r.fecha) {
      uniqueDates.add(r.fecha);
      if (!minDate || r.fecha < minDate) minDate = r.fecha;
      if (!maxDate || r.fecha > maxDate) maxDate = r.fecha;
      const wd = getWeekdayFromIsoPure(r.fecha);
      if (wd !== null) {
        weekdayCounts.set(wd, (weekdayCounts.get(wd) || 0) + 1);
      }
      if (isChileanHoliday(r.fecha)) {
        holidayReservationsCount += 1;
      }
    }

    if (
      r.fecha === targetDate &&
      normalizeActivityType(r.tipoActividad) === 'CUMPLEANOS'
    ) {
      const seriesKey = (r.serieRecurrente || r.recurrenteId || '').trim();
      birthdayKeysOnTargetDate.add(seriesKey ? `series:${seriesKey}:${r.fecha}` : `id:${r.id}`);
    }

    const tortas = safeParticipantCount(r.cantidadTortas);
    if (
      tortas > 0 &&
      isMunicipalActivity(r.tipoActividad) &&
      r.fecha >= CAKE_START &&
      r.fecha <= CAKE_END
    ) {
      cakesRequestedInPeriod += tortas;
    }

    if (Array.isArray(r.equipamientoSolicitado) && r.equipamientoSolicitado.length > 0) {
      let hasPositiveReq = false;
      for (const req of r.equipamientoSolicitado) {
        const qty = safeParticipantCount(req.quantity);
        if (qty > 0) {
          hasPositiveReq = true;
          equipmentUnitsRequested += qty;
        }
      }
      if (hasPositiveReq) equipmentRequestsCount += 1;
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
        prev.participants += forecast;
        prev.bookedMinutes += durationMin;
      } else {
        spaceAgg.set(key, { count: 1, participants: forecast, bookedMinutes: durationMin });
      }
    }
    if (countedRooms.size > 0) {
      totalBookedMinutes += durationMin * countedRooms.size;
    } else if (durationMin > 0) {
      totalBookedMinutes += durationMin;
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

  // Also check birthdays on targetDate across full dedupedAll if periodFiltered was bounded without targetDate
  if ((options.startDate || options.endDate) && birthdayKeysOnTargetDate.size === 0) {
    for (const r of dedupedAll) {
      if (!isReservationCountableAsActive(r, options.deletedIds)) continue;
      if (r.fecha === targetDate && normalizeActivityType(r.tipoActividad) === 'CUMPLEANOS') {
        const seriesKey = (r.serieRecurrente || r.recurrenteId || '').trim();
        birthdayKeysOnTargetDate.add(seriesKey ? `series:${seriesKey}:${r.fecha}` : `id:${r.id}`);
      }
    }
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
    activityTypes && activityTypes.length > 0
      ? activityTypes.map((item) => item.name)
      : [...ACTIVITY_TYPES];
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

  const effectiveStart = options.startDate || minDate;
  const effectiveEnd = options.endDate || maxDate;
  const daysCovered =
    effectiveStart && effectiveEnd ? countInclusiveDaysIsoPure(effectiveStart, effectiveEnd) : 0;

  const enabledSpaces = catalogSpaces.filter((s) => s.activo !== false);
  const enabledSpacesCount = enabledSpaces.length;
  const totalSpaceCapacity = enabledSpaces.reduce(
    (sum, s) => sum + (typeof s.capacity === 'number' && s.capacity > 0 ? s.capacity : 0),
    0
  );

  const totalAvailableRegularMinutes =
    enabledSpacesCount * daysCovered * REGULAR_WINDOW_MINUTES_PER_DAY;

  const bySpaceOccupancy: SpaceOccupancyMetric[] = catalogSpaces
    .filter((space) => space.activo !== false || (spaceAgg.get(space.id)?.bookedMinutes || 0) > 0)
    .map((space) => {
      const bookedMinutes = spaceAgg.get(space.id)?.bookedMinutes || 0;
      const spaceAvailable = daysCovered * REGULAR_WINDOW_MINUTES_PER_DAY;
      return {
        spaceId: space.id,
        spaceName: space.name,
        bookedMinutes,
        bookedHours: Math.round((bookedMinutes / 60) * 10) / 10,
        occupancyPct: computeSafePercentage(bookedMinutes, spaceAvailable, 1),
      };
    })
    .sort((a, b) => b.bookedMinutes - a.bookedMinutes);

  const hourlyDistribution = computeHourlyOccupancySeries(activeReservations, options.deletedIds);

  const uniqueDatesCount = uniqueDates.size;
  const averageReservationsPerActiveDay =
    uniqueDatesCount > 0 ? Math.round((totalCount / uniqueDatesCount) * 10) / 10 : 0;
  const weeksCovered = daysCovered > 0 ? Math.max(1, daysCovered / 7) : 0;
  const averageReservationsPerWeek =
    weeksCovered > 0 ? Math.round((totalCount / weeksCovered) * 10) / 10 : 0;

  const weekdayDistribution = WEEKDAY_LABELS_ES.map(({ dayIndex, label }) => {
    const count = weekdayCounts.get(dayIndex) || 0;
    return {
      dayIndex,
      label,
      count,
      percentage: computeSafePercentage(count, totalCount, 1),
    };
  });

  const birthdaysOnTargetDate = birthdayKeysOnTargetDate.size;
  const birthdaysRemainingOnTargetDate = Math.max(
    0,
    MAX_DAILY_BIRTHDAYS_QUOTA - birthdaysOnTargetDate
  );
  const cakesRemainingEstimated =
    typeof options.cakeStockAvailable === 'number' && Number.isFinite(options.cakeStockAvailable)
      ? Math.max(0, Math.round(options.cakeStockAvailable))
      : Math.max(0, CAKE_CAPACITY - cakesRequestedInPeriod);

  const summary: AnalyticsSummary = {
    total: totalCount,
    importantes: impCount,
    recurrentes: recCount,
    totalParticipantes: totalPart,
    actualParticipantsTotal,
    realizadasCount,
    noAsistidasCount,
    canceladasCount,
    rechazadasCount,
    promedioParticipantes:
      totalCount > 0 ? Math.round((totalPart / totalCount) * 10) / 10 : 0,
    dateRangeLabel:
      effectiveStart && effectiveEnd
        ? `Fechas: ${effectiveStart} a ${effectiveEnd}.`
        : 'Sin datos cargados.',
    spaceCounts: computedSpaceCounts,
    activityCounts: computedActivityCounts,
    topResponsibles: computedTopResponsibles,
    attendanceSummary: {
      forecastParticipantsTotal: totalPart,
      forecastParticipantsWithCheckIn: forecastWithCheckIn,
      actualParticipantsTotal,
      checkedInWithActualCount,
      averageForecastParticipants:
        totalCount > 0 ? Math.round((totalPart / totalCount) * 10) / 10 : 0,
      averageActualParticipants:
        checkedInWithActualCount > 0
          ? Math.round((actualParticipantsTotal / checkedInWithActualCount) * 10) / 10
          : 0,
      participationVsForecastPct: computeSafePercentage(
        actualParticipantsTotal,
        forecastWithCheckIn,
        1
      ),
      attendanceRatePct: computeSafePercentage(
        realizadasCount,
        realizadasCount + noAsistidasCount,
        1
      ),
      pendingCheckInCount,
    },
    occupancySummary: {
      totalBookedMinutes,
      totalBookedHours: Math.round((totalBookedMinutes / 60) * 10) / 10,
      totalAvailableRegularMinutes,
      overallOccupancyPct: computeSafePercentage(
        totalBookedMinutes,
        totalAvailableRegularMinutes,
        1
      ),
      daysCovered,
      bySpace: bySpaceOccupancy,
      hourlyDistribution,
    },
    frequencySummary: {
      uniqueDatesCount,
      averageReservationsPerActiveDay,
      averageReservationsPerWeek,
      recurringPercentage: computeSafePercentage(recCount, totalCount, 1),
      importantPercentage: computeSafePercentage(impCount, totalCount, 1),
      weekdayDistribution,
      holidayReservationsCount,
    },
    quotaSummary: {
      enabledSpacesCount,
      totalSpaceCapacity,
      targetDate,
      birthdaysOnTargetDate,
      birthdaysDailyLimit: MAX_DAILY_BIRTHDAYS_QUOTA,
      birthdaysRemainingOnTargetDate,
      cakesRequestedInPeriod,
      cakesCapacity: CAKE_CAPACITY,
      cakesRemainingEstimated,
      equipmentRequestsCount,
      equipmentUnitsRequested,
    },
    cacheHit: false,
  };

  if (useCache) {
    let variants = analyticsWeakCache.get(reservations);
    if (!variants) {
      variants = new Map<string, AnalyticsSummary>();
      analyticsWeakCache.set(reservations, variants);
    }
    if (variants.size >= MAX_CACHE_VARIANTS_PER_ARRAY) {
      const oldestKey = variants.keys().next().value;
      if (oldestKey !== undefined) variants.delete(oldestKey);
    }
    variants.set(cacheKey, summary);
  }

  return summary;
}

export function recomputeIncrementalAnalytics(
  reservations: readonly Reservation[],
  spaces: readonly SpaceInfo[] = SPACES_LIST,
  options?: ComputeAnalyticsOptions
): AnalyticsSummary {
  invalidateAnalyticsMetricsCache();
  return computeAnalyticsSummary(reservations, spaces, options);
}

/**
 * Registers AUTO-CAL-01 handlers on the M1 AutomationEventBus so domain mutations
 * invalidate the incremental metrics cache deterministically with zero Firestore reads.
 */
export function registerAnalyticsAutomationHandlers(
  eventBus: AutomationEventBus,
  onAfterInvalidate?: (eventType: string) => void
): () => void {
  const unsub = eventBus.registerHandler('AUTO-CAL-01', (event) => {
    invalidateAnalyticsMetricsCache();
    if (onAfterInvalidate) {
      onAfterInvalidate(event.type);
    }
    return {
      invalidated: true,
      eventType: event.type,
      entityId: event.entityId,
    };
  });
  return unsub;
}

// ==========================================
// CENTRALIZED VIEW-SPECIFIC AGGREGATORS
// ==========================================

export function computeApplicantDirectoryMetrics(
  summaries: readonly ApplicantSummary[]
): ApplicantDirectoryMetrics {
  let prestamos = 0;
  let ensayos = 0;
  let cumpleanos = 0;
  let otros = 0;
  let applicantsWithIncidents = 0;
  let totalMinutesExact = 0;

  for (let i = 0; i < summaries.length; i++) {
    const s = summaries[i];
    if (!s) continue;
    if (s.tiposActividad?.includes('PRÉSTAMO')) prestamos++;
    if (s.tiposActividad?.includes('ENSAYO')) ensayos++;
    if (s.tiposActividad?.includes('CUMPLEAÑOS')) cumpleanos++;
    if (s.tiposActividad?.includes('OTROS')) otros++;
    if ((s.incidentesCount || 0) > 0) applicantsWithIncidents++;
    if (Number.isFinite(s.totalHorasUsadas) && s.totalHorasUsadas > 0) {
      totalMinutesExact += s.totalHorasUsadas;
    }
  }

  return {
    totalApplicants: summaries.length,
    applicantsWithIncidents,
    totalHours: Math.round(totalMinutesExact),
    categoryCounts: { prestamos, ensayos, cumpleanos, otros },
  };
}

export function computeFilteredScheduleMetrics(
  rows: readonly {
    id: string;
    fecha: string;
    espacio: string;
    feriado: string;
    diaSemanaIndex: number;
    cantidadParticipantes: number | '';
  }[],
  reservations?: readonly Reservation[]
): FilteredScheduleMetrics {
  const uniqueDates = new Set<string>();
  const uniqueSpaces = new Set<string>();
  const weekdayCounts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  const spaceCounts: Record<string, number> = {};
  let holidayCount = 0;
  let totalForecastFromRows = 0;

  for (const row of rows) {
    if (row.fecha) uniqueDates.add(row.fecha);
    if (row.espacio) {
      uniqueSpaces.add(row.espacio);
      spaceCounts[row.espacio] = (spaceCounts[row.espacio] || 0) + 1;
    }
    if (row.feriado) holidayCount += 1;
    weekdayCounts[row.diaSemanaIndex] = (weekdayCounts[row.diaSemanaIndex] || 0) + 1;
    if (typeof row.cantidadParticipantes === 'number' && Number.isFinite(row.cantidadParticipantes)) {
      totalForecastFromRows += safeParticipantCount(row.cantidadParticipantes);
    }
  }

  let totalMinutes = 0;
  let totalActualParticipants = 0;
  let totalForecastParticipants = totalForecastFromRows;

  if (reservations && reservations.length > 0) {
    const rowIds = new Set(rows.map((r) => r.id));
    let matchedForecast = 0;
    let matchedAny = false;
    for (const res of reservations) {
      if (!rowIds.has(res.id)) continue;
      matchedAny = true;
      totalMinutes += computeReservationDurationMinutes(res);
      matchedForecast += safeParticipantCount(res.cantidadParticipantes);
      if (
        typeof res.checkInRegistro?.participantesReales === 'number' &&
        Number.isFinite(res.checkInRegistro.participantesReales)
      ) {
        totalActualParticipants += safeParticipantCount(res.checkInRegistro.participantesReales);
      }
    }
    if (matchedAny) {
      totalForecastParticipants = matchedForecast;
    }
  }

  return {
    totalRows: rows.length,
    uniqueDates: uniqueDates.size,
    uniqueSpaces: uniqueSpaces.size,
    holidayCount,
    weekdayCounts,
    spaceCounts,
    totalForecastParticipants,
    totalActualParticipants,
    totalMinutes,
    totalHours: Math.round((totalMinutes / 60) * 10) / 10,
  };
}

export function computeRatingsKpiSummary(
  ratings: readonly SpaceRating[],
  pendingReservationsCount: number,
  oneWeekAgoStr: string
): RatingsKpiSummary {
  const bdayRatings = ratings.filter(
    (r) => r.esCumpleanos !== false && (!oneWeekAgoStr || r.fecha >= oneWeekAgoStr)
  );
  const total = bdayRatings.length;
  let incidents = 0;
  let scoreSum = 0;
  let validCount = 0;

  for (const r of bdayRatings) {
    const score = Number(r.puntajeGeneral);
    const hasLowScore = Number.isFinite(score) && score > 0 && score <= 2;
    if (r.huboDanos || r.dejoBasura || hasLowScore) {
      incidents += 1;
    }
    if (Number.isFinite(score) && score > 0) {
      scoreSum += score;
      validCount += 1;
    }
  }

  return {
    total,
    incidents,
    averageScore: validCount > 0 ? scoreSum / validCount : null,
    pending: Math.max(0, Math.round(pendingReservationsCount)),
  };
}
