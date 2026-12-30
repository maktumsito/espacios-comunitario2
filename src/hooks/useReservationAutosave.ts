import type { AdditionalSpaceSlot } from '../types';
import { useState, useEffect, useRef, useCallback } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { es } from 'date-fns/locale';
import { Reservation, CustomScheduleSlot, UpdateScope } from '../types';
import { recordUxFrictionEvent, sanitizeDraftForLocalStorage } from '../utils/humanErrorPrevention';

export interface DraftEditScope {
  updateScope: UpdateScope;
  rangeStartDate: string;
  rangeEndDate: string;
  selectedOccurrenceIds: string[];
}

export interface DraftFormSettings {
  holidayApprovalRequested: boolean;
  extendedAuthKey: string;
  includeHolidaysInSeries: boolean;
  generateFullSeries: boolean;
}

export interface AutosavedReservationDraft {
  version: number;
  savedAt: number;
  contextKey: string;
  isEditing: boolean;
  isDuplicating: boolean;
  targetId?: string;
  summaryLabel: string;

  formData: Partial<Reservation>;
  bookingMode: 'single' | 'specific' | 'pattern';
  specificDates: string[];
  selectedDays: number[];
  recurrenceStartDate: string;
  recurrenceEndDate: string;
  useCustomSchedulesPerDate: boolean;
  dateSchedules: Record<string, CustomScheduleSlot>;
  useCustomSchedulesPerDay: boolean;
  daySchedules: Record<number, CustomScheduleSlot>;
  enableSingleSecondSpace: boolean;
  singleSecondSpace: string;
  singleSecondStartTime: string;
  singleSecondEndTime: string;
  additionalSpaces?: AdditionalSpaceSlot[];
  descargarCartaAlCrear?: boolean;
  editScope?: DraftEditScope;
  settings?: DraftFormSettings;
}

export interface ActiveDraftSummary {
  key: string;
  savedAt: number;
  timeAgo: string;
  summaryLabel: string;
  isEditing: boolean;
  targetId?: string;
  draft: AutosavedReservationDraft;
}

export const STORAGE_PREFIX = 'ccd_reservation_draft_';
export const ACTIVE_CONTEXT_KEY = 'ccd_reservation_draft_active_context';
const MAX_DRAFT_AGE_MS = 48 * 60 * 60 * 1000; // 48 horas

export function getDraftStorageKey(editingReservation?: Reservation | null, isDuplicating?: boolean): string {
  if (editingReservation?.id && isDuplicating) return `${STORAGE_PREFIX}duplicate_${editingReservation.id}`;
  if (editingReservation && !isDuplicating && editingReservation.id) {
    return `${STORAGE_PREFIX}edit_${editingReservation.id}`;
  }
  return `${STORAGE_PREFIX}create`;
}

/**
 * Checks if a stored draft exists for the given context and is not expired.
 */
export function getStoredDraft(storageKey: string): AutosavedReservationDraft | null {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed: AutosavedReservationDraft = JSON.parse(raw);
    if (!parsed || !parsed.savedAt) return null;

    // Discard drafts older than 48 hours
    if (Date.now() - parsed.savedAt > MAX_DRAFT_AGE_MS) {
      localStorage.removeItem(storageKey);
      return null;
    }
    return parsed;
  } catch (err) {
    console.warn('Error al leer borrador de localStorage:', err);
    return null;
  }
}

/**
 * Safely removes a stored draft.
 */
export function removeStoredDraft(storageKey: string): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(storageKey);
    const activeContext = localStorage.getItem(ACTIVE_CONTEXT_KEY);
    if (activeContext === storageKey) {
      localStorage.removeItem(ACTIVE_CONTEXT_KEY);
    }
  } catch (err) {
    console.warn('Error al remover borrador de localStorage:', err);
  }
}

/**
 * Inspects localStorage to find any active or recent draft from the user's session.
 */
