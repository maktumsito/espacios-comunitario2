import { useDraftNotice } from './hooks/useDraftNotice';
import type { SuggestedReservationSlot } from './utils/conflictRecommender';
import { isSupportedBrowserSessionToken } from './services/browserSession';
import { ReservationVisualsProvider } from './contexts/ReservationVisualsContext';
import { NotificationPortal } from './components/common/NotificationPortal';
import { useState, useEffect, useMemo, useCallback, useRef, Suspense, useTransition, useDeferredValue } from 'react';
import { Reservation, ViewMode, FilterState, SpaceRating } from './types';
import {
  getLocalCache,
  getActiveWindowStartDate,
  compareReservationsByDate,
  fetchReservationById,
  queryReservationsBySeries,
} from './services/reservationService';
import { addChileCalendarDays, formatDateDDMMYYYY, getChileLocalDateString, parseDateToNoon } from './utils/dateUtils';
import { isReservationHalfDayCleanupTarget } from './utils/holidayUtils';
import { computeAllRoomsDaySummary, filterEnabledSpaceReservations, getEnabledSpaces, hasEnabledSpace } from './utils/spaceAvailability';
import { canReplaceOccurrence } from './utils/reservationReplacement';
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
import { prefetchTarget, scheduleIdlePrefetch, isTargetLoaded } from './utils/prefetchViews';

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
import { format, addDays, subDays, addMonths, subMonths, isSameDay } from 'date-fns';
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
  userCanDeleteReservations,
  subscribeToFirebaseAuth
} from './services/authService';
import { testConnection } from './firebase/config';
import { LoginScreen } from './components/LoginScreen';
import { AppFooter } from './components/AppFooter';
import { Wifi, WifiOff, Clock, ShieldCheck, AlertTriangle, RotateCcw } from 'lucide-react';
import { getActiveDraftSummary, removeStoredDraft, ActiveDraftSummary } from './hooks/useReservationAutosave';

