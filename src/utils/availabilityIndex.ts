import type { Reservation, SpaceBlock, SpaceInfo } from '../types';
import {
  doSpacesConflict,
  findMaintenanceBlockConflicts,
  formatMinutesToTime,
  getConstituentSpaces,
  getTimeIntervalsForReservation,
  isDateExemptFromConflicts,
  isReservationActiveForAvailability,
  isTimeOverlapping,
  normalizeSpace,
  type DetectedBlockConflictDetail,
} from './conflictDetector';
import { getReadonlyDeletedIds } from './deletedReservationsStore';

export type AvailabilityIndex = Map<string, Reservation[]>;

export interface BuildAvailabilityIndexOptions {
  deletedIds?: ReadonlySet<string>;
  includeInactive?: boolean;
}

export function buildAvailabilityIndex(
  rows: readonly Reservation[],
  options: BuildAvailabilityIndexOptions = {}
): AvailabilityIndex {
  const index: AvailabilityIndex = new Map();
  const deletedIds = options.deletedIds || getReadonlyDeletedIds();

  for (const row of rows) {
    if (!options.includeInactive && !isReservationActiveForAvailability(row, deletedIds)) {
      continue;
    }
    for (const interval of getTimeIntervalsForReservation(row)) {
      for (const room of new Set(getConstituentSpaces(row.espacio))) {
        const key = `${interval.date}|${room}`;
        const list = index.get(key);
        if (list) list.push(row);
        else index.set(key, [row]);
      }
    }
  }
  return index;
}

/** Includes both sides of midnight and every constituent room. */
export function getAvailabilityCandidates(
  index: AvailabilityIndex,
  candidate: Partial<Reservation>
): Reservation[] {
  const rows = new Set<Reservation>();
  for (const interval of getTimeIntervalsForReservation(candidate)) {
    for (const room of new Set(getConstituentSpaces(candidate.espacio))) {
      index.get(`${interval.date}|${room}`)?.forEach((row) => rows.add(row));
    }
  }
  return [...rows];
}

export interface SpaceBlockIndex {
  byRoom: Map<string, SpaceBlock[]>;
  prefixBlocks: SpaceBlock[];
  allActive: SpaceBlock[];
}

export function buildSpaceBlockIndex(spaceBlocks: readonly SpaceBlock[]): SpaceBlockIndex {
  const byRoom = new Map<string, SpaceBlock[]>();
  const prefixBlocks: SpaceBlock[] = [];
  const allActive: SpaceBlock[] = [];

  for (const block of spaceBlocks) {
    if (!block || !block.activo) continue;
    allActive.push(block);
    if (block.bloquearSubEspacios) {
      prefixBlocks.push(block);
    }
    for (const room of new Set(getConstituentSpaces(block.espacio))) {
      const list = byRoom.get(room);
      if (list) list.push(block);
      else byRoom.set(room, [block]);
    }
  }

  return { byRoom, prefixBlocks, allActive };
}

function toExcludeSet(
  excludeReservationId?: string | readonly string[] | ReadonlySet<string>,
  candidateId?: string
): Set<string> {
  const excludeSet = new Set<string>();
  if (typeof excludeReservationId === 'string') {
    if (excludeReservationId) excludeSet.add(excludeReservationId);
  } else if (excludeReservationId instanceof Set) {
    excludeReservationId.forEach((id) => {
      if (id) excludeSet.add(id);
    });
  } else if (Array.isArray(excludeReservationId)) {
    excludeReservationId.forEach((id) => {
      if (id) excludeSet.add(id);
    });
  }
  if (candidateId) excludeSet.add(candidateId);
  return excludeSet;
}

/**
 * Checks a single candidate reservation against an already-built AvailabilityIndex
 * in O(K_room_day) instead of scanning the entire reservation array.
 */
export function checkIndexedSingleConflict(
  index: AvailabilityIndex,
  candidate: Partial<Reservation>,
  excludeReservationId?: string | readonly string[] | ReadonlySet<string>,
  excludeSeriesId?: string
): Reservation[] {
  if (!candidate.fecha || !candidate.horaInicio || !candidate.horaFin || !candidate.espacio) {
    return [];
  }
  if (isDateExemptFromConflicts(candidate.fecha)) {
    return [];
  }

  const candIntervals = getTimeIntervalsForReservation(candidate);
  if (candIntervals.length === 0) return [];

  const excludeSet = toExcludeSet(excludeReservationId, candidate.id);
  const deletedIds = getReadonlyDeletedIds();
  const candidates = getAvailabilityCandidates(index, candidate);
  if (candidates.length === 0) return [];

  const conflicting: Reservation[] = [];
  const seenIds = new Set<string>();

  for (const existing of candidates) {
    if (!existing || !existing.id) continue;
    if (excludeSet.has(existing.id)) continue;
    if (
      excludeSeriesId &&
      (existing.serieRecurrente === excludeSeriesId || existing.recurrenteId === excludeSeriesId)
    ) {
      continue;
    }
    if (isDateExemptFromConflicts(existing.fecha)) continue;
    if (!isReservationActiveForAvailability(existing, deletedIds)) continue;
    if (!doSpacesConflict(candidate.espacio, existing.espacio)) continue;

    const existingIntervals = getTimeIntervalsForReservation(existing);
    let overlaps = false;
    for (const cSlot of candIntervals) {
      for (const eSlot of existingIntervals) {
        if (
          cSlot.date === eSlot.date &&
          isTimeOverlapping(cSlot.startMin, cSlot.endMin, eSlot.startMin, eSlot.endMin)
        ) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) break;
    }

    if (overlaps && !seenIds.has(existing.id)) {
      seenIds.add(existing.id);
      conflicting.push(existing);
    }
  }

  return conflicting;
}

