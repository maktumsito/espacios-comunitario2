import { CalendarExceptionApproval } from './common/CalendarExceptionApproval';
import { availableRecurringEditSlots } from '../utils/recurringAvailability';
import { applicantKey } from '../utils/smartAutofill';
import { resolveLoanTypeForActivity } from '../utils/reservationReadiness';
import type { SuggestedReservationSlot } from '../utils/conflictRecommender';
import type { AdditionalSpaceSlot } from '../types';
import { formatDisplayTitle } from '../utils/reservationVisuals';
import { getEnabledSpaces } from '../utils/spaceAvailability';
import { buildContextualConfirmationMessage } from '../utils/humanErrorPrevention';
import { ModalOverlay } from './common/ModalOverlay';
import React, { Suspense, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { Reservation, SpaceInfo, LoanType, ActivityTypeItem, SpaceRating, EquipmentItem, isSingleDayMultiSpaceReservation, SpaceBlock } from '../types';
import { SPACES_LIST, ACTIVITY_TYPES } from '../data/spacesData';
import { DEFAULT_LOAN_TYPES } from '../services/adminConfigService';
import { getStoredEquipment } from '../services/equipmentService';
import { checkSingleConflict, timeToMinutes, formatMinutesToTime, findMaintenanceBlockConflicts, formatBlockConflictMessage } from '../utils/conflictDetector';
import { AuthUser, isCoordinatorOrAdmin, userCanEditReservations, userCanDeleteReservations } from '../services/authService';
import { AlertTriangle } from 'lucide-react';
import { useReservationAutosave, AutosavedReservationDraft } from '../hooks/useReservationAutosave';
import { WEEKDAYS, type CustomScheduleSlot } from './RecurrenceScheduleSection';
export type { CustomScheduleSlot };
import { isCommitmentLetterEligible, CommitmentScheduleSlot } from '../utils/commitmentLetterPdf';
import { UpdateScope, BatchUpdateInfo } from '../types';
import { type ConflictSavePayload } from './ConflictResolutionModal';
import { WizardStepsBar } from './WizardStepsBar';
import { ReservationStep1Activity } from './ReservationStep1Activity';
import { ReservationStep2DateTime } from './ReservationStep2DateTime';
import { ReservationStep3Applicant } from './ReservationStep3Applicant';
import { ReservationStep4ResourcesDocs } from './ReservationStep4ResourcesDocs';
import { ReservationCakePicker } from './ReservationCakePicker';
import { ReservationStep5Review } from './ReservationStep5Review';
import { RecurringSeriesScopeSelector } from './RecurringSeriesScopeSelector';
import { ReservationModalFooter } from './ReservationModalFooter';
import { ReservationModalHeader } from './ReservationModalHeader';
import { ReservationModalAlerts } from './ReservationModalAlerts';
import { ConfirmationModal } from './common/ConfirmationModal';

const ConflictResolutionModal = lazyWithRetry(
  () => import('./ConflictResolutionModal').then((m) => ({ default: m.ConflictResolutionModal })),
  'ConflictResolutionModal'
);
const CommitmentLetterModal = lazyWithRetry(
  () => import('./CommitmentLetterModal').then((m) => ({ default: m.CommitmentLetterModal })),
  'CommitmentLetterModal'
);

function arePlainValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!arePlainValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  for (const key of Object.keys(objA)) {
    if (objA[key] !== undefined && !arePlainValuesEqual(objA[key], objB[key])) {
      return false;
    }
  }
  for (const key of Object.keys(objB)) {
    if (objB[key] !== undefined && objA[key] === undefined) {
      return false;
    }
  }
  return true;
}
import { useReservationCustomSchedules } from '../hooks/useReservationCustomSchedules';
import { useReservationSeriesState } from '../hooks/useReservationSeriesState';
import { useReservationConflictResolution } from '../hooks/useReservationConflictResolution';
import { useReservationModalValidation } from '../hooks/useReservationModalValidation';
import { useReservationSaveHandler } from '../hooks/useReservationSaveHandler';
import {
  addDays,
  addMonths,
  startOfMonth,
  format,
  parseISO
} from 'date-fns';
import { formatDateDDMMYYYY, getDayOfWeekFromDateString, getChileLocalDateString } from '../utils/dateUtils';
import { generateSecureId } from '../utils/dataNormalization';
import { buildReplacementBatch } from '../utils/reservationReplacement';
import { getSeriesEditStartDate, isRecurringSeriesReservation } from '../utils/recurringEdits';
import { belongsToSeries, isDateInSeriesScope, schedulesFromReservations } from '../utils/recurringSchedule';
import { CAKE_CAPACITY, CAKE_STOCK_CHANGED, isCakeDate, isMunicipalActivity, type CakeStock } from '../utils/reservationCakes';
import { readCakeStockClient } from '../services/cakeStockService';
import { isReservationActiveForAvailability } from '../utils/conflictDetector';
import { EXTENDED_HOURS_APPROVAL, validateTimeRange } from '../utils/validationUtils';

import type { SeriesItemSlot } from '../hooks/useReservationSaveHandler';
import type { ReservationDateRange } from '../utils/reservationReadScope';

interface ReservationModalProps {
  draftMode?: boolean;
  replacementSource?: Reservation | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (
    reserva: Reservation,
    generateSeries?: boolean,
    seriesDates?: (string | SeriesItemSlot)[],
    updateWholeSeries?: boolean,
    batchUpdateInfo?: BatchUpdateInfo,
    allowConflictOverride?: boolean,
    allowBirthdayLimitOverride?: boolean
  ) => void | boolean | Promise<void | boolean>;
  onDelete?: (id: string, isSeries?: boolean, seriesId?: string) => void | Promise<void>;
  onRequestDelete?: (reserva: Reservation) => void;
  editingReservation?: Reservation | null;
  suggestedSlot?: SuggestedReservationSlot;
  isDuplicating?: boolean;
  onDuplicateReservation?: (reserva: Reservation) => void;
  allReservations: Reservation[];
  confirmedAgendaRange?: ReservationDateRange | null;
  areSpaceBlocksReady?: boolean;
  hasSpaceBlocksReadError?: boolean;
  onRetrySpaceBlocksRead?: () => void;
  availableSpaces?: SpaceInfo[];
  availableLoanTypes?: LoanType[];
  availableActivityTypes?: ActivityTypeItem[];
  availableEquipment?: EquipmentItem[];
  ratings?: SpaceRating[];
  spaceBlocks?: readonly SpaceBlock[];
  initialDate?: string;
  initialSpace?: string;
  initialStartTime?: string;
  initialEndTime?: string;
  initialResponsable?: string;
  initialRut?: string;
  initialPhone?: string;
  initialEmail?: string;
  initialHolidayApprovalRequested?: boolean;
  currentUser?: AuthUser | null;
  isSeriesHydrating?: boolean;
}

