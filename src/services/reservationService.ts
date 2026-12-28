import { firestoreReadPolicy } from '../firebase/readPolicy';
import { sharedOnSnapshot as onSnapshot } from '../firebase/sharedSnapshot';
import {
  collection,
  doc,
  documentId,
  getDocs,
  getDoc,
  limit,
  query,
  startAfter,
  where,
  orderBy,
  runTransaction,
  usesDataApi,
  Unsubscribe
} from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { Reservation } from '../types';
import { getAuthSessionToken, getStoredAuthUser, isCoordinatorOrAdmin, userCanCreateReservations, userCanEditReservations, userCanDeleteReservations } from './authService';
import { writeReservations, readPendingOperations, hasReservationMaterialChange, type WriteOptions, type WriteResult } from './reservationWriter';
import { updateOperationJournal } from './reservationOperationJournal';
export { getPendingOperations, readPendingOperations, hasReservationMaterialChange, hasReservationOccupancyChange, ReservationWriteError, ReservationVersionError } from './reservationWriter';
import { INITIAL_RESERVATIONS } from '../data/initialData';
import { isChileanHoliday } from '../utils/holidayUtils';
import { normalizeSpaceName } from '../data/spacesData';
import { addChileCalendarDays, getChileLocalDateString } from '../utils/dateUtils';
import { generateSecureId } from '../utils/dataNormalization';
import { checkSingleConflict } from '../utils/conflictDetector';
import {
  getIndexedDbReservations,
  setIndexedDbReservations
} from '../utils/indexedDbStorage';
import { validateStrictCalendarDate } from '../utils/validationUtils';
import { recordFirestoreRead } from '../utils/firestoreTracker';

// ============================================================================
// CACHE VERSIONING & CONFIGURATION
// ============================================================================

export const CURRENT_CACHE_VERSION = 6;
export const CACHE_SCHEMA_VERSION = '2.2.0';
export const SLOTS_COLLECTION = 'schedule_slots';

const COLLECTION_NAME = 'reservas';
const LOCAL_STORAGE_KEY = `reservas_comunitarias_cache_v${CURRENT_CACHE_VERSION}`;
const CACHE_METADATA_KEY = `reservas_comunitarias_meta_v${CURRENT_CACHE_VERSION}`;

const isBrowser = typeof window !== 'undefined' && typeof localStorage !== 'undefined';

// Legacy keys to clean up and migrate automatically
const LEGACY_STORAGE_KEYS = [
  'reservas_comunitarias_cache_v5',
  'reservas_comunitarias_cache_v4',
  'reservas_comunitarias_cache_v3',
  'reservas_comunitarias_cache',
  'colegio_reservas_cache_meta_v2',
  'colegio_reservas_cache_meta_v1'
];

export interface CacheVersionMetadata {
  version: number;
  schemaVersion: string;
  dataHash: string;
  lastFirestoreHash: string | null;
  timestamp: number;
  count: number;
  lastSyncTime: number | null;
}

// In-memory cache & tracked data hash for 0ms synchronous retrieval
let inMemoryReservationsCache: Reservation[] | null = null;
let inMemoryDataHash: string | null = null;
let inMemoryLastFirestoreHash: string | null = null;
let cachedFilteredCache: Reservation[] | null = null;
let cachedFilteredSource: Reservation[] | null = null;
let cachedFilteredDeletedRev = -1;
let pendingLocalStorageWrite: { payload: Reservation[] } | null = null;
let pendingLocalStorageTimer: ReturnType<typeof setTimeout> | null = null;
let localStorageFlushListenerAttached = false;

export function flushLocalCachePersistence(): void {
  if (!pendingLocalStorageWrite) return;
  const { payload } = pendingLocalStorageWrite;
  pendingLocalStorageWrite = null;
  if (pendingLocalStorageTimer) {
    clearTimeout(pendingLocalStorageTimer);
    pendingLocalStorageTimer = null;
  }
  if (!isBrowser) return;
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    cleanupLegacyStorageKeys();
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      console.warn('LocalStorage quota limit reached; dataset safely stored in IndexedDB and in-memory.');
    }
  }
}

function attachLocalStorageFlushListeners(): void {
  if (!isBrowser || localStorageFlushListenerAttached || typeof window === 'undefined') return;
  localStorageFlushListenerAttached = true;
  window.addEventListener('pagehide', flushLocalCachePersistence);
  window.addEventListener('beforeunload', flushLocalCachePersistence);
}

// ============================================================================
// DETERMINISTIC DATA HASHING ENGINE (CYRB53)
// ============================================================================

export function fastHashRowStream(rows: readonly string[], seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;

  for (let r = 0; r < rows.length; r++) {
    if (r > 0) {
      h1 = Math.imul(h1 ^ 35, 2654435761); // '#'
      h2 = Math.imul(h2 ^ 35, 1597334677);
      h1 = Math.imul(h1 ^ 35, 2654435761); // '#'
      h2 = Math.imul(h2 ^ 35, 1597334677);
    }
    const row = rows[r];
    for (let i = 0; i < row.length; i++) {
      const ch = row.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
  }

  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/**
 * Computes a deterministic canonical hash for any collection of reservations.
 * Invariant to array ordering, includes all domain-critical fields (dates, times, space, equipment, recurrence, notes).
 * Uses zero-allocation row streaming to avoid huge intermediate string allocations.
 */
export function calculateReservationsHash(reservations: readonly Reservation[]): string {
  if (!reservations || reservations.length === 0) return 'empty_hash_v0';

  // Sort deterministically by ID to ensure order invariance (fast string comparison without localeCompare overhead)
  const sorted = [...reservations].sort((a, b) => {
    const idA = a.id || '';
    const idB = b.id || '';
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
  const rows: string[] = new Array(sorted.length);

  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    const equipStr = r.equipamientoSolicitado && r.equipamientoSolicitado.length > 0
      ? r.equipamientoSolicitado
          .map(e => `${e.equipmentId || e.equipmentName || ''}:${e.quantity || 1}`)
          .sort()
          .join(',')
      : '';

    const delReqStr = r.solicitudEliminacion
      ? `${r.solicitudEliminacion.solicitadoPor || ''}:${r.solicitudEliminacion.fechaSolicitud || ''}:${r.solicitudEliminacion.motivo || ''}:${r.solicitudEliminacion.esSerie ? '1' : '0'}:${JSON.stringify(r.solicitudEliminacion.seleccion || [])}:${r.solicitudEliminacion.alcance || ''}:${r.solicitudEliminacion.fechaDesde || ''}`
      : '';
    const letterStr = r.cartaCompromisoAdjunta
      ? `${r.cartaCompromisoAdjunta.name || ''}:${r.cartaCompromisoAdjunta.uploadedAt || ''}`
      : '';

    rows[i] = `${r.id || ''}|${r.version ?? 0}|${r.fecha || ''}|${r.horaInicio || ''}|${r.horaFin || ''}|${r.espacio || ''}|${r.tipoActividad || ''}|${r.tipoPrestamo || ''}|${r.responsable || ''}|${r.descripcion || ''}|${r.cantidadParticipantes || 0}|${r.importante || ''}|${r.realizada || ''}|${r.serieRecurrente || r.recurrenteId || ''}|${equipStr}|${r.comentarios || ''}|${r.estado || ''}|${r.terminaDiaSiguiente ? '1' : '0'}|${r.rut || ''}|${r.telefonoContacto || ''}|${r.emailContacto || ''}|${r.domicilio || ''}|${r.montaje || ''}|${r.reemplazaReservaId || ''}|${r.reemplazadaPorReservaId || ''}|${r.motivoReemplazo || ''}|${r.horarioExtendidoAutorizado ? '1' : '0'}|${delReqStr}|${letterStr}|${r.updatedAt || ''}`;
  }

  return fastHashRowStream(rows);
}

/**
 * High-performance deterministic comparator for reservations (by fecha asc, horaInicio asc).
 * Bypasses localeCompare overhead (10x-20x faster in V8) for standard ISO dates and times.
 */
export function compareReservationsByDate(a: Reservation, b: Reservation): number {
  if (a.fecha !== b.fecha) return a.fecha < b.fecha ? -1 : 1;
  if (a.horaInicio !== b.horaInicio) return a.horaInicio < b.horaInicio ? -1 : 1;
  return 0;
}

// ============================================================================
// DELETED IDS TRACKER (PREVENTS PHANTOM RESURRECTIONS)
// ============================================================================

import {
  DELETED_IDS_KEY,
  getDeletedIds,
  getDeletedRevision,
  getReadonlyDeletedIds,
  recordDeletedId,
  recordDeletedIds,
  unrecordDeletedId,
  unrecordDeletedIds
} from '../utils/deletedReservationsStore';

export {
  DELETED_IDS_KEY,
  getDeletedIds,
  recordDeletedId,
  recordDeletedIds,
  unrecordDeletedId,
  unrecordDeletedIds
};

// ============================================================================
// SANITIZATION FOR FIRESTORE
// ============================================================================

export function cleanForFirestore<T extends Record<string, any>>(obj: T): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
      continue;
    }
    if (typeof value === 'number') {
      result[key] = Number.isNaN(value) ? null : value;
    } else if (Array.isArray(value)) {
      result[key] = value
        .filter((item) => item !== undefined && typeof item !== 'function' && typeof item !== 'symbol')
        .map((item) => {
          if (typeof item === 'number') return Number.isNaN(item) ? null : item;
          if (item !== null && typeof item === 'object' && !(item instanceof Date)) {
            return cleanForFirestore(item);
          }
          return item;
        });
    } else if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
      result[key] = cleanForFirestore(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Normalizes any timestamp or Date value into an ISO string or YYYY-MM-DD.
 */
export function toDateString(val: any): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (val instanceof Date) return getChileLocalDateString(val);
  if (typeof val === 'object' && typeof val.toDate === 'function') {
    return getChileLocalDateString(val.toDate());
  }
  if (typeof val === 'object' && typeof val._seconds === 'number') {
    return getChileLocalDateString(new Date(val._seconds * 1000));
  }
  return String(val);
}

export function toIsoString(val: any): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && typeof val.toDate === 'function') {
    return val.toDate().toISOString();
  }
  if (typeof val === 'object' && typeof val._seconds === 'number') {
    return new Date(val._seconds * 1000).toISOString();
  }
  return String(val);
}

