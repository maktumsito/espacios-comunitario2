import { sharedOnSnapshot as onSnapshot } from '../firebase/sharedSnapshot';
import { SpaceInfo, LoanType, ActivityTypeItem, ManualHalfDayEntry } from '../types';
import { DEFAULT_ACTIVITY_ITEMS } from '../data/activityTypes';
import { assignUniqueActivityColors, getAvailableActivityColor } from '../utils/reservationVisuals';
import { SPACES_LIST } from '../data/spacesData';
import { collection, doc, setDoc, writeBatch, query, where, documentId } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { normalizeSpace } from '../utils/conflictDetector';
import { mergeSpaceOrder } from '../utils/spaceAvailability';
import { isSafeObjectPosition, isSafeSpacePhotoUrl } from '../utils/spacePhotoProcessor';
import {
  getManualHalfDays,
  normalizeManualHalfDays,
  setManualHalfDays,
} from '../utils/holidayUtils';

const MAX_SPACES_DOC_BYTES = 850_000;

export { DEFAULT_ACTIVITY_ITEMS } from '../data/activityTypes';

const SPACES_STORAGE_KEY = 'espacios_comunitarios_spaces_v2';
const LOANS_STORAGE_KEY = 'espacios_comunitarios_loans_v2';
const ACTIVITIES_STORAGE_KEY = 'espacios_comunitarios_activities_v2';
const CONFIG_COLLECTION = 'configuracion_sistema';

const isBrowser = typeof window !== 'undefined' && typeof localStorage !== 'undefined';
let cachedSpaces: SpaceInfo[] | null = null;

export const DEFAULT_LOAN_TYPES: LoanType[] = [
  {
    id: 'TALLER_REGULAR',
    name: 'TALLER FORMATIVO CCD',
    category: 'Formativo',
    description: 'Talleres sistemáticos impartidos periódicamente con lista de inscritos y asistencia regular.',
    color: '#059669',
    defaultDurationMinutes: 90,
    isCustom: false
  },
  {
    id: 'TALLER_MUNICIPAL',
    name: 'TALLER MUNICIPAL',
    category: 'Municipal',
    description: 'Cursos y programas organizados directamente por dependencias o corporaciones municipales.',
    color: '#0891b2',
    defaultDurationMinutes: 90,
    isCustom: false
  },
  {
    id: 'ENSAYO_ARTISTICO',
    name: 'ENSAYO ARTÍSTICO / CULTURAL',
    category: 'Cultural',
    description: 'Prácticas de elencos de danza, folklore, bandas musicales, grupos corales o compañías de teatro.',
    color: '#d97706',
    defaultDurationMinutes: 120,
    isCustom: false
  },
  {
    id: 'USO_DEPORTIVO',
    name: 'USO DEPORTIVO / RECREATIVO',
    category: 'Deportes',
    description: 'Préstamo de multicanchas o gimnasio para entrenamientos de clubes y partidos recreativos.',
    color: '#0284c7',
    defaultDurationMinutes: 60,
    isCustom: false
  },
  {
    id: 'PRESTAMO_INSTITUCIONAL',
    name: 'PRÉSTAMO INSTITUCIONAL',
    category: 'Institucional',
    description: 'Uso otorgado a servicios públicos, CESFAM, escuelas, universidades, delegaciones o ministerios.',
    color: '#7c3aed',
    defaultDurationMinutes: 180,
    isCustom: false
  },
  {
    id: 'PRESTAMO_COMUNITARIO',
    name: 'PRÉSTAMO COMUNITARIO',
    category: 'Comunitario',
    description: 'Solicitado por organizaciones vecinales, clubes de adulto mayor, comités de adelanto o agrupaciones barriales.',
    color: '#2563eb',
    defaultDurationMinutes: 120,
    isCustom: false
  },
  {
    id: 'EVENTO_CELEBRACION',
    name: 'EVENTO / CELEBRACIÓN COMUNITARIA',
    category: 'Social',
    description: 'Actividades masivas, aniversarios, cumpleaños comunitarios, ferias barriales o bingos solidarios.',
    color: '#dc2626',
    defaultDurationMinutes: 240,
    isCustom: false
  }
];

// Helper to push config to Firestore
async function saveConfigDocToFirestore(docId: string, data: any): Promise<void> {
  try {
    const db = getDb();
    await setDoc(doc(db, CONFIG_COLLECTION, docId), { data, updatedAt: new Date().toISOString() }, { merge: true });
  } catch (err) {
    throw err;
  }
}

