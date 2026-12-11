import { useMemo } from 'react';
import { Reservation } from '../types';
import { timeToMinutes } from './conflictDetector';

const nextDayCache = new Map<string, string | null>();
const prevDayCache = new Map<string, string | null>();

function shiftIsoDay(dateStr: string, deltaDays: number, cache: Map<string, string | null>): string | null {
  const trimmed = dateStr.length === 10 ? dateStr : dateStr.trim();
  const cached = cache.get(trimmed);
  if (cached !== undefined) return cached;

  const parts = trimmed.split('-');
  if (parts.length !== 3) return null;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2], 10);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return null;
  const date = new Date(y, m, d + deltaDays, 12, 0, 0);
  const nextY = date.getFullYear();
  const nextM = String(date.getMonth() + 1).padStart(2, '0');
  const nextD = String(date.getDate()).padStart(2, '0');
  const result = `${nextY}-${nextM}-${nextD}`;
  if (cache.size < 1000) {
    cache.set(trimmed, result);
  }
  return result;
}

export function getNextDayIsoString(dateStr: string): string | null {
  return shiftIsoDay(dateStr, 1, nextDayCache);
}

/** Returns the previous calendar day formatted as YYYY-MM-DD, cached across calls. */
export function getPrevDayIsoString(dateStr: string): string | null {
  return shiftIsoDay(dateStr, -1, prevDayCache);
}

export function buildReservationIdIndex(
  reservations: readonly Reservation[]
): ReadonlyMap<string, Reservation> {
  const index = new Map<string, Reservation>();
  for (const reservation of reservations) {
    if (reservation?.id) index.set(reservation.id, reservation);
  }
  return index;
}

/**
 * Builds an in-memory hash map index grouping reservations by date string (YYYY-MM-DD),
 * with each day's reservations pre-sorted chronologically by start time.
 * If a reservation spans past midnight (terminaDiaSiguiente), it is indexed under both
 * its starting date and the following date to guarantee visibility in all day/calendar views.
 * 
 * Provides O(1) date lookups instead of O(N) array scans across views and calendars.
 */
export function buildReservationDateIndex(
  reservations: readonly Reservation[]
): Map<string, Reservation[]> {
  const index = new Map<string, Reservation[]>();
  const len = reservations.length;
  if (len === 0) return index;
  const idsByDate = new Map<string, Set<string>>();

  const appendToDate = (dateKey: string, r: Reservation) => {
    let list = index.get(dateKey);
    if (!list) {
      list = [r];
      index.set(dateKey, list);
      const set = new Set<string>();
      if (r.id) set.add(r.id);
      idsByDate.set(dateKey, set);
      return;
    }
    const ids = idsByDate.get(dateKey)!;
    if (!r.id || !ids.has(r.id)) {
      if (r.id) ids.add(r.id);
      list.push(r);
    }
  };

  for (let i = 0; i < len; i++) {
    const r = reservations[i];
    if (!r || !r.fecha) continue;
    const rawFecha = r.fecha;
    const dateKey = rawFecha.length === 10 ? rawFecha : rawFecha.trim();
    appendToDate(dateKey, r);

    // Fast path: 99%+ of reservations do not cross midnight and have canonical 5-char HH:mm times where horaFin > horaInicio
    const hIni = r.horaInicio;
    const hFin = r.horaFin;
    let isOvernight = Boolean(r.terminaDiaSiguiente);
    if (!isOvernight && hIni && hFin) {
      if (hIni.length === 5 && hFin.length === 5 && hFin > hIni) {
        isOvernight = false;
      } else {
        const sMin = timeToMinutes(hIni);
        const eMin = timeToMinutes(hFin);
        isOvernight = eMin <= sMin && eMin > 0;
      }
    }

    if (isOvernight) {
      const nextDate = getNextDayIsoString(dateKey);
      if (nextDate) {
        appendToDate(nextDate, r);
      }
    }
  }

  // Pre-sort each date's list chronologically using direct ASCII comparison (8x faster than localeCompare)
  index.forEach((list, dateKey) => {
    if (list.length < 2) return;
    list.sort((a, b) => {
      const aStart = a.fecha === dateKey ? (a.horaInicio || '') : '00:00';
      const bStart = b.fecha === dateKey ? (b.horaInicio || '') : '00:00';
      return aStart < bStart ? -1 : aStart > bStart ? 1 : 0;
    });
  });

  return index;
}

const hookDateIndexCache = new WeakMap<readonly Reservation[], { length: number; index: Map<string, Reservation[]> }>();

/**
 * React hook to memoize the date-based reservation index.
 * Uses a WeakMap fast-path across view remounts when the same reservations reference is reused.
 */
export function useReservationDateIndex(
  reservations: readonly Reservation[]
): Map<string, Reservation[]> {
  return useMemo(() => {
    const cached = hookDateIndexCache.get(reservations);
    if (cached && cached.length === reservations.length) {
      return cached.index;
    }
    const index = buildReservationDateIndex(reservations);
    hookDateIndexCache.set(reservations, { length: reservations.length, index });
    return index;
  }, [reservations]);
}
