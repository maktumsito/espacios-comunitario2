// Limpieza: se retiraron únicamente imports sin referencias.
import { useReservationVisuals } from '../contexts/ReservationVisualsContext';
import { CalendarDateInput } from './common/CalendarDateInput';
import { NotificationPortal } from './common/NotificationPortal';
import { EmptyState } from './common/EmptyState';
import { useTimelineViewport } from '../hooks/useTimelineViewport';
import { useDragAutoScroll } from '../hooks/useDragAutoScroll';
import { useAvailableTimelineHeight } from '../hooks/useAvailableTimelineHeight';
import { getDragTiming, getTimelineDropSlot } from '../utils/timelineDrag';
import { DailyHoverPreview, type DailyHoverPreviewHandle, type HoveredCardInfo } from './daily/DailyHoverPreview';
import { DailyTimelineColumn, type BookingGeometry, type BookingInterval, type DragTargetInfo } from './daily/DailyTimelineColumn';
import { showToast } from '../services/toastNotificationService';
import { isRecurringSeriesReservation } from '../utils/recurringEdits';
import React, { useState, useMemo, useEffect, useRef, Suspense, useCallback, useDeferredValue, useSyncExternalStore } from 'react';
import { Reservation, SpaceInfo, FilterState, SpaceBlock } from '../types';
import { SPACES_LIST, normalizeSpaceName } from '../data/spacesData';
import {
  filterEnabledSpaceReservations,
  getEnabledSpaces,
  hasEnabledSpace,
} from '../utils/spaceAvailability';
import { timeToMinutes, getConflictReservationIds, doSpacesConflict, getConstituentSpaces, normalizeSpace, isReservationActiveForAvailability, getTimeIntervalsForReservation, findMaintenanceBlockConflicts } from '../utils/conflictDetector';
import { getChileanHolidayInfo, getChileanHalfDayInfo, getManualHalfDaysVersion, subscribeManualHalfDays } from '../utils/holidayUtils';
import {
  Calendar as CalendarIcon,
  Clock,
  Printer,
  Plus,
  Search,
  X,
  AlertTriangle,
  GripVertical,
  Star,
  Filter,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Check
} from 'lucide-react';
import {
  format,
  addDays,
  subDays,
  isSameDay,
} from 'date-fns';
import { es } from 'date-fns/locale';
import { validateStrictCalendarDate, clampAndFixCalendarDate } from '../utils/validationUtils';
import { getNextDayIsoString, useReservationDateIndex } from '../utils/reservationIndex';
import type { AgendaReadState } from '../utils/agendaPeriod';
import { formatActivitiesCount } from '../utils/pluralUtils';
import { formatDisplayTitle } from '../utils/reservationVisuals';

const PrintScheduleModal = React.lazy(() =>
  import('./PrintScheduleModal').then((m) => ({ default: m.PrintScheduleModal }))
);

interface DailyUsageViewProps {
  reservations: Reservation[];
  allReservations?: Reservation[];
  reservationDateIndex?: Map<string, Reservation[]>;
  allReservationDateIndex?: Map<string, Reservation[]>;
  conflictReservationIds?: Set<string>;
  spaceBlocks?: readonly SpaceBlock[];
  globalFilters?: FilterState;
  onFilterChange?: (filters: FilterState) => void;
  onClearGlobalFilters?: () => void;
  spaces?: SpaceInfo[];
  selectedDate?: Date;
  initialDate?: Date;
  onSelectReservation: (reserva: Reservation) => void;
  onEditReservation?: (reserva: Reservation) => void;
  onDuplicateReservation?: (reserva: Reservation) => void;
  onReplaceReservation?: (reserva: Reservation) => void;
  onDeleteReservation?: (id: string, isSeries?: boolean, seriesId?: string) => void;
  onRequestDelete?: (reserva: Reservation) => void;
  onNewReservationWithSlot: (space: string, date: string, startTime: string, endTime: string) => void;
  onUpdateReservation?: (reserva: Reservation) => Promise<boolean | void> | boolean | void;
  onReorderSpaces?: (spaces: SpaceInfo[]) => void;
  comparisonSpaces?: string[] | null;
  onComparisonSpacesChange?: (names: string[] | null) => void;
  onNavigateToMaintenance?: () => void;
  onDateChange?: (date: Date) => void;
  agendaReadState?: AgendaReadState;
  isRevalidating?: boolean;
  showDateControls?: boolean;
  showSearchInput?: boolean;
  showLegendFooter?: boolean;
}

const EMPTY_BLOCKS: readonly SpaceBlock[] = [];
const EMPTY_RESERVATIONS: Reservation[] = [];

