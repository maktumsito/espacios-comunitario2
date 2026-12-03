import type { Reservation, SpaceBlock, SpaceInfo } from '../types';
import {
  buildAvailabilityIndex,
  buildSpaceBlockIndex,
  checkIndexedMaintenanceConflicts,
  checkIndexedSingleConflict,
  type AvailabilityIndex,
} from './availabilityIndex';
import {
  createAutomationEvent,
  type AutomationDomainEventType,
  type AutomationEvent,
  type AutomationEventBus,
} from './automationEventBus';
import {
  formatMinutesToTime,
  getConstituentSpaces,
  getTimeIntervalsForReservation,
  isReservationActiveForAvailability,
  normalizeSpace,
} from './conflictDetector';
import { isChileanHoliday } from './holidayUtils';
import { isCakeDate, isMunicipalActivity } from './reservationCakes';
import { normalizeActivityType } from './reservationVisuals';

export interface FreedSpaceWindow {
  espacio: string;
  fecha: string;
  startTime: string;
  endTime: string;
  mergedWindowStart: string;
  mergedWindowEnd: string;
  releasedReservationIds: string[];
}

export interface CandidateOpportunity {
  candidateReservationId: string;
  candidateDescription: string;
  candidateResponsable: string;
  currentFecha: string;
  currentEspacio: string;
  currentHorario: string;
  targetFecha: string;
  targetEspacio: string;
  targetStartTime: string;
  targetEndTime: string;
  reason: string;
  requiresHumanConfirmation: true;
}

export interface SpaceReleaseSummary {
  releasedSpaces: string[];
  releasedDates: string[];
  freedWindows: FreedSpaceWindow[];
  freedBirthdayQuota: number;
  freedCakeQuantity: number;
  candidateOpportunities: CandidateOpportunity[];
  autonomousActionTaken: false;
}

export interface BuildSpaceReleaseSummaryInput {
  releasedReservations: readonly Reservation[];
  remainingReservations: readonly Reservation[];
  pendingCandidates?: readonly Reservation[];
  spaces?: readonly SpaceInfo[];
  spaceBlocks?: readonly SpaceBlock[];
  availabilityIndex?: AvailabilityIndex;
}

function mergeIntervals(
  intervals: Array<{ startMin: number; endMin: number; id: string }>
): Array<{ startMin: number; endMin: number; ids: string[] }> {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const merged: Array<{ startMin: number; endMin: number; ids: string[] }> = [];

  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (last && item.startMin <= last.endMin) {
      last.endMin = Math.max(last.endMin, item.endMin);
      if (!last.ids.includes(item.id)) last.ids.push(item.id);
    } else {
      merged.push({
        startMin: item.startMin,
        endMin: item.endMin,
        ids: [item.id],
      });
    }
  }
  return merged;
}

function countActiveBirthdaysOnDate(
  date: string,
  reservations: readonly Reservation[],
  excludeId?: string
): number {
  const keys = new Set<string>();
  for (const r of reservations) {
    if (!r || !r.fecha || r.id === excludeId) continue;
    if (!isReservationActiveForAvailability(r, new Set())) continue;
    if (normalizeActivityType(r.tipoActividad) !== 'CUMPLEANOS') continue;
    if (r.fecha.trim().split('T')[0] !== date) continue;
    const sId = (r.serieRecurrente || r.recurrenteId || '').trim();
    keys.add(sId ? `series:${sId}:${date}` : `id:${r.id}`);
  }
  return keys.size;
}

/**
 * Computes liberated space-time windows, freed birthday/cake quotas, and read-only
 * candidate opportunities after cancellation, deletion, or manual release.
 * Never mutates or creates reservations autonomously.
 */
