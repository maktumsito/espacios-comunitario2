import { useDraftNotice } from './hooks/useDraftNotice';
import type { SuggestedReservationSlot } from './utils/conflictRecommender';
import { isSupportedBrowserSessionToken } from './services/browserSession';
import { ReservationVisualsProvider } from './contexts/ReservationVisualsContext';
import { NotificationPortal } from './components/common/NotificationPortal';
import { useState, useEffect, useMemo, useCallback, useRef, Suspense, startTransition, useDeferredValue } from 'react';
import { Reservation, ViewMode, FilterState, SpaceRating } from './types';
import {
  saveReservation,
  saveReservationsBatch,
  purgeExpiredScheduleSlots,
  getLocalCache,
  getActiveWindowStartDate,
  compareReservationsByDate
} from './services/reservationService';
import { fetchReservationById } from './services/reservationService';
import { queryReservationsBySeries } from './services/reservationService';
import { addChileCalendarDays, formatDateDDMMYYYY, getChileLocalDateString, parseDateToNoon } from './utils/dateUtils';
import { humanizeSystemError } from './utils/humanErrorPrevention';
import { computeAllRoomsDaySummary, filterEnabledSpaceReservations, getEnabledSpaces, hasEnabledSpace } from './utils/spaceAvailability';
import { checkSingleConflict, findMaintenanceBlockConflicts, formatBlockConflictMessage } from './utils/conflictDetector';
import { canReplaceOccurrence, setReplacementActive } from './utils/reservationReplacement';
import { useReplacementReminders } from './hooks/useReplacementReminders';
import { getDueReplacementReminders } from './utils/replacementReminders';
import { useReservationAlerts } from './hooks/useReservationAlerts';
import { isRecurringSeriesReservation } from './utils/recurringEdits';
import { PendingReservationOperations } from './components/PendingReservationOperations';
import type { CalendarContextTarget } from './components/common/ReservationContextMenu';
import { getTopmostDialog } from './utils/dialogKeyboard';
import { Navbar } from './components/Navbar';
import { AgendaToolbar } from './components/AgendaToolbar';
import { ActiveFilterSummary } from './components/ActiveFilterSummary';
import { getAgendaReadState, isAgendaView, getAgendaPeriodCountFromIndex, getAgendaPeriodLabel } from './utils/agendaPeriod';
import { useReservationDateIndex } from './utils/reservationIndex';
import { FilterBar } from './components/FilterBar';
import { getInitialViewMode, isMobileDevice, persistViewPreference } from './utils/deviceUtils';
import { RevalidationBanner, CalendarSkeleton, TimelineSkeleton, PageLoadingSkeleton, ModalLoadingFallback } from './components/common/LoadingSkeleton';

// Custom Hooks for Modular Architecture
import { useReservationsState } from './hooks/useReservationsState';
import { useReservationDateCoverage } from './hooks/useReservationDateCoverage';
import { useReservationModals } from './hooks/useReservationModals';
import { useAdminConfig } from './hooks/useAdminConfig';
import { useRatingsState } from './hooks/useRatingsState';
import { useNetworkStatus } from './hooks/useNetworkStatus';
import { useSessionExpiry } from './hooks/useSessionExpiry';
import { useAuditLogs } from './hooks/useAuditLogs';
import { useSpaceBlocks } from './hooks/useSpaceBlocks';
import { lazyWithRetry } from './utils/lazyWithRetry';

// Code-split agenda views so only the active view is downloaded on initial load
const RESERVATION_READ_MESSAGES: Record<string, string> = {
  'view-warming': 'Actualizando reservas. El servidor está preparando los datos.',
  'credentials-missing': 'El servidor necesita credenciales de acceso a la base de datos.',
  'deadline-exceeded': 'El servidor tardó demasiado en responder. Volveremos a intentar.',
  'resource-exhausted': 'El servicio alcanzó su límite de uso. Volveremos a intentar.',
  'auth-backend-quota-exceeded': 'La base de datos alcanzó su cuota de uso. Vuelve a intentar más tarde.',
  'unauthenticated': 'Inicia sesión nuevamente para actualizar las reservas.',
  'permission-denied': 'Tu cuenta no tiene permiso para consultar estas reservas.',
  'auth-backend-permission-denied': 'El servidor necesita permisos de acceso a la base de datos.',
};

const CalendarView = lazyWithRetry(
  () => import('./components/CalendarView').then((m) => ({ default: m.CalendarView })),
  'CalendarView'
);
const DailyUsageView = lazyWithRetry(
  () => import('./components/DailyUsageView').then((m) => ({ default: m.DailyUsageView })),
  'DailyUsageView'
);
const MobileAgendaView = lazyWithRetry(
  () => import('./components/MobileAgendaView').then((m) => ({ default: m.MobileAgendaView })),
  'MobileAgendaView'
);

// Code-split heavy modals to minimize initial bundle size and boost initial paint performance
const preloadReservationModal = () => {
  void import('./components/ReservationModal').catch(() => {});
};
const preloadCommandPalette = () => {
  void import('./components/GlobalCommandPalette').catch(() => {});
};
const ReservationModal = lazyWithRetry(
  () => import('./components/ReservationModal').then((m) => ({ default: m.ReservationModal })),
  'ReservationModal'
);
const ReservationDetailModal = lazyWithRetry(
  () => import('./components/ReservationDetailModal').then((m) => ({ default: m.ReservationDetailModal })),
  'ReservationDetailModal'
);
const ReplacementReminderModal = lazyWithRetry(
  () => import('./components/ReplacementReminderModal').then(m => ({ default: m.ReplacementReminderModal })),
  'ReplacementReminderModal'
);
const RecurringMoveScopeModal = lazyWithRetry(
  () => import('./components/RecurringMoveScopeModal').then(m => ({ default: m.RecurringMoveScopeModal })),
  'RecurringMoveScopeModal'
);
const GlobalCommandPalette = lazyWithRetry(
  () => import('./components/GlobalCommandPalette').then((m) => ({ default: m.GlobalCommandPalette })),
  'GlobalCommandPalette'
);
const QuickRequestCreatorModal = lazyWithRetry(
  () => import('./components/QuickRequestCreatorModal').then((m) => ({ default: m.QuickRequestCreatorModal })),
  'QuickRequestCreatorModal'
);
const SpaceAvailabilityModal = lazyWithRetry(
  () => import('./components/SpaceAvailabilityModal').then((m) => ({ default: m.SpaceAvailabilityModal })),
  'SpaceAvailabilityModal'
);
const DeleteDayReservationsModal = lazyWithRetry(
  () => import('./components/DeleteDayReservationsModal').then((m) => ({ default: m.DeleteDayReservationsModal })),
  'DeleteDayReservationsModal'
);
const ReservationContextMenu = lazyWithRetry(
  () => import('./components/common/ReservationContextMenu').then((m) => ({ default: m.ReservationContextMenu })),
  'ReservationContextMenu'
);

// Code-split heavy views & modals with resilient lazyWithRetry to reduce initial bundle size and boost reliability
const SpaceDashboard = lazyWithRetry(
  () => import('./components/SpaceDashboard').then((m) => ({ default: m.SpaceDashboard })),
  'SpaceDashboard'
);
const ConflictsView = lazyWithRetry(
  () => import('./components/ConflictsView').then((m) => ({ default: m.ConflictsView })),
  'ConflictsView'
);
const AdminView = lazyWithRetry(
  () => import('./components/AdminView').then((m) => ({ default: m.AdminView || m.default })),
  'AdminView'
);
const RatingsDashboardView = lazyWithRetry(
  () => import('./components/RatingsDashboardView').then((m) => ({ default: m.RatingsDashboardView })),
  'RatingsDashboardView'
);
const AnalyticsView = lazyWithRetry(
  () => import('./components/AnalyticsView').then((m) => ({ default: m.AnalyticsView })),
  'AnalyticsView'
);
import { AppModalsContainer } from './components/AppModalsContainer';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useFilteredReservations, INITIAL_FILTERS } from './hooks/useFilteredReservations';
import { canWriteReservations, getAgendaReadScope, getReservationReadScope } from './utils/reservationReadScope';
import { useReservationCrud } from './hooks/useReservationCrud';
import {
  checkTodayImportantActivities,
  checkUpcomingReplacementActivities,
  getNotificationHistory,
  initNotificationListeners,
  AppNotificationItem
} from './services/notificationService';
import { format, addDays, subDays, addMonths, subMonths } from 'date-fns';
import {
  AuthUser,
  getStoredAuthUser,
  getAuthSessionToken,
  updateStoredAuthUser,
  clearAuthUser,
  logoutServerSession,
  getAllAuthorizedUsers,
  isCoordinatorOrAdmin,
  userCanCreateReservations,
  userCanEditReservations,
  userCanDeleteReservations
} from './services/authService';
import { LoginScreen } from './components/LoginScreen';
import { AppFooter } from './components/AppFooter';
import { Wifi, WifiOff, Clock, ShieldCheck, Filter, RotateCcw, AlertTriangle } from 'lucide-react';
import { checkAndRunScheduledBackup } from './services/backupService';
import { getActiveDraftSummary, removeStoredDraft, ActiveDraftSummary } from './hooks/useReservationAutosave';