export const ReservationModal: React.FC<ReservationModalProps> = ({
  draftMode = false,
  replacementSource,
  isOpen,
  onClose,
  onSave,
  onDelete,
  onRequestDelete,
  editingReservation: suppliedEditingReservation,
  suggestedSlot,
  isDuplicating = false,
  onDuplicateReservation,
  allReservations,
  confirmedAgendaRange,
  areSpaceBlocksReady = true,
  hasSpaceBlocksReadError = false,
  onRetrySpaceBlocksRead,
  availableSpaces: spaceCatalog = SPACES_LIST,
  availableLoanTypes = DEFAULT_LOAN_TYPES,
  availableActivityTypes,
  availableEquipment,
  ratings = [],
  spaceBlocks = [],
  initialDate,
  initialSpace,
  initialStartTime,
  initialEndTime,
  initialResponsable,
  initialRut,
  initialPhone,
  initialEmail,
  initialHolidayApprovalRequested = false,
  currentUser,
  isSeriesHydrating = false
}) => {
  const availableSpaces = useMemo(() => getEnabledSpaces(spaceCatalog), [spaceCatalog]);
  const [reloadedReservation,setReloadedReservation]=useState<Reservation|null>(null);
  const editingReservation = reloadedReservation && reloadedReservation.id===suppliedEditingReservation?.id &&
    (reloadedReservation.version||0)>=(suppliedEditingReservation.version||0) ? reloadedReservation : suppliedEditingReservation;
  const replacementId = useRef(`RSV_${crypto.randomUUID()}`);
  const effectiveEquipment = useMemo(() => {
    return availableEquipment && availableEquipment.length > 0 ? availableEquipment : getStoredEquipment();
  }, [availableEquipment]);

  const effectiveActivityNames = availableActivityTypes
    ? availableActivityTypes.map(a => a.name)
    : ACTIVITY_TYPES;

  const defaultActName = effectiveActivityNames[0] || 'TALLER CCD';
  const defaultLoanName = availableLoanTypes[0]?.name || 'TALLER FORMATIVO CCD';

  // Helper to ensure early morning reservations default to 08:30 unless manually entered
  const getSafeEarlyStartTime = (time?: string): string => {
    if (!time) return '08:30';
    if (time < '08:30') return '08:30';
    return time;
  };

  const getSafeEarlyEndTime = (start?: string, end?: string): string => {
    if (!start || start < '08:30') {
      if (!end || end <= '08:30' || end === '09:00') return '09:30';
      return end;
    }
    return end || '09:30';
  };

  const [formData, setFormData] = useState<Partial<Reservation>>({
    fecha: initialDate || format(new Date(), 'yyyy-MM-dd'),
    horaInicio: replacementSource?.horaInicio || getSafeEarlyStartTime(initialStartTime),
    horaFin: replacementSource?.horaFin || getSafeEarlyEndTime(initialStartTime, initialEndTime),
    terminaDiaSiguiente: Boolean(replacementSource?.terminaDiaSiguiente),
    espacio: initialSpace || availableSpaces[0]?.name || '',
    responsable: initialResponsable || '',
    telefonoContacto: initialPhone || '',
    emailContacto: initialEmail || '',
    tipoActividad: defaultActName,
    tipoPrestamo: defaultLoanName,
    descripcion: '',
    actividadRecurrente: 'No',
    diasSemana: 'lunes,miercoles',
    fechaInicioRecurrencia: initialDate || format(new Date(), 'yyyy-MM-dd'),
    fechaFinRecurrencia: format(addMonths(new Date(), 3), 'yyyy-MM-dd'),
    cantidadParticipantes: 15,
    realizada: 'No',
    importante: 'No',
    comentarios: '',
    rut: initialRut || '',
    domicilio: '',
    requiereCartaCompromiso: isCommitmentLetterEligible(defaultActName, defaultLoanName),
    equipamientoSolicitado: []
  });

  // Booking mode: 'single' (una fecha), 'specific' (fechas específicas elegidas a gusto), 'pattern' (serie semanal por días)
  const [cakeOverrides, setCakeOverrides] = useState<Record<string, number>>({});
  const [cakeInventory, setCakeInventory] = useState<CakeStock | null>(null);
  const cakeStock = cakeInventory?.available ?? null;
  const cakeCapacity = cakeInventory?.capacity ?? CAKE_CAPACITY;
  const [cakeStockFailed, setCakeStockFailed] = useState(false);
  const municipal = isMunicipalActivity(formData.tipoActividad);
  const refreshCakeStock = useCallback(async () => {
    try {
      const result = await readCakeStockClient();
      setCakeInventory(result);
      setCakeStockFailed(false);
    } catch {
      setCakeStockFailed(true);
    }
  }, []);
  useEffect(() => {
    setCakeOverrides({});
    setCakeInventory(null);
    setCakeStockFailed(false);
  }, [isOpen, editingReservation?.id, isDuplicating]);
  useEffect(() => {
    if (!isOpen || !municipal) return;
    const onStockChange = () => void refreshCakeStock();
    onStockChange();
    window.addEventListener(CAKE_STOCK_CHANGED, onStockChange);
    window.addEventListener('focus', onStockChange);
    return () => {
      window.removeEventListener(CAKE_STOCK_CHANGED, onStockChange);
      window.removeEventListener('focus', onStockChange);
    };
  }, [isOpen, municipal, refreshCakeStock]);

  const [bookingMode, setBookingMode] = useState<'single' | 'specific' | 'pattern'>('single');
  const [selectedSpecificDates, setSpecificDates] = useState<string[]>([
    initialDate || format(new Date(), 'yyyy-MM-dd')
  ]);
  const [dateInputToAdd, setDateInputToAdd] = useState<string>('');
  const [currentCalendarMonth, setCurrentCalendarMonth] = useState<Date>(
    startOfMonth(new Date())
  );

  const [allowConflictOverride, setAllowConflictOverride] = useState(false);
  const [allowBirthdayLimitOverride, setAllowBirthdayLimitOverride] = useState(false);
  const isManagerUser = isCoordinatorOrAdmin(currentUser);
  const [showInlineSuggestions, setShowInlineSuggestions] = useState(false);
  const [generateFullSeries, setGenerateFullSeries] = useState(true);

  // Existing individual bookings have no "create all sessions" checkbox.
  // Switching their booking mode must enable the series preview/save label.
  useEffect(() => {
    if (editingReservation && !isDuplicating && editingReservation.actividadRecurrente !== 'Sí' &&
      !editingReservation.serieRecurrente && !editingReservation.recurrenteId && bookingMode !== 'single') {
      setGenerateFullSeries(true);
    }
  }, [bookingMode, editingReservation, isDuplicating]);
  const [updateScope, setUpdateScope] = useState<UpdateScope>('single');
  const [rangeStartDate, setRangeStartDate] = useState<string>('');
  const [rangeEndDate, setRangeEndDate] = useState<string>('');
  const [selectedOccurrenceIds, setSelectedOccurrenceIds] = useState<Set<string>>(new Set());
  const [selectedDays, setSelectedDays] = useState<number[]>([1, 3]); // Lunes y Miércoles by default
  const [recurrenceStartDate, setRecurrenceStartDate] = useState(initialDate || format(new Date(), 'yyyy-MM-dd'));
  const [recurrenceEndDate, setRecurrenceEndDate] = useState(format(addMonths(new Date(), 3), 'yyyy-MM-dd'));

  // Progressive Wizard UX State (5 steps)
  const wizardFocusPending = useRef(false);
  const [resourcesRequested, setResourcesRequested] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const editToday = getChileLocalDateString();
  const specificDates = useMemo(() => {
    const seriesId = !isDuplicating && (editingReservation?.serieRecurrente || editingReservation?.recurrenteId);
    const exceptions = new Set(allReservations.filter(r => r.reemplazadaPorReservaId && seriesId &&
      (r.serieRecurrente || r.recurrenteId) === seriesId && !allReservations.some(other => other.fecha === r.fecha &&
        (other.serieRecurrente || other.recurrenteId) === seriesId && !other.reemplazadaPorReservaId && !['cancelada','eliminada','rechazada'].includes(other.estado || ''))).map(r => r.fecha));
    const cutoff = !isDuplicating && editingReservation && isRecurringSeriesReservation(editingReservation)
      ? getSeriesEditStartDate(updateScope, editingReservation.fecha, editToday) : '';
    const context = editingReservation ? {scope: updateScope, source: editingReservation, history: allReservations, today: editToday, rangeStartDate, rangeEndDate, selectedIds: selectedOccurrenceIds} : null;
    return [...new Set(selectedSpecificDates)].filter(date => !exceptions.has(date) && date >= cutoff &&
      (!context || isDuplicating || updateScope === 'single' || isDateInSeriesScope(date, context)));
  }, [selectedSpecificDates, allReservations, editingReservation, isDuplicating, updateScope, editToday, rangeStartDate, rangeEndDate, selectedOccurrenceIds]);
  const [isWizardMode, setIsWizardMode] = useState<boolean>(!editingReservation || isDuplicating);
  const [isEditingLoading, setIsEditingLoading] = useState<boolean>(false);
  const initializedFormKey = useRef<string | null>(null);
  const appliedSuggestion = useRef<SuggestedReservationSlot | undefined>(undefined);
  const [initializationRevision, setInitializationRevision] = useState(0);
  const [initialFormBaseline, setInitialFormBaseline] = useState<{form: Partial<Reservation>; schedule: string; history: Reservation[]} | null>(null);
  const [seriesConcurrencyDetected, setSeriesConcurrencyDetected] = useState(false);
  const prevSeriesHydratingRef = useRef<boolean>(Boolean(isSeriesHydrating));
  const pendingHydratedScheduleSyncRef = useRef<boolean>(false);


  // Sync wizard step on open
  useEffect(() => {
    if (isOpen) {
      setResourcesRequested(false);
      setWizardStep(1);
      setIsWizardMode(!editingReservation || isDuplicating);
    }
  }, [isOpen, editingReservation, isDuplicating]);

  // Memoized directory of past responsables and contact details (deferred until Step 3 or full-form mode)
  const needsResponsablesIndex = !isWizardMode || wizardStep === 3;
  const knownResponsablesMap = useMemo(() => {
    const map = new Map<string, {
      responsable: string;
      rut?: string;
      telefonoContacto?: string;
      emailContacto?: string;
      domicilio?: string;
    }>();
    if (!needsResponsablesIndex) return map;

    (allReservations || []).forEach((r) => {
      const name = (r.responsable || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          responsable: name,
          rut: r.rut,
          telefonoContacto: r.telefonoContacto,
          emailContacto: r.emailContacto,
          domicilio: r.domicilio
        });
      } else {
        if (!existing.rut && r.rut) existing.rut = r.rut;
        if (!existing.telefonoContacto && r.telefonoContacto) existing.telefonoContacto = r.telefonoContacto;
        if (!existing.emailContacto && r.emailContacto) existing.emailContacto = r.emailContacto;
        if (!existing.domicilio && r.domicilio) existing.domicilio = r.domicilio;
      }
    });

    return map;
  }, [allReservations, needsResponsablesIndex]);

  const uniqueResponsablesList = useMemo(() => {
    return Array.from(knownResponsablesMap.values()).sort((a, b) => a.responsable.localeCompare(b.responsable));
  }, [knownResponsablesMap]);

  const [autoFilledContactNotice, setAutoFilledContactNotice] = useState<boolean>(false);

  const handleResponsableChange = useCallback((name: string) => {
    const key = name.trim().toLowerCase();
    const matched = knownResponsablesMap.get(key);
    const current = latestFormDataRef.current;

    if (matched && (!current.rut || (applicantKey(current.rut) && applicantKey(current.rut) === applicantKey(matched.rut))) &&
      (!current.telefonoContacto || !current.rut || !current.emailContacto)) {
      setFormData(prev => ({
        ...prev,
        responsable: name,
        rut: prev.rut || matched.rut || '',
        telefonoContacto: prev.telefonoContacto || matched.telefonoContacto || '',
        emailContacto: prev.emailContacto || matched.emailContacto || '',
        domicilio: prev.domicilio || matched.domicilio || ''
      }));
      setAutoFilledContactNotice(true);
      setTimeout(() => setAutoFilledContactNotice(false), 4500);
    } else {
      setFormData(prev => ({ ...prev, responsable: name }));
    }
  }, [knownResponsablesMap]);

  // Conflict dialog and submission state
  const [showConflictDialog, setShowConflictDialog] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);

  useEffect(() => {
    if (!isOpen) {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [isOpen]);

  // Hallazgo 3: Concurrency detection & snapshot
  const [dismissedConcurrency, setDismissedConcurrency] = useState<boolean>(false);
  const initialEditingSnapshot = React.useRef<{ id: string; updatedAt?: string; version?: number } | null>(null);

  useEffect(() => {
    if (editingReservation) {
      initialEditingSnapshot.current = {
        id: editingReservation.id,
        updatedAt: editingReservation.updatedAt,
        version: editingReservation.version
      };
      setDismissedConcurrency(false);
    } else {
      initialEditingSnapshot.current = null;
      setDismissedConcurrency(false);
    }
  }, [editingReservation]);

  useEffect(() => {
    const conflict = (event: Event) => {
      if ((event as CustomEvent).detail?.id === editingReservation?.id) setDismissedConcurrency(false);
    };
    window.addEventListener('reservation-version-conflict', conflict);
    return () => window.removeEventListener('reservation-version-conflict', conflict);
  }, [editingReservation?.id]);

  // Non-blocking inline feedback system to replace blocking alert() calls (D4 & D9)
  const [formFeedback, setFormFeedback] = useState<{ message: string; type: 'error' | 'warning' | 'info' | 'success' } | null>(null);

  const [deleteConfirmModal, setDeleteConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: React.ReactNode;
    confirmLabel: string;
    onConfirm: () => void | Promise<void>;
    secondaryAction?: {
      label: string;
      onClick: () => void | Promise<void>;
      className?: string;
    };
  }>({
    isOpen: false,
    title: '',
    message: '',
    confirmLabel: 'Eliminar',
    onConfirm: () => {}
  });

  const showFormFeedback = (message: string, type: 'error' | 'warning' | 'info' | 'success' = 'error') => {
    setFormFeedback({ message, type });
    const el = document.getElementById('modal-form-feedback-banner');
    if (el) {
      el.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'nearest' });
    }
    setTimeout(() => {
      setFormFeedback(prev => (prev?.message === message ? null : prev));
    }, 6000);
  };

  const concurrencyConflict = useMemo(() => {
    if (dismissedConcurrency || !editingReservation || !initialEditingSnapshot.current || !allReservations) {
      return null;
    }
    const currentInStore = allReservations.find((r) => r.id === editingReservation.id);
    if (!currentInStore) {
      return { type: 'deleted' as const, message: 'Esta reserva fue eliminada en otra sesión.' };
    }
    const initialUpdatedAt = initialEditingSnapshot.current.updatedAt;
    if ((currentInStore.version || 0) > (initialEditingSnapshot.current.version || 0) || (currentInStore.updatedAt && initialUpdatedAt && currentInStore.updatedAt > initialUpdatedAt)) {
      return {
        type: 'modified' as const,
        editor: currentInStore.editadoPor || 'otro usuario',
        updatedAt: currentInStore.updatedAt,
        currentReservation: currentInStore
      };
    }
    return null;
  }, [allReservations, editingReservation, dismissedConcurrency]);

  // Single date multi-space state (2do espacio en diferente horario para el mismo día)
  const [enableSingleSecondSpace, setEnableSingleSecondSpace] = useState<boolean>(false);
  const [singleSecondSpace, setSingleSecondSpace] = useState<string>('');
  const [singleSecondStartTime, setSingleSecondStartTime] = useState<string>('11:00');
  const [singleSecondEndTime, setSingleSecondEndTime] = useState<string>('12:00');
  const [additionalSpaces, setAdditionalSpaces] = useState<AdditionalSpaceSlot[]>([]);

  // Multi-day & Weekly pattern custom schedules hook
  const {
    useCustomSchedulesPerDate,
    setUseCustomSchedulesPerDate,
    dateSchedules,
    setDateSchedules,
    useCustomSchedulesPerDay,
    setUseCustomSchedulesPerDay,
    daySchedules,
    setDaySchedules,
    handleUpdateDateSchedule,
    handleCopyDateScheduleToAll,
    handleApplyBaseToAllDates,
    handleUpdateDaySchedule,
    handleCopyDayScheduleToAll,
    handleApplyBaseToAllDays
  } = useReservationCustomSchedules({
    formData,
    initialSpace,
    availableSpaces,
    specificDates,
    selectedDays
  });

  const scheduleFingerprint = useMemo(
    () =>
      JSON.stringify({
        date: formData.fecha,
        start: formData.horaInicio,
        end: formData.horaFin,
        space: formData.espacio,
        overnight: formData.terminaDiaSiguiente,
        bookingMode,
        dates: selectedSpecificDates,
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
        additionalSpaces
      }),
    [
      formData.fecha,
      formData.horaInicio,
      formData.horaFin,
      formData.espacio,
      formData.terminaDiaSiguiente,
      bookingMode,
      selectedSpecificDates,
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
      additionalSpaces
    ]
  );

  const hasConcurrentOccurrence = useMemo(() => {
    if (!isOpen || !editingReservation || !initialFormBaseline || isSeriesHydrating) return false;
    const seriesId = editingReservation.serieRecurrente || editingReservation.recurrenteId;
    if (!seriesId) return false;
    const baselineIds = new Set(initialFormBaseline.history.map(row => row.id));
    return allReservations.some(row =>
      (row.serieRecurrente === seriesId || row.recurrenteId === seriesId) &&
      !baselineIds.has(row.id) &&
      row.fecha >= getSeriesEditStartDate('series', editingReservation.fecha) &&
      !row.reemplazadaPorReservaId &&
      !['cancelada', 'eliminada', 'rechazada'].includes(row.estado || '')
    );
  }, [isOpen, editingReservation, initialFormBaseline, isSeriesHydrating, allReservations]);

  useEffect(() => {
    if (!pendingHydratedScheduleSyncRef.current) return;
    pendingHydratedScheduleSyncRef.current = false;
    setInitialFormBaseline(prev => (prev ? { ...prev, schedule: scheduleFingerprint } : prev));
  }, [scheduleFingerprint]);

  useEffect(() => {
    if (!isOpen || !editingReservation || !initialFormBaseline) return;
    if (isSeriesHydrating || prevSeriesHydratingRef.current) return;
    if (!hasConcurrentOccurrence) return;
    const hasLocalChanges = initialFormBaseline.schedule !== scheduleFingerprint ||
      !arePlainValuesEqual(initialFormBaseline.form, formData);
    if (hasLocalChanges) setSeriesConcurrencyDetected(true);
  }, [isOpen, editingReservation, initialFormBaseline, isSeriesHydrating, hasConcurrentOccurrence, scheduleFingerprint, formData]);
  useEffect(() => {
    if (!isOpen || initializationRevision === 0) return;
    setInitialFormBaseline({
      form: structuredClone(formData),
      schedule: scheduleFingerprint,
      history: editingReservation ? allReservations.filter(r => belongsToSeries(r, editingReservation)) : [],
    });
    if (suggestedSlot && editingReservation && !isDuplicating && appliedSuggestion.current !== suggestedSlot) {
      appliedSuggestion.current = suggestedSlot;
      const { fecha, espacio, horaInicio, horaFin } = suggestedSlot;
      setFormData(previous => ({
        ...previous, fecha, espacio, horaInicio, horaFin,
        terminaDiaSiguiente: horaFin < horaInicio,
      }));
      setUpdateScope('single');
      setCurrentCalendarMonth(parseISO(fecha));
    }
  }, [initializationRevision]);

  // Feriados en Chile & Clave de autorización CCD
  const [holidayApprovalRequested, setHolidayApprovalRequested] = useState(() => !suppliedEditingReservation && initialHolidayApprovalRequested
  );
  const [includeHolidaysInSeries, setIncludeHolidaysInSeries] = useState<boolean>(false);

  // Invalidate holiday authorization if the target date or date pattern changes after initialization
  const prevHolidayDateRef = useRef<string>(formData.fecha || '');
  const prevHolidaySpecificRef = useRef<string>(specificDates.join(','));
  const prevHolidayPatternRef = useRef<string>(`${recurrenceStartDate}_${recurrenceEndDate}_${selectedDays.join(',')}`);
  const lastHolidayInitRevisionRef = useRef<number>(initializationRevision);

  useEffect(() => {
    const currentDate = formData.fecha || '';
    const currentSpecific = specificDates.join(',');
    const currentPattern = `${recurrenceStartDate}_${recurrenceEndDate}_${selectedDays.join(',')}`;

    if (lastHolidayInitRevisionRef.current !== initializationRevision) {
      lastHolidayInitRevisionRef.current = initializationRevision;
      prevHolidayDateRef.current = currentDate;
      prevHolidaySpecificRef.current = currentSpecific;
      prevHolidayPatternRef.current = currentPattern;
      return;
    }

    const changed =
      prevHolidayDateRef.current !== currentDate ||
      prevHolidaySpecificRef.current !== currentSpecific ||
      prevHolidayPatternRef.current !== currentPattern;

    if (changed) {
      prevHolidayDateRef.current = currentDate;
      prevHolidaySpecificRef.current = currentSpecific;
      prevHolidayPatternRef.current = currentPattern;
      setHolidayApprovalRequested(false);
    }
  }, [formData.fecha, specificDates, recurrenceStartDate, recurrenceEndDate, selectedDays, initializationRevision]);
  const [extendedAuthKey, setExtendedAuthKey] = useState<string>('');

  // Carta de Compromiso Modal State & Ticket Switch
  const [showCommitmentLetterModal, setShowCommitmentLetterModal] = useState<boolean>(false);
  const [descargarCartaAlCrear, setDescargarCartaAlCrear] = useState<boolean>(true);

  // Local Autosave Hook: saves state to localStorage during editing and recovers progress on reload
  const handleRestoreDraft = useCallback((draft: AutosavedReservationDraft) => {
    if (draft.formData) {
      setFormData((prev) => ({
        ...prev,
        ...draft.formData
      }));
    }
    if (draft.bookingMode) setBookingMode(draft.bookingMode);
    if (draft.specificDates && draft.specificDates.length > 0) setSpecificDates(draft.specificDates);
    if (draft.selectedDays && draft.selectedDays.length > 0) setSelectedDays(draft.selectedDays);
    if (draft.recurrenceStartDate) setRecurrenceStartDate(draft.recurrenceStartDate);
    if (draft.recurrenceEndDate) setRecurrenceEndDate(draft.recurrenceEndDate);
    if (draft.useCustomSchedulesPerDate !== undefined) setUseCustomSchedulesPerDate(draft.useCustomSchedulesPerDate);
    if (draft.dateSchedules) setDateSchedules(draft.dateSchedules);
    if (draft.useCustomSchedulesPerDay !== undefined) setUseCustomSchedulesPerDay(draft.useCustomSchedulesPerDay);
    if (draft.daySchedules) setDaySchedules(draft.daySchedules);
    if (draft.enableSingleSecondSpace !== undefined) setEnableSingleSecondSpace(draft.enableSingleSecondSpace);
    if (draft.singleSecondSpace) setSingleSecondSpace(draft.singleSecondSpace);
    if (draft.singleSecondStartTime) setSingleSecondStartTime(draft.singleSecondStartTime);
    if (draft.singleSecondEndTime) setSingleSecondEndTime(draft.singleSecondEndTime);
    setAdditionalSpaces(draft.additionalSpaces || []);
    if (draft.descargarCartaAlCrear !== undefined) setDescargarCartaAlCrear(draft.descargarCartaAlCrear);

    if (draft.settings) {
      prevHolidayDateRef.current = draft.formData.fecha || '';
      prevHolidaySpecificRef.current = (draft.specificDates || []).join(',');
      prevHolidayPatternRef.current = `${draft.recurrenceStartDate}_${draft.recurrenceEndDate}_${draft.selectedDays.join(',')}`;
      setHolidayApprovalRequested(false);
      setExtendedAuthKey(draft.settings.extendedAuthKey);
      setIncludeHolidaysInSeries(draft.settings.includeHolidaysInSeries);
      setGenerateFullSeries(draft.settings.generateFullSeries);
    }
    if (draft.editScope) {
      setUpdateScope(draft.editScope.updateScope);
      setRangeStartDate(draft.editScope.rangeStartDate);
      setRangeEndDate(draft.editScope.rangeEndDate);
      setSelectedOccurrenceIds(new Set(draft.editScope.selectedOccurrenceIds));
    }
    showFormFeedback('✓ Progreso recuperado exitosamente desde el borrador guardado automáticamente.', 'success');
  }, []);

  const {
    hasDraft,
    hasUnsavedChanges,
    draftData,
    draftTimeAgo,
    isSaving: isAutosaving,
    lastSavedAt: autosaveLastSavedAt,
    restoreDraft,
    discardDraft,
    clearDraft
  } = useReservationAutosave({
    editScope: useMemo(()=>({updateScope,rangeStartDate,rangeEndDate,selectedOccurrenceIds:[...selectedOccurrenceIds]}),[updateScope,rangeStartDate,rangeEndDate,selectedOccurrenceIds]),
    settings: useMemo(()=>({holidayApprovalRequested,extendedAuthKey,includeHolidaysInSeries,generateFullSeries}),[holidayApprovalRequested,extendedAuthKey,includeHolidaysInSeries,generateFullSeries]),
    isOpen: isOpen && !replacementSource,
    editingReservation,
    isDuplicating,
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
    onRestore: handleRestoreDraft
  });

  // Series identification and recurrence analysis hook
  const {
    isEditingRecurring,
    isEditingSingleOccurrence,
    seriesReservations,
    seriesCount,
    affectedReservations,
    rawPatternDates,
    patternHolidayAnalysis,
    responsibleHistoryAlert,
    specificHolidayAnalysis,
    isHolidayAuthorized,
    generatedDates,
    singleDateHolidayInfo,
    singleDateHalfDayInfo,
    excludeReservationIds: seriesExcludeReservationIds,
    excludeSeriesId
  } = useReservationSeriesState({
    editingReservation,
    isDuplicating,
    allReservations,
    updateScope,
    rangeStartDate,
    rangeEndDate,
    selectedOccurrenceIds,
    bookingMode,
    recurrenceStartDate,
    recurrenceEndDate,
    selectedDays,
    specificDates,
    formData,
    includeHolidaysInSeries,
    holidayApprovalRequested,
    ratings
  });
  const excludeReservationIds = replacementSource ? [replacementSource.id] : seriesExcludeReservationIds;

  // Initialize before paint so the first keystroke cannot be overwritten on open.
  useLayoutEffect(() => {
    if (!isOpen) {
      initializedFormKey.current = null;
      appliedSuggestion.current = undefined;
      prevSeriesHydratingRef.current = Boolean(isSeriesHydrating);
      pendingHydratedScheduleSyncRef.current = false;
      return;
    }
    const key = JSON.stringify([editingReservation?.id || replacementSource?.id || 'new', isDuplicating, initialDate, initialSpace, initialStartTime, initialEndTime, initialHolidayApprovalRequested || '']);
    if (initializedFormKey.current === key) return;
    initializedFormKey.current = key;
    prevSeriesHydratingRef.current = Boolean(isSeriesHydrating);
    pendingHydratedScheduleSyncRef.current = false;
    setSeriesConcurrencyDetected(false);
    setInitialFormBaseline(null);
    setAdditionalSpaces([]);
    setInitializationRevision(revision => revision + 1);

    if (editingReservation) {
      setIsEditingLoading(true);
      const isCopy = Boolean(isDuplicating);
      const isMultiSpace = isSingleDayMultiSpaceReservation(editingReservation);
      const clonedEquip = editingReservation.equipamientoSolicitado
        ? JSON.parse(JSON.stringify(editingReservation.equipamientoSolicitado))
        : [];

      const copyDesc = isCopy
        ? (editingReservation.descripcion
            ? (editingReservation.descripcion.includes('(Copia)') ? editingReservation.descripcion : `${editingReservation.descripcion} (Copia)`)
            : `${editingReservation.tipoActividad || 'Reserva'} (Copia)`)
        : (editingReservation.descripcion || '');

      const sMinInit = timeToMinutes(editingReservation.horaInicio);
      const eMinInit = timeToMinutes(editingReservation.horaFin);
      const isNaturallyOvernight = sMinInit >= 18 * 60 && eMinInit <= sMinInit && eMinInit > 0;
      const isClearlyNormalDaytime = sMinInit >= 8 * 60 + 30 && eMinInit <= 22 * 60 && eMinInit > sMinInit;
      const initialMidnight = Boolean(
        isNaturallyOvernight ||
        (editingReservation.terminaDiaSiguiente && !isClearlyNormalDaytime)
      );

      setFormData({
        ...editingReservation,
        id: isCopy
          ? generateSecureId('RSV')
          : editingReservation.id,
        descripcion: copyDesc,
        realizada: isCopy ? 'No' : (editingReservation.realizada || 'No'),
        actividadRecurrente: isCopy || isMultiSpace ? 'No' : (editingReservation.actividadRecurrente || 'No'),
        serieRecurrente: isCopy || isMultiSpace ? undefined : editingReservation.serieRecurrente,
        recurrenteId: isCopy || isMultiSpace ? undefined : editingReservation.recurrenteId,
        indiceEnSerie: isCopy ? undefined : editingReservation.indiceEnSerie,
        totalEnSerie: isCopy ? undefined : editingReservation.totalEnSerie,
        terminaDiaSiguiente: initialMidnight,
        horarioExtendidoAutorizado: isCopy ? false : Boolean(editingReservation.horarioExtendidoAutorizado),
        claveAutorizacion: '',
        autorizadoPor: editingReservation.autorizadoPor || '',
        equipamientoSolicitado: clonedEquip
      });
      // Inicia bloqueado por defecto para requerir clave de autorización en horario extendido
      setExtendedAuthKey('');
      const isRecurringSeries = !isCopy && !isMultiSpace && Boolean(
        editingReservation.actividadRecurrente === 'Sí' ||
        Boolean(editingReservation.serieRecurrente || editingReservation.recurrenteId)
      );
      setGenerateFullSeries(isCopy ? true : isRecurringSeries);
      setAllowConflictOverride(false);
      setAllowBirthdayLimitOverride(false);
      setUpdateScope(isRecurringSeries && editingReservation.fecha >= getChileLocalDateString() ? 'series' : 'single');
      setRangeStartDate(editingReservation.fecha || format(new Date(), 'yyyy-MM-dd'));
      setRangeEndDate(editingReservation.fecha || format(new Date(), 'yyyy-MM-dd'));
      setSelectedOccurrenceIds(new Set([editingReservation.id]));

      if (isCopy || isMultiSpace) {
        setBookingMode('single');
      } else if (editingReservation.tipoRecurrencia === 'especificas') {
        setBookingMode('specific');
      } else if (editingReservation.actividadRecurrente === 'Sí') {
        setBookingMode('pattern');
      } else {
        setBookingMode('single');
      }

      setEnableSingleSecondSpace(false);

      setDescargarCartaAlCrear(editingReservation.descargarCartaAlCrear ?? false);

      if (editingReservation.fecha) {
        setSpecificDates([editingReservation.fecha]);
        try {
          setCurrentCalendarMonth(parseISO(editingReservation.fecha));
        } catch (e) {}
      }

      // Check if editing a series: load full series context and per-day / per-date schedules
      const sId = !isCopy && !isMultiSpace && (editingReservation.serieRecurrente || editingReservation.recurrenteId);
      if (sId && allReservations) {
        const matches = allReservations.filter((r) => (r.serieRecurrente === sId || r.recurrenteId === sId) &&
          r.fecha >= getSeriesEditStartDate('series', editingReservation.fecha) && !r.reemplazadaPorReservaId && !['cancelada', 'eliminada', 'rechazada'].includes(r.estado || ''));
        if (matches.length > 0) {
          const sortedMatches = [...matches].sort((a, b) => {
            if (a.fecha !== b.fecha) return a.fecha.localeCompare(b.fecha);
            return a.horaInicio.localeCompare(b.horaInicio);
          });
          const dates = [...new Set(sortedMatches.map((r) => r.fecha))];
          setSpecificDates(dates);
          setRecurrenceStartDate(dates[0]);
          const lastMatchedDate = dates[dates.length - 1];
          const initialEndDate =
            editingReservation.fechaFinRecurrencia && editingReservation.fechaFinRecurrencia > lastMatchedDate
              ? editingReservation.fechaFinRecurrencia
              : lastMatchedDate;
          setRecurrenceEndDate(initialEndDate);

          const schedules = schedulesFromReservations(sortedMatches);
          const foundDays = new Set(sortedMatches.map(m => getDayOfWeekFromDateString(m.fecha)));
          const hasDifferentSchedules = Object.values(schedules.dates).some(slot => slot.hasSecondSlot ||
            slot.horaInicio !== editingReservation.horaInicio || slot.horaFin !== editingReservation.horaFin || slot.espacio !== editingReservation.espacio);
          setDaySchedules(schedules.days);
          setDateSchedules(schedules.dates);
          setUseCustomSchedulesPerDay(hasDifferentSchedules);
          setUseCustomSchedulesPerDate(hasDifferentSchedules);
          if (schedules.variableDates) setBookingMode('specific');
          if (foundDays.size > 0) {
            setSelectedDays(Array.from(foundDays).sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b)));
          }
        }
      } else {
        if (editingReservation.fechaInicioRecurrencia) {
          setRecurrenceStartDate(isCopy ? editingReservation.fechaInicioRecurrencia : getSeriesEditStartDate('series', editingReservation.fecha));
        } else if (editingReservation.fecha) {
          setRecurrenceStartDate(editingReservation.fecha);
        }
        if (editingReservation.fechaFinRecurrencia) {
          setRecurrenceEndDate(editingReservation.fechaFinRecurrencia);
        }
        if (editingReservation.diasSemana) {
          const raw = editingReservation.diasSemana.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
          const daysFound: number[] = [];
          WEEKDAYS.forEach((w) => {
            if (raw.includes(w.key) || raw.includes(w.key.slice(0, 3)) || raw.includes(String(w.dayNum))) {
              daysFound.push(w.dayNum);
            }
          });
          if (daysFound.length > 0) {
            setSelectedDays(daysFound);
          }
        }
      }
      setIsEditingLoading(false);
    } else {
      const defAct = effectiveActivityNames[0] || 'TALLER CCD';
      const defLoan = availableLoanTypes[0]?.name || 'TALLER FORMATIVO CCD';
      let defaultSpace = initialSpace || availableSpaces[0]?.name || '';

      const initD = initialDate || format(new Date(), 'yyyy-MM-dd');
      let initDayNum = 1;
      try {
        initDayNum = parseISO(initD).getDay();
        setCurrentCalendarMonth(parseISO(initD));
      } catch (e) {
        initDayNum = 1;
      }

      const safeInitStartTime = replacementSource?.horaInicio || getSafeEarlyStartTime(initialStartTime);
      const safeInitEndTime = replacementSource?.horaFin || getSafeEarlyEndTime(initialStartTime, initialEndTime);

      // If opening fresh without a pre-chosen space, pick the first non-conflicting space if possible
      if (!initialSpace && availableSpaces.length > 1) {
        const testSlot = {
          fecha: initD,
          horaInicio: safeInitStartTime,
          horaFin: safeInitEndTime,
          espacio: defaultSpace
        };
        if (checkSingleConflict(testSlot, allReservations).length > 0) {
          const freeSpace = availableSpaces.find((sp) =>
            checkSingleConflict({ ...testSlot, espacio: sp.name }, allReservations).length === 0
          );
          if (freeSpace) {
            defaultSpace = freeSpace.name;
          }
        }
      }

      setFormData({
        id: replacementSource ? replacementId.current : generateSecureId('RSV'),
        fecha: initD,
        horaInicio: safeInitStartTime,
        horaFin: safeInitEndTime,
        espacio: defaultSpace,
        responsable: initialResponsable || '',
        telefonoContacto: initialPhone || '',
        emailContacto: initialEmail || '',
        tipoActividad: defAct,
        tipoPrestamo: defLoan,
        descripcion: '',
        actividadRecurrente: 'No',
        diasSemana: 'lunes,miercoles',
        fechaInicioRecurrencia: initD,
        fechaFinRecurrencia: format(addMonths(new Date(), 3), 'yyyy-MM-dd'),
        cantidadParticipantes: 15,
        realizada: 'No',
        importante: 'No',
        comentarios: '',
        rut: initialRut || '',
        domicilio: '',
        terminaDiaSiguiente: Boolean(replacementSource?.terminaDiaSiguiente),
        horarioExtendidoAutorizado: false,
        claveAutorizacion: '',
        autorizadoPor: '',
        requiereCartaCompromiso: isCommitmentLetterEligible(defAct, defLoan),
        equipamientoSolicitado: []
      });
      const initRecurrenceEnd = format(addMonths(new Date(), 3), 'yyyy-MM-dd');
      setBookingMode('single');
      setSpecificDates([initD]);
      setDateInputToAdd('');
      setRecurrenceStartDate(initD);
      setRecurrenceEndDate(initRecurrenceEnd);
      setSelectedDays([initDayNum]);
      setGenerateFullSeries(true);
      setAllowConflictOverride(false);
      setAllowBirthdayLimitOverride(false);
      setShowConflictDialog(false);
      setExtendedAuthKey('');
      setHolidayApprovalRequested(initialHolidayApprovalRequested);
      setEnableSingleSecondSpace(false);
      const defaultSecondSpace = availableSpaces.find((s) => s.name !== defaultSpace)?.name || availableSpaces[1]?.name || availableSpaces[0]?.name;
      setSingleSecondSpace(defaultSecondSpace);
      setSingleSecondStartTime(safeInitEndTime);
      setSingleSecondEndTime(formatMinutesToTime(Math.min(1439, timeToMinutes(safeInitEndTime) + 60)));
      setUseCustomSchedulesPerDay(false);
      setUseCustomSchedulesPerDate(false);
      const defaultDaySlot = { horaInicio: safeInitStartTime, horaFin: safeInitEndTime, espacio: defaultSpace, hasSecondSlot: false, secondHoraInicio: safeInitEndTime, secondHoraFin: formatMinutesToTime(Math.min(1439, timeToMinutes(safeInitEndTime) + 60)), secondEspacio: defaultSecondSpace };
      setDaySchedules(Object.fromEntries([1, 2, 3, 4, 5, 6, 0].map(d => [d, { ...defaultDaySlot }])));
    }
  }, [editingReservation, isDuplicating, initialDate, initialSpace, initialStartTime, initialEndTime, initialHolidayApprovalRequested, isOpen, availableSpaces, availableLoanTypes, availableActivityTypes]);

  // Re-hydrate series dates/schedules if prepareReservationEditor asynchronously fetched remote series rows
  const hydratedSeriesCountRef = useRef<number>(0);
  const latestFormDataRef = useRef(formData);
  latestFormDataRef.current = formData;
  const latestScheduleFingerprintRef = useRef(scheduleFingerprint);
  latestScheduleFingerprintRef.current = scheduleFingerprint;
  useEffect(() => {
    if (!isOpen || !editingReservation || isDuplicating || isSingleDayMultiSpaceReservation(editingReservation)) {
      hydratedSeriesCountRef.current = 0;
      prevSeriesHydratingRef.current = Boolean(isSeriesHydrating);
      return;
    }
    const sId = editingReservation.serieRecurrente || editingReservation.recurrenteId;
    if (!sId || !allReservations) {
      prevSeriesHydratingRef.current = Boolean(isSeriesHydrating);
      return;
    }
    const matches = allReservations.filter(
      (r) =>
        (r.serieRecurrente === sId || r.recurrenteId === sId) &&
        r.fecha >= getSeriesEditStartDate('series', editingReservation.fecha) &&
        !r.reemplazadaPorReservaId &&
        !['cancelada', 'eliminada', 'rechazada'].includes(r.estado || ''),
    );

    const isHydratingOrFinishing = Boolean(isSeriesHydrating || prevSeriesHydratingRef.current);
    if (isHydratingOrFinishing) {
      const wasTransitioningToReady = prevSeriesHydratingRef.current && !isSeriesHydrating;
      const grewDuringHydration = matches.length > hydratedSeriesCountRef.current;
      hydratedSeriesCountRef.current = matches.length;
      const hasLocalScheduleChanges = Boolean(
        initialFormBaseline && initialFormBaseline.schedule !== latestScheduleFingerprintRef.current
      );

      if (!hasLocalScheduleChanges && matches.length > 0 && (grewDuringHydration || wasTransitioningToReady)) {
        const sortedMatches = [...matches].sort((a, b) =>
          a.fecha !== b.fecha ? a.fecha.localeCompare(b.fecha) : a.horaInicio.localeCompare(b.horaInicio),
        );
        const dates = [...new Set(sortedMatches.map((r) => r.fecha))];
        setSpecificDates(dates);
        setRecurrenceStartDate(dates[0]);
        const lastMatchedDate = dates[dates.length - 1];
        const nextEndDate =
          editingReservation.fechaFinRecurrencia && editingReservation.fechaFinRecurrencia > lastMatchedDate
            ? editingReservation.fechaFinRecurrencia
            : lastMatchedDate;
        setRecurrenceEndDate(nextEndDate);

        const schedules = schedulesFromReservations(sortedMatches);
        const foundDays = new Set(sortedMatches.map((m) => getDayOfWeekFromDateString(m.fecha)));
        const hasDifferentSchedules = Object.values(schedules.dates).some(
          (slot) =>
            slot.hasSecondSlot ||
            slot.horaInicio !== editingReservation.horaInicio ||
            slot.horaFin !== editingReservation.horaFin ||
            slot.espacio !== editingReservation.espacio,
        );
        setDaySchedules(schedules.days);
        setDateSchedules(schedules.dates);
        setUseCustomSchedulesPerDay(hasDifferentSchedules);
        setUseCustomSchedulesPerDate(hasDifferentSchedules);
        if (schedules.variableDates) setBookingMode('specific');
        if (foundDays.size > 0) {
          setSelectedDays(Array.from(foundDays).sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b)));
        }
        pendingHydratedScheduleSyncRef.current = true;
      }

      if (wasTransitioningToReady || grewDuringHydration) {
        const hydratedHistory = allReservations.filter((row) => belongsToSeries(row, editingReservation));
        setInitialFormBaseline((previous) => (previous ? { ...previous, history: hydratedHistory } : previous));
      }
      prevSeriesHydratingRef.current = Boolean(isSeriesHydrating);
      return;
    }

    if (matches.length <= hydratedSeriesCountRef.current) {
      if (hydratedSeriesCountRef.current === 0) hydratedSeriesCountRef.current = matches.length;
      return;
    }
    const prevCount = hydratedSeriesCountRef.current;
    hydratedSeriesCountRef.current = matches.length;
    if (prevCount === 0) return;
    const hasLocalChanges = Boolean(initialFormBaseline &&
      (initialFormBaseline.schedule !== latestScheduleFingerprintRef.current ||
        !arePlainValuesEqual(initialFormBaseline.form, latestFormDataRef.current)));
    if (hasLocalChanges) {
      setSeriesConcurrencyDetected(true);
      return;
    }

    const sortedMatches = [...matches].sort((a, b) =>
      a.fecha !== b.fecha ? a.fecha.localeCompare(b.fecha) : a.horaInicio.localeCompare(b.horaInicio),
    );
    const dates = [...new Set(sortedMatches.map((r) => r.fecha))];
    setSpecificDates(dates);
    setRecurrenceStartDate(dates[0]);
    const lastMatchedDate = dates[dates.length - 1];
    const nextEndDate =
      editingReservation.fechaFinRecurrencia && editingReservation.fechaFinRecurrencia > lastMatchedDate
        ? editingReservation.fechaFinRecurrencia
        : lastMatchedDate;
    setRecurrenceEndDate(nextEndDate);

    const schedules = schedulesFromReservations(sortedMatches);
    const foundDays = new Set(sortedMatches.map((m) => getDayOfWeekFromDateString(m.fecha)));
    const hasDifferentSchedules = Object.values(schedules.dates).some(
      (slot) =>
        slot.hasSecondSlot ||
        slot.horaInicio !== editingReservation.horaInicio ||
        slot.horaFin !== editingReservation.horaFin ||
        slot.espacio !== editingReservation.espacio,
    );
    setDaySchedules(schedules.days);
    setDateSchedules(schedules.dates);
    setUseCustomSchedulesPerDay(hasDifferentSchedules);
    setUseCustomSchedulesPerDate(hasDifferentSchedules);
    if (schedules.variableDates) setBookingMode('specific');
    if (foundDays.size > 0) {
      setSelectedDays(Array.from(foundDays).sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b)));
    }
    if (suggestedSlot && appliedSuggestion.current === suggestedSlot) {
      setInitialFormBaseline(previous => previous && {
        ...previous,
        history: allReservations.filter(row => belongsToSeries(row, editingReservation)),
      });
    } else {
      setInitialFormBaseline(null);
      setInitializationRevision((rev) => rev + 1);
    }
  }, [isOpen, editingReservation, isDuplicating, isSeriesHydrating, allReservations, suggestedSlot, initialFormBaseline]);

  // Synchronize start date if primary date changes
  const handlePrimaryDateChange = (newDate: string) => {
    setFormData((prev) => ({ ...prev, fecha: newDate }));
    if (!editingReservation || isDuplicating) {
      setRecurrenceStartDate(newDate);
      if (!newDate) return;
      if (isDuplicating && bookingMode === 'single') {
        setSpecificDates([newDate]);
      } else if (bookingMode !== 'pattern' && !specificDates.includes(newDate)) {
        setSpecificDates((prev) => Array.from(new Set([newDate, ...prev])).sort());
      }
      try {
        const parsed = parseISO(newDate);
        setCurrentCalendarMonth(parsed);
        const dayNum = parsed.getDay();
        if (!isDuplicating && bookingMode === 'single' && !selectedDays.includes(dayNum)) {
          setSelectedDays((prev) => Array.from(new Set([...prev, dayNum])));
        }
      } catch (e) {
        // ignore
      }
    } else if (newDate && (bookingMode === 'single' || updateScope === 'single')) {
      setSpecificDates([newDate]);
      try {
        setCurrentCalendarMonth(parseISO(newDate));
      } catch (e) {
        // ignore
      }
    }
  };

  const handleRecurrenceEndDateChange = (val: string) => {
    setRecurrenceEndDate(val);
    if (editingReservation && !isDuplicating && isEditingRecurring && updateScope === 'single') {
      setUpdateScope('series');
    }
  };

  const handleBookingModeChange = (mode: 'single' | 'specific' | 'pattern') => {
    setBookingMode(mode);
    if (editingReservation && !isDuplicating && isEditingRecurring && updateScope === 'single' && mode !== 'single') {
      setUpdateScope('series');
    }
  };

  // Specific dates handlers
  const handleAddSpecificDate = (dateStr: string) => {
    if (!dateStr) return;
    if (editingReservation && !isDuplicating && isEditingRecurring && updateScope === 'single') {
      setUpdateScope('series');
    }
    setSpecificDates((prev) => {
      if (prev.includes(dateStr)) return prev;
      return [...prev, dateStr].sort();
    });
    // Set first date as primary if empty
    if (!formData.fecha) {
      setFormData((prev) => ({ ...prev, fecha: dateStr }));
    }
  };

  const handleRemoveSpecificDate = (dateStr: string) => {
    if (editingReservation && !isDuplicating && isEditingRecurring && updateScope === 'single') {
      setUpdateScope('series');
    }
    setSpecificDates((prev) => {
      const filtered = prev.filter((d) => d !== dateStr);
      if (filtered.length > 0 && formData.fecha === dateStr) {
        setFormData((p) => ({ ...p, fecha: filtered[0] }));
      }
      return filtered;
    });
  };

  const handleToggleSpecificDate = (dateStr: string) => {
    if (specificDates.includes(dateStr)) {
      handleRemoveSpecificDate(dateStr);
    } else {
      handleAddSpecificDate(dateStr);
    }
  };

  const handleAddRelativeDays = (daysToAdd: number) => {
    try {
      const baseStr = specificDates.length > 0 ? specificDates[specificDates.length - 1] : (formData.fecha || getChileLocalDateString());
      const nextDate = format(addDays(parseISO(baseStr), daysToAdd), 'yyyy-MM-dd');
      handleAddSpecificDate(nextDate);
      setCurrentCalendarMonth(parseISO(nextDate));
    } catch (e) {
      // ignore
    }
  };

  // Day toggler for pattern recurrence
  const toggleDay = (dayNum: number) => {
    if (editingReservation && !isDuplicating && isEditingRecurring && updateScope === 'single') {
      setUpdateScope('series');
    }
    setSelectedDays((prev) => {
      if (prev.includes(dayNum)) {
        if (prev.length === 1) return prev; // Keep at least one day
        return prev.filter((d) => d !== dayNum);
      } else {
        return [...prev, dayNum].sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));
      }
    });
    setDaySchedules((prev) => {
      if (!prev[dayNum] || !prev[dayNum].espacio) {
        return {
          ...prev,
          [dayNum]: {
            horaInicio: prev[dayNum]?.horaInicio || formData.horaInicio || '10:00',
            horaFin: prev[dayNum]?.horaFin || formData.horaFin || '11:00',
            espacio: prev[dayNum]?.espacio || formData.espacio || 'TATAMI'
          }
        };
      }
      return prev;
    });
  };

  const isEditingExisting = Boolean(editingReservation && !isDuplicating);
  const canModifyReservation = currentUser ? userCanEditReservations(currentUser) : true;
  const canDeleteReservation = currentUser ? userCanDeleteReservations(currentUser) : true;

  // Conflict resolution and smart recommendations hook
  const {
    getDateSlotConflict,
    singleSecondSpaceConflicts,
    conflicts,
    mainDuration,
    quickFreeSlots,
    quickAltSpaces,
    handleShiftImmediatelyAfter,
    handleFindNextSlotForSecondSpace,
    handleSwitchSecondSpaceToAvailable,
    handleAutoFixDateSchedule,
    handleAutoFixAllDatesWithConflicts,
    handleFindNextAvailableSlot,
    handleApplyRecommendation,
    reservationsById,
    availabilityIndex,
    availability,
    reviewSlots: proposedReviewSlots,
    candidateConflictDates
  } = useReservationConflictResolution({
    scheduleChanged: !initialFormBaseline || initialFormBaseline.schedule !== scheduleFingerprint,
    rangeStartDate,
    rangeEndDate,
    conflictReviewFrom: isEditingRecurring ? getSeriesEditStartDate(updateScope, editingReservation!.fecha, editToday) : undefined,
    formData,
    allReservations,
    confirmedAgendaRange: isOpen ? confirmedAgendaRange : undefined,
    excludeReservationIds,
    excludeSeriesId,
    availableSpaces,
    enableSingleSecondSpace,
    singleSecondSpace,
    singleSecondStartTime,
    singleSecondEndTime,
    additionalSpaces,
    bookingMode,
    isEditingSingleOccurrence,
    editingReservation,
    isDuplicating,
    isEditingRecurring,
    updateScope,
    affectedReservations,
    useCustomSchedulesPerDate,
    dateSchedules,
    specificDates,
    useCustomSchedulesPerDay,
    daySchedules,
    generatedDates,
    showFormFeedback,
    setFormData,
    setSingleSecondStartTime,
    setSingleSecondEndTime,
    setSingleSecondSpace,
    setDateSchedules
  });
  const availabilityReady = availability.isReady && areSpaceBlocksReady && !hasSpaceBlocksReadError;
  const availabilityHasError = availability.hasError || hasSpaceBlocksReadError;
  const availabilityMessage = availabilityHasError
    ? 'No se pudo confirmar la disponibilidad para las fechas propuestas.'
    : 'Confirmando disponibilidad para las fechas propuestas…';
  const skipOccupiedDates = isEditingRecurring && !isDuplicating && updateScope !== 'single';
  const recurringAvailability = useMemo(() => skipOccupiedDates && availabilityReady
    ? availableRecurringEditSlots(proposedReviewSlots, availability.reservations, excludeReservationIds, spaceBlocks, reservationsById)
    : { slots: proposedReviewSlots, omittedDates: [] as string[] },
  [skipOccupiedDates, availabilityReady, proposedReviewSlots, availability.reservations, excludeReservationIds, spaceBlocks, reservationsById]);
  const reviewSlots = recurringAvailability.slots;
  const blockingConflicts = skipOccupiedDates ? [] : conflicts;
  const blockingConflictDates = skipOccupiedDates ? [] : candidateConflictDates;

  // Real-time validations and multi-step wizard state validation hook
  const {
    timeValidation,
    singleSecondTimeValidation,
    rutValidation,
    emailValidation,
    phoneValidation,
    loanScheduleCheck,
    isExtensionAuthorized,
    descriptionValidation,
    primarySpaceCapacityWarning,
    secondSpaceCapacityWarning,
    isFormSubmitDisabled,
    disabledSubmitReason,
    hasStep1Conflict,
    halfDayBlockedSlot,
    birthdayLimitViolations,
    hasBirthdayLimitBlock,
    potentialDuplicates,
    isStep1ActivityCompleted,
    isStep2DateTimeCompleted,
    isStep3ApplicantCompleted,
    isStep4ResourcesCompleted,
    validateStep1Activity,
    validateStep2DateTime,
    validateStep3Applicant,
    validateStep4Resources
  } = useReservationModalValidation({
    preserveExistingSchedule: isEditingRecurring && updateScope !== 'single' && Boolean(initialFormBaseline && initialFormBaseline.schedule === scheduleFingerprint),
    skipDuplicateCheck: isWizardMode && wizardStep === 1,
    availabilityIndex,
    reviewSlots,
    allReservations: availability.reservations,
    reservationsById,
    equipmentList: effectiveEquipment,
    allowBirthdayLimitOverride,
    isManagerUser,
    formData,
    enableSingleSecondSpace,
    singleSecondStartTime,
    singleSecondEndTime,
    singleSecondSpace,
    bookingMode,
    useCustomSchedulesPerDate,
    dateSchedules,
    specificDates,
    useCustomSchedulesPerDay,
    selectedDays,
    daySchedules,
    extendedAuthKey,
    availableSpaces,
    generateFullSeries,
    recurrenceStartDate,
    recurrenceEndDate,
    generatedDates,
    isSubmitting,
    editingReservation,
    conflicts: blockingConflicts,
    candidateConflictDates: blockingConflictDates,
    allowConflictOverride,
    singleDateHolidayInfo,
    isHolidayAuthorized: isHolidayAuthorized || Boolean(editingReservation && !isDuplicating && bookingMode === 'single' &&
      formData.fecha === editingReservation.fecha && isReservationActiveForAvailability(editingReservation)),
    specificHolidayAnalysis,
    includeHolidaysInSeries,
    patternHolidayAnalysis,
    showFormFeedback
  });

  const scrollToModalTop = () => {
    const modalBody = document.querySelector('#reservation-modal-form-body');
    if (modalBody) {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      modalBody.scrollTo({ top: 0, behavior: reduceMotion ? 'instant' : 'smooth' });
    }
  };

  const effectiveSeriesSlotsForLetter = useMemo((): CommitmentScheduleSlot[] | undefined => {
    const groupId = editingReservation?.serieRecurrente || editingReservation?.recurrenteId;
    if (!isDuplicating && isSingleDayMultiSpaceReservation(editingReservation) && groupId) {
      const siblings = allReservations.filter(row => (row.serieRecurrente || row.recurrenteId) === groupId);
      if (siblings.length) return siblings.map(row => {
        const slot = row.id === editingReservation?.id ? reviewSlots[0] || row : row;
        return { fecha: slot.fecha, horaInicio: slot.horaInicio, horaFin: slot.horaFin, espacio: slot.espacio };
      });
    }
    return reviewSlots.length ? reviewSlots.map(({ fecha, horaInicio, horaFin, espacio }) => ({ fecha, horaInicio, horaFin, espacio })) : undefined;
  }, [reviewSlots, editingReservation, isDuplicating, allReservations]);

  const effectiveFormDataForLetter = useMemo(() => {
    const baseSpace = formData.espacio || 'SALA 3';
    const hasSecond = Boolean(enableSingleSecondSpace && singleSecondSpace);
    const combinedSpace = hasSecond
      ? (baseSpace.trim().toUpperCase() === singleSecondSpace.trim().toUpperCase()
          ? baseSpace
          : `${baseSpace} / ${singleSecondSpace}`)
      : baseSpace;
    return {
      ...formData,
      espacio: combinedSpace,
      segundoEspacio: hasSecond ? singleSecondSpace : undefined,
      segundoHoraInicio: hasSecond ? singleSecondStartTime : undefined,
      segundoHoraFin: hasSecond ? singleSecondEndTime : undefined
    };
  }, [formData, enableSingleSecondSpace, singleSecondSpace, singleSecondStartTime, singleSecondEndTime]);

  const handleConfirmSaveFromConflictModal = (overrideAllowed: boolean, payload?: ConflictSavePayload) => {
    if (!availabilityReady) return;
    if (overrideAllowed) {
      setAllowConflictOverride(true);
    }
    setShowConflictDialog(false);
    executeSave(overrideAllowed || allowConflictOverride, payload);
  };

  const handleConvertToSpecificDates = (dates: string[], schedules: Record<string, CustomScheduleSlot>) => {
    setBookingMode('specific');
    setSpecificDates(dates);
    setUseCustomSchedulesPerDate(true);
    setDateSchedules(schedules);
  };

  const handleUpdateSecondSpace = (updates: { space?: string; startTime?: string; endTime?: string }) => {
    if (updates.space !== undefined) setSingleSecondSpace(updates.space);
    if (updates.startTime !== undefined) setSingleSecondStartTime(updates.startTime);
    if (updates.endTime !== undefined) setSingleSecondEndTime(updates.endTime);
  };

  // Modular save handler hook
  const editingCakes = isDuplicating ? [] : replacementSource ? [replacementSource] :
    editingReservation ? (isEditingRecurring && updateScope !== 'single' ? affectedReservations : [editingReservation]) : [];
  const activeCakeRows = activeCakesFilter(editingCakes);
  function activeCakesFilter(rows: Reservation[]) {
    return rows.filter(row => isReservationActiveForAvailability(row));
  }
  const previousCakes = activeCakeRows.reduce((sum, row) => sum + (row.cantidadTortas || 0), 0);
  const cakeSlots = isEditingSingleOccurrence || replacementSource || !reviewSlots.length
    ? [formData.fecha || ''] : reviewSlots.map(slot => slot.fecha);
  const datesAssignedOutsideScope = useMemo(() => {
    if (!municipal || !editingReservation || isDuplicating || !(editingReservation.serieRecurrente || editingReservation.recurrenteId)) {
      return new Set<string>();
    }
    const editedCakeIds = new Set(editingCakes.map(row => row.id));
    return new Set(
      allReservations
        .filter(row => row.cantidadTortas && !editedCakeIds.has(row.id) &&
          belongsToSeries(row, editingReservation) && isReservationActiveForAvailability(row))
        .map(row => row.fecha)
    );
  }, [municipal, editingReservation, isDuplicating, editingCakes, allReservations]);
  const cakeDates = municipal ? [...new Set(cakeSlots)].filter(date => isCakeDate(date) &&
    !datesAssignedOutsideScope.has(date)
  ).sort() : [];
  const cakeQuantityForDate = (date: string) => cakeOverrides[date] ??
    (replacementSource ? 0 : (cakeSlots.length === 1 && activeCakeRows.length === 1
      ? activeCakeRows[0].cantidadTortas
      : activeCakeRows.find(row => row.fecha === date && row.cantidadTortas)?.cantidadTortas)) ?? 0;
  const showResourcesStep = Boolean(
    resourcesRequested || wizardStep === 4 || cakeDates.length || previousCakes
    || formData.equipamientoSolicitado?.length || formData.cartaCompromisoAdjunta
    || formData.montaje || formData.comentarios?.trim() || formData.requiereCartaCompromiso
    || isCommitmentLetterEligible(formData.tipoActividad, formData.tipoPrestamo)
  );
  const requestedCakes = cakeDates.reduce((sum, date) => sum + cakeQuantityForDate(date), 0);
  const estimatedCakeStock = cakeStock === null ? null : cakeStock + previousCakes - requestedCakes;
  const { executeSave } = useReservationSaveHandler({
    cakeOverrides,
    draftMode,
    scheduleChanged: !initialFormBaseline || initialFormBaseline.schedule !== scheduleFingerprint,
    initialFormData: initialFormBaseline?.form,
    initialReservations: initialFormBaseline?.history,
    formData,
    setFormData,
    isSubmittingRef,
    isSubmitting,
    setIsSubmitting,
    isEditingExisting,
    canModifyReservation,
    currentUser,
    bookingMode,
    setBookingMode,
    specificDates,
    setSpecificDates,
    dateSchedules,
    setDateSchedules,
    useCustomSchedulesPerDate,
    setUseCustomSchedulesPerDate,
    singleSecondSpace,
    setSingleSecondSpace,
    singleSecondStartTime,
    setSingleSecondStartTime,
    singleSecondEndTime,
    additionalSpaces,
    setSingleSecondEndTime,
    enableSingleSecondSpace,
    isEditingSingleOccurrence,
    descriptionValidation,
    timeValidation,
    singleSecondTimeValidation,
    rutValidation,
    emailValidation,
    phoneValidation,
    loanScheduleCheck,
    isExtensionAuthorized,
    specificHolidayAnalysis,
    includeHolidaysInSeries,
    isHolidayAuthorized,
    patternHolidayAnalysis,
    generatedDates,
    recurrenceStartDate,
    recurrenceEndDate,
    rawPatternDates,
    singleDateHolidayInfo,
    selectedDays,
    useCustomSchedulesPerDay,
    daySchedules,
    spaceBlocks,
    availableSpaces,
    allReservations: availability.reservations,
    reservationsById,
    excludeReservationIds,
    excludeSeriesId,
    allowConflictOverride,
    setAllowConflictOverride,
    allowBirthdayLimitOverride,
    isManagerUser,
    setShowConflictDialog,
    generateFullSeries,
    editingReservation,
    isDuplicating,
    isEditingRecurring,
    updateScope,
    affectedReservations,
    rangeStartDate,
    rangeEndDate,
    descargarCartaAlCrear,
    effectiveSeriesSlotsForLetter,
    onSave: async (...args) => {
      if (replacementSource) {
        const batch = buildReplacementBatch(replacementSource, args[0], replacementId.current, formData.motivoReemplazo || '', formData.diasAvisoReemplazo);
        const blocks = findMaintenanceBlockConflicts([batch.updatedReservations[1]], spaceBlocks);
        if (blocks.length) throw new Error(formatBlockConflictMessage(blocks[0]));
        args = [batch.updatedReservations[1], false, undefined, false, batch, false];
      }
      const result = await onSave(...args);
      if (result === false && (municipal || previousCakes)) void refreshCakeStock();
      if (result !== false && (previousCakes || requestedCakes)) window.dispatchEvent(new Event(CAKE_STOCK_CHANGED));
      return result;
    },
    clearDraft: replacementSource ? () => {} : clearDraft,
    onClose,
    showFormFeedback
  });

  const focusFirstInvalidFieldForStep = useCallback((step: 1 | 2 | 3 | 4) => {
    if (typeof document === 'undefined') return;
    const focusFirst = (ids: string[], fallbackSelector?: string) => {
      const tryFocus = () => {
        for (const id of ids) {
          const el = document.getElementById(id);
          if (el && typeof el.focus === 'function') {
            el.focus();
            return true;
          }
        }
        if (fallbackSelector) {
          const el = document.querySelector<HTMLElement>(fallbackSelector);
          if (el && typeof el.focus === 'function') {
            el.focus();
            return true;
          }
        }
        return false;
      };
      if (!tryFocus() && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          tryFocus();
        });
      }
    };
    if (step === 1) {
      if (!formData.descripcion?.trim() || !descriptionValidation.isValid) {
        focusFirst(['input-reserva-descripcion']);
      } else if (!formData.tipoActividad) {
        focusFirst(['input-reserva-tipo']);
      }
      return;
    }
    if (step === 2) {
      const additionalSlotsToCheck = [
        ...(enableSingleSecondSpace
          ? [{ espacio: singleSecondSpace, horaInicio: singleSecondStartTime, horaFin: singleSecondEndTime }]
          : []),
        ...additionalSpaces,
      ];
      const invalidAdditionalIndex = additionalSlotsToCheck.findIndex(
        (slot) =>
          !slot.espacio ||
          !validateTimeRange(
            slot.horaInicio,
            slot.horaFin,
            Boolean(formData.terminaDiaSiguiente) && slot.horaFin <= slot.horaInicio
          ).isValid
      );
      const needsHolidayApproval =
        (bookingMode === 'single' && Boolean(singleDateHolidayInfo) && !isHolidayAuthorized) ||
        (Boolean(halfDayBlockedSlot) && !isHolidayAuthorized) ||
        (bookingMode === 'specific' && specificHolidayAnalysis.omittedHolidays.length > 0 && !isHolidayAuthorized) ||
        (bookingMode === 'pattern' && includeHolidaysInSeries && patternHolidayAnalysis.omittedHolidays.length > 0 && !isHolidayAuthorized);

      const primaryTimeInvalid = !validateTimeRange(
        formData.horaInicio || '',
        formData.horaFin || '',
        Boolean(formData.terminaDiaSiguiente)
      ).isValid;

      if (!formData.espacio) {
        focusFirst(['input-reserva-espacio']);
      } else if (bookingMode === 'single' && !formData.fecha) {
        focusFirst(['input-reserva-fecha']);
      } else if (primaryTimeInvalid) {
        focusFirst(['input-reserva-fin', 'input-reserva-inicio']);
      } else if (loanScheduleCheck.requiresAuthorization && !isExtensionAuthorized) {
        focusFirst(['approve-extended-hours', 'input-reserva-fin']);
      } else if (needsHolidayApproval) {
        focusFirst(['approve-holiday', 'approve-half-day', 'input-reserva-fecha']);
      } else if (invalidAdditionalIndex >= 0) {
        const tryFocusAdditional = () => {
          const section = document.getElementById('wizard-step-section-2');
          if (!section) return false;
          const endInputs = section.querySelectorAll<HTMLElement>('[id$="-end"]');
          const spaceSelects = section.querySelectorAll<HTMLElement>('[id$="-space"]');
          const slot = additionalSlotsToCheck[invalidAdditionalIndex];
          const target = !slot?.espacio
            ? spaceSelects[invalidAdditionalIndex]
            : endInputs[invalidAdditionalIndex];
          if (target && typeof target.focus === 'function') {
            target.focus();
            return true;
          }
          return false;
        };
        if (!tryFocusAdditional() && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => {
            if (!tryFocusAdditional()) focusFirst(['input-reserva-espacio']);
          });
        }
      } else if (!timeValidation.isValid) {
        focusFirst(['input-reserva-fin', 'input-reserva-inicio']);
      } else if (bookingMode === 'specific' && specificDates.length === 0) {
        focusFirst([], '#wizard-step-section-2 [role="textbox"]');
      } else if (bookingMode === 'pattern' && generatedDates.length === 0) {
        focusFirst(['input-hasta-que-fecha-se-repite'], '#wizard-step-section-2 [role="textbox"]');
      } else if (blockingConflicts.length > 0 || blockingConflictDates.length > 0) {
        focusFirst(['input-reserva-espacio', 'input-reserva-fecha', 'input-reserva-inicio']);
      }
      return;
    }
    if (step === 3) {
      if (!formData.responsable?.trim()) {
        focusFirst(['input-reserva-responsable']);
      } else if (formData.rut && !rutValidation.isValid) {
        focusFirst(['input-reserva-rut']);
      } else if (formData.emailContacto && !emailValidation.isValid) {
        focusFirst(['input-reserva-email']);
      } else if (formData.telefonoContacto && !phoneValidation.isValid) {
        focusFirst(['input-reserva-telefono']);
      }
      return;
    }
    if (step === 4) {
      focusFirst(['input-reserva-comentarios', 'btn-preview-commitment-letter']);
      scrollToModalTop();
    }
  }, [
    formData.descripcion,
    formData.tipoActividad,
    formData.espacio,
    formData.fecha,
    formData.horaInicio,
    formData.horaFin,
    formData.responsable,
    formData.rut,
    formData.emailContacto,
    formData.telefonoContacto,
    formData.terminaDiaSiguiente,
    bookingMode,
    descriptionValidation.isValid,
    timeValidation.isValid,
    loanScheduleCheck.requiresAuthorization,
    isExtensionAuthorized,
    singleDateHolidayInfo,
    isHolidayAuthorized,
    specificHolidayAnalysis.omittedHolidays.length,
    includeHolidaysInSeries,
    patternHolidayAnalysis.omittedHolidays.length,
    enableSingleSecondSpace,
    singleSecondSpace,
    singleSecondStartTime,
    singleSecondEndTime,
    additionalSpaces,
    specificDates.length,
    generatedDates.length,
    blockingConflicts.length,
    blockingConflictDates.length,
    rutValidation.isValid,
    emailValidation.isValid,
    phoneValidation.isValid,
  ]);

  const jumpToFullFormSection = useCallback((targetId: string) => {
    if (targetId === 'reservation-step-4-container') {
      setResourcesRequested(true);
    }
    const performJump = () => {
      const el = document.getElementById(targetId);
      if (!el) return;
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: reduceMotion ? 'instant' : 'smooth', block: 'start' });
      }
      if (typeof (el as HTMLElement).focus === 'function' && el.getAttribute('tabindex') !== null) {
        (el as HTMLElement).focus({ preventScroll: true });
      }
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(performJump);
    } else {
      performJump();
    }
  }, []);

  const validateStep1WithFocus = useCallback((showAlert = true) => {
    const valid = validateStep1Activity(showAlert);
    if (!valid && showAlert) focusFirstInvalidFieldForStep(1);
    return valid;
  }, [validateStep1Activity, focusFirstInvalidFieldForStep]);

  const validateStep2WithFocus = useCallback((showAlert = true) => {
    const valid = validateStep2DateTime(showAlert);
    if (!valid && showAlert) focusFirstInvalidFieldForStep(2);
    return valid;
  }, [validateStep2DateTime, focusFirstInvalidFieldForStep]);

  const validateStep3WithFocus = useCallback((showAlert = true) => {
    const valid = validateStep3Applicant(showAlert);
    if (!valid && showAlert) focusFirstInvalidFieldForStep(3);
    return valid;
  }, [validateStep3Applicant, focusFirstInvalidFieldForStep]);

  const validateStep4WithFocus = useCallback((showAlert = true) => {
    const valid = validateStep4Resources(showAlert);
    if (!valid && showAlert) focusFirstInvalidFieldForStep(4);
    return valid;
  }, [validateStep4Resources, focusFirstInvalidFieldForStep]);

  useEffect(() => {
    if (!wizardFocusPending.current) return;
    wizardFocusPending.current = false;
    document.getElementById('wizard-step-tab-' + wizardStep)?.focus({ preventScroll: true });
  }, [wizardStep]);

  const goToWizardStep = (step: 1 | 2 | 3 | 4 | 5) => {
    if (step !== wizardStep) wizardFocusPending.current = true;
    setWizardStep(step);
    scrollToModalTop();
  };

  const advanceWizard = () => {
    if (wizardStep === 2 && !availabilityReady) return;
    const validators = [validateStep1WithFocus, validateStep2WithFocus, validateStep3WithFocus, validateStep4WithFocus];
    if (!validators[wizardStep - 1]?.(true)) return;
    if (wizardStep === 3 && !showResourcesStep) {
      goToWizardStep(5);
    } else if (wizardStep < 5) {
      goToWizardStep(([2, 3, 4, 5] as const)[wizardStep - 1]);
    }
  };

  const isSeriesHydrationBlocking = Boolean(isSeriesHydrating && isEditingRecurring && updateScope !== 'single');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (seriesConcurrencyDetected || (concurrencyConflict && isEditingRecurring && updateScope !== 'single')) {
      showFormFeedback('La serie cambió en otra sesión. Cierra y vuelve a abrir la edición para revisar la versión actual antes de guardar.');
      return;
    }
    if (isWizardMode && wizardStep !== 5) {
      advanceWizard();
      return;
    }
    if (!availabilityReady || isSeriesHydrationBlocking) return;
    if (replacementSource) {
      if (!formData.motivoReemplazo?.trim()) {
        showFormFeedback('Indica el motivo del reemplazo.');
        return;
      }
      executeSave(false);
      return;
    }
    executeSave(allowConflictOverride);
  };

  const handleDeleteFromModal = () => {
    if (!editingReservation) return;

    if (onRequestDelete) {
      onRequestDelete(editingReservation);
      return;
    }

    if (!canDeleteReservation) {
      showFormFeedback('Permiso denegado: Solo usuarios con perfil Administrador o Coordinador están autorizados para eliminar reservas directamente.');
      return;
    }

    if (onDelete) {
      if (
        editingReservation.actividadRecurrente === 'Sí' &&
        (editingReservation.recurrenteId || editingReservation.serieRecurrente)
      ) {
        setDeleteConfirmModal({
          isOpen: true,
          title: 'Eliminar Reserva Recurrente',
          message: (
            <div className="space-y-2">
              <p className="font-semibold text-slate-800">Esta reserva forma parte de una serie periódica recurrente.</p>
              <p className="text-slate-600 text-xs">
                Puedes eliminar toda la serie recurrente completa o eliminar únicamente esta fecha individual del calendario.
              </p>
            </div>
          ),
          confirmLabel: 'Eliminar Toda la Serie',
          secondaryAction: {
            label: 'Solo esta fecha',
            className: 'bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 font-semibold',
            onClick: async () => {
              await onDelete(editingReservation.id, false);
              setDeleteConfirmModal((prev) => ({ ...prev, isOpen: false }));
              onClose();
            }
          },
          onConfirm: async () => {
            await onDelete(
              editingReservation.id,
              true,
              editingReservation.serieRecurrente || editingReservation.recurrenteId
            );
            setDeleteConfirmModal((prev) => ({ ...prev, isOpen: false }));
            onClose();
          }
        });
      } else {
        setDeleteConfirmModal({
          isOpen: true,
          title: 'Confirmar Eliminación de Reserva',
          message: buildContextualConfirmationMessage({
            action: 'eliminar',
            entityLabel: `la reserva "${formatDisplayTitle(editingReservation.tipoActividad)}"`,
            affectedCount: 1,
            dateIso: editingReservation.fecha,
            spaceLabel: formatDisplayTitle(editingReservation.espacio),
            scheduleLabel: `${editingReservation.horaInicio}–${editingReservation.horaFin}`,
            consequence: 'El horario quedará disponible de inmediato en la agenda y no contará en reportes activos.',
            reversible: true,
            recoveryHint: 'Un Administrador podrá restaurar esta reserva desde Papelera y auditoría.'
          }),
          confirmLabel: 'Eliminar Reserva',
          onConfirm: async () => {
            await onDelete(editingReservation.id, false);
            setDeleteConfirmModal((prev) => ({ ...prev, isOpen: false }));
            onClose();
          }
        });
      }
    }
  };

  const handleDuplicateReservation = () => {
    if (onDuplicateReservation) {
      onDuplicateReservation(formData as Reservation);
    } else {
      setFormData((prev) => ({
        ...prev,
        id: generateSecureId('RSV'),
        descripcion: prev.descripcion ? `${prev.descripcion} (Copia)` : `${prev.tipoActividad} (Copia)`,
        realizada: 'No',
        serieRecurrente: undefined,
        recurrenteId: undefined,
        indiceEnSerie: undefined,
        totalEnSerie: undefined,
        actividadRecurrente: 'No'
      }));
      setBookingMode('single');
    }
  };

  if (!isOpen) return null;

  return (
    <ModalOverlay onClose={() => { if (!isSubmittingRef.current) onClose(); }} role="dialog" aria-modal="true" aria-label="Crear o editar reserva" className="fixed inset-0 bg-slate-900/55 flex items-center justify-center sm:p-4">
      <div className="flex h-[100dvh] max-h-[100dvh] w-full max-w-5xl flex-col overflow-hidden bg-white shadow-[var(--shadow-modal-soft)] sm:h-[min(820px,calc(100dvh-2rem))] sm:rounded-[24px] sm:border sm:border-[var(--border-modal-soft)] sm:ring-1 sm:ring-white/40">
        {/* Header */}
        <ReservationModalHeader
          draftMode={draftMode}
          replacementMode={Boolean(replacementSource)}
          isDuplicating={isDuplicating}
          editingReservation={editingReservation}
          isWizardMode={isWizardMode}
          setIsWizardMode={setIsWizardMode}
          onClose={() => { if (!isSubmittingRef.current) onClose(); }}
        />

        {/* Form Body */}
        <form id="reservation-modal-form" onSubmit={event => {
          if (!availableSpaces.length && !isEditingExisting) { event.preventDefault(); return; }
          handleSubmit(event);
        }} noValidate className="reservation-form flex min-h-0 flex-1 flex-col overflow-hidden text-sm">
          <fieldset disabled={isSubmitting} className="contents">
          {isWizardMode && <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3 sm:px-7">
              <WizardStepsBar
                wizardStep={wizardStep}
                showResourcesStep={showResourcesStep}
                isStep1Completed={isStep1ActivityCompleted}
                isStep2Completed={isStep2DateTimeCompleted}
                isStep3Completed={isStep3ApplicantCompleted}
                isStep4Completed={isStep4ResourcesCompleted}
                isStep5Completed={isStep1ActivityCompleted && isStep2DateTimeCompleted && isStep3ApplicantCompleted}
                espacio={formData.espacio}
                responsable={formData.responsable}
                descripcion={formData.descripcion}
                equipamientoCount={formData.equipamientoSolicitado?.length || 0}
                onSelectStep={(targetStep) => {
                  const prerequisites = [validateStep1WithFocus, validateStep2WithFocus, validateStep3WithFocus,
                    ...(showResourcesStep ? [validateStep4WithFocus] : [])];
                  for (const validate of targetStep > wizardStep ? prerequisites.slice(0, targetStep - 1) : []) {
                    if (!validate(false)) {
                      validate(true);
                      return;
                    }
                  }
                  goToWizardStep(targetStep);
                }}
              />
          </div>}
          <div id="reservation-modal-form-body" className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 py-5 sm:px-7 sm:py-6">
          {!isWizardMode && !replacementSource && (
            <nav
              id="full-form-section-nav"
              aria-label="Navegación rápida de secciones"
              className="sticky top-0 z-10 -mx-4 -mt-5 mb-2 flex items-center gap-1.5 overflow-x-auto scrollbar-none border-b border-slate-200 bg-white/95 px-4 py-2 backdrop-blur-xs sm:-mx-7 sm:-mt-6 sm:px-7"
            >
              {[
                { label: '1. Actividad', targetId: 'wizard-step-section-1' },
                { label: '2. Fecha y espacio', targetId: 'wizard-step-section-2' },
                { label: '3. Solicitante', targetId: 'reservation-step-3-container' },
                { label: '4. Recursos', targetId: 'reservation-step-4-container' },
                { label: '5. Revisión', targetId: 'reservation-step-5-container' },
              ].map((sec) => (
                <button
                  key={sec.targetId}
                  type="button"
                  onClick={() => jumpToFullFormSection(sec.targetId)}
                  className="min-h-11 shrink-0 rounded-lg border border-[var(--border-control)] bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors motion-reduce:transition-none hover:bg-blue-50 hover:border-blue-600 hover:text-blue-800 cursor-pointer"
                >
                  {sec.label}
                </button>
              ))}
            </nav>
          )}
          {suggestedSlot && <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            Revisa la fecha, el horario y el espacio sugeridos. El cambio se guardará al confirmar.
          </p>}
          {draftMode && <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">Estás editando el taller antes de importar. Guardar cambios solo actualiza la revisión; la base de datos se modifica al confirmar la importación.</p>}
          {!availableSpaces.length && !isEditingExisting && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">No hay espacios activos. Activa o crea un espacio en Administración antes de reservar.</p>}
          {/* Notification & Context Alerts */}
          <ReservationModalAlerts
            hasDraft={hasDraft}
            draftData={draftData}
            draftTimeAgo={draftTimeAgo}
            discardDraft={discardDraft}
            restoreDraft={restoreDraft}
            isEditingExisting={isEditingExisting}
            canModifyReservation={canModifyReservation}
            currentUser={currentUser}
            editingReservation={editingReservation}
            concurrencyConflict={concurrencyConflict}
            seriesConcurrencyDetected={seriesConcurrencyDetected}
            onReloadConcurrency={() => {
              if (concurrencyConflict?.currentReservation) {
                initializedFormKey.current=null;
                setReloadedReservation(concurrencyConflict.currentReservation);
                initialEditingSnapshot.current = {
                  id: concurrencyConflict.currentReservation.id,
                  updatedAt: concurrencyConflict.currentReservation.updatedAt,
                  version: (concurrencyConflict.currentReservation as any)?.version
                };
                setDismissedConcurrency(false);
              }
            }}
            onDismissConcurrency={() => setDismissedConcurrency(true)}
            isDuplicating={isDuplicating}
            potentialDuplicates={potentialDuplicates}
          />

          {/* Recurring Series Notice & Granular Scope Selector */}
          {editingReservation && isEditingRecurring && (
            <RecurringSeriesScopeSelector
              editingReservation={editingReservation}
              seriesReservations={seriesReservations}
              seriesCount={seriesCount}
              affectedReservations={affectedReservations}
              updateScope={updateScope}
              setUpdateScope={setUpdateScope}
              rangeStartDate={rangeStartDate}
              setRangeStartDate={setRangeStartDate}
              rangeEndDate={rangeEndDate}
              setRangeEndDate={setRangeEndDate}
              selectedOccurrenceIds={selectedOccurrenceIds}
              setSelectedOccurrenceIds={setSelectedOccurrenceIds}
            />
          )}

          {skipOccupiedDates && recurringAvailability.omittedDates.length > 0 && (
            <div role="status" className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-950">
              <p>Se guardarán {new Set(reviewSlots.map(slot => slot.fecha)).size} fechas disponibles. Se omitirán {recurringAvailability.omittedDates.length} fechas con topes; sus sesiones existentes se conservarán sin cambios.</p>
              {reviewSlots.length > 0 && <p>Fechas disponibles: {[...new Set(reviewSlots.map(slot => slot.fecha))].sort().map(date => formatDateDDMMYYYY(date)).join(', ')}.</p>}
              <p>Fechas omitidas: {recurringAvailability.omittedDates.map(date => formatDateDDMMYYYY(date)).join(', ')}.</p>
              {reviewSlots.length === 0 && <p>No hay fechas disponibles dentro del rango seleccionado.</p>}
            </div>
          )}

          {isWizardMode && <>
              {hasStep1Conflict && wizardStep === 2 && (
                <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-rose-100 border border-rose-300 text-rose-900 text-[11px] font-medium">
                  <div className="flex items-center space-x-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                    <span>Este espacio está ocupado en el horario seleccionado. Ajusta el espacio o las horas antes de continuar.</span>
                  </div>
                  {wizardStep !== 2 && (
                    <button
                      type="button"
                      onClick={() => { setWizardStep(2); scrollToModalTop(); }}
                      className="text-rose-700 font-bold underline hover:text-rose-900 cursor-pointer"
                    >
                      Ir al Paso 2
                    </button>
                  )}
                </div>
              )}
          </>}

          {/* Paso 1: Identificación y Actividad */}
          {isWizardMode && wizardStep === 1 && !editingReservation && !replacementSource &&
            formData.fecha && formData.espacio && formData.horaInicio && formData.horaFin && (
              <p className="text-sm font-medium text-slate-700">
                {formatDateDDMMYYYY(formData.fecha)} · {formatDisplayTitle(formData.espacio)} · {formData.horaInicio}–{formData.horaFin}
              </p>
          )}
          {(!isWizardMode || wizardStep === 1) && (
            <ReservationStep1Activity
              history={allReservations}
              isWizardMode={isWizardMode}
              formData={formData}
              setFormData={setFormData}
              descriptionValidation={descriptionValidation}
              effectiveActivityNames={effectiveActivityNames}
              availableActivityTypes={availableActivityTypes}
              occurrenceDate={isEditingRecurring ? editingReservation?.fecha : undefined}
              isEditingSingleOccurrence={isEditingSingleOccurrence}
              onEditSingleOccurrence={isEditingRecurring ? () => setUpdateScope('single') : undefined}
            />
          )}

          {/* Paso 2: Espacio, Fecha y Horarios */}
          {replacementSource ? ((!isWizardMode || wizardStep === 2) && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 space-y-2">
              <h3 className="font-bold">Reemplazar solo este día</h3>
              <p>{formatDateDDMMYYYY(replacementSource.fecha)} · {replacementSource.horaInicio}–{replacementSource.horaFin}{replacementSource.terminaDiaSiguiente ? ' (hasta el día siguiente)' : ''} · {formatDisplayTitle(replacementSource.espacio)}</p>
              <p>La fecha, el espacio y el horario se conservan. Las demás fechas de la serie continúan normalmente.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <label className="block text-xs font-semibold text-indigo-950">
                  Hora inicio (ajustable para este día)
                  <input
                    type="time"
                    value={formData.horaInicio || replacementSource.horaInicio}
                    onChange={e => setFormData(prev => ({ ...prev, horaInicio: e.target.value }))}
                    className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border-control)] bg-white px-3 py-1.5 text-sm font-mono"
                  />
                </label>
                <label className="block text-xs font-semibold text-indigo-950">
                  Hora término (ajustable para este día)
                  <input
                    type="time"
                    value={formData.horaFin || replacementSource.horaFin}
                    onChange={e => setFormData(prev => ({ ...prev, horaFin: e.target.value }))}
                    className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border-control)] bg-white px-3 py-1.5 text-sm font-mono"
                  />
                </label>
              </div>
              {loanScheduleCheck.requiresAuthorization && (
                isManagerUser ? (
                  <button
                    type="button"
                    aria-pressed={isExtensionAuthorized}
                    onClick={() => setExtendedAuthKey(EXTENDED_HOURS_APPROVAL)}
                    className="min-h-11 rounded-lg border border-[var(--border-control)] bg-white px-3 font-semibold"
                  >
                    {isExtensionAuthorized ? 'Horario extendido autorizado' : 'Autorizar horario extendido'}
                  </button>
                ) : <p>Solicita a un administrador o coordinador que autorice el horario extendido.</p>
              )}
              {(singleDateHolidayInfo || halfDayBlockedSlot) && <div className="block">Autorizar {singleDateHolidayInfo ? 'feriado' : 'media jornada'}
                <CalendarExceptionApproval
                  id="approve-holiday"
                  canApprove={isManagerUser}
                  approved={holidayApprovalRequested}
                  onChange={setHolidayApprovalRequested}
                />
              </div>}
            </div>
          )) : (!isWizardMode || wizardStep === 2) ? <ReservationStep2DateTime
            suggestedMinutes={resolveLoanTypeForActivity(formData.tipoActividad, availableLoanTypes, formData.descripcion, formData.tipoPrestamo).defaultDurationMinutes}
            isWizardMode={isWizardMode}
            wizardStep={wizardStep}
            formData={formData}
            setFormData={setFormData}
            availableSpaces={availableSpaces}
            allReservations={availability.reservations}
            availabilityIndex={availabilityIndex}
            availabilityReady={availabilityReady}
            spaceBlocks={spaceBlocks}
            editingReservation={editingReservation}
            isDuplicating={isDuplicating}
            isEditingRecurring={isEditingRecurring}
            updateScope={updateScope}
            affectedReservations={affectedReservations}
            isEditingSingleOccurrence={isEditingSingleOccurrence}
            singleDateHolidayInfo={singleDateHolidayInfo}
            singleDateHalfDayInfo={singleDateHalfDayInfo}
            halfDayBlockedSlot={halfDayBlockedSlot}
            handlePrimaryDateChange={handlePrimaryDateChange}
            timeValidation={timeValidation}
            conflicts={conflicts}
            candidateConflictDates={candidateConflictDates}
            mainDuration={mainDuration}
            allowConflictOverride={allowConflictOverride}
            setAllowConflictOverride={setAllowConflictOverride}
            birthdayLimitViolations={birthdayLimitViolations}
            allowBirthdayLimitOverride={allowBirthdayLimitOverride}
            setAllowBirthdayLimitOverride={setAllowBirthdayLimitOverride}
            showInlineSuggestions={showInlineSuggestions}
            setShowInlineSuggestions={setShowInlineSuggestions}
            handleShiftImmediatelyAfter={handleShiftImmediatelyAfter}
            handleApplyRecommendation={handleApplyRecommendation}
            handleFindNextAvailableSlot={handleFindNextAvailableSlot}
            quickFreeSlots={quickFreeSlots}
            quickAltSpaces={quickAltSpaces}
            setShowConflictDialog={setShowConflictDialog}
            loanScheduleCheck={loanScheduleCheck}
            currentUser={currentUser}
            setExtendedAuthKey={setExtendedAuthKey}
            isExtensionAuthorized={isExtensionAuthorized}
            enableSingleSecondSpace={enableSingleSecondSpace}
            setEnableSingleSecondSpace={setEnableSingleSecondSpace}
            singleSecondSpace={singleSecondSpace}
            setSingleSecondSpace={setSingleSecondSpace}
            singleSecondStartTime={singleSecondStartTime}
            setSingleSecondStartTime={setSingleSecondStartTime}
            singleSecondEndTime={singleSecondEndTime}
            additionalSpaces={additionalSpaces}
            setAdditionalSpaces={setAdditionalSpaces}
            setSingleSecondEndTime={setSingleSecondEndTime}
            singleSecondTimeValidation={singleSecondTimeValidation}
            singleSecondSpaceConflicts={singleSecondSpaceConflicts}
            handleFindNextSlotForSecondSpace={handleFindNextSlotForSecondSpace}
            handleSwitchSecondSpaceToAvailable={handleSwitchSecondSpaceToAvailable}
            holidayApprovalRequested={holidayApprovalRequested}
            setHolidayApprovalRequested={setHolidayApprovalRequested}
            isHolidayAuthorized={isHolidayAuthorized}
            bookingMode={bookingMode}
            setBookingMode={handleBookingModeChange}
            generateFullSeries={generateFullSeries}
            setGenerateFullSeries={setGenerateFullSeries}
            specificDates={specificDates}
            setSpecificDates={setSpecificDates}
            dateInputToAdd={dateInputToAdd}
            setDateInputToAdd={setDateInputToAdd}
            currentCalendarMonth={currentCalendarMonth}
            setCurrentCalendarMonth={setCurrentCalendarMonth}
            handleAddSpecificDate={handleAddSpecificDate}
            handleToggleSpecificDate={handleToggleSpecificDate}
            handleAddRelativeDays={handleAddRelativeDays}
            specificHolidayAnalysis={specificHolidayAnalysis}
            useCustomSchedulesPerDate={useCustomSchedulesPerDate}
            setUseCustomSchedulesPerDate={setUseCustomSchedulesPerDate}
            dateSchedules={dateSchedules}
            handleUpdateDateSchedule={handleUpdateDateSchedule}
            handleCopyDateScheduleToAll={handleCopyDateScheduleToAll}
            handleAutoFixDateSchedule={handleAutoFixDateSchedule}
            handleAutoFixAllDatesWithConflicts={handleAutoFixAllDatesWithConflicts}
            handleApplyBaseToAllDates={handleApplyBaseToAllDates}
            getDateSlotConflict={getDateSlotConflict}
            selectedDays={selectedDays}
            setSelectedDays={setSelectedDays}
            toggleDay={toggleDay}
            recurrenceStartDate={recurrenceStartDate}
            setRecurrenceStartDate={setRecurrenceStartDate}
            recurrenceEndDate={recurrenceEndDate}
            setRecurrenceEndDate={handleRecurrenceEndDateChange}
            includeHolidaysInSeries={includeHolidaysInSeries}
            setIncludeHolidaysInSeries={setIncludeHolidaysInSeries}
            patternHolidayAnalysis={patternHolidayAnalysis}
            useCustomSchedulesPerDay={useCustomSchedulesPerDay}
            setUseCustomSchedulesPerDay={setUseCustomSchedulesPerDay}
            daySchedules={daySchedules}
            handleUpdateDaySchedule={handleUpdateDaySchedule}
            handleCopyDayScheduleToAll={handleCopyDayScheduleToAll}
            handleApplyBaseToAllDays={handleApplyBaseToAllDays}
            generatedDates={generatedDates}
          /> : null}

          {/* Paso 3: Solicitante y Participantes */}
          {(!isWizardMode || wizardStep === 3) && <ReservationStep3Applicant
            isWizardMode={isWizardMode}
            wizardStep={wizardStep}
            formData={formData}
            setFormData={setFormData}
            handleResponsableChange={handleResponsableChange}
            uniqueResponsablesList={uniqueResponsablesList}
            autoFilledContactNotice={autoFilledContactNotice}
            phoneValidation={phoneValidation}
            rutValidation={rutValidation}
            emailValidation={emailValidation}
            primarySpaceCapacityWarning={primarySpaceCapacityWarning}
            secondSpaceCapacityWarning={secondSpaceCapacityWarning}
            singleSecondSpace={singleSecondSpace}
            responsibleHistoryAlert={responsibleHistoryAlert}
            descargarCartaAlCrear={descargarCartaAlCrear}
            setDescargarCartaAlCrear={setDescargarCartaAlCrear}
            setShowCommitmentLetterModal={setShowCommitmentLetterModal}
            editingReservation={editingReservation}
            effectiveFormDataForLetter={effectiveFormDataForLetter}
            effectiveSeriesSlotsForLetter={effectiveSeriesSlotsForLetter}
            allReservations={allReservations}
          />}

          {/* Paso 4: Recursos y Documentación */}
          {availabilityReady && (!isWizardMode || wizardStep === 4) && <ReservationStep4ResourcesDocs
            cakes={municipal && cakeDates.length > 0 && (
              <ReservationCakePicker
                dates={cakeDates}
                stock={cakeStock}
                capacity={cakeCapacity}
                stockFailed={cakeStockFailed}
                requested={requestedCakes}
                estimatedStock={estimatedCakeStock}
                quantityForDate={cakeQuantityForDate}
                onQuantityChange={(date, quantity) => setCakeOverrides(previous => ({ ...previous, [date]: quantity }))}
                onRefresh={() => void refreshCakeStock()}
              />
            )}
            isWizardMode={isWizardMode}
            wizardStep={wizardStep}
            formData={formData}
            setFormData={setFormData}
            effectiveEquipment={effectiveEquipment}
            allReservations={availability.reservations}
            editingReservation={editingReservation}
            descargarCartaAlCrear={descargarCartaAlCrear}
            setDescargarCartaAlCrear={setDescargarCartaAlCrear}
            setShowCommitmentLetterModal={setShowCommitmentLetterModal}
            effectiveFormDataForLetter={effectiveFormDataForLetter}
            effectiveSeriesSlotsForLetter={effectiveSeriesSlotsForLetter}
          />}

          {/* Paso 5: Resumen y Confirmación */}
          {(!isWizardMode || wizardStep === 5) && (requestedCakes > 0 || previousCakes > 0) && (
            <section className="space-y-1 rounded-xl border border-slate-200 p-4 text-sm">
              <h3 className="font-bold">{isWizardMode ? 'Tortas' : 'Resumen de tortas'}</h3>
              {cakeDates.filter(date => cakeQuantityForDate(date) > 0).map(date => (
                <p key={date}>{formatDateDDMMYYYY(date)} · {cakeQuantityForDate(date)} {cakeQuantityForDate(date) === 1 ? 'torta' : 'tortas'}</p>
              ))}
              {previousCakes > requestedCakes && <p>Se devolverán {previousCakes - requestedCakes} al stock.</p>}
              {estimatedCakeStock !== null && <p>{estimatedCakeStock < 0 ? 'El saldo actual no alcanza para esta asignación.' :
                `Saldo estimado después de guardar: ${estimatedCakeStock} de ${cakeCapacity} tortas.`}</p>}
            </section>
          )}
          {replacementSource && (!isWizardMode || wizardStep === 1 || wizardStep === 5) && (
            <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
              <h3 className="font-bold">{wizardStep === 5 ? 'Confirmar reemplazo' : 'Motivo del reemplazo'}</h3>
              <p><strong>Actividad original:</strong> {formatDisplayTitle(replacementSource.descripcion)} ({formatDisplayTitle(replacementSource.tipoActividad)})</p>
              {wizardStep === 5 && <>
                <p><strong>Actividad nueva:</strong> {formatDisplayTitle(formData.descripcion)} ({formatDisplayTitle(formData.tipoActividad)})</p>
                <p>{formatDateDDMMYYYY(replacementSource.fecha)} · {replacementSource.horaInicio}–{replacementSource.horaFin} · {formatDisplayTitle(replacementSource.espacio)}</p>
                <p>Las demás fechas de la serie continúan normalmente.</p>
              </>}
              <label className="block font-semibold" htmlFor="replacement-reason">Motivo obligatorio</label>
              <textarea id="replacement-reason" maxLength={2000} value={formData.motivoReemplazo || ''}
                onChange={e => setFormData(prev => ({ ...prev, motivoReemplazo: e.target.value }))}
                className="w-full rounded-lg border border-[var(--border-control)] bg-white p-2.5" />
              <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-amber-200/80">
                <label className="text-xs font-semibold text-amber-950" htmlFor="replacement-reminder-days">
                  Avisar días antes del cambio (para involucrar a los responsables):
                </label>
                <select
                  id="replacement-reminder-days"
                  value={formData.diasAvisoReemplazo ?? 3}
                  onChange={e => setFormData(prev => ({ ...prev, diasAvisoReemplazo: Number(e.target.value) }))}
                  className="min-h-11 rounded-lg border border-[var(--border-control)] bg-white px-3 py-1.5 text-xs font-bold text-amber-950 cursor-pointer"
                >
                  <option value={1}>1 día antes</option>
                  <option value={2}>2 días antes</option>
                  <option value={3}>3 días antes (recomendado)</option>
                  <option value={5}>5 días antes</option>
                  <option value={7}>7 días antes (1 semana)</option>
                </select>
              </div>
            </section>
          )}
          {!isWizardMode && !replacementSource && (
            <section
              id="reservation-step-5-container"
              tabIndex={-1}
              aria-labelledby="full-form-review-heading"
              className="scroll-mt-14 rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-1 focus:outline-none"
            >
              <h3 id="full-form-review-heading" className="text-sm font-bold text-slate-900">
                5. Revisión y confirmación
              </h3>
              <p className="text-xs text-slate-600">
                Verifica los datos ingresados en las secciones anteriores y confirma con el botón de guardado en el pie del formulario.
              </p>
            </section>
          )}
          {isWizardMode && wizardStep === 5 && (
            <ReservationStep5Review
              reviewSlots={reviewSlots}
              isWizardMode={isWizardMode}
              wizardStep={wizardStep}
              formData={formData}
              bookingMode={bookingMode}
              specificDates={specificDates}
              enableSingleSecondSpace={enableSingleSecondSpace}
              singleSecondSpace={singleSecondSpace}
              singleSecondStartTime={singleSecondStartTime}
              singleSecondEndTime={singleSecondEndTime}
              generatedDates={generatedDates}
              selectedDays={selectedDays}
              recurrenceStartDate={recurrenceStartDate}
              recurrenceEndDate={recurrenceEndDate}
              omittedHolidaysCount={!includeHolidaysInSeries ? (bookingMode === 'pattern' ? patternHolidayAnalysis.omittedHolidays.length : specificHolidayAnalysis.omittedHolidays.length) : 0}
              useCustomSchedulesPerDay={useCustomSchedulesPerDay}
              useCustomSchedulesPerDate={useCustomSchedulesPerDate}
              birthdayLimitViolations={birthdayLimitViolations}
              allowBirthdayLimitOverride={allowBirthdayLimitOverride}
              conflicts={blockingConflicts}
              candidateConflictDates={blockingConflictDates}
              onGoToStep={(step) => {
                if (step === 4) setResourcesRequested(true);
                goToWizardStep(step);
              }}
              showResourcesStep={showResourcesStep}
              descargarCartaAlCrear={descargarCartaAlCrear}
            />
          )}

          </div>
          <div className="shrink-0 space-y-3 border-t border-slate-200 bg-slate-50/70 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-7">
          {!availabilityReady && (
            <div role="status" className="flex items-center gap-3 text-sm text-slate-700">
              <span>{availabilityMessage}</span>
              {(availability.hasError || (hasSpaceBlocksReadError && onRetrySpaceBlocksRead)) && (
                <button type="button" className="font-semibold underline" onClick={() => {
                  if (availability.hasError) availability.retry();
                  if (hasSpaceBlocksReadError) onRetrySpaceBlocksRead?.();
                }}>Reintentar</button>
              )}
            </div>
          )}
          {isSeriesHydrating && isEditingRecurring && (
            <div role="status" className="text-xs font-medium text-indigo-800">
              Cargando sesiones de la serie… Puedes editar los campos mientras tanto{updateScope === 'single' ? '.' : ' (guardar cambios en toda la serie se habilitará al finalizar).'}
            </div>
          )}
          {/* Non-blocking Form Feedback Banner (D4 & D9) */}
          {formFeedback && (() => {
            const hasInlineValidationAlert = typeof document !== 'undefined' && Boolean(
              document.getElementById('activity-name-error') || document.getElementById('time-validation-error-message')
            );
            const suppressAlertRole = hasInlineValidationAlert && (formFeedback.type === 'error' || formFeedback.type === 'warning');
            return (
            <div
              id="modal-form-feedback-banner"
              role={suppressAlertRole ? 'status' : 'alert'}
              aria-live={suppressAlertRole ? 'polite' : undefined}
              className={`p-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-semibold animate-fadeIn motion-reduce:animate-none ${
                formFeedback.type === 'error'
                  ? 'bg-rose-50 border-rose-300 text-rose-900'
                  : formFeedback.type === 'warning'
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : formFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-blue-50 border-blue-300 text-blue-900'
              }`}
            >
              <div className="flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{formFeedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setFormFeedback(null)}
                className="min-h-11 min-w-11 text-slate-700 hover:text-slate-950 hover:bg-black/5 rounded-lg flex items-center justify-center cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-700 shrink-0"
                aria-label="Cerrar mensaje"
              >
                ✕
              </button>
            </div>
            );
          })()}

          {/* Buttons Footer */}
          <ReservationModalFooter
            draftMode={draftMode}
            replacementMode={Boolean(replacementSource)}
            editingReservation={editingReservation}
            isDuplicating={isDuplicating}
            canModifyReservation={canModifyReservation}
            canDeleteReservation={canDeleteReservation}
            handleDuplicateReservation={handleDuplicateReservation}
            handleDeleteFromModal={handleDeleteFromModal}
            hasDeleteHandler={Boolean(onDelete)}
            isAutosaving={isAutosaving}
            autosaveLastSavedAt={autosaveLastSavedAt}
            hasUnsavedChanges={hasUnsavedChanges}
            disabledSubmitReason={!availabilityReady ? availabilityMessage : isSeriesHydrationBlocking ? 'Cargando sesiones de la serie…' : disabledSubmitReason}
            formData={formData}
            setFormData={setFormData}
            setDescargarCartaAlCrear={setDescargarCartaAlCrear}
            setShowCommitmentLetterModal={setShowCommitmentLetterModal}
            isWizardMode={isWizardMode}
            wizardStep={wizardStep}
            showResourcesStep={showResourcesStep}
            onNextStep={advanceWizard}
            onPreviousStep={() => goToWizardStep(wizardStep === 5 && !showResourcesStep
              ? 3 : ([1, 1, 2, 3, 4] as const)[wizardStep - 1])}
            onClose={() => { if (!isSubmittingRef.current) onClose(); }}
            isFormSubmitDisabled={isFormSubmitDisabled || isEditingLoading || !availabilityReady || isSeriesHydrationBlocking || (!availableSpaces.length && !isEditingExisting)}
            isEditingExisting={isEditingExisting}
            conflicts={blockingConflicts}
            candidateConflictDates={blockingConflictDates}
            allowConflictOverride={allowConflictOverride}
            hasBirthdayLimitBlock={hasBirthdayLimitBlock}
            requiresExtendedAuth={Boolean(loanScheduleCheck.requiresAuthorization && !isExtensionAuthorized)}
            isSubmitting={isSubmitting}
            timeValidation={timeValidation}
            enableSingleSecondSpace={enableSingleSecondSpace}
            singleSecondTimeValidation={singleSecondTimeValidation}
            bookingMode={bookingMode}
            generateFullSeries={generateFullSeries}
            specificDates={specificDates}
            generatedDates={generatedDates}
            isStep1Completed={isStep1ActivityCompleted}
            isStep2Completed={isStep2DateTimeCompleted}
            isStep3Completed={isStep3ApplicantCompleted}
            isStep4Completed={isStep4ResourcesCompleted}
          />
          </div>
          </fieldset>
        </form>
      </div>

      {/* Sub-modals & Overlays (Conflict resolution, Commitment letter, Deletion confirmation) */}
      {showConflictDialog && !replacementSource && availabilityReady && (
        <Suspense fallback={null}>
          <ConflictResolutionModal
            isOpen={showConflictDialog && !replacementSource && availabilityReady}
            onClose={() => setShowConflictDialog(false)}
            onConfirmSaveDirectly={handleConfirmSaveFromConflictModal}
            bookingMode={bookingMode}
            formData={formData}
            isEditingSingleOccurrence={isEditingSingleOccurrence}
            editingReservation={editingReservation}
            enableSingleSecondSpace={enableSingleSecondSpace}
            singleSecondSpace={singleSecondSpace}
            singleSecondStartTime={singleSecondStartTime}
            singleSecondEndTime={singleSecondEndTime}
            specificDates={specificDates}
            dateSchedules={dateSchedules}
            useCustomSchedulesPerDate={useCustomSchedulesPerDate}
            generatedDates={generatedDates as string[]}
            daySchedules={daySchedules}
            useCustomSchedulesPerDay={useCustomSchedulesPerDay}
            availableSpaces={availableSpaces}
            allReservations={availability.reservations}
            excludeReservationIds={excludeReservationIds}
            excludeSeriesId={excludeSeriesId}
            allowConflictOverride={allowConflictOverride}
            canOverrideConflicts={isManagerUser}
            onUpdateFormData={setFormData}
            onUpdateSecondSpace={handleUpdateSecondSpace}
            onUpdateSpecificDates={setSpecificDates}
            onUpdateDateSchedules={setDateSchedules}
            onConvertToSpecificDates={handleConvertToSpecificDates}
            onSetAllowConflictOverride={setAllowConflictOverride}
          />
        </Suspense>
      )}

      {showCommitmentLetterModal && (
        <Suspense fallback={null}>
          <CommitmentLetterModal
            isOpen={showCommitmentLetterModal}
            onClose={() => setShowCommitmentLetterModal(false)}
            reservationData={effectiveFormDataForLetter}
            onUpdateReservationData={(updated) => {
              setFormData((prev) => ({
                ...prev,
                ...updated
              }));
            }}
            spaces={availableSpaces}
            allReservations={availability.reservations}
            seriesScheduleItems={effectiveSeriesSlotsForLetter}
          />
        </Suspense>
      )}

      <ConfirmationModal
        isOpen={deleteConfirmModal.isOpen}
        title={deleteConfirmModal.title}
        message={deleteConfirmModal.message}
        variant="danger"
        confirmLabel={deleteConfirmModal.confirmLabel}
        onConfirm={deleteConfirmModal.onConfirm}
        onCancel={() => setDeleteConfirmModal((prev) => ({ ...prev, isOpen: false }))}
        secondaryAction={deleteConfirmModal.secondaryAction}
      />
    </ModalOverlay>
  );
};