export function normalizeTimeFormat(timeStr: any): string {
  if (!timeStr || typeof timeStr !== 'string') return '';
  const trimmed = timeStr.trim();
  const parts = trimmed.split(':');
  if (parts.length < 2) return '';
  const parsedH = parseInt(parts[0], 10);
  const parsedM = parseInt(parts[1], 10);
  if (isNaN(parsedH) || isNaN(parsedM)) return '';
  if (parsedH < 0 || parsedH > 24 || parsedM < 0 || parsedM > 59) return '';
  if (parsedH === 24 && parsedM !== 0) return '';
  const h = String(parsedH).padStart(2, '0');
  const m = String(parsedM).padStart(2, '0');
  return `${h}:${m}`;
}

/**
 * Normalizes any reservation status to canonical values: 'activa' | 'cancelada' | 'rechazada' | 'eliminada'.
 */
export function normalizeReservationStatus(data: any): 'activa' | 'cancelada' | 'rechazada' | 'eliminada' {
  if (!data) return 'activa';
  if (data.cancelada === true || data.cancelada === 'Sí') return 'cancelada';
  if (data.eliminada === true) return 'eliminada';
  const rawStatus = String(data.estado || data.status || '').trim().toLowerCase();
  if (['cancelada', 'cancelado', 'cancelled'].includes(rawStatus)) return 'cancelada';
  if (['eliminada', 'eliminado', 'deleted'].includes(rawStatus)) return 'eliminada';
  if (['rechazada', 'rechazado', 'rejected'].includes(rawStatus)) return 'rechazada';
  return 'activa';
}

/**
 * Converts a raw Firestore document snapshot into a canonical Reservation instance.
 * Guarantees docSnap.id is the source of truth, normalizes all timestamps, spaces, and recurrence IDs.
 */
export function normalizeReservationFromFirestore(docSnapId: string, raw: any): Reservation {
  const effectiveId = (docSnapId || raw?.id || '').trim();
  const canonicalSeriesId = (raw?.serieRecurrente || raw?.recurrenteId || '').trim();
  const canonicalSpace = normalizeSpaceName(raw?.espacio);
  const canonicalStatus = normalizeReservationStatus(raw);

  return {
    ...raw,
    id: effectiveId,
    fecha: toDateString(raw?.fecha),
    horaInicio: normalizeTimeFormat(raw?.horaInicio),
    horaFin: normalizeTimeFormat(raw?.horaFin),
    espacio: canonicalSpace,
    responsable: (raw?.responsable || '').trim() || 'No especificado',
    tipoActividad: (raw?.tipoActividad || '').trim() || 'OTROS',
    descripcion: (raw?.descripcion || '').trim(),
    estado: canonicalStatus,
    terminaDiaSiguiente: Boolean(raw?.terminaDiaSiguiente),
    serieRecurrente: canonicalSeriesId || undefined,
    recurrenteId: canonicalSeriesId || undefined,
    createdAt: toIsoString(raw?.createdAt) || undefined,
    updatedAt: toIsoString(raw?.updatedAt) || undefined,
    fechaInicioRecurrencia: raw?.fechaInicioRecurrencia ? toDateString(raw.fechaInicioRecurrencia) : undefined,
    fechaFinRecurrencia: raw?.fechaFinRecurrencia ? toDateString(raw.fechaFinRecurrencia) : undefined
  };
}

/**
 * Validates and normalizes domain invariants for a reservation before Firestore persistence:
 * 1. Synchronizes `serieRecurrente` and `recurrenteId` bidirectionally so neither is lost across versions.
 * 2. Guarantees mandatory security rule fields (`id`, `fecha`, `horaInicio`, `horaFin`, `espacio`, `responsable`, `tipoActividad`, `descripcion`) are non-empty strings.
 * 3. Strips non-serializable fields, symbols, and undefined values.
 */
export function cleanReservationForFirestore(reservation: Reservation): Record<string, any> {
  const canonicalSeriesId = (reservation.serieRecurrente || reservation.recurrenteId || '').trim();
  const canonicalSpace = normalizeSpaceName(reservation.espacio);
  const canonicalStatus = normalizeReservationStatus(reservation);

  const normalized: Reservation = {
    ...reservation,
    id: (reservation.id || '').trim() || generateSecureId('RSV'),
    fecha: toDateString(reservation.fecha),
    horaInicio: normalizeTimeFormat(reservation.horaInicio),
    horaFin: normalizeTimeFormat(reservation.horaFin),
    espacio: canonicalSpace,
    responsable: (reservation.responsable || '').trim() || 'No especificado',
    tipoActividad: (reservation.tipoActividad || '').trim() || 'OTROS',
    descripcion: (reservation.descripcion || '').trim(),
    estado: canonicalStatus,
    serieRecurrente: canonicalSeriesId || undefined,
    recurrenteId: canonicalSeriesId || undefined,
    updatedAt: reservation.updatedAt || new Date().toISOString()
  };

  return cleanForFirestore(normalized);
}

