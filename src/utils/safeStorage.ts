/**
 * Acceso seguro a Web Storage (localStorage / sessionStorage).
 *
 * Centraliza el manejo de entornos sin navegador, JSON corrupto, cuotas
 * excedidas y restricciones de privacidad (modo incógnito, iframes, SSR).
 * Nunca lanza: devuelve `null`/`false` cuando el almacenamiento no está disponible.
 */

export type StorageKind = 'local' | 'session';

function getStorage(kind: StorageKind): Storage | null {
  try {
    if (kind === 'session') {
      return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    }
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    // Algunos navegadores lanzan al acceder a la propiedad storage.
    return null;
  }
}

export function readStorageString(key: string, kind: StorageKind = 'local'): string | null {
  try {
    return getStorage(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStorageString(key: string, value: string, kind: StorageKind = 'local'): boolean {
  try {
    const storage = getStorage(kind);
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorageItem(key: string, kind: StorageKind = 'local'): boolean {
  try {
    const storage = getStorage(kind);
    if (!storage) return false;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lee y parsea JSON de forma segura. Si no existe, está corrupto o no es
 * parseable, devuelve `fallback` sin lanzar.
 */
export function readStorageJson<T>(key: string, fallback: T, kind: StorageKind = 'local'): T {
  const raw = readStorageString(key, kind);
  if (raw === null || raw === '') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeStorageJson(key: string, value: unknown, kind: StorageKind = 'local'): boolean {
  try {
    return writeStorageString(key, JSON.stringify(value), kind);
  } catch {
    return false;
  }
}
