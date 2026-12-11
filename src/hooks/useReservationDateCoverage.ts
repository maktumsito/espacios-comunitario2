import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Reservation } from '../types';
import { queryReservationsByDates } from '../services/reservationService';
import type { ReservationDateRange } from '../utils/reservationReadScope';
import { addChileCalendarDays } from '../utils/dateUtils';
import { validateStrictCalendarDate } from '../utils/validationUtils';

const DATE_COVERAGE_CACHE_TTL_MS = 15_000;
const MAX_CACHED_DATES = 120;
const EMPTY_RESERVATIONS: Reservation[] = [];
const confirmedDateCache = new Map<string, { rows: Reservation[]; fetchedAt: number }>();
const cacheInvalidationListeners = new Set<() => void>();
let cacheInvalidationVersion = 0;
let cacheInvalidationListenersAttached = false;

function bumpDateCoverageCacheVersion(): void {
  cacheInvalidationVersion++;
  for (const listener of [...cacheInvalidationListeners]) {
    listener();
  }
}

function subscribeDateCoverageCache(listener: () => void): () => void {
  cacheInvalidationListeners.add(listener);
  return () => {
    cacheInvalidationListeners.delete(listener);
  };
}

function getDateCoverageCacheVersion(): number {
  return cacheInvalidationVersion;
}

export function clearReservationDateCoverageCache(): void {
  confirmedDateCache.clear();
  bumpDateCoverageCacheVersion();
}

function attachCacheInvalidationListeners(): void {
  if (cacheInvalidationListenersAttached || typeof window === 'undefined') return;
  cacheInvalidationListenersAttached = true;
  const invalidateAll = () => {
    confirmedDateCache.clear();
    bumpDateCoverageCacheVersion();
  };
  const onWriteProgress = (e: Event) => {
    const detail = (e as CustomEvent<{ reservations?: Reservation[]; deletedIds?: string[] }>)?.detail;
    if (!detail) {
      confirmedDateCache.clear();
      bumpDateCoverageCacheVersion();
      return;
    }
    const touchedDates = new Set<string>();
    const touchedIds = new Set<string>(
      (detail.deletedIds || []).filter((id): id is string => Boolean(id)),
    );
    for (const r of detail.reservations || []) {
      if (r?.fecha) touchedDates.add(r.fecha);
      if (r?.id) touchedIds.add(r.id);
    }
    if (touchedIds.size === 0 && touchedDates.size === 0) {
      confirmedDateCache.clear();
      bumpDateCoverageCacheVersion();
      return;
    }
    if (touchedIds.size > 0) {
      for (const [date, entry] of confirmedDateCache) {
        if (!touchedDates.has(date) && entry.rows.some(row => touchedIds.has(row.id))) {
          touchedDates.add(date);
        }
      }
    }
    for (const date of touchedDates) {
      confirmedDateCache.delete(date);
    }
    bumpDateCoverageCacheVersion();
  };
  window.addEventListener('auth-session-changed', invalidateAll);
  window.addEventListener('data-changed', invalidateAll);
  window.addEventListener('reservation-write-progress', onWriteProgress);
}

function readFreshDatesFromCache(dates: readonly string[], now = Date.now()): {
  allFresh: boolean;
  cachedRows: Reservation[];
  missingDates: string[];
} {
  const cachedRows: Reservation[] = [];
  const missingDates: string[] = [];
  for (const date of dates) {
    const entry = confirmedDateCache.get(date);
    if (entry && now - entry.fetchedAt <= DATE_COVERAGE_CACHE_TTL_MS) {
      cachedRows.push(...entry.rows);
    } else {
      if (entry) confirmedDateCache.delete(date);
      missingDates.push(date);
    }
  }
  return {
    allFresh: missingDates.length === 0,
    cachedRows,
    missingDates,
  };
}

function writeDatesToCache(dates: readonly string[], rows: readonly Reservation[], now = Date.now()): void {
  const byDate = new Map<string, Reservation[]>();
  for (const date of dates) {
    byDate.set(date, []);
  }
  for (const row of rows) {
    const list = byDate.get(row.fecha);
    if (list) list.push(row);
  }
  for (const [date, dateRows] of byDate) {
    confirmedDateCache.delete(date);
    confirmedDateCache.set(date, { rows: dateRows, fetchedAt: now });
  }
  while (confirmedDateCache.size > MAX_CACHED_DATES) {
    const oldest = confirmedDateCache.keys().next().value;
    if (oldest === undefined) break;
    confirmedDateCache.delete(oldest);
  }
}