/**
 * Subscribes to real-time admin configurations (spaces, loan types, activity types)
 * using Stale-While-Revalidate:
 * 1. Synchronously serves cached config immediately.
 * 2. Silently updates with latest data from Firestore.
 */
export function subscribeToAdminConfig(
  onUpdate: (config: {
    spaces?: SpaceInfo[];
    loanTypes?: LoanType[];
    activityTypes?: ActivityTypeItem[];
    manualHalfDays?: ManualHalfDayEntry[];
  }) => void
): () => void {
  // 1. [STALE] Emit cached config immediately
  onUpdate({
    spaces: getStoredSpaces(),
    loanTypes: getStoredLoanTypes(),
    activityTypes: getStoredActivityTypes(),
    manualHalfDays: getStoredManualHalfDays(),
  });

  try {
    const db = getDb();
    const colRef = query(
      collection(db, CONFIG_COLLECTION),
      where(documentId(), 'in', ['espacios', 'tipos_prestamo', 'tipos_actividad', 'horarios_funcionamiento'])
    );

    // 2. [REVALIDATE] Silently update from Firestore
    const unsubscribe = onSnapshot(
      colRef,
      (snapshot) => {
        if (snapshot.empty) {
          return;
        }

        snapshot.docs.forEach((docSnap) => {
          const docId = docSnap.id;
          const payload = docSnap.data();
          if (docId === 'espacios' && Array.isArray(payload.data)) {
            cachedSpaces = payload.data;
            if (isBrowser) localStorage.setItem(SPACES_STORAGE_KEY, JSON.stringify(payload.data));
            onUpdate({ spaces: payload.data });
          } else if (docId === 'tipos_prestamo' && Array.isArray(payload.data)) {
            if (isBrowser) localStorage.setItem(LOANS_STORAGE_KEY, JSON.stringify(payload.data));
            onUpdate({ loanTypes: payload.data });
          } else if (docId === 'tipos_actividad' && Array.isArray(payload.data)) {
            const activityTypes = assignUniqueActivityColors(payload.data);
            if (isBrowser) localStorage.setItem(ACTIVITIES_STORAGE_KEY, JSON.stringify(activityTypes));
            onUpdate({ activityTypes });
          } else if (docId === 'horarios_funcionamiento' && Array.isArray(payload.data)) {
            const manualHalfDays = setManualHalfDays(payload.data);
            onUpdate({ manualHalfDays });
          }
        });
      },
      (err) => {
        console.warn('Admin config subscription fallback:', err);
      }
    );

    return unsubscribe;
  } catch (err) {
    console.warn('Error starting admin config subscription:', err);
    return () => {};
  }
}