// ============================================================================
// CACHING & VERSIONED LOCALSTORAGE REPOSITORY
// ============================================================================

/**
 * Cleans up legacy cache keys to prevent localStorage bloating and quota errors.
 */
function cleanupLegacyStorageKeys(): void {
  if (!isBrowser) return;
  try {
    LEGACY_STORAGE_KEYS.forEach(key => {
      try {
        localStorage.removeItem(key);
      } catch {
        // Ignore removal error
      }
    });
  } catch {
    // Ignore error
  }
}

/**
 * Returns current cache version and synchronization state.
 */
export function getCacheVersionInfo(): {
  version: number;
  schemaVersion: string;
  dataHash: string;
  lastFirestoreHash: string | null;
  count: number;
  timestamp: number;
  lastSyncTime: number | null;
} {
  const meta = getLocalCacheMetadata();
  return {
    version: meta?.version ?? CURRENT_CACHE_VERSION,
    schemaVersion: meta?.schemaVersion ?? CACHE_SCHEMA_VERSION,
    dataHash: meta?.dataHash ?? inMemoryDataHash ?? '',
    lastFirestoreHash: meta?.lastFirestoreHash ?? inMemoryLastFirestoreHash ?? null,
    count: meta?.count ?? inMemoryReservationsCache?.length ?? 0,
    timestamp: meta?.timestamp ?? Date.now(),
    lastSyncTime: meta?.lastSyncTime ?? null
  };
}

/**
 * Retrieves the timestamp (epoch ms) of the last successful synchronization with Firestore / cloud,
 * or null if no cloud synchronization has occurred yet.
 */
export function getLastSyncTime(): number | null {
  const meta = getLocalCacheMetadata();
  return meta?.lastSyncTime ?? null;
}

/**
 * Updates the last successful sync timestamp in the local cache metadata and dispatches an event.
 */
export function setLastSyncTime(timestamp: number = Date.now()): void {
  const meta = getLocalCacheMetadata();
  if (meta) {
    setLocalCacheMetadata({
      ...meta,
      lastSyncTime: timestamp
    });
  }
}

/**
 * Retrieves the versioned metadata header from LocalStorage.
 */
export function getLocalCacheMetadata(): CacheVersionMetadata | null {
  if (!isBrowser) return null;
  try {
    const raw = localStorage.getItem(CACHE_METADATA_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as CacheVersionMetadata;
      if (parsed && typeof parsed.version === 'number' && parsed.dataHash) {
        return parsed;
      }
    }
  } catch {
    // Ignore read error
  }
  return null;
}

/**
 * Writes or updates the versioned metadata header in LocalStorage and notifies active subscribers.
 */
function setLocalCacheMetadata(meta: CacheVersionMetadata): void {
  if (!isBrowser) return;
  try {
    localStorage.setItem(CACHE_METADATA_KEY, JSON.stringify(meta));
    window.dispatchEvent(
      new CustomEvent('cache-sync-updated', {
        detail: {
          lastSyncTime: meta.lastSyncTime,
          timestamp: meta.timestamp,
          count: meta.count,
          dataHash: meta.dataHash
        }
      })
    );
  } catch (err) {
    console.warn('Could not persist cache metadata to localStorage:', err);
  }
}

/**
 * Helper to determine if a reservation was marked as deleted or is inactive.
 */
export function isReservationExplicitlyDeleted(
  r: Partial<Reservation> | null | undefined,
  deletedSet?: ReadonlySet<string>
): boolean {
  if (!r) return true;
  const set = deletedSet || getReadonlyDeletedIds();
  if (r.id && set.has(r.id)) return true;
  if ((r as any).eliminada === true) return true;
  if (r.solicitudEliminacion?.aprobada === true) return true;
  const rawStatus = String(r.estado || (r as any).status || '').trim().toLowerCase();
  if (['eliminada', 'eliminado', 'deleted'].includes(rawStatus)) return true;
  return false;
}

/** A server row carrying the restore marker is authoritative evidence that a locally
 * tombstoned reservation was restored. Old active snapshots lack this marker. */
function isServerRestoration(data: Record<string, any>): boolean {
  const status = String(data.estado || data.status || '').trim().toLowerCase();
  return Number.isInteger(data.restoredStateVersion) &&
    !data.eliminada && !['eliminada', 'eliminado', 'deleted'].includes(status);
}

/**
 * Reads reservations from the versioned LocalStorage cache (with automatic legacy fallback & migration).
 */
export function getLocalCache(): Reservation[] {
  const deletedSet = getReadonlyDeletedIds();
  const deletedRev = getDeletedRevision();

  // Fast path: In-memory cache is valid and deleted-ID revision has not changed
  if (inMemoryReservationsCache !== null) {
    if (
      cachedFilteredCache !== null &&
      cachedFilteredSource === inMemoryReservationsCache &&
      cachedFilteredDeletedRev === deletedRev
    ) {
      return cachedFilteredCache;
    }
    const filtered = inMemoryReservationsCache.filter(
      r => !isReservationExplicitlyDeleted(r, deletedSet)
    );
    cachedFilteredSource = inMemoryReservationsCache;
    cachedFilteredDeletedRev = deletedRev;
    cachedFilteredCache = filtered;
    return filtered;
  }

  if (!isBrowser) return [];

  // Attempt reading current version from localStorage
  try {
    const cached = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed)) {
        const filtered = parsed.filter(
          r => !isReservationExplicitlyDeleted(r, deletedSet)
        );
        inMemoryReservationsCache = filtered;
        inMemoryDataHash = calculateReservationsHash(filtered);
        return filtered;
      }
    }
  } catch (e) {
    console.warn(`Error reading local cache (${LOCAL_STORAGE_KEY}) from localStorage:`, e);
  }

  // Attempt automatic migration from previous cache versions (e.g. v5, v4)
  for (const legacyKey of LEGACY_STORAGE_KEYS) {
    try {
      const legacyCached = localStorage.getItem(legacyKey);
      if (legacyCached) {
        const parsed = JSON.parse(legacyCached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const migrated = parsed.filter(
            r => !isReservationExplicitlyDeleted(r, deletedSet)
          );
          if (migrated.length > 0) {
            // Write to current version format and cleanup old keys
            setLocalCache(migrated);
            cleanupLegacyStorageKeys();
            return migrated;
          }
        }
      }
    } catch {
      // Continue to next legacy key
    }
  }

  return [];
}

/**
 * Persists reservations to the versioned LocalStorage cache, IndexedDB, and in-memory cache,
 * updating the versioned data hash and synchronization metadata.
 */
