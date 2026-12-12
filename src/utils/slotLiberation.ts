import type { Reservation } from '../types';
import { buildSpaceReleaseSummary, type BuildSpaceReleaseSummaryInput } from './spaceReleaseAutomation';
import { buildAvailabilityIndex, buildSpaceBlockIndex, checkIndexedSingleConflict, checkIndexedMaintenanceConflicts } from './availabilityIndex';
import { normalizeSpace } from './conflictDetector';
import { isChileanHoliday } from './holidayUtils';

export function buildPostCancellationSlotAlternatives(
  row: Reservation, remaining: readonly Reservation[],
  options: Pick<BuildSpaceReleaseSummaryInput, 'spaces' | 'spaceBlocks' | 'pendingCandidates'> = {}
) {
  const current = remaining.filter(other => other.estado !== 'cancelada');
  const availabilityIndex = buildAvailabilityIndex(current);
  const blocks = buildSpaceBlockIndex(options.spaceBlocks || []);
  const summary = buildSpaceReleaseSummary({
    ...options,
    availabilityIndex,
    releasedReservations: row.estado === 'cancelada' ? [row] : [],
    remainingReservations: current,
  });
  // A later booking or maintenance may already have occupied the cancelled interval.
  const freedWindows = summary.freedWindows.filter(({ fecha, espacio, startTime, endTime }) => {
    if (isChileanHoliday(fecha) || options.spaces?.some(s => s.activo === false && normalizeSpace(s.name) === normalizeSpace(espacio))) return false;
    const slot = { fecha, espacio, horaInicio: startTime, horaFin: endTime };
    return !checkIndexedSingleConflict(availabilityIndex, slot).length &&
      !checkIndexedMaintenanceConflicts(blocks, slot).length;
  });
  return { ...summary, freedWindows };
}
