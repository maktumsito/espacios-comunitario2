import type { Reservation } from '../types';
import {
  detectAllConflicts,
  getConflictReservationIds,
  getTimeIntervalsForReservation,
  getConstituentSpaces,
  isDateExemptFromConflicts,
  isReservationActiveForAvailability,
} from './conflictDetector';
import { getDeletedRevision, getReadonlyDeletedIds } from './deletedReservationsStore';

interface SweepItem {
  id: string;
  start: number;
  end: number;
  isMulti: boolean;
}

const summarizeConflictsCache = new WeakMap<
  readonly Reservation[],
  { length: number; deletedRev: number; summary: { count: number; ids: Set<string> } }
>();

/**
 * Counts room conflicts and marks involved reservations using an O(N log N) sweep line
 * across constituent room-day buckets, including compound spaces.
 */
export function summarizeConflicts(reservations: readonly Reservation[]): { count: number; ids: Set<string> } {
  const deletedRev = getDeletedRevision();
  const cached = summarizeConflictsCache.get(reservations);
  if (cached && cached.length === reservations.length && cached.deletedRev === deletedRev) {
    return cached.summary;
  }
  const deleted = getReadonlyDeletedIds();
  const seenIds = new Set<string>();
  let hasDuplicateIds = false;
  const active: Reservation[] = [];

  for (let i = 0; i < reservations.length; i++) {
    const r = reservations[i];
    if (!isReservationActiveForAvailability(r, deleted) || isDateExemptFromConflicts(r.fecha)) continue;
    if (r.id) {
      if (seenIds.has(r.id)) {
        hasDuplicateIds = true;
        break;
      }
      seenIds.add(r.id);
    }
    active.push(r);
  }

  if (hasDuplicateIds) {
    const fullActive = reservations.filter(r => isReservationActiveForAvailability(r, deleted) && !isDateExemptFromConflicts(r.fecha));
    const detailed = detectAllConflicts(fullActive);
    const summary = { count: detailed.length, ids: getConflictReservationIds(fullActive, detailed) };
    summarizeConflictsCache.set(reservations, { length: reservations.length, deletedRev, summary });
    return summary;
  }

  const groups = new Map<string, SweepItem[]>();
  for (let i = 0; i < active.length; i++) {
    const r = active[i];
    if (!r.id || !r.espacio) continue;
    const constituents = getConstituentSpaces(r.espacio);
    if (constituents.length === 0) continue;
    const isMulti = constituents.length > 1;
    const intervals = getTimeIntervalsForReservation(r);
    for (let k = 0; k < intervals.length; k++) {
      const slot = intervals[k];
      for (let c = 0; c < constituents.length; c++) {
        const key = `${slot.date}|${constituents[c]}`;
        let list = groups.get(key);
        if (!list) {
          list = [];
          groups.set(key, list);
        }
        list.push({ id: r.id, start: slot.startMin, end: slot.endMin, isMulti });
      }
    }
  }

  const ids = new Set<string>();
  const multiPairs = new Set<string>();
  let count = 0;

  groups.forEach((list, key) => {
    if (list.length < 2) return;
    const date = key.slice(0, key.indexOf('|'));
    list.sort((a, b) => a.start - b.start);

    const heap: SweepItem[] = [];
    const unmarked = new Set<string>();
    let multiInHeap = 0;

    const pop = () => {
      const first = heap[0];
      if (first.isMulti) multiInHeap--;
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        while (true) {
          let c = i * 2 + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1].end < heap[c].end) c++;
          if (heap[i].end <= heap[c].end) break;
          const tmp = heap[i];
          heap[i] = heap[c];
          heap[c] = tmp;
          i = c;
        }
      }
      unmarked.delete(first.id);
    };

    for (let idx = 0; idx < list.length; idx++) {
      const item = list[idx];
      while (heap.length && heap[0].end <= item.start) pop();

      if (heap.length) {
        if (!item.isMulti || multiInHeap === 0) {
          count += heap.length;
        } else {
          // Deduplicate pairs where both reservations share multiple constituent rooms.
          for (let h = 0; h < heap.length; h++) {
            const peer = heap[h];
            if (!peer.isMulti) {
              count++;
              continue;
            }
            const pairKey = item.id < peer.id
              ? `${date}|${item.id}|${peer.id}`
              : `${date}|${peer.id}|${item.id}`;
            if (!multiPairs.has(pairKey)) {
              multiPairs.add(pairKey);
              count++;
            }
          }
        }
        ids.add(item.id);
        unmarked.forEach(id => ids.add(id));
        unmarked.clear();
      } else if (!ids.has(item.id)) {
        unmarked.add(item.id);
      }

      heap.push(item);
      if (item.isMulti) multiInHeap++;
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].end <= heap[i].end) break;
        const tmp = heap[p];
        heap[p] = heap[i];
        heap[i] = tmp;
        i = p;
      }
    }
  });

  const summary = { count, ids };
  summarizeConflictsCache.set(reservations, { length: reservations.length, deletedRev, summary });
  return summary;
}
