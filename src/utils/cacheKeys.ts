/**
 * Fuente única de claves de caché/almacenamiento local compartidas entre
 * servicios. Evita que listas de limpieza/logout se desincronicen de las
 * claves que realmente escribe la aplicación.
 */

export const RESERVATION_CACHE_VERSION = 6;
export const RESERVATION_CACHE_KEY = `reservas_comunitarias_cache_v${RESERVATION_CACHE_VERSION}`;
export const RESERVATION_CACHE_META_KEY = `reservas_comunitarias_meta_v${RESERVATION_CACHE_VERSION}`;

export const RESERVATION_LEGACY_CACHE_KEYS = [
  'reservas_comunitarias_cache_v5',
  'reservas_comunitarias_cache_v4',
  'reservas_comunitarias_cache_v3',
  'reservas_comunitarias_cache',
  'colegio_reservas_cache_meta_v2',
  'colegio_reservas_cache_meta_v1',
] as const;

export const RATING_CACHE_KEY = 'espacios_calificaciones_cache_v1';
export const SPACE_BLOCKS_CACHE_KEY = 'ccd_bloqueos_espacios_cache_v1';
export const AUDIT_LOG_STORAGE_KEY = 'cc_audit_changelog_v1';
export const PENDING_RATINGS_QUEUE_KEY = 'pending_ratings_sync_v1';

/** Cachés con datos personales/operativos que deben borrarse al cerrar sesión. */
export const SENSITIVE_SESSION_CACHE_KEYS = [
  RESERVATION_CACHE_KEY,
  RESERVATION_CACHE_META_KEY,
  ...RESERVATION_LEGACY_CACHE_KEYS,
  RATING_CACHE_KEY,
  PENDING_RATINGS_QUEUE_KEY,
  SPACE_BLOCKS_CACHE_KEY,
  AUDIT_LOG_STORAGE_KEY,
  'espacios_backup_history_v2',
  'espacios_gmail_dispatch_cfg',
] as const;

/**
 * Cachés que la limpieza manual del navegador puede eliminar sin pérdida de
 * datos (todo se reconstruye desde Firestore/IndexedDB). Se excluyen a
 * propósito sesión, borradores, journal de pendientes, importaciones y
 * auditoría.
 */
export const CLEANABLE_CACHE_KEYS = [
  RESERVATION_CACHE_KEY,
  RESERVATION_CACHE_META_KEY,
  ...RESERVATION_LEGACY_CACHE_KEYS,
  // Claves usadas por versiones anteriores de la app; se conservan para poder
  // limpiar navegadores que aún las tengan.
  'cc_reservas_cache_v1',
  'reservations_cache',
] as const;
