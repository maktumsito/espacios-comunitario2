import type { FilterState, SpaceInfo } from '../types';
import { normalizeSpace } from './conflictDetector';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface FilterPreset {
  id: string;
  name: string;
  builtin?: boolean;
  filters: FilterState;
  createdAt?: string;
}

export interface HabitualFilterSuggestion {
  signature: string;
  label: string;
  filters: FilterState;
  usageCount: number;
  lastUsedAt: string;
}

export interface SaveFilterPresetResult {
  saved: boolean;
  preset?: FilterPreset;
  presets: FilterPreset[];
  error?: string;
}

export const FILTER_PRESETS_STORAGE_KEY = 'ccd_filter_presets_v1';
export const FILTER_HABITUAL_USAGE_STORAGE_KEY = 'ccd_filter_habitual_usage_v1';
export const FILTER_REMEMBER_HABITUAL_STORAGE_KEY = 'ccd_filter_remember_habitual_v1';
export const FILTER_LAST_HABITUAL_STORAGE_KEY = 'ccd_filter_last_habitual_v1';
export const MAX_CUSTOM_FILTER_PRESETS = 12;

export const EMPTY_PRESET_FILTERS: FilterState = {
  search: '',
  espacio: '',
  tipoActividad: '',
  fechaDesde: '',
  fechaHasta: '',
  soloRecurrentes: false,
  soloImportantes: false,
  soloConTopamiento: false,
};

export const BUILTIN_FILTER_PRESETS: readonly FilterPreset[] = [
  {
    id: 'builtin-conflicts',
    name: 'Con conflictos',
    builtin: true,
    filters: { ...EMPTY_PRESET_FILTERS, soloConTopamiento: true },
  },
  {
    id: 'builtin-important',
    name: 'Destacadas',
    builtin: true,
    filters: { ...EMPTY_PRESET_FILTERS, soloImportantes: true },
  },
  {
    id: 'builtin-recurring',
    name: 'Recurrentes',
    builtin: true,
    filters: { ...EMPTY_PRESET_FILTERS, soloRecurrentes: true },
  },
];

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function isValidIsoDateString(value?: string): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function containsLikelyPiiInPresetName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  // Email address
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(trimmed)) return true;
  // Chilean RUT (with or without dots/hyphen)
  if (/\b\d{1,2}(?:\.\d{3}){2}-[\dkK]\b/.test(trimmed)) return true;
  if (/\b\d{7,8}-[\dkK]\b/.test(trimmed)) return true;
  // Phone numbers (8+ contiguous digits or +56 9 ...)
  if (/(?:\+?56[\s-]*)?9[\s-]?\d{4}[\s-]?\d{4}/.test(trimmed)) return true;
  if (/\d{8,}/.test(trimmed.replace(/[\s.-]/g, ''))) return true;
  return false;
}

export function hasStructuralFilters(filters: Partial<FilterState>): boolean {
  return Boolean(
    filters.espacio?.trim() ||
      filters.tipoActividad?.trim() ||
      filters.fechaDesde?.trim() ||
      filters.fechaHasta?.trim() ||
      filters.soloRecurrentes ||
      filters.soloImportantes ||
      filters.soloConTopamiento
  );
}

/**
 * Strips PII (`search: ''`), clears disabled/unknown spaces when `enabledSpaces` is provided,
 * and rejects malformed or inverted date ranges (`fechaDesde > fechaHasta`).
 */
export function sanitizeFilterPresetFilters(
  filters: Partial<FilterState>,
  enabledSpaces?: readonly SpaceInfo[]
): FilterState {
  let espacio = typeof filters.espacio === 'string' ? filters.espacio.trim() : '';
  if (espacio && enabledSpaces) {
    const allowed = enabledSpaces.filter((s) => s.activo !== false);
    const match = allowed.find((s) => normalizeSpace(s.name) === normalizeSpace(espacio));
    espacio = match ? match.name : '';
  }

  let fechaDesde =
    typeof filters.fechaDesde === 'string' && isValidIsoDateString(filters.fechaDesde.trim())
      ? filters.fechaDesde.trim()
      : '';
  let fechaHasta =
    typeof filters.fechaHasta === 'string' && isValidIsoDateString(filters.fechaHasta.trim())
      ? filters.fechaHasta.trim()
      : '';

  if (fechaDesde && fechaHasta && fechaDesde > fechaHasta) {
    fechaDesde = '';
    fechaHasta = '';
  }

  return {
    search: '',
    espacio,
    tipoActividad: typeof filters.tipoActividad === 'string' ? filters.tipoActividad.trim() : '',
    fechaDesde,
    fechaHasta,
    soloRecurrentes: Boolean(filters.soloRecurrentes),
    soloImportantes: Boolean(filters.soloImportantes),
    soloConTopamiento: Boolean(filters.soloConTopamiento),
  };
}

