import type { Reservation } from '../types';
import { isReservationActiveForAvailability } from './conflictDetector';

function parseMinutesFast(timeStr: string): number {
  const colon = timeStr.indexOf(':');
  if (colon === -1) return Number(timeStr) * 60 || 0;
  const h = Number(timeStr.slice(0, colon)) || 0;
  const m = Number(timeStr.slice(colon + 1)) || 0;
  return h * 60 + m;
}

export function computeHourlyOccupancy(reservations: readonly Partial<Reservation>[]) {
  // Hours 08–22 plus a sentinel for the exclusive end of the last bucket.
  const diff = new Int32Array(16);
  const seenIds = new Set<string>();
  for (let i = 0; i < reservations.length; i++) {
    const r = reservations[i];
    if (!r || !r.horaInicio || !r.horaFin) continue;
    // The first complete time range claims its ID even when inactive.
    if (r.id) {
      if (seenIds.has(r.id)) continue;
      seenIds.add(r.id);
    }
    if (!isReservationActiveForAvailability(r)) continue;
    const sMin = parseMinutesFast(r.horaInicio);
    let eMin = parseMinutesFast(r.horaFin);
    if (r.terminaDiaSiguiente || eMin <= sMin) eMin += 1440;
    const firstHour = Math.max(8, Math.floor(sMin / 60));
    const lastHour = Math.min(22, Math.floor((eMin - 1) / 60));
    if (firstHour <= lastHour) {
      diff[firstHour - 8] += 1;
      diff[lastHour - 8 + 1] -= 1;
    }
  }
  const result: { hour: string; count: number }[] = new Array(15);
  let running = 0;
  for (let i = 0; i < 15; i++) {
    running += diff[i];
    const hour = i + 8;
    result[i] = {
      hour: `${hour < 10 ? '0' : ''}${hour}:00`,
      count: running,
    };
  }
  return result;
}
