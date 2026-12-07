import { addDays, endOfMonth, endOfWeek, format, startOfMonth, startOfWeek } from 'date-fns';
import type { FilterState, ViewMode } from '../types';
import type { AuthUser } from '../services/authService';
import { userCanCreateReservations, userCanDeleteReservations, userCanEditReservations } from '../services/authService';
import { normalizeFilterBoundary } from '../hooks/useFilteredReservations';
import { addChileCalendarDays } from './dateUtils';

export interface ReservationDateRange { startDate: string; endDate: string }

export function canWriteReservations(user: AuthUser | null): boolean {
  return userCanCreateReservations(user) || userCanEditReservations(user) || userCanDeleteReservations(user);
}

export function getAgendaReadScope(view: ViewMode, date: Date): ReservationDateRange {
  let start = startOfMonth(date);
  let end = endOfMonth(date);
  if (view === 'daily' || view === 'timeline') {
    start = date;
    end = date;
  }
  if (view === 'calendar') {
    start = startOfWeek(start, { weekStartsOn: 1 });
    end = endOfWeek(end, { weekStartsOn: 1 });
  }
  // Include the preceding day for overnight bookings.
  return {
    startDate: format(addDays(start, -1), 'yyyy-MM-dd'),
    endDate: format(end, 'yyyy-MM-dd'),
  };
}

/** General views and global searches retain the existing active-window subscription. */
export function getReservationReadScope(
  user: AuthUser | null, view: ViewMode, date: Date, filters: FilterState, needsGeneralData = false,
): ReservationDateRange | undefined {
  if (!user || needsGeneralData ||
      !['calendar', 'daily', 'timeline', 'mobile'].includes(view)) return undefined;
  const from = normalizeFilterBoundary(filters.fechaDesde, 'start');
  const to = normalizeFilterBoundary(filters.fechaHasta, 'end');
  // A search without two date bounds must not silently search only one month.
  if ((from || to || filters.search.trim()) && !(from && to)) return undefined;
  let { startDate, endDate } = getAgendaReadScope(view, date);
  if (from && to && from <= to) {
    const filterStart = addChileCalendarDays(from, -1);
    startDate = filterStart < startDate ? filterStart : startDate;
    endDate = to > endDate ? to : endDate;
  }
  return { startDate, endDate };
}