export function setLocalCache(
  data: readonly Reservation[],
  options?: { lastFirestoreHash?: string | null; lastSyncTime?: number | null }
): void {
  try {
    const deletedSet = getReadonlyDeletedIds();
    const deletedRev = getDeletedRevision();
    const cleanData = data.filter(
      r => !isReservationExplicitlyDeleted(r, deletedSet)
    );

    const newDataHash = calculateReservationsHash(cleanData);
    const existingMeta = getLocalCacheMetadata();

    // Update in-memory cache
    inMemoryReservationsCache = cleanData;
    cachedFilteredSource = cleanData;
    cachedFilteredDeletedRev = deletedRev;
    cachedFilteredCache = cleanData;
    inMemoryDataHash = newDataHash;
    if (options?.lastFirestoreHash !== undefined) {
      inMemoryLastFirestoreHash = options.lastFirestoreHash;
    }

    // Persist full dataset to IndexedDB (asynchronously handles large datasets without quota limit)
    setIndexedDbReservations(cleanData).catch(err => {
      console.warn('Error persisting reservations to IndexedDB:', err);
    });

    // Write versioned payload to LocalStorage safely (stripping heavy base64 attachments to prevent QuotaExceededError)
    const localStoragePayload = cleanData.map(r => {
      if (r.cartaCompromisoAdjunta?.dataUrl && r.cartaCompromisoAdjunta.dataUrl.length > 500) {
        return {
          ...r,
          cartaCompromisoAdjunta: {
            ...r.cartaCompromisoAdjunta,
            dataUrl: '' // Retained fully in IndexedDB and memory
          }
        };
      }
      return r;
    });

    if (isBrowser) {
      pendingLocalStorageWrite = { payload: localStoragePayload };
      if (cleanData.length > 500) {
        // Offload multi-thousand-row JSON.stringify from synchronous click/save frame; flush on page unload.
        attachLocalStorageFlushListeners();
        if (pendingLocalStorageTimer) clearTimeout(pendingLocalStorageTimer);
        pendingLocalStorageTimer = setTimeout(() => {
          flushLocalCachePersistence();
        }, 0);
      } else {
        flushLocalCachePersistence();
      }
    }

    // Update versioned cache metadata header
    const syncTime = options?.lastSyncTime !== undefined
      ? options.lastSyncTime
      : (options?.lastFirestoreHash ? Date.now() : (existingMeta?.lastSyncTime ?? null));

    const metadata: CacheVersionMetadata = {
      version: CURRENT_CACHE_VERSION,
      schemaVersion: CACHE_SCHEMA_VERSION,
      dataHash: newDataHash,
      lastFirestoreHash: options?.lastFirestoreHash !== undefined
        ? options.lastFirestoreHash
        : (existingMeta?.lastFirestoreHash ?? inMemoryLastFirestoreHash),
      timestamp: Date.now(),
      count: cleanData.length,
      lastSyncTime: syncTime
    };

    setLocalCacheMetadata(metadata);
  } catch (e) {
    console.warn('Error in setLocalCache:', e);
  }
}

/**
 * Checks whether the local cache data is in perfect hash synchrony with Firestore.
 */
export function isCacheInSyncWithFirestore(): boolean {
  const meta = getLocalCacheMetadata();
  if (!meta || !meta.lastFirestoreHash || !meta.dataHash) return false;
  return meta.dataHash === meta.lastFirestoreHash;
}

// ============================================================================
// REAL-TIME FIRESTORE SUBSCRIPTIONS (HASH-GATED SYNC)
// ============================================================================

const recentlyConfirmedLocalWrites = new Map<string, number>();

function mergeReservationWindow(incoming: Reservation[], inWindow: (row: Reservation) => boolean) {
  const current = getLocalCache();
  const currentById = new Map(current.map(row => [row.id, row]));
  const deletedSet = getReadonlyDeletedIds();
  const incomingIds = new Set<string>();
  const now = Date.now();
  let hasOlderRows = false;
  const reconciled = incoming.map(row => {
    incomingIds.add(row.id);
    const cached = currentById.get(row.id);
    if (isServerRestoration(row) || !cached || (cached.version || 0) <= (row.version || 0)) {
      recentlyConfirmedLocalWrites.delete(row.id);
      return row;
    }
    // A recreated reservation can restart its version with a new creation date.
    if (row.createdAt && cached.createdAt && row.createdAt > cached.createdAt) {
      recentlyConfirmedLocalWrites.delete(row.id);
      return row;
    }
    // The live view can lag behind a confirmed write.
    hasOlderRows = true;
    return cached;
  });
  // Protect freshly confirmed local creations from being temporarily dropped by an in-flight stale poll.
  const preservedLocal = current.filter(row => {
    if (incomingIds.has(row.id) || deletedSet.has(row.id)) return false;
    if (!inWindow(row)) return true;
    const confirmedAt = recentlyConfirmedLocalWrites.get(row.id);
    if (confirmedAt !== undefined) {
      if (now - confirmedAt < 15_000) {
        hasOlderRows = true;
        return true;
      }
      recentlyConfirmedLocalWrites.delete(row.id);
    }
    return false;
  });
  const merged = [...preservedLocal, ...reconciled]
    .sort(compareReservationsByDate);
  return { merged, hasOlderRows };
}

export function subscribeToReservations(
  onData: (reservations: Reservation[], isFromFirestore: boolean, isRevalidating?: boolean, lastSyncTime?: number | null) => void,
  onError: (error: any) => void
): Unsubscribe {
  let subscribed = true;
  let serverConfirmed = false;
  // Emit local versioned cache immediately (0ms perceived UI delay)
  const initial = getLocalCache();
  const initialMeta = getLocalCacheMetadata();
  onData(initial, false, true, initialMeta?.lastSyncTime ?? null);

  // Asynchronously hydrate from IndexedDB if in-memory cache is cold, default, or has localStorage-stripped attachments
  const needsAttachmentHydration = Boolean(
    inMemoryReservationsCache?.some(r => r.cartaCompromisoAdjunta && !r.cartaCompromisoAdjunta.dataUrl)
  );
  if (!inMemoryReservationsCache || inMemoryReservationsCache.length <= INITIAL_RESERVATIONS.length || needsAttachmentHydration) {
    getIndexedDbReservations().then((idbData) => {
      if (!subscribed || serverConfirmed) return;
      if (idbData && idbData.length > 0) {
        const deletedSet = getReadonlyDeletedIds();
        const filtered = idbData.filter(
          r => !deletedSet.has(r.id) && !isReservationExplicitlyDeleted(r, deletedSet)
        );
        inMemoryReservationsCache = filtered;
        inMemoryDataHash = calculateReservationsHash(filtered);
        const curMeta = getLocalCacheMetadata();
        onData(filtered, false, true, curMeta?.lastSyncTime ?? null);
      }
    }).catch(err => console.warn('IndexedDB initial hydration error:', err));
  }

  try {
    const db = getDb();
    const reservasCol = collection(db, COLLECTION_NAME);

    const activeWindowStartDate = getActiveWindowStartDate();

    const activeQuery = query(
      reservasCol,
      where('fecha', '>=', activeWindowStartDate),
      orderBy('fecha', 'asc'),
      limit(5000)
    );

    const unsubscribe = onSnapshot(
      activeQuery,
      (snapshot) => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
          onData(getLocalCache(), false, !snapshot.metadata.fromCache, getLastSyncTime());
          return;
        }
        serverConfirmed = true;
        const deletedSet = getReadonlyDeletedIds();
        if (!snapshot.empty) {
          const list: Reservation[] = [];

          snapshot.forEach((docSnap) => {
            const rawData = docSnap.data();
            // Filter out documents deleted in this session or marked as deleted
            if (isServerRestoration(rawData)) unrecordDeletedId(docSnap.id);
            if (deletedSet.has(docSnap.id) || isReservationExplicitlyDeleted(rawData, deletedSet)) {
              if (rawData && (rawData.estado === 'eliminada' || rawData.eliminada === true)) {
                recordDeletedId(docSnap.id);
              }
              return;
            }
            list.push(normalizeReservationFromFirestore(docSnap.id, rawData));
          });

          const { merged: sorted, hasOlderRows } = mergeReservationWindow(list, r => r.fecha >= activeWindowStartDate);

          // Compute incoming snapshot hash
          const incomingFirestoreHash = hasOlderRows ? null : calculateReservationsHash(sorted);
          const currentMeta = getLocalCacheMetadata();
          const currentLocalHash = currentMeta?.dataHash ?? inMemoryDataHash ?? calculateReservationsHash(getLocalCache());
          const syncTimestamp = Date.now();

          // HASH CHECK: If Firestore payload hash matches local cache hash, skip redundant state churn
          if (incomingFirestoreHash && incomingFirestoreHash === currentLocalHash && inMemoryReservationsCache && inMemoryReservationsCache.length > 0) {
            if (currentMeta) {
              setLocalCacheMetadata({
                ...currentMeta,
                lastFirestoreHash: incomingFirestoreHash,
                lastSyncTime: syncTimestamp
              });
            }
            inMemoryLastFirestoreHash = incomingFirestoreHash;
            onData(sorted, true, false, syncTimestamp);
            return;
          }

          // Hashes differ: update versioned cache & notify subscribers
          setLocalCache(sorted, {
            lastFirestoreHash: incomingFirestoreHash,
            lastSyncTime: syncTimestamp
          });
          onData(sorted, true, false, syncTimestamp);
        } else {
          const historical = getLocalCache().filter(r => r.fecha < activeWindowStartDate);
          const syncTimestamp = Date.now();
          setLocalCache(historical, { lastSyncTime: syncTimestamp });
          onData(historical, true, false, syncTimestamp);
        }
      },
      (error) => {
        if (error?.code === 'resource-exhausted') {
          console.warn('Firestore quota reached; operating safely with versioned local storage cache.');
        } else {
          console.warn('Firestore subscription notice:', error?.message || error);
        }
        onError(error);
      }
    );

    return () => { subscribed = false; unsubscribe(); };
  } catch (err) {
    console.warn('Firestore initialization error:', err);
    onError(err);
    return () => {};
  }
}

