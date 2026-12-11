import { CAKE_STOCK_CHANGED } from './reservationCakes';

export interface SwrEntry<T> {
  data: T;
  fetchedAt: number;
}

const DEFAULT_MAX_AGE_MS = 30_000;
const MAX_CACHE_ENTRIES = 100;
const cache = new Map<string, SwrEntry<unknown>>();
let listenersRegistered = false;

function registerCacheInvalidationListeners(): void {
  if (listenersRegistered || typeof window === 'undefined') return;
  listenersRegistered = true;

  const handleSessionChange = () => {
    cache.clear();
  };

  const handleDataMutation = () => {
    invalidateSwrCache('planning-snapshot:');
    invalidateSwrCache('admin-cake-stock');
  };

  const handleCakeStockChanged = () => {
    invalidateSwrCache('admin-cake-stock');
  };

  window.addEventListener('auth-session-changed', handleSessionChange);
  window.addEventListener('data-changed', handleDataMutation);
  window.addEventListener('reservation-write-progress', handleDataMutation);
  window.addEventListener(CAKE_STOCK_CHANGED, handleCakeStockChanged);
}

registerCacheInvalidationListeners();

export function readSwrCache<T>(key: string, maxAgeMs: number = DEFAULT_MAX_AGE_MS): SwrEntry<T> | null {
  registerCacheInvalidationListeners();
  const entry = cache.get(key);
  if (!entry) return null;

  if (Number.isFinite(maxAgeMs) && Date.now() - entry.fetchedAt > maxAgeMs) {
    cache.delete(key);
    return null;
  }

  return entry as SwrEntry<T>;
}

export function writeSwrCache<T>(key: string, data: T): void {
  registerCacheInvalidationListeners();
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, {
    data,
    fetchedAt: Date.now(),
  });
}

export function invalidateSwrCache(prefixOrKey: string): void {
  if (!prefixOrKey) return;
  if (cache.has(prefixOrKey)) {
    cache.delete(prefixOrKey);
  }
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefixOrKey)) {
      cache.delete(key);
    }
  }
}

export function clearSwrCache(): void {
  cache.clear();
}
