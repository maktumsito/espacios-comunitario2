import { readStorageJson, writeStorageJson } from './safeStorage';

let isHydrated = false;
let deletedRevision = 0;
const inMemoryDeletedSet = new Set<string>();

export const DELETED_IDS_KEY = 'reservas_comunitarias_deleted_v1';

function hydrateIfNeeded(): void {
  if (isHydrated) return;
  isHydrated = true;
  const parsed = readStorageJson<unknown>(DELETED_IDS_KEY, null);
  if (Array.isArray(parsed)) {
    parsed.forEach((id) => {
      if (typeof id === 'string' && id) {
        inMemoryDeletedSet.add(id);
      }
    });
    if (inMemoryDeletedSet.size > 0) deletedRevision++;
  }
}

function persistToStorage(): void {
  deletedRevision++;
  writeStorageJson(DELETED_IDS_KEY, Array.from(inMemoryDeletedSet));
}

/**
 * Returns the monotonic revision of the deleted-IDs store for cheap cache invalidation.
 */
export function getDeletedRevision(): number {
  hydrateIfNeeded();
  return deletedRevision;
}

/**
 * Returns a read-only view of the deleted-IDs set without copying it on hot paths.
 */
export function getReadonlyDeletedIds(): ReadonlySet<string> {
  hydrateIfNeeded();
  return inMemoryDeletedSet;
}

/**
 * Retrieves the Set of reservation IDs marked as deleted or soft-deleted.
 * Works both in browser (with memory cache + localStorage backing) and in-memory fallback.
 */
export function getDeletedIds(): Set<string> {
  hydrateIfNeeded();
  return new Set<string>(inMemoryDeletedSet);
}

/**
 * Records a reservation ID in the local storage deleted tracker to prevent ghost resurrection.
 */
export function recordDeletedId(id: string): void {
  if (!id) return;
  hydrateIfNeeded();
  if (!inMemoryDeletedSet.has(id)) {
    inMemoryDeletedSet.add(id);
    persistToStorage();
  }
}

/**
 * Records multiple reservation IDs in the local storage deleted tracker.
 */
export function recordDeletedIds(ids: string[]): void {
  if (!ids || !ids.length) return;
  hydrateIfNeeded();
  let changed = false;
  ids.forEach((id) => {
    if (id && !inMemoryDeletedSet.has(id)) {
      inMemoryDeletedSet.add(id);
      changed = true;
    }
  });
  if (changed) {
    persistToStorage();
  }
}

/**
 * Removes a reservation ID from the deleted tracker (e.g. on restoration or resurrection).
 */
export function unrecordDeletedId(id: string): void {
  if (!id) return;
  hydrateIfNeeded();
  if (inMemoryDeletedSet.has(id)) {
    inMemoryDeletedSet.delete(id);
    persistToStorage();
  }
}

/**
 * Removes multiple reservation IDs from the deleted tracker.
 */
export function unrecordDeletedIds(ids: string[]): void {
  if (!ids || !ids.length) return;
  hydrateIfNeeded();
  let changed = false;
  ids.forEach((id) => {
    if (id && inMemoryDeletedSet.has(id)) {
      inMemoryDeletedSet.delete(id);
      changed = true;
    }
  });
  if (changed) {
    persistToStorage();
  }
}