// ============================================================================
// PARTITIONED DATE-WINDOW QUERIES (OPTIMIZATION STEP 2)
// ============================================================================

/**
 * Subscribes only to reservations falling within a specific date interval [startDate, endDate],
 * drastically reducing Firestore read consumption when viewing specific months or quarters.
 */
export function subscribeToReservationsByDateRange(
  startDate: string,
  endDate: string,
  onData: (reservations: Reservation[], isFromFirestore: boolean, isRevalidating?: boolean) => void,
  onError: (error: any) => void
): Unsubscribe {
  const inRange = (r: Reservation) => r.fecha >= startDate && r.fecha <= endDate;
  // Immediately emit filtered items from local versioned cache
  onData(getLocalCache().filter(inRange), false, true);

  try {
    const db = getDb();
    const reservasCol = collection(db, COLLECTION_NAME);
    const rangeQuery = query(
      reservasCol,
      where('fecha', '>=', startDate),
      where('fecha', '<=', endDate),
      orderBy('fecha', 'asc')
    );

    const unsubscribe = onSnapshot(
      rangeQuery,
      (snapshot) => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
          onData(getLocalCache().filter(inRange), false, false);
          return;
        }
        const deletedSet = getReadonlyDeletedIds();
        const list: Reservation[] = [];

        snapshot.forEach((docSnap) => {
          const rawData = docSnap.data();
          if (isServerRestoration(rawData)) unrecordDeletedId(docSnap.id);
          if (deletedSet.has(docSnap.id) || isReservationExplicitlyDeleted(rawData, deletedSet)) {
            if (rawData && (rawData.estado === 'eliminada' || rawData.eliminada === true)) {
              recordDeletedId(docSnap.id);
            }
            return;
          }
          list.push(normalizeReservationFromFirestore(docSnap.id, rawData));
        });

        const { merged } = mergeReservationWindow(list, inRange);

        setLocalCache(merged, { lastSyncTime: Date.now() });
        onData(merged.filter(inRange), true, false);
      },
      (error) => {
        console.warn('Firestore date-window query notice, falling back to local cache:', error);
        onError(error);
      }
    );

    return unsubscribe;
  } catch (err) {
    console.warn('Date-window query initialization failed:', err);
    onError(err);
    return () => {};
  }
}

/**
 * Fetches reservations strictly within a date window on demand (one-shot query)
 */
export async function fetchReservationsByDateRange(
  startDate: string,
  endDate: string
): Promise<Reservation[]> {
  if (!startDate || !endDate || startDate > endDate) return [];
  const key = `${startDate}:${endDate}`;
  const inRange = (r: Reservation) => r.fecha >= startDate && r.fecha <= endDate;
  const local = () => getLocalCache().filter(inRange);
  if (isDateRangeFresh(key)) return local();
  // A confirmed parent interval already contains every document needed by this request.
  for (const range of dateRangeSyncTimes.keys()) {
    const [coveredStart, coveredEnd] = range.split(':');
    if (coveredStart <= startDate && coveredEnd >= endDate && isDateRangeFresh(range)) return local();
  }
  const pending = pendingDateRanges.get(key);
  if (pending) return pending;

  const request = (async () => {
    try {
      const rangeQuery = query(collection(getDb(), COLLECTION_NAME),
        where('fecha', '>=', startDate), where('fecha', '<=', endDate), orderBy('fecha', 'asc'));
      const snapshot = await getDocs(rangeQuery);
      if (snapshot.metadata.fromCache) return local();
      recordFirestoreRead('reservas_historicas', Math.max(1, snapshot.size));
      const deletedSet = getReadonlyDeletedIds();
      const list = snapshot.docs
        .filter(d => {
          const data = d.data();
          if (data.estado === 'eliminada' || data.eliminada === true) recordDeletedId(d.id);
          if (isServerRestoration(data)) unrecordDeletedId(d.id);
          return !deletedSet.has(d.id) && !isReservationExplicitlyDeleted(data, deletedSet);
        })
        .map(d => normalizeReservationFromFirestore(d.id, d.data()));
      const { merged } = mergeReservationWindow(list, inRange);
      setLocalCache(merged);
      dateRangeSyncTimes.set(key, Date.now());
      for (const [range, time] of dateRangeSyncTimes) {
        if (Date.now() - time >= firestoreReadPolicy.historicalCacheMs) dateRangeSyncTimes.delete(range);
      }
      if (isBrowser) {
        try {
          // Persist freshness only when the canonical cache is also available after reload.
          if (localStorage.getItem(LOCAL_STORAGE_KEY)) {
            localStorage.setItem(DATE_RANGE_SYNC_KEY, JSON.stringify(Object.fromEntries(dateRangeSyncTimes)));
          }
        } catch { /* Storage unavailable: retain the in-memory cache. */ }
      }
      return merged.filter(inRange);
    } catch (error) {
      console.warn('Date-range query failed, serving local cache:', error);
      return local();
    }
  })();
  pendingDateRanges.set(key, request);
  try { return await request; }
  finally { pendingDateRanges.delete(key); }
}

// ============================================================================
// HISTORICAL PARTITIONING (ON-DEMAND MONTH / RANGE LOADER)
// ============================================================================

export const DEFAULT_ACTIVE_WINDOW_DAYS = firestoreReadPolicy.activeWindowDays;

export function getActiveWindowStartDate(daysBack: number = DEFAULT_ACTIVE_WINDOW_DAYS): string {
  return addChileCalendarDays(getChileLocalDateString(), -daysBack);
}

const DATE_RANGE_SYNC_KEY = 'reservas_date_range_sync_v1';
const pendingDateRanges = new Map<string, Promise<Reservation[]>>();
const dateRangeSyncTimes = new Map<string, number>();