export function getActiveDraftSummary(): ActiveDraftSummary | null {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
  try {
    const activeKey = localStorage.getItem(ACTIVE_CONTEXT_KEY);
    const targetKey = activeKey || `${STORAGE_PREFIX}create`;

    let draft = getStoredDraft(targetKey);

    // If activeKey didn't yield a draft, look for any draft starting with STORAGE_PREFIX
    if (!draft) {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(STORAGE_PREFIX) && key !== ACTIVE_CONTEXT_KEY) {
          const found = getStoredDraft(key);
          if (found) {
            draft = found;
            break;
          }
        }
      }
    }

    if (!draft) return null;

    // Only suggest drafts saved in the last 24 hours
    if (Date.now() - draft.savedAt > 24 * 60 * 60 * 1000) {
      return null;
    }

    const timeAgo = formatDistanceToNow(draft.savedAt, { addSuffix: true, locale: es });
    return {
      key: draft.contextKey,
      savedAt: draft.savedAt,
      timeAgo,
      summaryLabel: draft.summaryLabel || 'Reserva en progreso',
      isEditing: draft.isEditing,
      targetId: draft.targetId,
      draft
    };
  } catch (err) {
    console.warn('Error al verificar borradores activos:', err);
    return null;
  }
}

interface UseReservationAutosaveOptions {
  editScope?: DraftEditScope;
  settings?: DraftFormSettings;
  isOpen: boolean;
  editingReservation?: Reservation | null;
  isDuplicating?: boolean;
  formData: Partial<Reservation>;
  bookingMode: 'single' | 'specific' | 'pattern';
  specificDates: string[];
  selectedDays: number[];
  recurrenceStartDate: string;
  recurrenceEndDate: string;
  useCustomSchedulesPerDate: boolean;
  dateSchedules: Record<string, CustomScheduleSlot>;
  useCustomSchedulesPerDay: boolean;
  daySchedules: Record<number, CustomScheduleSlot>;
  enableSingleSecondSpace: boolean;
  singleSecondSpace: string;
  singleSecondStartTime: string;
  singleSecondEndTime: string;
  additionalSpaces?: AdditionalSpaceSlot[];
  descargarCartaAlCrear?: boolean;
  onRestore: (draft: AutosavedReservationDraft) => void;
}

export interface UseReservationAutosaveReturn {
  hasDraft: boolean;
  hasUnsavedChanges: boolean;
  draftData: AutosavedReservationDraft | null;
  draftTimeAgo: string;
  isSaving: boolean;
  lastSavedAt: number | null;
  restoreDraft: () => void;
  discardDraft: () => void;
  clearDraft: () => void;
  saveNow: () => void;
}

