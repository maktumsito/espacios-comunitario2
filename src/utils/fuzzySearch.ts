import Fuse, { IFuseOptions } from 'fuse.js';
import { Reservation } from '../types';

const defaultFuseOptions: IFuseOptions<Reservation> = {
  keys: [
    { name: 'responsable', weight: 0.3 },
    { name: 'descripcion', weight: 0.25 },
    { name: 'tipoActividad', weight: 0.15 },
    { name: 'espacio', weight: 0.15 },
    { name: 'fecha', weight: 0.15 },
    { name: 'rut', weight: 0.1 },
    { name: 'emailContacto', weight: 0.05 },
    { name: 'telefonoContacto', weight: 0.05 },
    { name: 'id', weight: 0.05 }
  ],
  threshold: 0.38, // Allows spelling typos e.g. "auditoro" -> "auditorio", "gonzales" -> "González"
  distance: 100,
  ignoreLocation: true,
  minMatchCharLength: 2,
  shouldSort: true
};

// Per-collection caches avoid invalidation thrashing across simultaneous callers.
const reservationsFuseCache = new WeakMap<readonly Reservation[], Fuse<Reservation>>();
const bigramIndexCache = new WeakMap<readonly Reservation[], Map<string, number[]>>();

export function getReservationsFuse(reservations: Reservation[]): Fuse<Reservation> {
  const cached = reservationsFuseCache.get(reservations);
  if (cached) return cached;
  const fuse = new Fuse(reservations, defaultFuseOptions);
  reservationsFuseCache.set(reservations, fuse);
  return fuse;
}

const normalizedRows = new WeakMap<Reservation, { source: string[]; normalized: string[]; combined: string }>();
const normalizeText = (value: string) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function searchFields(r: Reservation): { normalized: string[]; combined: string } {
  const source = [
    r.rut || '',
    r.id || '',
    r.responsable || '',
    r.tipoActividad || '',
    r.espacio || '',
    r.descripcion || '',
    r.fecha || '',
  ];
  const cached = normalizedRows.get(r);
  if (cached && source.every((value, i) => value === cached.source[i])) {
    return { normalized: cached.normalized, combined: cached.combined };
  }
  const cleanRut = source[0].replace(/[^0-9kK]/g, '').toLowerCase();
  const normId = source[1].toLowerCase();
  const normResp = normalizeText(source[2]);
  const normTipo = normalizeText(source[3]);
  const normEsp = normalizeText(source[4]);
  const normDesc = normalizeText(source[5]);
  const normFecha = source[6].trim().toLowerCase();
  const normalized = [cleanRut, normId, normResp, normTipo, normEsp, normDesc, normFecha];
  const combined = `${normResp} ${normTipo} ${normEsp} ${normDesc} ${normFecha} ${cleanRut} ${normId}`;
  normalizedRows.set(r, { source, normalized, combined });
  return { normalized, combined };
}

function getBigramIndex(reservations: readonly Reservation[]): Map<string, number[]> {
  const cached = bigramIndexCache.get(reservations);
  if (cached) return cached;

  const index = new Map<string, number[]>();
  const rowBigrams = new Set<string>();

  for (let i = 0; i < reservations.length; i++) {
    const r = reservations[i];
    const { normalized } = searchFields(r);
    rowBigrams.clear();
    // Index primary text fields (responsable, tipoActividad, espacio, descripcion, email)
    for (let f = 2; f <= 5; f++) {
      const val = normalized[f];
      for (let c = 0; c + 1 < val.length; c++) {
        const bg = val.slice(c, c + 2);
        if (bg[0] === ' ' || bg[1] === ' ') continue;
        rowBigrams.add(bg);
      }
    }
    rowBigrams.forEach((bg) => {
      let bucket = index.get(bg);
      if (!bucket) {
        bucket = [i];
        index.set(bg, bucket);
      } else {
        bucket.push(i);
      }
    });
  }

  bigramIndexCache.set(reservations, index);
  return index;
}