export function checkIndexedMaintenanceConflicts(
  blockIndex: SpaceBlockIndex,
  candidate: Partial<Reservation>
): DetectedBlockConflictDetail[] {
  if (!candidate.espacio || !candidate.fecha || !candidate.horaInicio || !candidate.horaFin) {
    return [];
  }
  const relevant = new Set<SpaceBlock>();
  for (const room of getConstituentSpaces(candidate.espacio)) {
    blockIndex.byRoom.get(room)?.forEach((b) => relevant.add(b));
  }
  blockIndex.prefixBlocks.forEach((b) => relevant.add(b));
  if (relevant.size === 0) return [];

  return findMaintenanceBlockConflicts([candidate], [...relevant]);
}

export interface SpaceAvailabilityStatus {
  spaceName: string;
  hasConflict: boolean;
  conflicts: Reservation[];
  conflictCount: number;
  conflictMessage?: string;
  maintenanceConflicts: DetectedBlockConflictDetail[];
  maintenanceConflict?: string;
  disabled: boolean;
  isFree: boolean;
}

export function getSpacesAvailabilityMap(
  index: AvailabilityIndex,
  query: {
    fecha: string;
    horaInicio: string;
    horaFin: string;
    terminaDiaSiguiente?: boolean;
  },
  spaces: readonly SpaceInfo[],
  blockSource?: SpaceBlockIndex | readonly SpaceBlock[],
  excludeReservationId?: string | readonly string[] | ReadonlySet<string>,
  excludeSeriesId?: string
): Map<string, SpaceAvailabilityStatus> {
  const result = new Map<string, SpaceAvailabilityStatus>();
  if (!query.fecha || !query.horaInicio || !query.horaFin) {
    for (const sp of spaces) {
      result.set(sp.name, {
        spaceName: sp.name,
        hasConflict: false,
        conflicts: [],
        conflictCount: 0,
        maintenanceConflicts: [],
        disabled: sp.activo === false,
        isFree: sp.activo !== false,
      });
    }
    return result;
  }

  const blockIndex = Array.isArray(blockSource)
    ? buildSpaceBlockIndex(blockSource)
    : (blockSource as SpaceBlockIndex | undefined);

  for (const sp of spaces) {
    const disabled = sp.activo === false;
    const candidate: Partial<Reservation> = {
      fecha: query.fecha,
      horaInicio: query.horaInicio,
      horaFin: query.horaFin,
      terminaDiaSiguiente: Boolean(query.terminaDiaSiguiente),
      espacio: sp.name,
    };

    const conflicts = checkIndexedSingleConflict(
      index,
      candidate,
      excludeReservationId,
      excludeSeriesId
    );
    const maintenanceConflicts = blockIndex
      ? checkIndexedMaintenanceConflicts(blockIndex, candidate)
      : [];

    const hasConflict = conflicts.length > 0;
    const hasMaintenance = maintenanceConflicts.length > 0;
    const firstConflict = conflicts[0];
    const conflictMessage = firstConflict
      ? `Ocupado por ${firstConflict.tipoActividad || 'actividad'} (${firstConflict.horaInicio}-${firstConflict.horaFin})`
      : undefined;
    const maintenanceConflict = maintenanceConflicts[0]
      ? `Bloqueo: ${maintenanceConflicts[0].block.motivo} (${
          maintenanceConflicts[0].block.todoElDia
            ? 'Todo el día'
            : `${formatMinutesToTime(maintenanceConflicts[0].overlapStartMin)}-${formatMinutesToTime(maintenanceConflicts[0].overlapEndMin)}`
        })`
      : undefined;

    result.set(sp.name, {
      spaceName: sp.name,
      hasConflict,
      conflicts,
      conflictCount: conflicts.length,
      conflictMessage,
      maintenanceConflicts,
      maintenanceConflict,
      disabled,
      isFree: !disabled && !hasConflict && !hasMaintenance,
    });
  }

  return result;
}
