import { useEffect, useMemo, useState } from 'react';
import type { Reservation } from '../types';
import { queryReservationsByDates } from '../services/reservationService';
import type { ReservationDateRange } from '../utils/reservationReadScope';
import { addChileCalendarDays } from '../utils/dateUtils';
import { validateStrictCalendarDate } from '../utils/validationUtils';

export function useReservationDateCoverage(
  agenda: Reservation[],
  agendaRange: ReservationDateRange | null | undefined,
  dates: readonly (string | undefined)[],
) {
  const needsConfirmation = agendaRange !== undefined;
  const startDate = agendaRange?.startDate;
  const endDate = agendaRange?.endDate;
  const datesKey = useMemo(() => {
    if (!needsConfirmation) return '';
    const uncoveredDates = new Set<string>();
    for (const date of dates) {
      if (!date || !validateStrictCalendarDate(date).isValid) continue;
      for (const day of [addChileCalendarDays(date, -1), date, addChileCalendarDays(date, 1)]) {
        if (!startDate || !endDate || day < startDate || day > endDate) uncoveredDates.add(day);
      }
    }
    return [...uncoveredDates].sort().join(',');
  }, [needsConfirmation, startDate, endDate, dates]);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{ key: string; rows: Reservation[] | null }>();
  const requestKey = `${attempt}:${datesKey}`;
  useEffect(() => {
    setResponse(undefined);
    if (!datesKey) return;
    let active = true;
    queryReservationsByDates(datesKey.split(',')).then(
      rows => { if (active) setResponse({ key: requestKey, rows }); },
      () => { if (active) setResponse({ key: requestKey, rows: null }); },
    );
    return () => { active = false; };
  }, [datesKey, requestKey]);

  const rows = response?.key === requestKey ? response.rows : undefined;
  const reservations = useMemo(() => {
    if (!rows) return agenda;
    const verifiedDates = new Set(datesKey.split(','));
    const byId = new Map(agenda.filter(row => !verifiedDates.has(row.fecha)).map(row => [row.id, row]));
    for (const row of rows) byId.set(row.id, row);
    return [...byId.values()];
  }, [agenda, datesKey, rows]);

  return {
    reservations,
    isReady: !datesKey || Array.isArray(rows),
    hasError: rows === null,
    retry: () => setAttempt(previous => previous + 1),
  };
}