export function buildSpaceReleaseSummary(
  input: BuildSpaceReleaseSummaryInput
): SpaceReleaseSummary {
  const {
    releasedReservations,
    remainingReservations,
    pendingCandidates,
    spaces = [],
    spaceBlocks = [],
    availabilityIndex,
  } = input;

  if (!releasedReservations || releasedReservations.length === 0) {
    return {
      releasedSpaces: [],
      releasedDates: [],
      freedWindows: [],
      freedBirthdayQuota: 0,
      freedCakeQuantity: 0,
      candidateOpportunities: [],
      autonomousActionTaken: false,
    };
  }

  const releasedIds = new Set(releasedReservations.map((r) => r.id).filter(Boolean));
  const activeRemaining = remainingReservations.filter(
    (r) => r && !releasedIds.has(r.id) && isReservationActiveForAvailability(r, new Set())
  );
  const index = availabilityIndex || buildAvailabilityIndex(activeRemaining);
  const blockIndex = buildSpaceBlockIndex(spaceBlocks);
  const disabledSpaces = new Set(
    spaces.filter((s) => s.activo === false).map((s) => normalizeSpace(s.name))
  );

  const grouped = new Map<
    string,
    { espacio: string; fecha: string; items: Array<{ startMin: number; endMin: number; id: string }> }
  >();
  const releasedSpacesSet = new Set<string>();
  const releasedDatesSet = new Set<string>();
  const birthdaySlotKeys = new Set<string>();
  let freedCakeQuantity = 0;

  for (const rel of releasedReservations) {
    if (!rel) continue;
    if (rel.espacio) releasedSpacesSet.add(rel.espacio);
    if (rel.fecha) releasedDatesSet.add(rel.fecha);

    if (normalizeActivityType(rel.tipoActividad) === 'CUMPLEANOS' && rel.fecha) {
      const sId = (rel.serieRecurrente || rel.recurrenteId || '').trim();
      birthdaySlotKeys.add(sId ? `series:${sId}:${rel.fecha}` : `id:${rel.id}:${rel.fecha}`);
    }

    if (
      isMunicipalActivity(rel.tipoActividad) &&
      isCakeDate(rel.fecha) &&
      Number(rel.cantidadTortas) > 0
    ) {
      freedCakeQuantity += Number(rel.cantidadTortas) || 0;
    }

    const intervals = getTimeIntervalsForReservation(rel);
    const rooms = rel.espacio ? getConstituentSpaces(rel.espacio) : [];
    const targetRooms = rooms.length > 0 ? rooms : rel.espacio ? [normalizeSpace(rel.espacio)] : [];

    for (const slot of intervals) {
      for (const room of targetRooms) {
        const key = `${slot.date}|${room}`;
        const bucket = grouped.get(key) || {
          espacio: room,
          fecha: slot.date,
          items: [],
        };
        bucket.items.push({
          startMin: slot.startMin,
          endMin: slot.endMin,
          id: rel.id || `${slot.date}_${slot.startMin}`,
        });
        grouped.set(key, bucket);
      }
    }
  }

  const freedWindows: FreedSpaceWindow[] = [];
  for (const bucket of grouped.values()) {
    const merged = mergeIntervals(bucket.items);
    for (const m of merged) {
      const startTime = formatMinutesToTime(m.startMin);
      const endTime = formatMinutesToTime(m.endMin);
      freedWindows.push({
        espacio: bucket.espacio,
        fecha: bucket.fecha,
        startTime,
        endTime,
        mergedWindowStart: startTime,
        mergedWindowEnd: endTime,
        releasedReservationIds: m.ids,
      });
    }
  }

  freedWindows.sort(
    (a, b) =>
      a.fecha.localeCompare(b.fecha) ||
      a.espacio.localeCompare(b.espacio) ||
      a.mergedWindowStart.localeCompare(b.mergedWindowStart)
  );

  // Identify read-only candidate opportunities from displaced/conflicting active reservations
  // or explicit pendingCandidates on the same freed date(s)
  const candidatePool: Reservation[] = [];
  const seenCandidateIds = new Set<string>();

  if (pendingCandidates && pendingCandidates.length > 0) {
    for (const c of pendingCandidates) {
      if (!c || !c.id || releasedIds.has(c.id) || seenCandidateIds.has(c.id)) continue;
      seenCandidateIds.add(c.id);
      candidatePool.push(c);
    }
  } else {
    for (const r of activeRemaining) {
      if (!r || !r.id || !releasedDatesSet.has(r.fecha)) continue;
      if (seenCandidateIds.has(r.id)) continue;
      // Only consider reservations that currently have a conflict in activeRemaining
      const currentConflicts = checkIndexedSingleConflict(index, r, r.id);
      if (currentConflicts.length > 0) {
        seenCandidateIds.add(r.id);
        candidatePool.push(r);
      }
    }
  }

  const candidateOpportunities: CandidateOpportunity[] = [];
  for (const cand of candidatePool) {
    if (!cand.horaInicio || !cand.horaFin) continue;
    const candIntervals = getTimeIntervalsForReservation(cand);
    if (candIntervals.length === 0) continue;
    const candDuration = candIntervals[0].endMin - candIntervals[0].startMin;
    if (candDuration <= 0) continue;

    for (const win of freedWindows) {
      if (disabledSpaces.has(normalizeSpace(win.espacio))) continue;
      if (isChileanHoliday(win.fecha)) continue;

      const winStartMin =
        Number(win.mergedWindowStart.slice(0, 2)) * 60 +
        Number(win.mergedWindowStart.slice(3, 5));
      const winEndMin =
        Number(win.mergedWindowEnd.slice(0, 2)) * 60 +
        Number(win.mergedWindowEnd.slice(3, 5));
      if (winEndMin - winStartMin < candDuration) continue;

      const targetStartMin = winStartMin;
      const targetEndMin = winStartMin + candDuration;
      const targetStartTime = formatMinutesToTime(targetStartMin);
      const targetEndTime = formatMinutesToTime(targetEndMin);

      if (
        normalizeActivityType(cand.tipoActividad) === 'CUMPLEANOS' &&
        countActiveBirthdaysOnDate(win.fecha, activeRemaining, cand.id) >= 2
      ) {
        continue;
      }

      const probe: Partial<Reservation> = {
        ...cand,
        fecha: win.fecha,
        espacio: win.espacio,
        horaInicio: targetStartTime,
        horaFin: targetEndTime,
        terminaDiaSiguiente: false,
      };

      const conflictsInTarget = checkIndexedSingleConflict(index, probe, cand.id);
      if (conflictsInTarget.length > 0) continue;

      const blockConflicts = checkIndexedMaintenanceConflicts(blockIndex, probe);
      if (blockConflicts.length > 0) continue;

      candidateOpportunities.push({
        candidateReservationId: cand.id,
        candidateDescription: cand.descripcion || cand.tipoActividad || 'Actividad',
        candidateResponsable: cand.responsable || 'Sin responsable',
        currentFecha: cand.fecha,
        currentEspacio: cand.espacio,
        currentHorario: `${cand.horaInicio}-${cand.horaFin}`,
        targetFecha: win.fecha,
        targetEspacio: win.espacio,
        targetStartTime,
        targetEndTime,
        reason: `Tramo liberado compatible (${win.mergedWindowStart}–${win.mergedWindowEnd}) sin topamientos ni bloqueos.`,
        requiresHumanConfirmation: true,
      });
      break;
    }
  }

  return {
    releasedSpaces: [...releasedSpacesSet].sort(),
    releasedDates: [...releasedDatesSet].sort(),
    freedWindows,
    freedBirthdayQuota: birthdaySlotKeys.size,
    freedCakeQuantity,
    candidateOpportunities,
    autonomousActionTaken: false,
  };
}

