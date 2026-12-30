import { useReservationVisuals } from '../contexts/ReservationVisualsContext';
import { VirtualCardGrid } from './common/VirtualCardGrid';
import { EmptyState } from './common/EmptyState';
import React, { useState, useMemo, useCallback, memo, useEffect, useRef, useSyncExternalStore } from 'react';
import { Reservation, SpaceInfo, isSingleDayMultiSpaceReservation, SpaceBlock } from '../types';
import { SPACES_LIST } from '../data/spacesData';
import { computeAllRoomsDaySummary, filterEnabledSpaceReservations, getEnabledSpaces, hasEnabledSpace } from '../utils/spaceAvailability';
import { getChileanHolidayInfo, ChileanHoliday, getChileanHalfDayInfo, ChileanHalfDay, getManualHalfDaysVersion, subscribeManualHalfDays } from '../utils/holidayUtils';
import { getNextDayIsoString, useReservationDateIndex } from '../utils/reservationIndex';
import { getActiveWindowStartDate } from '../services/reservationService';
import { formatDisplayTitle, ReservationTypeVisual } from '../utils/reservationVisuals';
import {
  ChevronLeft,
  ChevronRight,
  Calendar as CalendarIcon,
  Clock,
  MapPin,
  User,
  Flame,
  ArrowRight,
  Sparkles,
  Hammer,
  Pencil,
  Hourglass,
  RefreshCw,
  Ban,
  Flag
} from 'lucide-react';
import {
  format,
  addMonths,
  subMonths,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  eachDayOfInterval
} from 'date-fns';
import { es } from 'date-fns/locale';