function isDateRangeFresh(key: string): boolean {
  if (isBrowser && dateRangeSyncTimes.size === 0) {
    try {
      if (localStorage.getItem(LOCAL_STORAGE_KEY)) {
        const stored = JSON.parse(localStorage.getItem(DATE_RANGE_SYNC_KEY) || '{}');
        for (const [range, time] of Object.entries(stored)) {
          if (typeof time === 'number') dateRangeSyncTimes.set(range, time);
        }
      }
    } catch { /* Ignore corrupt or unavailable storage. */ }
  }
  const time = dateRangeSyncTimes.get(key);
  const age = time === undefined ? Infinity : Date.now() - time;
  return age >= 0 && age < firestoreReadPolicy.historicalCacheMs;
}

export function isHistoricalMonthLoaded(yearMonth: string): boolean {
  const monthKey = yearMonth.slice(0, 7);
  const [year, month] = monthKey.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return isDateRangeFresh(`${monthKey}-01:${monthKey}-${String(lastDay).padStart(2, '0')}`);
}

/**
 * Loads reservations for a specific historical month (e.g. year: 2025, month: 11)
 * strictly on demand from Firestore, recording read metrics and merging into the
 * local cache without full-collection scanning.
 */
export async function loadHistoricalReservationsMonth(
  year: number,
  month: number
): Promise<Reservation[]> {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return [];
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const lastDay = new Date(year, month, 0).getDate();
  return fetchReservationsByDateRange(`${monthKey}-01`, `${monthKey}-${String(lastDay).padStart(2, '0')}`);
}

/** Loads a historical range using the same deduplication and freshness policy as months. */
export async function loadHistoricalReservationsRange(startDate: string, endDate: string): Promise<Reservation[]> {
  return fetchReservationsByDateRange(startDate, endDate);
}

// ============================================================================
// MUTATIONS (CONFIRMED WRITES AND CURRENT-CACHE MERGING)
// ============================================================================

export async function commitReservationChanges(reservas: readonly Reservation[], options: WriteOptions = {}): Promise<WriteResult> {
  const db = getDb();
  if (!db) throw new Error('No hay conexión con la base de datos. El borrador se conservará para reintentar.');
  return writeReservations(db, reservas, cleanReservationForFirestore, {
    actor: getStoredAuthUser()?.username,
    ...options,
    onProgress: (result) => {
      const map = new Map(getLocalCache().map(r => [r.id, r]));
      result.deletedIds.forEach(id => {
        map.delete(id);
        recentlyConfirmedLocalWrites.delete(id);
      });
      recordDeletedIds(result.deletedIds);
      const confirmedNow = Date.now();
      result.reservations.forEach(r => {
        map.set(r.id, r);
        recentlyConfirmedLocalWrites.set(r.id, confirmedNow);
      });
      unrecordDeletedIds(result.reservations.map(r => r.id));
      setLocalCache(Array.from(map.values()).sort(compareReservationsByDate));
      setLastSyncTime(Date.now());
      if (isBrowser) window.dispatchEvent(new CustomEvent('reservation-write-progress', { detail: result }));
      options.onProgress?.(result);
    }
  });
}

export async function saveReservation(reserva: Reservation, options: WriteOptions = {}): Promise<WriteResult> {
  return commitReservationChanges([reserva], options);
}

const pendingReservationReads = new Map<string, Promise<Reservation | null>>();
export async function fetchReservationById(id: string): Promise<Reservation | null> {
  const pending = pendingReservationReads.get(id);
  if (pending) return pending;
  const db = getDb();
  if (!db) throw new Error('No hay conexión para consultar la actividad relacionada.');
  const request = getDoc(doc(db, COLLECTION_NAME, id)).then(snapshot =>
    snapshot.exists() ? normalizeReservationFromFirestore(snapshot.id, snapshot.data()) : null);
  pendingReservationReads.set(id, request);
  try { return await request; }
  finally { if (pendingReservationReads.get(id) === request) pendingReservationReads.delete(id); }
}

export async function saveReservationsBatch(reservas: readonly Reservation[], options: WriteOptions = {}): Promise<WriteResult> {
  return commitReservationChanges(reservas, options);
}

export async function resumeReservationOperation(id: string): Promise<WriteResult> {
  const operation = (await readPendingOperations()).find(o => o.id === id);
  if (!operation) throw new Error('La operación ya fue completada o no está disponible.');
  const user = getStoredAuthUser();
  if (operation.auditRestore && !isCoordinatorOrAdmin(user)) throw new Error('Solo Administradores o Coordinadores pueden reanudar una restauración.');
  if (operation.intent !== 'update' && operation.reservations.some(r => r.reemplazaReservaId) && (!userCanCreateReservations(user) || !userCanEditReservations(user))) throw new Error('No tienes permisos para reanudar un reemplazo.');
  if (!user || (operation.actor && operation.actor !== user.username) || operation.reservations.some(r=>operation.intent === 'update' || r.version ? !userCanEditReservations(user) : !userCanCreateReservations(user)) || (operation.deletedIds.length && !userCanDeleteReservations(user))) throw new Error('No tienes permisos para reanudar esta operación.');
  if (operation.reservations.every(r => operation.confirmedIds.includes(r.id)) && operation.deletedIds.every(id => operation.confirmedIds.includes(id))) {
    await updateOperationJournal(operation, true);
    return { operationId: operation.id, confirmedIds: operation.confirmedIds, deletedIds: [], pendingIds: [], reservations: [] };
  }
  return commitReservationChanges(operation.reservations.filter(r=>!operation.confirmedIds.includes(r.id)), {
    operationId: operation.id, deletedIds: operation.deletedIds.filter(id => !operation.confirmedIds.includes(id)),
    allowConflictOverride: operation.allowConflictOverride, allowBirthdayLimitOverride: operation.allowBirthdayLimitOverride, intent: operation.intent, requireAtomic: operation.requireAtomic, expectedVersions: operation.expectedVersions, auditRestore: operation.auditRestore, distributionDate: operation.distributionDate, activateSpaceIds: operation.activateSpaceIds
  });
}

/** Removes only the local retry payload; confirmed reservations remain unchanged. */
export async function discardReservationOperation(id: string): Promise<void> {
  const operation = (await readPendingOperations()).find(o => o.id === id);
  if (!operation) return;
  const user = getStoredAuthUser();
  if (!user || (operation.actor && operation.actor !== user.username)) throw new Error('No tienes permisos para descartar esta operación.');
  await updateOperationJournal(operation, true);
}

export async function deleteReservationById(id: string,expectedVersion?:number): Promise<WriteResult> {
  if(!Number.isInteger(expectedVersion))throw new Error('Recarga y selecciona la versión de la reserva antes de eliminarla.');
  return commitReservationChanges([], {deletedIds:[id],expectedVersions:{[id]:expectedVersion!}});
}

export async function deleteReservationsBatch(ids: string[],expectedVersions?:Record<string,number>): Promise<number> {
  if(ids.some(id=>!Number.isInteger(expectedVersions?.[id])))throw new Error('Recarga las versiones seleccionadas antes de eliminarlas.');
  const result=await commitReservationChanges([], {deletedIds:ids,expectedVersions});
  return result.deletedIds.length;
}

export async function deleteSeriesByRecurrenteId(recurrenteId: string, knownIds?: string[],expectedVersions?:Record<string,number>): Promise<number> {
  const ids = new Set(knownIds || []);
  const versions: Record<string, number> = { ...(expectedVersions || {}) };
  getLocalCache().forEach(r => {
    if (r.recurrenteId === recurrenteId || r.serieRecurrente === recurrenteId) {
      ids.add(r.id);
      if (!Number.isInteger(versions[r.id])) versions[r.id] = r.version || 0;
    }
  });
  return deleteReservationsBatch([...ids], versions);
}