export default function App() {
  const editorLoadRequest = useRef(0);
  const [editorSeriesRows, setEditorSeriesRows] = useState<Reservation[]>([]);
  const [isEditorSeriesLoading, setIsEditorSeriesLoading] = useState(false);
  const [isEditorReadyToMount, setIsEditorReadyToMount] = useState(false);
  const closingSession = useRef(false);
  const [pendingSeriesMove, setPendingSeriesMove] = useState<{ original: Reservation; target: Reservation; resolve: (result: boolean) => void } | null>(null);
  const [editorSuggestion, setEditorSuggestion] = useState<{
    reservationId: string;
    slot: SuggestedReservationSlot;
  } | null>(null);

  const [replacementSource, setReplacementSource] = useState<Reservation | null>(null);
  const [contextMenuState, setContextMenuState] = useState<{
    reservation?: Reservation | null;
    calendarContext?: CalendarContextTarget | null;
    x: number;
    y: number;
  } | null>(null);
  const [sessionExpired, setSessionExpired] = useState(() => getAuthSessionToken().startsWith('cookie.'));
  const [sessionChanged, setSessionChanged] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => {
    const stored = getStoredAuthUser();
    if (stored && !isSupportedBrowserSessionToken(getAuthSessionToken())) {
      clearAuthUser();
      return null;
    }
    return stored;
  });
  const [currentView, setCurrentView] = useState<ViewMode>(() => getInitialViewMode());
  const [isSidebarHidden, setIsSidebarHidden] = useState(() => {
    try {
      const saved = localStorage.getItem('cc_sidebar_hidden_v1');
      return saved ? saved === '1' : true;
    } catch {
      return true;
    }
  });
  const toggleSidebar = useCallback(() => setIsSidebarHidden(hidden => {
    const next = !hidden;
    try { localStorage.setItem('cc_sidebar_hidden_v1', next ? '1' : '0'); } catch {}
    return next;
  }), []);
  const [adminSubTab, setAdminSubTab] = useState<import('./components/AdminView').AdminTab>('spaces');
  const [selectedDailyDate, setSelectedDailyDate] = useState<Date>(() => new Date());
  const [isSpaceAvailabilityOpen, setIsSpaceAvailabilityOpen] = useState(false);
  const [isDeleteDayModalOpen, setIsDeleteDayModalOpen] = useState(false);
  const [comparisonSpaces, setComparisonSpaces] = useState<string[] | null>(null);
  const [reservationFilters, setReservationFilters] = useState<FilterState>(INITIAL_FILTERS);
  const canWrite = canWriteReservations(currentUser);

  // 1. Network Status Hook
  const { isOnline, showReconnectedAlert } = useNetworkStatus();

  // 3. Modals & Dialogs Hook
  const {
    isReservationModalOpen,
    setIsReservationModalOpen,
    isDetailModalOpen,
    setIsDetailModalOpen,
    isImportExportModalOpen,
    setIsImportExportModalOpen,
    isAuditLogOpen,
    setIsAuditLogOpen,
    isDeleteModalOpen,
    setIsDeleteModalOpen,
    isPendingDeletionsModalOpen,
    setIsPendingDeletionsModalOpen,
    isChangePasswordOpen,
    setIsChangePasswordOpen,
    isPasswordPromptOpen,
    setIsPasswordPromptOpen,
    isRatingModalOpen,
    setIsRatingModalOpen,
    isGlobalPrintModalOpen,
    setIsGlobalPrintModalOpen,
    isFilteredScheduleModalOpen,
    setIsFilteredScheduleModalOpen,
    isNotificationCenterOpen,
    setIsNotificationCenterOpen,
    selectedReservation,
    setSelectedReservation,
    editingReservation,
    setEditingReservation,
    isDuplicating,
    setIsDuplicating,
    deleteTargetReservation,
    setDeleteTargetReservation,
    ratingTargetReservation,
    setRatingTargetReservation,
    editingRating,
    setEditingRating,
    passwordTargetUser,
    setPasswordTargetUser,
    globalPrintInitialDate,
    setGlobalPrintInitialDate,
    conflictReportData,
    setConflictReportData,
    pendingAuthAction,
    setPendingAuthAction,
    authActionDescription,
    setAuthActionDescription,
    prefillDate,
    setPrefillDate,
    prefillSpace,
    setPrefillSpace,
    prefillStartTime,
    setPrefillStartTime,
    prefillEndTime,
    setPrefillEndTime,
    prefillResponsable,
    setPrefillResponsable,
    prefillRut,
    setPrefillRut,
    prefillPhone,
    setPrefillPhone,
    prefillEmail,
    setPrefillEmail,
    openCreateModal,
    isGmailDispatchModalOpen,
    setIsGmailDispatchModalOpen,
    gmailDispatchInitialDate,
    setGmailDispatchInitialDate,
    gmailDispatchFilterMode,
    setGmailDispatchFilterMode,
    gmailDispatchReservationId,
    setGmailDispatchReservationId,
    openGmailDispatchModal
  } = useReservationModals();

  const [isQuickRequestOpen, setIsQuickRequestOpen] = useState(false);

  const reservationReadScope = getReservationReadScope(
    currentUser, currentView, selectedDailyDate, reservationFilters,
    isImportExportModalOpen || isGlobalPrintModalOpen || isFilteredScheduleModalOpen || isGmailDispatchModalOpen || isReservationModalOpen,
  );
  const {
    reservations, setReservations, isFirebaseConnected, setIsFirebaseConnected,
    isFirebaseSyncing, setIsFirebaseSyncing, lastSyncTime, setLastSyncTime,
    isInitialLoading, isHistoricalLoading,
    triggerSyncToast, loadHistoricalMonth,
    isReadScopeReady, readError, readErrorMessage, readErrorCode, isRetryingRead, retryRead,
  } = useReservationsState({
    enabled: Boolean(currentUser), dateRange: reservationReadScope, allowMaintenance: canWrite,
  });
  const reservationEditorRows = useMemo(() => {
    if (editorSeriesRows.length === 0) return reservations;
    const seriesRows = !reservationReadScope && isReadScopeReady
      ? editorSeriesRows.filter(row => row.fecha < getActiveWindowStartDate())
      : editorSeriesRows;
    return [...new Map([...seriesRows, ...reservations].map(row => [row.id, row])).values()]
      .sort(compareReservationsByDate);
  }, [reservations, editorSeriesRows, reservationReadScope, isReadScopeReady]);
  const [isReadErrorDismissed, setIsReadErrorDismissed] = useState(false);
  useEffect(() => {
    if (readError) setIsReadErrorDismissed(false);
  }, [readError]);
  const generalDataPending = !reservationReadScope && !isReadScopeReady;
  const visibleAgendaScope = isAgendaView(currentView) ? getAgendaReadScope(currentView, selectedDailyDate) : undefined;
  const activeWindowStartDate = getActiveWindowStartDate();
  const historicalStart = currentUser && !reservationReadScope && visibleAgendaScope &&
    visibleAgendaScope.startDate < activeWindowStartDate ? visibleAgendaScope.startDate : undefined;
  const historicalEnd = visibleAgendaScope?.endDate;
  const historicalAgendaDates = useMemo(() => {
    const dates: string[] = [];
    if (!historicalStart || !historicalEnd) return dates;
    for (let date = historicalStart; date <= historicalEnd && date < activeWindowStartDate; date = addChileCalendarDays(date, 1)) {
      dates.push(date);
    }
    return dates;
  }, [historicalStart, historicalEnd, activeWindowStartDate]);
  const historicalAgenda = useReservationDateCoverage(
    reservations,
    historicalStart && historicalEnd ? { startDate: activeWindowStartDate, endDate: historicalEnd } : undefined,
    historicalAgendaDates,
  );

  // 4. Admin Configuration Hook
  const {
    spaces,
    loanTypes,
    activityTypes,
    equipment,
    userAccounts,
    setUserAccounts,
    handleSaveSpace,
    handleDeleteSpace,
    handleReorderSpaces,
    handleSaveLoanType,
    handleDeleteLoanType,
    handleSaveActivityType,
    handleDeleteActivityType,
    handleSaveEquipment,
    handleDeleteEquipment,
    handleResetEquipment,
    handleResetDefaults,
    handleSaveUser,
    handleDeleteUser,
    handleResetUsers
  } = useAdminConfig(currentUser, triggerSyncToast, {
    enabled: Boolean(currentUser),
    equipmentEnabled: Boolean(currentUser) && (isReservationModalOpen ||
      (currentView === 'admin' && adminSubTab === 'equipment')),
  });

  // 5. Ratings State Hook
  const {
    ratings,
    handleSaveRating: saveRating,
    handleDeleteRating: deleteRating,
    checkRatingAllowed
  } = useRatingsState(reservations, {
    enabled: Boolean(currentUser) && (
      currentView === 'mobile' ||
      currentView === 'ratings' ||
      currentView === 'directory' ||
      currentView === 'analytics' ||
      currentView === 'admin' ||
      currentView === 'maintenance' ||
      isDetailModalOpen ||
      isReservationModalOpen ||
      isRatingModalOpen ||
      (canWrite && new Date().getDay() === 1)
    ),
    automaticEmailEnabled: canWrite,
  });

  // 6. Audit Logs Hook (On-demand listener only when modal is open)
  const handleSaveRating = async (rating: SpaceRating, target?: Reservation | null) => {
    if (!canWrite) throw new Error('Esta cuenta tiene acceso de solo lectura.');
    await saveRating(rating, target);
  };
  const handleDeleteRating = async (id: string) => {
    if (!canWrite) throw new Error('Esta cuenta tiene acceso de solo lectura.');
    await deleteRating(id);
  };
  const { auditLogs, hasMoreAuditLogs, loadMoreAuditLogs } = useAuditLogs(isAuditLogOpen);

  // 7. Space Maintenance Blocks State & Synchronization Hook
  const {
    spaceBlocks,
    isBlocksReadReady,
    blocksReadError,
    retryBlocksRead,
    handleSaveBlock,
    handleSaveBlocksBatch,
    handleDeleteBlock
  } = useSpaceBlocks({ triggerSyncToast, enabled: Boolean(currentUser), startDate: reservationReadScope?.startDate });
  const agendaDataPending = Boolean(visibleAgendaScope) && (!isReadScopeReady || !isBlocksReadReady || !historicalAgenda.isReady);
  const dataReadError = readError || blocksReadError || historicalAgenda.hasError;
  useEffect(() => {
    if (!isReservationModalOpen) {
      setIsEditorReadyToMount(false);
    } else if (!generalDataPending && !isEditorSeriesLoading && isBlocksReadReady) {
      setIsEditorReadyToMount(true);
    }
  }, [isReservationModalOpen, generalDataPending, isEditorSeriesLoading, isBlocksReadReady]);

  // Real-time synchronization of currentUser permissions when userAccounts updates in Firestore
  useEffect(() => {
    if (!currentUser || userAccounts.length === 0) return;
    const matchingAccount = userAccounts.find(
      (acc) => acc.username.toLowerCase() === currentUser.username.toLowerCase()
    );
    if (matchingAccount) {
      const hasPermissionChange =
        currentUser.canCreateReservations !== matchingAccount.canCreateReservations ||
        currentUser.canEditReservations !== matchingAccount.canEditReservations ||
        currentUser.canDeleteReservations !== matchingAccount.canDeleteReservations ||
        currentUser.isMasterAdmin !== matchingAccount.isMasterAdmin ||
        currentUser.role !== matchingAccount.role ||
        currentUser.name !== matchingAccount.name;

      if (hasPermissionChange) {
        const updatedUser: AuthUser = {
          ...currentUser,
          role: matchingAccount.role,
          name: matchingAccount.name,
          isMasterAdmin: matchingAccount.isMasterAdmin,
          canCreateReservations: matchingAccount.canCreateReservations,
          canEditReservations: matchingAccount.canEditReservations,
          canDeleteReservations: matchingAccount.canDeleteReservations
        };
        setCurrentUser(updatedUser);
        updateStoredAuthUser(updatedUser);
      }
    }
  }, [userAccounts, currentUser]);

  // 7. Autosaved Reservation Draft state for recovery after reload
  useEffect(() => {
    if (!isReservationModalOpen) setReplacementSource(null);
  }, [isReservationModalOpen]);
  const [activeDraft, setActiveDraft] = useState<ActiveDraftSummary | null>(() => getActiveDraftSummary());

  useEffect(() => {
    if (!isReservationModalOpen) {
      setActiveDraft(getActiveDraftSummary());
    }
  }, [isReservationModalOpen]);

  const draftNotice = useDraftNotice(activeDraft ? `${activeDraft.key}:${activeDraft.savedAt}` : null, !isReservationModalOpen && !generalDataPending);

  // Notification history
  const [notificationHistory, setNotificationHistory] = useState<AppNotificationItem[]>(() => getNotificationHistory());

  // Filters and Conflict Calculations Hook
  const {
    filters,
    setFilters,
    isFilterBarOpen,
    setIsFilterBarOpen,
    hasActiveFilters,
    conflictsCount,
    conflictReservationIds,
    filteredReservations
  } = useFilteredReservations(historicalAgenda.reservations, { filters: reservationFilters, setFilters: setReservationFilters });
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);
  const enabledSpaces = useMemo(() => getEnabledSpaces(spaces), [spaces]);
  const agendaReservations = useMemo(() => filterEnabledSpaceReservations(filteredReservations, spaces), [filteredReservations, spaces]);
  const allAgendaReservations = useMemo(() => filterEnabledSpaceReservations(historicalAgenda.reservations, spaces), [historicalAgenda.reservations, spaces]);
  const rawDateIndex = useReservationDateIndex(historicalAgenda.reservations);
  const agendaDateIndex = useReservationDateIndex(agendaReservations);
  const allAgendaDateIndex = useReservationDateIndex(allAgendaReservations);
  useEffect(() => {
    if (filters.espacio && !hasEnabledSpace(filters.espacio, spaces)) setFilters(previous => ({ ...previous, espacio: '' }));
  }, [filters.espacio, spaces, setFilters]);

  const prevEnabledSpaceNamesRef = useRef<Set<string>>(new Set(enabledSpaces.map(space => space.name)));
  useEffect(() => {
    const currentNames = enabledSpaces.map(space => space.name);
    const currentSet = new Set(currentNames);
    const newlyEnabled = currentNames.filter(name => !prevEnabledSpaceNamesRef.current.has(name));
    prevEnabledSpaceNamesRef.current = currentSet;
    setComparisonSpaces(prev => {
      if (prev === null) return null;
      const kept = prev.filter(name => currentSet.has(name));
      const merged = [...new Set([...kept, ...newlyEnabled])];
      if (merged.length === currentNames.length && currentNames.every(name => merged.includes(name))) {
        return null;
      }
      if (merged.length === prev.length && merged.every((name, idx) => prev[idx] === name)) {
        return prev;
      }
      return merged;
    });
  }, [enabledSpaces]);

  // Global Keyboard Shortcuts (Ctrl+K, Cmd+K, '/', Alt+N)
  const visiblePeriodCounts = useMemo(() => ({
    filtered: getAgendaPeriodCountFromIndex(agendaDateIndex, filteredReservations.length, currentView, selectedDailyDate),
    all: getAgendaPeriodCountFromIndex(allAgendaDateIndex, reservations.length, currentView, selectedDailyDate),
  }), [agendaDateIndex, allAgendaDateIndex, filteredReservations.length, reservations.length, currentView, selectedDailyDate]);
  const visiblePeriodLabel = getAgendaPeriodLabel(currentView, selectedDailyDate);
  const activeFiltersCount = Object.values(filters).filter(value => typeof value === 'string' ? value.trim() !== '' : Boolean(value)).length;
  const agendaReadState = getAgendaReadState(!agendaDataPending, visiblePeriodCounts.all > 0, dataReadError);
  const goToToday = useCallback(() => setSelectedDailyDate(parseDateToNoon(getChileLocalDateString())), []);

  const deferredSelectedDailyDate = useDeferredValue(selectedDailyDate);

  const dailyAvailabilityHint = useMemo(() => {
    if (!isAgendaView(currentView) || enabledSpaces.length === 0 || agendaReadState !== 'confirmed') return undefined;
    const dateStr = format(deferredSelectedDailyDate || new Date(), 'yyyy-MM-dd');
    const dayReservations = rawDateIndex.get(dateStr) || [];
    const summaries = computeAllRoomsDaySummary(enabledSpaces, dateStr, dayReservations, spaceBlocks, { minSlotMinutes: 30 });
    let roomsWithFreeSlots = 0;
    for (const sp of enabledSpaces) {
      if ((summaries.get(sp.name)?.slots.length ?? 0) > 0) roomsWithFreeSlots++;
    }
    return `${roomsWithFreeSlots}/${enabledSpaces.length} salas con tramos libres`;
  }, [currentView, enabledSpaces, deferredSelectedDailyDate, rawDateIndex, spaceBlocks, agendaReadState]);

  const handleClearGlobalFilters = useCallback(() => {
    setFilters({
      search: '',
      espacio: '',
      tipoActividad: '',
      fechaDesde: '',
      fechaHasta: '',
      soloRecurrentes: false,
      soloImportantes: false,
      soloConTopamiento: false
    });
  }, [setFilters]);

  const handleDailyDateChange = useCallback((date: Date) => {
    setSelectedDailyDate(date);
  }, []);

  const handleAgendaViewChange = useCallback((view: ViewMode) => {
    persistViewPreference(view);
    setCurrentView(view);
  }, []);

  const handleToggleFilters = useCallback(() => {
    setIsFilterBarOpen((open) => !open);
  }, []);

  const handleOpenAvailability = useCallback(() => {
    setIsSpaceAvailabilityOpen(true);
  }, []);

  const handleBackToMonth = useCallback(() => {
    persistViewPreference('calendar');
    setCurrentView('calendar');
  }, []);

  const handleSelectReservationDetail = useCallback((r: Reservation) => {
    setSelectedReservation(r);
    setIsDetailModalOpen(true);
  }, [setSelectedReservation, setIsDetailModalOpen]);

  const handleSwitchToDesktopView = useCallback(() => {
    persistViewPreference('daily');
    setCurrentView('daily');
  }, []);

  useKeyboardShortcuts({
    enabled: Boolean(currentUser),
    onToggleCommandPalette: () => setIsCommandPaletteOpen((prev) => !prev),
    onOpenNewReservation: () => {
      if (!userCanCreateReservations(currentUser)) {
        triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
        return;
      }
      openCreateModal({ date: format(selectedDailyDate || new Date(), 'yyyy-MM-dd') });
    },
    onNavigateView: (view) => {
      persistViewPreference(view);
      startTransition(() => setCurrentView(view));
    },
    onGoToday: goToToday,
    isCommandPaletteOpen
  });

  const handleOpenChangePassword = (targetUser?: AuthUser) => {
    setPasswordTargetUser(targetUser || currentUser || null);
    setIsChangePasswordOpen(true);
  };

  // Automated 15-Day Database Backup Cycle & Periodic Slot Purge
  const [backupToast, setBackupToast] = useState<{
    show: boolean;
    title: string;
    message: string;
    backupId?: string;
  } | null>(null);

  useEffect(() => {
    if (!backupToast || isReservationModalOpen) return;
    const timer = window.setTimeout(() => setBackupToast(null), 9000);
    return () => window.clearTimeout(timer);
  }, [backupToast, isReservationModalOpen]);

  const reservationsRef = useRef(reservations);
  reservationsRef.current = reservations;
  const currentViewRef = useRef(currentView);
  currentViewRef.current = currentView;
  const selectedDailyDateRef = useRef(selectedDailyDate);
  selectedDailyDateRef.current = selectedDailyDate;

  useEffect(() => {
    if (!currentUser) {
      setContextMenuState(null);
      return;
    }

    const extractCalendarContext = (target: Element | null): CalendarContextTarget | null => {
      if (!target) return null;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) {
        return null;
      }
      const surfaceEl = target.closest('[data-calendar-surface], [data-calendar-date], [data-drop-space]');
      const inMainAgenda = isAgendaView(currentViewRef.current) && Boolean(target.closest('#main-content'));
      if (!surfaceEl && !inMainAgenda) return null;

      const dateEl = target.closest('[data-calendar-date]');
      const dateStr =
        dateEl?.getAttribute('data-calendar-date') ||
        format(selectedDailyDateRef.current || new Date(), 'yyyy-MM-dd');
      const spaceName =
        target.closest('[data-calendar-space]')?.getAttribute('data-calendar-space') ||
        target.closest('[data-drop-space]')?.getAttribute('data-drop-space') ||
        undefined;
      const startTime =
        target.closest('[data-calendar-start]')?.getAttribute('data-calendar-start') ||
        undefined;
      const endTime =
        target.closest('[data-calendar-end]')?.getAttribute('data-calendar-end') ||
        undefined;

      return {
        dateStr,
        spaceName,
        startTime,
        endTime,
        viewMode: currentViewRef.current
      };
    };

    const handleGlobalContextMenu = (e: MouseEvent) => {
      if (getTopmostDialog()) return;
      const target = e.target instanceof Element ? e.target : null;
      const cardEl = target?.closest('[data-reservation-id]') as HTMLElement | null;
      if (cardEl) {
        const resId = cardEl.getAttribute('data-reservation-id');
        const matched = resId ? reservationsRef.current.find((r) => r.id === resId) : undefined;
        if (matched) {
          e.preventDefault();
          e.stopPropagation();
          setContextMenuState({
            reservation: matched,
            calendarContext: null,
            x: e.clientX || 120,
            y: e.clientY || 120
          });
          return;
        }
      }

      const calCtx = extractCalendarContext(target);
      if (!calCtx) return;
      e.preventDefault();
      e.stopPropagation();
      setContextMenuState({
        reservation: null,
        calendarContext: calCtx,
        x: e.clientX || 120,
        y: e.clientY || 120
      });
    };

    const handleContextMenuKey = (e: KeyboardEvent) => {
      if (getTopmostDialog()) return;
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        const target = e.target instanceof Element ? e.target : document.activeElement;
        const cardEl = target?.closest('[data-reservation-id]') as HTMLElement | null;
        if (cardEl) {
          const resId = cardEl.getAttribute('data-reservation-id');
          const matched = resId ? reservationsRef.current.find((r) => r.id === resId) : undefined;
          if (matched) {
            e.preventDefault();
            e.stopPropagation();
            const rect = cardEl.getBoundingClientRect();
            setContextMenuState({
              reservation: matched,
              calendarContext: null,
              x: Math.max(16, rect.left + Math.min(rect.width / 2, 120)),
              y: Math.max(16, rect.top + Math.min(rect.height / 2, 48))
            });
            return;
          }
        }

        const calCtx = extractCalendarContext(target);
        if (!calCtx) return;
        e.preventDefault();
        e.stopPropagation();
        const anchorEl = (target?.closest('[data-calendar-date], [data-drop-space], [data-calendar-surface]') || target) as HTMLElement | null;
        const rect = anchorEl?.getBoundingClientRect();
        setContextMenuState({
          reservation: null,
          calendarContext: calCtx,
          x: rect ? Math.max(16, rect.left + Math.min(rect.width / 2, 120)) : 120,
          y: rect ? Math.max(16, rect.top + Math.min(rect.height / 2, 48)) : 120
        });
      }
    };

    document.addEventListener('contextmenu', handleGlobalContextMenu);
    window.addEventListener('keydown', handleContextMenuKey);
    return () => {
      document.removeEventListener('contextmenu', handleGlobalContextMenu);
      window.removeEventListener('keydown', handleContextMenuKey);
    };
  }, [currentUser]);

  const sessionUser = currentUser?.username;
  useEffect(() => {
    if (!sessionUser) return;
    const preload = () => {
      // Opening a dialog uses lazyWithRetry if this optional download fails.
      preloadReservationModal();
      preloadCommandPalette();
      void import('./components/ReservationDetailModal').catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      const task = window.requestIdleCallback(preload, { timeout: 3000 });
      return () => window.cancelIdleCallback(task);
    }
    const timer = setTimeout(preload, 2000);
    return () => clearTimeout(timer);
  }, [sessionUser]);

  useEffect(() => {
    let isMounted = true;

    const executeScheduledBackupCheck = async () => {
      if (!isCoordinatorOrAdmin(currentUser) || !isFirebaseConnected || !isReadScopeReady) return;
      try {
        const check = await checkAndRunScheduledBackup();
        if (isMounted && check.triggered && check.backup) {
          console.log(`[Copia Automática 15 Días] Ejecutada con éxito: ${check.backup.id} (${check.backup.totalReservas} reservas)`);
          setBackupToast({
            show: true,
            title: 'Copia de Seguridad Automática Realizada',
            message: `Se ha generado automáticamente la copia de seguridad de la base de datos (ciclo de 15 días: ${check.backup.totalReservas} reservas respaldadas en Firebase).`,
            backupId: check.backup.id
          });
        }
      } catch (err) {
        console.warn('[Copia Automática 15 Días] Error durante la verificación periódica:', err);
      }
    };

    const backupTimer = isCoordinatorOrAdmin(currentUser) && isFirebaseConnected && isReadScopeReady
      ? setTimeout(() => void executeScheduledBackupCheck(), 15_000) : undefined;

    // Check periodically every 4 hours while the app is active
    const intervalId = setInterval(() => {
      executeScheduledBackupCheck();
    }, 4 * 60 * 60 * 1000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
      clearTimeout(backupTimer);
    };
  }, [isFirebaseConnected, isReadScopeReady, currentUser, canWrite]);

  const handleOpenRatingModal = (reservation: Reservation, rating?: SpaceRating) => {
    if (!rating) {
      const check = checkRatingAllowed(reservation);
      if (!check.allowed) {
        triggerSyncToast(check.reason || 'No es posible calificar eventos por adelantado.', 'warning');
        return;
      }
    }
    setRatingTargetReservation(reservation);
    setEditingRating(rating || null);
    setIsRatingModalOpen(true);
  };

  // Notification listeners & daily check for important activities
  useEffect(() => {
    const handleHistoryUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<AppNotificationItem[]>;
      setNotificationHistory(customEvent.detail || getNotificationHistory());
    };

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === 'NAVIGATE_VIEW' && event.data?.view) {
        setCurrentView(event.data.view as ViewMode);
        if (event.data.reservationId) {
          const matched = reservationsRef.current.find((r) => r.id === event.data.reservationId);
          if (matched) {
            setSelectedReservation(matched);
            setIsDetailModalOpen(true);
          }
        }
      }
    };

    window.addEventListener('app_notification_history_changed', handleHistoryUpdate);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);
    }

    return () => {
      window.removeEventListener('app_notification_history_changed', handleHistoryUpdate);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
      }
    };
  }, []);

  // Automatically activate mobile-optimized view when loaded from a mobile phone
  useEffect(() => {
    if (isMobileDevice()) {
      try {
        const saved = sessionStorage.getItem('gestindeespacios_preferred_view_mode');
        if (!saved) {
          setCurrentView('mobile');
        }
      } catch {
        setCurrentView('mobile');
      }
    }
  }, []);

  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    let unsub: (() => void) | null = null;
    const attach = () => {
      if (cancelled) return;
      unsub = initNotificationListeners();
    };
    const w = typeof window !== 'undefined' ? (window as any) : null;
    if (w && typeof w.requestIdleCallback === 'function') {
      const idleId = w.requestIdleCallback(attach, { timeout: 2500 });
      return () => {
        cancelled = true;
        if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(idleId);
        unsub?.();
      };
    }
    const timer = setTimeout(attach, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsub?.();
    };
  }, [currentUser]);

  const { today: alertsToday, importantReservations, replacementReservations, pendingReservations, pendingReservationsReady } = useReservationAlerts(
    reservations,
    { username: currentUser?.username, scoped: canWrite && Boolean(reservationReadScope), canReviewDeletions: isCoordinatorOrAdmin(currentUser) },
  );
  const todayImportantSignature = useMemo(() => {
    if (!currentUser || importantReservations.length === 0) return '';
    const parts: string[] = [];
    for (let i = 0; i < importantReservations.length; i++) {
      const r = importantReservations[i];
      if (r.fecha === alertsToday && r.importante === 'Sí' && r.estado !== 'cancelada') {
        parts.push(`${r.id}:${r.horaInicio}:${r.horaFin}:${r.espacio}`);
      }
    }
    return parts.join('|');
  }, [importantReservations, currentUser, alertsToday]);

  useEffect(() => {
    if (todayImportantSignature) {
      checkTodayImportantActivities(importantReservations);
    }
  }, [todayImportantSignature, importantReservations]);

  const dueReplacements = useMemo(() => getDueReplacementReminders(replacementReservations, alertsToday), [replacementReservations, alertsToday]);
  const upcomingReplacementSignature = useMemo(() => {
    if (!currentUser || dueReplacements.length === 0) return '';
    return dueReplacements.map(r => `${r.id}:${r.fecha}:${r.horaInicio}:${r.diasAvisoReemplazo ?? 3}`).join('|');
  }, [dueReplacements, currentUser]);

  useEffect(() => {
    if (upcomingReplacementSignature) {
      checkUpcomingReplacementActivities(replacementReservations, alertsToday);
    }
  }, [upcomingReplacementSignature, replacementReservations, alertsToday]);

  // Initialize Gmail Workspace OAuth Auth State Listener only when Gmail UI is active
  const gmailUiActive = Boolean(currentUser) && (
    isGmailDispatchModalOpen || (currentView === 'admin' && adminSubTab === 'gmail')
  );
  useEffect(() => {
    if (!gmailUiActive) return;
    let active = true;
    let unsubGmail: (() => void) | undefined;
    void import('./services/gmailDispatchService').then(({ initGmailAuthListener }) => {
      if (!active) return;
      unsubGmail = initGmailAuthListener();
    });
    return () => {
      active = false;
      unsubGmail?.();
    };
  }, [gmailUiActive]);

  const unreadNotificationsCount = useMemo(() => {
    return notificationHistory.filter(n => !n.read).length;
  }, [notificationHistory]);

  // Pending Deletions waiting for Authorization

  const handleAuthSuccess = (user: AuthUser) => {
    closingSession.current = false;
    setSessionExpired(false);
    setSessionChanged(false);
    setCurrentUser(user);
    setIsPasswordPromptOpen(false);
    if (pendingAuthAction) {
      const action = pendingAuthAction;
      setPendingAuthAction(null);
      void Promise.resolve(action()).catch((err: any)=>triggerSyncToast(err?.message || "No se pudo completar la operación.", "error"));
    }
  };

  const requireAuth = useCallback(<T,>(action: () => T, description?: string): T | undefined => {
    if (currentUser) {
      return action();
    } else {
      setPendingAuthAction(() => action);
      setAuthActionDescription(description || 'modificar o crear reservas');
      setIsPasswordPromptOpen(true);
    }
  }, [currentUser, setPendingAuthAction, setAuthActionDescription, setIsPasswordPromptOpen]);

  const handleNavbarViewChange = useCallback((v: ViewMode) => {
    persistViewPreference(v);
    if (v === 'admin') {
      requireAuth(() => startTransition(() => setCurrentView('admin')), 'acceder al panel de administración');
    } else if (v === 'directory') {
      setAdminSubTab('applicants');
      requireAuth(() => startTransition(() => setCurrentView('admin')), 'acceder al registro de solicitantes');
    } else if (v === 'maintenance') {
      setAdminSubTab('maintenance');
      requireAuth(() => startTransition(() => setCurrentView('admin')), 'acceder a mantención y bloqueos');
    } else {
      startTransition(() => setCurrentView(v));
    }
  }, [requireAuth]);

  const handleNavigateToMaintenanceTab = useCallback(() => {
    setAdminSubTab('maintenance');
    requireAuth(() => setCurrentView('admin'), 'acceder a mantención');
  }, [requireAuth]);

  // Reservation CRUD Operations Hook
  const {
    handleCreateOrUpdate,
    handleMoveReservation,
    handleDelete,
    handleDeleteDay,
    handleConfirmDeleteSingle,
    handleConfirmDeleteSeries,
    handleConfirmDeleteScope,
    handleRequestDelete,
    handleSubmitDeleteRequest,
    handleAuthorizeDelete,
    handleRejectDeleteRequest,
    handleClearParticipants,
    handleSyncAllToFirebase,
    handleImportReservations,
    handleDeleteAllHolidays,
    handleDuplicateReservation,
    handleMergeReservations
  } = useReservationCrud({
    spaceBlocks,
    spaces,
    equipmentList: equipment,
    reservations,
    setReservations,
    currentUser,
    triggerSyncToast,
    setIsReservationModalOpen,
    setEditingReservation,
    setSelectedReservation,
    setIsDetailModalOpen,
    setIsDeleteModalOpen,
    setDeleteTargetReservation,
    setConflictReportData,
    setIsDuplicating,
    setPrefillDate,
    setPrefillSpace,
    setPrefillStartTime,
    setPrefillEndTime,
    selectedReservation,
    requireAuth,
    setIsFirebaseSyncing,
    setIsFirebaseConnected,
    setLastSyncTime
  });

  const handleLogout = () => {
    if (closingSession.current) return;
    closingSession.current = true;
    editorLoadRequest.current++;
    setEditorSeriesRows([]);
    setIsEditorSeriesLoading(false);
    void logoutServerSession();
    setCurrentUser(null);
    setPendingAuthAction(null);
    pendingSeriesMove?.resolve(false);
    setPendingSeriesMove(null);
    setEditorSuggestion(null);
    setReplacementSource(null);
    setContextMenuState(null);
    setSelectedReservation(null);
    setEditingReservation(null);
    setIsReservationModalOpen(false);
    setIsDetailModalOpen(false);
    setIsImportExportModalOpen(false);
    setIsAuditLogOpen(false);
    setIsDeleteModalOpen(false);
    setIsPendingDeletionsModalOpen(false);
    setIsChangePasswordOpen(false);
    setIsPasswordPromptOpen(false);
    setIsRatingModalOpen(false);
    setIsGlobalPrintModalOpen(false);
    setIsFilteredScheduleModalOpen(false);
    setIsNotificationCenterOpen(false);
    setIsGmailDispatchModalOpen(false);
    setIsDeleteDayModalOpen(false);
    setIsSpaceAvailabilityOpen(false);
    setIsCommandPaletteOpen(false);
    setConflictReportData(previous => ({ ...previous, isOpen: false }));
  };

  useSessionExpiry(Boolean(currentUser), reason => {
    if (closingSession.current) return;
    setSessionExpired(reason === 'expired');
    setSessionChanged(reason === 'changed');
    handleLogout();
  });

  const handleCalendarSelectReservation = useCallback((r: Reservation) => {
    setSelectedReservation(r);
    setIsDetailModalOpen(true);
  }, [setSelectedReservation, setIsDetailModalOpen]);

  const handleCalendarNavigateToDay = useCallback((day: Date) => {
    setSelectedDailyDate(day);
    startTransition(() => {
      setCurrentView(isMobileDevice() ? 'mobile' : 'daily');
    });
  }, []);

  const handleStartReplacement = useCallback((r: Reservation) => {
    requireAuth(() => {
      if (!userCanCreateReservations(currentUser) || !userCanEditReservations(currentUser) || !canReplaceOccurrence(r)) {
        triggerSyncToast('No tienes permisos o esta reserva no admite reemplazo por el día.', 'warning');
        return;
      }
      setReplacementSource(r);
      setEditingReservation(null);
      setIsDuplicating(false);
      setPrefillDate(r.fecha);
      setPrefillSpace(r.espacio);
      setPrefillStartTime(r.horaInicio);
      setPrefillEndTime(r.horaFin);
      setPrefillResponsable(r.responsable);
      setPrefillRut(r.rut || '');
      setPrefillPhone(r.telefonoContacto || '');
      setPrefillEmail(r.emailContacto || '');
      setIsDetailModalOpen(false);
      setIsReservationModalOpen(true);
    }, 'reemplazar esta actividad solo por este día');
  }, [currentUser, requireAuth, triggerSyncToast, setEditingReservation, setIsDuplicating, setPrefillDate, setPrefillSpace, setPrefillStartTime, setPrefillEndTime, setPrefillResponsable, setPrefillRut, setPrefillPhone, setPrefillEmail, setIsDetailModalOpen, setIsReservationModalOpen]);
  const prepareReservationEditor = async (reservation: Reservation, slot?: SuggestedReservationSlot) => {
    if (!userCanEditReservations(currentUser)) { triggerSyncToast('No tienes permiso para editar reservas.','error'); return; }
    const request=++editorLoadRequest.current;
    const initialCurrent = reservationsRef.current.find(r => r.id === reservation.id) || reservation;
    const recurring = isRecurringSeriesReservation(initialCurrent);
    setEditorSeriesRows([]);
    setIsEditorSeriesLoading(recurring);
    setEditorSuggestion(slot ? { reservationId: initialCurrent.id, slot } : null);
    setReplacementSource(null);
    setIsDetailModalOpen(false);
    setEditingReservation(initialCurrent);
    setIsDuplicating(false);
    setPrefillDate(initialCurrent.fecha);
    setPrefillSpace(initialCurrent.espacio);
    setPrefillStartTime(initialCurrent.horaInicio);
    setPrefillEndTime(initialCurrent.horaFin);
    setIsReservationModalOpen(true);

    if (recurring) {
      try {
        const rows = await queryReservationsBySeries(
          initialCurrent.serieRecurrente || initialCurrent.recurrenteId || ''
        );
        if (request !== editorLoadRequest.current) return;
        if (rows.length === 0) {
          throw new Error('No se encontraron las sesiones de la serie. Reintenta la edición.');
        }
        setEditorSeriesRows(rows);
        setEditingReservation(rows.find(r => r.id === initialCurrent.id) || initialCurrent);
      } catch (error: any) {
        if (request !== editorLoadRequest.current) return;
        triggerSyncToast(error?.message || 'No se pudieron cargar las sesiones de la serie.', 'error');
        setIsReservationModalOpen(false);
      } finally {
        if (request === editorLoadRequest.current) setIsEditorSeriesLoading(false);
      }
    }
  };
  useEffect(()=>{if(!isReservationModalOpen)editorLoadRequest.current++;},[isReservationModalOpen]);

  const handleCalendarNewReservationForDate = useCallback((dateStr: string, spaceName?: string, startTime?: string, endTime?: string) => {
    requireAuth(() => {
      if (!userCanCreateReservations(currentUser)) {
        triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
        return;
      }
      const selectedSpace = spaceName ? enabledSpaces.find(space => space.name === spaceName) : undefined;
      if (spaceName && !selectedSpace) {
        triggerSyncToast('El espacio seleccionado ya no está activo. Elige otro horario.', 'warning');
        return;
      }
      const matchingSpace = selectedSpace
        ?? enabledSpaces.find(space => space.name === filters.espacio)
        ?? enabledSpaces[0];
      if (!matchingSpace) {
        triggerSyncToast('No hay espacios activos. Activa o crea un espacio en Administración.', 'warning');
        return;
      }
      openCreateModal({ date: dateStr, space: matchingSpace.name, startTime, endTime });
    }, 'crear una reserva en esta fecha');
  }, [requireAuth, currentUser, enabledSpaces, filters.espacio, openCreateModal, triggerSyncToast]);

  const { reminder: replacementReminder, pendingCount: replacementReminderCount, acknowledge: acknowledgeReplacementReminder } = useReplacementReminders(
    replacementReservations, currentUser?.username,
    !isInitialLoading && !isReservationModalOpen && !isDetailModalOpen && !isDeleteModalOpen &&
    !isImportExportModalOpen && !isAuditLogOpen && !isPendingDeletionsModalOpen && !isChangePasswordOpen &&
    !isPasswordPromptOpen && !isRatingModalOpen && !isGlobalPrintModalOpen && !isFilteredScheduleModalOpen && !isGmailDispatchModalOpen &&
    !isNotificationCenterOpen && !isSpaceAvailabilityOpen && !conflictReportData.isOpen && !pendingSeriesMove
  );
  useEffect(() => {
    if (!currentUser && pendingSeriesMove) {
      pendingSeriesMove.resolve(false);
      setPendingSeriesMove(null);
    }
  }, [currentUser, pendingSeriesMove]);

  if (!currentUser) {
    return <LoginScreen onLoginSuccess={handleAuthSuccess} sessionExpired={sessionExpired} sessionChanged={sessionChanged} />;
  }

  return (
    <ReservationVisualsProvider activityTypes={activityTypes} reservations={reservations}>
    <div className={`app-shell min-h-[100dvh] bg-slate-50 text-slate-900 flex flex-col font-sans selection:bg-blue-600 selection:text-white pb-20 lg:pb-0 ${isSidebarHidden ? '' : 'lg:pl-56'}`}>
      {/* Network Status Banner (Hallazgo 8) */}
      {!isOnline && (
        <div
          id="offline-status-banner"
          role="status"
          aria-live="polite"
          className="bg-amber-600 text-white px-4 py-2.5 text-xs font-medium flex items-center justify-center gap-2.5 shadow-xs sticky top-0 z-50 animate-fadeIn border-b border-amber-700/40"
        >
          <div className="relative flex items-center justify-center w-6 h-6 rounded-full bg-amber-700/80 ring-1 ring-amber-300/40 shrink-0 text-amber-100 shadow-2xs animate-subtle-pulse">
            <WifiOff className="w-3.5 h-3.5 stroke-[2.2]" />
          </div>
          <span className="leading-snug text-center sm:text-left">
            <strong className="font-semibold text-amber-100">Sin conexión a internet:</strong> Puedes consultar datos locales y conservar borradores. El guardado se confirmará al recuperar la conexión.
          </span>
        </div>
      )}

      {showReconnectedAlert && isOnline && (
        <div
          id="online-status-banner"
          role="status"
          aria-live="polite"
          className="bg-emerald-600 text-white px-4 py-2.5 text-xs font-medium flex items-center justify-center gap-2.5 shadow-xs sticky top-0 z-50 animate-fadeIn border-b border-emerald-700/40"
        >
          <div className="relative flex items-center justify-center w-6 h-6 rounded-full bg-emerald-700/80 ring-1 ring-emerald-300/40 shrink-0 text-emerald-100 shadow-2xs animate-subtle-pulse">
            <Wifi className="w-3.5 h-3.5 stroke-[2.2]" />
          </div>
          <span className="leading-snug text-center sm:text-left">
            <strong className="font-semibold text-emerald-100">Conexión restablecida:</strong> Sincronización en la nube activa y actualizada.
          </span>
        </div>
      )}

      {/* Top Navigation */}
      <Navbar
        isSidebarHidden={isSidebarHidden}
        onToggleSidebar={toggleSidebar}
        currentView={currentView}
        onViewChange={handleNavbarViewChange}
        onNewReservation={(!currentUser || userCanCreateReservations(currentUser)) ? () => {
          requireAuth(() => {
            if (!userCanCreateReservations(currentUser)) {
              triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas.', 'error');
              return;
            }
            setEditingReservation(null);
            setIsDuplicating(false);
            setPrefillDate(format(selectedDailyDate || new Date(), 'yyyy-MM-dd'));
            if (!enabledSpaces.length) {
              triggerSyncToast('No hay espacios activos. Activa o crea un espacio en Administración.', 'warning');
              return;
            }
            const initialSpace = enabledSpaces.some(space => space.name === filters.espacio) ? filters.espacio : enabledSpaces[0].name;
            setPrefillSpace(initialSpace);
            setPrefillStartTime('10:00');
            setPrefillEndTime('11:00');
            setIsReservationModalOpen(true);
          }, 'crear una nueva reserva');
        } : undefined}
        onOpenQuickRequest={userCanCreateReservations(currentUser) ? () => {
          requireAuth(() => setIsQuickRequestOpen(true), 'crear una solicitud rápida desde texto');
        } : undefined}
        onDeleteDay={userCanDeleteReservations(currentUser) ? () => setIsDeleteDayModalOpen(true) : undefined}
        onOpenImportExport={() => {
          requireAuth(() => setIsImportExportModalOpen(true), 'importar o exportar reservas');
        }}
        onOpenAuditLog={() => {
          if (!isCoordinatorOrAdmin(currentUser)) {
            triggerSyncToast('El sistema de restauración de cambios está disponible únicamente para Administradores y Coordinadores.', 'warning');
            return;
          }
          setIsAuditLogOpen(true);
        }}
        onOpenPrintModal={() => { setGlobalPrintInitialDate(format(selectedDailyDate, 'yyyy-MM-dd')); setIsGlobalPrintModalOpen(true); }}
        onOpenFilteredSchedule={() => setIsFilteredScheduleModalOpen(true)}
        onOpenGmailDispatch={isCoordinatorOrAdmin(currentUser) ? () => openGmailDispatchModal() : undefined}
        onOpenNotificationCenter={() => setIsNotificationCenterOpen(true)}
        unreadNotificationsCount={unreadNotificationsCount}
        pendingDeletionsCount={pendingReservations.length}
        onOpenPendingDeletions={() => setIsPendingDeletionsModalOpen(true)}
        isFilterBarOpen={isFilterBarOpen}
        onToggleFilterBar={() => setIsFilterBarOpen((prev) => !prev)}
        hasActiveFilters={hasActiveFilters}
        onOpenPasswordPrompt={() => {
          setPendingAuthAction(null);
          setAuthActionDescription('habilitar permisos de edición');
          setIsPasswordPromptOpen(true);
        }}
        onOpenChangePassword={() => handleOpenChangePassword()}
        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        onPrefetchNewReservation={preloadReservationModal}
        onPrefetchCommandPalette={preloadCommandPalette}
        totalReservas={reservations.length}
        conflictsCount={conflictsCount}
        currentUser={currentUser}
        onLogout={handleLogout}
        isFirebaseConnected={isFirebaseConnected}
        isFirebaseSyncing={isFirebaseSyncing}
        lastSyncTime={lastSyncTime ? new Date(lastSyncTime) : null}
        onRetrySync={async () => {
          try {
            const res = await handleSyncAllToFirebase();
            if (res && !res.error) {
              triggerSyncToast('Sincronización con la nube completada con éxito', 'success');
            } else if (res?.error) {
              triggerSyncToast(res.error, 'error');
            }
          } catch (err: any) {
            triggerSyncToast(err?.message || 'Error al conectar con Firestore', 'error');
          }
        }}
      />

      {/* Revalidation Banner for cloud synchronization feedback */}
      <RevalidationBanner isRevalidating={isFirebaseSyncing} />
      {(generalDataPending || agendaDataPending || (dataReadError && !isReadErrorDismissed)) && (
        <div
          role={dataReadError ? 'alert' : 'status'}
          className={`mx-auto w-full max-w-[1680px] px-3 sm:px-6 pt-2`}
        >
          <div
            className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs sm:text-sm shadow-sm ${
              dataReadError
                ? 'bg-amber-50/95 border-amber-200/90 text-amber-900 dark:bg-amber-950/40 dark:border-amber-800/70 dark:text-amber-200'
                : 'bg-slate-50 border-slate-200 text-slate-600 dark:bg-slate-800/70 dark:border-slate-700 dark:text-slate-300'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-medium leading-snug">
                {dataReadError
                  ? !isOnline
                    ? 'Sin conexión a Internet. Comprueba tu red para actualizar las reservas.'
                    : blocksReadError && !readError
                      ? 'No se pudieron confirmar los bloqueos de espacios. Reintenta la carga.'
                    : !!readErrorCode
                      ? (RESERVATION_READ_MESSAGES[readErrorCode] || 'No se pudo conectar con el servidor de reservas. Volveremos a intentar.')
                      : 'No se pudieron actualizar las reservas desde el servidor. Comprueba tu conexión.'
                  : 'Cargando reservas para esta vista...'}
              </span>
              {readError && reservations.length > 0 && (
                <span className="hidden md:inline-flex items-center rounded-full bg-amber-100/90 dark:bg-amber-900/60 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200 shrink-0">
                  Mostrando caché local ({reservations.length})
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {dataReadError && (
                <button
                  type="button"
                  disabled={isRetryingRead}
                  onClick={() => {
                    setIsReadErrorDismissed(false);
                    if (readError) retryRead();
                    if (blocksReadError) retryBlocksRead();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 px-3 py-1.5 text-xs font-semibold text-white transition-colors"
                >
                  {isRetryingRead ? 'Reintentando...' : 'Reintentar'}
                </button>
              )}
              {dataReadError && reservations.length > 0 && !generalDataPending && !agendaDataPending && (
                <button
                  type="button"
                  onClick={() => setIsReadErrorDismissed(true)}
                  className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-900/50 transition-colors"
                >
                  Ocultar
                </button>
              )}
              {(isImportExportModalOpen || isGlobalPrintModalOpen || isFilteredScheduleModalOpen || isGmailDispatchModalOpen) && (
                <button
                  type="button"
                  className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-900/40 underline transition-colors"
                  onClick={() => {
                    setIsImportExportModalOpen(false);
                    setIsGlobalPrintModalOpen(false);
                    setIsFilteredScheduleModalOpen(false);
                    setIsGmailDispatchModalOpen(false);
                  }}
                >
                  Cancelar
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main View Area */}
      <main id="main-content" tabIndex={-1} className={`flex-1 min-w-0 w-full mx-auto outline-none ${
        isAgendaView(currentView)
          ? (currentView === 'daily' || currentView === 'timeline'
            ? 'max-w-none px-1.5 sm:px-2.5 pt-1 pb-1'
            : `${isSidebarHidden ? 'max-w-none' : 'max-w-[1680px]'} px-3 sm:px-6 py-4`)
          : 'max-w-[1680px] px-3 sm:px-4 md:px-6 py-4'
      }`}>
        {isAgendaView(currentView) && <AgendaToolbar
          view={currentView}
          onViewChange={handleAgendaViewChange}
          summary={agendaReadState === 'confirmed' ? `${visiblePeriodCounts.filtered} ${visiblePeriodCounts.filtered === 1 ? 'reserva' : 'reservas'} en ${visiblePeriodLabel}` : `Reservas ${agendaReadState === 'error' ? 'sin confirmar' : 'actualizando'} en ${visiblePeriodLabel}`}
          availabilityHint={dailyAvailabilityHint}
          filtersOpen={isFilterBarOpen} hasActiveFilters={hasActiveFilters}
          activeFiltersCount={activeFiltersCount}
          onToggleFilters={handleToggleFilters}
          onOpenAvailability={handleOpenAvailability}
          onOpenFilteredSchedule={() => setIsFilteredScheduleModalOpen(true)}
          onPrevPeriod={currentView === 'calendar' ? undefined : () => handleDailyDateChange(subDays(selectedDailyDate, 1))}
          onNextPeriod={currentView === 'calendar' ? undefined : () => handleDailyDateChange(addDays(selectedDailyDate, 1))}
          onGoToday={goToToday}
          onBackToMonth={currentView !== 'calendar' ? handleBackToMonth : undefined}
          upcomingReplacementsCount={dueReplacements.length}
          onOpenUpcomingReplacement={dueReplacements.length > 0 ? () => {
            const nextRep = dueReplacements[0];
            setSelectedReservation(nextRep);
            setIsDetailModalOpen(true);
          } : undefined}
        />}
        {isSpaceAvailabilityOpen && (
          <Suspense fallback={<ModalLoadingFallback onClose={() => setIsSpaceAvailabilityOpen(false)} />}>
            <SpaceAvailabilityModal
              initialDate={format(selectedDailyDate, 'yyyy-MM-dd')}
              onClose={() => setIsSpaceAvailabilityOpen(false)}
              onReserve={userCanCreateReservations(currentUser) ? params => {
                setIsSpaceAvailabilityOpen(false);
                openCreateModal(params);
              } : undefined}
            />
          </Suspense>
        )}
        {/* Filter and Search Bar - Kept hidden by default, toggled via Navbar or active filter ribbon */}
        {(isAgendaView(currentView) || currentView === 'analytics') && isFilterBarOpen && (
          <FilterBar
            filters={filters}
            onFilterChange={setFilters}
            onResetFilters={() => setFilters(INITIAL_FILTERS)}
            onClose={() => {
              setIsFilterBarOpen(false);
              (document.getElementById('btn-agenda-filters') || document.getElementById('btn-report-filters'))?.focus();
            }}
            totalFiltered={visiblePeriodCounts.filtered}
            totalAll={visiblePeriodCounts.all}
            periodLabel={visiblePeriodLabel}
            conflictsCount={conflictsCount}
            availableSpaces={spaces}
            availableActivityTypes={activityTypes}
          />
        )}

        {/* Subtle indicator banner when filters are active but panel is kept hidden */}
        {(isAgendaView(currentView) || currentView === 'analytics') && !isFilterBarOpen && (filters.fechaDesde && filters.fechaHasta && filters.fechaDesde > filters.fechaHasta) && (
          <div role="alert" className="mb-3 rounded-lg bg-rose-50 border border-rose-300 px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-2 animate-fadeIn shadow-2xs text-rose-900 font-semibold">
            <div className="flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>La fecha de inicio es posterior a la fecha de término. Corrige las fechas para ver las reservas.</span>
            </div>
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => setIsFilterBarOpen(true)}
                className="min-h-11 text-rose-700 hover:text-rose-900 font-semibold underline"
              >
                Corregir en filtros
              </button>
              <span className="text-rose-300">|</span>
              <button
                type="button"
                onClick={() => setFilters(prev => ({ ...prev, fechaDesde: prev.fechaHasta, fechaHasta: prev.fechaDesde }))}
                className="min-h-11 px-3 bg-rose-600 text-white rounded-lg text-sm font-semibold"
              >
                Invertir fechas
              </button>
            </div>
          </div>
        )}

        {/* Subtle indicator banner when filters are active but panel is kept hidden */}
        {(isAgendaView(currentView) || currentView === 'analytics') && !isFilterBarOpen && hasActiveFilters && !(filters.fechaDesde && filters.fechaHasta && filters.fechaDesde > filters.fechaHasta) && (
          <ActiveFilterSummary
            filters={filters}
            onChange={setFilters}
            onOpen={() => setIsFilterBarOpen(true)}
            onClear={() => setFilters(INITIAL_FILTERS)}
            summary={`${visiblePeriodCounts.filtered} de ${visiblePeriodCounts.all} reservas en ${visiblePeriodLabel}`}
          />
        )}

        {((!generalDataPending && !agendaDataPending) || isAgendaView(currentView)) && <>
        <PendingReservationOperations user={currentUser} />
        {/* Banner de Recuperación de Borrador de Reserva tras Recarga Accidental */}
        {activeDraft && draftNotice.visible && (
          <div
            id="app-active-draft-banner"
            onClickCapture={draftNotice.onInteract}
            onFocusCapture={draftNotice.onInteract}
            className="mb-3 p-2.5 sm:p-3 rounded-2xl bg-amber-50 border-2 border-amber-300 shadow-xs flex flex-wrap items-center justify-between gap-2 animate-fadeIn"
          >
            <div className="flex items-center space-x-2.5">
              <div className="p-2 rounded-xl bg-amber-200 text-amber-900 shrink-0">
                <RotateCcw className="w-4 h-4 text-amber-800" />
              </div>
              <div className="text-xs text-amber-950">
                <span className="font-bold">
                  Borrador de reserva no guardado ({activeDraft.timeAgo}):
                </span>
                <span className="text-amber-900 ml-1">
                  Tenías una reserva en progreso ({activeDraft.summaryLabel}). ¿Deseas reanudar tu edición?
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                id="btn-app-resume-draft"
                onClick={async () => {
                  if (activeDraft.isEditing && activeDraft.targetId) {
                    if (!userCanEditReservations(currentUser)) {
                      triggerSyncToast('Permiso denegado: No tienes autorización para editar reservas (gestión controlada por Cristian Shute).', 'error');
                      return;
                    }
                    let target: Reservation | null = reservations.find((r) => r.id === activeDraft.targetId) || null;
                    if (!target) {
                      try {
                        target = await fetchReservationById(activeDraft.targetId);
                      } catch {
                        target = null;
                      }
                    }
                    if (target) {
                      void prepareReservationEditor(target);
                      return;
                    }
                    removeStoredDraft(activeDraft.key);
                    setActiveDraft(null);
                    triggerSyncToast('La reserva asociada a este borrador ya fue eliminada.', 'info');
                    return;
                  }
                  if (!userCanCreateReservations(currentUser)) {
                    triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
                    return;
                  }
                  openCreateModal();
                }}
                className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 active:scale-95 text-white text-xs font-bold transition shadow-xs flex items-center space-x-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Continuar editando</span>
              </button>
              <button
                type="button"
                id="btn-app-discard-draft"
                onClick={() => {
                  removeStoredDraft(activeDraft.key);
                  setActiveDraft(null);
                }}
                className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-amber-800 hover:text-amber-950 hover:bg-amber-100 transition cursor-pointer"
              >
                Descartar
              </button>
            </div>
          </div>
        )}

        {activeDraft && !isReservationModalOpen && !draftNotice.visible && (
          <button type="button" onClick={draftNotice.reveal} className="mb-3 text-xs font-semibold text-slate-600 underline">Recuperar borrador</button>
        )}

        {/* Banner de Solicitudes de Eliminación en Espera (Para Administradores y Coordinadores) */}
        {isCoordinatorOrAdmin(currentUser) && pendingReservations.length > 0 && currentView !== 'admin' && (
          <div className="mb-3 p-2.5 sm:p-3 rounded-2xl bg-amber-50 border-2 border-amber-300 shadow-xs flex flex-wrap items-center justify-between gap-2 animate-fadeIn">
            <div className="flex items-center space-x-2.5">
              <div className="p-2 rounded-xl bg-amber-200 text-amber-900 shrink-0">
                <Clock className="w-4 h-4 text-amber-800" />
              </div>
              <div className="text-xs text-amber-950">
                <span className="font-bold">
                  {pendingReservations.length === 1
                    ? 'Hay 1 solicitud de eliminación de reserva en espera de autorización.'
                    : `Hay ${pendingReservations.length} solicitudes de eliminación de reservas en espera de autorización.`}
                </span>
                <span className="hidden sm:inline text-amber-900 ml-1">
                  Requiere revisión y aprobación de un Administrador o Coordinador.
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsPendingDeletionsModalOpen(true)}
              className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 active:scale-95 text-white text-xs font-bold transition shadow-xs flex items-center space-x-1.5 cursor-pointer"
            >
              <span>Revisar Solicitudes</span>
              <span className="bg-white text-amber-900 text-[10px] font-black px-1.5 py-0.2 rounded-full">
                {pendingReservations.length}
              </span>
            </button>
          </div>
        )}

        {isDeleteDayModalOpen && userCanDeleteReservations(currentUser) && (
          <Suspense fallback={<ModalLoadingFallback onClose={() => setIsDeleteDayModalOpen(false)} />}>
            <DeleteDayReservationsModal initialDate={format(selectedDailyDate, 'yyyy-MM-dd')}
              onClose={() => setIsDeleteDayModalOpen(false)} onConfirm={handleDeleteDay} />
          </Suspense>
        )}

        {currentView === 'calendar' && (
          agendaReadState === 'loading' && isInitialLoading ? (
            <CalendarSkeleton />
          ) : (
            <Suspense fallback={<CalendarSkeleton />}>
              <CalendarView
                reservations={filteredReservations}
                allReservations={historicalAgenda.reservations}
                agendaReadState={agendaReadState}
                showTodayButton={false}
                spaces={spaces}
                selectedDate={selectedDailyDate}
                spaceBlocks={spaceBlocks}
                onVisibleMonthChange={setSelectedDailyDate}
                onSelectedDateChange={setSelectedDailyDate}
                onLoadHistoricalMonth={reservationReadScope ? undefined : loadHistoricalMonth}
                isHistoricalLoading={isHistoricalLoading}
                onNavigateToDay={handleCalendarNavigateToDay}
                onSelectReservation={handleCalendarSelectReservation}
                onEditReservation={
                  !currentUser || userCanEditReservations(currentUser)
                    ? (r) => { requireAuth(() => void prepareReservationEditor(r), 'editar esta reserva'); }
                    : undefined
                }
                onNewReservationForDate={handleCalendarNewReservationForDate}
                canCreateReservations={!currentUser || userCanCreateReservations(currentUser)}
              />
            </Suspense>
          )
        )}

        {(currentView === 'timeline' || currentView === 'daily') && (
          agendaReadState !== 'confirmed' ? (
            <div><p className="mb-3 text-sm font-semibold text-slate-700">{formatDateDDMMYYYY(selectedDailyDate)}</p><TimelineSkeleton /></div>
          ) : (
            <Suspense fallback={<TimelineSkeleton />}>
              <DailyUsageView
              comparisonSpaces={comparisonSpaces}
              onComparisonSpacesChange={setComparisonSpaces}
              reservations={filteredReservations}
              allReservations={reservations}
              reservationDateIndex={agendaDateIndex}
              allReservationDateIndex={allAgendaDateIndex}
              conflictReservationIds={conflictReservationIds}
              globalFilters={filters}
              onFilterChange={setFilters}
              onClearGlobalFilters={handleClearGlobalFilters}
              spaces={spaces}
              selectedDate={selectedDailyDate}
              initialDate={selectedDailyDate}
              onDateChange={handleDailyDateChange}
              spaceBlocks={spaceBlocks}
              onNavigateToMaintenance={handleNavigateToMaintenanceTab}
              onSelectReservation={handleSelectReservationDetail}
              onDuplicateReservation={(r) => {
                handleDuplicateReservation(r);
              }}
              onReplaceReservation={handleStartReplacement}
              onEditReservation={(r) => { requireAuth(() => void prepareReservationEditor(r), 'editar esta reserva'); }}
              onDeleteReservation={(id, isSeries, seriesId) => {
                return requireAuth(() => handleDelete(id, isSeries, seriesId), 'eliminar esta reserva');
              }}
              onRequestDelete={(r) => {
                requireAuth(() => handleRequestDelete(r), 'eliminar esta reserva');
              }}
              onNewReservationWithSlot={(space, date, start, end) => {
                requireAuth(() => {
                  if (!userCanCreateReservations(currentUser)) {
                    triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
                    return;
                  }
                  const isEarly = !start || start < '08:30';
                  const safeStart = isEarly ? '08:30' : start;
                  const safeEnd = isEarly
                    ? (end && end > '08:30' && end !== '09:00' ? end : '09:30')
                    : (end || '10:00');
                  openCreateModal({ date, space, startTime: safeStart, endTime: safeEnd });
                }, 'crear una reserva en este horario');
              }}
              onUpdateReservation={(target) => {
                if (!userCanEditReservations(currentUser) || pendingSeriesMove) {
                  triggerSyncToast('No tienes permiso para mover reservas o hay un movimiento pendiente.', 'error');
                  return false;
                }
                const original = reservations.find(r => r.id === target.id);
                if (!original || (original.version || 0) !== (target.version || 0)) {
                  triggerSyncToast('La reserva cambió. Recarga la agenda antes de moverla.', 'error'); return false;
                }
                if (isRecurringSeriesReservation(original)) {
                  return new Promise<boolean>(resolve => setPendingSeriesMove({ original, target, resolve }));
                }
                return handleMoveReservation(original, target, 'single');
              }}
              onReorderSpaces={(newSpaces) => {
                handleReorderSpaces(newSpaces);
              }}
            />
            </Suspense>
          )
        )}

        {currentView === 'mobile' && (
          agendaReadState !== 'confirmed' ? (
            <div><p className="mb-3 text-sm font-semibold text-slate-700">{formatDateDDMMYYYY(selectedDailyDate)}</p><TimelineSkeleton /></div>
          ) : (
            <Suspense fallback={<TimelineSkeleton />}>
              <MobileAgendaView
              reservations={filteredReservations}
              allReservations={reservations}
              reservationDateIndex={agendaDateIndex}
              allReservationDateIndex={allAgendaDateIndex}
              conflictReservationIds={conflictReservationIds}
              spaces={spaces}
              spaceBlocks={spaceBlocks}
              selectedDate={selectedDailyDate}
              onDateChange={handleDailyDateChange}
              onSelectReservation={handleSelectReservationDetail}
              onEditReservation={(r) => { requireAuth(() => void prepareReservationEditor(r), 'editar esta reserva'); }}
              onDuplicateReservation={(r) => {
                handleDuplicateReservation(r);
              }}
              onReplaceReservation={handleStartReplacement}
              onDeleteReservation={(id, isSeries, seriesId) => {
                return requireAuth(() => handleDelete(id, isSeries, seriesId), 'eliminar esta reserva');
              }}
              onRequestDelete={(r) => {
                requireAuth(() => handleRequestDelete(r), 'eliminar esta reserva');
              }}
              onNewReservationForDate={handleCalendarNewReservationForDate}
              onOpenRating={(r, rating) => {
                handleOpenRatingModal(r, rating);
              }}
              ratings={ratings}
              currentUser={currentUser}
              onSwitchToDesktopView={handleSwitchToDesktopView}
            />
            </Suspense>
          )
        )}

        {currentView === 'spaces' && (
          <Suspense fallback={<PageLoadingSkeleton label="Cargando panel de espacios…" />}>
            <SpaceDashboard
              currentUser={currentUser}
              onDistributionCommitted={rows => {
                setReservations(previous => {
                  const merged = new Map(previous.map(row => [row.id, row]));
                  rows.forEach(row => merged.set(row.id, row));
                  return [...merged.values()].sort(compareReservationsByDate);
                });
                triggerSyncToast(`Distribución confirmada: ${rows.length} actividades guardadas.`, 'success');
              }}
              reservations={reservations}
              spaces={spaces}
              spaceBlocks={spaceBlocks}
              onSelectSpace={(spaceName) => {
                setFilters({ ...filters, espacio: spaceName });
                if (isMobileDevice()) {
                  setCurrentView('mobile');
                } else {
                  setCurrentView('daily');
                }
              }}
              onNewReservationForSpace={(spaceName, dateStr, startTime, endTime) => {
                requireAuth(() => {
                  if (!userCanCreateReservations(currentUser)) {
                    triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
                    return;
                  }
                  setEditingReservation(null);
                  setIsDuplicating(false);
                  setPrefillSpace(spaceName);
                  setPrefillDate(dateStr || format(new Date(), 'yyyy-MM-dd'));
                  setPrefillStartTime(startTime || '10:00');
                  setPrefillEndTime(endTime || '11:00');
                  setIsReservationModalOpen(true);
                }, 'crear una reserva en este espacio');
              }}
              onSelectReservation={(r) => {
                setSelectedReservation(r);
                setIsDetailModalOpen(true);
              }}
            />
          </Suspense>
        )}

        {currentView === 'analytics' && (
          <Suspense fallback={<PageLoadingSkeleton label="Cargando informes…" />}>
            <AnalyticsView
              reservations={hasActiveFilters ? filteredReservations : reservations}
              spaces={spaces}
              activityTypes={activityTypes}
              hasActiveFilters={hasActiveFilters}
              filtersOpen={isFilterBarOpen}
              onOpenFilters={() => {
                setIsFilterBarOpen(!isFilterBarOpen);
                if (!isFilterBarOpen) requestAnimationFrame(() => document.getElementById('filter-search-input')?.focus());
              }}
              onOpenSpaceAgenda={space => {
                setFilters(previous => ({ ...previous, espacio: space }));
                setIsFilterBarOpen(true);
                startTransition(() => setCurrentView('mobile'));
              }}
            />
          </Suspense>
        )}

        {currentView === 'ratings' && (
          <Suspense fallback={<PageLoadingSkeleton label="Cargando calificaciones…" />}>
            <RatingsDashboardView
              reservations={reservations}
              ratings={ratings}
              currentUser={currentUser}
              onOpenRatingModal={handleOpenRatingModal}
              onDeleteRating={handleDeleteRating}
            />
          </Suspense>
        )}

        {currentView === 'conflicts' && (
          <Suspense fallback={<PageLoadingSkeleton label="Cargando conflictos…" />}>
            <ConflictsView
              reservations={reservations}
              spaces={spaces}
              spaceBlocks={spaceBlocks}
              equipmentList={equipment}
              onSelectReservation={(r) => {
                setSelectedReservation(r);
                setIsDetailModalOpen(true);
              }}
              onEditReservation={userCanEditReservations(currentUser) ? (r, suggestion) => {
                requireAuth(() => void prepareReservationEditor(r, suggestion), 'editar esta reserva');
              } : undefined}
            />
          </Suspense>
        )}

        {(currentView === 'admin' || currentView === 'directory' || currentView === 'maintenance') && (
          <Suspense fallback={<PageLoadingSkeleton label="Cargando administración…" />}>
            <AdminView
              spaces={spaces}
              loanTypes={loanTypes}
              activityTypes={activityTypes}
              equipmentList={equipment}
              users={userAccounts}
              lastSyncTime={lastSyncTime}
              currentUser={currentUser}
              reservations={reservations}
              spaceBlocks={spaceBlocks}
              ratings={ratings}
              initialTab={currentView === 'directory' ? 'applicants' : currentView === 'maintenance' ? 'maintenance' : adminSubTab}
              onTabChange={setAdminSubTab}
              onLogout={handleLogout}
              onSaveSpace={(space) => requireAuth(() => handleSaveSpace(space), 'guardar espacio')}
              onDeleteSpace={(id) => requireAuth(() => handleDeleteSpace(id), 'eliminar espacio')}
              onSaveLoanType={(loan) => requireAuth(() => handleSaveLoanType(loan), 'guardar tipo de préstamo')}
              onDeleteLoanType={(id) => requireAuth(() => handleDeleteLoanType(id), 'eliminar tipo de préstamo')}
              onSaveActivityType={(act) => requireAuth(() => handleSaveActivityType(act), 'guardar tipo de actividad')}
              onDeleteActivityType={(id) => requireAuth(() => handleDeleteActivityType(id), 'eliminar tipo de actividad')}
              onSaveEquipment={(item) => requireAuth(() => handleSaveEquipment(item), 'guardar equipamiento')}
              onDeleteEquipment={(id) => requireAuth(() => handleDeleteEquipment(id), 'eliminar equipamiento')}
              onResetEquipment={() => requireAuth(handleResetEquipment, 'restablecer inventario de equipamiento')}
              onSaveUser={(user, orig) => requireAuth(() => handleSaveUser(user, orig), 'guardar usuario')}
              onDeleteUser={async (username) => {
                return await requireAuth(() => handleDeleteUser(username), 'eliminar usuario') || { success: false, message: 'Debes iniciar sesión.' };
              }}
              onResetUsers={() => requireAuth(handleResetUsers, 'restablecer usuarios')}
              onResetDefaults={() => requireAuth(handleResetDefaults, 'restablecer configuración')}
              onReorderSpaces={(newSpaces) => requireAuth(() => handleReorderSpaces(newSpaces), 'reordenar espacios')}
              onDeleteAllHolidays={handleDeleteAllHolidays}
              onOpenChangePassword={(usr) => handleOpenChangePassword(usr)}
              onOpenImportExport={() => setIsImportExportModalOpen(true)}
              onSaveBlock={async (block) => {
                await requireAuth(async () => {
                  await handleSaveBlock(block);
                }, 'guardar bloqueo de espacio');
              }}
              onSaveBlocksBatch={async (blocksBatch) => {
                await requireAuth(async () => {
                  await handleSaveBlocksBatch(blocksBatch);
                }, 'guardar lote de bloqueos');
              }}
              onDeleteBlock={async (id) => {
                await requireAuth(async () => {
                  await handleDeleteBlock(id);
                }, 'eliminar bloqueo de espacio');
              }}
              onSelectReservation={(r) => {
                setSelectedReservation(r);
                setIsDetailModalOpen(true);
              }}
              onNewReservationForApplicant={(applicant) => {
                requireAuth(() => {
                  if (!userCanCreateReservations(currentUser)) {
                    triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
                    return;
                  }
                  setEditingReservation(null);
                  setIsDuplicating(false);
                  setPrefillSpace(applicant.espaciosMasUsados?.[0]?.espacio || '');
                  setPrefillDate(format(new Date(), 'yyyy-MM-dd'));
                  setPrefillStartTime('10:00');
                  setPrefillEndTime('11:00');
                  setPrefillResponsable(applicant.responsable || '');
                  setPrefillRut(applicant.rut || '');
                  setPrefillPhone(applicant.telefonoContacto || '');
                  setPrefillEmail(applicant.emailContacto || '');
                  setIsReservationModalOpen(true);
                }, 'crear una reserva para este solicitante');
              }}
              onOpenGmailDispatch={(date) => openGmailDispatchModal(date)}
              onSaveReservation={async (reserva, generateSeries, explicitSlots, updateWholeSeries) => {
                let success = false;
                await requireAuth(async () => {
                  success = await handleCreateOrUpdate(reserva, generateSeries, explicitSlots, updateWholeSeries);
                }, 'guardar actividad recurrente');
                return success;
              }}
              onRequestDelete={handleRequestDelete}
              onDeleteReservation={async (id, seriesId) => {
                await requireAuth(async () => {
                  await handleDelete(id, !!seriesId, seriesId);
                }, 'eliminar actividad recurrente');
              }}
              onEditReservation={(r) => { requireAuth(() => void prepareReservationEditor(r), 'editar esta reserva'); }}
            />
          </Suspense>
        )}
        </>}
      </main>

      {/* Application Footer with 'Última actualización: [Fecha/Hora]' */}
      <AppFooter
        lastSyncTime={lastSyncTime}
        isSyncing={isFirebaseSyncing}
        isFirebaseConnected={isFirebaseConnected}
        totalReservations={reservations.length}
        onManualSync={async () => {
          if (!canWrite) {
            retryRead();
            return;
          }
          try {
            const res = await handleSyncAllToFirebase();
            if (res && !res.error) {
              triggerSyncToast('Sincronización con la nube completada con éxito', 'success');
            } else if (res?.error) {
              triggerSyncToast(res.error, 'error');
            }
          } catch (err: any) {
            triggerSyncToast(err?.message || 'Error al conectar con Firestore', 'error');
          }
        }}
      />

      {/* Modals */}
      {contextMenuState && (
        <Suspense fallback={null}>
          <ReservationContextMenu
          reservation={
            contextMenuState.reservation
              ? (reservations.find(r => r.id === contextMenuState.reservation?.id) || contextMenuState.reservation)
              : null
          }
          calendarContext={contextMenuState.calendarContext || null}
          x={contextMenuState.x}
          y={contextMenuState.y}
          currentUser={currentUser}
          existingRating={
            contextMenuState.reservation
              ? (ratings.find((rt) => rt.reservationId === contextMenuState.reservation?.id) || null)
              : null
          }
          isFilterBarOpen={isFilterBarOpen}
          onClose={() => setContextMenuState(null)}
          onViewDetails={(r) => {
            setSelectedReservation(r);
            setIsDetailModalOpen(true);
          }}
          onEdit={(r) => {
            requireAuth(() => void prepareReservationEditor(r), 'editar esta reserva');
          }}
          onReplace={handleStartReplacement}
          onDuplicate={(r) => {
            handleDuplicateReservation(r);
          }}
          onOpenRating={(r, rating) => {
            handleOpenRatingModal(r, rating);
          }}
          onViewRelated={async (id) => {
            try {
              const related = reservations.find(r => r.id === id) || await fetchReservationById(id);
              if (!related) throw new Error('La actividad relacionada ya no existe.');
              setSelectedReservation(related);
              setIsDetailModalOpen(true);
            } catch (error: any) {
              triggerSyncToast(error.message || 'No se pudo consultar la actividad relacionada.', 'error');
            }
          }}
          onDelete={(id, isSeries, seriesId) => {
            if (!userCanDeleteReservations(currentUser)) {
              const target = reservations.find((r) => r.id === id);
              if (target) handleRequestDelete(target);
              return;
            }
            return requireAuth(() => handleDelete(id, isSeries, seriesId), 'eliminar esta reserva');
          }}
          onRequestDelete={(r) => {
            requireAuth(() => handleRequestDelete(r), 'eliminar esta reserva');
          }}
          onCreateReservation={({ date, space, startTime, endTime }) => {
            requireAuth(() => {
              if (!userCanCreateReservations(currentUser)) {
                triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
                return;
              }
              if (!enabledSpaces.length) {
                triggerSyncToast('No hay espacios activos. Activa o crea un espacio en Administración.', 'warning');
                return;
              }
              setEditingReservation(null);
              setIsDuplicating(false);
              setPrefillDate(date);
              const resolvedSpace =
                (space && enabledSpaces.some((s) => s.name === space) ? space : undefined) ||
                (enabledSpaces.some((s) => s.name === filters.espacio) ? filters.espacio : enabledSpaces[0]?.name || '');
              setPrefillSpace(resolvedSpace);
              const isEarly = !startTime || startTime < '08:30';
              const safeStart = isEarly ? '08:30' : startTime;
              const safeEnd = isEarly
                ? (endTime && endTime > '08:30' && endTime !== '09:00' ? endTime : '09:30')
                : (endTime || '10:00');
              setPrefillStartTime(safeStart);
              setPrefillEndTime(safeEnd);
              setIsReservationModalOpen(true);
            }, 'crear una reserva en esta fecha');
          }}
          onNavigateToDay={(dateStr) => {
            const targetDate = parseDateToNoon(dateStr);
            setSelectedDailyDate(targetDate);
            const nextView: ViewMode = isMobileDevice() ? 'mobile' : 'daily';
            persistViewPreference(nextView);
            setCurrentView(nextView);
          }}
          onSwitchToMonthView={(dateStr) => {
            const targetDate = parseDateToNoon(dateStr);
            setSelectedDailyDate(targetDate);
            persistViewPreference('calendar');
            setCurrentView('calendar');
          }}
          onGoToday={() => {
            setSelectedDailyDate(new Date());
          }}
          onOpenPrintModal={(dateStr) => {
            setGlobalPrintInitialDate(dateStr);
            setIsGlobalPrintModalOpen(true);
          }}
          onOpenGmailDispatch={(dateStr) => {
            openGmailDispatchModal(dateStr);
          }}
          onOpenCommandPalette={() => {
            setIsCommandPaletteOpen(true);
          }}
          onToggleFilters={() => {
            setIsFilterBarOpen((prev) => !prev);
          }}
          onDeleteDay={
            userCanDeleteReservations(currentUser)
              ? (dateStr) => {
                  setSelectedDailyDate(parseDateToNoon(dateStr));
                  setIsDeleteDayModalOpen(true);
                }
              : undefined
          }
        />
        </Suspense>
      )}
      {pendingSeriesMove && <Suspense fallback={<ModalLoadingFallback onClose={() => { pendingSeriesMove.resolve(false); setPendingSeriesMove(null); }} />}>
        <RecurringMoveScopeModal original={pendingSeriesMove.original} target={pendingSeriesMove.target}
          onCancel={() => { pendingSeriesMove.resolve(false); setPendingSeriesMove(null); }}
          onConfirm={async scope => {
            const success = await handleMoveReservation(pendingSeriesMove.original, pendingSeriesMove.target, scope);
            if (success) { pendingSeriesMove.resolve(true); setPendingSeriesMove(null); }
            return success;
          }} />
      </Suspense>}
      {replacementReminder && <Suspense fallback={<ModalLoadingFallback onClose={() => acknowledgeReplacementReminder(replacementReminder)} />}>
        <ReplacementReminderModal key={replacementReminder.id} replacement={replacementReminder}
          original={replacementReservations.find(r => r.id === replacementReminder.reemplazaReservaId)}
          pendingCount={replacementReminderCount}
          onAcknowledge={() => acknowledgeReplacementReminder(replacementReminder)}
          onViewActivity={() => {
            acknowledgeReplacementReminder(replacementReminder);
            setSelectedReservation(replacementReminder);
            setIsDetailModalOpen(true);
          }} />
      </Suspense>}
      {isReservationModalOpen && (isEditorReadyToMount || (!editingReservation && !replacementSource)) && (
        <Suspense fallback={<ModalLoadingFallback
          label={!editingReservation && !replacementSource && prefillDate && prefillSpace
            ? `Abriendo nueva reserva · ${formatDateDDMMYYYY(prefillDate)} · ${prefillSpace} · ${prefillStartTime}–${prefillEndTime}`
            : undefined}
          onClose={() => setIsReservationModalOpen(false)}
        />}>
          <ReservationModal
            replacementSource={replacementSource}
            suggestedSlot={!isDuplicating && !replacementSource && editorSuggestion?.reservationId === editingReservation?.id
              ? editorSuggestion?.slot : undefined}
            isOpen={isReservationModalOpen}
            onClose={() => {
              setIsReservationModalOpen(false);
              setReplacementSource(null);
              setEditorSuggestion(null);
              setEditorSeriesRows([]);
              setContextMenuState(null);
              setEditingReservation(null);
              setIsDuplicating(false);
              setPrefillDate('');
              setPrefillSpace('');
              setPrefillStartTime('10:00');
              setPrefillEndTime('11:00');
              setPrefillResponsable('');
              setPrefillRut('');
              setPrefillPhone('');
              setPrefillEmail('');
            }}
            onSave={handleCreateOrUpdate}
            onDelete={handleDelete}
            onRequestDelete={handleRequestDelete}
            editingReservation={
              editingReservation
                ? (!isDuplicating
                    ? (reservationEditorRows.find(r => r.id === editingReservation.id) || editingReservation)
                    : editingReservation)
                : null
            }
            isDuplicating={isDuplicating}
            onDuplicateReservation={handleDuplicateReservation}
            allReservations={replacementSource ? reservationEditorRows.filter(r => r.id !== replacementSource.id) : reservationEditorRows}
            confirmedAgendaRange={isReadScopeReady && !reservationReadScope && !readError
              ? { startDate: getActiveWindowStartDate(), endDate: '9999-12-31' }
              : null}
            areSpaceBlocksReady={isBlocksReadReady}
            hasSpaceBlocksReadError={blocksReadError}
            onRetrySpaceBlocksRead={retryBlocksRead}
            availableSpaces={spaces}
            availableLoanTypes={loanTypes}
            availableActivityTypes={activityTypes}
            availableEquipment={equipment}
            ratings={ratings}
            spaceBlocks={spaceBlocks}
            currentUser={currentUser}
            initialDate={prefillDate}
            initialSpace={prefillSpace}
            initialStartTime={prefillStartTime}
            initialEndTime={prefillEndTime}
            initialResponsable={prefillResponsable}
            initialRut={prefillRut}
            initialPhone={prefillPhone}
            initialEmail={prefillEmail}
          />
        </Suspense>
      )}

      {isDetailModalOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={() => setIsDetailModalOpen(false)} />}>
          <ReservationDetailModal
            onSetReplacementActive={async (selected, active) => {
              if (!userCanEditReservations(currentUser)) return;
              const linkedId = selected.reemplazaReservaId || selected.reemplazadaPorReservaId;
              if (!linkedId) return;
              const ids = [selected.id, linkedId];
              const updatePair = (rows: (Reservation | null)[]) => {
                const byId = new Map(rows.filter((r): r is Reservation => !!r).map(r => [r.id, r]));
                setReservations(prev => [...prev.filter(r => !ids.includes(r.id)), ...byId.values()].sort(compareReservationsByDate));
                setSelectedReservation(prev => prev && ids.includes(prev.id) ? byId.get(prev.id) || null : prev);
              };
              try {
                const related = reservations.find(r => r.id === linkedId) || await fetchReservationById(linkedId);
                const pair = setReplacementActive(selected, related, active);
                const target = active ? pair[1] : pair[0];
                if (checkSingleConflict(target, reservations, ids).length) {
                  throw new Error(`Horario ocupado en ${target.espacio}, ${target.fecha}, de ${target.horaInicio} a ${target.horaFin}.`);
                }
                const result = await saveReservationsBatch(pair, {
                  intent: 'update', requireAtomic: true,
                  expectedVersions: Object.fromEntries(pair.map(r => [r.id, r.version ?? 0])),
                });
                updatePair(result.reservations);
                triggerSyncToast(active ? 'Reemplazo reactivado.' : 'Reserva original reactivada.', 'success');
              } catch (error) {
                triggerSyncToast(error instanceof Error ? error.message : 'No se pudo cambiar el reemplazo.', 'error');
                try {
                  updatePair(await Promise.all(ids.map(fetchReservationById)));
                } catch {
                  // A failed refresh must preserve the last known agenda.
                }
              }
            }}
            onReplace={(r) => {
              if (!userCanCreateReservations(currentUser) || !userCanEditReservations(currentUser) || !canReplaceOccurrence(r)) return;
              setReplacementSource(r);
              setEditingReservation(null);
              setIsDuplicating(false);
              setPrefillDate(r.fecha);
              setPrefillSpace(r.espacio);
              setPrefillStartTime(r.horaInicio);
              setPrefillEndTime(r.horaFin);
              setPrefillResponsable(r.responsable);
              setPrefillRut(r.rut || '');
              setPrefillPhone(r.telefonoContacto || '');
              setPrefillEmail(r.emailContacto || '');
              setIsDetailModalOpen(false);
              setIsReservationModalOpen(true);
            }}
            onViewRelated={async (id) => {
              try {
                const related = await fetchReservationById(id);
                if (!related) throw new Error('La actividad relacionada ya no existe.');
                setSelectedReservation(related);
              } catch (error: any) {
                triggerSyncToast(error.message || 'No se pudo consultar la actividad relacionada.', 'error');
              }
            }}
            isOpen={isDetailModalOpen}
            reservation={
              selectedReservation
                ? (reservations.find(r => r.id === selectedReservation.id) || selectedReservation)
                : null
            }
            allReservations={reservations}
            onMergeReservations={handleMergeReservations}
            currentUser={currentUser}
            existingRating={
              selectedReservation
                ? ratings.find((rt) => rt.reservationId === selectedReservation.id) || null
                : null
            }
            onOpenRatingModal={handleOpenRatingModal}
            onClose={() => {
              setIsDetailModalOpen(false);
              setSelectedReservation(null);
            }}
            onUpdateReservation={async (updated) => {
              if (!userCanEditReservations(currentUser)) {
                triggerSyncToast('Permiso denegado: No tienes autorización para modificar reservas (gestión controlada por Cristian Shute).', 'error');
                return false;
              }
              try {
                const previous = reservations.find((r) => r.id === updated.id) || selectedReservation;
                const isReactivating = previous?.estado === 'cancelada' && (updated.estado || 'activa') === 'activa';
                if (isReactivating) {
                  const slotConflicts = checkSingleConflict(updated, reservations, [updated.id]);
                  if (slotConflicts.length > 0) {
                    triggerSyncToast(
                      `No se puede reactivar: horario ocupado por "${slotConflicts[0].tipoActividad}" (${slotConflicts[0].horaInicio}–${slotConflicts[0].horaFin}).`,
                      'error',
                    );
                    return false;
                  }
                  const blockConflicts = findMaintenanceBlockConflicts([updated], spaceBlocks);
                  if (blockConflicts.length > 0) {
                    triggerSyncToast(formatBlockConflictMessage(blockConflicts[0]), 'error');
                    return false;
                  }
                }
                const result = await saveReservation(updated);
                const confirmed = result.reservations[0];
                setReservations((prev) =>
                  prev.map((r) => (r.id === confirmed.id ? confirmed : r)).sort(compareReservationsByDate)
                );
                setSelectedReservation(confirmed);
                if (previous?.estado !== confirmed.estado) {
                  triggerSyncToast(
                    confirmed.estado === 'cancelada'
                      ? 'Reserva cancelada y horario liberado.'
                      : 'Reserva reactivada correctamente.',
                    'success',
                  );
                }
                return true;
              } catch (error: any) {
                triggerSyncToast(error.message || 'No se pudo actualizar la reserva.', 'error');
                return false;
              }
            }}
            onEdit={(r) => { requireAuth(() => void prepareReservationEditor(r), 'editar esta reserva'); }}
            onDuplicate={(r) => {
              handleDuplicateReservation(r);
            }}
            onDelete={(id, isSeries, seriesId) => {
              if (!userCanDeleteReservations(currentUser)) {
                const target = reservations.find((r) => r.id === id);
                if (target) handleRequestDelete(target);
                return;
              }
              return requireAuth(() => handleDelete(id, isSeries, seriesId), 'eliminar esta reserva');
            }}
            onRequestDelete={(r) => {
              handleRequestDelete(r);
            }}
            onAuthorizeDelete={handleAuthorizeDelete}
            onRejectDeleteRequest={handleRejectDeleteRequest}
          />
        </Suspense>
      )}

      {/* Modal de Creación Rápida desde Texto / WhatsApp / Correo (IA + Detector Local) */}
      {isQuickRequestOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={() => setIsQuickRequestOpen(false)} />}>
          <QuickRequestCreatorModal
            isOpen={isQuickRequestOpen}
            onClose={() => setIsQuickRequestOpen(false)}
            defaultDate={format(selectedDailyDate || new Date(), 'yyyy-MM-dd')}
            availableSpaces={enabledSpaces}
            availableActivityTypes={activityTypes}
            availableLoanTypes={loanTypes}
            availableEquipment={equipment}
            allReservations={reservations}
            spaceBlocks={spaceBlocks}
            onCreateDirectly={async (reserva, generateSeries, seriesDates) => {
              const ok = await handleCreateOrUpdate(reserva, generateSeries, seriesDates);
              if (ok !== false) setIsQuickRequestOpen(false);
              return ok;
            }}
            onOpenInFullForm={(parsed) => {
              setIsQuickRequestOpen(false);
              openCreateModal({
                date: parsed.fecha || format(selectedDailyDate || new Date(), 'yyyy-MM-dd'),
                space: parsed.espacio || enabledSpaces[0]?.name,
                startTime: parsed.horaInicio || '10:00',
                endTime: parsed.horaFin || '11:00',
                responsable: parsed.responsable || undefined,
                rut: parsed.rut || undefined,
                phone: parsed.telefonoContacto || undefined,
                email: parsed.emailContacto || undefined,
              });
            }}
          />
        </Suspense>
      )}

      {/* Container modularizado para todos los modales auxiliares de la aplicación */}
      <AppModalsContainer
        currentUser={currentUser}
        equipment={equipment}
        spaceBlocks={spaceBlocks}
        reservations={reservations}
        spaces={spaces}
        activityTypes={activityTypes}
        loanTypes={loanTypes}
        isRatingModalOpen={isRatingModalOpen}
        ratingTargetReservation={ratingTargetReservation}
        editingRating={editingRating}
        onCloseRatingModal={() => {
          setIsRatingModalOpen(false);
          setRatingTargetReservation(null);
          setEditingRating(null);
        }}
        onSaveRating={handleSaveRating}
        isDeleteModalOpen={isDeleteModalOpen}
        deleteTargetReservation={deleteTargetReservation}
        onCloseDeleteModal={() => {
          setIsDeleteModalOpen(false);
          setDeleteTargetReservation(null);
        }}
        onConfirmDeleteSingle={handleConfirmDeleteSingle}
        onConfirmDeleteSeries={handleConfirmDeleteSeries}
        onConfirmDeleteScope={handleConfirmDeleteScope}
        onClearParticipants={handleClearParticipants}
        onSubmitDeleteRequest={handleSubmitDeleteRequest}
        onAuthorizeDelete={handleAuthorizeDelete}
        onRejectDeleteRequest={handleRejectDeleteRequest}
        isPendingDeletionsModalOpen={isPendingDeletionsModalOpen && pendingReservationsReady && !generalDataPending}
        pendingReservations={pendingReservations}
        onClosePendingDeletionsModal={() => setIsPendingDeletionsModalOpen(false)}
        onSelectPendingReservation={(res) => {
          setSelectedReservation(res);
          setIsDetailModalOpen(true);
        }}
        isImportExportModalOpen={isImportExportModalOpen && !generalDataPending}
        filteredExportReservations={hasActiveFilters ? filteredReservations : undefined}
        onCloseImportExportModal={() => setIsImportExportModalOpen(false)}
        onImportReservations={handleImportReservations}
        onSyncAllToFirebase={canWrite ? handleSyncAllToFirebase : async () => {
          retryRead();
          return { count: 0, skipped: true };
        }}
        onRestoreFromBackup={(restored) => {
          setReservations(restored);
        }}
        isAuditLogOpen={isAuditLogOpen}
        auditLogs={auditLogs}
        hasMoreAuditLogs={hasMoreAuditLogs}
        onLoadMoreAuditLogs={loadMoreAuditLogs}
        onCloseAuditLog={() => setIsAuditLogOpen(false)}
        onReservationsChanged={async () => {
          const fresh = getLocalCache();
          setReservations(fresh);
        }}
        conflictReportData={conflictReportData}
        onCloseConflictReport={() => setConflictReportData((prev) => ({ ...prev, isOpen: false }))}
        isGlobalPrintModalOpen={isGlobalPrintModalOpen && !generalDataPending}
        globalPrintInitialDate={globalPrintInitialDate}
        onClosePrintModal={() => {
          setIsGlobalPrintModalOpen(false);
          setGlobalPrintInitialDate(undefined);
        }}
        isFilteredScheduleModalOpen={isFilteredScheduleModalOpen && !generalDataPending}
        onCloseFilteredScheduleModal={() => setIsFilteredScheduleModalOpen(false)}
        isNotificationCenterOpen={isNotificationCenterOpen}
        onCloseNotificationCenter={() => setIsNotificationCenterOpen(false)}
        onNavigateToView={(view) => setCurrentView(view)}
        onSelectReservationFromNotification={(resId) => {
          const found = reservations.find((r) => r.id === resId);
          if (found) {
            setSelectedReservation(found);
            setIsDetailModalOpen(true);
          }
        }}
        isPasswordPromptOpen={isPasswordPromptOpen}
        authActionDescription={authActionDescription}
        onClosePasswordPrompt={() => {
          setIsPasswordPromptOpen(false);
          setPendingAuthAction(null);
        }}
        onAuthSuccess={handleAuthSuccess}
        isChangePasswordOpen={isChangePasswordOpen}
        passwordTargetUser={passwordTargetUser}
        onCloseChangePassword={() => {
          setIsChangePasswordOpen(false);
          setPasswordTargetUser(null);
        }}
        onPasswordChanged={(updatedUser) => {
          const freshUsers = getAllAuthorizedUsers();
          setUserAccounts(freshUsers);
          if (
            updatedUser &&
            currentUser &&
            updatedUser.username.toLowerCase() === currentUser.username.toLowerCase()
          ) {
            setCurrentUser(updatedUser);
            updateStoredAuthUser(updatedUser);
          }
        }}
        isGmailDispatchModalOpen={isGmailDispatchModalOpen && !generalDataPending}
        gmailDispatchInitialDate={gmailDispatchInitialDate}
        gmailDispatchFilterMode={gmailDispatchFilterMode}
        gmailDispatchReservationId={gmailDispatchReservationId}
        onCloseGmailDispatch={() => {
          setIsGmailDispatchModalOpen(false);
          setGmailDispatchInitialDate(undefined);
          setGmailDispatchFilterMode(undefined);
          setGmailDispatchReservationId(undefined);
        }}
      />

      {/* Global Quick Search & Command Palette (Ctrl+K / Cmd+K / /) */}
      {isCommandPaletteOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={() => setIsCommandPaletteOpen(false)} />}>
          <GlobalCommandPalette
            isOpen={isCommandPaletteOpen}
            onClose={() => setIsCommandPaletteOpen(false)}
            reservations={reservations}
            spaces={spaces}
            onSelectReservation={(r) => {
              setSelectedReservation(r);
              setIsDetailModalOpen(true);
            }}
            onNavigateToView={(view) => setCurrentView(view)}
            onNewReservation={() => openCreateModal({ date: format(selectedDailyDate || new Date(), 'yyyy-MM-dd') })}
            onOpenAvailability={() => setIsSpaceAvailabilityOpen(true)}
            onOpenPrintModal={() => { setGlobalPrintInitialDate(format(selectedDailyDate, 'yyyy-MM-dd')); setIsGlobalPrintModalOpen(true); }}
            onOpenFilteredSchedule={() => setIsFilteredScheduleModalOpen(true)}
            onOpenGmailDispatch={isCoordinatorOrAdmin(currentUser) ? () => openGmailDispatchModal() : undefined}
            onOpenAuditLog={() => {
              if (!isCoordinatorOrAdmin(currentUser)) {
                triggerSyncToast('El sistema de restauración de cambios está disponible únicamente para Administradores y Coordinadores.', 'warning');
                return;
              }
              setIsAuditLogOpen(true);
            }}
            onOpenImportExport={() => {
              requireAuth(() => setIsImportExportModalOpen(true), 'gestionar copias de seguridad');
            }}
            onNavigateToDate={(date) => {
              setSelectedDailyDate(date);
              setCurrentView('daily');
            }}
            onFilterBySpace={(spaceName) => {
              setFilters((prev) => ({ ...prev, espacio: spaceName }));
              if (!isFilterBarOpen) setIsFilterBarOpen(true);
            }}
            onFilterByApplicant={(nameOrRut) => {
              setFilters((prev) => ({ ...prev, search: nameOrRut }));
              if (!isFilterBarOpen) setIsFilterBarOpen(true);
            }}
            onClearFilters={() => {
              setFilters({
                search: '',
                espacio: '',
                tipoActividad: '',
                fechaDesde: '',
                fechaHasta: '',
                soloRecurrentes: false,
                soloImportantes: false,
                soloConTopamiento: false
              });
              triggerSyncToast('Filtros restablecidos', 'info');
            }}
            conflictsCount={conflictsCount}
            hasActiveFilters={hasActiveFilters}
          />
        </Suspense>
      )}

      {/* Floating Notification Toast for Automated 15-day Backups */}
      {backupToast?.show && !isReservationModalOpen && (
        <NotificationPortal><div
          id="auto-backup-toast"
          className="fixed bottom-5 right-5 z-50 max-w-md bg-slate-900 text-white rounded-2xl p-4 shadow-2xl border border-emerald-500/40 flex items-start space-x-3 animate-in fade-in slide-in-from-bottom-5"
        >
          <div className="p-2 bg-emerald-500/20 text-emerald-400 rounded-xl border border-emerald-500/30 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h4 className="text-xs font-bold text-emerald-300 flex items-center space-x-1.5">
              <span>{backupToast.title}</span>
            </h4>
            <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
              {backupToast.message}
            </p>
            {backupToast.backupId && (
              <div className="text-[10px] font-mono text-emerald-400/80 mt-1">
                ID Respaldo: {backupToast.backupId}
              </div>
            )}
          </div>
          <button
            aria-label="Cerrar aviso de copia de seguridad"
            onClick={() => setBackupToast(null)}
            className="text-slate-400 hover:text-white p-1 rounded-lg transition cursor-pointer"
          >
            &times;
          </button>
        </div></NotificationPortal>
      )}
    </div>
    </ReservationVisualsProvider>
  );
}

