import type { Reservation, SpaceBlock } from '../types';
import { findMaintenanceBlockConflicts, findReservationConflicts, isReservationActiveForAvailability } from './conflictDetector';
import { sameScheduleSlot, type ScheduleSlot } from './recurringSchedule';
import { buildReservationIdIndex } from './reservationIndex';

/** Omit whole dates, restoring their original occupancy before checking the remaining dates. */
export function availableRecurringEditSlots(
  slots: ScheduleSlot[],
  history: Reservation[],
  affectedIds: readonly string[],
  blocks: readonly SpaceBlock[] = [],
  originals = buildReservationIdIndex(history),
) {
  const omittedDates = new Set<string>();
  let availableSlots = slots;
  while (availableSlots.length) {
    const excluded = new Set(affectedIds.filter(id => !omittedDates.has(originals.get(id)?.fecha || '')));
    const candidates = availableSlots.map((slot, index) => ({ ...slot, id: slot.sourceId || `PREVIEW_${index}`, estado: 'activa' } as Reservation));
    const changed = candidates.filter((candidate, index) => {
      const original = originals.get(availableSlots[index].sourceId || '');
      return !original || !isReservationActiveForAvailability(original) || !sameScheduleSlot(original, candidate);
    });
    const unchanged = candidates.filter(row => !changed.includes(row)).map(row => ({ ...row, id: `UNCHANGED_${row.id}` }));
    const conflicts = findReservationConflicts(changed, [...history, ...unchanged], { excludeReservationIds: excluded, allowCandidateSelfConflicts: false });
    const unavailable = new Set(conflicts.map(conflict => conflict.reserva.fecha));
    // Both dates of an intra-batch collision must be omitted, including overnight sessions.
    const changedIds = new Set(changed.map(row => row.id));
    conflicts.forEach(conflict => {
      if (changedIds.has(conflict.conflictingWith.id)) unavailable.add(conflict.conflictingWith.fecha);
    });
    findMaintenanceBlockConflicts(changed, blocks).forEach(conflict => {
      if (conflict.reserva.fecha) unavailable.add(conflict.reserva.fecha);
    });
    if (!unavailable.size) break;
    unavailable.forEach(date => omittedDates.add(date));
    availableSlots = availableSlots.filter(slot => !omittedDates.has(slot.fecha));
  }
  return { slots: availableSlots, omittedDates: [...omittedDates].sort() };
}