export async function seedAllToFirestore(
  reservations: readonly Reservation[],
  force = false
): Promise<{ count: number; skipped?: boolean; error?: string }> {
  try {
    const targetHash = calculateReservationsHash(reservations);
    const meta = getLocalCacheMetadata();

    // Check if remote is already in sync with this exact hash
    if (!force && meta?.lastFirestoreHash === targetHash) {
      console.log('Dataset hash is already in sync with Firestore; skipping redundant batch writes.');
      return { count: reservations.length, skipped: true };
    }

    const db = getDb();
    const remote = await getDocs(collection(db, COLLECTION_NAME));
    const previous = new Map(remote.docs.map(d=>[d.id,d.data() as Reservation]));
    const targets = reservations.map(r=>({ ...r, version: previous.get(r.id)?.version || 0 }));
    const targetIds = new Set(targets.map(r=>r.id));
    const deletedIds = force ? remote.docs.filter(d=>!targetIds.has(d.id)).map(d=>d.id) : [];
    const changedTargets = targets.filter(r => hasReservationMaterialChange(previous.get(r.id), r, cleanReservationForFirestore));
    if (changedTargets.length === 0 && deletedIds.length === 0) {
      setLocalCache(force ? [...targets] : getLocalCache(), { lastFirestoreHash: targetHash, lastSyncTime: Date.now() });
      return { count: reservations.length, skipped: true };
    }
    const result = await commitReservationChanges(changedTargets, { deletedIds, expectedVersions:Object.fromEntries(remote.docs.map(d=>[d.id,d.data().version||0])), allowConflictOverride: force });
    const unchangedExisting = targets.filter(r => !changedTargets.some(c => c.id === r.id)).map(r => previous.get(r.id) || r);
    const confirmed = force ? [...unchangedExisting, ...result.reservations].sort(compareReservationsByDate) : getLocalCache();
    setLocalCache(confirmed, { lastFirestoreHash: calculateReservationsHash(confirmed), lastSyncTime: Date.now() });

    return { count: reservations.length, skipped: false };
  } catch (error: any) {
    return { count: 0, error: error?.message || 'Error en sincronización masiva con Firestore' };
  }
}

const FULL_RELOAD_PAGE_SIZE = 500;
const MAX_FULL_RELOAD_PAGES = 100;

export async function reloadAllFromFirestore(): Promise<Reservation[]> {
  const db = getDb();
  const reservasCol = collection(db, COLLECTION_NAME);
  const list: Reservation[] = [];
  const seen = new Set<string>();
  let lastDocId: string | null = null;

  for (let page = 0; page < MAX_FULL_RELOAD_PAGES; page++) {
    const constraints: any[] = [
      orderBy(documentId(), 'asc'),
      limit(FULL_RELOAD_PAGE_SIZE),
    ];
    if (lastDocId) {
      constraints.splice(1, 0, startAfter(lastDocId));
    }
    const snapshot = await getDocs(query(reservasCol, ...constraints));
    if (snapshot.empty) break;

    let addedInPage = 0;
    let pageLastId: string | null = null;
    snapshot.forEach((docSnap) => {
      pageLastId = docSnap.id;
      if (seen.has(docSnap.id)) return;
      seen.add(docSnap.id);
      addedInPage++;
      list.push(normalizeReservationFromFirestore(docSnap.id, docSnap.data()));
    });

    if (snapshot.size < FULL_RELOAD_PAGE_SIZE || !pageLastId || pageLastId === lastDocId || addedInPage === 0) {
      break;
    }
    lastDocId = pageLastId;
  }

  list.sort((a, b) => {
    if (a.fecha !== b.fecha) return a.fecha.localeCompare(b.fecha);
    return a.horaInicio.localeCompare(b.horaInicio);
  });

  if (list.length > 0) {
    const newHash = calculateReservationsHash(list);
    setLocalCache(list, {
      lastFirestoreHash: newHash,
      lastSyncTime: Date.now()
    });
  }
  return list;
}

// ============================================================================
// TARGETED FIRESTORE QUERIES (OPTIMIZED READS & SERVER-SIDE FILTERING)
// ============================================================================

/**
 * Queries reservations for a specific calendar date directly from Firestore.
 * Requires single-field index on `fecha` (default in Firestore).
 */
export async function queryReservationsByDate(fecha: string, requireServer = false): Promise<Reservation[]> {
  const db = getDb();
  if (!db) throw new Error('No hay conexión para consultar las reservas del día.');
  const reservasCol = collection(db, COLLECTION_NAME);
  const q = query(reservasCol, where('fecha', '==', fecha.trim()));
  const snapshot = await getDocs(q);
  if (requireServer && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
    throw new Error('Conéctate a internet para consultar todas las reservas del día antes de eliminarlas.');
  }
  const results: Reservation[] = [];
  // A confirmed day-deletion preview must include rows hidden only by local history.
  const deletedIds = requireServer ? new Set<string>() : getReadonlyDeletedIds();
  snapshot.forEach((docSnap) => {
    const data = docSnap.data();
    if (isServerRestoration(data)) unrecordDeletedId(docSnap.id);
    if (isReservationExplicitlyDeleted(data, deletedIds)) return;
    results.push(normalizeReservationFromFirestore(docSnap.id, data));
  });
  return results.sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
}

/** Complete, uncached preview for day deletion, independent of calendar filters. */
export async function queryReservationsForDayDeletion(fecha: string): Promise<Reservation[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !validateStrictCalendarDate(fecha).isValid) {
    throw new Error('Selecciona una fecha válida para eliminar las reservas.');
  }
  const rows = await queryReservationsByDate(fecha, true);
  return rows.filter(row => row.fecha === fecha && !(row as Reservation & { eliminada?: boolean }).eliminada &&
    !['eliminada', 'eliminado', 'deleted'].includes(String(row.estado || '').trim().toLowerCase()));
}

/**
 * Queries reservations within a date range [startDate, endDate], optionally constrained to a space.
 * Efficiently uses Firestore range filter on `fecha`.
 */
export async function queryReservationsByDateRange(
  startDate: string,
  endDate: string,
  espacio?: string
): Promise<Reservation[]> {
  const db = getDb();
  const reservasCol = collection(db, COLLECTION_NAME);
  const canonSpace = espacio ? normalizeSpaceName(espacio) : null;
  const constraints = [
    where('fecha', '>=', startDate),
    where('fecha', '<=', endDate),
    orderBy('fecha')
  ];
  const snapshot = await getDocs(query(reservasCol, ...constraints));
  const results: Reservation[] = [];
  snapshot.forEach((docSnap) => {
    const data = docSnap.data();
    if (isServerRestoration(data)) unrecordDeletedId(docSnap.id);
    if (isReservationExplicitlyDeleted(data)) return;
    const normalized = normalizeReservationFromFirestore(docSnap.id, data);
    if (canonSpace && normalizeSpaceName(normalized.espacio) !== canonSpace) return;
    results.push(normalized);
  });
  return results.sort(compareReservationsByDate);
}