export default function App() {
  const editorLoadRequest = useRef(0);
  const [editorSeriesRows, setEditorSeriesRows] = useState<Reservation[]>([]);
  const [isEditorSeriesLoading, setIsEditorSeriesLoading] = useState(false);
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
  const [authReady, setAuthReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    void testConnection();
    return subscribeToFirebaseAuth(({ authReady: ready, user }) => {
      setAuthReady(ready);
      setCurrentUser(user);
    });
  }, []);

  const isAuthActive = authReady && Boolean(currentUser);
  const [currentView, setCurrentView] = useState<ViewMode>(() => getInitialViewMode());
  const [isViewTransitionPending, startViewTransition] = useTransition();
  const [pendingView, setPendingView] = useState<ViewMode | null>(null);
  const activeNavView = pendingView ?? currentView;

  useEffect(() => {
    if (!isViewTransitionPending) {
      setPendingView(null);
    }
  }, [isViewTransitionPending, currentView]);

  const navigateToView = useCallback((nextView: ViewMode) => {
    prefetchTarget(nextView);
    setPendingView(nextView);
    startViewTransition(() => {
      setCurrentView(nextView);
    });
  }, []);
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
    closeReservationModal,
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
    isReadScopeReady, readError, readErrorCode, isRetryingRead, retryRead,
  } = useReservationsState({
    enabled: isAuthActive, dateRange: reservationReadScope, allowMaintenance: canWrite,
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
    manualHalfDays,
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
    handleSaveManualHalfDay,
    handleDeleteManualHalfDay,
    handleResetDefaults,
    handleSaveUser,
    handleDeleteUser,
    handleResetUsers
  } = useAdminConfig(currentUser, triggerSyncToast, {
    enabled: isAuthActive,
    usersEnabled: isAuthActive && isCoordinatorOrAdmin(currentUser),
    equipmentEnabled: isAuthActive && (isReservationModalOpen ||
      (currentView === 'admin' && adminSubTab === 'equipment')),
  });

  // 5. Ratings State Hook
  const {
    ratings,
    handleSaveRating: saveRating,
    handleDeleteRating: deleteRating,
    checkRatingAllowed
  } = useRatingsState(reservations, {
    enabled: isAuthActive && (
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
  const handleSaveRating = useCallback(async (rating: SpaceRating, target?: Reservation | null) => {
    if (!canWrite) throw new Error('Esta cuenta tiene acceso de solo lectura.');
    await saveRating(rating, target);
  }, [canWrite, saveRating]);
  const handleDeleteRating = useCallback(async (id: string) => {
    if (!canWrite) throw new Error('Esta cuenta tiene acceso de solo lectura.');
    await deleteRating(id);
  }, [canWrite, deleteRating]);
  const { auditLogs, hasMoreAuditLogs, loadMoreAuditLogs } = useAuditLogs(isAuthActive && isAuditLogOpen);

  // 7. Space Maintenance Blocks State & Synchronization Hook
  const {
    spaceBlocks,
    isBlocksReadReady,
    blocksReadError,
    retryBlocksRead,
    handleSaveBlock,
    handleSaveBlocksBatch,
    handleDeleteBlock
  } = useSpaceBlocks({ triggerSyncToast, enabled: isAuthActive, startDate: reservationReadScope?.startDate });
  const agendaDataPending = Boolean(visibleAgendaScope) && (!isReadScopeReady || !isBlocksReadReady || !historicalAgenda.isReady);
  const dataReadError = readError || blocksReadError || historicalAgenda.hasError;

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

  const draftNotice = useDraftNotice(activeDraft ? `${activeDraft.key}:${activeDraft.savedAt}` : null, !isReservationModalOpen);
  const draftNoticeRevealRef = useRef(draftNotice.reveal);
  draftNoticeRevealRef.current = draftNotice.reveal;

  useEffect(() => {
    const refreshDraft = () => {
      const nextDraft = getActiveDraftSummary();
      setActiveDraft(nextDraft);
      if (nextDraft) draftNoticeRevealRef.current();
    };
    window.addEventListener('reservation-draft-updated', refreshDraft);
    return () => window.removeEventListener('reservation-draft-updated', refreshDraft);
  }, []);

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
  const allSpacesEnabled = enabledSpaces.length === spaces.length;
  const allAgendaReservations = useMemo(
    () => (allSpacesEnabled ? historicalAgenda.reservations : filterEnabledSpaceReservations(historicalAgenda.reservations, spaces)),
    [allSpacesEnabled, historicalAgenda.reservations, spaces]
  );
  const agendaReservations = useMemo(
    () => (!hasActiveFilters ? allAgendaReservations : filterEnabledSpaceReservations(filteredReservations, spaces)),
    [hasActiveFilters, allAgendaReservations, filteredReservations, spaces]
  );
  const rawDateIndex = useReservationDateIndex(historicalAgenda.reservations);
  const computedAllAgendaDateIndex = useReservationDateIndex(allSpacesEnabled ? [] : allAgendaReservations);
  const allAgendaDateIndex = allSpacesEnabled ? rawDateIndex : computedAllAgendaDateIndex;
  const computedAgendaDateIndex = useReservationDateIndex(hasActiveFilters ? agendaReservations : []);
  const agendaDateIndex = hasActiveFilters ? computedAgendaDateIndex : allAgendaDateIndex;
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
  const visibleDailySpacesCount = useMemo(() => {
    const baseSpaces = filters.espacio
      ? enabledSpaces.filter(space => space.name.toLowerCase() === filters.espacio.toLowerCase())
      : enabledSpaces;
    if (comparisonSpaces === null) return baseSpaces.length;
    const selectedSet = new Set(comparisonSpaces);
    return baseSpaces.filter(space => selectedSet.has(space.name)).length;
  }, [enabledSpaces, filters.espacio, comparisonSpaces]);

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
    navigateToView(view);
  }, [navigateToView]);

  const handleToggleFilters = useCallback(() => {
    setIsFilterBarOpen((open) => !open);
  }, [setIsFilterBarOpen]);

  const handleOpenAvailability = useCallback(() => {
    setIsSpaceAvailabilityOpen(true);
  }, []);

  const handleBackToMonth = useCallback(() => {
    persistViewPreference('calendar');
    navigateToView('calendar');
  }, [navigateToView]);

  const handleSelectReservationDetail = useCallback((r: Reservation) => {
    setSelectedReservation(r);
    setIsDetailModalOpen(true);
  }, [setSelectedReservation, setIsDetailModalOpen]);

  const handleSwitchToDesktopView = useCallback(() => {
    persistViewPreference('daily');
    navigateToView('daily');
  }, [navigateToView]);

  const handleToggleCommandPalette = useCallback(() => {
    setIsCommandPaletteOpen((prev) => !prev);
  }, []);

  const handleOpenNewReservationShortcut = useCallback(() => {
    if (!userCanCreateReservations(currentUser)) {
      triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
      return;
    }
    openCreateModal({ date: format(selectedDailyDateRef.current || new Date(), 'yyyy-MM-dd') });
  }, [currentUser, openCreateModal, triggerSyncToast]);

  const handleShortcutNavigateView = useCallback((view: ViewMode) => {
    persistViewPreference(view);
    navigateToView(view);
  }, [navigateToView]);

  useKeyboardShortcuts({
    enabled: Boolean(currentUser),
    onToggleCommandPalette: handleToggleCommandPalette,
    onOpenNewReservation: handleOpenNewReservationShortcut,
    onNavigateView: handleShortcutNavigateView,
    onGoToday: goToToday,
    isCommandPaletteOpen
  });

  const handleOpenChangePassword = useCallback((targetUser?: AuthUser) => {
    setPasswordTargetUser(targetUser || currentUser || null);
    setIsChangePasswordOpen(true);
  }, [currentUser, setPasswordTargetUser, setIsChangePasswordOpen]);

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
    return scheduleIdlePrefetch(
      ['ReservationModal', 'GlobalCommandPalette', 'ReservationDetailModal', 'daily', 'spaces'],
      3000,
    );
  }, [sessionUser]);

  useEffect(() => {
    let isMounted = true;

    const executeScheduledBackupCheck = async () => {
      if (!isCoordinatorOrAdmin(currentUser) || !isFirebaseConnected || !isReadScopeReady) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      // Avoid 5 parallel full-collection scans from browsers when operating directly via Client SDK.
      const { usesDataApi } = await import('./firebase/gateway');
      if (!usesDataApi()) return;
      try {
        const { checkAndRunScheduledBackup } = await import('./services/backupService');
        const check = await checkAndRunScheduledBackup();
        if (isMounted && check.triggered && check.backup) {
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

    // Check periodically every 4 hours while the app is active and visible
    const intervalId = setInterval(() => {
      void executeScheduledBackupCheck();
    }, 4 * 60 * 60 * 1000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
      clearTimeout(backupTimer);
    };
  }, [isFirebaseConnected, isReadScopeReady, currentUser, canWrite]);

  const handleOpenRatingModal = useCallback((reservation: Reservation, rating?: SpaceRating) => {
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
  }, [checkRatingAllowed, triggerSyncToast, setRatingTargetReservation, setEditingRating, setIsRatingModalOpen]);

  // Notification listeners & daily check for important activities
  useEffect(() => {
    const handleHistoryUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<AppNotificationItem[]>;
      setNotificationHistory(customEvent.detail || getNotificationHistory());
    };

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === 'NAVIGATE_VIEW' && event.data?.view) {
        navigateToView(event.data.view as ViewMode);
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
    {
      username: currentUser?.username,
      scoped: canWrite && Boolean(reservationReadScope),
      canReviewDeletions: isCoordinatorOrAdmin(currentUser),
      coveredRange: reservationReadScope
        ? { start: reservationReadScope.startDate, end: reservationReadScope.endDate }
        : { start: activeWindowStartDate, end: null },
    },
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
      requireAuth(() => navigateToView('admin'), 'acceder al panel de administración');
    } else if (v === 'directory') {
      setAdminSubTab('applicants');
      requireAuth(() => navigateToView('admin'), 'acceder al registro de solicitantes');
    } else if (v === 'maintenance') {
      setAdminSubTab('maintenance');
      requireAuth(() => navigateToView('admin'), 'acceder a mantención y bloqueos');
    } else {
      navigateToView(v);
    }
  }, [requireAuth, navigateToView]);

  const handleNavigateToMaintenanceTab = useCallback(() => {
    setAdminSubTab('maintenance');
    requireAuth(() => navigateToView('admin'), 'acceder a mantención');
  }, [requireAuth, navigateToView]);

  // Reservation CRUD Operations Hook
  const {
    handleCreateOrUpdate,
    handleUpdateReservation,
    handleSetReplacementActive,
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
    handleDeleteHalfDayAfternoonReservations,
    handleDuplicateReservation,
    handleMergeReservations,
    crudErrorAlert,
    clearCrudErrorAlert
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

  // Automatic cleanup of existing unauthorized reservations starting at or after 13:30 on half-days
  const lastHalfDayCleanupSignatureRef = useRef<string>('');
  const halfDayCleanupInFlightRef = useRef<boolean>(false);
  useEffect(() => {
    if (!isAuthActive || !isFirebaseConnected || !isReadScopeReady || isFirebaseSyncing) return;
    if (!userCanDeleteReservations(currentUser)) return;
    if (halfDayCleanupInFlightRef.current) return;

    const targets = reservations.filter((r) => isReservationHalfDayCleanupTarget(r, manualHalfDays));
    if (targets.length === 0) {
      lastHalfDayCleanupSignatureRef.current = '';
      return;
    }

    const signature = targets
      .map((r) => `${r.id}@${r.version ?? 0}`)
      .sort()
      .join('|');
    if (signature === lastHalfDayCleanupSignatureRef.current) return;

    lastHalfDayCleanupSignatureRef.current = signature;
    halfDayCleanupInFlightRef.current = true;
    void handleDeleteHalfDayAfternoonReservations(manualHalfDays)
      .then((res) => {
        if (res.deletedCount > 0) {
          triggerSyncToast(
            `Media jornada (13:30): se eliminaron automáticamente ${res.deletedCount} reserva(s) con inicio desde las 13:30 (respaldadas en auditoría).`,
            'info'
          );
        }
      })
      .catch((err) => {
        console.warn('Error en limpieza automática de media jornada:', err);
      })
      .finally(() => {
        halfDayCleanupInFlightRef.current = false;
      });
  }, [
    isAuthActive,
    isFirebaseConnected,
    isReadScopeReady,
    isFirebaseSyncing,
    currentUser,
    reservations,
    manualHalfDays,
    handleDeleteHalfDayAfternoonReservations,
    triggerSyncToast,
  ]);

  const handleLogout = useCallback(() => {
    if (closingSession.current) return;
    closingSession.current = true;
    editorLoadRequest.current++;
    setEditorSeriesRows([]);
    setIsEditorSeriesLoading(false);
    clearCrudErrorAlert();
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
  }, [pendingSeriesMove, clearCrudErrorAlert, setPendingAuthAction, setSelectedReservation, setEditingReservation, setIsReservationModalOpen, setIsDetailModalOpen, setIsImportExportModalOpen, setIsAuditLogOpen, setIsDeleteModalOpen, setIsPendingDeletionsModalOpen, setIsChangePasswordOpen, setIsPasswordPromptOpen, setIsRatingModalOpen, setIsGlobalPrintModalOpen, setIsFilteredScheduleModalOpen, setIsNotificationCenterOpen, setIsGmailDispatchModalOpen, setConflictReportData]);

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
    navigateToView(isMobileDevice() ? 'mobile' : 'daily');
  }, [navigateToView]);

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
  const prepareReservationEditor = useCallback(async (reservation: Reservation, slot?: SuggestedReservationSlot) => {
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
  }, [currentUser, triggerSyncToast, setIsDetailModalOpen, setEditingReservation, setIsDuplicating, setPrefillDate, setPrefillSpace, setPrefillStartTime, setPrefillEndTime, setIsReservationModalOpen]);
  const modalSessionIdRef = useRef(0);
  useEffect(() => {
    if (!isReservationModalOpen) {
      editorLoadRequest.current++;
      modalSessionIdRef.current++;
    }
  }, [isReservationModalOpen]);

  const handleCloseReservationModal = useMemo(() => {
    const capturedSession = modalSessionIdRef.current;
    return () => {
      if (modalSessionIdRef.current !== capturedSession) return;
      closeReservationModal();
      setReplacementSource(null);
      setEditorSuggestion(null);
      setEditorSeriesRows([]);
      setContextMenuState(null);
    };
  }, [isReservationModalOpen, closeReservationModal]);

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

  const lastSyncDate = useMemo(() => (lastSyncTime ? new Date(lastSyncTime) : null), [lastSyncTime]);
  const prefetchReservationModal = useCallback(() => prefetchTarget('ReservationModal'), []);
  const prefetchCommandPalette = useCallback(() => prefetchTarget('GlobalCommandPalette'), []);

  const handleNewReservation = useCallback(() => {
    requireAuth(() => {
      if (!userCanCreateReservations(currentUser)) {
        triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas.', 'error');
        return;
      }
      setEditingReservation(null);
      setIsDuplicating(false);
      setPrefillDate(format(selectedDailyDateRef.current || new Date(), 'yyyy-MM-dd'));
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
  }, [requireAuth, currentUser, triggerSyncToast, setEditingReservation, setIsDuplicating, setPrefillDate, enabledSpaces, filters.espacio, setPrefillSpace, setPrefillStartTime, setPrefillEndTime, setIsReservationModalOpen]);

  const handleOpenQuickRequest = useCallback(() => {
    requireAuth(() => setIsQuickRequestOpen(true), 'crear una solicitud rápida desde texto');
  }, [requireAuth]);
  const handleOpenDeleteDayModal = useCallback(() => setIsDeleteDayModalOpen(true), []);
  const handleOpenImportExport = useCallback(() => {
    requireAuth(() => setIsImportExportModalOpen(true), 'importar o exportar reservas');
  }, [requireAuth, setIsImportExportModalOpen]);
  const handleOpenAuditLog = useCallback(() => {
    if (!isCoordinatorOrAdmin(currentUser)) {
      triggerSyncToast('El sistema de restauración de cambios está disponible únicamente para Administradores y Coordinadores.', 'warning');
      return;
    }
    setIsAuditLogOpen(true);
  }, [currentUser, triggerSyncToast, setIsAuditLogOpen]);
  const handleOpenPrintModal = useCallback(() => {
    setGlobalPrintInitialDate(format(selectedDailyDateRef.current, 'yyyy-MM-dd'));
    setIsGlobalPrintModalOpen(true);
  }, [setGlobalPrintInitialDate, setIsGlobalPrintModalOpen]);
  const handleOpenFilteredSchedule = useCallback(() => setIsFilteredScheduleModalOpen(true), [setIsFilteredScheduleModalOpen]);
  const handleOpenGmailDispatch = useCallback(() => openGmailDispatchModal(), [openGmailDispatchModal]);
  const handleOpenNotificationCenter = useCallback(() => setIsNotificationCenterOpen(true), [setIsNotificationCenterOpen]);
  const handleOpenPendingDeletions = useCallback(() => setIsPendingDeletionsModalOpen(true), [setIsPendingDeletionsModalOpen]);
  const handleOpenPasswordPrompt = useCallback(() => {
    setPendingAuthAction(null);
    setAuthActionDescription('habilitar permisos de edición');
    setIsPasswordPromptOpen(true);
  }, [setPendingAuthAction, setAuthActionDescription, setIsPasswordPromptOpen]);
  const handleOpenCommandPalette = useCallback(() => setIsCommandPaletteOpen(true), []);
  const handleOpenChangePasswordSelf = useCallback(() => handleOpenChangePassword(), [handleOpenChangePassword]);
  const handleRetrySync = useCallback(async () => {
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
  }, [handleSyncAllToFirebase, triggerSyncToast]);

  const handlePrevDay = useCallback(() => setSelectedDailyDate(prev => subDays(prev, 1)), []);
  const handleNextDay = useCallback(() => setSelectedDailyDate(prev => addDays(prev, 1)), []);
  const handlePrevMonth = useCallback(() => setSelectedDailyDate(prev => subMonths(prev, 1)), []);
  const handleNextMonth = useCallback(() => setSelectedDailyDate(prev => addMonths(prev, 1)), []);
  const handleAgendaSearchChange = useCallback(
    (value: string) => setFilters(prev => ({ ...prev, search: value })),
    [setFilters]
  );
  const firstDueReplacement = dueReplacements[0] ?? null;
  const handleOpenUpcomingReplacement = useCallback(() => {
    if (!firstDueReplacement) return;
    setSelectedReservation(firstDueReplacement);
    setIsDetailModalOpen(true);
  }, [firstDueReplacement, setSelectedReservation, setIsDetailModalOpen]);

  const handleResetFilters = useCallback(() => setFilters(INITIAL_FILTERS), [setFilters]);
  const handleCloseFilterBar = useCallback(() => {
    setIsFilterBarOpen(false);
    (document.getElementById('btn-agenda-filters') || document.getElementById('btn-report-filters'))?.focus();
  }, [setIsFilterBarOpen]);

  const handleEditReservation = useCallback((r: Reservation) => {
    requireAuth(() => void prepareReservationEditor(r), 'editar esta reserva');
  }, [requireAuth, prepareReservationEditor]);
  const handleDeleteAuthorized = useCallback((id: string, isSeries?: boolean, seriesId?: string) => {
    return requireAuth(() => handleDelete(id, isSeries, seriesId), 'eliminar esta reserva');
  }, [requireAuth, handleDelete]);
  const handleRequestDeleteAuthorized = useCallback((r: Reservation) => {
    requireAuth(() => handleRequestDelete(r), 'eliminar esta reserva');
  }, [requireAuth, handleRequestDelete]);

  const handleDailyNewReservationWithSlot = useCallback((space: string, date: string, start: string, end: string) => {
    if (agendaReadState !== 'confirmed') {
      triggerSyncToast('Espera a que se confirme la disponibilidad de este día antes de reservar.', 'warning');
      return;
    }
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
  }, [agendaReadState, requireAuth, currentUser, triggerSyncToast, openCreateModal]);

  const handleDailyMoveReservation = useCallback((target: Reservation) => {
    if (!userCanEditReservations(currentUser) || pendingSeriesMove) {
      triggerSyncToast('No tienes permiso para mover reservas o hay un movimiento pendiente.', 'error');
      return false;
    }
    const original = reservationsRef.current.find(r => r.id === target.id);
    if (!original || (original.version || 0) !== (target.version || 0)) {
      triggerSyncToast('La reserva cambió. Recarga la agenda antes de moverla.', 'error');
      return false;
    }
    if (isRecurringSeriesReservation(original)) {
      return new Promise<boolean>(resolve => setPendingSeriesMove({ original, target, resolve }));
    }
    return handleMoveReservation(original, target, 'single', { suppressSuccessToast: true });
  }, [currentUser, pendingSeriesMove, handleMoveReservation, triggerSyncToast]);

  const handleCloseRatingModal = useCallback(() => {
    setIsRatingModalOpen(false);
    setRatingTargetReservation(null);
    setEditingRating(null);
  }, [setIsRatingModalOpen, setRatingTargetReservation, setEditingRating]);
  const handleCloseDeleteModal = useCallback(() => {
    setIsDeleteModalOpen(false);
    setDeleteTargetReservation(null);
  }, [setIsDeleteModalOpen, setDeleteTargetReservation]);
  const handleClosePendingDeletionsModal = useCallback(() => setIsPendingDeletionsModalOpen(false), [setIsPendingDeletionsModalOpen]);
  const handleCloseImportExportModal = useCallback(() => setIsImportExportModalOpen(false), [setIsImportExportModalOpen]);
  const handleSyncFromImportModal = useMemo(
    () => (canWrite ? handleSyncAllToFirebase : async () => { retryRead(); return { count: 0, skipped: true }; }),
    [canWrite, handleSyncAllToFirebase, retryRead],
  );
  const handleRestoreFromBackup = useCallback((restored: Reservation[]) => {
    setReservations(restored);
  }, [setReservations]);
  const handleCloseAuditLog = useCallback(() => setIsAuditLogOpen(false), [setIsAuditLogOpen]);
  const handleReservationsChanged = useCallback(async () => {
    const fresh = getLocalCache();
    setReservations(fresh);
  }, [setReservations]);
  const handleCloseConflictReport = useCallback(() => {
    setConflictReportData((prev) => ({ ...prev, isOpen: false }));
  }, [setConflictReportData]);
  const handleClosePrintModal = useCallback(() => {
    setIsGlobalPrintModalOpen(false);
    setGlobalPrintInitialDate(undefined);
  }, [setIsGlobalPrintModalOpen, setGlobalPrintInitialDate]);
  const handleCloseFilteredScheduleModal = useCallback(() => setIsFilteredScheduleModalOpen(false), [setIsFilteredScheduleModalOpen]);
  const handleCloseNotificationCenter = useCallback(() => setIsNotificationCenterOpen(false), [setIsNotificationCenterOpen]);
  const handleSelectReservationFromNotification = useCallback((resId: string) => {
    const found = reservationsRef.current.find((r) => r.id === resId);
    if (found) {
      setSelectedReservation(found);
      setIsDetailModalOpen(true);
    }
  }, [setSelectedReservation, setIsDetailModalOpen]);
  const handleClosePasswordPrompt = useCallback(() => {
    setIsPasswordPromptOpen(false);
    setPendingAuthAction(null);
  }, [setIsPasswordPromptOpen, setPendingAuthAction]);
  const handleCloseChangePassword = useCallback(() => {
    setIsChangePasswordOpen(false);
    setPasswordTargetUser(null);
  }, [setIsChangePasswordOpen, setPasswordTargetUser]);
  const handlePasswordChanged = useCallback((updatedUser?: AuthUser) => {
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
  }, [currentUser, setUserAccounts]);
  const handleCloseGmailDispatch = useCallback(() => {
    setIsGmailDispatchModalOpen(false);
    setGmailDispatchInitialDate(undefined);
    setGmailDispatchFilterMode(undefined);
    setGmailDispatchReservationId(undefined);
  }, [setIsGmailDispatchModalOpen, setGmailDispatchInitialDate, setGmailDispatchFilterMode, setGmailDispatchReservationId]);

  const showColdTransitionSkeleton = Boolean(
    isViewTransitionPending &&
    pendingView &&
    pendingView !== currentView &&
    !isTargetLoaded(pendingView)
  );

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <PageLoadingSkeleton label="Verificando sesión..." />
      </div>
    );
  }

  if (!currentUser) {
    return <LoginScreen onLoginSuccess={handleAuthSuccess} sessionExpired={sessionExpired} sessionChanged={sessionChanged} />;
  }

  return (
    <ReservationVisualsProvider activityTypes={activityTypes} reservations={reservations} spaces={spaces}>
    <div className={`app-shell min-h-[100dvh] bg-slate-50 text-slate-900 flex flex-col font-sans selection:bg-blue-600 selection:text-white pb-20 lg:pb-0 ${isSidebarHidden ? '' : 'lg:pl-56'}`}>
      {/* Network Status Banner (Hallazgo 8) */}
      {!isOnline && (
        <div
          id="offline-status-banner"
          role="status"
          aria-live="polite"
          className="bg-amber-700 text-white px-4 py-2.5 text-xs font-medium flex items-center justify-center gap-2.5 shadow-xs sticky top-0 z-50 animate-fadeIn motion-reduce:animate-none border-b border-amber-800/60"
        >
          <div className="relative flex items-center justify-center w-6 h-6 rounded-full bg-amber-800 ring-1 ring-amber-200/40 shrink-0 text-amber-50 shadow-2xs animate-subtle-pulse motion-reduce:animate-none">
            <WifiOff className="w-3.5 h-3.5 stroke-[2.2]" aria-hidden="true" />
          </div>
          <span className="leading-snug text-center sm:text-left">
            <strong className="font-semibold text-amber-50">Sin conexión a internet:</strong> Puedes consultar datos locales y conservar borradores. El guardado se confirmará al recuperar la conexión.
          </span>
        </div>
      )}

      {showReconnectedAlert && isOnline && (
        <div
          id="online-status-banner"
          role="status"
          aria-live="polite"
          className="bg-emerald-700 text-white px-4 py-2.5 text-xs font-medium flex items-center justify-center gap-2.5 shadow-xs sticky top-0 z-50 animate-fadeIn motion-reduce:animate-none border-b border-emerald-800/60"
        >
          <div className="relative flex items-center justify-center w-6 h-6 rounded-full bg-emerald-800 ring-1 ring-emerald-200/40 shrink-0 text-emerald-50 shadow-2xs animate-subtle-pulse motion-reduce:animate-none">
            <Wifi className="w-3.5 h-3.5 stroke-[2.2]" aria-hidden="true" />
          </div>
          <span className="leading-snug text-center sm:text-left">
            <strong className="font-semibold text-emerald-50">Conexión restablecida:</strong> Sincronización en la nube activa y actualizada.
          </span>
        </div>
      )}

      {/* Top Navigation */}
      <Navbar
        isSidebarHidden={isSidebarHidden}
        onToggleSidebar={toggleSidebar}
        currentView={activeNavView}
        onViewChange={handleNavbarViewChange}
        onNewReservation={(!currentUser || userCanCreateReservations(currentUser)) ? handleNewReservation : undefined}
        onOpenQuickRequest={userCanCreateReservations(currentUser) ? handleOpenQuickRequest : undefined}
        onDeleteDay={userCanDeleteReservations(currentUser) ? handleOpenDeleteDayModal : undefined}
        onOpenImportExport={handleOpenImportExport}
        onOpenAuditLog={handleOpenAuditLog}
        onOpenPrintModal={handleOpenPrintModal}
        onOpenFilteredSchedule={handleOpenFilteredSchedule}
        onOpenGmailDispatch={isCoordinatorOrAdmin(currentUser) ? handleOpenGmailDispatch : undefined}
        onOpenNotificationCenter={handleOpenNotificationCenter}
        unreadNotificationsCount={unreadNotificationsCount}
        pendingDeletionsCount={pendingReservations.length}
        onOpenPendingDeletions={handleOpenPendingDeletions}
        isFilterBarOpen={isFilterBarOpen}
        onToggleFilterBar={handleToggleFilters}
        hasActiveFilters={hasActiveFilters}
        onOpenPasswordPrompt={handleOpenPasswordPrompt}
        onOpenChangePassword={handleOpenChangePasswordSelf}
        onOpenCommandPalette={handleOpenCommandPalette}
        onPrefetchNewReservation={prefetchReservationModal}
        onPrefetchCommandPalette={prefetchCommandPalette}
        totalReservas={reservations.length}
        conflictsCount={conflictsCount}
        currentUser={currentUser}
        onLogout={handleLogout}
        isFirebaseConnected={isFirebaseConnected}
        isFirebaseSyncing={isFirebaseSyncing}
        lastSyncTime={lastSyncDate}
        onRetrySync={handleRetrySync}
      />

      {/* Revalidation Banner for cloud synchronization feedback */}
      <RevalidationBanner isRevalidating={isFirebaseSyncing} />
      {crudErrorAlert && (
        <div
          id="crud-error-alert-banner"
          role="alert"
          aria-live="assertive"
          className="mx-auto w-full max-w-[1680px] px-3 sm:px-6 pt-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs sm:text-sm text-rose-950 shadow-sm animate-fadeIn motion-reduce:animate-none">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" aria-hidden="true" />
              <span className="font-semibold leading-snug">{crudErrorAlert}</span>
            </div>
            <button
              type="button"
              onClick={clearCrudErrorAlert}
              aria-label="Cerrar alerta de error"
              className="min-h-11 rounded-lg border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-100 transition-colors motion-reduce:transition-none cursor-pointer shrink-0"
            >
              Cerrar
            </button>
          </div>
        </div>
      )}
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
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 disabled:opacity-60 px-3 py-1.5 text-xs font-semibold text-white transition-colors motion-reduce:transition-none"
                >
                  {isRetryingRead ? 'Reintentando...' : 'Reintentar'}
                </button>
              )}
              {dataReadError && reservations.length > 0 && !generalDataPending && !agendaDataPending && (
                <button
                  type="button"
                  onClick={() => setIsReadErrorDismissed(true)}
                  className="min-h-11 rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-900/50 transition-colors motion-reduce:transition-none"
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
        isAgendaView(activeNavView)
          ? (activeNavView === 'daily' || activeNavView === 'timeline'
            ? 'max-w-none px-1.5 sm:px-2.5 pt-1.5 pb-1'
            : `${isSidebarHidden ? 'max-w-none' : 'max-w-[1680px]'} px-2.5 sm:px-4 py-2.5`)
          : 'max-w-[1680px] px-3 sm:px-4 md:px-6 py-4'
      }`}>
        {isAgendaView(activeNavView) && <AgendaToolbar
          view={activeNavView}
          onViewChange={handleAgendaViewChange}
          summary={agendaReadState === 'confirmed' ? `${visiblePeriodCounts.filtered} ${visiblePeriodCounts.filtered === 1 ? 'reserva' : 'reservas'} en ${visiblePeriodLabel}` : `Reservas ${agendaReadState === 'error' ? 'sin confirmar' : 'actualizando'} en ${visiblePeriodLabel}`}
          availabilityHint={dailyAvailabilityHint}
          filtersOpen={isFilterBarOpen} hasActiveFilters={hasActiveFilters}
          activeFiltersCount={activeFiltersCount}
          onToggleFilters={handleToggleFilters}
          onOpenAvailability={handleOpenAvailability}
          onOpenFilteredSchedule={handleOpenFilteredSchedule}
          onPrevPeriod={activeNavView === 'calendar' ? handlePrevMonth : handlePrevDay}
          onNextPeriod={activeNavView === 'calendar' ? handleNextMonth : handleNextDay}
          onGoToday={goToToday}
          onBackToMonth={activeNavView !== 'calendar' ? handleBackToMonth : undefined}
          upcomingReplacementsCount={dueReplacements.length}
          onOpenUpcomingReplacement={firstDueReplacement ? handleOpenUpcomingReplacement : undefined}
          selectedDate={selectedDailyDate}
          onDateChange={handleDailyDateChange}
          searchValue={filters.search}
          onSearchChange={handleAgendaSearchChange}
          isTodayActive={isSameDay(selectedDailyDate, new Date())}
          isHistoricalLoading={isHistoricalLoading}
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
        {(isAgendaView(activeNavView) || activeNavView === 'analytics') && isFilterBarOpen && (
          <FilterBar
            filters={filters}
            onFilterChange={setFilters}
            onResetFilters={handleResetFilters}
            onClose={handleCloseFilterBar}
            totalFiltered={visiblePeriodCounts.filtered}
            totalAll={visiblePeriodCounts.all}
            periodLabel={visiblePeriodLabel}
            conflictsCount={conflictsCount}
            availableSpaces={spaces}
            availableActivityTypes={activityTypes}
          />
        )}

        {/* Subtle indicator banner when filters are active but panel is kept hidden */}
        {(isAgendaView(activeNavView) || activeNavView === 'analytics') && !isFilterBarOpen && (filters.fechaDesde && filters.fechaHasta && filters.fechaDesde > filters.fechaHasta) && (
          <div role="alert" className="mb-3 rounded-lg bg-rose-50 border border-rose-300 px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-2 animate-fadeIn motion-reduce:animate-none shadow-2xs text-rose-950 font-semibold">
            <div className="flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" aria-hidden="true" />
              <span>La fecha de inicio es posterior a la fecha de término. Corrige las fechas para ver las reservas.</span>
            </div>
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => setIsFilterBarOpen(true)}
                className="min-h-11 text-rose-800 hover:text-rose-950 font-semibold underline"
              >
                Corregir en filtros
              </button>
              <span className="text-rose-300">|</span>
              <button
                type="button"
                onClick={() => setFilters(prev => ({ ...prev, fechaDesde: prev.fechaHasta, fechaHasta: prev.fechaDesde }))}
                className="min-h-11 px-3 bg-rose-700 hover:bg-rose-800 text-white rounded-lg text-sm font-semibold transition-colors motion-reduce:transition-none"
              >
                Invertir fechas
              </button>
            </div>
          </div>
        )}

        {/* Subtle indicator banner when filters are active but panel is kept hidden */}
        {(isAgendaView(activeNavView) || activeNavView === 'analytics') && !isFilterBarOpen && hasActiveFilters && !(filters.fechaDesde && filters.fechaHasta && filters.fechaDesde > filters.fechaHasta) && (
          <ActiveFilterSummary
            filters={filters}
            onChange={setFilters}
            onOpen={() => setIsFilterBarOpen(true)}
            onClear={handleResetFilters}
            summary={`${visiblePeriodCounts.filtered} de ${visiblePeriodCounts.all} reservas en ${visiblePeriodLabel}`}
          />
        )}

        <PendingReservationOperations user={currentUser} />
        {/* Banner de Recuperación de Borrador de Reserva tras Recarga Accidental */}
        {activeDraft && draftNotice.visible && (
          <div
            id="app-active-draft-banner"
            onClickCapture={draftNotice.onInteract}
            onFocusCapture={draftNotice.onInteract}
            className="mb-3 p-2.5 sm:p-3 rounded-2xl bg-blue-50 border-2 border-blue-300 text-blue-950 shadow-xs flex flex-wrap items-center justify-between gap-2 animate-fadeIn motion-reduce:animate-none"
          >
            <div className="flex items-center space-x-2.5">
              <div className="p-2 rounded-xl bg-blue-100 text-blue-800 shrink-0">
                <RotateCcw className="w-4 h-4 text-blue-700" aria-hidden="true" />
              </div>
              <div className="text-xs text-blue-950">
                <span className="font-bold">
                  Borrador de reserva no guardado ({activeDraft.timeAgo}):
                </span>
                <span className="text-blue-900 ml-1">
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
                className="min-h-11 px-3 py-1.5 rounded-xl bg-blue-700 hover:bg-blue-800 active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 text-white text-xs font-bold transition shadow-xs flex items-center space-x-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Continuar editando</span>
              </button>
              <button
                type="button"
                id="btn-app-discard-draft"
                onClick={() => {
                  removeStoredDraft(activeDraft.key);
                  setActiveDraft(null);
                }}
                className="min-h-11 px-3 py-1.5 rounded-xl border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white text-xs font-semibold text-blue-900 hover:text-blue-950 hover:bg-blue-100 transition motion-reduce:transition-none cursor-pointer"
              >
                Descartar
              </button>
            </div>
          </div>
        )}

        {activeDraft && !isReservationModalOpen && !draftNotice.visible && (
          <button type="button" onClick={draftNotice.reveal} className="mb-3 min-h-11 text-xs font-semibold text-blue-800 underline">Recuperar borrador</button>
        )}

        {/* Banner de Solicitudes de Eliminación en Espera (Para Administradores y Coordinadores) */}
        {isCoordinatorOrAdmin(currentUser) && pendingReservations.length > 0 && currentView !== 'admin' && (
          <div className="mb-3 p-2.5 sm:p-3 rounded-2xl bg-amber-50 border-2 border-amber-300 shadow-xs flex flex-wrap items-center justify-between gap-2 animate-fadeIn motion-reduce:animate-none">
            <div className="flex items-center space-x-2.5">
              <div className="p-2 rounded-xl bg-amber-200 text-amber-900 shrink-0">
                <Clock className="w-4 h-4 text-amber-800" aria-hidden="true" />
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
              className="min-h-11 px-3 py-1.5 rounded-xl bg-amber-700 hover:bg-amber-800 active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 text-white text-xs font-bold transition shadow-xs flex items-center space-x-1.5 cursor-pointer"
            >
              <span>Revisar Solicitudes</span>
              <span className="bg-white text-amber-950 text-[10px] font-black px-1.5 py-0.2 rounded-full">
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

        {showColdTransitionSkeleton ? (
          pendingView === 'calendar' ? (
            <CalendarSkeleton />
          ) : isAgendaView(pendingView!) ? (
            <TimelineSkeleton />
          ) : (
            <PageLoadingSkeleton label="Cargando sección…" />
          )
        ) : (<>
        {currentView === 'calendar' && (
          agendaReadState === 'loading' && isInitialLoading ? (
            <CalendarSkeleton />
          ) : (
            <Suspense fallback={<CalendarSkeleton />}>
              <CalendarView
                reservations={filteredReservations}
                allReservations={historicalAgenda.reservations}
                reservationDateIndex={agendaDateIndex}
                allReservationDateIndex={allAgendaDateIndex}
                agendaReadState={agendaReadState}
                showTodayButton={false}
                showNavigationControls={false}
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
                    ? handleEditReservation
                    : undefined
                }
                onNewReservationForDate={handleCalendarNewReservationForDate}
                canCreateReservations={!currentUser || userCanCreateReservations(currentUser)}
              />
            </Suspense>
          )
        )}

        {(currentView === 'timeline' || currentView === 'daily') && (
          agendaReadState === 'loading' && isInitialLoading ? (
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
              agendaReadState={agendaReadState}
              isRevalidating={agendaDataPending}
              showDateControls={false}
              showSearchInput={false}
              showLegendFooter={false}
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
              onDuplicateReservation={handleDuplicateReservation}
              onReplaceReservation={handleStartReplacement}
              onEditReservation={handleEditReservation}
              onDeleteReservation={handleDeleteAuthorized}
              onRequestDelete={handleRequestDeleteAuthorized}
              onNewReservationWithSlot={handleDailyNewReservationWithSlot}
              onUpdateReservation={handleDailyMoveReservation}
              onReorderSpaces={handleReorderSpaces}
            />
            </Suspense>
          )
        )}

        {currentView === 'mobile' && (
          agendaReadState === 'loading' && isInitialLoading ? (
            <div><p className="mb-3 text-sm font-semibold text-slate-700">{formatDateDDMMYYYY(selectedDailyDate)}</p><TimelineSkeleton /></div>
          ) : (
            <Suspense fallback={<TimelineSkeleton />}>
              <MobileAgendaView
              reservations={filteredReservations}
              allReservations={reservations}
              reservationDateIndex={agendaDateIndex}
              allReservationDateIndex={allAgendaDateIndex}
              conflictReservationIds={conflictReservationIds}
              agendaReadState={agendaReadState}
              isRevalidating={agendaDataPending}
              showHeaderDateControls={false}
              showSearchInput={false}
              hasExternalFilters={hasActiveFilters}
              onClearExternalFilters={handleClearGlobalFilters}
              spaces={spaces}
              spaceBlocks={spaceBlocks}
              selectedDate={selectedDailyDate}
              onDateChange={handleDailyDateChange}
              onSelectReservation={handleSelectReservationDetail}
              onEditReservation={handleEditReservation}
              onDuplicateReservation={handleDuplicateReservation}
              onReplaceReservation={handleStartReplacement}
              onDeleteReservation={handleDeleteAuthorized}
              onRequestDelete={handleRequestDeleteAuthorized}
              onNewReservationForDate={agendaReadState === 'confirmed' ? handleCalendarNewReservationForDate : undefined}
              onOpenRating={handleOpenRatingModal}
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
              onSaveSpace={async (updatedSpace) => {
                await handleSaveSpace(updatedSpace);
                triggerSyncToast(
                  updatedSpace.imageUrl
                    ? `Fotografía de ${updatedSpace.name} actualizada.`
                    : `Fotografía predeterminada restaurada para ${updatedSpace.name}.`,
                  'success'
                );
              }}
              onSelectSpace={(spaceName) => {
                setFilters(previous => ({ ...previous, espacio: spaceName }));
                navigateToView(isMobileDevice() ? 'mobile' : 'daily');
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
              spaceBlocks={spaceBlocks}
              equipment={equipment}
              onReviewReservation={handleCalendarSelectReservation}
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
                navigateToView('mobile');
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
              manualHalfDays={manualHalfDays}
              onSaveManualHalfDay={async (entry) => {
                const updated = await requireAuth(() => handleSaveManualHalfDay(entry), 'agregar día de media jornada');
                if (updated && userCanDeleteReservations(currentUser)) {
                  const cleanup = await handleDeleteHalfDayAfternoonReservations(updated);
                  if (cleanup.deletedCount > 0) {
                    triggerSyncToast(
                      `Media jornada agregada: se eliminaron ${cleanup.deletedCount} reserva(s) con inicio desde las 13:30.`,
                      'info'
                    );
                  }
                }
              }}
              onDeleteManualHalfDay={async (idOrDate) => {
                await requireAuth(() => handleDeleteManualHalfDay(idOrDate), 'eliminar día de media jornada');
              }}
              onRunHalfDayCleanup={async () => {
                const res = await requireAuth(
                  () => handleDeleteHalfDayAfternoonReservations(manualHalfDays),
                  'limpiar reservas de media jornada'
                );
                return res || { deletedCount: 0 };
              }}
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
        </>)}
      </main>

      {/* Unified Compact Footer (with Categories & Day Totals on Daily Schedule View) */}
      <AppFooter
        lastSyncTime={lastSyncTime}
        isSyncing={isFirebaseSyncing}
        isFirebaseConnected={isFirebaseConnected}
        totalReservations={reservations.length}
        agendaSummary={
          currentView === 'daily' || currentView === 'timeline'
            ? {
                activitiesCount: visiblePeriodCounts.filtered,
                spacesCount: visibleDailySpacesCount,
              }
            : undefined
        }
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
            navigateToView(nextView);
          }}
          onSwitchToMonthView={(dateStr) => {
            const targetDate = parseDateToNoon(dateStr);
            setSelectedDailyDate(targetDate);
            persistViewPreference('calendar');
            navigateToView('calendar');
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
      {isReservationModalOpen && (
        <Suspense fallback={<ModalLoadingFallback
          label={!editingReservation && !replacementSource && prefillDate && prefillSpace
            ? `Abriendo nueva reserva · ${formatDateDDMMYYYY(prefillDate)} · ${prefillSpace} · ${prefillStartTime}–${prefillEndTime}`
            : undefined}
          onClose={handleCloseReservationModal}
        />}>
          <ReservationModal
            replacementSource={replacementSource}
            suggestedSlot={!isDuplicating && !replacementSource && editorSuggestion?.reservationId === editingReservation?.id
              ? editorSuggestion?.slot : undefined}
            isOpen={isReservationModalOpen}
            isSeriesHydrating={isEditorSeriesLoading}
            onClose={handleCloseReservationModal}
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
            onSetReplacementActive={handleSetReplacementActive}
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
            onUpdateReservation={handleUpdateReservation}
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
        onCloseRatingModal={handleCloseRatingModal}
        onSaveRating={handleSaveRating}
        isDeleteModalOpen={isDeleteModalOpen}
        deleteTargetReservation={deleteTargetReservation}
        onCloseDeleteModal={handleCloseDeleteModal}
        onConfirmDeleteSingle={handleConfirmDeleteSingle}
        onConfirmDeleteSeries={handleConfirmDeleteSeries}
        onConfirmDeleteScope={handleConfirmDeleteScope}
        onClearParticipants={handleClearParticipants}
        onSubmitDeleteRequest={handleSubmitDeleteRequest}
        onAuthorizeDelete={handleAuthorizeDelete}
        onRejectDeleteRequest={handleRejectDeleteRequest}
        isPendingDeletionsModalOpen={isPendingDeletionsModalOpen && pendingReservationsReady}
        pendingReservations={pendingReservations}
        onClosePendingDeletionsModal={handleClosePendingDeletionsModal}
        onSelectPendingReservation={handleCalendarSelectReservation}
        isImportExportModalOpen={isImportExportModalOpen}
        filteredExportReservations={hasActiveFilters ? filteredReservations : undefined}
        onCloseImportExportModal={handleCloseImportExportModal}
        onImportReservations={handleImportReservations}
        onSyncAllToFirebase={handleSyncFromImportModal}
        onRestoreFromBackup={handleRestoreFromBackup}
        isAuditLogOpen={isAuditLogOpen}
        auditLogs={auditLogs}
        hasMoreAuditLogs={hasMoreAuditLogs}
        onLoadMoreAuditLogs={loadMoreAuditLogs}
        onCloseAuditLog={handleCloseAuditLog}
        onReservationsChanged={handleReservationsChanged}
        conflictReportData={conflictReportData}
        onCloseConflictReport={handleCloseConflictReport}
        isGlobalPrintModalOpen={isGlobalPrintModalOpen}
        globalPrintInitialDate={globalPrintInitialDate}
        onClosePrintModal={handleClosePrintModal}
        isFilteredScheduleModalOpen={isFilteredScheduleModalOpen}
        onCloseFilteredScheduleModal={handleCloseFilteredScheduleModal}
        isNotificationCenterOpen={isNotificationCenterOpen}
        onCloseNotificationCenter={handleCloseNotificationCenter}
        onNavigateToView={navigateToView}
        onSelectReservationFromNotification={handleSelectReservationFromNotification}
        isPasswordPromptOpen={isPasswordPromptOpen}
        authActionDescription={authActionDescription}
        onClosePasswordPrompt={handleClosePasswordPrompt}
        onAuthSuccess={handleAuthSuccess}
        isChangePasswordOpen={isChangePasswordOpen}
        passwordTargetUser={passwordTargetUser}
        onCloseChangePassword={handleCloseChangePassword}
        onPasswordChanged={handlePasswordChanged}
        isGmailDispatchModalOpen={isGmailDispatchModalOpen}
        gmailDispatchInitialDate={gmailDispatchInitialDate}
        gmailDispatchFilterMode={gmailDispatchFilterMode}
        gmailDispatchReservationId={gmailDispatchReservationId}
        onCloseGmailDispatch={handleCloseGmailDispatch}
      />

      {/* Global Quick Search & Command Palette (Ctrl+K / Cmd+K / /) */}
      {isCommandPaletteOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={() => setIsCommandPaletteOpen(false)} />}>
          <GlobalCommandPalette
            isOpen={isCommandPaletteOpen}
            onClose={() => setIsCommandPaletteOpen(false)}
            reservations={reservations}
            spaces={spaces}
            onSelectReservation={handleCalendarSelectReservation}
            onNavigateToView={navigateToView}
            onNewReservation={() => openCreateModal({ date: format(selectedDailyDate || new Date(), 'yyyy-MM-dd') })}
            onOpenAvailability={() => setIsSpaceAvailabilityOpen(true)}
            onOpenPrintModal={handleOpenPrintModal}
            onOpenFilteredSchedule={handleOpenFilteredSchedule}
            onOpenGmailDispatch={isCoordinatorOrAdmin(currentUser) ? handleOpenGmailDispatch : undefined}
            onOpenAuditLog={handleOpenAuditLog}
            onOpenImportExport={handleOpenImportExport}
            onNavigateToDate={(date) => {
              setSelectedDailyDate(date);
              navigateToView('daily');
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
          className="fixed bottom-5 right-5 z-50 max-w-md bg-slate-900 text-white rounded-2xl p-4 shadow-2xl border border-emerald-500/40 flex items-start space-x-3 animate-in fade-in slide-in-from-bottom-5 motion-reduce:animate-none"
        >
          <div className="p-2 bg-emerald-500/20 text-emerald-300 rounded-xl border border-emerald-500/30 shrink-0">
            <ShieldCheck className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="flex-1 min-w-0">
            <h4 className="text-xs font-bold text-emerald-300 flex items-center space-x-1.5">
              <span>{backupToast.title}</span>
            </h4>
            <p className="text-[11px] text-slate-200 mt-1 leading-relaxed">
              {backupToast.message}
            </p>
            {backupToast.backupId && (
              <div className="text-[10px] font-mono text-emerald-300 mt-1">
                ID Respaldo: {backupToast.backupId}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label="Cerrar aviso de copia de seguridad"
            onClick={() => setBackupToast(null)}
            className="min-h-11 min-w-11 inline-flex items-center justify-center text-slate-300 hover:text-white p-1 rounded-lg transition motion-reduce:transition-none cursor-pointer"
          >
            &times;
          </button>
        </div></NotificationPortal>
      )}
    </div>
    </ReservationVisualsProvider>
  );
}