// ============================================================================
// COLOR CODING & LEGEND DATA
// ============================================================================
const ColorLegendBar: React.FC = () => {
  const { legend } = useReservationVisuals();
  const items = [
    ...legend.map(item => ({ label: item.label, color: item.accent, bg: item.background, border: item.border })),
    { label: 'Topamiento / Conflicto', color: '#e11d48', bg: '#fff1f2', border: '#fb7185' },
  ];
  return (
    <details className="soft-toolbar px-3 py-1.5">
      <summary className="min-h-8 cursor-pointer py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 select-none">Colores por tipo de actividad</summary>
      <div className="flex items-center justify-between flex-wrap gap-2 pt-2 pb-1 text-sm border-t border-slate-100">
        <div className="flex items-center space-x-1.5 text-slate-600 font-semibold text-xs shrink-0">
          <Sparkles className="w-3.5 h-3.5 text-blue-700" />
          <span>Código de Colores:</span>
        </div>
        <div className="flex items-center flex-wrap gap-1.5">
          {items.map((item) => (
            <div
              key={item.label}
              className="flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg border text-xs font-semibold text-slate-800"
              style={{ backgroundColor: item.bg, borderColor: item.border }}
            >
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: item.color }}
              />
              <span>{item.label}</span>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
};

// ============================================================================
// MEMOIZED CHILD COMPONENTS
// ============================================================================

interface CalendarHeaderProps {
  currentDate: Date;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  onToday: () => void;
  isHistoricalLoading?: boolean;
  showTodayButton?: boolean;
  showNavigationControls?: boolean;
}

/**
 * Top navigation bar with month selector and quick 'Today' jump button.
 */
const CalendarHeader = memo<CalendarHeaderProps>(({
  currentDate,
  onPrevMonth,
  onNextMonth,
  onToday,
  isHistoricalLoading,
  showTodayButton = true,
  showNavigationControls = true
}) => {
  return (
    <div className="soft-toolbar px-3.5 sm:px-4 py-2 flex flex-col sm:flex-row items-center justify-between gap-2">
      <div className="flex items-center space-x-2.5">
        <div className="p-2 bg-blue-50/90 text-blue-700 rounded-xl border border-blue-100/80">
          <CalendarIcon className="w-4 h-4" />
        </div>
        <div>
          <div className="flex items-center space-x-2">
            <h2 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 capitalize leading-tight">
              {format(currentDate, 'MMMM yyyy', { locale: es })}
            </h2>
            {showNavigationControls && isHistoricalLoading && (
              <span className="text-xs text-blue-800 font-semibold">
                Sincronizando mes histórico...
              </span>
            )}
          </div>
          <p className="hidden sm:block text-xs text-slate-600">
            Clic en un día para ver detalle · Doble clic para abrir cuadrícula horaria
          </p>
        </div>
      </div>

      {showNavigationControls && (
        <div className="inline-flex items-center rounded-xl border border-[var(--border-control)] bg-slate-50/80 p-0.5 gap-0.5">
          <button
            type="button"
            id="btn-cal-prev-month"
            aria-label="Mes anterior"
            onClick={onPrevMonth}
            className="min-h-9 min-w-9 p-2 hover:bg-white text-slate-700 hover:text-slate-900 rounded-lg hover:shadow-2xs transition motion-reduce:transition-none cursor-pointer flex items-center justify-center"
            title="Mes anterior"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          {showTodayButton && <button
            type="button"
            id="btn-cal-today"
            aria-label="Ir a la fecha de hoy"
            onClick={onToday}
            className="min-h-9 px-3 py-1.5 hover:bg-white text-xs font-bold text-slate-800 hover:text-blue-700 rounded-lg hover:shadow-2xs transition motion-reduce:transition-none cursor-pointer"
          >
            Hoy
          </button>}

          <button
            type="button"
            id="btn-cal-next-month"
            aria-label="Mes siguiente"
            onClick={onNextMonth}
            className="min-h-9 min-w-9 p-2 hover:bg-white text-slate-700 hover:text-slate-900 rounded-lg hover:shadow-2xs transition motion-reduce:transition-none cursor-pointer flex items-center justify-center"
            title="Mes siguiente"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
});
CalendarHeader.displayName = 'CalendarHeader';

/**
 * Weekday columns header (Lun, Mar, Mié, Jue, Vie, Sáb, Dom).
 */
const CalendarWeekDaysHeader = memo(() => {
  return (
    <div className="grid grid-cols-7 border-b border-slate-200/80 bg-slate-50/70 text-center text-xs font-semibold text-slate-600 py-2">
      <div>Lun</div>
      <div>Mar</div>
      <div>Mié</div>
      <div>Jue</div>
      <div>Vie</div>
      <div className="text-blue-700">Sáb</div>
      <div className="text-blue-700">Dom</div>
    </div>
  );
});
CalendarWeekDaysHeader.displayName = 'CalendarWeekDaysHeader';

interface CalendarHoverPreviewState {
  dateStr: string;
  reservation: Reservation;
  anchorRect: DOMRect;
}

const CalendarHoverTooltip = memo<{
  preview: CalendarHoverPreviewState | null;
  onDismiss: () => void;
}>(({ preview, onDismiss }) => {
  useEffect(() => {
    if (!preview) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [preview, onDismiss]);

  if (!preview) return null;
  const { reservation, anchorRect: rect } = preview;
  const isCancelled = reservation.estado === 'cancelada';
  const displayTitle = formatDisplayTitle(reservation.descripcion || reservation.tipoActividad);
  const tooltipWidth = 256;
  const tooltipEstimatedHeight = 235;
  const padding = 8;
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 768;

  const isZeroRect = rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0;
  const left = isZeroRect ? padding : Math.max(padding, Math.min(rect.left, vw - tooltipWidth - padding));
  const canPlaceAbove = !isZeroRect && rect.top - tooltipEstimatedHeight - padding >= padding;
  const placeBelow = isZeroRect || !canPlaceAbove;
  const top = isZeroRect
    ? padding
    : placeBelow
      ? Math.max(padding, Math.min(vh - tooltipEstimatedHeight - padding, rect.bottom + 8))
      : Math.max(padding, rect.top - 8);

  return (
    <div
      style={{
        left: `${left}px`,
        top: `${top}px`,
        transform: placeBelow ? 'none' : 'translateY(-100%)',
      }}
      className="fixed z-50 pointer-events-none bg-slate-900 text-white rounded-xl p-3 shadow-2xl border border-slate-700 text-xs w-64 space-y-1.5"
    >
      {isCancelled && (
        <div className="flex items-center gap-1.5 text-xs text-rose-200 font-bold bg-rose-950/80 px-2 py-1 rounded border border-rose-500/50">
          <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Reserva Cancelada (Horario liberado)</span>
        </div>
      )}
      {reservation.solicitudEliminacion && !isCancelled && (
        <div className="flex items-center gap-1.5 text-xs text-amber-200 font-bold bg-amber-950/80 px-2 py-1 rounded border border-amber-500/50">
          <Hourglass className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Solicitud de eliminación pendiente</span>
        </div>
      )}
      <div className="font-bold text-sm text-white leading-tight">
        {displayTitle}
      </div>
      <div className="text-xs text-blue-200 font-mono tabular-nums flex items-center gap-1">
        <Clock className="w-3 h-3 text-blue-300 shrink-0" aria-hidden="true" />
        <span>{reservation.horaInicio} - {reservation.horaFin}</span>
      </div>
      <div className="text-xs text-slate-200 flex items-center gap-1">
        <MapPin className="w-3 h-3 text-slate-300 shrink-0" aria-hidden="true" />
        <span>{formatDisplayTitle(reservation.espacio)}</span>
      </div>
      {reservation.responsable && (
        <div className="text-xs text-slate-200 flex items-center gap-1">
          <User className="w-3 h-3 text-slate-300 shrink-0" aria-hidden="true" />
          <span>{formatDisplayTitle(reservation.responsable)}</span>
        </div>
      )}
      {reservation.tipoActividad && (
        <div className="text-xs text-slate-300 pt-1 border-t border-slate-800">
          Tipo: <span className="text-slate-100 font-semibold">{formatDisplayTitle(reservation.tipoActividad)}</span>
        </div>
      )}
    </div>
  );
});
CalendarHoverTooltip.displayName = 'CalendarHoverTooltip';

interface CalendarEventTagProps {
  dateStr: string;
  reservation: Reservation;
  visual: ReservationTypeVisual;
  activeHoverPreview: CalendarHoverPreviewState | null;
  onSelectReservation: (reserva: Reservation) => void;
  onHoverChange: (preview: CalendarHoverPreviewState | null) => void;
}

/**
 * Individual compact activity tag inside a calendar grid cell using the shared hover preview.
 */
const CalendarEventTag = memo<CalendarEventTagProps>(({
  dateStr,
  reservation,
  visual,
  activeHoverPreview,
  onSelectReservation,
  onHoverChange
}) => {
  const isCancelled = reservation.estado === 'cancelada';
  const displayTitle = formatDisplayTitle(reservation.descripcion || reservation.tipoActividad);

  const handleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onHoverChange(null);
    onSelectReservation(reservation);
  }, [onSelectReservation, onHoverChange, reservation]);

  const handleShowPreview = useCallback((e: React.MouseEvent<HTMLButtonElement> | React.FocusEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    onHoverChange({ dateStr, reservation, anchorRect: rect });
  }, [dateStr, onHoverChange, reservation]);

  const handleHidePreview = useCallback(() => {
    onHoverChange(null);
  }, [onHoverChange]);

  return (
    <button
      type="button"
      onClick={handleClick}
      data-reservation-id={reservation.id}
      onMouseEnter={handleShowPreview}
      onMouseLeave={handleHidePreview}
      onFocus={handleShowPreview}
      onBlur={handleHidePreview}
      onContextMenu={handleHidePreview}
      aria-label={`Actividad: ${displayTitle} a las ${reservation.horaInicio} en ${formatDisplayTitle(reservation.espacio)}`}
      className={`w-full text-left relative min-h-7 text-xs px-2 py-1 rounded-md truncate font-semibold flex items-center gap-1.5 transition-colors motion-reduce:transition-none hover:brightness-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-700 focus-visible:ring-offset-1 cursor-pointer border ${
        isCancelled ? 'opacity-55 line-through grayscale-[40%]' : ''
      }`}
      style={{
        backgroundColor: isCancelled ? '#f1f5f9' : visual.background,
        borderColor: isCancelled ? '#cbd5e1' : visual.border,
        borderLeftColor: isCancelled ? '#94a3b8' : visual.accent,
        borderLeftWidth: '2.5px',
        color: isCancelled ? '#475569' : '#0f172a'
      }}
    >
      <span className="font-mono tabular-nums text-xs font-bold text-slate-800 shrink-0">{reservation.horaInicio}</span>
      {reservation.solicitudEliminacion && !isCancelled && (
        <Hourglass className="w-3 h-3 shrink-0 text-amber-700" aria-label="Solicitud de eliminación en espera" />
      )}
      {reservation.reemplazaReservaId && !isCancelled && (
        <RefreshCw className="w-3 h-3 shrink-0 text-blue-700" aria-label="Reemplazo por el día" />
      )}
      <span className="truncate">{displayTitle}</span>
      <span className="text-xs opacity-85 truncate shrink-0 max-w-[85px]">· {formatDisplayTitle(reservation.espacio)}</span>
      {activeHoverPreview && (
        <CalendarHoverTooltip preview={activeHoverPreview} onDismiss={handleHidePreview} />
      )}
    </button>
  );
});
CalendarEventTag.displayName = 'CalendarEventTag';

interface CalendarDayCellProps {
  day: Date;
  dateStr: string;
  dayReservations: Reservation[];
  dayBlocks?: SpaceBlock[];
  isSelected: boolean;
  isCurrentMonth: boolean;
  isDayToday: boolean;
  holidayInfo: ChileanHoliday | null;
  halfDayInfo: ChileanHalfDay | null;
  activeHoverPreview: CalendarHoverPreviewState | null;
  onSelectDay: (day: Date, shouldScroll?: boolean) => void;
  onNavigateToDay?: (day: Date) => void;
  onSelectReservation: (reserva: Reservation) => void;
  onHoverChange: (preview: CalendarHoverPreviewState | null) => void;
  getSpaceColor: (spaceName: string) => string;
}

/**
 * Individual Day Cell inside the monthly calendar grid.
 */
const CalendarDayCell = memo<CalendarDayCellProps>(({
  day,
  dateStr,
  dayReservations,
  dayBlocks = [],
  isSelected,
  isCurrentMonth,
  isDayToday,
  holidayInfo,
  halfDayInfo,
  activeHoverPreview,
  onSelectDay,
  onNavigateToDay,
  onSelectReservation,
  onHoverChange,
}) => {
  const { getReservationTypeVisual } = useReservationVisuals();
  const handleCellClick = useCallback(() => {
    onSelectDay(day);
  }, [onSelectDay, day]);

  const handleCellContextMenu = useCallback(() => {
    onSelectDay(day, false);
  }, [onSelectDay, day]);

  const handleDoubleClick = useCallback(() => {
    if (onNavigateToDay) {
      onNavigateToDay(day);
    }
  }, [onNavigateToDay, day]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // Reservation buttons inside the day keep their native Enter/Space actions.
    if (e.target !== e.currentTarget || e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (onNavigateToDay) {
        onNavigateToDay(day);
      } else {
        onSelectDay(day);
      }
    } else if (e.key === ' ') {
      e.preventDefault();
      onSelectDay(day);
    }
  }, [onNavigateToDay, onSelectDay, day]);

  return (
    <div
      role="gridcell"
      data-calendar-date={dateStr}
      onClick={handleCellClick}
      onContextMenu={handleCellContextMenu}
      onDoubleClick={handleDoubleClick}
      aria-selected={isSelected}
      className={`min-h-[76px] sm:min-h-[90px] lg:min-h-[100px] p-1 sm:p-2 transition-colors cursor-pointer flex flex-col justify-between group hover:bg-blue-50/30 ${
        holidayInfo
          ? 'bg-rose-50/40 border-t border-rose-200'
          : halfDayInfo
          ? 'bg-amber-50/40 border-t border-amber-200'
          : !isCurrentMonth
          ? 'opacity-40 bg-slate-50/40'
          : 'bg-white'
      } ${isSelected ? 'ring-2 ring-blue-600 bg-blue-50/40 z-10' : ''}`}
      title="Clic para seleccionar • Doble clic o Enter en el día para abrir la vista diaria"
    >
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center space-x-1 min-w-0">
          <button
            type="button"
            data-calendar-day-button={dateStr}
            onClick={(e) => {
              e.stopPropagation();
              handleCellClick();
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              handleDoubleClick();
            }}
            onKeyDown={handleKeyDown}
            aria-pressed={isSelected}
            aria-label={`Día ${format(day, 'd MMMM yyyy', { locale: es })}: ${dayReservations.length} ${dayReservations.length === 1 ? 'actividad' : 'actividades'}${holidayInfo ? `, feriado: ${holidayInfo.name}` : halfDayInfo ? `, media jornada: ${halfDayInfo.name}, bloqueado desde las ${halfDayInfo.cutoffTime}` : ''}`}
            className={`text-xs font-semibold w-5 h-5 sm:w-6 sm:h-6 flex items-center justify-center rounded-full shrink-0 cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-600 focus:ring-offset-1 ${
              isDayToday
                ? 'bg-blue-600 text-white font-bold shadow-xs'
                : isSelected
                ? 'bg-blue-100 text-blue-700 font-bold'
                : holidayInfo
                ? 'bg-rose-100 text-rose-800 font-bold'
                : halfDayInfo
                ? 'bg-amber-100 text-amber-900 font-bold'
                : 'text-slate-700'
            }`}
          >
            {format(day, 'd')}
          </button>
          {holidayInfo && (
            <span
              className="inline-flex items-center gap-1 text-xs font-bold text-rose-700 bg-rose-100/90 px-1.5 py-0.5 rounded leading-tight truncate max-w-[78px]"
              title={`Feriado en Chile: ${holidayInfo.name}`}
            >
              <Flag className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{holidayInfo.name.split(' ')[0]}</span>
            </span>
          )}
          {!holidayInfo && halfDayInfo && (
            <span
              className="inline-flex items-center gap-0.5 text-[11px] font-mono tabular-nums font-bold text-amber-900 bg-amber-100/90 border border-amber-200 px-1.5 py-0.5 rounded leading-tight truncate max-w-[82px]"
              title={`Media jornada (${halfDayInfo.name}) · Bloqueado desde las ${halfDayInfo.cutoffTime}`}
            >
              <Clock className="w-2.5 h-2.5 shrink-0 text-amber-700" aria-hidden="true" />
              <span className="truncate">{halfDayInfo.cutoffTime}</span>
            </span>
          )}
        </div>

        {dayReservations.length > 0 && (
          <span className="hidden sm:inline text-xs font-mono tabular-nums px-1.5 py-0.5 rounded font-semibold bg-slate-100 text-slate-700 border border-slate-200">
            {dayReservations.length} {dayReservations.length === 1 ? 'act.' : 'acts.'}
          </span>
        )}
      </div>

      <div className="mt-2 space-y-1 sm:hidden">
        <span className="block whitespace-nowrap text-xs font-medium text-slate-600">{dayReservations.length > 0 ? `${dayReservations.length} act.` : dayBlocks.length ? 'Bloq.' : '—'}</span>
        <div className="flex gap-1" aria-hidden="true">{dayReservations.slice(0, 3).map(reservation => <span key={reservation.id} className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: getReservationTypeVisual(reservation).accent }} />)}</div>
      </div>
      {/* Detailed tags have space to remain legible from the tablet breakpoint. */}
      <div className="hidden sm:block mt-1 space-y-1 flex-1 overflow-hidden">
        {dayBlocks.slice(0, 1).map((block) => (
          <div
            key={block.id}
            className="text-xs px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300 border-l-[2.5px] border-l-amber-500 font-semibold flex items-center space-x-1 truncate"
            title={`Bloqueado por ${block.motivo}: ${block.espacio} (${block.todoElDia ? 'Todo el día' : `${block.horaInicio} - ${block.horaFin}`})`}
          >
            <Hammer className="w-2.5 h-2.5 shrink-0 text-amber-700" />
            <span className="truncate">{block.espacio}</span>
          </div>
        ))}
        {dayReservations.slice(0, Math.max(0, 2 - dayBlocks.slice(0, 1).length)).map((res) => (
          <CalendarEventTag
            key={res.id}
            dateStr={dateStr}
            reservation={res}
            visual={getReservationTypeVisual(res)}
            activeHoverPreview={activeHoverPreview?.reservation.id === res.id ? activeHoverPreview : null}
            onSelectReservation={onSelectReservation}
            onHoverChange={onHoverChange}
          />
        ))}
        {dayReservations.length > Math.max(0, 2 - dayBlocks.slice(0, 1).length) && (
          <div className="text-xs font-semibold text-blue-700 bg-blue-50/70 border border-blue-100 px-1.5 py-0.5 rounded-md text-center truncate">
            +{dayReservations.length - Math.max(0, 2 - dayBlocks.slice(0, 1).length)} más
          </div>
        )}
      </div>

    </div>
  );
});
CalendarDayCell.displayName = 'CalendarDayCell';

interface AgendaReservationCardProps {
  reservation: Reservation;
  spaceColor: string;
  onSelectReservation: (reserva: Reservation) => void;
  onEditReservation?: (reserva: Reservation) => void;
}

/**
 * Detailed card for an activity in the bottom day agenda list.
 */
const AgendaReservationCard = memo<AgendaReservationCardProps>(({
  reservation,
  spaceColor,
  onSelectReservation,
  onEditReservation
}) => {
  const handleClick = useCallback(() => {
    onSelectReservation(reservation);
  }, [onSelectReservation, reservation]);

  const handleEditClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onEditReservation?.(reservation);
  }, [onEditReservation, reservation]);

  const { getReservationTypeVisual } = useReservationVisuals();
  const isImportant = reservation.importante === 'Sí';
  const isCancelled = reservation.estado === 'cancelada';
  const typeVisual = getReservationTypeVisual(reservation);
  const displayTitle = formatDisplayTitle(reservation.descripcion || reservation.tipoActividad);

  return (
    <div className="relative group">
    <button
      type="button"
      onClick={handleClick}
      data-reservation-id={reservation.id}
      aria-label={`Ver detalles de reserva: ${displayTitle}, ${reservation.horaInicio} a ${reservation.horaFin} en ${formatDisplayTitle(reservation.espacio)}, solicitante ${formatDisplayTitle(reservation.responsable)}`}
      title={`${displayTitle}\nTipo de actividad: ${formatDisplayTitle(reservation.tipoActividad || typeVisual.label)}\nResponsable: ${formatDisplayTitle(reservation.responsable || 'No especificado')}\nHorario: ${reservation.horaInicio} – ${reservation.horaFin}\nEspacio: ${formatDisplayTitle(reservation.espacio)}\n\n(Haz clic para abrir detalles completos)`}
      style={isCancelled ? undefined : { backgroundColor: typeVisual.background, borderColor: typeVisual.border }}
      className={`w-full text-left border rounded-xl p-2.5 sm:p-3 space-y-1.5 transition-colors shadow-xs cursor-pointer relative overflow-hidden group focus:outline-none focus:ring-2 focus:ring-blue-500 focus:z-10 ${
        isCancelled ? 'opacity-60 bg-slate-100/80' : ''
      }`}
    >
      <div
        className="absolute top-0 left-0 bottom-0 w-2"
        style={{ backgroundColor: isCancelled ? '#94a3b8' : typeVisual.accent }}
      />

      {/* Top line: Time & Badge */}
      <div className="flex items-center justify-between pl-1 gap-1">
        <div className={`flex items-center space-x-1 text-sm font-mono font-bold shrink-0 ${isCancelled ? 'text-slate-600 line-through' : 'text-slate-800'}`}>
          <Clock className="w-3 h-3 text-blue-700" />
          <span className="tabular-nums">{reservation.horaInicio} - {reservation.horaFin}</span>
        </div>

        <div className="flex items-center space-x-1 shrink-0">
          {isImportant && !isCancelled && (
            <span className="p-0.5 rounded bg-amber-50 text-amber-600 border border-amber-200" title="Actividad Importante">
              <Flame className="w-2.5 h-2.5 text-amber-500" />
            </span>
          )}
          {isSingleDayMultiSpaceReservation(reservation) ? (
            <span className="text-xs font-bold px-1.5 py-0.2 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 uppercase tracking-wider">
              Multi-Espacio
            </span>
          ) : reservation.actividadRecurrente === 'Sí' ? (
            <span className="text-xs font-bold px-1.5 py-0.2 rounded-full bg-purple-50 text-purple-700 border border-purple-200 uppercase tracking-wider">
              Recurrente
            </span>
          ) : null}
          {reservation.solicitudEliminacion && !isCancelled && (
            <span
              className="text-xs font-bold px-1.5 py-0.2 rounded-full bg-amber-100 text-amber-900 border border-amber-300 flex items-center gap-0.5"
              title="Solicitud de eliminación en espera de autorización"
            >
              <span>⏳</span>
              <span>En espera</span>
            </span>
          )}
        </div>
      </div>

      {/* Activity Name */}
      <div className="pl-1 min-w-0">
        <h4 className={`text-sm font-bold transition motion-reduce:transition-none break-words leading-snug ${isCancelled ? 'text-slate-600 line-through' : 'text-slate-900 group-hover:text-blue-700'}`}>
          {displayTitle}
        </h4>
      </div>

      {/* Space */}
      <div className={`pl-1 pt-1.5 border-t border-slate-200/60 flex items-center justify-between text-[11px] text-slate-600 gap-2 min-w-0 ${onEditReservation ? 'pr-20' : ''}`}>
        <div className="flex items-center space-x-1 min-w-0 flex-1 font-medium text-slate-800">
          <MapPin className="w-3 h-3 shrink-0" style={{ color: spaceColor }} />
          <span className="truncate">{formatDisplayTitle(reservation.espacio)}</span>
        </div>
      </div>
    </button>
    {onEditReservation && (
      <button
        type="button"
        onClick={handleEditClick}
        aria-label={`Editar reserva: ${displayTitle}`}
        title="Editar reserva"
        className="absolute bottom-2 right-2.5 z-10 min-h-11 sm:min-h-9 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/95 hover:bg-blue-50 text-blue-700 border border-[var(--border-control)] shadow-2xs text-[11px] font-bold transition motion-reduce:transition-none cursor-pointer"
      >
        <Pencil className="w-3 h-3" />
        <span>Editar</span>
      </button>
    )}
    </div>
  );
});
AgendaReservationCard.displayName = 'AgendaReservationCard';