/** Confirm only the dates needed to check a proposed booking or series. */
export async function queryReservationsByDates(dates: readonly string[]): Promise<Reservation[]> {
  const uniqueDates = [...new Set(dates)];
  if (!uniqueDates.length) return [];
  const reservations = collection(getDb(), COLLECTION_NAME);
  const batches = [];
  for (let index = 0; index < uniqueDates.length; index += 30) {
    batches.push(getDocs(query(reservations, where('fecha', 'in', uniqueDates.slice(index, index + 30)))));
  }
  const snapshots = await Promise.all(batches);
  const rows: Reservation[] = [];
  for (const snapshot of snapshots) {
    if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
      throw new Error('No se pudo confirmar la disponibilidad para las fechas propuestas.');
    }
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      if (isServerRestoration(data)) unrecordDeletedId(docSnap.id);
      if (isReservationExplicitlyDeleted(data)) return;
      rows.push(normalizeReservationFromFirestore(docSnap.id, data));
    });
  }
  return rows.sort(compareReservationsByDate);
}

/**
 * Queries all occurrences of a recurring series by its canonical series ID.
 * Optionally filters for occurrences on or after a given date ("esta y las siguientes").
 */
const SERIES_QUERY_LIMIT = 250;

export async function queryReservationsBySeries(
  seriesId: string,
  fromDate?: string
): Promise<Reservation[]> {
  if (!seriesId) return [];
  const db = getDb();
  const reservasCol = collection(db, COLLECTION_NAME);
  const serieConstraints: any[] = [where('serieRecurrente', '==', seriesId)];
  const recurrenteConstraints: any[] = [where('recurrenteId', '==', seriesId)];
  if (fromDate) {
    serieConstraints.push(where('fecha', '>=', fromDate), orderBy('fecha', 'asc'));
    recurrenteConstraints.push(where('fecha', '>=', fromDate), orderBy('fecha', 'asc'));
  }
  serieConstraints.push(limit(SERIES_QUERY_LIMIT));
  recurrenteConstraints.push(limit(SERIES_QUERY_LIMIT));
  const snapshots = await Promise.all([
    getDocs(query(reservasCol, ...serieConstraints)),
    getDocs(query(reservasCol, ...recurrenteConstraints))
  ]);
  if (snapshots.some(snapshot => snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
    throw new Error('No se pudieron confirmar todas las sesiones de la serie.');
  }
  const results: Reservation[] = [];
  const seen = new Set<string>();
  snapshots.forEach(snapshot => snapshot.forEach(docSnap => {
    if (seen.has(docSnap.id)) return;
    seen.add(docSnap.id);
    const data = docSnap.data();
    if (isServerRestoration(data)) unrecordDeletedId(docSnap.id);
    if (isReservationExplicitlyDeleted(data)) return;
    const normalized = normalizeReservationFromFirestore(docSnap.id, data);
    if (!fromDate || normalized.fecha >= fromDate) {
      results.push(normalized);
    }
  }));
  return results.sort(compareReservationsByDate);
}

/**
 * Targeted availability verification on Firestore:
 * Checks if a specific space is booked during the requested date and time interval,
 * respecting mutual room exclusions and conflict detection rules.
 */
export async function checkFirestoreAvailability(
  espacio: string,
  fecha: string,
  horaInicio: string,
  horaFin: string,
  excludeReservationId?: string,
  terminaDiaSiguiente?: boolean
): Promise<{ available: boolean; conflicts: Reservation[] }> {
  const dateReservations = await queryReservationsByDate(fecha);
  const candidate: Partial<Reservation> = {
    espacio,
    fecha,
    horaInicio,
    horaFin,
    terminaDiaSiguiente: Boolean(terminaDiaSiguiente)
  };

  const conflicts = checkSingleConflict(candidate, dateReservations, excludeReservationId);

  return {
    available: conflicts.length === 0,
    conflicts
  };
}

/**
 * Permanently deletes all reservations scheduled on Chilean holiday dates from both Local Storage and Firestore.
 */
export async function deleteAllHolidayReservations(): Promise<{
  deletedCount: number;
  deletedReservations: Reservation[];
  remainingReservations: Reservation[];
}> {
  const current = getLocalCache();
  // Protect reservations that have explicit authorization (e.g. key CCD or extended schedule)
  const toDelete = current.filter((r) => isChileanHoliday(r.fecha) && !r.claveAutorizacion && !r.claveAutorizacionFeriado && !r.horarioExtendidoAutorizado);
  const remaining = current.filter((r) => !toDelete.some(del => del.id === r.id));

  if (toDelete.length > 0) {
    await deleteReservationsBatch(toDelete.map(r => r.id),Object.fromEntries(toDelete.map(r=>[r.id,r.version||0])));
  }

  return {
    deletedCount: toDelete.length,
    deletedReservations: toDelete,
    remainingReservations: remaining
  };
}

/**
 * Periodically purges historical `schedule_slots` concurrency documents older than
 * `daysOld` (default 30 days) to keep Firestore within quotas and reduce query overhead.
 * Runs at most once every 7 days.
 */
export async function purgeExpiredScheduleSlots(daysOld: number = 30): Promise<number> {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return 0;
  if (!isCoordinatorOrAdmin(getStoredAuthUser())) return 0;
  const PURGE_KEY = 'espacios_last_slot_purge_v1';
  const PURGE_META_KEY = 'espacios_last_slot_purge_meta_v1';
  try {
    const lastPurge = localStorage.getItem(PURGE_KEY);
    const now = Date.now();
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

    if (lastPurge && now - Number(lastPurge) < SEVEN_DAYS_MS) {
      return 0; // Throttle: already checked within the last 7 days
    }

    if (usesDataApi()) {
      const token = getAuthSessionToken();
      const res = await fetch('/api/admin/purge-expired-slots', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ daysOld })
      });

      if (res.ok) {
        const data = await res.json();
        localStorage.setItem(PURGE_KEY, String(now));
        return data.purgedCount || 0;
      }
      return 0;
    }

    const db = getDb();
    const cutoffDateStr = addChileCalendarDays(getChileLocalDateString(), -Math.max(1, Math.floor(daysOld)));
    let purgedCount = 0;
    let lastDocId: string | undefined;

    for (let pageIndex = 0; pageIndex < 25; pageIndex++) {
      const constraints: any[] = [
        where(documentId(), '<', `${cutoffDateStr}_`),
        orderBy(documentId()),
        limit(200),
      ];
      if (lastDocId) constraints.push(startAfter(lastDocId));
      const snap = await getDocs(query(collection(db, SLOTS_COLLECTION), ...constraints));
      if (snap.empty) break;

      const candidateIds = snap.docs
        .filter((d) => {
          const id = d.id;
          const datePrefix = id.slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(datePrefix) || datePrefix >= cutoffDateStr) return false;
          const bookings = (d.data() as any)?.bookings;
          return !Array.isArray(bookings) || bookings.length === 0;
        })
        .map((d) => d.id);

      for (let i = 0; i < candidateIds.length; i += 25) {
        const chunk = candidateIds.slice(i, i + 25);
        const removed = await runTransaction(db, async (tx) => {
          const docs = await Promise.all(chunk.map((id) => tx.get(doc(db, SLOTS_COLLECTION, id))));
          let count = 0;
          for (const slotSnap of docs) {
            if (!slotSnap.exists()) continue;
            const bookings = (slotSnap.data() as any)?.bookings;
            if (!Array.isArray(bookings) || bookings.length === 0) {
              tx.delete(slotSnap.ref);
              count++;
            }
          }
          return count;
        });
        purgedCount += removed;
      }

      if (snap.size < 200) break;
      lastDocId = snap.docs[snap.docs.length - 1].id;
    }

    localStorage.setItem(PURGE_KEY, String(now));
    localStorage.setItem(PURGE_META_KEY, JSON.stringify({
      checkedAt: new Date(now).toISOString(),
      daysOld,
      purgedCount,
      ok: true,
    }));
    return purgedCount;
  } catch {
    return 0;
  }
}