export function useReservationDateCoverage(
  agenda: Reservation[],
  agendaRange: ReservationDateRange | null | undefined,
  dates: readonly (string | undefined)[],
) {
  attachCacheInvalidationListeners();
  const cacheVersion = useSyncExternalStore(
    subscribeDateCoverageCache,
    getDateCoverageCacheVersion,
  );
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
  const lastConfirmedRowsRef = useRef<Reservation[]>(EMPTY_RESERVATIONS);
  const lastInvalidationVersionRef = useRef(cacheVersion);
  const requestKey = `${attempt}:${cacheVersion}:${datesKey}`;

  const cacheSnapshot = useMemo(() => {
    if (!datesKey) return null;
    const requestedDates = datesKey.split(',');
    const { allFresh, cachedRows, missingDates } = readFreshDatesFromCache(requestedDates);
    return { requestedDates, allFresh, cachedRows, missingDates };
  }, [datesKey, cacheVersion]);

  useEffect(() => {
    if (!datesKey) return;
    if (cacheSnapshot?.allFresh) return;
    let active = true;
    const datesToFetch = cacheSnapshot ? cacheSnapshot.missingDates : datesKey.split(',');
    const prefetchedRows = cacheSnapshot ? cacheSnapshot.cachedRows : [];
    queryReservationsByDates(datesToFetch).then(
      fetchedRows => {
        if (!active) return;
        writeDatesToCache(datesToFetch, fetchedRows);
        const mergedRows = prefetchedRows.length ? [...prefetchedRows, ...fetchedRows] : fetchedRows;
        setResponse({ key: requestKey, rows: mergedRows });
      },
      () => {
        if (active) setResponse({ key: requestKey, rows: null });
      },
    );
    return () => { active = false; };
  }, [datesKey, requestKey, cacheSnapshot]);

  const rows: Reservation[] | null | undefined = !datesKey
    ? undefined
    : cacheSnapshot?.allFresh
      ? cacheSnapshot.cachedRows
      : response?.key === requestKey
        ? response.rows
        : undefined;

  if (
    !datesKey ||
    rows === null ||
    lastInvalidationVersionRef.current !== cacheVersion
  ) {
    lastInvalidationVersionRef.current = cacheVersion;
    lastConfirmedRowsRef.current = EMPTY_RESERVATIONS;
  } else if (Array.isArray(rows)) {
    lastConfirmedRowsRef.current = rows;
  }

  const fallbackConfirmedRows =
    rows === undefined && lastInvalidationVersionRef.current === cacheVersion
      ? lastConfirmedRowsRef.current
      : EMPTY_RESERVATIONS;

  const reservations = useMemo(() => {
    if (!datesKey || rows === null) return agenda;
    if (rows === undefined) {
      if (fallbackConfirmedRows.length === 0) return agenda;
      const byId = new Map<string, Reservation>(agenda.map(row => [row.id, row]));
      for (const prevRow of fallbackConfirmedRows) {
        if (!byId.has(prevRow.id) && (!startDate || !endDate || prevRow.fecha < startDate || prevRow.fecha > endDate)) {
          byId.set(prevRow.id, prevRow);
        }
      }
      return [...byId.values()];
    }
    const verifiedDates = new Set(datesKey.split(','));
    const byId = new Map(agenda.filter(row => !verifiedDates.has(row.fecha)).map(row => [row.id, row]));
    for (const row of rows) byId.set(row.id, row);
    return [...byId.values()];
  }, [agenda, datesKey, rows, fallbackConfirmedRows, startDate, endDate]);

  const retry = useCallback(() => {
    if (datesKey) {
      for (const date of datesKey.split(',')) {
        if (date) confirmedDateCache.delete(date);
      }
      bumpDateCoverageCacheVersion();
    }
    setAttempt(previous => previous + 1);
  }, [datesKey]);

  return {
    reservations,
    isReady: !datesKey || Array.isArray(rows),
    hasError: rows === null,
    retry,
  };
}