interface SelectedDayAgendaProps {
  selectedDay: Date;
  selectedDayStr: string;
  selectedDayReservations: Reservation[];
  freeSpacesSummary: { space: SpaceInfo; freeMinutes: number; slots: { startTime: string; endTime: string }[] }[];
  agendaReadState?: 'confirmed' | 'updating' | 'loading' | 'error';
  holidayInfo: ChileanHoliday | null;
  halfDayInfo: ChileanHalfDay | null;
  getSpaceColor: (spaceName: string) => string;
  onSelectReservation: (reserva: Reservation) => void;
  onEditReservation?: (reserva: Reservation) => void;
  onNewReservationForDate: (dateStr: string, spaceName?: string, startTime?: string, endTime?: string) => void;
  onNavigateToDay?: (day: Date) => void;
  canCreateReservations?: boolean;
}

/**
 * Bottom agenda list for the selected day with direct action to open in Daily Usage view.
 */
const SelectedDayAgenda = memo<SelectedDayAgendaProps>(({
  selectedDay,
  selectedDayStr,
  selectedDayReservations,
  freeSpacesSummary,
  agendaReadState = 'confirmed',
  holidayInfo,
  halfDayInfo,
  getSpaceColor,
  onSelectReservation,
  onEditReservation,
  onNewReservationForDate,
  onNavigateToDay,
  canCreateReservations = true
}) => {
  const [isExpanded, setIsExpanded] = useState<boolean>(true);
  useEffect(() => { setIsExpanded(true); }, [selectedDayStr]);

  const handleAddNew = useCallback(() => {
    onNewReservationForDate(selectedDayStr);
  }, [onNewReservationForDate, selectedDayStr]);

  const handleOpenDailyUsage = useCallback(() => {
    if (onNavigateToDay) {
      onNavigateToDay(selectedDay);
    }
  }, [onNavigateToDay, selectedDay]);

  return (
    <div data-calendar-date={selectedDayStr} className="soft-card p-3 sm:p-3.5 space-y-2.5">
      <div className={`flex flex-col items-start justify-between gap-2 ${isExpanded ? 'pb-2.5 border-b border-slate-100' : ''}`}>
        <div>
          <div className="flex items-center flex-wrap gap-2">
            <h3 className="text-sm font-bold text-slate-900 capitalize flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-blue-600" />
              <span>Programación del {format(selectedDay, "EEEE, dd 'de' MMMM yyyy", { locale: es })}</span>
            </h3>
            {agendaReadState === 'confirmed' && <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-bold border border-blue-200">
              {selectedDayReservations.length} {selectedDayReservations.length === 1 ? 'actividad' : 'actividades'}
            </span>}
            {holidayInfo && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold border border-rose-200 flex items-center space-x-1">
                <span>🇨🇱</span>
                <span>Feriado: {holidayInfo.name}</span>
              </span>
            )}
            {!holidayInfo && halfDayInfo && (
              <span className="text-xs px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 font-semibold border border-amber-200 inline-flex items-center gap-1">
                <Clock className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
                <span>Media jornada · cierre <span className="font-mono tabular-nums font-bold">{halfDayInfo.cutoffTime}</span></span>
              </span>
            )}
          </div>
          {!holidayInfo && halfDayInfo && (
            <p className="mt-1.5 text-[11px] text-amber-900 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5">
              <strong>{halfDayInfo.name}:</strong> horario bloqueado desde las{' '}
              <span className="font-mono tabular-nums font-bold">{halfDayInfo.cutoffTime}</span>. Excepciones solo con autorización de un administrador o coordinador.
            </p>
          )}
        </div>

        <div className="flex items-center flex-wrap gap-1.5">
          {selectedDayReservations.length > 0 && (
            <button
              type="button"
              id="btn-cal-toggle-agenda"
              onClick={() => setIsExpanded((prev) => !prev)}
              className="flex items-center space-x-1.5 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-[var(--border-control)] rounded-xl text-xs font-bold transition motion-reduce:transition-none shadow-xs cursor-pointer active:scale-95"
            >
              <span>{isExpanded ? 'Ocultar Detalle' : `Ver Detalle (${selectedDayReservations.length})`}</span>
              <ChevronRight className={`w-3.5 h-3.5 transition-transform motion-reduce:transition-none ${isExpanded ? '-rotate-90' : 'rotate-90'}`} />
            </button>
          )}

          {onNavigateToDay && (
            <button
              type="button"
              id="btn-cal-go-daily-usage"
              onClick={handleOpenDailyUsage}
              className="flex items-center space-x-1.5 px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-[var(--border-control)] rounded-xl text-xs font-bold transition motion-reduce:transition-none shadow-xs cursor-pointer active:scale-95"
              title="Abrir vista de cuadrícula horaria completa para este día"
            >
              <span>Ver vista diaria</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          {canCreateReservations && (
            <button
              type="button"
              id="btn-cal-add-for-day"
              onClick={handleAddNew}
              className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-xs font-bold shadow-xs transition motion-reduce:transition-none cursor-pointer active:scale-95"
            >
              + Reservar este día
            </button>
          )}
        </div>
      </div>

      {/* Free spaces strip for selected day */}
      {agendaReadState === 'confirmed' && !holidayInfo && freeSpacesSummary.length > 0 && (
        <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-emerald-900 flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
              <span>{freeSpacesSummary.length} {freeSpacesSummary.length === 1 ? 'sala disponible' : 'salas con disponibilidad'}</span>
            </span>
            <span className="text-[11px] text-emerald-700 font-medium">
              {canCreateReservations ? 'Clic para reservar' : 'Tramos disponibles'}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {freeSpacesSummary.map(({ space, slots }) => (
              <div key={space.id} className="flex flex-wrap items-center gap-1.5">
                {slots.map(slot => canCreateReservations ? (
                  <button key={`${slot.startTime}-${slot.endTime}`} type="button"
                    onClick={() => onNewReservationForDate(selectedDayStr, space.name, slot.startTime, slot.endTime)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100 shadow-2xs">
                    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: space.color }} />
                    {formatDisplayTitle(space.name)} · {slot.startTime}–{slot.endTime} · Reservar
                  </button>
                ) : (
                  <span key={`${slot.startTime}-${slot.endTime}`} className="rounded-lg border border-emerald-200 bg-white px-2 py-1 text-[11px] text-emerald-900">
                    {formatDisplayTitle(space.name)} · {slot.startTime}–{slot.endTime}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {agendaReadState === 'loading' && <div role="status" className="animate-pulse motion-reduce:animate-none rounded-lg bg-slate-100 h-24" aria-label="Cargando reservas" />}
      {isExpanded && agendaReadState !== 'loading' && (
        selectedDayReservations.length === 0 ? (
          <EmptyState
            compact
            variant="neutral"
            icon={<Clock className="w-5 h-5" />}
            title={agendaReadState === 'confirmed' ? 'No hay actividades programadas para este día.' : 'Reservas sin confirmar para este día.'}
            action={canCreateReservations ? { label: '+ Crear una nueva reserva', onClick: handleAddNew } : undefined}
            secondaryAction={onNavigateToDay ? { label: 'Ver vista diaria', onClick: handleOpenDailyUsage, variant: 'secondary' } : undefined}
          />
        ) : (
          <VirtualCardGrid
            fixedColumns={1}
            maxHeight={500}
            estimatedRowHeight={150}
            key={selectedDayStr}
            items={selectedDayReservations}
            renderItem={res => (
              <AgendaReservationCard
                reservation={res}
                spaceColor={getSpaceColor(res.espacio)}
                onSelectReservation={onSelectReservation}
                onEditReservation={onEditReservation}
              />
            )}
          />
        )
      )}
    </div>
  );
});
SelectedDayAgenda.displayName = 'SelectedDayAgenda';

// ============================================================================
// MAIN COMPONENT
// ============================================================================

interface CalendarViewProps {
  reservations: Reservation[];
  allReservations?: Reservation[];
  reservationDateIndex?: Map<string, Reservation[]>;
  allReservationDateIndex?: Map<string, Reservation[]>;
  agendaReadState?: 'confirmed' | 'updating' | 'loading' | 'error';
  showTodayButton?: boolean;
  showNavigationControls?: boolean;
  spaces?: SpaceInfo[];
  selectedDate?: Date;
  spaceBlocks?: SpaceBlock[];
  onNavigateToDay?: (day: Date) => void;
  onSelectReservation: (reserva: Reservation) => void;
  onEditReservation?: (reserva: Reservation) => void;
  onNewReservationForDate: (dateStr: string, spaceName?: string, startTime?: string, endTime?: string) => void;
  onLoadHistoricalMonth?: (year: number, month: number) => Promise<any>;
  onVisibleMonthChange?: (date: Date) => void;
  onSelectedDateChange?: (date: Date) => void;
  isHistoricalLoading?: boolean;
  canCreateReservations?: boolean;
}

const EMPTY_SPACE_BLOCKS: SpaceBlock[] = [];
const EMPTY_DAY_RESERVATIONS: Reservation[] = [];

const CalendarViewComponent: React.FC<CalendarViewProps> = ({
  reservations: suppliedReservations,
  allReservations: suppliedAllReservations,
  reservationDateIndex: suppliedReservationDateIndex,
  allReservationDateIndex: suppliedAllReservationDateIndex,
  agendaReadState = 'confirmed',
  showTodayButton = true,
  showNavigationControls = true,
  spaces: spaceCatalog = SPACES_LIST,
  selectedDate: propSelectedDate,
  spaceBlocks: suppliedBlocks = EMPTY_SPACE_BLOCKS,
  onNavigateToDay,
  onSelectReservation,
  onEditReservation,
  onNewReservationForDate,
  onLoadHistoricalMonth,
  onVisibleMonthChange,
  onSelectedDateChange,
  isHistoricalLoading = false,
  canCreateReservations = true
}) => {
  const spaces = useMemo(() => getEnabledSpaces(spaceCatalog), [spaceCatalog]);
  const reservations = useMemo(
    () => (suppliedReservationDateIndex ? suppliedReservations : filterEnabledSpaceReservations(suppliedReservations, spaceCatalog)),
    [suppliedReservationDateIndex, suppliedReservations, spaceCatalog]
  );
  const spaceBlocks = useMemo(() => suppliedBlocks.filter(block => hasEnabledSpace(block.espacio, spaceCatalog)), [suppliedBlocks, spaceCatalog]);
  const [currentDate, setCurrentDate] = useState<Date>(() => propSelectedDate || new Date());
  const [selectedDay, setSelectedDay] = useState<Date>(() => propSelectedDate || new Date());
  const currentYear = currentDate.getFullYear();
  const currentMonth = currentDate.getMonth();

  // On-demand historical month loading when navigating prior to active window
  useEffect(() => {
    if (!onLoadHistoricalMonth) return;
    const month = currentMonth + 1;
    const activeStart = getActiveWindowStartDate();
    const monthStartStr = `${currentYear}-${String(month).padStart(2, '0')}-01`;
    if (monthStartStr < activeStart) {
      onLoadHistoricalMonth(currentYear, month);
    }
  }, [currentYear, currentMonth, onLoadHistoricalMonth]);

  // Keep internal calendar state synchronized with incoming date changes
  useEffect(() => {
    if (propSelectedDate) {
      setCurrentDate(propSelectedDate);
      setSelectedDay(propSelectedDate);
    }
  }, [propSelectedDate]);

  // Fast space color lookup map
  const spaceColorMap = useMemo(() => {
    const map = new Map<string, string>();
    spaces.forEach((s) => map.set(s.name.toUpperCase(), s.color));
    return map;
  }, [spaces]);

  const getSpaceColor = useCallback((spaceName: string): string => {
    if (!spaceName) return '#64748b';
    return spaceColorMap.get(spaceName.trim().toUpperCase()) || '#64748b';
  }, [spaceColorMap]);

  const manualHalfDaysVersion = useSyncExternalStore(
    subscribeManualHalfDays,
    getManualHalfDaysVersion,
    getManualHalfDaysVersion,
  );

  const days = useMemo(() => {
    const monthStart = new Date(currentYear, currentMonth, 1);
    const monthEnd = endOfMonth(monthStart);
    const startDate = startOfWeek(monthStart, { weekStartsOn: 1 });
    const endDate = endOfWeek(monthEnd, { weekStartsOn: 1 });
    return eachDayOfInterval({ start: startDate, end: endDate });
  }, [currentYear, currentMonth]);

  // Standardized in-memory hash map index grouping reservations by date in O(N)
  const fallbackReservationIndex = useReservationDateIndex(suppliedReservationDateIndex ? EMPTY_DAY_RESERVATIONS : reservations);
  const fallbackAllReservationIndex = useReservationDateIndex(suppliedAllReservationDateIndex ? EMPTY_DAY_RESERVATIONS : (suppliedAllReservations ?? suppliedReservations));
  const reservationIndex = suppliedReservationDateIndex ?? fallbackReservationIndex;
  const allReservationIndex = suppliedAllReservationDateIndex ?? fallbackAllReservationIndex;

  // Pre-index active space blocks by date once per spaceBlocks change for O(1) cell lookups
  const { spaceBlocksByDate, longSpanBlocks } = useMemo(() => {
    const byDate = new Map<string, SpaceBlock[]>();
    const longBlocks: SpaceBlock[] = [];

    for (let i = 0; i < spaceBlocks.length; i++) {
      const block = spaceBlocks[i];
      if (!block.activo || !block.fechaInicio || !block.fechaFin || block.fechaFin < block.fechaInicio) {
        continue;
      }

      let cursor: string | null = block.fechaInicio;
      let steps = 0;
      const maxExpandDays = 400;
      const expandedDates: string[] = [];
      let exceeded = false;

      while (cursor && cursor <= block.fechaFin) {
        expandedDates.push(cursor);
        steps++;
        if (steps > maxExpandDays) {
          exceeded = true;
          break;
        }
        if (cursor === block.fechaFin) break;
        cursor = getNextDayIsoString(cursor);
      }

      if (exceeded) {
        longBlocks.push(block);
      } else {
        for (let j = 0; j < expandedDates.length; j++) {
          const d = expandedDates[j];
          let bucket = byDate.get(d);
          if (!bucket) {
            bucket = [block];
            byDate.set(d, bucket);
          } else {
            bucket.push(block);
          }
        }
      }
    }

    return { spaceBlocksByDate: byDate, longSpanBlocks: longBlocks };
  }, [spaceBlocks]);

  const calendarDaysData = useMemo(() =>
    days.map((day) => {
      const dateStr = format(day, 'yyyy-MM-dd');
      const indexedBlocks = spaceBlocksByDate.get(dateStr);
      let dayBlocks: SpaceBlock[];
      if (longSpanBlocks.length === 0) {
        dayBlocks = indexedBlocks ?? EMPTY_SPACE_BLOCKS;
      } else {
        const extra = longSpanBlocks.filter((b) => dateStr >= b.fechaInicio && dateStr <= b.fechaFin);
        dayBlocks = extra.length === 0
          ? (indexedBlocks ?? EMPTY_SPACE_BLOCKS)
          : indexedBlocks
            ? [...indexedBlocks, ...extra]
            : extra;
      }
      return {
        day,
        dateStr,
        dayReservations: reservationIndex.get(dateStr) || EMPTY_DAY_RESERVATIONS,
        dayBlocks,
        isCurrentMonth: day.getMonth() === currentMonth,
        holidayInfo: getChileanHolidayInfo(dateStr),
        halfDayInfo: getChileanHalfDayInfo(dateStr),
      };
    }),
    [days, currentMonth, reservationIndex, spaceBlocksByDate, longSpanBlocks, manualHalfDaysVersion],
  );

  const selectedDayStr = useMemo(() => format(selectedDay, 'yyyy-MM-dd'), [selectedDay]);
  const todayStr = format(new Date(), 'yyyy-MM-dd');

  const selectedDayReservations = useMemo(() => {
    return reservationIndex.get(selectedDayStr) || [];
  }, [reservationIndex, selectedDayStr]);

  const selectedDayHolidayInfo = useMemo(() => {
    return getChileanHolidayInfo(selectedDayStr);
  }, [selectedDayStr]);

  const selectedDayHalfDayInfo = useMemo(() => {
    return getChileanHalfDayInfo(selectedDayStr);
  }, [selectedDayStr, manualHalfDaysVersion]);

  const selectedDayFreeSpaces = useMemo(() => {
    if (agendaReadState !== 'confirmed') return [];
    const dayReservations = allReservationIndex.get(selectedDayStr) || [];
    const summaries = computeAllRoomsDaySummary(spaces, selectedDayStr, dayReservations, spaceBlocks, { minSlotMinutes: 30 });
    return spaces
      .map(space => {
        const summary = summaries.get(space.name)!;
        return {
          space,
          freeMinutes: summary.freeMinutes,
          slots: summary.slots.map(slot => ({ startTime: slot.startTime, endTime: slot.endTime })),
        };
      })
      .filter(item => item.slots.length > 0)
      .sort((a, b) => b.freeMinutes - a.freeMinutes);
  }, [spaces, selectedDayStr, allReservationIndex, spaceBlocks, agendaReadState, manualHalfDaysVersion]);

  // Stable navigation callbacks
  const handlePrevMonth = useCallback(() => {
    const next = subMonths(currentDate, 1);
    setCurrentDate(next);
    onVisibleMonthChange?.(next);
  }, [currentDate, onVisibleMonthChange]);

  const handleNextMonth = useCallback(() => {
    const next = addMonths(currentDate, 1);
    setCurrentDate(next);
    onVisibleMonthChange?.(next);
  }, [currentDate, onVisibleMonthChange]);

  const handleToday = useCallback(() => {
    const now = new Date();
    setCurrentDate(now);
    setSelectedDay(now);
    onVisibleMonthChange?.(now);
  }, [onVisibleMonthChange]);

  const [hoverPreview, setHoverPreview] = useState<CalendarHoverPreviewState | null>(null);
  const agendaRef = useRef<HTMLDivElement>(null);
  const handleSelectDay = useCallback((day: Date, shouldScroll = true) => {
    setSelectedDay(day);
    onSelectedDateChange?.(day);
    if (shouldScroll && window.innerWidth < 1280) agendaRef.current?.scrollIntoView?.({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
  }, [onSelectedDateChange]);

  return (
    <div
      data-calendar-surface="monthly"
      data-calendar-date={selectedDayStr}
      className="w-full h-full mx-auto p-0.5 sm:p-1.5 space-y-2 flex flex-col flex-1"
    >
      {/* Calendar Header Navigation */}
      <CalendarHeader
        currentDate={currentDate}
        showTodayButton={showTodayButton}
        showNavigationControls={showNavigationControls}
        onPrevMonth={handlePrevMonth}
        onNextMonth={handleNextMonth}
        onToday={handleToday}
        isHistoricalLoading={isHistoricalLoading}
      />

      {/* Color Legend Bar */}
      <ColorLegendBar />

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_320px] xl:items-start">
      {/* Month Grid */}
      <div className="soft-card overflow-hidden">
        <CalendarWeekDaysHeader />

        <div className="grid grid-cols-7 auto-rows-fr gap-px bg-slate-200/75">
          {calendarDaysData.map((dayData) => (
            <CalendarDayCell
              key={dayData.dateStr}
              day={dayData.day}
              dateStr={dayData.dateStr}
              dayReservations={dayData.dayReservations}
              dayBlocks={dayData.dayBlocks}
              isSelected={dayData.dateStr === selectedDayStr}
              isCurrentMonth={dayData.isCurrentMonth}
              isDayToday={dayData.dateStr === todayStr}
              holidayInfo={dayData.holidayInfo}
              halfDayInfo={dayData.halfDayInfo}
              activeHoverPreview={hoverPreview?.dateStr === dayData.dateStr ? hoverPreview : null}
              onSelectDay={handleSelectDay}
              onNavigateToDay={onNavigateToDay}
              onSelectReservation={onSelectReservation}
              onHoverChange={setHoverPreview}
              getSpaceColor={getSpaceColor}
            />
          ))}
        </div>
      </div>

      {/* Selected day remains next to the month on desktop. */}
      <div ref={agendaRef} className="min-w-0 scroll-mt-20 xl:sticky xl:top-20">
      <SelectedDayAgenda
        selectedDay={selectedDay}
        selectedDayStr={selectedDayStr}
        selectedDayReservations={selectedDayReservations}
        freeSpacesSummary={selectedDayFreeSpaces}
        agendaReadState={agendaReadState}
        holidayInfo={selectedDayHolidayInfo}
        halfDayInfo={selectedDayHalfDayInfo}
        getSpaceColor={getSpaceColor}
        onSelectReservation={onSelectReservation}
        onEditReservation={onEditReservation}
        onNewReservationForDate={onNewReservationForDate}
        onNavigateToDay={onNavigateToDay}
        canCreateReservations={canCreateReservations}
      />
      </div>
      </div>
    </div>
  );
};

export const CalendarView = React.memo(CalendarViewComponent);