export interface SpaceReleaseEventPayload extends Record<string, unknown> {
  releasedReservations: readonly Reservation[];
  remainingReservations: readonly Reservation[];
  pendingCandidates?: readonly Reservation[];
  spaces?: readonly SpaceInfo[];
  spaceBlocks?: readonly SpaceBlock[];
}

export function buildSpaceReleaseEvent(input: {
  type: Extract<
    AutomationDomainEventType,
    'reservation.cancelled' | 'reservation.deleted' | 'space.released' | 'space.block_saved'
  >;
  entityId: string;
  actorId: string;
  actorType?: 'user' | 'system';
  idempotencyKey?: string;
  payload: SpaceReleaseEventPayload;
}): AutomationEvent<SpaceReleaseEventPayload> {
  return createAutomationEvent({
    type: input.type,
    entityId: input.entityId,
    entityType: 'reservation',
    actorId: input.actorId,
    actorType: input.actorType || 'user',
    idempotencyKey: input.idempotencyKey,
    payload: input.payload,
  });
}

export function registerSpaceReleaseAutomationHandler(
  bus: AutomationEventBus,
  onSummaryComputed?: (
    summary: SpaceReleaseSummary,
    event: AutomationEvent
  ) => void | Promise<void>
): () => void {
  bus.registerHandler('AUTO-ESP-02', async (event) => {
    const payload = (event.payload || {}) as Partial<SpaceReleaseEventPayload>;
    const released = Array.isArray(payload.releasedReservations)
      ? payload.releasedReservations
      : [];
    const remaining = Array.isArray(payload.remainingReservations)
      ? payload.remainingReservations
      : [];

    const summary = buildSpaceReleaseSummary({
      releasedReservations: released,
      remainingReservations: remaining,
      pendingCandidates: Array.isArray(payload.pendingCandidates)
        ? payload.pendingCandidates
        : undefined,
      spaces: Array.isArray(payload.spaces) ? payload.spaces : undefined,
      spaceBlocks: Array.isArray(payload.spaceBlocks) ? payload.spaceBlocks : undefined,
    });

    if (onSummaryComputed) {
      await onSummaryComputed(summary, event);
    }
    return summary;
  });

  return () => {
    bus.unregisterHandler('AUTO-ESP-02');
  };
}
