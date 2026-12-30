import { getAttendanceStatus } from '../utils/reservationAttendance';
// Limpieza: se retiraron únicamente imports sin referencias.
import { useReservationVisuals } from '../contexts/ReservationVisualsContext';
import {
  computeAllRoomsDaySummary,
  filterEnabledSpaceReservations,
  formatDurationCompact,
  getEnabledSpaces,
  getRoomLiveStatus,
  hasEnabledSpace,
} from '../utils/spaceAvailability';
import { useReservationDateIndex } from '../utils/reservationIndex';
import type { AgendaReadState } from '../utils/agendaPeriod';
import { VirtualCardGrid } from './common/VirtualCardGrid';
import { EmptyState } from './common/EmptyState';
import React, { useState, useMemo, useRef, useEffect, useDeferredValue, useCallback, useSyncExternalStore } from 'react';
import { Reservation, SpaceInfo, SpaceBlock, SpaceRating } from '../types';
import {
  AuthUser,
  userCanCreateReservations,
  userCanEditReservations,
  userCanDeleteReservations
} from '../services/authService';
import { normalizeSpaceName } from '../data/spacesData';
import { formatDateYYYYMMDD, parseDateToNoon } from '../utils/dateUtils';
import { getChileanHalfDayInfo, getManualHalfDaysVersion, subscribeManualHalfDays } from '../utils/holidayUtils';
import { getFuzzyMatchIds } from '../utils/fuzzySearch';
import { formatDisplayTitle, normalizeActivityType } from '../utils/reservationVisuals';
import { canReplaceOccurrence } from '../utils/reservationReplacement';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  AlertTriangle,
  Star,
  Plus,
  Search,
  X,
  Edit2,
  Eye,
  Copy,
  Trash2,
  Wrench,
  Repeat,
  FileCheck,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  MoreHorizontal,
  Users,
  Sparkles
} from 'lucide-react';

interface MobileAgendaViewProps {
  reservations: Reservation[];
  allReservations?: Reservation[];
  reservationDateIndex?: Map<string, Reservation[]>;
  allReservationDateIndex?: Map<string, Reservation[]>;
  conflictReservationIds?: Set<string>;
  spaces: readonly SpaceInfo[];
  spaceBlocks?: readonly SpaceBlock[];
  selectedDate: Date;
  onDateChange: (date: Date) => void;
  onSelectReservation: (reservation: Reservation) => void;
  onEditReservation: (reservation: Reservation) => void;
  onDuplicateReservation?: (reservation: Reservation) => void;
  onReplaceReservation?: (reservation: Reservation) => void;
  onDeleteReservation?: (id: string, isSeries?: boolean, seriesId?: string) => void;
  onRequestDelete?: (reservation: Reservation) => void;
  onNewReservationForDate?: (dateStr: string, space?: string, startTime?: string, endTime?: string) => void;
  onOpenRating?: (reservation: Reservation, rating?: SpaceRating) => void;
  ratings?: SpaceRating[];
  currentUser?: AuthUser | null;
  onSwitchToDesktopView?: () => void;
  agendaReadState?: AgendaReadState;
  isRevalidating?: boolean;
  showHeaderDateControls?: boolean;
  showSearchInput?: boolean;
  hasExternalFilters?: boolean;
  onClearExternalFilters?: () => void;
}

const DAY_NAMES_SHORT = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];

const EMPTY_MOBILE_RESERVATIONS: Reservation[] = [];