function selectFuzzyCandidates(reservations: Reservation[], normQ: string): Reservation[] {
  const index = getBigramIndex(reservations);
  const seenQ = new Set<string>();
  const queryBigrams: string[] = [];
  for (let i = 0; i + 1 < normQ.length; i++) {
    const bg = normQ.slice(i, i + 2);
    if (bg[0] !== ' ' && bg[1] !== ' ' && !seenQ.has(bg)) {
      seenQ.add(bg);
      queryBigrams.push(bg);
    }
  }
  if (queryBigrams.length === 0) return reservations;

  const counts = new Int32Array(reservations.length);
  const matchedIndices: number[] = [];
  const minOverlap = Math.max(1, Math.ceil(queryBigrams.length * 0.4));

  for (let b = 0; b < queryBigrams.length; b++) {
    const bucket = index.get(queryBigrams[b]);
    if (!bucket) continue;
    for (let k = 0; k < bucket.length; k++) {
      const rowIdx = bucket[k];
      const next = counts[rowIdx] + 1;
      counts[rowIdx] = next;
      if (next === minOverlap) {
        matchedIndices.push(rowIdx);
      }
    }
  }

  if (matchedIndices.length === 0) return [];
  if (matchedIndices.length > 150) {
    matchedIndices.sort((a, b) => counts[b] - counts[a]);
  }
  const limit = Math.min(150, matchedIndices.length);
  const candidates: Reservation[] = new Array(limit);
  for (let i = 0; i < limit; i++) {
    candidates[i] = reservations[matchedIndices[i]];
  }
  return candidates;
}

/**
 * Searches a list of reservations prioritizing exact and substring matches,
 * with multi-token matching and pre-filtered Fuse.js fallback for typo tolerance.
 */
export function fuzzySearchReservations(
  reservations: Reservation[],
  query: string
): Reservation[] {
  const trimmed = query.trim();
  if (!trimmed) return reservations;

  const cleanRutQ = trimmed.replace(/[^0-9kK]/g, '').toLowerCase();
  const normQ = normalizeText(trimmed);
  const queryTokens = normQ.split(/\s+/).filter(Boolean);
  const isMultiToken = queryTokens.length > 1;
  const isYearOrDateQuery = /^\d{4}$/.test(trimmed) || /^\d{4}-\d{2}/.test(trimmed) || /^\d{2}-\d{2}-\d{4}/.test(trimmed);

  const exactMatches: { res: Reservation; priority: number }[] = [];
  const exactMatchedIds = new Set<string>();

  for (let i = 0; i < reservations.length; i++) {
    const r = reservations[i];
    const { normalized, combined } = searchFields(r);
    const [cleanR, normId, normResp, normTipo, normEsp, normDesc, normFecha] = normalized;

    if (
      normId === normQ ||
      (cleanRutQ.length >= 7 && cleanR === cleanRutQ) ||
      normResp === normQ ||
      normTipo === normQ ||
      normFecha === normQ
    ) {
      exactMatches.push({ res: r, priority: 1 });
      exactMatchedIds.add(r.id);
      continue;
    }

    if (
      normResp.startsWith(normQ) ||
      normTipo.startsWith(normQ) ||
      normEsp.startsWith(normQ) ||
      (cleanRutQ.length >= 3 && cleanR.startsWith(cleanRutQ)) ||
      normId.startsWith(normQ) ||
      normFecha.startsWith(normQ)
    ) {
      exactMatches.push({ res: r, priority: 2 });
      exactMatchedIds.add(r.id);
      continue;
    }

    if (
      normResp.includes(normQ) ||
      normTipo.includes(normQ) ||
      normEsp.includes(normQ) ||
      normDesc.includes(normQ) ||
      normFecha.includes(normQ) ||
      (cleanRutQ.length >= 3 && cleanR.includes(cleanRutQ)) ||
      normId.includes(normQ)
    ) {
      exactMatches.push({ res: r, priority: 3 });
      exactMatchedIds.add(r.id);
      continue;
    }

    if (isMultiToken && queryTokens.every((tok) => combined.includes(tok))) {
      exactMatches.push({ res: r, priority: 4 });
      exactMatchedIds.add(r.id);
    }
  }

  exactMatches.sort((a, b) => a.priority - b.priority);
  const prioritizedResults: Reservation[] = exactMatches.map((m) => m.res);

  // Fallback to Fuse.js for typo tolerance when exact/substring matches are limited.
  if (!isYearOrDateQuery && exactMatches.length < 25 && trimmed.length >= 3 && !(isMultiToken && exactMatches.length > 0)) {
    let fuseResults: { item: Reservation }[];
    if (reservations.length > 300) {
      const candidates = selectFuzzyCandidates(reservations, normQ);
      fuseResults = candidates.length === 0 ? [] : new Fuse(candidates, defaultFuseOptions).search(trimmed);
    } else {
      fuseResults = getReservationsFuse(reservations).search(trimmed);
    }

    for (let i = 0; i < fuseResults.length; i++) {
      const match = fuseResults[i];
      if (!exactMatchedIds.has(match.item.id)) {
        prioritizedResults.push(match.item);
      }
    }
  }

  return prioritizedResults;
}

