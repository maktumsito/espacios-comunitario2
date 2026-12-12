import type { Reservation, SpaceInfo } from '../types';
import { normalizeSpace } from './conflictDetector';
import { computeAnalyticsSummary, formatSantiagoTimestampPure, getWeekdayFromIsoPure } from './reservationMetrics';
import { resolveLogisticsPeriodBounds } from './logisticsSummary';
import { validateDateRange } from './filteredScheduleExport';

export interface PeriodReportOptions {
  reservations: readonly Reservation[];
  spaces: readonly SpaceInfo[];
  periodType: 'diario' | 'semanal' | 'mensual' | 'personalizado';
  startDate: string;
  endDate: string;
  appliedFilters?: { espacios?: readonly string[]; weekdays?: readonly number[]; tipos?: readonly string[] };
}

/** Aggregate the supplied history, including rooms disabled after the event. Never dispatch. */
export function generateFilteredPeriodReport(options: PeriodReportOptions) {
  const { reservations, spaces, startDate, endDate, periodType, appliedFilters = {} } = options;
  if (!validateDateRange(startDate, endDate).valid) throw new RangeError('Periodo inválido');
  const rooms = new Set(appliedFilters.espacios?.map(name => normalizeSpace(name)));
  const days = new Set(appliedFilters.weekdays);
  const types = new Set(appliedFilters.tipos);
  const filtered = reservations.filter(row =>
    row.fecha >= startDate && row.fecha <= endDate &&
    (!rooms.size || rooms.has(normalizeSpace(row.espacio))) &&
    (!days.size || days.has(getWeekdayFromIsoPure(row.fecha) ?? -1)) &&
    (!types.size || types.has(row.tipoActividad))
  );
  const summary = computeAnalyticsSummary(filtered, spaces);
  return {
    requiresHumanReview: true,
    metadata: { startDate, endDate, periodType, appliedFilters: structuredClone(appliedFilters),
      timezone: 'America/Santiago', generatedAtSantiago: formatSantiagoTimestampPure(), recordCount: summary.total },
    totals: { active: summary.total, cancelled: summary.canceladasCount, completed: summary.realizadasCount,
      forecast: summary.totalParticipantes, actual: summary.actualParticipantsTotal },
    spaces: summary.spaceCounts.map(({name, count}) => ({name, count})),
  };
}

export function generateMondayWeeklyReport(reservations: readonly Reservation[], spaces: readonly SpaceInfo[], refDate: string) {
  if (!validateDateRange(refDate, refDate).valid) throw new RangeError('Fecha inválida');
  return generateFilteredPeriodReport({ reservations, spaces, periodType: 'semanal',
    ...resolveLogisticsPeriodBounds('semanal', refDate) });
}