const MobileAgendaViewComponent: React.FC<MobileAgendaViewProps> = ({
  reservations: suppliedReservations,
  allReservations,
  reservationDateIndex: suppliedDateIndex,
  allReservationDateIndex: suppliedAllDateIndex,
  conflictReservationIds,
  spaces: spaceCatalog,
  spaceBlocks = [],
  selectedDate,
  onDateChange,
  onSelectReservation,
  onEditReservation,
  onDuplicateReservation,
  onReplaceReservation,
  onDeleteReservation,
  onRequestDelete,
  onNewReservationForDate,
  onOpenRating,
  ratings = [],
  currentUser,
  agendaReadState = 'confirmed',
  isRevalidating = false,
  showHeaderDateControls = true,
  showSearchInput = true,
  hasExternalFilters = false,
  onClearExternalFilters
}) => {
  const isAgendaConfirmed = agendaReadState === 'confirmed';
  const showRevalidatingStatus = isRevalidating || agendaReadState === 'updating' || agendaReadState === 'loading';
  const spaces = useMemo(() => getEnabledSpaces(spaceCatalog), [spaceCatalog]);
  const reservations = useMemo(
    () => (suppliedDateIndex ? EMPTY_MOBILE_RESERVATIONS : filterEnabledSpaceReservations(suppliedReservations, spaceCatalog)),
    [suppliedDateIndex, suppliedReservations, spaceCatalog]
  );
  const { getReservationTypeVisual, legend } = useReservationVisuals();
  const [selectedSpaceFilter, setSelectedSpaceFilter] = useState<string>('ALL');
  useEffect(() => {
    if (selectedSpaceFilter !== 'ALL' && !spaces.some(space => space.name === selectedSpaceFilter || space.id === selectedSpaceFilter)) setSelectedSpaceFilter('ALL');
  }, [spaces, selectedSpaceFilter]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState<boolean>(false);
  const [onlyImportant, setOnlyImportant] = useState<boolean>(false);
  const [onlyConflicts, setOnlyConflicts] = useState<boolean>(false);
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<string>('ALL');
  const hasActiveMobileFilters =
    selectedSpaceFilter !== 'ALL' ||
    selectedTypeFilter !== 'ALL' ||
    onlyImportant ||
    onlyConflicts ||
    (showSearchInput && Boolean(searchQuery.trim())) ||
    hasExternalFilters;
  const resetMobileFilters = useCallback(() => {
    setSelectedSpaceFilter('ALL');
    setSelectedTypeFilter('ALL');
    setOnlyImportant(false);
    setOnlyConflicts(false);
    setSearchQuery('');
    onClearExternalFilters?.();
  }, [onClearExternalFilters]);
  const [mobileTab, setMobileTab] = useState<'bookings' | 'free'>('bookings');
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  const [activeActionMenuId, setActiveActionMenuId] = useState<string | null>(null);

  const canCreate = userCanCreateReservations(currentUser);
  const canEdit = userCanEditReservations(currentUser);
  const canDelete = userCanDeleteReservations(currentUser);

  const dayStripRef = useRef<HTMLDivElement>(null);
  const selectedDayIso = useMemo(() => formatDateYYYYMMDD(selectedDate), [selectedDate]);
  const deferredDayIso = useDeferredValue(selectedDayIso);
  const manualHalfDaysVersion = useSyncExternalStore(subscribeManualHalfDays, getManualHalfDaysVersion, getManualHalfDaysVersion);
  const selectedDayHalfDayInfo = useMemo(
    () => getChileanHalfDayInfo(selectedDayIso),
    [selectedDayIso, manualHalfDaysVersion],
  );

  // Map of spaces for quick color and category lookup
  const spaceMap = useMemo(() => {
    const map = new Map<string, SpaceInfo>();
    spaces.forEach((s) => {
      map.set(normalizeSpaceName(s.name), s);
      map.set(s.id.toUpperCase(), s);
    });
    return map;
  }, [spaces]);

  // Compute map of ratings by reservation ID
  const ratingByReservationId = useMemo(() => {
    const map = new Map<string, SpaceRating>();
    ratings.forEach((r) => {
      if (r.reservationId) {
        map.set(r.reservationId, r);
      }
    });
    return map;
  }, [ratings]);

  const localFilteredIndex = useReservationDateIndex(suppliedDateIndex ? EMPTY_MOBILE_RESERVATIONS : reservations);
  const filteredIndex = suppliedDateIndex ?? localFilteredIndex;
  const allIndexSource = suppliedAllDateIndex
    ? EMPTY_MOBILE_RESERVATIONS
    : (allReservations ?? (suppliedDateIndex ? EMPTY_MOBILE_RESERVATIONS : reservations));
  const localAllIndex = useReservationDateIndex(allIndexSource);
  const allIndex = suppliedAllDateIndex ?? (!allReservations && suppliedDateIndex ? suppliedDateIndex : localAllIndex);

  // Generate 16-day window around selectedDate using prebuilt O(1) date index
  const dayStripItems = useMemo(() => {
    const items = [];
    const base = new Date(selectedDate);
    base.setHours(12, 0, 0, 0);
    const todayIso = formatDateYYYYMMDD(new Date());

    for (let offset = -4; offset <= 11; offset++) {
      const d = new Date(base);
      d.setDate(d.getDate() + offset);
      const iso = formatDateYYYYMMDD(d);
      const list = allIndex.get(iso);
      let count = 0;
      if (list) {
        for (let i = 0; i < list.length; i++) {
          const r = list[i];
          if (r.fecha === iso && (!r.estado || r.estado === 'activa')) {
            count++;
          }
        }
      }

      items.push({
        date: d,
        iso,
        dayNum: d.getDate(),
        dayName: DAY_NAMES_SHORT[d.getDay()],
        isToday: todayIso === iso,
        isSelected: selectedDayIso === iso,
        isHalfDay: Boolean(getChileanHalfDayInfo(iso)),
        count
      });
    }
    return items;
  }, [selectedDate, selectedDayIso, allIndex, manualHalfDaysVersion]);

  // Center selected day in horizontal scrollbar immediately without queuing smooth scroll animations
  useEffect(() => {
    if (!dayStripRef.current) return;
    const selectedEl = dayStripRef.current.querySelector('[data-selected="true"]');
    if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
      selectedEl.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });
    }
  }, [selectedDayIso]);

  // Filter reservations for the selected day from O(1) date index
  const dayReservations = useMemo(() => {
    const dayBucket = filteredIndex.get(deferredDayIso) || [];
    return dayBucket
      .filter((r) => r.fecha === deferredDayIso && (!r.estado || r.estado === 'activa'))
      .sort((a, b) => {
        if (a.horaInicio !== b.horaInicio) return a.horaInicio < b.horaInicio ? -1 : 1;
        return a.espacio.localeCompare(b.espacio);
      });
  }, [filteredIndex, deferredDayIso]);

  // Active space blocks for selected day
  const activeSpaceBlocksToday = useMemo(() => {
    return spaceBlocks.filter((b) => {
      if (!b.activo) return false;
      if (!hasEnabledSpace(b.espacio, spaceCatalog)) return false;
      return b.fechaInicio <= deferredDayIso && deferredDayIso <= b.fechaFin;
    });
  }, [spaceBlocks, spaceCatalog, deferredDayIso]);

  // Available spaces that have reservations today (for quick filter chips, expanding compound spaces)
  const spacesWithBookingsToday = useMemo(() => {
    const counts = new Map<string, number>();
    dayReservations.forEach((r) => {
      const parts = (r.espacio || '').split(/[+/]/).map((s) => normalizeSpaceName(s.trim())).filter(Boolean);
      const uniqueParts = new Set(parts.length > 0 ? parts : [normalizeSpaceName(r.espacio)]);
      uniqueParts.forEach((canon) => {
        counts.set(canon, (counts.get(canon) || 0) + 1);
      });
    });
    return counts;
  }, [dayReservations]);

  // Count conflicts today
  const conflictsTodayCount = useMemo(() => {
    if (!conflictReservationIds) return 0;
    return dayReservations.filter((r) => conflictReservationIds.has(r.id)).length;
  }, [dayReservations, conflictReservationIds]);

  // Filtered reservations based on user controls
  const filteredDayReservations = useMemo(() => {
    const rawSearch = showSearchInput ? deferredSearchQuery.trim() : '';
    const fuzzyIds = rawSearch ? getFuzzyMatchIds(dayReservations, rawSearch) : null;

    return dayReservations.filter((r) => {
      // Space filter (matches compound spaces like "SALA 2 / SALA 3")
      if (selectedSpaceFilter !== 'ALL') {
        const parts = (r.espacio || '').split(/[+/]/).map((s) => normalizeSpaceName(s.trim())).filter(Boolean);
        const matches = parts.length > 0
          ? parts.includes(selectedSpaceFilter)
          : normalizeSpaceName(r.espacio) === selectedSpaceFilter;
        if (!matches) return false;
      }

      // Important filter
      if (onlyImportant && r.importante !== 'Sí') {
        return false;
      }

      // Conflict filter
      if (onlyConflicts && conflictReservationIds && !conflictReservationIds.has(r.id)) {
        return false;
      }

      // Activity type filter
      if (selectedTypeFilter !== 'ALL' && normalizeActivityType(r.tipoActividad) !== selectedTypeFilter) {
        return false;
      }

      // Search query filter (fuzzy search with typo tolerance)
      if (fuzzyIds && !fuzzyIds.has(r.id)) {
        return false;
      }

      return true;
    });
  }, [dayReservations, selectedSpaceFilter, selectedTypeFilter, onlyImportant, onlyConflicts, conflictReservationIds, deferredSearchQuery]);

  // Navigation handlers
  const handlePrevDay = useCallback(() => {
    const prev = new Date(selectedDate);
    prev.setDate(prev.getDate() - 1);
    onDateChange(prev);
  }, [selectedDate, onDateChange]);

  const handleNextDay = useCallback(() => {
    const next = new Date(selectedDate);
    next.setDate(next.getDate() + 1);
    onDateChange(next);
  }, [selectedDate, onDateChange]);

  const handleGoToday = useCallback(() => {
    onDateChange(new Date());
  }, [onDateChange]);

  const handleDateInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.value) {
      const parsed = parseDateToNoon(e.target.value);
      onDateChange(parsed);
    }
  }, [onDateChange]);

  const toggleCardExpand = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedCards((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleClearSearch = useCallback(() => setSearchQuery(''), []);
  const handleToggleFilterPanel = useCallback(() => setIsFilterPanelOpen((open) => !open), []);

  const todayIso = formatDateYYYYMMDD(new Date());
  const isTodayActive = selectedDayIso === todayIso;
  const isDeferredToday = deferredDayIso === todayIso;
  const nowForRender = isDeferredToday ? new Date() : null;
  const nowMinutesForRender = nowForRender ? nowForRender.getHours() * 60 + nowForRender.getMinutes() : 0;

  // Helper for current live status (handles overnight events crossing midnight)
  const getLiveStatus = (horaInicio: string, horaFin: string, terminaDiaSiguiente?: boolean) => {
    if (!isDeferredToday) return null;

    const [sh, sm] = horaInicio.split(':').map(Number);
    const [eh, em] = horaFin.split(':').map(Number);
    const startMin = sh * 60 + sm;
    let endMin = eh * 60 + em;
    if (terminaDiaSiguiente || (endMin <= startMin && startMin > 0)) endMin += 1440;

    if (nowMinutesForRender >= startMin && nowMinutesForRender < endMin) {
      return { status: 'live', label: 'En curso ahora' };
    }
    if (nowMinutesForRender < startMin) {
      return { status: 'upcoming', label: 'Próxima' };
    }
    return { status: 'passed', label: 'Finalizada' };
  };

  const dayRoomSummaries = useMemo(() => {
    if (!isAgendaConfirmed) return null;
    const daySource = allIndex.get(deferredDayIso) || [];
    return computeAllRoomsDaySummary(spaces, deferredDayIso, daySource, spaceBlocks, { minSlotMinutes: 30 });
  }, [isAgendaConfirmed, spaces, deferredDayIso, allIndex, spaceBlocks]);

  const freeSpacesToday = useMemo(() => {
    if (mobileTab !== 'free' || !dayRoomSummaries) return [];
    const daySource = allIndex.get(deferredDayIso) || [];
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    return spaces
      .map((space) => {
        const summary = dayRoomSummaries.get(space.name)!;
        const live = getRoomLiveStatus(space.name, deferredDayIso, nowMin, daySource, spaceBlocks);
        return { space, summary, live };
      })
      .sort((a, b) => {
        if (isDeferredToday) {
          const aFreeNow = a.live.status === 'free' ? 1 : 0;
          const bFreeNow = b.live.status === 'free' ? 1 : 0;
          if (aFreeNow !== bFreeNow) return bFreeNow - aFreeNow;
        }
        return b.summary.freeMinutes - a.summary.freeMinutes;
      });
  }, [mobileTab, dayRoomSummaries, spaces, deferredDayIso, allIndex, spaceBlocks, isDeferredToday]);

  const roomsWithFreeSlotsCount = useMemo(() => {
    if (!dayRoomSummaries) return 0;
    let count = 0;
    for (const sp of spaces) {
      if ((dayRoomSummaries.get(sp.name)?.slots.length ?? 0) > 0) count++;
    }
    return count;
  }, [dayRoomSummaries, spaces]);

  const renderReservation = (res: Reservation) => {
            const spaceInfo = spaceMap.get(normalizeSpaceName(res.espacio));
            const spaceColor = spaceInfo?.color || '#2563eb';
            const isConflict = conflictReservationIds?.has(res.id);
            const liveState = getLiveStatus(res.horaInicio, res.horaFin, res.terminaDiaSiguiente);
            const isExpanded = expandedCards.has(res.id);
            const existingRating = ratingByReservationId.get(res.id);
            const attendance = getAttendanceStatus(res);
            const isRealizada = attendance === 'Sí';
            const attendanceLabel = isRealizada ? 'Realizada' : attendance === 'No' ? 'No asistió' : 'Pendiente';
            const typeVisual = getReservationTypeVisual(res);
            const isActionMenuOpen = activeActionMenuId === res.id;
            const mainTitle = (res.descripcion && res.descripcion.trim()) ? res.descripcion.trim() : res.tipoActividad;
            const displayTitle = formatDisplayTitle(mainTitle);

            return (
              <article
                key={res.id}
                id={`mobile-reservation-card-${res.id}`}
                data-reservation-id={res.id}
                className={`relative bg-white rounded-xl border transition-all overflow-hidden ${
                  isConflict
                    ? 'border-rose-300 ring-2 ring-rose-200/60 bg-rose-50/20'
                    : liveState?.status === 'live'
                    ? 'border-blue-300 ring-2 ring-blue-100'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                {/* Visual reservation-type stripe on left */}
                <div
                  className="absolute left-0 top-0 bottom-0 w-1.5"
                  style={{ backgroundColor: isConflict ? '#e11d48' : typeVisual.accent }}
                />

                <div className="pl-3.5 pr-3 py-2.5 space-y-2">
                  {/* Card Header: Time slot + Status */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center space-x-2">
                      <div className="flex items-center space-x-1.5 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-md text-slate-800 font-bold text-xs font-mono tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>{res.horaInicio} - {res.horaFin}</span>
                      </div>
                      {res.terminaDiaSiguiente && (
                        <span className="text-xs font-extrabold bg-indigo-100 text-indigo-900 px-1.5 py-0.5 rounded">
                          +1 día
                        </span>
                      )}
                    </div>

                    <div className="flex items-center space-x-1.5">
                      {res.estado === 'cancelada' ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">
                          Cancelada
                        </span>
                      ) : liveState?.status === 'live' ? (
                        <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                          <span>En curso</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold">
                          Confirmada
                        </span>
                      )}

                      {res.importante === 'Sí' && (
                        <span className="p-1 rounded-md bg-amber-100 text-amber-800" title="Actividad Importante">
                          <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-600" />
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Space & Activity Title (semantic button for detail view) */}
                  <div>
                    <button
                      type="button"
                      onClick={() => onSelectReservation(res)}
                      aria-label={`Ver detalles de ${displayTitle} en ${formatDisplayTitle(res.espacio)}`}
                      className="w-full text-left rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 cursor-pointer group"
                    >
                      <div className="flex items-center space-x-2 mb-1">
                        <span className="text-sm font-semibold text-slate-600 flex items-center gap-1.5 min-w-0">
                          <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: spaceColor }} />
                          <span className="truncate">{formatDisplayTitle(res.espacio)}</span>
                        </span>
                      </div>

                      <h4 className="text-xs sm:text-sm font-bold text-slate-900 group-hover:text-blue-700 leading-snug line-clamp-2 break-words" title={formatDisplayTitle(mainTitle)}>
                        {displayTitle || 'Sin descripción'}
                      </h4>
                    </button>
                  </div>

                  {/* Badges and metadata */}
                  <div className="flex flex-wrap items-center gap-1.5 text-sm">
                    {res.reemplazaReservaId && (
                      <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 font-semibold border border-amber-200">
                        <span>🔄 Reemplazo por el día</span>
                      </span>
                    )}
                    {res.actividadRecurrente === 'Sí' && (
                      <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 font-semibold border border-indigo-200">
                        <Repeat className="w-3 h-3" />
                        <span>Serie {res.indiceEnSerie ? `${res.indiceEnSerie}/${res.totalEnSerie || '?'}` : 'Recurrente'}</span>
                      </span>
                    )}

                    {res.requiereCartaCompromiso && (
                      <span
                        className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded-md font-semibold border ${
                          res.cartaCompromisoAdjunta
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : res.cartaCompromisoDescargada
                            ? 'bg-blue-50 text-blue-700 border-blue-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}
                      >
                        <FileCheck className="w-3 h-3" />
                        <span>
                          {res.cartaCompromisoAdjunta
                            ? 'Carta Adjunta'
                            : res.cartaCompromisoDescargada
                            ? 'Carta Descargada'
                            : 'Carta Pendiente'}
                        </span>
                      </span>
                    )}

                    {res.equipamientoSolicitado && res.equipamientoSolicitado.length > 0 && (
                      <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold">
                        <span>📦 {res.equipamientoSolicitado.length} equipos</span>
                      </span>
                    )}

                    {existingRating && (
                      <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 font-bold border border-amber-200">
                        <Star className="w-3 h-3 fill-amber-500 text-amber-600" />
                        <span>{existingRating.puntajeGeneral} ★ ({existingRating.auxiliarName})</span>
                      </span>
                    )}
                  </div>

                  {/* Expandable comments / equipment preview */}
                  {(res.comentarios || (res.equipamientoSolicitado && res.equipamientoSolicitado.length > 0)) && (
                    <div>
                      {isExpanded ? (
                        <div className="mt-1 p-2.5 rounded-xl bg-slate-100/80 text-xs text-slate-700 space-y-1.5 animate-fadeIn">
                          {res.comentarios && (
                            <p className="text-sm">
                              <strong className="text-slate-900">Comentarios:</strong> {res.comentarios}
                            </p>
                          )}
                          {res.equipamientoSolicitado && res.equipamientoSolicitado.length > 0 && (
                            <div className="text-sm">
                              <strong className="text-slate-900">Equipamiento:</strong>
                              <ul className="list-disc pl-4 space-y-0.5 mt-0.5">
                                {res.equipamientoSolicitado.map((eq, i) => (
                                  <li key={i}>{eq.quantity}x {eq.equipmentName} {eq.notes ? `(${eq.notes})` : ''}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={(e) => toggleCardExpand(res.id, e)}
                            className="text-blue-700 text-sm font-bold flex items-center space-x-1 cursor-pointer pt-1"
                          >
                            <span>Menos detalles</span>
                            <ChevronUp className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => toggleCardExpand(res.id, e)}
                          className="text-blue-700 text-sm font-semibold flex items-center space-x-1 cursor-pointer hover:underline"
                        >
                          <span>Ver notas y equipos</span>
                          <ChevronDown className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}

                  {/* Always-visible primary actions & overflow menu */}
                  <div
                    className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700">Asistencia: {attendanceLabel}</span>

                    <div className="flex items-center gap-1.5 ml-auto">
                      <button
                        type="button"
                        onClick={() => onSelectReservation(res)}
                        className="min-h-[44px] px-3 py-1.5 rounded-xl border border-[var(--border-control)] bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition motion-reduce:transition-none cursor-pointer"
                      >
                        <Eye className="w-4 h-4 text-slate-600 shrink-0" />
                        <span>Ver detalle</span>
                      </button>

                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => onEditReservation(res)}
                          aria-label={`Editar ${displayTitle || 'reserva'}`}
                          className="min-h-[44px] px-3 py-1.5 rounded-xl border border-blue-700 bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold inline-flex items-center gap-1.5 transition motion-reduce:transition-none cursor-pointer shadow-2xs"
                        >
                          <Edit2 className="w-4 h-4 shrink-0" />
                          <span>Editar</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setActiveActionMenuId(isActionMenuOpen ? null : res.id)}
                        aria-expanded={isActionMenuOpen}
                        aria-label="Mostrar acciones de la reserva"
                        className="min-h-[44px] min-w-[44px] rounded-xl border border-[var(--border-control)] bg-white text-slate-700 hover:bg-slate-50 flex items-center justify-center transition motion-reduce:transition-none cursor-pointer"
                      >
                        <MoreHorizontal className="w-5 h-5" />
                      </button>
                    </div>
                  </div>

                  {isActionMenuOpen && (
                    <div
                      className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-2 animate-fadeIn motion-reduce:animate-none"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {onOpenRating && (
                        <button
                          type="button"
                          onClick={() => onOpenRating(res, existingRating)}
                          className={`min-h-[44px] px-3 py-2 rounded-lg flex items-center justify-center gap-1.5 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer ${
                            existingRating
                              ? 'bg-amber-100 text-amber-900 border border-[var(--border-control)]'
                              : 'bg-white text-slate-700 hover:bg-slate-100 border border-[var(--border-control)]'
                          }`}
                          title={existingRating ? 'Ver/editar calificación de auxiliar' : 'Calificar espacio (Auxiliares)'}
                        >
                          <Star className={`w-4 h-4 ${existingRating ? 'fill-amber-500 text-amber-600' : 'text-slate-600'}`} />
                          <span>Calificar</span>
                        </button>
                      )}

                      {onReplaceReservation && canCreate && canEdit && canReplaceOccurrence(res) && (
                        <button
                          type="button"
                          onClick={() => onReplaceReservation(res)}
                          aria-label="Reemplazar solo este día"
                          className="min-h-[44px] px-3 py-2 rounded-lg bg-amber-50 border border-[var(--border-control)] text-amber-900 hover:bg-amber-100 flex items-center justify-center gap-1.5 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer"
                          title="Reemplazar solo este día"
                        >
                          <Repeat className="w-4 h-4" />
                          <span>Reemplazar día</span>
                        </button>
                      )}
                      {onDuplicateReservation && canCreate && (
                        <button
                          type="button"
                          onClick={() => onDuplicateReservation(res)}
                          aria-label="Duplicar reserva"
                          className="min-h-[44px] px-3 py-2 rounded-lg bg-white border border-[var(--border-control)] text-slate-700 hover:bg-slate-100 flex items-center justify-center gap-1.5 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer"
                          title="Duplicar reserva"
                        >
                          <Copy className="w-4 h-4" />
                          <span>Duplicar</span>
                        </button>
                      )}

                      {(onDeleteReservation || onRequestDelete) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (onRequestDelete) {
                              onRequestDelete(res);
                            } else if (canDelete && onDeleteReservation) {
                              onDeleteReservation(res.id, Boolean(res.actividadRecurrente === 'Sí' || res.serieRecurrente || res.recurrenteId), res.recurrenteId || res.serieRecurrente);
                            }
                          }}
                          aria-label={canDelete ? "Eliminar reserva" : "Solicitar eliminación de reserva"}
                          className="min-h-[44px] px-3 py-2 rounded-lg bg-white border border-[var(--border-control)] text-rose-700 hover:bg-rose-50 flex items-center justify-center gap-1.5 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer"
                          title={canDelete ? "Eliminar reserva" : "Solicitar eliminación"}
                        >
                          <Trash2 className="w-4 h-4" />
                          <span>Eliminar</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
  };

  return (
    <div
      id="mobile-agenda-view-container"
      data-calendar-surface="mobile"
      data-calendar-date={selectedDayIso}
      className="w-full max-w-3xl mx-auto pb-24 text-slate-900"
    >
      {/* 1. TOP MOBILE HEADER & DATE CONTROLS (hidden when AgendaToolbar owns date navigation) */}
      {showHeaderDateControls && (
        <header className="relative z-20 bg-[#f7f9fc] border-b border-slate-200/80 px-3.5 py-2.5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              {DAY_NAMES_SHORT[selectedDate.getDay()]} · {selectedDate.getDate()} {MONTH_NAMES[selectedDate.getMonth()]} {selectedDate.getFullYear()}
            </h2>

            {/* Quick Action Navigation Controls */}
            <div className="flex items-center justify-between gap-1 shrink-0">
              {/* Native Date Picker Popover Button */}
              <label
                htmlFor="mobile-native-date-picker"
                className="min-w-[44px] min-h-[44px] p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 border border-[var(--border-control)] text-slate-700 flex items-center justify-center cursor-pointer transition motion-reduce:transition-none"
                title="Seleccionar otra fecha"
              >
                <CalendarIcon className="w-5 h-5 text-slate-600" />
                <input
                  id="mobile-native-date-picker"
                  type="date"
                  value={selectedDayIso}
                  onChange={handleDateInputChange}
                  className="sr-only"
                />
              </label>

              {/* Previous Day Button */}
              <button
                type="button"
                id="btn-mobile-prev-day"
                onClick={handlePrevDay}
                aria-label="Día anterior"
                className="min-w-[44px] min-h-[44px] p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 border border-[var(--border-control)] text-slate-700 flex items-center justify-center cursor-pointer transition motion-reduce:transition-none"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>

              {/* Today Quick Jump */}
              {!isTodayActive && (
                <button
                  type="button"
                  id="btn-mobile-go-today"
                  onClick={handleGoToday}
                  className="min-h-[44px] px-3 py-2 rounded-xl bg-blue-50 text-blue-700 hover:bg-blue-100 border border-[var(--border-control)] font-bold text-xs flex items-center justify-center transition motion-reduce:transition-none cursor-pointer"
                >
                  Hoy
                </button>
              )}

              {/* Next Day Button */}
              <button
                type="button"
                id="btn-mobile-next-day"
                onClick={handleNextDay}
                aria-label="Día siguiente"
                className="min-w-[44px] min-h-[44px] p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 border border-[var(--border-control)] text-slate-700 flex items-center justify-center cursor-pointer transition motion-reduce:transition-none"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </div>
          </div>
        </header>
      )}

      {/* 2. HORIZONTAL DAY STRIP CAROUSEL (Sticky below Navbar, touch swipeable) */}
      <div className="sticky top-15 z-10 bg-[#f7f9fc] border-b border-slate-200/80 py-2 px-2">
        <div
          ref={dayStripRef}
          className="flex space-x-2 overflow-x-auto scrollbar-none py-1 px-1 touch-pan-x"
        >
          {dayStripItems.map((item) => {
            const isSel = item.isSelected;
            return (
              <button
                key={item.iso}
                type="button"
                data-selected={isSel ? 'true' : 'false'}
                data-calendar-date={item.iso}
                onClick={() => onDateChange(item.date)}
                className={`min-w-[54px] min-h-[60px] flex flex-col items-center justify-center rounded-xl p-1.5 transition motion-reduce:transition-none cursor-pointer select-none border ${
                  isSel
                    ? 'bg-blue-50 text-blue-800 border-blue-300 font-bold'
                    : item.isHalfDay
                    ? 'bg-amber-50/70 text-amber-900 border-amber-200 hover:border-amber-300'
                    : 'bg-white/80 text-slate-700 border-transparent hover:border-slate-300 active:bg-white'
                }`}
              >
                <span className={`text-sm font-semibold uppercase ${isSel ? 'text-blue-700' : item.isHalfDay ? 'text-amber-800' : 'text-slate-600'}`}>
                  {item.dayName}
                </span>
                <span className={`text-base font-bold ${isSel ? 'text-blue-900' : item.isHalfDay ? 'text-amber-950' : 'text-slate-800'}`}>
                  {item.dayNum}
                </span>
                {item.count > 0 ? (
                  <span
                    className={`mt-0.5 text-xs px-1.5 py-0.2 rounded-full font-bold leading-tight ${
                      isSel ? 'bg-blue-700 text-white' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {item.count}
                  </span>
                ) : item.isHalfDay ? (
                  <span className="mt-0.5 text-[10px] font-mono tabular-nums font-bold text-amber-800 leading-tight">
                    13:30
                  </span>
                ) : (
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-300 mt-1" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 2.5 HALF-DAY NOTICE BANNER */}
      {selectedDayHalfDayInfo && (
        <div className="px-3.5 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-950 flex items-start gap-2">
          <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <span className="font-bold">Media jornada ({selectedDayHalfDayInfo.name})</span>
            <span className="text-amber-900">
              {' '}· Bloqueado desde las <span className="font-mono tabular-nums font-bold">{selectedDayHalfDayInfo.cutoffTime}</span>. Excepciones solo con autorización de un administrador o coordinador.
            </span>
          </div>
        </div>
      )}

      {/* 3. METRIC SUMMARY BAR TODAY */}
      <div className="px-3.5 py-2 bg-white border-b border-slate-100 flex items-center justify-between gap-2 overflow-x-auto scrollbar-none text-xs">
        <div className="flex items-center space-x-2 shrink-0">
          <div className="flex items-center space-x-1.5 text-slate-600 font-medium">
            <CalendarIcon className="w-3.5 h-3.5 text-blue-600" />
            <span>{dayReservations.length} {dayReservations.length === 1 ? 'actividad' : 'actividades'}</span>
          </div>
          <span className="text-slate-300">•</span>
          <div className="flex items-center space-x-1.5 text-slate-600 font-medium">
            <MapPin className="w-3.5 h-3.5 text-emerald-600" />
            <span>{spacesWithBookingsToday.size} {spacesWithBookingsToday.size === 1 ? 'espacio' : 'espacios'}</span>
          </div>
        </div>

        <div className="flex items-center space-x-1.5 shrink-0">
          {conflictsTodayCount > 0 && (
            <button
              type="button"
              onClick={() => setOnlyConflicts(!onlyConflicts)}
              className={`min-h-11 flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition motion-reduce:transition-none cursor-pointer ${
                onlyConflicts
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'bg-rose-50 text-rose-800 border border-[var(--border-control)]'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{conflictsTodayCount} topamientos</span>
            </button>
          )}

          {activeSpaceBlocksToday.length > 0 && (
            <div className="flex items-center space-x-1 px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 font-semibold text-sm">
              <Wrench className="w-3.5 h-3.5 text-amber-700" />
              <span>{activeSpaceBlocksToday.length} mantención</span>
            </div>
          )}
        </div>
      </div>

      {/* 3.5 SEGMENTED SWITCHER: RESERVAS VS SALAS LIBRES */}
      <div className="px-3.5 py-2 bg-white border-b border-slate-100">
        <div className="segmented-pill grid grid-cols-2 gap-1" role="tablist" aria-label="Modo de vista móvil">
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'bookings'}
            onClick={() => setMobileTab('bookings')}
            className={`min-h-11 rounded-lg text-xs font-bold transition motion-reduce:transition-none flex items-center justify-center gap-1.5 ${
              mobileTab === 'bookings'
                ? 'bg-white text-blue-800 shadow-xs ring-1 ring-slate-200/80'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <CalendarIcon className="w-3.5 h-3.5" />
            <span>Reservas ({filteredDayReservations.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'free'}
            onClick={() => setMobileTab('free')}
            className={`min-h-11 rounded-lg text-xs font-bold transition motion-reduce:transition-none flex items-center justify-center gap-1.5 ${
              mobileTab === 'free'
                ? 'bg-white text-emerald-800 shadow-xs ring-1 ring-emerald-200'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
            <span>Salas libres ({roomsWithFreeSlotsCount})</span>
          </button>
        </div>
      </div>

      {/* 4. SEARCH & FILTER SECTION */}
      <div className="px-3.5 py-2 space-y-2 bg-white border-b border-slate-200">
        {/* Search bar toggle */}
        <div className={`flex items-center gap-2 ${showSearchInput ? '' : 'justify-between'}`}>
          {showSearchInput ? (
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                id="mobile-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Buscar actividades en este día"
                placeholder="Buscar en este día"
                className="w-full min-h-[44px] pl-9 pr-11 py-2 text-base sm:text-xs rounded-xl bg-slate-50 border border-[var(--border-control)] placeholder-slate-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-300 focus:border-blue-600 font-medium"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Limpiar búsqueda"
                  onClick={handleClearSearch}
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 min-h-11 min-w-11 flex items-center justify-center text-slate-600 hover:text-slate-900 cursor-pointer rounded-xl"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          ) : (
            <span className="text-xs font-semibold text-slate-600">
              {DAY_NAMES_SHORT[selectedDate.getDay()]} {selectedDate.getDate()} {MONTH_NAMES[selectedDate.getMonth()]}
            </span>
          )}

          <button
            type="button"
            id="mobile-filter-panel-toggle"
            onClick={handleToggleFilterPanel}
            aria-expanded={isFilterPanelOpen}
            className={`min-w-[44px] min-h-[44px] px-3 rounded-xl flex items-center justify-center gap-1.5 border transition motion-reduce:transition-none cursor-pointer ${
              isFilterPanelOpen || hasActiveMobileFilters
                ? 'bg-blue-50 text-blue-800 border-[var(--border-control)]'
                : 'bg-white text-slate-700 hover:bg-slate-50 border-[var(--border-control)]'
            }`}
            title="Mostrar filtros"
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span className={`${showSearchInput ? 'hidden sm:inline' : 'inline'} text-xs font-semibold`}>Filtros</span>
          </button>
        </div>

        {/* Space Horizontal Filter Carousel */}
        {isFilterPanelOpen && (
        <div className="space-y-2 pt-1 animate-fadeIn motion-reduce:animate-none">
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none py-1">
            <button
              type="button"
              id="mobile-filter-important-toggle"
              onClick={() => setOnlyImportant(!onlyImportant)}
              aria-label="Filtrar solo importantes"
              className={`min-h-11 px-3 rounded-xl flex items-center justify-center gap-1.5 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer whitespace-nowrap ${
                onlyImportant
                  ? 'bg-amber-100 text-amber-900 border border-[var(--border-control)]'
                  : 'bg-white text-slate-700 hover:bg-slate-50 border border-[var(--border-control)]'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${onlyImportant ? 'fill-amber-500 text-amber-600' : ''}`} />
              <span>Importantes</span>
            </button>
            {conflictsTodayCount > 0 && (
              <button
                type="button"
                onClick={() => setOnlyConflicts(!onlyConflicts)}
                className={`min-h-11 px-3 rounded-xl flex items-center justify-center gap-1.5 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer whitespace-nowrap ${
                  onlyConflicts
                    ? 'bg-rose-100 text-rose-900 border border-[var(--border-control)]'
                    : 'bg-white text-slate-700 hover:bg-slate-50 border border-[var(--border-control)]'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Topamientos</span>
              </button>
            )}
          </div>
          <div className="flex space-x-1.5 overflow-x-auto scrollbar-none py-1">
          <button
            type="button"
            onClick={() => setSelectedSpaceFilter('ALL')}
            className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition motion-reduce:transition-none cursor-pointer flex items-center space-x-1.5 ${
              selectedSpaceFilter === 'ALL'
                ? 'bg-slate-800 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border border-[var(--border-control)]'
            }`}
          >
            <span>Todos los espacios</span>
            <span className="text-xs opacity-80 font-mono">({dayReservations.length})</span>
          </button>

          {spaces.map((space) => {
            const canon = normalizeSpaceName(space.name);
            const countInSpace = spacesWithBookingsToday.get(canon) || 0;
            const isSelected = selectedSpaceFilter === canon;

            return (
              <button
                key={space.id}
                type="button"
                onClick={() => setSelectedSpaceFilter(isSelected ? 'ALL' : canon)}
                className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition motion-reduce:transition-none cursor-pointer flex items-center space-x-1.5 ${
                  isSelected
                    ? 'bg-blue-50 text-blue-800 border border-[var(--border-control)] font-bold'
                    : 'bg-white border border-[var(--border-control)] text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: space.color || '#3b82f6' }}
                />
                <span>{space.name}</span>
                {countInSpace > 0 && (
                  <span
                    className={`text-xs font-bold px-1.5 rounded-full ${
                      isSelected ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {countInSpace}
                  </span>
                )}
              </button>
            );
          })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pb-1" role="group" aria-label="Filtrar por tipo de reserva">
            <button
              type="button"
              aria-pressed={selectedTypeFilter === 'ALL'}
              onClick={() => setSelectedTypeFilter('ALL')}
              className={`min-h-11 px-3 py-1 rounded-full border text-xs font-bold transition motion-reduce:transition-none cursor-pointer ${
                selectedTypeFilter === 'ALL'
                  ? 'bg-slate-800 text-white border-slate-800'
                  : 'bg-white text-slate-700 border-[var(--border-control)] hover:bg-slate-50'
              }`}
            >
              Todos los tipos
            </button>
            {legend.map((item) => {
              const isActive = selectedTypeFilter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setSelectedTypeFilter((prev) => (prev === item.key ? 'ALL' : item.key))}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 min-h-11 text-xs font-semibold text-slate-900 transition motion-reduce:transition-none cursor-pointer ${
                    isActive ? 'ring-2 ring-blue-600 shadow-2xs' : 'hover:opacity-90'
                  }`}
                  style={{ backgroundColor: item.background, borderColor: item.border }}
                >
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.accent }} />
                  {item.label}
                </button>
              );
            })}
            {hasActiveMobileFilters && (
              <button
                type="button"
                id="btn-mobile-reset-filters"
                onClick={resetMobileFilters}
                className="min-h-11 px-3 py-1 text-xs font-bold text-blue-700 hover:text-blue-900 underline cursor-pointer"
              >
                Restablecer filtros
              </button>
            )}
          </div>
        </div>
        )}
      </div>

      {/* 5. SPACE MAINTENANCE WARNING BANNER (IF ANY) */}
      {activeSpaceBlocksToday.length > 0 && (
        <div className="m-3 p-3 rounded-2xl bg-amber-50 border border-amber-300 shadow-2xs space-y-2">
          <div className="flex items-center space-x-2 text-amber-900 font-bold text-xs">
            <Wrench className="w-4 h-4 text-amber-600 shrink-0" />
            <span>Bloqueo / Mantención programada hoy</span>
          </div>
          {activeSpaceBlocksToday.map((block) => (
            <div
              key={block.id}
              className="p-2 bg-white/80 rounded-xl border border-amber-200 text-xs text-amber-950 flex flex-col gap-0.5"
            >
              <div className="flex items-center justify-between font-bold">
                <span className="text-amber-800 uppercase tracking-tight">{block.espacio}</span>
                <span className="text-sm bg-amber-100 text-amber-900 px-1.5 py-0.5 rounded">
                  {block.todoElDia ? 'Todo el día' : `${block.horaInicio || '08:00'} - ${block.horaFin || '22:30'}`}
                </span>
              </div>
              <p className="text-sm text-amber-900 font-medium">
                <strong className="text-amber-950">Motivo:</strong> {block.motivo} - {block.descripcion}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* 6. LIST OF RESERVATION CARDS OR FREE SPACES VIEW */}
      <div className="px-3 pt-3 space-y-3">
        {showRevalidatingStatus && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-blue-200/80 bg-blue-50/90 px-3 py-2 text-xs font-semibold text-blue-800"
          >
            Actualizando reservas y disponibilidad para este día…
          </div>
        )}
        {mobileTab === 'free' ? (
          !isAgendaConfirmed ? (
            <div role="status" className="rounded-2xl border border-blue-200 bg-blue-50/70 p-4 text-xs font-semibold text-blue-900 text-center">
              Confirmando disponibilidad en vivo para evitar reservas duplicadas…
            </div>
          ) : (
          <div className="space-y-2.5">
            {freeSpacesToday.map(({ space, summary, live }) => (
              <article
                key={`mobile-free-${space.id}`}
                className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-2xs space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="h-3 w-3 rounded-full shrink-0"
                      style={{ backgroundColor: space.color || '#2563eb' }}
                    />
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-slate-900 truncate">{formatDisplayTitle(space.name)}</h3>
                      <div className="flex items-center gap-2 text-xs text-slate-600">
                        <span>{space.category}</span>
                        {space.capacity && (
                          <span className="inline-flex items-center gap-0.5 font-medium">
                            <Users className="w-3 h-3" />
                            {space.capacity}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  {isTodayActive ? (
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold border ${
                      live.status === 'free'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : live.status === 'maintenance'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : 'bg-rose-50 text-rose-800 border-rose-200'
                    }`}>
                      {live.shortLabel}
                    </span>
                  ) : (
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      summary.freeMinutes > 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-600'
                    }`}>
                      {summary.freeMinutes > 0 ? `${formatDurationCompact(summary.freeMinutes)} libres` : 'Sin tramos'}
                    </span>
                  )}
                </div>

                {summary.slots.length === 0 ? (
                  <p className="text-xs text-slate-600 bg-slate-50 rounded-xl px-3 py-2">
                    {summary.isHoliday
                      ? 'Feriado: requiere autorización especial para reservar.'
                      : summary.isFullyBlocked
                      ? 'En mantención durante toda la jornada.'
                      : 'Sin tramos libres de 30 min o más en horario regular.'}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {summary.slots.map((slot) => (
                      <button
                        key={slot.startMin}
                        type="button"
                        disabled={!canCreate || !onNewReservationForDate}
                        onClick={() => onNewReservationForDate?.(selectedDayIso, space.name, slot.startTime, slot.endTime)}
                        className="min-h-11 rounded-xl border border-emerald-200 bg-emerald-50/80 hover:bg-emerald-100 px-3 py-1.5 text-xs font-bold text-emerald-900 font-mono tabular-nums transition disabled:opacity-60 cursor-pointer flex items-center gap-1.5"
                      >
                        <span>{slot.startTime}–{slot.endTime}</span>
                        <span className="font-sans text-[11px] font-semibold text-emerald-700">
                          ({formatDurationCompact(slot.durationMinutes)})
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
          )
        ) : filteredDayReservations.length === 0 ? (
          /* EMPTY STATE */
          <EmptyState
            variant={hasActiveMobileFilters ? 'filtered' : 'neutral'}
            icon={<CalendarIcon className="w-7 h-7" />}
            title="No hay actividades programadas"
            description={
              hasActiveMobileFilters
                ? 'No se encontraron resultados con los filtros actuales.'
                : `El día ${selectedDate.getDate()} de ${MONTH_NAMES[selectedDate.getMonth()]} se encuentra totalmente disponible.`
            }
            action={
              onNewReservationForDate && canCreate && isAgendaConfirmed
                ? {
                    id: 'btn-mobile-empty-add-reservation',
                    label: 'Crear Reserva para este día',
                    icon: <Plus className="w-4 h-4" />,
                    onClick: () =>
                      onNewReservationForDate(
                        selectedDayIso,
                        selectedSpaceFilter !== 'ALL' ? selectedSpaceFilter : undefined
                      ),
                  }
                : hasActiveMobileFilters
                ? {
                    id: !isFilterPanelOpen ? 'btn-mobile-reset-filters' : undefined,
                    label: 'Restablecer filtros',
                    onClick: resetMobileFilters,
                    variant: 'secondary',
                  }
                : undefined
            }
            secondaryAction={
              onNewReservationForDate && canCreate && isAgendaConfirmed && hasActiveMobileFilters
                ? {
                    id: !isFilterPanelOpen ? 'btn-mobile-reset-filters' : undefined,
                    label: 'Restablecer filtros',
                    onClick: resetMobileFilters,
                    variant: 'secondary',
                  }
                : undefined
            }
          />
        ) : (
          filteredDayReservations.length > 50
            ? <VirtualCardGrid items={filteredDayReservations} renderItem={renderReservation} fixedColumns={1} maxHeight={620} estimatedRowHeight={220} />
            : filteredDayReservations.map(renderReservation)
        )}
      </div>

      {/* 7. FLOATING ACTION BUTTON (FAB) FOR MOBILE */}
      {onNewReservationForDate && canCreate && (
        <div className="fixed bottom-20 right-4 z-30 lg:bottom-6">
          <button
            type="button"
            id="btn-mobile-fab-new-reservation"
            onClick={() => onNewReservationForDate(selectedDayIso, selectedSpaceFilter !== 'ALL' ? selectedSpaceFilter : undefined)}
            aria-label="Crear nueva reserva"
            className="h-14 w-14 rounded-full bg-blue-700 hover:bg-blue-800 active:bg-blue-900 text-white shadow-lg active:scale-95 transition motion-reduce:transition-none flex items-center justify-center cursor-pointer ring-4 ring-white/80"
          >
            <Plus className="w-6 h-6 stroke-[2.5]" />
          </button>
        </div>
      )}
    </div>
  );
};

export const MobileAgendaView = React.memo(MobileAgendaViewComponent);

