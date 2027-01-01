/**
 * Estimates observed server reads in this browser session, per Pacific quota day.
 * This is not the project-wide billing counter (rules, indexes and other clients are excluded).
 */

import { readStorageJson, removeStorageItem, writeStorageJson } from './safeStorage';

interface FirestoreReadStats {
  [module: string]: number;
}

interface PersistedReads {
  day: string;
  reads: FirestoreReadStats;
}

const READS_STORAGE_KEY = 'dev_firestore_reads_tracker_v2';

let inMemoryReads: FirestoreReadStats = {};
let trackedDay = '';

function quotaDay(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

function loadPersistedReads(): FirestoreReadStats {
  const today = quotaDay();
  if (trackedDay !== today) {
    trackedDay = today;
    inMemoryReads = {};
  }
  const persisted = readStorageJson<PersistedReads | null>(READS_STORAGE_KEY, null, 'session');
  if (persisted && persisted.day === today && persisted.reads && typeof persisted.reads === 'object') {
    inMemoryReads = Object.fromEntries(Object.entries(persisted.reads)
      .filter(([, count]) => typeof count === 'number' && Number.isFinite(count) && count >= 0)) as FirestoreReadStats;
  }
  return inMemoryReads;
}

function persistReads(): void {
  writeStorageJson(READS_STORAGE_KEY, { day: trackedDay, reads: inMemoryReads }, 'session');
}

/**
 * Records a read batch for a given module/collection.
 * In development, prints an informational debug notice.
 */
export function recordFirestoreRead(module: string, count: number): void {
  if (!module || !Number.isFinite(count) || count <= 0) return;
  loadPersistedReads();

  inMemoryReads[module] = (inMemoryReads[module] || 0) + count;
  persistReads();

  if ((import.meta as any).env?.DEV) {
    const totalModule = inMemoryReads[module];
    const totalAll = getTotalFirestoreReads();
    console.debug(
      `📊 [Firestore Read Tracker] ${module}: +${count} lectura(s) | Módulo: ${totalModule} | Estimación diaria de esta sesión: ${totalAll}`
    );
  }
}

/**
 * Returns total cumulative reads across all tracked modules.
 */
export function getTotalFirestoreReads(): number {
  const stats = loadPersistedReads();
  return Object.values(stats).reduce((acc, val) => acc + val, 0);
}

/**
 * Resets the read tracker for the current session.
 */
export function resetFirestoreReadTracker(): void {
  inMemoryReads = {};
  removeStorageItem(READS_STORAGE_KEY, 'session');
}