const DailyUsageViewComponent: React.FC<DailyUsageViewProps> = ({
  reservations: suppliedReservations,
  allReservations,
  reservationDateIndex: suppliedDateIndex,
  allReservationDateIndex: suppliedAllDateIndex,
  conflictReservationIds,
  spaceBlocks = EMPTY_BLOCKS,
  globalFilters,
  onFilterChange,
  onClearGlobalFilters,
  spaces: spaceCatalog = SPACES_LIST,
  selectedDate: propSelectedDate,
  initialDate,
  onSelectReservation,
  onEditReservation,
  onDuplicateReservation,
  onReplaceReservation,
  onDeleteReservation,
  onRequestDelete,
  onNewReservationWithSlot,
  onUpdateReservation,
  onReorderSpaces,
  comparisonSpaces,
  onComparisonSpacesChange,
  onNavigateToMaintenance,
  onDateChange,
  agendaReadState = 'confirmed',
  isRevalidating = false,
  showDateControls = true,
  showSearchInput = true,
  showLegendFooter = true
}) => {
  const isAgendaConfirmed = agendaReadState === 'confirmed';
  const showRevalidatingStatus = isRevalidating || agendaReadState === 'updating' || agendaReadState === 'loading';
  const spaces = useMemo(() => getEnabledSpaces(spaceCatalog), [spaceCatalog]);
  const reservations = useMemo(
    () => (suppliedDateIndex ? EMPTY_RESERVATIONS : filterEnabledSpaceReservations(suppliedReservations, spaceCatalog)),
    [suppliedDateIndex, suppliedReservations, spaceCatalog]
  );
  const enabledSpaceBlocks = useMemo(() => spaceBlocks.filter(block => hasEnabledSpace(block.espacio, spaceCatalog)), [spaceBlocks, spaceCatalog]);
  const { getReservationTypeVisual } = useReservationVisuals();
  // Single controlled source of truth for the active date rendering the agenda.
  // Supports both controlled mode (via propSelectedDate) and uncontrolled mode (via initialDate).
  const [currentDate, setCurrentDate] = useState<Date>(() => propSelectedDate || initialDate || new Date());

  // Synchronize internal state when propSelectedDate changes from parent
  useEffect(() => {
    if (propSelectedDate) {
      setCurrentDate(propSelectedDate);
    }
  }, [propSelectedDate]);

  // Synchronize internal state if initialDate changes while propSelectedDate is not provided
  useEffect(() => {
    if (initialDate && !propSelectedDate) {
      setCurrentDate(initialDate);
    }
  }, [initialDate, propSelectedDate]);

  // The active date rendering the agenda is currentDate
  const selectedDate = currentDate;
  const [searchQuery, setSearchQuery] = useState<string>(() => globalFilters?.search || '');
  const [dateErrorMessage, setDateErrorMessage] = useState<string | null>(null);
  const hoverPreviewRef = useRef<DailyHoverPreviewHandle>(null);

  const handleShowHover = useCallback((info: HoveredCardInfo) => {
    hoverPreviewRef.current?.show(info);
  }, []);

  const handleHideHover = useCallback((reservationId?: string) => {
    hoverPreviewRef.current?.hide(reservationId);
  }, []);

  const updateSelectedDate = useCallback((newDate: Date) => {
    setCurrentDate(newDate);
    onDateChange?.(newDate);
  }, [onDateChange]);

  // Drag & Drop State for Reservations
  const [draggedReservation, setDraggedReservation] = useState<Reservation | null>(null);
  const [dragTargetInfo, setDragTargetInfo] = useState<DragTargetInfo | null>(null);
  const [dragOverHeaderSpace, setDragOverHeaderSpace] = useState<string | null>(null);
  const grabOffsetMinutes = useRef(0);
  const moveInProgress = useRef(false);
  const [movingReservationId, setMovingReservationId] = useState<string | null>(null);
  const previewCache = useRef<{ key: string; availability: unknown; blocks: unknown; info: NonNullable<typeof dragTargetInfo> } | null>(null);

  // Drag & Drop State for Space Columns Reordering
  const [draggedHeaderIndex, setDraggedHeaderIndex] = useState<number | null>(null);
  const [dragOverHeaderIndex, setDragOverHeaderIndex] = useState<number | null>(null);

  // State to enable/disable reordering spaces (locked by default to prevent accidental dragging)
  const [allowSpaceReorder, setAllowSpaceReorder] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('allow_reorder_spaces');
      return saved === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const handleSync = (e: Event) => {
      const customEvent = e as CustomEvent<boolean>;
      if (typeof customEvent.detail === 'boolean') {
        setAllowSpaceReorder(customEvent.detail);
      }
    };
    window.addEventListener('app_spaces_reorder_toggled', handleSync);
    return () => window.removeEventListener('app_spaces_reorder_toggled', handleSync);
  }, []);

  // Optimistic local order only during drag-reorder; always reflects live enabled spaces immediately
  const [optimisticOrder, setOptimisticOrder] = useState<SpaceInfo[] | null>(null);
  const localSpaces = optimisticOrder ?? spaces;

  useEffect(() => {
    setOptimisticOrder(null);
  }, [spaces]);

  // Notification feedback banner & live reservations snapshot for single-occurrence Undo
  const latestReservationsRef = useRef<Reservation[]>(allReservations ?? suppliedReservations);
  useEffect(() => {
    latestReservationsRef.current = allReservations ?? suppliedReservations;
  }, [allReservations, suppliedReservations]);

  const [recentlyMovedId, setRecentlyMovedId] = useState<string | null>(null);
  const recentlyMovedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (recentlyMovedTimerRef.current) clearTimeout(recentlyMovedTimerRef.current);
  }, []);

  const [toastMessage, setToastMessage] = useState<{
    text: string;
    sub?: string;
    variant?: 'success' | 'error';
    undoReservation?: Reservation;
  } | null>(null);

  // Print PDF Preview Modal state
  const [isPrintModalOpen, setIsPrintModalOpen] = useState<boolean>(false);

  // Clear toast after 5s when undo action is present, else 3.5s
  useEffect(() => {
    if (toastMessage) {
      const duration = toastMessage.undoReservation ? 5000 : 3500;
      const timer = setTimeout(() => setToastMessage(null), duration);
      return () => clearTimeout(timer);
    }
  }, [toastMessage]);

  const dateStr = format(selectedDate, 'yyyy-MM-dd');
  const deferredDateStr = useDeferredValue(dateStr);
  const isToday = isSameDay(selectedDate, new Date());
  const manualHalfDaysVersion = useSyncExternalStore(subscribeManualHalfDays, getManualHalfDaysVersion, getManualHalfDaysVersion);
  const holidayInfo = useMemo(() => getChileanHolidayInfo(dateStr), [dateStr]);
  const halfDayInfo = useMemo(() => getChileanHalfDayInfo(dateStr), [dateStr, manualHalfDaysVersion]);

  // High-performance pre-indexed date map: O(1) day retrieval (reusing parent index when supplied)
  const localReservationIndex = useReservationDateIndex(suppliedDateIndex ? EMPTY_RESERVATIONS : reservations);
  const reservationIndex = suppliedDateIndex ?? localReservationIndex;
  const rawDayReservations = useMemo(() => {
    return reservationIndex.get(deferredDateStr) || [];
  }, [reservationIndex, deferredDateStr]);

  // Dynamic hours: baseline 08:00 - 22:00, automatically expanding earlier (down to 06:00) or later (up to 24:00)
  // when reservations are authorized outside regular operating hours
  const { startHour, endHour } = useMemo(() => {
    let minH = 8;
    let maxH = 22;
    for (const r of rawDayReservations) {
      const isOvernight = Boolean(r.terminaDiaSiguiente) || (timeToMinutes(r.horaFin) <= timeToMinutes(r.horaInicio) && timeToMinutes(r.horaFin) > 0);
      const isSecondDay = isOvernight && r.fecha !== deferredDateStr;
      const sMin = isSecondDay ? 0 : timeToMinutes(r.horaInicio);
      const eMin = (isOvernight && !isSecondDay) ? (24 * 60) : timeToMinutes(r.horaFin);

      if (sMin >= 0) {
        const sHour = Math.floor(sMin / 60);
        if (sHour < minH) minH = Math.max(0, sHour);
      }
      if (eMin > 0) {
        const eHour = Math.ceil(eMin / 60);
        if (eHour > maxH) maxH = Math.min(24, eHour);
      }
    }
    return { startHour: minH, endHour: maxH };
  }, [rawDayReservations, deferredDateStr]);

  // Vista compacta de fábrica (optimizada para máxima visibilidad horizontal y vertical)
  const [isCompact, setIsCompact] = useState(false);
  const [localComparisonSpaces, setLocalComparisonSpaces] = useState<string[] | null>(null);
  const selectedComparisonSpaces = comparisonSpaces === undefined ? localComparisonSpaces : comparisonSpaces;
  const changeComparisonSpaces = useCallback((names: string[] | null) => {
    if (onComparisonSpacesChange) onComparisonSpacesChange(names);
    else setLocalComparisonSpaces(names);
  }, [onComparisonSpacesChange]);
  const START_HOUR = startHour;
  const END_HOUR = endHour;
  const HOUR_HEIGHT = 56; // px per hour (compacta de fábrica)
  const START_MINUTES = START_HOUR * 60;
  const TOTAL_HOURS = END_HOUR - START_HOUR;
  const TOTAL_MINUTES = TOTAL_HOURS * 60;
  const TOTAL_HEIGHT = TOTAL_HOURS * HOUR_HEIGHT;
  const halfDayCutoffTop = useMemo(() => {
    if (!halfDayInfo) return null;
    if (halfDayInfo.cutoffMinutes < START_MINUTES || halfDayInfo.cutoffMinutes > END_HOUR * 60) {
      return null;
    }
    return ((halfDayInfo.cutoffMinutes - START_MINUTES) / 60) * HOUR_HEIGHT;
  }, [halfDayInfo, START_MINUTES, END_HOUR, HOUR_HEIGHT]);

  // Calculate important reservations across [selectedDate .. selectedDate + 3] in O(4 days) via date index
  const upcomingImportant3Days = useMemo(() => {
    const result: Reservation[] = [];
    const seen = new Set<string>();
    let cursor: string | null = deferredDateStr;
    for (let offset = 0; offset <= 3 && cursor; offset++) {
      const list = reservationIndex.get(cursor);
      if (list) {
        for (let i = 0; i < list.length; i++) {
          const r = list[i];
          if (r.fecha === cursor && r.importante === 'Sí' && !seen.has(r.id)) {
            seen.add(r.id);
            result.push(r);
          }
        }
      }
      cursor = getNextDayIsoString(cursor);
    }
    return result;
  }, [reservationIndex, deferredDateStr]);


  // Real local time indicator (only displayed when viewing today's date)
  const [currentTimeMinutes, setCurrentTimeMinutes] = useState<number | null>(() => {
    if (!isToday) return null;
    const n = new Date();
    return n.getHours() * 60 + n.getMinutes();
  });

  useEffect(() => {
    if (!isToday) {
      setCurrentTimeMinutes(null);
      return;
    }
    const updateNow = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const n = new Date();
      setCurrentTimeMinutes(n.getHours() * 60 + n.getMinutes());
    };
    updateNow();
    const interval = setInterval(updateNow, 60000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') updateNow();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isToday]);

  // Current time formatted
  const currentTimeFormatted = useMemo(() => {
    if (currentTimeMinutes === null) return '';
    const h = Math.floor(currentTimeMinutes / 60);
    const m = currentTimeMinutes % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }, [currentTimeMinutes]);

  // Current time top position
  const currentTimeTop = useMemo(() => {
    if (
      currentTimeMinutes === null ||
      currentTimeMinutes < START_MINUTES ||
      currentTimeMinutes > START_MINUTES + TOTAL_MINUTES
    ) {
      return null;
    }
    return ((currentTimeMinutes - START_MINUTES) / 60) * HOUR_HEIGHT;
  }, [currentTimeMinutes, START_MINUTES, TOTAL_MINUTES, HOUR_HEIGHT]);

  // Hour slots array: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]
  const hourSlots = useMemo(() => {
    const slots: number[] = [];
    for (let h = START_HOUR; h <= END_HOUR; h++) {
      slots.push(h);
    }
    return slots;
  }, [START_HOUR, END_HOUR]);

  // Synchronize local search state with shared globalFilters (only when standalone search input is shown)
  useEffect(() => {
    if (!showSearchInput) return;
    if (globalFilters?.search !== undefined && globalFilters.search !== searchQuery) {
      setSearchQuery(globalFilters.search);
    }
  }, [showSearchInput, globalFilters?.search]);

  // Debounced propagation of search changes to globalFilters (skipped when AgendaToolbar owns search)
  useEffect(() => {
    if (!showSearchInput) return;
    const timer = setTimeout(() => {
      if (onFilterChange && globalFilters && globalFilters.search !== searchQuery) {
        onFilterChange({ ...globalFilters, search: searchQuery });
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [showSearchInput, searchQuery, globalFilters, onFilterChange]);

  // Handle search changes in DailyUsageView
  const handleDailySearchChange = useCallback((val: string) => {
    setSearchQuery(val);
  }, []);

  // Clear all filters handler (recovering all hidden activities)
  const handleClearAllFilters = useCallback(() => {
    setSearchQuery('');
    if (onClearGlobalFilters) {
      onClearGlobalFilters();
    } else if (onFilterChange && globalFilters) {
      onFilterChange({
        ...globalFilters,
        search: '',
        espacio: '',
        tipoActividad: '',
        fechaDesde: '',
        fechaHasta: '',
        soloRecurrentes: false,
        soloImportantes: false,
        soloConTopamiento: false
      });
    }
  }, [onClearGlobalFilters, onFilterChange, globalFilters]);

  const handleResetComparisonSpaces = useCallback(() => {
    changeComparisonSpaces(null);
  }, [changeComparisonSpaces]);

  const handleClearComparisonSpaces = useCallback(() => {
    changeComparisonSpaces([]);
  }, [changeComparisonSpaces]);

  const handleShowAllComparisonSpaces = useCallback(() => {
    changeComparisonSpaces(null);
    if (globalFilters?.espacio && onFilterChange) {
      onFilterChange({ ...globalFilters, espacio: '' });
    }
  }, [changeComparisonSpaces, globalFilters, onFilterChange]);

  const handleToggleCompact = useCallback(() => {
    setIsCompact(value => !value);
  }, []);

  const handleOpenPrintModal = useCallback(() => {
    setIsPrintModalOpen(true);
  }, []);

  const handleClosePrintModal = useCallback(() => {
    setIsPrintModalOpen(false);
  }, []);

  const handleGuardedNewReservationWithSlot = useCallback(
    (space: string, date: string, startTime: string, endTime: string) => {
      if (!isAgendaConfirmed) {
        setToastMessage({
          text: 'Confirmando disponibilidad de la agenda',
          sub: 'Espera un momento a que finalice la sincronización para evitar topamientos.'
        });
        return;
      }
      onNewReservationWithSlot(space, date, startTime, endTime);
    },
    [isAgendaConfirmed, onNewReservationWithSlot]
  );

  // Total unfiltered reservations registered for this day (retrieved directly from index)
  const allReservationsForToday = useMemo(() => {
    return rawDayReservations;
  }, [rawDayReservations]);

  // Detect whether any global or local filter is currently active
  const hasActiveGlobalFilters = useMemo(() => {
    const localSearchActive = showSearchInput && Boolean(searchQuery.trim());
    if (!globalFilters) return localSearchActive;
    return (
      Boolean(globalFilters.search?.trim()) ||
      Boolean(globalFilters.espacio) ||
      Boolean(globalFilters.tipoActividad) ||
      Boolean(globalFilters.fechaDesde) ||
      Boolean(globalFilters.fechaHasta) ||
      Boolean(globalFilters.soloRecurrentes) ||
      Boolean(globalFilters.soloImportantes) ||
      Boolean(globalFilters.soloConTopamiento) ||
      localSearchActive
    );
  }, [globalFilters, searchQuery, showSearchInput]);

  // User-friendly descriptions of active filters
  const activeFilterDescriptions = useMemo(() => {
    const list: string[] = [];
    if (globalFilters?.search?.trim()) list.push(`Búsqueda: "${globalFilters.search.trim()}"`);
    else if (showSearchInput && searchQuery.trim()) list.push(`Búsqueda: "${searchQuery.trim()}"`);
    if (globalFilters?.espacio) list.push(`Espacio: ${globalFilters.espacio}`);
    if (globalFilters?.tipoActividad) list.push(`Tipo: ${globalFilters.tipoActividad}`);
    if (globalFilters?.soloImportantes) list.push(`Solo Importantes`);
    if (globalFilters?.soloRecurrentes) list.push(`Series Recurrentes`);
    if (globalFilters?.soloConTopamiento) list.push(`Con Topamiento`);
    return list;
  }, [globalFilters, searchQuery, showSearchInput]);

  // Filter reservations for current day (skip local substring re-filter when AgendaToolbar owns Fuse.js search)
  const dayReservations = useMemo(() => {
    if (!showSearchInput || !searchQuery.trim()) {
      return rawDayReservations;
    }
    const q = searchQuery.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return rawDayReservations.filter((r) => {
      const normDesc = (r.descripcion || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const normResp = (r.responsable || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const normEsp = (r.espacio || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const normTipo = (r.tipoActividad || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return normDesc.includes(q) || normResp.includes(q) || normEsp.includes(q) || normTipo.includes(q);
    });
  }, [rawDayReservations, searchQuery, showSearchInput]);

  // Normalize, map and assemble spaces preserving user's customized column order (respecting active space filters)
  const availableScheduleSpaces = useMemo(() => {
    const configuredSpaces = localSpaces.filter(space => hasEnabledSpace(space.name, spaceCatalog));
    const singleConfiguredRooms = new Set(
      configuredSpaces
        .filter(space => getConstituentSpaces(space.name).length === 1)
        .map(space => normalizeSpace(space.name))
    );
    const defaultRooms = new Set(SPACES_LIST.map(space => normalizeSpace(space.name)));
    const isSavedCompoundEntry = (space: SpaceInfo) => {
      const parts = getConstituentSpaces(space.name);
      return parts.length > 1 && parts.some(part => singleConfiguredRooms.has(part) || defaultRooms.has(part));
    };

    // Compound names (e.g. "SALA 2 / SALA 3") can have been saved by a previous column reorder,
    // whereas standalone rooms whose own name happens to include "/" remain intact.
    let list = configuredSpaces.filter((space) => !isSavedCompoundEntry(space));
    const knownSpaces = new Set(list.map((space) => normalizeSpace(space.name)));
    const compoundConfiguredNames = configuredSpaces.filter(isSavedCompoundEntry).map((space) => space.name);
    const spaceNames = [...compoundConfiguredNames, ...dayReservations.map((r) => r.espacio)];

    // Discover individual rooms without creating an extra column for their combination.
    spaceNames.forEach((name) => {
      if (knownSpaces.has(normalizeSpace(name))) return;
      getConstituentSpaces(name).forEach((room) => {
        if (!hasEnabledSpace(room, spaceCatalog)) return;
        if (knownSpaces.has(room)) return;
        knownSpaces.add(room);
        list.push(SPACES_LIST.find((space) => normalizeSpace(space.name) === room) ?? {
          id: room,
          name: room,
          capacity: 20,
          category: 'Salas de Clases',
          iconName: 'Layers',
          color: '#6366f1',
          description: room
        });
      });
    });

    return list;
  }, [localSpaces, spaceCatalog, dayReservations]);

  const activeSpaces = useMemo(() => {
    let list = availableScheduleSpaces;
    if (globalFilters?.espacio?.trim()) {
      const filterRooms = new Set(getConstituentSpaces(globalFilters.espacio));
      list = list.filter(space => filterRooms.has(normalizeSpace(space.name)));
    }
    if (selectedComparisonSpaces !== null) {
      list = list.filter(space => selectedComparisonSpaces.includes(space.name));
    }
    return list;
  }, [availableScheduleSpaces, globalFilters?.espacio, selectedComparisonSpaces]);


  // Conflict IDs for the day (utilizes precomputed global Set when provided for O(1) lookups)
  const conflictIdsToday = useMemo(() => {
    if (conflictReservationIds) {
      return conflictReservationIds;
    }
    return getConflictReservationIds(dayReservations);
  }, [conflictReservationIds, dayReservations]);

  const availabilitySource = suppliedAllDateIndex
    ? EMPTY_RESERVATIONS
    : (allReservations ?? (suppliedDateIndex ? EMPTY_RESERVATIONS : reservations));
  const localAvailabilityIndex = useReservationDateIndex(availabilitySource);
  const availabilityIndex = suppliedAllDateIndex ?? (!allReservations && suppliedDateIndex ? suppliedDateIndex : localAvailabilityIndex);
  // Normalize intervals once per data change/drag, including bookings hidden by filters.
  const dragAvailability = useMemo(() => {
    const dates = draggedReservation ? getTimeIntervalsForReservation(draggedReservation).map(slot => slot.date) : [];
    const rows = [...new Map(dates.flatMap(date => availabilityIndex.get(date) ?? []).map(r => [r.id, r])).values()]
      .filter(r => r.id !== draggedReservation?.id && isReservationActiveForAvailability(r))
      .map(reservation => ({ reservation, intervals: getTimeIntervalsForReservation(reservation) }));
    return new Map(activeSpaces.map(space => [space.name, rows.filter(row => doSpacesConflict(row.reservation.espacio, space.name))]));
  }, [availabilityIndex, activeSpaces, draggedReservation]);

  // --- DRAG & DROP HANDLERS FOR RESERVATIONS ---
  const handleReservationDragStart = useCallback((e: React.DragEvent, res: Reservation) => {
    e.stopPropagation();
    if (!onUpdateReservation || moveInProgress.current) { e.preventDefault(); return; }
    hoverPreviewRef.current?.clear();
    previewCache.current = null;
    const timing = getDragTiming(res, deferredDateStr);
    grabOffsetMinutes.current = Math.max(0, (e.clientY - e.currentTarget.getBoundingClientRect().top) / HOUR_HEIGHT * 60)
      + Math.max(0, START_MINUTES - timing.start);
    setDraggedReservation(res);
    e.dataTransfer.setData('text/plain', res.id);
    e.dataTransfer.setData('application/json', JSON.stringify({
      id: res.id,
      espacio: res.espacio,
      horaInicio: res.horaInicio,
      horaFin: res.horaFin
    }));
    e.dataTransfer.effectAllowed = 'move';
  }, [onUpdateReservation, deferredDateStr, HOUR_HEIGHT, START_MINUTES]);

  const handleReservationDragEnd = useCallback(() => {
    previewCache.current = null;
    setDraggedReservation(null);
    setDragTargetInfo(null);
    setDragOverHeaderSpace(null);
  }, []);

  const getColumnTarget = useCallback((column: Element, clientY: number, spaceName: string) => {
    if (!draggedReservation) return null;
    const slot = getTimelineDropSlot(draggedReservation, deferredDateStr,
      START_MINUTES + (clientY - column.getBoundingClientRect().top) / HOUR_HEIGHT * 60,
      grabOffsetMinutes.current, START_MINUTES, END_HOUR * 60);
    if (!slot) return null;
    const key = `${draggedReservation.id}:${spaceName}:${slot.startMinutes}:${slot.endMinutes}`;
    const cached = previewCache.current;
    if (cached?.key === key && cached.availability === dragAvailability && cached.blocks === spaceBlocks) return cached.info;
    const candidate = { ...draggedReservation, espacio: spaceName, horaInicio: slot.startTime, horaFin: slot.endTime, terminaDiaSiguiente: slot.overnight };
    const intervals = getTimeIntervalsForReservation(candidate);
    const conflictingRes = dragAvailability.get(spaceName)?.find(row => row.intervals.some(other =>
      intervals.some(target => target.date === other.date && target.startMin < other.endMin && other.startMin < target.endMin)))?.reservation;
    const matchingBlock = findMaintenanceBlockConflicts([candidate], spaceBlocks)[0]?.block;
    const info: DragTargetInfo = {
      spaceName, ...slot,
      hasConflict: !!conflictingRes,
      conflictDetails: conflictingRes ? `${conflictingRes.descripcion || conflictingRes.tipoActividad} (${conflictingRes.horaInicio} – ${conflictingRes.horaFin})` : undefined,
      isBlocked: !!matchingBlock,
      blockReason: matchingBlock ? `${matchingBlock.motivo || 'Mantención'}${matchingBlock.descripcion ? `: ${matchingBlock.descripcion}` : ''}` : undefined,
    };
    previewCache.current = { key, availability: dragAvailability, blocks: spaceBlocks, info };
    return info;
  }, [draggedReservation, deferredDateStr, START_MINUTES, HOUR_HEIGHT, END_HOUR, dragAvailability, spaceBlocks]);

  const handleColumnDragOver = useCallback((e: React.DragEvent, spaceName: string) => {
    if (!draggedReservation) return;
    e.preventDefault();
    const target = getColumnTarget(e.currentTarget, e.clientY, spaceName);
    e.dataTransfer.dropEffect = target?.isBlocked ? 'none' : 'move';
    setDragOverHeaderSpace(null);
    setDragTargetInfo(target);
  }, [draggedReservation, getColumnTarget]);

  const handleColumnDragLeave = useCallback((e: React.DragEvent, spaceName: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragTargetInfo((current) => (current?.spaceName === spaceName ? null : current));
  }, []);

  const handleUndoMove = useCallback(async (previousReservation: Reservation) => {
    if (!onUpdateReservation || moveInProgress.current) return;
    moveInProgress.current = true;
    setMovingReservationId(previousReservation.id);
    setToastMessage(null);
    try {
      const expectedVersion = (previousReservation.version || 0) + 1;
      const liveMatch = latestReservationsRef.current.find((r) => r.id === previousReservation.id);
      if (liveMatch && liveMatch.version !== undefined && liveMatch.version !== expectedVersion) {
        const errMsg = 'La reserva fue modificada nuevamente antes de deshacer.';
        if (document.querySelector('[data-sonner-toaster]')) {
          showToast.error('No se pudo deshacer: la reserva fue modificada nuevamente.', { description: errMsg });
        } else {
          setToastMessage({
            text: 'No se pudo deshacer: la reserva fue modificada nuevamente.',
            sub: errMsg,
            variant: 'error',
          });
        }
        return;
      }
      const restored: Reservation = {
        ...previousReservation,
        version: expectedVersion,
      };
      const result = await onUpdateReservation(restored);
      if (result !== false) {
        setRecentlyMovedId(previousReservation.id);
        if (recentlyMovedTimerRef.current) clearTimeout(recentlyMovedTimerRef.current);
        recentlyMovedTimerRef.current = setTimeout(() => setRecentlyMovedId(null), 2500);
        const sub = `${previousReservation.tipoActividad || 'Reserva'} en ${previousReservation.espacio} (${previousReservation.horaInicio} – ${previousReservation.horaFin})`;
        if (document.querySelector('[data-sonner-toaster]')) {
          showToast.success('Movimiento deshecho', { description: sub });
        } else {
          setToastMessage({ text: 'Movimiento deshecho', sub, variant: 'success' });
        }
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Intenta nuevamente.';
      if (document.querySelector('[data-sonner-toaster]')) {
        showToast.error('No se pudo deshacer el movimiento', { description: errMsg });
      } else {
        setToastMessage({ text: 'No se pudo deshacer el movimiento', sub: errMsg, variant: 'error' });
      }
    } finally {
      moveInProgress.current = false;
      setMovingReservationId(null);
    }
  }, [onUpdateReservation]);

  const commitMove = useCallback(async (updated: Reservation, previousReservation?: Reservation) => {
    if (!onUpdateReservation || moveInProgress.current) return;
    moveInProgress.current = true;
    setMovingReservationId(updated.id);
    handleReservationDragEnd();
    try {
      const result = await onUpdateReservation(updated);
      if (result !== false) {
        setRecentlyMovedId(updated.id);
        if (recentlyMovedTimerRef.current) clearTimeout(recentlyMovedTimerRef.current);
        recentlyMovedTimerRef.current = setTimeout(() => setRecentlyMovedId(null), 2500);

        const isRecurring = Boolean(previousReservation && isRecurringSeriesReservation(previousReservation));
        const isSingleNonRecurring = Boolean(previousReservation && !isRecurring);
        const sub = `${updated.tipoActividad || 'Reserva'} en ${updated.espacio} (${updated.horaInicio} – ${updated.horaFin})`;
        if (document.querySelector('[data-sonner-toaster]')) {
          if (!isRecurring) {
            showToast.success('Actividad reasignada exitosamente', {
              description: sub,
              action: isSingleNonRecurring && previousReservation
                ? { label: 'Deshacer', onClick: () => void handleUndoMove(previousReservation) }
                : undefined,
            });
          }
        } else {
          setToastMessage({
            text: 'Actividad reasignada exitosamente',
            sub,
            variant: 'success',
            undoReservation: isSingleNonRecurring ? previousReservation : undefined,
          });
        }
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Intenta nuevamente.';
      if (document.querySelector('[data-sonner-toaster]')) {
        showToast.error('No se pudo mover la actividad', { description: errMsg });
      } else {
        setToastMessage({ text: 'No se pudo mover la actividad', sub: errMsg, variant: 'error' });
      }
    } finally {
      moveInProgress.current = false;
      setMovingReservationId(null);
    }
  }, [onUpdateReservation, handleReservationDragEnd, handleUndoMove]);

  const handleColumnDrop = useCallback(async (e: React.DragEvent, spaceName: string) => {
    e.preventDefault();
    e.stopPropagation();
    // Resolve from the drop event itself; the last preview may belong to another column.
    const target = getColumnTarget(e.currentTarget, e.clientY, spaceName);
    if (!draggedReservation || !target || !onUpdateReservation) {
      setDraggedReservation(null);
      setDragTargetInfo(null);
      setDragOverHeaderSpace(null);
      return;
    }

    // Preserve compound spaces (e.g. "SALA 2 / SALA 3") when dragging vertically inside one of their constituent columns
    const draggedConstituents = getConstituentSpaces(draggedReservation.espacio);
    const targetConstituent = normalizeSpace(spaceName);
    const nextSpace = draggedConstituents.length > 1 && draggedConstituents.includes(targetConstituent)
      ? draggedReservation.espacio
      : spaceName;

    // Check if dropping on the exact same space and time (no-op)
    const isSameSpace = normalizeSpaceName(draggedReservation.espacio) === normalizeSpaceName(nextSpace);
    const isSameStart = draggedReservation.horaInicio === target.startTime;
    const isSameEnd = draggedReservation.horaFin === target.endTime;
    if (isSameSpace && isSameStart && isSameEnd) {
      setDraggedReservation(null);
      setDragTargetInfo(null);
      setDragOverHeaderSpace(null);
      return;
    }

    // Block moving to a space with active maintenance block
    if (target.isBlocked) {
      setToastMessage({
        text: 'Reubicación cancelada: Espacio en mantención',
        sub: `${nextSpace}: ${target.blockReason || 'Bloqueo activo en este horario'}`,
        variant: 'error',
      });
      setDraggedReservation(null);
      setDragTargetInfo(null);
      setDragOverHeaderSpace(null);
      return;
    }

    const previousReservation = { ...draggedReservation };
    const updatedRes: Reservation = {
      ...draggedReservation,
      espacio: nextSpace,
      horaInicio: target.startTime,
      horaFin: target.endTime,
      terminaDiaSiguiente: target.overnight
    };

    await commitMove(updatedRes, previousReservation);
  }, [getColumnTarget, draggedReservation, onUpdateReservation, commitMove]);

  const handleHeaderDrop = async (e: React.DragEvent, targetSpaceName: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (!draggedReservation || !onUpdateReservation) return;

    if (normalizeSpaceName(draggedReservation.espacio) === normalizeSpaceName(targetSpaceName)) {
      setDraggedReservation(null);
      setDragTargetInfo(null);
      setDragOverHeaderSpace(null);
      return;
    }

    const previousReservation = { ...draggedReservation };
    const updatedRes: Reservation = {
      ...draggedReservation,
      espacio: targetSpaceName
    };

    const block = findMaintenanceBlockConflicts([updatedRes], spaceBlocks)[0]?.block;
    if (block) {
      setToastMessage({ text: 'Reubicación cancelada: Espacio en mantención', sub: block.motivo, variant: 'error' });
      handleReservationDragEnd();
      return;
    }
    await commitMove(updatedRes, previousReservation);
  };

  // --- INSTANT SPACE COLUMNS REORDERING & DRAG-AND-DROP ---
  const handleMoveSpace = useCallback((fromIndex: number, toIndex: number) => {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= activeSpaces.length ||
      toIndex >= activeSpaces.length
    ) {
      return;
    }

    const targetSpace = activeSpaces[fromIndex];
    const newSpaces = [...activeSpaces];
    const [moved] = newSpaces.splice(fromIndex, 1);
    newSpaces.splice(toIndex, 0, moved);

    // 1. Optimistic state update: Instant 0ms visual reordering ("altiro")
    const visibleIds = new Set(activeSpaces.map(space => space.id));
    let nextVisible = 0;
    const fullOrder = availableScheduleSpaces.map(space => visibleIds.has(space.id) ? newSpaces[nextVisible++] : space);
    setOptimisticOrder(fullOrder);

    // 2. Propagate to parent & storage without blocking
    if (onReorderSpaces) {
      onReorderSpaces(fullOrder);
    }

    setToastMessage({
      text: `Espacio reordenado al instante`,
      sub: `"${targetSpace.name}" movido a la posición ${toIndex + 1}`
    });
  }, [activeSpaces, availableScheduleSpaces, onReorderSpaces]);

  const handleHeaderDragStart = (e: React.DragEvent, index: number) => {
    if (!allowSpaceReorder) {
      e.preventDefault();
      return;
    }
    setDraggedHeaderIndex(index);
    e.dataTransfer.setData('text/plain', `COL_${index}`);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleHeaderDragOver = (e: React.DragEvent, index: number) => {
    if (draggedHeaderIndex === null) {
      // If we are dragging a reservation over the header
      if (draggedReservation) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDragTargetInfo(null);
        const sp = activeSpaces[index];
        if (sp) setDragOverHeaderSpace(sp.name);
      }
      return;
    }
    if (!allowSpaceReorder) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverHeaderIndex !== index) {
      setDragOverHeaderIndex(index);
    }
  };

  const handleHeaderColumnDrop = (e: React.DragEvent, targetIndex: number) => {
    e.preventDefault();
    if (!allowSpaceReorder || draggedHeaderIndex === null || draggedHeaderIndex === targetIndex) {
      setDraggedHeaderIndex(null);
      setDragOverHeaderIndex(null);
      return;
    }

    const fromIndex = draggedHeaderIndex;
    setDraggedHeaderIndex(null);
    setDragOverHeaderIndex(null);

    handleMoveSpace(fromIndex, targetIndex);
  };

  // Quick navigation handlers
  const hasInitialAutoScrolledRef = useRef(false);
  const shouldScrollToNowRef = useRef(false);
  const handlePrevDay = useCallback(() => updateSelectedDate(subDays(selectedDate, 1)), [updateSelectedDate, selectedDate]);
  const handleNextDay = useCallback(() => updateSelectedDate(addDays(selectedDate, 1)), [updateSelectedDate, selectedDate]);
  const handleToday = useCallback(() => {
    shouldScrollToNowRef.current = true;
    updateSelectedDate(new Date());
  }, [updateSelectedDate]);

  // Compute overlap lanes once per data change in O(D + S), never once per scroll frame.
  const bookingsBySpace = useMemo(() => {
    const intervalsById = new Map<string, BookingInterval>();
    const byRoomKey = new Map<string, Reservation[]>();

    for (let i = 0; i < dayReservations.length; i++) {
      const r = dayReservations[i];
      const startMin = timeToMinutes(r.horaInicio);
      const endMin = timeToMinutes(r.horaFin);
      const isOvernight = Boolean(r.terminaDiaSiguiente) || (endMin <= startMin && endMin > 0);
      const isSecondDay = isOvernight && r.fecha !== deferredDateStr;
      const s = isSecondDay ? 0 : startMin;
      const e = (isOvernight && !isSecondDay) ? (24 * 60) : endMin;
      intervalsById.set(r.id, { s, e, isOvernight, isSecondDay });

      const normFull = normalizeSpace(r.espacio);
      const constituents = getConstituentSpaces(r.espacio);
      const keys = constituents.length > 0 ? constituents : (normFull ? [normFull] : []);
      const seenKeys = new Set<string>();
      if (normFull) {
        seenKeys.add(normFull);
        let list = byRoomKey.get(normFull);
        if (!list) { list = []; byRoomKey.set(normFull, list); }
        list.push(r);
      }
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        let list = byRoomKey.get(key);
        if (!list) { list = []; byRoomKey.set(key, list); }
        list.push(r);
      }
    }

    return new Map(activeSpaces.map(space => {
      const normSpace = normalizeSpace(space.name);
      const spaceConstituents = getConstituentSpaces(space.name);
      let spaceBookings: Reservation[];
      if (spaceConstituents.length <= 1) {
        const key = spaceConstituents[0] || normSpace;
        const direct = byRoomKey.get(key);
        const full = normSpace !== key ? byRoomKey.get(normSpace) : undefined;
        if (!full || full.length === 0) {
          spaceBookings = direct ? [...direct] : [];
        } else {
          const seen = new Set<string>();
          spaceBookings = [];
          for (const r of [...(direct || []), ...full]) {
            if (!seen.has(r.id)) { seen.add(r.id); spaceBookings.push(r); }
          }
        }
      } else {
        const seen = new Set<string>();
        spaceBookings = [];
        for (const key of [normSpace, ...spaceConstituents]) {
          const bucket = byRoomKey.get(key);
          if (!bucket) continue;
          for (const r of bucket) {
            if (!seen.has(r.id)) { seen.add(r.id); spaceBookings.push(r); }
          }
        }
      }

      spaceBookings.sort((a, b) => {
        const intA = intervalsById.get(a.id)!;
        const intB = intervalsById.get(b.id)!;
        const startDiff = intA.s - intB.s;
        if (startDiff !== 0) return startDiff;
        return intB.e - intA.e;
      });

      // Calculate non-overlapping sub-column layout for concurrent bookings
      const layoutMap = new Map<string, { colIndex: number; totalCols: number }>();
      if (spaceBookings.length > 0) {
        const clusters: Reservation[][] = [];
        let currentCluster: Reservation[] = [];
        let clusterEnd = -1;

        for (let i = 0; i < spaceBookings.length; i++) {
          const b = spaceBookings[i];
          const bInt = intervalsById.get(b.id)!;
          if (currentCluster.length === 0) {
            currentCluster.push(b);
            clusterEnd = bInt.e;
          } else if (bInt.s < clusterEnd) {
            currentCluster.push(b);
            if (bInt.e > clusterEnd) clusterEnd = bInt.e;
          } else {
            clusters.push(currentCluster);
            currentCluster = [b];
            clusterEnd = bInt.e;
          }
        }
        if (currentCluster.length > 0) {
          clusters.push(currentCluster);
        }

        for (let ci = 0; ci < clusters.length; ci++) {
          const cluster = clusters[ci];
          if (cluster.length === 1) {
            layoutMap.set(cluster[0].id, { colIndex: 0, totalCols: 1 });
            continue;
          }
          const cols: Reservation[][] = [];
          for (let i = 0; i < cluster.length; i++) {
            const b = cluster[i];
            const bInt = intervalsById.get(b.id)!;
            let placed = false;
            for (let c = 0; c < cols.length; c++) {
              const lastInCol = cols[c][cols[c].length - 1];
              const lastInt = intervalsById.get(lastInCol.id)!;
              if (lastInt.e <= bInt.s) {
                cols[c].push(b);
                layoutMap.set(b.id, { colIndex: c, totalCols: 0 });
                placed = true;
                break;
              }
            }
            if (!placed) {
              cols.push([b]);
              layoutMap.set(b.id, { colIndex: cols.length - 1, totalCols: 0 });
            }
          }
          const totalColumnsInCluster = cols.length;
          for (let i = 0; i < cluster.length; i++) {
            const entry = layoutMap.get(cluster[i].id);
            if (entry) entry.totalCols = totalColumnsInCluster;
          }
        }
      }

      const geometry = new Map<string, BookingGeometry>();
      for (let i = 0; i < spaceBookings.length; i++) {
        const res = spaceBookings[i];
        const { s, e } = intervalsById.get(res.id)!;
        const from = Math.max(s, START_MINUTES);
        const to = Math.min(e, START_MINUTES + TOTAL_MINUTES);
        geometry.set(res.id, {
          top: ((from - START_MINUTES) / 60) * HOUR_HEIGHT + 2,
          height: Math.max(38, ((to - from) / 60) * HOUR_HEIGHT) - 4,
          valid: to > from,
        });
      }
      return [space.id, { spaceBookings, layoutMap, geometry, intervalsById }] as const;
    }));
  }, [activeSpaces, dayReservations, deferredDateStr, START_MINUTES, TOTAL_MINUTES]);

  const blocksBySpace = useMemo(() => {
    const activeDayBlocks = enabledSpaceBlocks.filter(
      (b) => b.activo && deferredDateStr >= b.fechaInicio && deferredDateStr <= b.fechaFin
    );
    const map = new Map<string, readonly SpaceBlock[]>();
    if (activeDayBlocks.length === 0) {
      for (const space of activeSpaces) map.set(space.id, EMPTY_BLOCKS);
      return map;
    }
    for (const space of activeSpaces) {
      const sNorm = normalizeSpaceName(space.name);
      const matching = activeDayBlocks.filter((b) => {
        const bNorm = normalizeSpaceName(b.espacio);
        return (
          bNorm === sNorm ||
          (b.bloquearSubEspacios && sNorm.includes(bNorm)) ||
          (b.bloquearSubEspacios && bNorm.includes(sNorm))
        );
      });
      map.set(space.id, matching.length > 0 ? matching : EMPTY_BLOCKS);
    }
    return map;
  }, [enabledSpaceBlocks, activeSpaces, deferredDateStr]);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  useAvailableTimelineHeight(scrollContainerRef);

  const headerRef = useRef<HTMLDivElement>(null);
  useDragAutoScroll(scrollContainerRef, Boolean(draggedReservation || draggedHeaderIndex !== null), (x, y) => {
    const column = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-space]');
    if (column && scrollContainerRef.current?.contains(column)) {
      setDragTargetInfo(getColumnTarget(column, y, column.dataset.dropSpace!));
    } else setDragTargetInfo(null);
  });
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      handleReservationDragEnd();
      setDraggedHeaderIndex(null);
      setDragOverHeaderIndex(null);
    };
    if (!draggedReservation && draggedHeaderIndex === null) return;
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [draggedReservation, draggedHeaderIndex]);
  useEffect(() => {
    handleReservationDragEnd();
    hoverPreviewRef.current?.clear();
    setDraggedHeaderIndex(null);
    setDragOverHeaderIndex(null);
  }, [dateStr, handleReservationDragEnd]);
  const viewport = useTimelineViewport(scrollContainerRef, headerRef, TOTAL_HOURS, HOUR_HEIGHT);
  const [focusedReservationId, setFocusedReservationId] = useState<string | null>(null);
  const pendingFocus = useRef<string | null>(null);

  const handleScrollToTop = useCallback((top: number) => {
    scrollContainerRef.current?.scrollTo({ top });
  }, []);

  const handleFirstSlotShiftTab = useCallback((event: React.KeyboardEvent, spaceId: string) => {
    const idx = activeSpaces.findIndex((s) => s.id === spaceId);
    const previousSpace = idx > 0 ? activeSpaces[idx - 1] : undefined;
    const previous = previousSpace ? bookingsBySpace.get(previousSpace.id) : undefined;
    const next = previous?.spaceBookings[previous.spaceBookings.length - 1];
    if (next && previous) {
      event.preventDefault();
      pendingFocus.current = `end:${next.id}`;
      setFocusedReservationId(next.id);
      const box = previous.geometry.get(next.id);
      if (box) scrollContainerRef.current?.scrollTo({ top: Math.max(0, box.top - 10) });
    }
  }, [activeSpaces, bookingsBySpace]);

  // Auto scroll vertically only on initial mount or explicit "Hoy" jump, preserving user's scroll across days
  useEffect(() => {
    if (!scrollContainerRef.current || !currentTimeTop) return;
    if (!hasInitialAutoScrolledRef.current || shouldScrollToNowRef.current) {
      hasInitialAutoScrolledRef.current = true;
      shouldScrollToNowRef.current = false;
      const targetScroll = Math.max(0, currentTimeTop - 180);
      scrollContainerRef.current.scrollTop = targetScroll;
    }
  }, [selectedDate, currentTimeTop]);

  // Fit more rooms while keeping simultaneous reservations wide enough to use.
  const columnWidths = useMemo(() => new Map(activeSpaces.map(space => {
    const lanes = Math.max(1, ...[...bookingsBySpace.get(space.id)!.layoutMap.values()].map(layout => layout.totalCols));
    return [space.id, Math.max(isCompact ? 96 : 112, lanes * (isCompact ? 56 : 64))];
  })), [activeSpaces, bookingsBySpace, isCompact]);
  const timeColumnWidth = 48;
  const gridMinWidth = timeColumnWidth + [...columnWidths.values()].reduce((sum, width) => sum + width, 0);

  return (
    <div
      data-calendar-surface="daily"
      data-calendar-date={dateStr}
      className="w-full min-w-0 space-y-1 pb-0.5 relative"
    >
      {/* Toast Notification Banner (fallback when Sonner toaster is not mounted) */}
      {toastMessage && (
        <NotificationPortal><div className="fixed top-20 right-6 z-50 bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-xl border border-slate-700 flex items-center space-x-3 animate-in fade-in slide-in-from-top-4 duration-200 motion-reduce:animate-none">
          <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
            toastMessage.variant === 'error'
              ? 'bg-rose-500/20 text-rose-300'
              : 'bg-emerald-500/20 text-emerald-300'
          }`}>
            {toastMessage.variant === 'error' ? <AlertTriangle className="w-4 h-4" /> : <Check className="w-4 h-4" />}
          </div>
          <div>
            <div className="text-xs font-bold text-white">{toastMessage.text}</div>
            {toastMessage.sub && (
              <div className="text-[11px] text-slate-300 font-mono">{toastMessage.sub}</div>
            )}
          </div>
          {toastMessage.undoReservation && (
            <button
              type="button"
              onClick={() => void handleUndoMove(toastMessage.undoReservation!)}
              className="ml-2 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition motion-reduce:transition-none cursor-pointer shrink-0"
            >
              Deshacer
            </button>
          )}
        </div></NotificationPortal>
      )}

      {/* Top Banner if there are conflicts on this day */}
      {conflictIdsToday.size > 0 && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-1.5 flex items-center justify-between shadow-xs text-xs text-rose-900">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>
              <strong>¡Atención!</strong> Se detectaron <strong>{conflictIdsToday.size}</strong> {conflictIdsToday.size === 1 ? 'actividad' : 'actividades'} con topamiento de horario en esta fecha.
            </span>
          </div>
          <span className="text-[11px] text-rose-700 bg-white px-2 py-0.5 rounded-lg border border-rose-200 font-semibold">
            Destacadas con borde rojo
          </span>
        </div>
      )}

      {/* Top Banner if Today is a Chilean Holiday */}
      {holidayInfo && (
        <div className="bg-rose-50/90 border border-rose-200 rounded-xl px-3.5 py-1.5 flex items-center justify-between shadow-xs text-xs text-rose-900">
          <div className="flex items-center space-x-2">
            <span className="text-base">🇨🇱</span>
            <div>
              <div className="font-extrabold text-rose-950 flex items-center space-x-2">
                <span>DÍA FERIADO EN CHILE: {holidayInfo.name}</span>
                <span className="px-2 py-0.2 rounded-full text-[10px] font-bold bg-rose-200 text-rose-900">
                  {holidayInfo.isIrrenunciable ? 'Feriado Irrenunciable' : 'Feriado Oficial'}
                </span>
              </div>
              <p className="text-[11px] text-rose-800">
                Por normativa, no se programan reservas estándar en días feriados. Cualquier reserva en esta fecha requiere autorización autorizadas por un administrador o coordinador.
              </p>
            </div>
          </div>
          <span className="text-[11px] font-bold text-rose-800 bg-white px-2 py-0.5 rounded-lg border border-rose-200 shadow-2xs shrink-0">
            {dayReservations.length === 0 ? 'Sin reservas (Día Libre)' : `${dayReservations.length} reserva(s) autorizada(s)`}
          </span>
        </div>
      )}

      {/* Top Banner if Today is a Chilean Public-Sector Half-Day */}
      {halfDayInfo && (
        <div
          data-testid="daily-half-day-banner"
          className="bg-amber-50/90 border border-amber-200 rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <div className="font-bold text-amber-950 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>MEDIA JORNADA: {halfDayInfo.name}</span>
                <span className="text-[11px] font-mono tabular-nums font-semibold text-amber-800">
                  · Bloqueado desde las {halfDayInfo.cutoffTime}
                </span>
              </div>
              <p className="text-[11px] text-amber-900/90 mt-0.5">
                {halfDayInfo.source === 'manual'
                  ? 'Fecha de media jornada configurada manualmente.'
                  : `${halfDayInfo.legalReference}.`}{' '}
                El horario desde las <span className="font-mono tabular-nums font-semibold">{halfDayInfo.cutoffTime}</span> permanece bloqueado; solo se permiten reservas excepcionales autorizadas por un administrador o coordinador.
              </p>
            </div>
          </div>
          <span className="text-[11px] font-mono tabular-nums font-semibold text-amber-900 bg-white px-2.5 py-1 rounded-lg border border-amber-200 shrink-0">
            Cierre {halfDayInfo.cutoffTime}
          </span>
        </div>
      )}

      {/* 1. UNIFIED SCHEDULE CARD: INTEGRATED SUB-HEADER + TIMETABLE GRID */}
      <div className="soft-card">
      <section aria-label="Comparar espacios" className="agenda-controls relative z-30 border-b border-slate-200 bg-slate-50/75 rounded-t-xl px-2.5 py-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        {/* Left Cluster: Date Navigator + Availability Quick Filters + Active Filter Pill */}
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {showDateControls ? (
            <div className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-control)] bg-slate-50 p-0.5 gap-0.5">
              <button
                id="btn-schedule-prev"
                type="button"
                aria-label="Ir al día anterior"
                title="Día anterior"
                onClick={handlePrevDay}
                className="px-1.5 py-0.5 min-h-7 rounded-md text-xs font-semibold text-slate-700 hover:bg-white hover:text-slate-900 transition-colors motion-reduce:transition-none flex items-center justify-center"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>

              <span className="w-20 shrink-0 px-1.5 text-center text-xs font-bold text-slate-800 capitalize whitespace-nowrap">
                {format(selectedDate, "EEEE", { locale: es })}
              </span>

              <CalendarDateInput
                id="input-goto-date"
                aria-label="Seleccionar fecha para ver el horario"
                title="Ir a fecha"
                min="2020-01-01"
                max="2035-12-31"
                value={dateStr}
                onValueChange={(dateValue) => {
                  const rawVal = dateValue;
                  if (rawVal) {
                    const { correctedIso, wasAdjusted, message } = clampAndFixCalendarDate(rawVal);
                    const targetVal = correctedIso || rawVal;
                    const validation = validateStrictCalendarDate(targetVal, 2020, 2035);
                    if (validation.isValid && validation.date) {
                      setDateErrorMessage(null);
                      updateSelectedDate(validation.date);
                      if (wasAdjusted && message) {
                        setToastMessage({
                          text: 'Fecha ajustada automáticamente',
                          sub: message
                        });
                      }
                    } else {
                      setDateErrorMessage(validation.error || 'Fecha no válida.');
                      setTimeout(() => setDateErrorMessage(null), 6000);
                    }
                  }
                }}
                style={{ minWidth: '7.4rem', width: '7.6rem', paddingRight: '2rem' }}
                className="min-w-0 px-1.5 py-0.5 text-xs text-slate-800 font-mono font-semibold focus:outline-none focus:ring-2 focus:ring-blue-700 bg-white border border-[var(--border-control)] rounded-md cursor-pointer min-h-7"
              />

              <button
                id="btn-schedule-today"
                type="button"
                aria-label="Ir a la fecha de hoy"
                onClick={handleToday}
                className={`px-2 py-0.5 min-h-7 rounded-md text-xs font-bold transition-colors motion-reduce:transition-none flex items-center justify-center ${
                  isToday
                    ? 'bg-emerald-700 hover:bg-emerald-800 text-white border border-emerald-700 shadow-2xs'
                    : 'bg-white hover:bg-blue-50 text-blue-700 border border-[var(--border-control)]'
                }`}
              >
                Hoy
              </button>

              <button
                id="btn-schedule-next"
                type="button"
                aria-label="Ir al día siguiente"
                title="Día siguiente"
                onClick={handleNextDay}
                className="px-1.5 py-0.5 min-h-7 rounded-md text-xs font-semibold text-slate-700 hover:bg-white hover:text-slate-900 transition-colors motion-reduce:transition-none flex items-center justify-center"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <span className="px-2 py-0.5 min-h-7 inline-flex items-center rounded-md border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 capitalize whitespace-nowrap">
              {format(selectedDate, "EEEE dd/MM", { locale: es })}
            </span>
          )}

          {holidayInfo && (
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200 flex items-center gap-1">
              <span>🇨🇱</span>
              <span>Feriado</span>
            </span>
          )}

          {halfDayInfo && (
            <span
              className="text-[11px] font-semibold text-amber-900 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200"
              title={`Media jornada (${halfDayInfo.name}) · Bloqueado desde las ${halfDayInfo.cutoffTime}`}
            >
              <Clock className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
              <span className="font-mono tabular-nums">Media jornada · {halfDayInfo.cutoffTime}</span>
            </span>
          )}

          <div className="hidden xl:block h-4 w-px bg-slate-200" aria-hidden="true" />

          {/* Quick Space Reset */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              aria-pressed={selectedComparisonSpaces === null}
              onClick={handleResetComparisonSpaces}
              className={`min-h-7 rounded-md border px-2 text-xs font-semibold transition motion-reduce:transition-none ${
                selectedComparisonSpaces === null
                  ? 'border-slate-800 bg-slate-800 text-white'
                  : 'border-[var(--border-control)] bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Todas ({availableScheduleSpaces.length})
            </button>

            {activeSpaces.length < availableScheduleSpaces.length && availableScheduleSpaces.length > 0 && (
              <button
                type="button"
                onClick={handleShowAllComparisonSpaces}
                className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[var(--border-control)] bg-blue-50 px-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 transition motion-reduce:transition-none"
                title="Algunos espacios activos están ocultos por un filtro. Haz clic para ver todos."
              >
                <span>{activeSpaces.length}/{availableScheduleSpaces.length} visibles · Ver todas</span>
              </button>
            )}
          </div>

          {hasActiveGlobalFilters && (
            <div className="flex items-center space-x-1 text-xs text-blue-800 bg-blue-50 px-2 py-0.5 min-h-7 rounded-md border border-blue-200">
              <Filter className="w-3 h-3 text-blue-700 shrink-0" />
              <span>
                Filtrado ({dayReservations.length}/{allReservationsForToday.length})
              </span>
              <button
                type="button"
                id="btn-clear-daily-top-filter"
                aria-label="Limpiar filtro de búsqueda"
                onClick={handleClearAllFilters}
                className="hover:text-blue-900 ml-0.5 p-0.5 rounded hover:bg-blue-100 cursor-pointer flex items-center justify-center"
                title="Limpiar filtros"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        {/* Right Cluster: Important 3-Day Popover + Search + Compare Spaces + Compact + Print */}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 ml-auto">
          {upcomingImportant3Days.length > 0 && (
            <details className="relative">
              <summary className="inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-900 hover:bg-amber-100 list-none transition-colors motion-reduce:transition-none">
                <Star className="h-3 w-3 fill-amber-500 text-amber-700 shrink-0" />
                <span>Importantes</span>
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-200 px-1 text-[10px] font-extrabold text-amber-950">
                  {upcomingImportant3Days.length}
                </span>
              </summary>
              <div className="mt-1.5 space-y-2 rounded-xl border border-amber-200 bg-white p-3 shadow-lg sm:absolute sm:right-0 sm:z-40 sm:w-80">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-amber-950">
                      Actividades Importantes en los Próximos 3 Días
                    </div>
                    <p className="text-[11px] text-amber-800 mt-0.5">
                      Entre el {format(selectedDate, 'dd-MM-yyyy')} y el {format(addDays(selectedDate, 3), 'dd-MM-yyyy')}.
                    </p>
                  </div>
                </div>
                <div className="max-h-48 overflow-y-auto space-y-1 divide-y divide-amber-100/80">
                  {upcomingImportant3Days.map((item) => {
                    const itemTitle = formatDisplayTitle(
                      (item.descripcion && item.descripcion.trim()) ? item.descripcion.trim() : item.tipoActividad
                    );
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelectReservation(item)}
                        className="w-full text-left py-1.5 px-1.5 rounded-lg hover:bg-amber-50/80 transition motion-reduce:transition-none flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 truncate">{itemTitle}</div>
                          <div className="text-[10px] text-slate-600 truncate">{formatDisplayTitle(item.espacio)}</div>
                        </div>
                        <span className="font-mono text-[10px] font-bold text-amber-900 whitespace-nowrap shrink-0">
                          {item.fecha.slice(5).split('-').reverse().join('/')} {item.horaInicio}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={handleOpenPrintModal}
                  className="w-full px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-bold shadow-2xs transition motion-reduce:transition-none flex items-center justify-center space-x-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Imprimir Planilla Diaria</span>
                </button>
              </div>
            </details>
          )}

          {/* Quick Filter in Daily Timeline (only when standalone search input is enabled) */}
          {showSearchInput && (
            <div className="relative flex items-center">
              <label htmlFor="input-daily-search" className="sr-only">
                Buscar actividades en este día
              </label>
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="input-daily-search"
                type="text"
                aria-label="Buscar actividades en este día"
                placeholder="Buscar en este día..."
                value={searchQuery}
                onChange={(e) => handleDailySearchChange(e.target.value)}
                className="pl-7 pr-6 py-0.5 min-h-7 text-xs bg-white hover:bg-slate-50 focus:bg-white border border-[var(--border-control)] rounded-md text-slate-800 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-700 w-32 sm:w-36 transition-colors motion-reduce:transition-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Limpiar búsqueda del día"
                  onClick={handleClearAllFilters}
                  className="absolute right-1 text-slate-600 hover:text-slate-900 p-0.5 rounded-full hover:bg-slate-200 cursor-pointer flex items-center justify-center"
                  title="Borrar búsqueda"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          <details className="min-w-0 relative">
            <summary className="inline-flex min-h-7 items-center gap-1 cursor-pointer rounded-md border border-[var(--border-control)] bg-slate-50 px-2 py-0.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 list-none">
              Espacios a comparar: <span className="font-mono tabular-nums font-bold">{activeSpaces.length}/{availableScheduleSpaces.length}</span>
            </summary>
            <div className="mt-1.5 space-y-3 rounded-xl border border-slate-200 bg-white p-3 shadow-lg sm:absolute sm:right-0 sm:z-40 sm:w-[460px]">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={handleResetComparisonSpaces} className="min-h-9 rounded-lg border border-[var(--border-control)] px-3 text-xs font-semibold text-blue-700 hover:bg-blue-50">Todos</button>
                <button type="button" onClick={handleClearComparisonSpaces} className="min-h-9 rounded-lg border border-[var(--border-control)] px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">Limpiar selección</button>
                <label className="flex flex-wrap items-center gap-1.5 text-xs text-slate-700">Grupo
                  <select aria-label="Seleccionar grupo de espacios" value="" onChange={event => { if (event.target.value) changeComparisonSpaces(availableScheduleSpaces.filter(space => space.category === event.target.value).map(space => space.name)); }} className="min-h-9 rounded-lg border border-[var(--border-control)] bg-white px-2.5 text-xs"><option value="">Elegir categoría</option>{[...new Set(availableScheduleSpaces.map(space => space.category))].map(category => <option key={category} value={category}>{category}</option>)}</select>
                </label>
              </div>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 max-h-60 overflow-y-auto">{availableScheduleSpaces.map(space => <label key={space.id} className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                <input type="checkbox" checked={selectedComparisonSpaces === null || selectedComparisonSpaces.includes(space.name)} onChange={event => {
                  const selected = selectedComparisonSpaces ?? availableScheduleSpaces.map(item => item.name);
                  changeComparisonSpaces(event.target.checked ? [...selected, space.name] : selected.filter(name => name !== space.name));
                }} className="h-4 w-4" />
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: space.color }} />
                <span className="truncate">{formatDisplayTitle(space.name)}</span>
              </label>)}</div>
              <p className="text-xs text-slate-600">La selección cambia las columnas visibles. Se siguen aplicando los filtros de la agenda.</p>
            </div>
          </details>

          <button
            type="button"
            aria-pressed={isCompact}
            aria-label={isCompact ? 'Ampliar columnas' : 'Compactar columnas'}
            title={isCompact ? 'Ampliar columnas' : 'Compactar columnas'}
            onClick={handleToggleCompact}
            className="min-h-7 rounded-md border border-[var(--border-control)] bg-white px-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            {isCompact ? 'Ampliar' : 'Compactar'}
          </button>

        </div>
      </section>
      {showRevalidatingStatus && (
        <div
          role="status"
          aria-live="polite"
          className="border-b border-blue-200/80 bg-blue-50/90 px-3 py-1 text-xs font-semibold text-blue-800 flex items-center justify-between gap-2"
        >
          <span>Actualizando disponibilidad de la agenda…</span>
          {!isAgendaConfirmed && (
            <span className="text-[11px] font-medium text-blue-700">
              Las reservas en horarios libres se habilitarán al confirmar.
            </span>
          )}
        </div>
      )}
      {activeSpaces.length === 0 && <p role="status" className="m-2 rounded-lg border border-dashed border-slate-300 p-3 text-xs text-slate-600">No hay espacios visibles. Selecciona al menos uno o revisa el filtro de espacio de la agenda.</p>}

      {/* Active Global / Daily Filters Notification Bar */}
      {hasActiveGlobalFilters && (
        <div
          id="daily-active-filters-banner"
          className="bg-blue-50 border border-blue-200 rounded-xl px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 shadow-2xs text-xs text-blue-950"
        >
          <div className="flex items-center space-x-2 flex-wrap gap-y-1">
            <Filter className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span className="font-bold text-blue-900">Filtro activo compartido:</span>
            {activeFilterDescriptions.map((desc, i) => (
              <span
                key={i}
                className="px-2 py-0.5 bg-white border border-blue-200 rounded-lg text-blue-800 text-[11px] font-semibold"
              >
                {desc}
              </span>
            ))}
            <span className="text-[11px] text-blue-700 ml-1">
              (Mostrando <strong>{dayReservations.length}</strong> de <strong>{formatActivitiesCount(allReservationsForToday.length)}</strong> del día)
            </span>
          </div>
          <button
            type="button"
            id="btn-clear-daily-filters"
            onClick={handleClearAllFilters}
            className="px-3 py-1 bg-white hover:bg-blue-100 active:scale-95 text-blue-700 border border-[var(--border-control)] rounded-xl text-xs font-bold transition motion-reduce:transition-none flex items-center space-x-1 cursor-pointer shadow-2xs"
          >
            <RotateCcw className="w-3 h-3 text-blue-600" />
            <span>Limpiar filtros</span>
          </button>
        </div>
      )}

      {/* Differentiated Empty State Banner when no reservations match */}
      {dayReservations.length === 0 && (
        allReservationsForToday.length > 0 ? (
          <EmptyState
            id="banner-no-matches-filtered"
            compact
            variant="filtered"
            icon={<Search className="w-5 h-5" />}
            title="Sin coincidencias con los filtros activos para este día"
            description={
              <>
                Hay <strong>{formatActivitiesCount(allReservationsForToday.length)} programadas</strong> en esta fecha ({format(selectedDate, 'dd-MM-yyyy')}) que están ocultas por el filtro actual ({activeFilterDescriptions.join(', ')}).
              </>
            }
            action={{
              id: 'btn-recover-filtered-reservations',
              label: `Limpiar filtros (Recuperar ${formatActivitiesCount(allReservationsForToday.length)})`,
              icon: <RotateCcw className="w-3.5 h-3.5" />,
              onClick: handleClearAllFilters,
            }}
          />
        ) : (
          <EmptyState
            id="banner-no-reservations-today"
            compact
            variant="neutral"
            icon={<CalendarIcon className="w-5 h-5" />}
            title="Sin reservas programadas para este día"
            description={`No se registran actividades agendadas en ningún espacio para el ${format(selectedDate, 'EEEE, dd-MM-yyyy', { locale: es })}.`}
            action={
              isAgendaConfirmed
                ? {
                    label: 'Agendar Reserva',
                    icon: <Plus className="w-3.5 h-3.5" />,
                    onClick: () => handleGuardedNewReservationWithSlot(activeSpaces[0]?.name || 'AUDITORIO', dateStr, '10:00', '11:00'),
                  }
                : undefined
            }
          />
        )
      )}

      {/* Invalid date feedback alert if triggered */}
      {dateErrorMessage && (
        <div role="alert" className="px-3 py-1.5 bg-rose-50 border border-rose-300 rounded-lg text-xs text-rose-900 flex items-center justify-between shadow-xs animate-fadeIn motion-reduce:animate-none">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="font-semibold">{dateErrorMessage}</span>
          </div>
          <button
            type="button"
            aria-label="Cerrar error de fecha"
            onClick={() => setDateErrorMessage(null)}
            className="text-rose-700 hover:text-rose-950 font-bold text-sm ml-2"
          >
            ✕
          </button>
        </div>
      )}

      {/* 2. MAIN HORIZONTAL/VERTICAL DAILY TIMETABLE GRID */}
      <div className="overflow-hidden rounded-b-xl">
        <div
          ref={scrollContainerRef}
          onScroll={() => {
            hoverPreviewRef.current?.clear();
          }}
          className="overflow-x-auto overflow-y-auto min-h-[320px] h-[min(84dvh,calc(100dvh-10rem))] scrollbar-thin scrollbar-thumb-slate-300 scrollbar-track-slate-100"
        >
          <div className="relative" style={{ minWidth: `${gridMinWidth}px` }}>
            {/* STICKY HEADER ROW: "HORA" + All Space Columns */}
            <div ref={headerRef} className="sticky top-0 z-30 flex border-b border-slate-200 bg-[#f8fafc] text-xs font-bold text-slate-700 shadow-2xs">
              {/* Left "HORA" header (Sticky on horizontal & vertical scroll) */}
              <div style={{ width: timeColumnWidth }} className="shrink-0 p-1 text-[10px] text-center uppercase tracking-wide font-extrabold text-slate-600 border-r border-slate-200 bg-[#f1f5f9] flex items-center justify-center select-none sticky left-0 z-40 shadow-xs">
                HORA
              </div>

              {/* Space Column Headers (Draggable, Drop Target & Full Text Adaptive Wrapping) */}
              {activeSpaces.map((space, idx) => {
                const isSpecial = space.name === 'SALA 4';
                const isHeaderDragged = draggedHeaderIndex === idx;
                const isHeaderDropTarget = dragOverHeaderIndex === idx;
                const isReservationHeaderTarget = dragOverHeaderSpace === space.name;

                return (
                  <div
                    key={space.id}
                    data-calendar-space={space.name}
                    data-calendar-date={dateStr}
                    style={{ minWidth: columnWidths.get(space.id) }}
                    draggable={allowSpaceReorder}
                    onDragStart={(e) => handleHeaderDragStart(e, idx)}
                    onDragEnd={() => { setDraggedHeaderIndex(null); setDragOverHeaderIndex(null); }}
                    onDragOver={(e) => handleHeaderDragOver(e, idx)}
                    onDragLeave={(e) => {
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                      if (dragOverHeaderIndex === idx) setDragOverHeaderIndex(null);
                      if (dragOverHeaderSpace === space.name) setDragOverHeaderSpace(null);
                    }}
                    onDrop={(e) => {
                      if (draggedReservation) {
                        handleHeaderDrop(e, space.name);
                      } else if (allowSpaceReorder) {
                        handleHeaderColumnDrop(e, idx);
                      }
                    }}
                    className={`flex-1 px-1 py-1 text-center border-r border-slate-200 transition-colors select-none relative group/header flex flex-col justify-center ${
                      allowSpaceReorder ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
                    } ${
                      isReservationHeaderTarget
                        ? 'bg-blue-100 text-blue-900 ring-2 ring-blue-500 ring-inset scale-[1.02] z-40'
                        : isHeaderDropTarget
                        ? 'bg-blue-100/90 text-blue-950 border-l-4 border-l-blue-600 ring-2 ring-blue-400/70 shadow-inner z-30'
                        : isHeaderDragged
                        ? 'opacity-30 bg-slate-300 border-2 border-dashed border-slate-400'
                        : isSpecial
                        ? 'bg-[#fffaf5] text-amber-900'
                        : 'bg-[#f8fafc] text-slate-800 hover:bg-slate-100/90'
                    }`}
                    title={
                      allowSpaceReorder
                        ? `Arrastra la columna para reordenar o usa las flechas ◀ ▶ para mover ${space.name} al instante`
                        : `${space.name} (orden fijo)`
                    }
                  >
                    <div className="flex items-center justify-between w-full gap-0.5">
                      {/* Botón mover a la izquierda */}
                      {allowSpaceReorder && idx > 0 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveSpace(idx, idx - 1);
                          }}
                          className="p-1 rounded-md text-slate-600 hover:text-blue-700 hover:bg-blue-100/80 transition motion-reduce:transition-none cursor-pointer active:scale-90 shrink-0"
                          title={`Mover "${space.name}" a la izquierda`}
                          aria-label={`Mover "${space.name}" a la izquierda`}
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        allowSpaceReorder && <span className="w-4 shrink-0" />
                      )}

                      {/* Título de espacio completo - Adaptado con salto de línea natural y sin truncar */}
                      <div className="flex items-center justify-center gap-1 min-w-0 flex-1 px-1">
                        {allowSpaceReorder && (
                          <GripVertical className="w-3.5 h-3.5 text-slate-500 group-hover/header:text-blue-700 transition motion-reduce:transition-none shrink-0 cursor-grab active:cursor-grabbing" />
                        )}
                        <span
                          className="h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: space.color || '#64748b' }}
                          aria-hidden="true"
                        />
                        <span className="font-extrabold text-[10.5px] sm:text-[11px] uppercase tracking-tight text-slate-800 leading-tight text-center break-words select-none hyphens-auto">
                          {space.name}
                        </span>
                      </div>

                      {/* Botón mover a la derecha */}
                      {allowSpaceReorder && idx < activeSpaces.length - 1 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveSpace(idx, idx + 1);
                          }}
                          className="p-1 rounded-md text-slate-600 hover:text-blue-700 hover:bg-blue-100/80 transition motion-reduce:transition-none cursor-pointer active:scale-90 shrink-0"
                          title={`Mover "${space.name}" a la derecha`}
                          aria-label={`Mover "${space.name}" a la derecha`}
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        allowSpaceReorder && <span className="w-4 shrink-0" />
                      )}
                    </div>
                    {isReservationHeaderTarget && (
                      <span className="text-[9px] font-bold text-blue-600 block leading-tight mt-0.5">
                        🎯 Soltar aquí
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {/* GRID BODY: Left time labels + Space Columns + Time Line + Floating Event Cards */}
            <div className="relative flex" style={{ height: `${TOTAL_HEIGHT}px` }}>
              {/* 1. LEFT TIME COLUMN (08:00 to 22:00) - Sticky on horizontal scroll */}
              <div style={{ width: timeColumnWidth }} className="shrink-0 bg-[#f8fafc] border-r border-slate-200 sticky left-0 select-none z-20 shadow-xs">
                {hourSlots.map((h, i) => {
                  const topPx = i * HOUR_HEIGHT;
                  const hourLabel = `${String(h).padStart(2, '0')}:00`;

                  return (
                    <div
                      key={h}
                      style={{ top: `${topPx}px`, height: `${HOUR_HEIGHT}px` }}
                      className="absolute left-0 right-0 border-b border-slate-200 flex items-start justify-center pt-1.5 text-[10px] sm:text-[10.5px] font-semibold font-mono text-slate-600"
                    >
                      {hourLabel}
                    </div>
                  );
                })}

                {/* RED BADGE FOR CURRENT TIME (e.g. "15:06") */}
                {isToday && currentTimeTop !== null && (
                  <div
                    style={{ top: `${currentTimeTop - 11}px` }}
                    className="absolute left-1.5 z-40 bg-[#dc2626] text-white text-[10.5px] font-mono font-extrabold px-1.5 py-0.5 rounded shadow-sm text-center leading-none"
                  >
                    {currentTimeFormatted}
                  </div>
                )}

                {/* AMBER TAG FOR HALF-DAY CUTOFF (13:30) */}
                {halfDayInfo && halfDayCutoffTop !== null && (
                  <div
                    style={{ top: `${halfDayCutoffTop - 10}px` }}
                    title={`Bloqueo por media jornada desde las ${halfDayInfo.cutoffTime}`}
                    className="absolute left-1 right-1 z-30 bg-amber-600 text-white text-[10px] font-mono tabular-nums font-bold px-1 py-0.5 rounded text-center leading-none shadow-2xs"
                  >
                    {halfDayInfo.cutoffTime}
                  </div>
                )}
              </div>

              {/* 2. SPACE COLUMNS & GRID BACKGROUND */}
              <div className="flex-1 flex relative">
                {/* Horizontal Hour Lines */}
                <div className="absolute inset-0 pointer-events-none z-0">
                  {hourSlots.map((h, i) => (
                    <div
                      key={h}
                      style={{ top: `${i * HOUR_HEIGHT}px`, height: `${HOUR_HEIGHT}px` }}
                      className="w-full border-b border-slate-100"
                    />
                  ))}
                </div>

                {/* HALF-DAY BLOCKED AFTERNOON OVERLAY (FROM 13:30 ONWARDS) */}
                {halfDayInfo && halfDayCutoffTop !== null && (
                  <>
                    <div
                      aria-hidden="true"
                      style={{ top: `${halfDayCutoffTop}px`, bottom: 0 }}
                      className="absolute left-0 right-0 pointer-events-none z-[5] bg-[repeating-linear-gradient(-45deg,rgba(245,158,11,0.09)_0px,rgba(245,158,11,0.09)_6px,rgba(254,243,199,0.22)_6px,rgba(254,243,199,0.22)_12px)]"
                    />
                    <div
                      data-testid="daily-half-day-cutoff-line"
                      style={{ top: `${halfDayCutoffTop}px` }}
                      className="absolute left-0 right-0 border-t-2 border-dashed border-amber-600 z-20 pointer-events-none"
                    >
                      <div className="inline-flex items-center gap-1.5 ml-2 -translate-y-1/2 bg-amber-100 text-amber-950 border border-amber-300 rounded px-2 py-0.5 text-[10.5px] font-semibold shadow-2xs">
                        <Clock className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
                        <span className="font-mono tabular-nums font-bold">{halfDayInfo.cutoffTime}</span>
                        <span>· Horario bloqueado por media jornada ({halfDayInfo.name})</span>
                      </div>
                    </div>
                  </>
                )}

                {/* CURRENT TIME RED HORIZONTAL LINE ACROSS ALL COLUMNS */}
                {isToday && currentTimeTop !== null && (
                  <div
                    style={{ top: `${currentTimeTop}px` }}
                    className="absolute left-0 right-0 h-[2px] bg-[#dc2626] z-30 pointer-events-none shadow-xs"
                  >
                    <div className="absolute -top-1 -bottom-1 left-0 right-0 bg-red-500/10 pointer-events-none" />
                  </div>
                )}

                {/* Space Columns Container (Droppable Zones) */}
                {activeSpaces.map((space) => {
                  const { spaceBookings, layoutMap, geometry, intervalsById } = bookingsBySpace.get(space.id)!;
                  const columnDragTarget = dragTargetInfo?.spaceName === space.name ? dragTargetInfo : null;

                  return (
                    <DailyTimelineColumn
                      key={space.id}
                      space={space}
                      columnWidth={columnWidths.get(space.id)}
                      dateStr={deferredDateStr}
                      halfDayInfo={halfDayInfo}
                      hourSlots={hourSlots}
                      totalHours={TOTAL_HOURS}
                      hourHeight={HOUR_HEIGHT}
                      startMinutes={START_MINUTES}
                      totalMinutes={TOTAL_MINUTES}
                      endHour={END_HOUR}
                      spaceBookings={spaceBookings}
                      layoutMap={layoutMap}
                      geometry={geometry}
                      intervalsById={intervalsById}
                      spaceBlocks={blocksBySpace.get(space.id) ?? EMPTY_BLOCKS}
                      viewportStart={viewport.start}
                      viewportEnd={viewport.end}
                      dragTargetInfo={columnDragTarget}
                      draggedReservationId={draggedReservation?.id ?? null}
                      focusedReservationId={focusedReservationId}
                      movingReservationId={movingReservationId}
                      recentlyMovedReservationId={recentlyMovedId}
                      conflictIdsToday={conflictIdsToday}
                      canDragReservation={Boolean(onUpdateReservation)}
                      pendingFocusRef={pendingFocus}
                      onSetFocusedReservationId={setFocusedReservationId}
                      onScrollToTop={handleScrollToTop}
                      onFirstSlotShiftTab={handleFirstSlotShiftTab}
                      onColumnDragOver={handleColumnDragOver}
                      onColumnDragLeave={handleColumnDragLeave}
                      onColumnDrop={handleColumnDrop}
                      onNewReservationWithSlot={handleGuardedNewReservationWithSlot}
                      onNavigateToMaintenance={onNavigateToMaintenance}
                      onSelectReservation={onSelectReservation}
                      onReplaceReservation={onReplaceReservation}
                      onDuplicateReservation={onDuplicateReservation}
                      onEditReservation={onEditReservation}
                      onRequestDelete={onRequestDelete}
                      onDeleteReservation={onDeleteReservation}
                      onReservationDragStart={handleReservationDragStart}
                      onReservationDragEnd={handleReservationDragEnd}
                      onShowHover={handleShowHover}
                      onHideHover={handleHideHover}
                      getReservationTypeVisual={getReservationTypeVisual}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Legend & Quick Summary (shown when rendered standalone without unified AppFooter) */}
        {showLegendFooter && (
          <div className="py-1 px-2.5 bg-[#f8fafc] border-t border-slate-200 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs text-slate-600 leading-tight">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold text-slate-700">Categorías:</span>
              <div className="flex items-center space-x-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#dbeafe] border border-[#bfdbfe]" />
                <span>Taller Municipal</span>
              </div>
              <div className="flex items-center space-x-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#fef3c7] border border-[#fde047]" />
                <span>Taller JJV</span>
              </div>
              <div className="flex items-center space-x-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#dcfce7] border border-[#bbf7d0]" />
                <span>Taller CCD / Deportes</span>
              </div>
              <div className="flex items-center space-x-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#d1fae5] border border-[#a7f3d0]" />
                <span>Préstamo / CAM</span>
              </div>
              <div className="flex items-center space-x-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#ffedd5] border border-[#fed7aa]" />
                <span>Ensayo / Danza</span>
              </div>
            </div>

            <div className="flex items-center space-x-2 text-slate-600 font-mono tabular-nums">
              <span>Total: <strong>{dayReservations.length}</strong> {dayReservations.length === 1 ? 'actividad' : 'actividades'} en <strong>{activeSpaces.length}</strong> {activeSpaces.length === 1 ? 'espacio' : 'espacios'}</span>
            </div>
          </div>
        )}
      </div>
      </div>

      {/* Print PDF Schedule Modal - Lazy Loaded with Suspense */}
      {isPrintModalOpen && (
        <Suspense fallback={null}>
          <PrintScheduleModal
            isOpen={isPrintModalOpen}
            onClose={handleClosePrintModal}
            reservations={suppliedReservations}
            spaces={spaces}
            initialDate={dateStr}
          />
        </Suspense>
      )}

      {/* Floating Hover Card Popup (Isolated to avoid grid re-renders on pointer move) */}
      <DailyHoverPreview ref={hoverPreviewRef} disabled={Boolean(draggedReservation)} />
    </div>
  );
};

export const DailyUsageView = React.memo(DailyUsageViewComponent);

