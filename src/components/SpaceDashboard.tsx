import { formatDisplayTitle } from '../utils/reservationVisuals';
import {
  computeAllRoomsDaySummary,
  formatDurationCompact,
  getEnabledSpaces,
  getRoomLiveStatus,
} from '../utils/spaceAvailability';
import { getConstituentSpaces } from '../utils/conflictDetector';
import { useReservationDateIndex } from '../utils/reservationIndex';
import React, { useState, useMemo, lazy, Suspense } from 'react';
import type { AuthUser } from '../services/authService';
import { isCoordinatorOrAdmin, userCanEditReservations } from '../services/authService';
import { Reservation, SpaceBlock, SpaceInfo } from '../types';
import { SPACES_LIST } from '../data/spacesData';
import { CalendarDateInput } from './common/CalendarDateInput';
import { EmptyState } from './common/EmptyState';
import { InteractiveSpaceImage } from './common/InteractiveSpaceImage';
import { SpacePhotoModal } from './common/SpacePhotoModal';
import {
  Building2,
  Users,
  Plus,
  ArrowRight,
  Activity,
  Sparkles,
  ChefHat,
  Dumbbell,
  Trophy,
  Presentation,
  Layers,
  BookOpen,
  Grid,
  GraduationCap,
  Library,
  Stethoscope,
  Sun,
  SlidersHorizontal,
  Clock,
  Search,
  Camera
} from 'lucide-react';
import { getChileLocalDateString, getChileNowMinutes } from '../utils/dateUtils';
import { doSpacesConflict, isReservationActiveForAvailability, timeToMinutes } from '../utils/conflictDetector';
import { REGULAR_LOAN_END_MINUTES, REGULAR_LOAN_START_MINUTES } from '../utils/validationUtils';

const DistributionPlannerModal = lazy(() =>
  import('./DistributionPlannerModal').then((m) => ({ default: m.DistributionPlannerModal }))
);

interface SpaceDashboardProps {
  currentUser?: AuthUser | null;
  onDistributionCommitted?: (rows: Reservation[]) => void;
  reservations: Reservation[];
  spaces?: SpaceInfo[];
  spaceBlocks?: readonly SpaceBlock[];
  onSelectSpace: (spaceName: string) => void;
  onNewReservationForSpace: (spaceName: string, dateStr?: string, startTime?: string, endTime?: string) => void;
  onSelectReservation: (reserva: Reservation) => void;
  onSaveSpace?: (space: SpaceInfo) => Promise<void>;
}

