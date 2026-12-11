import type { Reservation, SpaceBlock, SpaceInfo, SpaceRating } from '../types';

export type OptimisticEntityKind = 'reservation' | 'space' | 'spaceBlock' | 'rating';

export interface OptimisticMutationHandle {
  opId: string;
  commit: () => void;
  rollback: () => void;
}

export interface OptimisticReservationPatch {
  opId: string;
  createdAt: number;
  upserts: Reservation[];
  deletedIds: string[];
}

export interface OptimisticOverlayStore {
  applyReservationPatch(patch: Omit<OptimisticReservationPatch, 'createdAt'>): OptimisticMutationHandle;
  projectReservations(confirmed: readonly Reservation[]): Reservation[];
  applySpacePatch(opId: string, nextSpaces: SpaceInfo[]): OptimisticMutationHandle;
  projectSpaces(confirmed: readonly SpaceInfo[]): SpaceInfo[];
  applySpaceBlockPatch(opId: string, upserts: SpaceBlock[], deletedIds: string[]): OptimisticMutationHandle;
  projectSpaceBlocks(confirmed: readonly SpaceBlock[]): SpaceBlock[];
  applyRatingPatch(opId: string, upserts: SpaceRating[], deletedIds: string[]): OptimisticMutationHandle;
  projectRatings(confirmed: readonly SpaceRating[]): SpaceRating[];
  isPendingReservation(id: string): boolean;
  subscribe(listener: () => void): () => void;
  clearAll(): void;
}

function compareReservationsAsc(a: Reservation, b: Reservation): number {
  const fa = a.fecha || '';
  const fb = b.fecha || '';
  if (fa !== fb) return fa < fb ? -1 : 1;
  const ha = a.horaInicio || '';
  const hb = b.horaInicio || '';
  if (ha !== hb) return ha < hb ? -1 : 1;
  return 0;
}

const storeRevisions = new WeakMap<OptimisticOverlayStore, () => number>();

export function getOptimisticOverlayRevision(store: OptimisticOverlayStore = optimisticOverlay): number {
  return storeRevisions.get(store)?.() ?? 0;
}

export function createOptimisticOverlayStore(): OptimisticOverlayStore {
  const reservationPatches = new Map<string, OptimisticReservationPatch>();
  const spacePatches = new Map<string, SpaceInfo[]>();
  const spaceBlockPatches = new Map<string, { upserts: SpaceBlock[]; deletedIds: string[] }>();
  const ratingPatches = new Map<string, { upserts: SpaceRating[]; deletedIds: string[] }>();
  const listeners = new Set<() => void>();
  let revision = 0;

  const notify = () => {
    revision++;
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const makeHandle = <T>(
    opId: string,
    map: Map<string, T>,
  ): OptimisticMutationHandle => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (map.delete(opId)) {
        notify();
      }
    };
    return {
      opId,
      commit: settle,
      rollback: settle,
    };
  };

  const store: OptimisticOverlayStore = {
    applyReservationPatch(patch) {
      const normalized: OptimisticReservationPatch = {
        opId: patch.opId,
        createdAt: Date.now(),
        upserts: patch.upserts.map((item) => ({ ...item })),
        deletedIds: [...patch.deletedIds],
      };
      reservationPatches.set(patch.opId, normalized);
      notify();
      return makeHandle(patch.opId, reservationPatches);
    },

    projectReservations(confirmed) {
      if (reservationPatches.size === 0) {
        return confirmed as Reservation[];
      }
      const byId = new Map<string, Reservation>(confirmed.map((row) => [row.id, row]));
      for (const patch of reservationPatches.values()) {
        for (const id of patch.deletedIds) {
          byId.delete(id);
        }
        for (const row of patch.upserts) {
          byId.set(row.id, row);
        }
      }
      return [...byId.values()].sort(compareReservationsAsc);
    },

    applySpacePatch(opId, nextSpaces) {
      spacePatches.set(opId, [...nextSpaces]);
      notify();
      return makeHandle(opId, spacePatches);
    },

    projectSpaces(confirmed) {
      if (spacePatches.size === 0) {
        return confirmed as SpaceInfo[];
      }
      let latest: SpaceInfo[] | undefined;
      for (const patch of spacePatches.values()) {
        latest = patch;
      }
      return latest ?? (confirmed as SpaceInfo[]);
    },

    applySpaceBlockPatch(opId, upserts, deletedIds) {
      spaceBlockPatches.set(opId, {
        upserts: upserts.map((b) => ({ ...b })),
        deletedIds: [...deletedIds],
      });
      notify();
      return makeHandle(opId, spaceBlockPatches);
    },

    projectSpaceBlocks(confirmed) {
      if (spaceBlockPatches.size === 0) {
        return confirmed as SpaceBlock[];
      }
      let current = [...confirmed];
      for (const patch of spaceBlockPatches.values()) {
        if (patch.deletedIds.length > 0) {
          const deleted = new Set(patch.deletedIds);
          current = current.filter((b) => !deleted.has(b.id));
        }
        for (const upsert of patch.upserts) {
          const idx = current.findIndex((b) => b.id === upsert.id);
          if (idx >= 0) {
            current[idx] = upsert;
          } else {
            current = [upsert, ...current];
          }
        }
      }
      return current;
    },

    applyRatingPatch(opId, upserts, deletedIds) {
      ratingPatches.set(opId, {
        upserts: upserts.map((r) => ({ ...r })),
        deletedIds: [...deletedIds],
      });
      notify();
      return makeHandle(opId, ratingPatches);
    },

    projectRatings(confirmed) {
      if (ratingPatches.size === 0) {
        return confirmed as SpaceRating[];
      }
      let current = [...confirmed];
      for (const patch of ratingPatches.values()) {
        if (patch.deletedIds.length > 0) {
          const deleted = new Set(patch.deletedIds);
          current = current.filter((r) => !deleted.has(r.id));
        }
        for (const upsert of patch.upserts) {
          const idx = current.findIndex(
            (r) => r.id === upsert.id || (upsert.reservationId && r.reservationId === upsert.reservationId),
          );
          if (idx >= 0) {
            current[idx] = upsert;
          } else {
            current = [upsert, ...current];
          }
        }
      }
      return current.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    },

    isPendingReservation(id) {
      for (const patch of reservationPatches.values()) {
        if (patch.deletedIds.includes(id) || patch.upserts.some((r) => r.id === id)) {
          return true;
        }
      }
      return false;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    clearAll() {
      const hadAny =
        reservationPatches.size > 0 ||
        spacePatches.size > 0 ||
        spaceBlockPatches.size > 0 ||
        ratingPatches.size > 0;
      reservationPatches.clear();
      spacePatches.clear();
      spaceBlockPatches.clear();
      ratingPatches.clear();
      if (hadAny) {
        notify();
      }
    },
  };

  storeRevisions.set(store, () => revision);
  return store;
}

export const optimisticOverlay: OptimisticOverlayStore = createOptimisticOverlayStore();