/**
 * Returns a Set of matching IDs for high performance filtering within filter pipelines
 */
export function getFuzzyMatchIds(
  reservations: Reservation[],
  query: string
): Set<string> {
  const matches = fuzzySearchReservations(reservations, query);
  return new Set(matches.map((r) => r.id));
}

const genericFuseCache = new WeakMap<readonly any[], Map<string, Fuse<any>>>();

function getGenericFuse<T>(items: readonly T[], keys: string[], threshold: number): Fuse<T> {
  const sig = `${keys.join(',')}|${threshold}`;
  let bySig = genericFuseCache.get(items);
  if (!bySig) {
    bySig = new Map();
    genericFuseCache.set(items, bySig);
  }
  let fuse = bySig.get(sig);
  if (!fuse) {
    fuse = new Fuse(items as T[], {
      keys,
      threshold,
      distance: 100,
      ignoreLocation: true,
      minMatchCharLength: 2,
      shouldSort: true
    });
    bySig.set(sig, fuse);
  }
  return fuse;
}

/**
 * Generic fuzzy search helper for any array of objects using Fuse.js
 * with exact and prefix match prioritization.
 */
export function fuzzySearchItems<T>(
  items: readonly T[],
  query: string,
  keys: string[],
  threshold = 0.4
): T[] {
  const trimmed = (query || '').trim();
  if (!trimmed) return [...items];

  const normQ = trimmed.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const exactMatches: { item: T; priority: number }[] = [];
  const exactMatchedSet = new Set<T>();

  for (const item of items) {
    let bestPriority = Infinity;

    for (const key of keys) {
      const val = (item as any)[key];
      if (typeof val !== 'string') continue;
      const normVal = val.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

      if (normVal === normQ) {
        bestPriority = Math.min(bestPriority, 1);
      } else if (normVal.startsWith(normQ)) {
        bestPriority = Math.min(bestPriority, 2);
      } else if (normVal.includes(normQ)) {
        bestPriority = Math.min(bestPriority, 3);
      }
    }

    if (bestPriority < Infinity) {
      exactMatches.push({ item, priority: bestPriority });
      exactMatchedSet.add(item);
    }
  }

  exactMatches.sort((a, b) => a.priority - b.priority);
  const result: T[] = exactMatches.map((m) => m.item);

  if (exactMatches.length < 25 && trimmed.length >= 3) {
    const fuse = getGenericFuse(items, keys, threshold);
    const fuseResults = fuse.search(trimmed);
    for (const res of fuseResults) {
      if (!exactMatchedSet.has(res.item)) {
        result.push(res.item);
      }
    }
  }

  return result;
}