export function buildFilterPresetSignature(filters: Partial<FilterState>): string {
  const clean = sanitizeFilterPresetFilters(filters);
  return JSON.stringify([
    normalizeSpace(clean.espacio),
    clean.tipoActividad.toUpperCase(),
    clean.fechaDesde,
    clean.fechaHasta,
    clean.soloRecurrentes,
    clean.soloImportantes,
    Boolean(clean.soloConTopamiento),
  ]);
}

export function describeFilterPreset(filters: Partial<FilterState>): string {
  const clean = sanitizeFilterPresetFilters(filters);
  const parts: string[] = [];
  if (clean.espacio) parts.push(clean.espacio);
  if (clean.tipoActividad) parts.push(clean.tipoActividad);
  if (clean.fechaDesde && clean.fechaHasta) parts.push(`${clean.fechaDesde} a ${clean.fechaHasta}`);
  else if (clean.fechaDesde) parts.push(`Desde ${clean.fechaDesde}`);
  else if (clean.fechaHasta) parts.push(`Hasta ${clean.fechaHasta}`);
  if (clean.soloImportantes) parts.push('Destacadas');
  if (clean.soloRecurrentes) parts.push('Recurrentes');
  if (clean.soloConTopamiento) parts.push('Con conflictos');
  return parts.join(' · ') || 'Vista personalizada';
}

export function loadFilterPresets(
  storage?: StorageLike | null,
  enabledSpaces?: readonly SpaceInfo[]
): FilterPreset[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(FILTER_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const presets: FilterPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const name = typeof item.name === 'string' ? item.name.trim().slice(0, 60) : '';
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id || !name || containsLikelyPiiInPresetName(name)) continue;
      const cleanFilters = sanitizeFilterPresetFilters(item.filters || {}, enabledSpaces);
      if (!hasStructuralFilters(cleanFilters)) continue;
      presets.push({
        id,
        name,
        filters: cleanFilters,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : undefined,
      });
    }
    return presets.slice(0, MAX_CUSTOM_FILTER_PRESETS);
  } catch {
    return [];
  }
}