export function useReservationAutosave({
  isOpen,
  editingReservation,
  isDuplicating = false,
  formData,
  bookingMode,
  specificDates,
  selectedDays,
  recurrenceStartDate,
  recurrenceEndDate,
  useCustomSchedulesPerDate,
  dateSchedules,
  useCustomSchedulesPerDay,
  daySchedules,
  enableSingleSecondSpace,
  singleSecondSpace,
  singleSecondStartTime,
  singleSecondEndTime,
  additionalSpaces,
  descargarCartaAlCrear,
  onRestore,
  editScope,
  settings
}: UseReservationAutosaveOptions): UseReservationAutosaveReturn {
  const storageKey = getDraftStorageKey(editingReservation, isDuplicating);
  const isEditing = Boolean(editingReservation && !isDuplicating);

  const [hasDraft, setHasDraft] = useState<boolean>(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState<boolean>(false);
  const [draftData, setDraftData] = useState<AutosavedReservationDraft | null>(null);
  const [draftTimeAgo, setDraftTimeAgo] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

  // Ref to hold the latest state so beforeunload and debounce can access current data without stale closure
  const latestStateRef = useRef({
    formData,
    bookingMode,
    specificDates,
    selectedDays,
    recurrenceStartDate,
    recurrenceEndDate,
    useCustomSchedulesPerDate,
    dateSchedules,
    useCustomSchedulesPerDay,
    daySchedules,
    enableSingleSecondSpace,
    singleSecondSpace,
    singleSecondStartTime,
    singleSecondEndTime,
    additionalSpaces,
    descargarCartaAlCrear,
    storageKey,
    isEditing,
    isDuplicating,
    targetId: editingReservation?.id,
    editScope,
    settings
  });

  useEffect(() => {
    latestStateRef.current = {
      formData,
      bookingMode,
      specificDates,
      selectedDays,
      recurrenceStartDate,
      recurrenceEndDate,
      useCustomSchedulesPerDate,
      dateSchedules,
      useCustomSchedulesPerDay,
      daySchedules,
      enableSingleSecondSpace,
      singleSecondSpace,
      singleSecondStartTime,
      singleSecondEndTime,
      additionalSpaces,
      descargarCartaAlCrear,
      storageKey,
      isEditing,
      isDuplicating,
      targetId: editingReservation?.id,
      editScope,
      settings
    };
  }, [
    formData,
    bookingMode,
    specificDates,
    selectedDays,
    recurrenceStartDate,
    recurrenceEndDate,
    useCustomSchedulesPerDate,
    dateSchedules,
    useCustomSchedulesPerDay,
    daySchedules,
    enableSingleSecondSpace,
    singleSecondSpace,
    singleSecondStartTime,
    singleSecondEndTime,
    additionalSpaces,
    descargarCartaAlCrear,
    storageKey,
    isEditing,
    isDuplicating,
    editingReservation,
    editScope,
    settings
  ]);

  // Track initial snapshot when modal opens to detect if user has modified anything
  const initialSnapshotRef = useRef<string | null>(null);
  const initialComparableRef = useRef<typeof latestStateRef.current | null>(null);
  const initialStateSettledRef = useRef(false);
  const hasPendingAutosaveRef = useRef(false);
  const clearedRef = useRef(false);
  const lastPersistedSnapshotRef = useRef<string | null>(null);

  // When modal opens, inspect if there is an existing draft to restore
  useEffect(() => {
    if (!isOpen) {
      setHasDraft(false);
      setHasUnsavedChanges(false);
      setDraftData(null);
      initialSnapshotRef.current = null;
      initialComparableRef.current = null;
      initialStateSettledRef.current = false;
      hasPendingAutosaveRef.current = false;
      clearedRef.current = false;
      lastPersistedSnapshotRef.current = null;
      return;
    }

    // Modal just opened: check if a draft exists for this specific key
    const existingDraft = getStoredDraft(storageKey);
    if (existingDraft && existingDraft.formData) {
      // Check if draft has content worth restoring
      const hasContent = Boolean(
        existingDraft.formData.responsable?.trim() ||
        existingDraft.formData.descripcion?.trim() ||
        existingDraft.formData.rut?.trim() ||
        existingDraft.formData.telefonoContacto?.trim() ||
        existingDraft.formData.emailContacto?.trim() ||
        existingDraft.formData.comentarios?.trim() ||
        (existingDraft.formData.equipamientoSolicitado && existingDraft.formData.equipamientoSolicitado.length > 0)
      );

      if (hasContent) {
        setDraftData(existingDraft);
        setHasDraft(true);
        setDraftTimeAgo(formatDistanceToNow(existingDraft.savedAt, { addSuffix: true, locale: es }));
        setLastSavedAt(existingDraft.savedAt);
      }
    }

    clearedRef.current = false;
    hasPendingAutosaveRef.current = false;
    initialStateSettledRef.current = false;
    lastPersistedSnapshotRef.current = null;
    // The next task runs after the parent's prefill effects have settled.
    const timer = setTimeout(() => {
      initialComparableRef.current = latestStateRef.current;
      initialSnapshotRef.current = JSON.stringify(latestStateRef.current);
      initialStateSettledRef.current = true;
    }, 0);
    return () => clearTimeout(timer);

  }, [isOpen, storageKey]);

  // Method to save state immediately
  const persistDraftImmediately = useCallback((skipStateUpdate = false) => {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    const current = latestStateRef.current;
    if (!current || clearedRef.current) return;
    const snapshot = JSON.stringify(current);
    if (snapshot === initialSnapshotRef.current) {
      hasPendingAutosaveRef.current = false;
      if (!skipStateUpdate) setHasUnsavedChanges(false);
      return;
    }
    if (snapshot === lastPersistedSnapshotRef.current) {
      hasPendingAutosaveRef.current = false;
      return;
    }

    // Check if there is meaningful data to save
    const f = current.formData;
    const hasMeaningfulData = Boolean(
      f.responsable?.trim() ||
      f.descripcion?.trim() ||
      f.rut?.trim() ||
      f.telefonoContacto?.trim() ||
      f.emailContacto?.trim() ||
      f.comentarios?.trim() ||
      (f.equipamientoSolicitado && f.equipamientoSolicitado.length > 0) ||
      (current.bookingMode === 'specific' && current.specificDates.length > 1) ||
      (current.bookingMode === 'pattern' && current.selectedDays.length > 0) ||
      current.enableSingleSecondSpace
    );

    if (!hasMeaningfulData && !current.isEditing) {
      hasPendingAutosaveRef.current = false;
      return;
    }

    const summaryLabel = (f.tipoActividad ? `${f.tipoActividad}: ` : '') + (f.responsable?.trim() || f.descripcion?.trim() || 'Reserva sin título');

    const draft: AutosavedReservationDraft = {
      version: 1,
      savedAt: Date.now(),
      contextKey: current.storageKey,
      isEditing: current.isEditing,
      isDuplicating: current.isDuplicating,
      targetId: current.targetId,
      summaryLabel,
      formData: current.formData,
      bookingMode: current.bookingMode,
      specificDates: current.specificDates,
      selectedDays: current.selectedDays,
      recurrenceStartDate: current.recurrenceStartDate,
      recurrenceEndDate: current.recurrenceEndDate,
      useCustomSchedulesPerDate: current.useCustomSchedulesPerDate,
      dateSchedules: current.dateSchedules,
      useCustomSchedulesPerDay: current.useCustomSchedulesPerDay,
      daySchedules: current.daySchedules,
      enableSingleSecondSpace: current.enableSingleSecondSpace,
      singleSecondSpace: current.singleSecondSpace,
      singleSecondStartTime: current.singleSecondStartTime,
      singleSecondEndTime: current.singleSecondEndTime,
      additionalSpaces: current.additionalSpaces,
      descargarCartaAlCrear: current.descargarCartaAlCrear,
      editScope: current.editScope,
      settings: current.settings
    };

    try {
      const sanitizedDraft = sanitizeDraftForLocalStorage(draft);
      localStorage.setItem(current.storageKey, JSON.stringify(sanitizedDraft));
      localStorage.setItem(ACTIVE_CONTEXT_KEY, current.storageKey);
      lastPersistedSnapshotRef.current = snapshot;
      hasPendingAutosaveRef.current = false;
      if (!skipStateUpdate) {
        setHasUnsavedChanges(true);
        setLastSavedAt(draft.savedAt);
      }
    } catch (err) {
      console.warn('Error al guardar borrador en localStorage:', err);
    }
  }, []);

  // Debounced autosave effect while user is typing or changing fields
  useEffect(() => {
    if (!isOpen || clearedRef.current || !initialStateSettledRef.current) return;
    const base = initialComparableRef.current;
    const cur = latestStateRef.current;
    const hasRefChanges = !base ||
      cur.formData !== base.formData ||
      cur.bookingMode !== base.bookingMode ||
      cur.specificDates !== base.specificDates ||
      cur.selectedDays !== base.selectedDays ||
      cur.recurrenceStartDate !== base.recurrenceStartDate ||
      cur.recurrenceEndDate !== base.recurrenceEndDate ||
      cur.useCustomSchedulesPerDate !== base.useCustomSchedulesPerDate ||
      cur.dateSchedules !== base.dateSchedules ||
      cur.useCustomSchedulesPerDay !== base.useCustomSchedulesPerDay ||
      cur.daySchedules !== base.daySchedules ||
      cur.enableSingleSecondSpace !== base.enableSingleSecondSpace ||
      cur.singleSecondSpace !== base.singleSecondSpace ||
      cur.singleSecondStartTime !== base.singleSecondStartTime ||
      cur.singleSecondEndTime !== base.singleSecondEndTime ||
      cur.additionalSpaces !== base.additionalSpaces ||
      cur.descargarCartaAlCrear !== base.descargarCartaAlCrear ||
      cur.editScope !== base.editScope ||
      cur.settings !== base.settings;

    if (!hasRefChanges) {
      hasPendingAutosaveRef.current = false;
      setHasUnsavedChanges(false);
      setIsSaving(false);
      return;
    }

    // Serialization runs only inside the debounced timer (>= 400ms) or flush, never on keystrokes.
    hasPendingAutosaveRef.current = true;
    setHasUnsavedChanges(true);
    setIsSaving(true);
    const handler = setTimeout(() => {
      persistDraftImmediately();
      setIsSaving(false);
    }, 800);

    return () => clearTimeout(handler);
  }, [
    isOpen,
    formData,
    bookingMode,
    specificDates,
    selectedDays,
    recurrenceStartDate,
    recurrenceEndDate,
    useCustomSchedulesPerDate,
    dateSchedules,
    useCustomSchedulesPerDay,
    daySchedules,
    enableSingleSecondSpace,
    singleSecondSpace,
    singleSecondStartTime,
    singleSecondEndTime,
    additionalSpaces,
    descargarCartaAlCrear,
    persistDraftImmediately,
    editScope,
    settings
  ]);

  // Window beforeunload & unmount/close listener to flush pending state to localStorage
  useEffect(() => {
    if (!isOpen) return;

    const handleBeforeUnload = () => {
      persistDraftImmediately(true);
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (hasPendingAutosaveRef.current && !clearedRef.current) {
        hasPendingAutosaveRef.current = false;
        persistDraftImmediately(true);
      }
    };
  }, [isOpen, persistDraftImmediately]);

  // User action: restore draft into modal form
  const restoreDraft = useCallback(() => {
    if (!draftData) return;
    recordUxFrictionEvent({ category: 'draft_restored', fieldOrModule: 'reservation_form' });
    onRestore(draftData);
    setHasDraft(false);
    setHasUnsavedChanges(true);
  }, [draftData, onRestore]);

  // User action: discard draft
  const discardDraft = useCallback(() => {
    recordUxFrictionEvent({ category: 'draft_discarded', fieldOrModule: 'reservation_form' });
    hasPendingAutosaveRef.current = false;
    removeStoredDraft(storageKey);
    setHasDraft(false);
    setHasUnsavedChanges(false);
    setDraftData(null);
  }, [storageKey]);

  // Action on successful submission: clear draft and active context
  const clearDraft = useCallback(() => {
    clearedRef.current = true;
    hasPendingAutosaveRef.current = false;
    setIsSaving(false);
    removeStoredDraft(storageKey);
    setHasDraft(false);
    setHasUnsavedChanges(false);
    setDraftData(null);
  }, [storageKey]);

  const saveNow = useCallback(() => {
    persistDraftImmediately(false);
  }, [persistDraftImmediately]);

  return {
    hasDraft,
    hasUnsavedChanges,
    draftData,
    draftTimeAgo,
    isSaving,
    lastSavedAt,
    restoreDraft,
    discardDraft,
    clearDraft,
    saveNow
  };
}
