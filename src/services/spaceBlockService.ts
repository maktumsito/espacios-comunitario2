import { sharedOnSnapshot as onSnapshot } from '../firebase/sharedSnapshot';
import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  writeBatch,
  Unsubscribe
} from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { SpaceBlock } from '../types';
import { normalizeSpaceName } from '../data/spacesData';
import { validateStrictCalendarDate, validateTimeRange } from '../utils/validationUtils';
import { generateSecureId, normalizeMultilineText, normalizePersonOrEntityName, normalizeSingleLineText } from '../utils/dataNormalization';

const COLLECTION_NAME = 'bloqueos_espacios';
const LOCAL_STORAGE_KEY = 'ccd_bloqueos_espacios_cache_v1';

const isBrowser = typeof window !== 'undefined' && typeof localStorage !== 'undefined';

/**
 * In-memory and local cache for space blocks
 */
let cachedBlocks: SpaceBlock[] = [];

export function getLocalCachedBlocks(): SpaceBlock[] {
  if (cachedBlocks.length > 0) return cachedBlocks;
  if (!isBrowser) return [];
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        cachedBlocks = parsed;
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Error leyendo caché local de bloqueos:', err);
  }
  return [];
}

export function setLocalCachedBlocks(blocks: SpaceBlock[]): void {
  cachedBlocks = blocks;
  if (!isBrowser) return;
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(blocks));
  } catch (err) {
    console.warn('Error guardando caché local de bloqueos:', err);
  }
}

const MAX_SPACE_BLOCKS_SUBSCRIPTION = 500;

/**
 * Subscribe to space blocks in real time from Firestore with bounded queries.
 */
export function subscribeToSpaceBlocks(
  onUpdate: (blocks: SpaceBlock[], serverConfirmed: boolean) => void,
  onError?: (err: any) => void,
  startDate?: string,
): Unsubscribe {
  const matchesScope = (block: SpaceBlock) =>
    !startDate || (block.activo !== false && block.fechaFin >= startDate);
  // Emit initial local cache immediately
  const initial = getLocalCachedBlocks().filter(matchesScope);
  onUpdate(initial, false);

  const db = getDb();
  if (!db) {
    onError?.(new Error('No hay conexión para confirmar los bloqueos de espacios.'));
    return () => { };
  }

  const collRef = startDate
    ? query(
        collection(db, COLLECTION_NAME),
        where('activo', '==', true),
        where('fechaFin', '>=', startDate),
        orderBy('fechaFin', 'asc'),
        limit(MAX_SPACE_BLOCKS_SUBSCRIPTION),
      )
    : query(
        collection(db, COLLECTION_NAME),
        orderBy('fechaFin', 'desc'),
        limit(MAX_SPACE_BLOCKS_SUBSCRIPTION),
      );
  return onSnapshot(
    collRef,
    (snapshot) => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
        onUpdate(getLocalCachedBlocks().filter(matchesScope), false);
        return;
      }
      const list: SpaceBlock[] = [];
      snapshot.forEach((d) => {
        const data = d.data() as SpaceBlock;
        list.push({
          ...data,
          id: d.id
        });
      });
      if (startDate) {
        const preservedEarlier = getLocalCachedBlocks().filter(
          (b) => b.fechaFin < startDate && !list.some((next) => next.id === b.id)
        );
        setLocalCachedBlocks([...preservedEarlier, ...list]);
      } else {
        setLocalCachedBlocks(list);
      }
      onUpdate(list, true);
    },
    (err) => {
      console.warn('Error en subscripción a bloqueos_espacios:', err);
      if (onError) onError(err);
    }
  );
}

export function hasSpaceBlockMaterialChange(existing: SpaceBlock | undefined, next: SpaceBlock): boolean {
  if (!existing) return true;
  return (
    normalizeSpaceName(existing.espacio) !== normalizeSpaceName(next.espacio) ||
    existing.fechaInicio !== next.fechaInicio ||
    existing.fechaFin !== next.fechaFin ||
    Boolean(existing.todoElDia) !== Boolean(next.todoElDia) ||
    (existing.horaInicio || '') !== (next.horaInicio || '') ||
    (existing.horaFin || '') !== (next.horaFin || '') ||
    (existing.motivo || '').trim() !== (next.motivo || '').trim() ||
    (existing.descripcion || '').trim() !== (next.descripcion || '').trim() ||
    Boolean(existing.activo ?? true) !== Boolean(next.activo ?? true)
  );
}