export function saveFilterPreset(
  name: string,
  filters: Partial<FilterState>,
  options: {
    storage?: StorageLike | null;
    enabledSpaces?: readonly SpaceInfo[];
  } = {}
): SaveFilterPresetResult {
  const store = resolveStorage(options.storage);
  const existing = loadFilterPresets(store, options.enabledSpaces);

  const cleanName = (name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!cleanName) {
    return { saved: false, presets: existing, error: 'Ingresa un nombre para la vista guardada.' };
  }
  if (containsLikelyPiiInPresetName(cleanName)) {
    return {
      saved: false,
      presets: existing,
      error: 'El nombre de la vista no puede incluir datos personales (RUT, correo o teléfono).',
    };
  }

  if (
    typeof filters.fechaDesde === 'string' &&
    typeof filters.fechaHasta === 'string' &&
    filters.fechaDesde.trim() &&
    filters.fechaHasta.trim() &&
    filters.fechaDesde.trim() > filters.fechaHasta.trim()
  ) {
    return {
      saved: false,
      presets: existing,
      error: 'El rango de fechas es inválido (Desde no puede ser posterior a Hasta).',
    };
  }

  const sanitized = sanitizeFilterPresetFilters(filters, options.enabledSpaces);
  if (!hasStructuralFilters(sanitized)) {
    return {
      saved: false,
      presets: existing,
      error: 'Activa al menos un filtro estructural válido (sin depender solo del buscador de texto).',
    };
  }

  const preset: FilterPreset = {
    id: `preset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: cleanName,
    filters: sanitized,
    createdAt: new Date().toISOString(),
  };

  const deduplicated = existing.filter(
    (p) => p.name.toLowerCase() !== cleanName.toLowerCase()
  );
  const next = [preset, ...deduplicated].slice(0, MAX_CUSTOM_FILTER_PRESETS);

  if (store) {
    try {
      store.setItem(FILTER_PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      return { saved: false, presets: existing, error: 'No se pudo guardar en el almacenamiento local.' };
    }
  }

  return { saved: true, preset, presets: next };
}

export function deleteFilterPreset(
  id: string,
  storage?: StorageLike | null
): FilterPreset[] {
  const store = resolveStorage(storage);
  const existing = loadFilterPresets(store);
  const next = existing.filter((p) => p.id !== id);
  if (store) {
    try {
      store.setItem(FILTER_PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  return next;
}

interface StoredHabitualEntry {
  signature: string;
  filters: FilterState;
  usageCount: number;
  lastUsedAt: string;
}

export function recordHabitualFilterUsage(
  filters: Partial<FilterState>,
  storage?: StorageLike | null,
  enabledSpaces?: readonly SpaceInfo[]
): void {
  const store = resolveStorage(storage);
  if (!store) return;

  const clean = sanitizeFilterPresetFilters(filters, enabledSpaces);
  if (!hasStructuralFilters(clean)) return;

  const signature = buildFilterPresetSignature(clean);
  const now = new Date().toISOString();

  try {
    const raw = store.getItem(FILTER_HABITUAL_USAGE_STORAGE_KEY);
    const parsed: StoredHabitualEntry[] = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(parsed) ? parsed : [];
    const idx = list.findIndex((item) => item && item.signature === signature);
    if (idx >= 0) {
      list[idx] = {
        signature,
        filters: clean,
        usageCount: (Number(list[idx].usageCount) || 0) + 1,
        lastUsedAt: now,
      };
    } else {
      list.push({ signature, filters: clean, usageCount: 1, lastUsedAt: now });
    }
    const bounded = list
      .sort((a, b) => b.usageCount - a.usageCount || b.lastUsedAt.localeCompare(a.lastUsedAt))
      .slice(0, 20);
    store.setItem(FILTER_HABITUAL_USAGE_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // ignore storage errors
  }
}

export function getHabitualFilterSuggestions(
  limit = 3,
  storage?: StorageLike | null,
  enabledSpaces?: readonly SpaceInfo[]
): HabitualFilterSuggestion[] {
  const store = resolveStorage(storage);
  if (!store) return [];

  const builtinSigs = new Set(BUILTIN_FILTER_PRESETS.map((p) => buildFilterPresetSignature(p.filters)));

  try {
    const raw = store.getItem(FILTER_HABITUAL_USAGE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: StoredHabitualEntry[] = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const suggestions: HabitualFilterSuggestion[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      if ((Number(item.usageCount) || 0) < 2) continue;
      const sanitized = sanitizeFilterPresetFilters(item.filters || {}, enabledSpaces);
      if (!hasStructuralFilters(sanitized)) continue;
      const sig = buildFilterPresetSignature(sanitized);
      if (builtinSigs.has(sig)) continue;
      suggestions.push({
        signature: sig,
        label: describeFilterPreset(sanitized),
        filters: sanitized,
        usageCount: Number(item.usageCount) || 0,
        lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : '',
      });
    }

    return suggestions
      .sort((a, b) => b.usageCount - a.usageCount || b.lastUsedAt.localeCompare(a.lastUsedAt))
      .slice(0, Math.max(0, limit));
  } catch {
    return [];
  }
}

export function loadHabitualRememberEnabled(storage?: StorageLike | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(FILTER_REMEMBER_HABITUAL_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveHabitualRememberEnabled(
  enabled: boolean,
  storage?: StorageLike | null
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(FILTER_REMEMBER_HABITUAL_STORAGE_KEY, enabled ? 'true' : 'false');
    if (!enabled && store.removeItem) {
      store.removeItem(FILTER_LAST_HABITUAL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function saveLastHabitualFilters(
  filters: Partial<FilterState>,
  storage?: StorageLike | null,
  enabledSpaces?: readonly SpaceInfo[]
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    if (!loadHabitualRememberEnabled(store)) return;
    const clean = sanitizeFilterPresetFilters(filters, enabledSpaces);
    store.setItem(FILTER_LAST_HABITUAL_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
}

export function loadLastHabitualFilters(
  storage?: StorageLike | null,
  enabledSpaces?: readonly SpaceInfo[]
): FilterState | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    if (!loadHabitualRememberEnabled(store)) return null;
    const raw = store.getItem(FILTER_LAST_HABITUAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const sanitized = sanitizeFilterPresetFilters(parsed || {}, enabledSpaces);
    return hasStructuralFilters(sanitized) ? sanitized : null;
  } catch {
    return null;
  }
}