export const SpaceDashboard: React.FC<SpaceDashboardProps> = ({
  currentUser,
  onDistributionCommitted,
  reservations,
  spaces = SPACES_LIST,
  spaceBlocks = [],
  onSelectSpace,
  onNewReservationForSpace,
  onSelectReservation,
  onSaveSpace
}) => {
  const todayStr = getChileLocalDateString();
  const [selectedDateStr, setSelectedDateStr] = useState<string>(todayStr);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [minCapacity, setMinCapacity] = useState<number>(0);
  const [onlyAvailable, setOnlyAvailable] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [isPlannerOpen, setIsPlannerOpen] = useState(false);
  const [editingPhotoSpace, setEditingPhotoSpace] = useState<SpaceInfo | null>(null);
  const canPlanDistribution = Boolean(currentUser && onDistributionCommitted && userCanEditReservations(currentUser));
  const canEditSpacePhotos = Boolean(onSaveSpace && isCoordinatorOrAdmin(currentUser));

  const enabledSpaces = useMemo(() => getEnabledSpaces(spaces), [spaces]);
  const categories = useMemo(
    () => [...new Set(enabledSpaces.map((s) => s.category).filter(Boolean))],
    [enabledSpaces]
  );

  const isViewingToday = selectedDateStr === todayStr;
  const nowMinutes = useMemo(() => getChileNowMinutes(), []);

  const dateIndex = useReservationDateIndex(reservations);

  const reservationCountByRoom = useMemo(() => {
    const counts = new Map<string, number>();
    const compositeSpaces = enabledSpaces
      .map((s) => ({ key: s.name.toUpperCase(), parts: getConstituentSpaces(s.name) }))
      .filter((s) => s.parts.length > 1)
      .map((s) => ({ key: s.key, parts: new Set(s.parts) }));

    for (let i = 0; i < reservations.length; i++) {
      const parts = getConstituentSpaces(reservations[i].espacio);
      for (let c = 0; c < parts.length; c++) {
        const room = parts[c];
        counts.set(room, (counts.get(room) || 0) + 1);
      }
      for (let k = 0; k < compositeSpaces.length; k++) {
        const comp = compositeSpaces[k];
        for (let c = 0; c < parts.length; c++) {
          if (comp.parts.has(parts[c])) {
            counts.set(comp.key, (counts.get(comp.key) || 0) + 1);
            break;
          }
        }
      }
    }
    return counts;
  }, [reservations, enabledSpaces]);

  const allSpaceItems = useMemo(() => {
    const dayBucket = dateIndex.get(selectedDateStr) || [];
    const summaries = computeAllRoomsDaySummary(enabledSpaces, selectedDateStr, dayBucket, spaceBlocks, { minSlotMinutes: 30 });
    return enabledSpaces.map((space) => {
      const constituents = getConstituentSpaces(space.name);
      const historyCount =
        constituents.length <= 1
          ? reservationCountByRoom.get(constituents[0] || space.name.toUpperCase()) || 0
          : reservationCountByRoom.get(space.name.toUpperCase()) || 0;
      const dayEvents = dayBucket
        .filter((r) => r.fecha === selectedDateStr && doSpacesConflict(r.espacio, space.name) && isReservationActiveForAvailability(r))
        .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
      const summary = summaries.get(space.name)!;
      const live = getRoomLiveStatus(space.name, selectedDateStr, nowMinutes, dayBucket, spaceBlocks);
      return { space, historyCount, dayEvents, summary, live };
    });
  }, [enabledSpaces, dateIndex, reservationCountByRoom, spaceBlocks, selectedDateStr, nowMinutes]);

  const enrichedSpaces = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return allSpaceItems.filter(({ space, summary, live }) => {
      if (selectedCategory !== 'ALL' && space.category !== selectedCategory) return false;
      if (minCapacity > 0 && (space.capacity ?? 0) < minCapacity) return false;
      if (onlyAvailable) {
        if (isViewingToday ? live.status !== 'free' : summary.slots.length === 0) return false;
      }
      if (q && !space.name.toLowerCase().includes(q) && !space.description.toLowerCase().includes(q) && !space.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [allSpaceItems, selectedCategory, minCapacity, onlyAvailable, isViewingToday, searchTerm]);

  const liveFreeCount = useMemo(
    () =>
      allSpaceItems.reduce(
        (acc, { summary, live }) => acc + ((isViewingToday ? live.status === 'free' : summary.slots.length > 0) ? 1 : 0),
        0
      ),
    [allSpaceItems, isViewingToday]
  );

  const getIcon = (iconName: string) => {
    switch (iconName) {
      case 'Activity': return <Activity className="w-5 h-5" />;
      case 'Sparkles': return <Sparkles className="w-5 h-5" />;
      case 'ChefHat': return <ChefHat className="w-5 h-5" />;
      case 'Dumbbell': return <Dumbbell className="w-5 h-5" />;
      case 'Trophy': return <Trophy className="w-5 h-5" />;
      case 'Presentation': return <Presentation className="w-5 h-5" />;
      case 'Layers': return <Layers className="w-5 h-5" />;
      case 'BookOpen': return <BookOpen className="w-5 h-5" />;
      case 'Grid': return <Grid className="w-5 h-5" />;
      case 'GraduationCap': return <GraduationCap className="w-5 h-5" />;
      case 'Library': return <Library className="w-5 h-5" />;
      case 'Stethoscope': return <Stethoscope className="w-5 h-5" />;
      case 'Sun': return <Sun className="w-5 h-5" />;
      default: return <Users className="w-5 h-5" />;
    }
  };

  const DAY_SPAN = REGULAR_LOAN_END_MINUTES - REGULAR_LOAN_START_MINUTES;

  return (
    <div className="max-w-7xl mx-auto p-3 sm:p-4 space-y-5">
      {/* Header banner with Live Room Board summary */}
      <div className="soft-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                Tablero de Espacios Comunitarios
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                {liveFreeCount} de {enabledSpaces.length} {isViewingToday ? 'libres ahora' : 'con tramos libres'}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-2xl">
              Visualiza el estado en tiempo real, aforo y tramos libres (08:30–22:00) de cada recinto. Haz clic en cualquier horario verde para reservar al instante.
            </p>
          </div>
          {canPlanDistribution && (
            <button
              id="btn-open-distribution-planner"
              type="button"
              onClick={() => setIsPlannerOpen(true)}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-700 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-800 transition motion-reduce:transition-none cursor-pointer shrink-0"
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>Planificar distribución de salas</span>
            </button>
          )}
        </div>

        {/* Interactive Filter & Date Bar */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search aria-hidden="true" className="w-4 h-4 text-slate-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar recinto o uso..."
              aria-label="Buscar recinto o uso"
              className="w-full min-h-11 pl-9 pr-3 rounded-xl border border-[var(--border-control)] bg-slate-50 focus:bg-white text-xs sm:text-sm text-slate-800 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="flex items-center gap-1.5 rounded-xl border border-[var(--border-control)] bg-slate-50 px-2.5 min-h-11">
            <Clock aria-hidden="true" className="w-3.5 h-3.5 text-slate-600 shrink-0" />
            <span className="text-xs font-semibold text-slate-700">Fecha:</span>
            <CalendarDateInput
              aria-label="Fecha para consultar disponibilidad de espacios"
              value={selectedDateStr}
              onValueChange={(val) => val && setSelectedDateStr(val)}
              className="bg-transparent text-xs font-mono font-semibold text-slate-800 focus:outline-none py-1"
            />
          </div>

          <select
            aria-label="Filtrar por aforo mínimo"
            value={minCapacity}
            onChange={(e) => setMinCapacity(Number(e.target.value))}
            className="min-h-11 rounded-xl border border-[var(--border-control)] bg-white px-3 text-xs font-semibold text-slate-700"
          >
            <option value={0}>Cualquier aforo</option>
            <option value={15}>15+ personas</option>
            <option value={30}>30+ personas</option>
            <option value={60}>60+ personas</option>
          </select>

          <button
            type="button"
            aria-pressed={onlyAvailable}
            onClick={() => setOnlyAvailable((v) => !v)}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition motion-reduce:transition-none cursor-pointer ${
              onlyAvailable
                ? 'border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800'
                : 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${onlyAvailable ? 'bg-white' : 'bg-emerald-600'}`} />
            <span>{isViewingToday ? 'Solo libres ahora' : 'Solo con disponibilidad'}</span>
          </button>
        </div>

        {/* Category Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-0.5">
          <button
            type="button"
            onClick={() => setSelectedCategory('ALL')}
            className={`min-h-11 rounded-lg px-3 text-xs font-bold whitespace-nowrap transition motion-reduce:transition-none cursor-pointer ${
              selectedCategory === 'ALL'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 border border-slate-200 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Todos ({enabledSpaces.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`min-h-11 rounded-lg px-3 text-xs font-semibold whitespace-nowrap transition motion-reduce:transition-none cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-blue-700 text-white font-bold'
                  : 'bg-slate-100 border border-slate-200 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {isPlannerOpen && currentUser && onDistributionCommitted && (
        <Suspense fallback={null}>
          <DistributionPlannerModal
            user={currentUser}
            onClose={() => setIsPlannerOpen(false)}
            onCommitted={(rows) => {
              onDistributionCommitted(rows);
              setIsPlannerOpen(false);
            }}
          />
        </Suspense>
      )}

      {/* Grid of Spaces */}
      {enrichedSpaces.length === 0 ? (
        <EmptyState
          variant="filtered"
          icon={<Building2 className="w-6 h-6" />}
          title="No se encontraron espacios con estos filtros"
          description="Prueba ampliando el aforo, cambiando la categoría o desactivando el filtro de disponibilidad."
          action={{
            label: 'Restablecer filtros',
            onClick: () => {
              setSelectedCategory('ALL');
              setMinCapacity(0);
              setOnlyAvailable(false);
              setSearchTerm('');
            },
          }}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {enrichedSpaces.map(({ space, historyCount, dayEvents, summary, live }) => (
            <div
              key={space.id}
              className="soft-card fx-depth-card overflow-hidden hover:border-slate-300 rounded-xl flex flex-col justify-between group"
            >
              {/* Architectural Photo Header with Zoom, Specular Sheen & High-Contrast Scrim */}
              <InteractiveSpaceImage
                spaceName={space.name}
                category={space.category}
                color={space.color}
                className="h-32 w-full border-b border-slate-200/70"
                scrim="bottom"
              >
                <div className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1.5">
                  {canEditSpacePhotos && (
                    <button
                      type="button"
                      onClick={() => setEditingPhotoSpace(space)}
                      title={`Cambiar fotografía de ${space.name}`}
                      aria-label={`Cambiar fotografía de ${space.name}`}
                      className="min-h-11 min-w-11 flex items-center justify-center rounded-lg bg-slate-950/60 backdrop-blur-xs hover:bg-slate-950/80 border border-white/30 text-white shadow-sm transition-colors motion-reduce:transition-none cursor-pointer"
                    >
                      <Camera className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onNewReservationForSpace(space.name, selectedDateStr, summary.slots[0]?.startTime, summary.slots[0]?.endTime)}
                    title="Nueva Reserva en este espacio"
                    aria-label={`Nueva Reserva en ${space.name}`}
                    className="min-h-11 min-w-11 flex items-center justify-center rounded-lg bg-white/92 backdrop-blur-xs hover:bg-white border border-white/60 text-slate-800 hover:text-blue-700 shadow-sm transition-colors motion-reduce:transition-none cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>

                <div className="absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-2 px-3.5 pb-2.5 pt-6">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-white shadow-sm ring-1 ring-white/25 shrink-0"
                      style={{ backgroundColor: space.color }}
                    >
                      {getIcon(space.iconName)}
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-bold text-base text-white leading-tight truncate drop-shadow-xs">
                        {space.name}
                      </h3>
                      <div className="flex items-center gap-1.5 text-xs text-slate-100/95 font-medium truncate">
                        <span>{space.category}</span>
                        {space.capacity && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Users className="w-3 h-3 text-slate-200" aria-hidden="true" />
                              {space.capacity} pers.
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </InteractiveSpaceImage>

              {/* Card Body */}
              <div className="p-4 flex flex-col flex-1 justify-between space-y-3">
              {/* Space Top Info */}
              <div className="space-y-2.5">
                {/* Live Status */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  {isViewingToday ? (
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      live.status === 'free'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : live.status === 'maintenance'
                        ? 'border-amber-200 bg-amber-50 text-amber-900'
                        : live.status === 'occupied'
                        ? 'border-rose-200 bg-rose-50 text-rose-800'
                        : 'border-slate-200 bg-slate-100 text-slate-700'
                    }`}>
                      <span className={`h-2 w-2 rounded-full ${
                        live.status === 'free' ? 'bg-emerald-500' : live.status === 'maintenance' ? 'bg-amber-500' : live.status === 'occupied' ? 'bg-rose-500' : 'bg-slate-500'
                      }`} />
                      <span>{live.label}</span>
                    </span>
                  ) : (
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      summary.freeMinutes > 0
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-rose-200 bg-rose-50 text-rose-800'
                    }`}>
                      <span>{summary.freeMinutes > 0 ? `${formatDurationCompact(summary.freeMinutes)} libres` : 'Sin tramos libres'}</span>
                    </span>
                  )}
                  <span className="text-[11px] font-mono font-semibold text-slate-600 tabular-nums">
                    {100 - summary.occupancyPct}% libre
                  </span>
                </div>

                {/* Mini Visual Timeline 08:30 - 22:00 */}
                <div className="space-y-1">
                  <div className="relative h-2.5 w-full rounded-full bg-emerald-100 border border-emerald-200/80 overflow-hidden" title="Barra de disponibilidad de 08:30 a 22:00 (Verde = libre, Coral = ocupado)">
                    {dayEvents.map((ev) => {
                      const s = Math.max(REGULAR_LOAN_START_MINUTES, Math.min(REGULAR_LOAN_END_MINUTES, timeToMinutes(ev.horaInicio)));
                      const e = Math.max(REGULAR_LOAN_START_MINUTES, Math.min(REGULAR_LOAN_END_MINUTES, timeToMinutes(ev.horaFin)));
                      if (e <= s) return null;
                      const left = ((s - REGULAR_LOAN_START_MINUTES) / DAY_SPAN) * 100;
                      const width = Math.max(2, ((e - s) / DAY_SPAN) * 100);
                      return (
                        <div
                          key={ev.id}
                          style={{ left: `${left}%`, width: `${width}%` }}
                          className="absolute inset-y-0 bg-rose-400/90 border-r border-white/60"
                          title={`Ocupado: ${ev.horaInicio}–${ev.horaFin} (${formatDisplayTitle(ev.descripcion || ev.tipoActividad)})`}
                        />
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-600">
                    <span>08:30</span>
                    <span>15:00</span>
                    <span>22:00</span>
                  </div>
                </div>

                <p className="text-xs text-slate-600 line-clamp-2">
                  {space.description}
                </p>
              </div>

              {/* Clickable Free Slots */}
              <div className="space-y-2 pt-2.5 border-t border-slate-100">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-emerald-800">Tramos libres ({summary.slots.length}):</span>
                  <span className="text-slate-600">Histórico: {historyCount}</span>
                </div>
                {summary.slots.length === 0 ? (
                  <p className="text-xs text-slate-600 bg-slate-50 rounded-xl px-3 py-2 border border-dashed border-slate-300 text-center">
                    {summary.isHoliday ? 'Feriado nacional' : 'Sin tramos libres regulares'}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {summary.slots.slice(0, 3).map((slot) => (
                      <button
                        key={slot.startMin}
                        type="button"
                        onClick={() => onNewReservationForSpace(space.name, selectedDateStr, slot.startTime, slot.endTime)}
                        className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-900 font-mono tabular-nums transition motion-reduce:transition-none cursor-pointer"
                        title={`Reservar ${space.name} de ${slot.startTime} a ${slot.endTime}`}
                      >
                        <span>{slot.startTime}–{slot.endTime}</span>
                        <span className="font-sans text-[10px] font-semibold text-emerald-800">({formatDurationCompact(slot.durationMinutes)})</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Compact preview of today's bookings if any */}
                {dayEvents.length > 0 && (
                  <div className="space-y-1 pt-1">
                    {dayEvents.slice(0, 2).map((res) => (
                      <button
                        key={res.id}
                        type="button"
                        onClick={() => onSelectReservation(res)}
                        data-reservation-id={res.id}
                        className="w-full min-h-11 p-2 rounded-xl bg-slate-50 hover:bg-slate-100 text-left text-xs text-slate-700 flex items-center justify-between gap-2 cursor-pointer border border-slate-200/80 transition motion-reduce:transition-none"
                      >
                        <div className="min-w-0 truncate pr-2">
                          <span className="font-bold truncate text-slate-900 block text-xs">
                            {formatDisplayTitle(res.descripcion || res.tipoActividad)}
                          </span>
                          <span className="text-[10px] text-slate-600 block truncate">{formatDisplayTitle(res.responsable)}</span>
                        </div>
                        <div className="text-[10px] font-mono text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200 shrink-0 font-semibold">
                          {res.horaInicio}-{res.horaFin}
                        </div>
                      </button>
                    ))}
                    {dayEvents.length > 2 && (
                      <div className="text-[10px] text-blue-700 text-right font-semibold">
                        +{dayEvents.length - 2} actividades más ese día
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Card Footer Button */}
              <button
                type="button"
                onClick={() => onSelectSpace(space.name)}
                className="w-full min-h-11 py-2 px-3 rounded-xl bg-white hover:bg-slate-50 border border-[var(--border-control)] text-xs font-semibold text-slate-700 shadow-2xs flex items-center justify-center space-x-1.5 transition motion-reduce:transition-none cursor-pointer"
              >
                <span>Ver en agenda diaria</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editingPhotoSpace && onSaveSpace && (
        <SpacePhotoModal
          space={editingPhotoSpace}
          onClose={() => setEditingPhotoSpace(null)}
          onSave={onSaveSpace}
        />
      )}
    </div>
  );
};