export function prepareSpaceBlock(block: SpaceBlock, existing?: SpaceBlock): SpaceBlock {
  const cleanSpace = normalizeSpaceName(normalizeSingleLineText(block.espacio));
  if (!cleanSpace) {
    throw new Error('Debes seleccionar un espacio válido para el bloqueo.');
  }
  const startDateCheck = validateStrictCalendarDate(block.fechaInicio);
  if (!startDateCheck.isValid) {
    throw new Error(startDateCheck.error || 'Fecha de inicio del bloqueo inválida.');
  }
  const endDateCheck = validateStrictCalendarDate(block.fechaFin);
  if (!endDateCheck.isValid) {
    throw new Error(endDateCheck.error || 'Fecha de fin del bloqueo inválida.');
  }
  if (block.fechaFin < block.fechaInicio) {
    throw new Error('La fecha de fin del bloqueo no puede ser anterior a la fecha de inicio.');
  }
  const todoElDia = Boolean(block.todoElDia);
  const horaInicio = todoElDia ? '08:00' : (block.horaInicio || '').trim();
  const horaFin = todoElDia ? '22:30' : (block.horaFin || '').trim();
  if (!todoElDia) {
    const timeCheck = validateTimeRange(horaInicio, horaFin, false);
    if (!timeCheck.isValid) {
      throw new Error(timeCheck.error || 'El horario del bloqueo es inválido.');
    }
  }
  const descripcion = normalizeMultilineText(block.descripcion || '');

  return {
    ...block,
    id: block.id || generateSecureId('BLK'),
    espacio: cleanSpace,
    horaInicio,
    horaFin,
    motivo: normalizeSingleLineText(block.motivo) || 'Mantención',
    descripcion,
    responsableMantenimiento: normalizePersonOrEntityName(block.responsableMantenimiento || ''),
    contactoEmpresa: normalizeSingleLineText(block.contactoEmpresa || ''),
    activo: block.activo !== undefined ? block.activo : true,
    createdAt: block.createdAt || existing?.createdAt || new Date().toISOString()
  };
}

/**
 * Save or update a space block
 */
export async function saveSpaceBlock(block: SpaceBlock): Promise<SpaceBlock> {
  const current = getLocalCachedBlocks();
  const existing = block.id ? current.find(b => b.id === block.id) : undefined;
  const finalBlock = prepareSpaceBlock(block, existing);

  if (existing && !hasSpaceBlockMaterialChange(existing, finalBlock)) {
    return existing;
  }

  const db = getDb();
  if (!db) throw new Error("No hay conexión con la base de datos. Conserva los datos y reintenta.");
  if (db) {
    try {
      const docRef = doc(db, COLLECTION_NAME, finalBlock.id);
      await setDoc(docRef, finalBlock);
    } catch (err) {
      console.error('Error guardando bloqueo en Firestore:', err);
      throw err;
    }
  }

  setLocalCachedBlocks(current.some(b => b.id === finalBlock.id)
    ? current.map(b => b.id === finalBlock.id ? finalBlock : b)
    : [finalBlock, ...current]);
  return finalBlock;
}

/**
 * Save a batch of space blocks atomically (all or nothing) using Firestore writeBatch.
 */
export async function saveSpaceBlocksBatch(blocks: SpaceBlock[]): Promise<SpaceBlock[]> {
  if (!blocks.length) return [];
  const current = getLocalCachedBlocks();
  const prepared = blocks.map(block => {
    const existing = block.id ? current.find(b => b.id === block.id) : undefined;
    return prepareSpaceBlock(block, existing);
  });

  const db = getDb();
  if (!db) throw new Error("No hay conexión con la base de datos. Conserva los datos y reintenta.");

  const CHUNK_SIZE = 400;
  for (let i = 0; i < prepared.length; i += CHUNK_SIZE) {
    const chunk = prepared.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const block of chunk) {
      batch.set(doc(db, COLLECTION_NAME, block.id), block);
    }
    await batch.commit();
  }

  const byId = new Map(prepared.map(b => [b.id, b]));
  const updatedCache = [
    ...prepared.filter(b => !current.some(c => c.id === b.id)),
    ...current.map(c => byId.get(c.id) || c)
  ];
  setLocalCachedBlocks(updatedCache);
  return prepared;
}

/**
 * Delete a space block
 */
export async function deleteSpaceBlock(id: string): Promise<void> {
  const db = getDb();
  if (!db) throw new Error("No hay conexión con la base de datos. Conserva los datos y reintenta.");
  if (db) {
    try {
      const docRef = doc(db, COLLECTION_NAME, id);
      await deleteDoc(docRef);
      setLocalCachedBlocks(getLocalCachedBlocks().filter(b => b.id !== id));
    } catch (err) {
      console.error('Error eliminando bloqueo en Firestore:', err);
      throw err;
    }
  }
}