// --- SPACES MANAGEMENT ---
export function getStoredSpaces(): SpaceInfo[] {
  if (!isBrowser) return SPACES_LIST;
  try {
    const raw = localStorage.getItem(SPACES_STORAGE_KEY);
    if (!raw) return SPACES_LIST;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch (e) {
    console.warn('Error reading spaces from localStorage:', e);
  }
  return SPACES_LIST;
}

export function hasSpaceMaterialChange(prev: SpaceInfo | undefined, next: SpaceInfo): boolean {
  if (!prev) return true;
  return (
    prev.id !== next.id ||
    prev.name !== next.name ||
    (prev.capacity ?? null) !== (next.capacity ?? null) ||
    (prev.category || '') !== (next.category || '') ||
    (prev.iconName || '') !== (next.iconName || '') ||
    (prev.color || '') !== (next.color || '') ||
    (prev.description || '') !== (next.description || '') ||
    (prev.imageUrl || '') !== (next.imageUrl || '') ||
    (prev.imagePosition || '') !== (next.imagePosition || '') ||
    (prev.activo !== false) !== (next.activo !== false)
  );
}

export function hasLoanTypeMaterialChange(prev: LoanType | undefined, next: LoanType): boolean {
  if (!prev) return true;
  return (
    prev.id !== next.id ||
    prev.name !== next.name ||
    (prev.category || '') !== (next.category || '') ||
    (prev.description || '') !== (next.description || '') ||
    (prev.color || '') !== (next.color || '') ||
    (prev.defaultDurationMinutes ?? null) !== (next.defaultDurationMinutes ?? null)
  );
}

export function hasActivityTypeMaterialChange(prev: ActivityTypeItem | undefined, next: ActivityTypeItem): boolean {
  if (!prev) return true;
  return (
    prev.id !== next.id ||
    prev.name !== next.name ||
    (prev.category || '') !== (next.category || '') ||
    (prev.color || '') !== (next.color || '') ||
    (prev.description || '') !== (next.description || '')
  );
}

export async function saveSpaceItem(space: SpaceInfo, baseSpaces?: SpaceInfo[]): Promise<SpaceInfo[]> {
  const current = baseSpaces ?? cachedSpaces ?? getStoredSpaces();
  if (current.some(s => s.id !== space.id && normalizeSpace(s.name) === normalizeSpace(space.name))) throw new Error('Ya existe un espacio con ese nombre. Edítalo o reactívalo desde Administración.');
  const index = current.findIndex(s => s.id === space.id);
  if (index >= 0 && !hasSpaceMaterialChange(current[index], space)) {
    return current;
  }
  const sanitizedSpace: SpaceInfo = { ...space, isCustom: true };
  if (sanitizedSpace.imageUrl) {
    if (!isSafeSpacePhotoUrl(sanitizedSpace.imageUrl)) {
      throw new Error('La fotografía del espacio no es válida o excede el tamaño permitido.');
    }
  } else {
    delete sanitizedSpace.imageUrl;
  }
  if (sanitizedSpace.imagePosition) {
    if (!isSafeObjectPosition(sanitizedSpace.imagePosition)) {
      delete sanitizedSpace.imagePosition;
    }
  } else {
    delete sanitizedSpace.imagePosition;
  }
  let updated: SpaceInfo[];
  if (index >= 0) {
    updated = [...current];
    updated[index] = sanitizedSpace;
  } else {
    updated = [...current, sanitizedSpace];
  }
  const serializedSize = new TextEncoder().encode(JSON.stringify(updated)).length;
  if (serializedSize > MAX_SPACES_DOC_BYTES) {
    throw new Error('El conjunto de fotografías de espacios superó el límite de almacenamiento. Restaura alguna foto o sube una imagen más liviana.');
  }
  await saveConfigDocToFirestore('espacios', updated);
  cachedSpaces = updated;
  try {
    if (isBrowser) localStorage.setItem(SPACES_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error('Error saving space to localStorage:', e);
  }
  return updated;
}

export async function deleteSpaceItem(id: string, baseSpaces?: SpaceInfo[]): Promise<SpaceInfo[]> {
  const current = baseSpaces ?? cachedSpaces ?? getStoredSpaces();
  const updated = current.filter(s => s.id !== id);
  if (updated.length === current.length) return current;
  await saveConfigDocToFirestore('espacios', updated);
  cachedSpaces = updated;
  try {
    if (isBrowser) localStorage.setItem(SPACES_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error('Error deleting space from localStorage:', e);
  }
  return updated;
}

export async function reorderSpaces(newSpaces: SpaceInfo[], baseSpaces?: SpaceInfo[]): Promise<SpaceInfo[]> {
  const current = baseSpaces ?? cachedSpaces ?? getStoredSpaces();
  const updated = mergeSpaceOrder(current, newSpaces);
  if (
    updated.length === current.length &&
    updated.every((s, idx) => !hasSpaceMaterialChange(current[idx], s))
  ) {
    return current;
  }
  await saveConfigDocToFirestore('espacios', updated);
  cachedSpaces = updated;
  try {
    if (isBrowser) localStorage.setItem(SPACES_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error('Error reordering spaces in localStorage:', e);
  }
  return updated;
}

// --- LOAN TYPES MANAGEMENT ---
export function getStoredLoanTypes(): LoanType[] {
  if (!isBrowser) return DEFAULT_LOAN_TYPES;
  try {
    const raw = localStorage.getItem(LOANS_STORAGE_KEY);
    if (!raw) return DEFAULT_LOAN_TYPES;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch (e) {
    console.warn('Error reading loan types from localStorage:', e);
  }
  return DEFAULT_LOAN_TYPES;
}

export async function saveLoanTypeItem(loan: LoanType ): Promise<LoanType[]> {
  const current = getStoredLoanTypes();
  const index = current.findIndex(l => l.id === loan.id || l.name.toUpperCase() === loan.name.toUpperCase());
  if (index >= 0 && !hasLoanTypeMaterialChange(current[index], loan)) {
    return current;
  }
  let updated: LoanType[];
  if (index >= 0) {
    updated = [...current];
    updated[index] = { ...loan, isCustom: true };
  } else {
    updated = [...current, { ...loan, isCustom: true }];
  }
  await saveConfigDocToFirestore('tipos_prestamo', updated);
  try {
    if (isBrowser) localStorage.setItem(LOANS_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error('Error saving loan type to localStorage:', e);
  }
  return updated;
}

export async function deleteLoanTypeItem(id: string ): Promise<LoanType[]> {
  const current = getStoredLoanTypes();
  const updated = current.filter(l => l.id !== id);
  if (updated.length === current.length) return current;
  await saveConfigDocToFirestore('tipos_prestamo', updated);
  try {
    if (isBrowser) localStorage.setItem(LOANS_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error('Error deleting loan type from localStorage:', e);
  }
  return updated;
}

// --- ACTIVITY TYPES MANAGEMENT ---
export function getStoredActivityTypes(): ActivityTypeItem[] {
  if (!isBrowser) return DEFAULT_ACTIVITY_ITEMS;
  try {
    const raw = localStorage.getItem(ACTIVITIES_STORAGE_KEY);
    if (!raw) return DEFAULT_ACTIVITY_ITEMS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return assignUniqueActivityColors(parsed);
    }
  } catch (e) {
    console.warn('Error reading activity types from localStorage:', e);
  }
  return DEFAULT_ACTIVITY_ITEMS;
}

export async function saveActivityTypeItem(act: ActivityTypeItem ): Promise<ActivityTypeItem[]> {
  const current = getStoredActivityTypes();
  const index = current.findIndex(a => a.id === act.id || a.name.toUpperCase() === act.name.toUpperCase());
  const color = getAvailableActivityColor(
    current.filter((_, i) => i !== index).map(item => item.color), act.color, act.name
  );
  const activity = { ...act, color, isCustom: true };
  if (index >= 0 && !hasActivityTypeMaterialChange(current[index], activity)) {
    return current;
  }
  let updated: ActivityTypeItem[];
  if (index >= 0) {
    updated = [...current];
    updated[index] = activity;
  } else {
    updated = [...current, activity];
  }
  await saveConfigDocToFirestore('tipos_actividad', updated);
  try {
    if (isBrowser) localStorage.setItem(ACTIVITIES_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error('Error saving activity type to localStorage:', e);
  }
  return updated;
}

export async function deleteActivityTypeItem(id: string ): Promise<ActivityTypeItem[]> {
  const current = getStoredActivityTypes();
  const updated = current.filter(a => a.id !== id);
  if (updated.length === current.length) return current;
  await saveConfigDocToFirestore('tipos_actividad', updated);
  try {
    if (isBrowser) localStorage.setItem(ACTIVITIES_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error('Error deleting activity type from localStorage:', e);
  }
  return updated;
}

export async function resetConfigToDefaults(): Promise<void> {
  // All configuration documents commit together.
  const db = getDb();
  const batch = writeBatch(db);
  for (const [id, data] of [['espacios', SPACES_LIST], ['tipos_prestamo', DEFAULT_LOAN_TYPES], ['tipos_actividad', DEFAULT_ACTIVITY_ITEMS]] as const) {
    batch.set(doc(db, CONFIG_COLLECTION, id), { data, updatedAt: new Date().toISOString() });
  }
  await batch.commit();
  cachedSpaces = null;
  if (isBrowser) {
    localStorage.removeItem(SPACES_STORAGE_KEY);
    localStorage.removeItem(LOANS_STORAGE_KEY);
    localStorage.removeItem(ACTIVITIES_STORAGE_KEY);
  }
}

// --- MANUAL HALF-DAYS (MEDIA JORNADA) MANAGEMENT ---
export function getStoredManualHalfDays(): ManualHalfDayEntry[] {
  return getManualHalfDays().map((entry) => ({ ...entry }));
}

export async function saveManualHalfDayEntry(entry: ManualHalfDayEntry): Promise<ManualHalfDayEntry[]> {
  const current = getStoredManualHalfDays();
  const filtered = current.filter((item) => item.id !== entry.id && item.date !== entry.date);
  const updated = normalizeManualHalfDays([...filtered, entry]);
  await saveConfigDocToFirestore('horarios_funcionamiento', updated);
  return setManualHalfDays(updated).map((item) => ({ ...item }));
}

export async function deleteManualHalfDayEntry(idOrDate: string): Promise<ManualHalfDayEntry[]> {
  const current = getStoredManualHalfDays();
  const updated = normalizeManualHalfDays(
    current.filter((item) => item.id !== idOrDate && item.date !== idOrDate)
  );
  if (updated.length === current.length) return current;
  await saveConfigDocToFirestore('horarios_funcionamiento', updated);
  return setManualHalfDays(updated).map((item) => ({ ...item }));
}

