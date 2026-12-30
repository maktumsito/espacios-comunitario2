import React from 'react';
import { Copy, Edit2, Eye, Flame, GripVertical, Hammer, Lock, RotateCcw, Trash2 } from 'lucide-react';
import type { Reservation, SpaceBlock, SpaceInfo } from '../../types';
import { normalizeSpaceName } from '../../data/spacesData';
import { timeToMinutes } from '../../utils/conflictDetector';
import { formatDisplayTitle } from '../../utils/reservationVisuals';
import { canReplaceOccurrence } from '../../utils/reservationReplacement';
import { intersectsViewport } from '../../hooks/useTimelineViewport';
import { isScheduleAfterHalfDayCutoff, type ChileanHalfDay } from '../../utils/holidayUtils';
import type { HoveredCardInfo } from './DailyHoverPreview';

export interface BookingInterval {
  s: number;
  e: number;
  isOvernight: boolean;
  isSecondDay: boolean;
}

export interface BookingGeometry {
  top: number;
  height: number;
  valid: boolean;
}

export interface DragTargetInfo {
  spaceName: string;
  startMinutes: number;
  endMinutes: number;
  startTime: string;
  endTime: string;
  overnight: boolean;
  hasConflict?: boolean;
  conflictDetails?: string;
  isBlocked?: boolean;
  blockReason?: string;
}

interface ReservationTypeVisualStyle {
  accent: string;
  background: string;
  border: string;
}

interface DailyTimelineColumnProps {
  space: SpaceInfo;
  columnWidth: number | undefined;
  dateStr: string;
  halfDayInfo?: ChileanHalfDay | null;
  hourSlots: number[];
  totalHours: number;
  hourHeight: number;
  startMinutes: number;
  totalMinutes: number;
  endHour: number;
  spaceBookings: Reservation[];
  layoutMap: Map<string, { colIndex: number; totalCols: number }>;
  geometry: Map<string, BookingGeometry>;
  intervalsById: Map<string, BookingInterval>;
  spaceBlocks: readonly SpaceBlock[];
  viewportStart: number;
  viewportEnd: number;
  dragTargetInfo: DragTargetInfo | null;
  draggedReservationId: string | null;
  focusedReservationId: string | null;
  movingReservationId: string | null;
  recentlyMovedReservationId?: string | null;
  conflictIdsToday: Set<string>;
  canDragReservation: boolean;
  pendingFocusRef: React.MutableRefObject<string | null>;
  onSetFocusedReservationId: React.Dispatch<React.SetStateAction<string | null>>;
  onScrollToTop: (top: number) => void;
  onFirstSlotShiftTab: (e: React.KeyboardEvent, spaceId: string) => void;
  onColumnDragOver: (e: React.DragEvent, spaceName: string) => void;
  onColumnDragLeave: (e: React.DragEvent, spaceName: string) => void;
  onColumnDrop: (e: React.DragEvent, spaceName: string) => void;
  onNewReservationWithSlot: (space: string, date: string, startTime: string, endTime: string) => void;
  onNavigateToMaintenance?: () => void;
  onSelectReservation: (reserva: Reservation) => void;
  onReplaceReservation?: (reserva: Reservation) => void;
  onDuplicateReservation?: (reserva: Reservation) => void;
  onEditReservation?: (reserva: Reservation) => void;
  onRequestDelete?: (reserva: Reservation) => void;
  onDeleteReservation?: (id: string, isSeries?: boolean, seriesId?: string) => void;
  onReservationDragStart: (e: React.DragEvent, res: Reservation) => void;
  onReservationDragEnd: () => void;
  onShowHover: (info: HoveredCardInfo) => void;
  onHideHover: (reservationId?: string) => void;
  getReservationTypeVisual: (res: Reservation) => ReservationTypeVisualStyle;
}

export const DailyTimelineColumn = React.memo(function DailyTimelineColumn({
  space,
  columnWidth,
  dateStr,
  halfDayInfo = null,
  hourSlots,
  totalHours,
  hourHeight,
  startMinutes,
  totalMinutes,
  endHour,
  spaceBookings,
  layoutMap,
  geometry,
  intervalsById,
  spaceBlocks,
  viewportStart,
  viewportEnd,
  dragTargetInfo,
  draggedReservationId,
  focusedReservationId,
  movingReservationId,
  recentlyMovedReservationId = null,
  conflictIdsToday,
  canDragReservation,
  pendingFocusRef,
  onSetFocusedReservationId,
  onScrollToTop,
  onFirstSlotShiftTab,
  onColumnDragOver,
  onColumnDragLeave,
  onColumnDrop,
  onNewReservationWithSlot,
  onNavigateToMaintenance,
  onSelectReservation,
  onReplaceReservation,
  onDuplicateReservation,
  onEditReservation,
  onRequestDelete,
  onDeleteReservation,
  onReservationDragStart,
  onReservationDragEnd,
  onShowHover,
  onHideHover,
  getReservationTypeVisual,
}: DailyTimelineColumnProps) {
  const isSpecial = space.name === 'SALA 4';
  const isDragTarget = dragTargetInfo !== null;
  const normalizedColumnSpace = normalizeSpaceName(space.name);

  return (
    <div
      style={{ minWidth: columnWidth, containerType: 'inline-size' }}
      data-drop-space={space.name}
      data-calendar-space={space.name}
      data-calendar-date={dateStr}
      onDragOver={(e) => onColumnDragOver(e, space.name)}
      onDragLeave={(e) => onColumnDragLeave(e, space.name)}
      onDrop={(e) => onColumnDrop(e, space.name)}
      className={`flex-1 border-r border-slate-200/80 relative transition-colors group/col ${
        isDragTarget
          ? 'bg-blue-50/40 ring-2 ring-blue-400/80 ring-inset'
          : isSpecial
          ? 'bg-[#fffaf5]/40'
          : 'bg-transparent'
      }`}
    >
      {/* Clickable hourly slots for quick booking creation */}
      {hourSlots.slice(0, -1).map((h, i) => {
        const topPx = i * hourHeight;
        const isEarlySlot = h <= 8;
        const startH = isEarlySlot ? '08:30' : `${String(h).padStart(2, '0')}:00`;
        const endH = isEarlySlot ? '09:30' : `${String(h + 1).padStart(2, '0')}:00`;
        const isHalfDayBlockedSlot = Boolean(
          halfDayInfo && isScheduleAfterHalfDayCutoff(startH, endH, false, halfDayInfo.cutoffMinutes)
        );

        return (
          <button
            type="button"
            key={h}
            data-calendar-date={dateStr}
            data-calendar-space={space.name}
            data-calendar-start={startH}
            data-calendar-end={endH}
            style={{ top: `${topPx}px`, height: `${hourHeight}px` }}
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return;
              if (!event.shiftKey && i === totalHours - 1) {
                const next = spaceBookings[0];
                if (next) {
                  event.preventDefault();
                  pendingFocusRef.current = next.id;
                  onSetFocusedReservationId(next.id);
                  const box = geometry.get(next.id);
                  if (box) onScrollToTop(Math.max(0, box.top - 10));
                }
              } else if (event.shiftKey && i === 0) {
                onFirstSlotShiftTab(event, space.id);
              }
            }}
            onClick={() => onNewReservationWithSlot(space.name, dateStr, startH, endH)}
            aria-label={
              isHalfDayBlockedSlot && halfDayInfo
                ? `Horario bloqueado por media jornada en ${space.name} a las ${startH} (requiere autorización)`
                : isEarlySlot
                ? `Reservar ${space.name} desde las 08:30`
                : `Reservar ${space.name} a las ${startH}`
            }
            className={`absolute inset-x-0 w-full text-left bg-transparent border-0 cursor-pointer transition-colors motion-reduce:transition-none z-5 flex items-center justify-center group/cell p-0 ${
              isHalfDayBlockedSlot ? 'hover:bg-amber-100/45' : 'hover:bg-blue-50/30'
            }`}
            title={
              isHalfDayBlockedSlot && halfDayInfo
                ? `Horario bloqueado por media jornada desde las ${halfDayInfo.cutoffTime}. Selecciona el horario para consultar la autorización.`
                : isEarlySlot
                ? `Haga clic para reservar en ${space.name} desde las 08:30 (ingreso manual si requiere antes)`
                : `Haga clic para reservar en ${space.name} a las ${startH}`
            }
          >
            {isHalfDayBlockedSlot ? (
              <span className="opacity-0 group-hover/cell:opacity-100 group-focus-within/cell:opacity-100 focus-visible:opacity-100 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-900 bg-amber-50/95 border border-amber-300/90 px-1.5 py-0.5 rounded shadow-2xs transition motion-reduce:transition-none pointer-events-none">
                <Lock className="w-2.5 h-2.5 text-amber-700 shrink-0" aria-hidden="true" />
                <span>Autorización</span>
              </span>
            ) : (
              <span className="opacity-0 group-hover/cell:opacity-100 group-focus-within/cell:opacity-100 focus-visible:opacity-100 text-[10px] font-semibold text-blue-700 bg-white/90 px-1.5 py-0.5 rounded shadow-2xs transition motion-reduce:transition-none pointer-events-none">
                + Reservar
              </span>
            )}
          </button>
        );
      })}

      {/* ACTIVE MAINTENANCE / SPACE BLOCKS OVERLAY */}
      {spaceBlocks.map((block) => {
        const bStartMin = block.todoElDia ? startMinutes : timeToMinutes(block.horaInicio || '08:00');
        const bEndMin = block.todoElDia ? startMinutes + totalMinutes : timeToMinutes(block.horaFin || '22:30');
        const clampStart = Math.max(bStartMin, startMinutes);
        const clampEnd = Math.min(bEndMin, startMinutes + totalMinutes);
        if (clampEnd <= clampStart) return null;

        const blockTop = ((clampStart - startMinutes) / 60) * hourHeight;
        const blockHeight = Math.max(34, ((clampEnd - clampStart) / 60) * hourHeight);

        if (!intersectsViewport(blockTop, blockHeight, viewportStart, viewportEnd)) return null;
        return (
          <div
            key={block.id}
            style={{ top: `${blockTop}px`, height: `${blockHeight}px` }}
            onClick={(e) => {
              e.stopPropagation();
              if (onNavigateToMaintenance) onNavigateToMaintenance();
            }}
            className="absolute left-0.5 right-0.5 z-15 rounded-xl bg-amber-100/90 border-2 border-dashed border-amber-500/80 p-2 overflow-hidden shadow-xs cursor-pointer hover:bg-amber-200/90 transition flex flex-col justify-between"
            title={`🚧 ${block.motivo}: ${block.descripcion} (${block.todoElDia ? 'Todo el día' : `${block.horaInicio} - ${block.horaFin}`})`}
          >
            <div className="flex items-center space-x-1 text-amber-900 font-extrabold text-[10px]">
              <Hammer className="w-3 h-3 text-amber-700 shrink-0" />
              <span className="uppercase tracking-tight truncate">{block.motivo}</span>
            </div>
            <p className="text-[9.5px] text-amber-800 font-medium line-clamp-2 leading-tight">
              {block.descripcion}
            </p>
            <div className="text-[9px] font-mono text-amber-700 font-bold">
              {block.todoElDia ? 'Jornada Completa' : `${block.horaInicio} - ${block.horaFin}`}
            </div>
          </div>
        );
      })}

      {/* GHOST PREVIEW DROP TARGET INDICATOR */}
      {isDragTarget && dragTargetInfo && (
        <div
          style={{
            top: `${((Math.max(startMinutes, dragTargetInfo.startMinutes) - startMinutes) / 60) * hourHeight}px`,
            height: `${Math.max(24, ((Math.min(endHour * 60, dragTargetInfo.endMinutes) - Math.max(startMinutes, dragTargetInfo.startMinutes)) / 60) * hourHeight)}px`,
          }}
          className={`absolute left-1 right-1 rounded-xl border-2 border-dashed z-30 pointer-events-none flex flex-col items-center justify-center p-1.5 shadow-lg transition-colors ${
            dragTargetInfo.isBlocked
              ? 'bg-amber-500/25 border-amber-600 text-amber-950 ring-2 ring-amber-400/40'
              : dragTargetInfo.hasConflict
              ? 'bg-rose-500/25 border-rose-600 text-rose-950 ring-2 ring-rose-400/40'
              : 'bg-blue-500/20 border-blue-600 text-blue-900 ring-2 ring-blue-400/30'
          }`}
        >
          <div className="flex items-center space-x-1">
            <span className="text-[10px] font-extrabold bg-white/95 px-2 py-0.5 rounded shadow-xs">
              📍 {dragTargetInfo.startTime} – {dragTargetInfo.endTime}
            </span>
          </div>
          {dragTargetInfo.isBlocked ? (
            <span className="text-[9px] font-bold text-amber-950 bg-amber-100/90 px-1.5 py-0.2 rounded mt-0.5 truncate max-w-[95%]">
              🚧 {dragTargetInfo.blockReason || 'Espacio en mantención'}
            </span>
          ) : dragTargetInfo.hasConflict ? (
            <span className="text-[9px] font-bold text-rose-950 bg-rose-100/90 px-1.5 py-0.2 rounded mt-0.5 truncate max-w-[95%]">
              ⚠️ Topamiento con {dragTargetInfo.conflictDetails}
            </span>
          ) : (
            <span className="text-[9px] font-bold text-blue-900 mt-0.5">
              ✓ Disponible en {space.name} (Soltar para reasignar)
            </span>
          )}
        </div>
      )}

      {/* FLOATING EVENT CARDS (Pastel blocks with full collision prevention) */}
      {spaceBookings.map((res, bookingIndex) => {
        const box = geometry.get(res.id);
        if (
          !box ||
          !box.valid ||
          (!intersectsViewport(box.top, box.height, viewportStart, viewportEnd) &&
            draggedReservationId !== res.id &&
            focusedReservationId !== res.id)
        ) {
          return null;
        }
        const interval = intervalsById.get(res.id);
        if (!interval) return null;

        const clampStart = Math.max(interval.s, startMinutes);
        const clampEnd = Math.min(interval.e, startMinutes + totalMinutes);
        if (clampEnd <= clampStart) return null;

        const topPosition = ((clampStart - startMinutes) / 60) * hourHeight;
        const cardHeight = Math.max(34, ((clampEnd - clampStart) / 60) * hourHeight);

        const isConflict = conflictIdsToday.has(res.id);
        const isBeingDragged = draggedReservationId === res.id;

        const layout = layoutMap.get(res.id) || { colIndex: 0, totalCols: 1 };
        const isOverlapping = layout.totalCols > 1;
        const isNarrowCard = layout.totalCols > 1;
        const isRecentlyMoved = recentlyMovedReservationId === res.id;

        const colWidthPercent = 100 / layout.totalCols;
        const cardLeftStyle = isOverlapping ? `calc(${layout.colIndex * colWidthPercent}% + 2px)` : '3px';
        const cardWidthStyle = isOverlapping ? `calc(${colWidthPercent}% - 4px)` : 'calc(100% - 6px)';

        const styling = isConflict
          ? {
              bg: 'bg-rose-50',
              border: 'border-rose-400 ring-2 ring-rose-300',
              shadow: 'shadow-[0_3px_0_rgba(244,63,94,0.6),0_4px_6px_rgba(0,0,0,0.08)]',
              accent: '#e11d48',
              background: '#fff1f2',
              borderColor: '#fb7185',
            }
          : (() => {
              const visual = getReservationTypeVisual(res);
              return {
                bg: '',
                border: '',
                background: visual.background,
                borderColor: visual.border,
                shadow: 'shadow-xs',
                accent: visual.accent,
              };
            })();

        const isVeryShort = cardHeight < 44;
        const isShort = cardHeight >= 44 && cardHeight < 68;
        const isMedium = cardHeight >= 68 && cardHeight < 110;

        const mainTitle = res.descripcion && res.descripcion.trim() ? res.descripcion.trim() : res.tipoActividad;
        const displayTitle = formatDisplayTitle(mainTitle);
        const displayTipo = formatDisplayTitle(res.tipoActividad);
        const displayResponsable = formatDisplayTitle(res.responsable);
        const isSharedSpace = normalizeSpaceName(res.espacio) !== normalizedColumnSpace;
        const displayEspacio = isSharedSpace ? formatDisplayTitle(res.espacio) : '';
        const hasDistinctSubcategory = Boolean(
          res.descripcion &&
            res.descripcion.trim() &&
            res.tipoActividad &&
            res.tipoActividad.trim().toLowerCase() !== res.descripcion.trim().toLowerCase()
        );

        const paddingClass = isVeryShort
          ? 'py-0.5 px-1'
          : isShort
          ? 'p-1.5'
          : isMedium
          ? 'p-1.5 sm:p-2'
          : 'p-2 sm:p-2.5';
        const showSecondaryCluster =
          !(isVeryShort && layout.totalCols >= 3) &&
          ((onReplaceReservation && canReplaceOccurrence(res)) ||
            Boolean(onDuplicateReservation) ||
            Boolean(onRequestDelete) ||
            Boolean(onDeleteReservation));

        return (
          <div
            key={res.id}
            data-reservation-id={res.id}
            data-short={isVeryShort || undefined}
            ref={(node) => {
              const rawPending = pendingFocusRef.current;
              if (node && (rawPending === res.id || rawPending === `end:${res.id}`)) {
                const focusLast = rawPending === `end:${res.id}`;
                pendingFocusRef.current = null;
                const focusables = Array.from(
                  node.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
                );
                const target = focusLast
                  ? (focusables[focusables.length - 1] ?? node)
                  : (node.querySelector<HTMLElement>('[data-card-primary-trigger]') ?? focusables[0] ?? node);
                target.focus({ preventScroll: true });
              }
            }}
            onFocus={() => onSetFocusedReservationId(res.id)}
            onBlur={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              onSetFocusedReservationId((current) => (current === res.id ? null : current));
            }}
            tabIndex={-1}
            draggable={canDragReservation && !movingReservationId}
            aria-busy={movingReservationId === res.id}
            onDragStart={(e) => onReservationDragStart(e, res)}
            onDragEnd={onReservationDragEnd}
            onClick={(e) => {
              e.stopPropagation();
              onSelectReservation(res);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                const focusableButtons = Array.from(
                  e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
                );
                const firstBtn = focusableButtons[0];
                const lastBtn = focusableButtons[focusableButtons.length - 1];
                const leavingForward = !e.shiftKey && (e.target === e.currentTarget || !lastBtn || e.target === lastBtn);
                const leavingBackward = e.shiftKey && (e.target === e.currentTarget || !firstBtn || e.target === firstBtn);
                if (leavingForward || leavingBackward) {
                  const next = spaceBookings[bookingIndex + (e.shiftKey ? -1 : 1)];
                  if (next) {
                    e.preventDefault();
                    if (focusedReservationId === next.id) {
                      const mountedCard = e.currentTarget.parentElement?.querySelector<HTMLElement>(
                        `[data-reservation-id="${next.id}"]`
                      );
                      if (mountedCard) {
                        const nextButtons = Array.from(
                          mountedCard.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
                        );
                        const target = e.shiftKey
                          ? (nextButtons[nextButtons.length - 1] ?? mountedCard)
                          : (mountedCard.querySelector<HTMLElement>('[data-card-primary-trigger]') ?? nextButtons[0] ?? mountedCard);
                        target.focus({ preventScroll: true });
                      }
                    } else {
                      pendingFocusRef.current = e.shiftKey ? `end:${next.id}` : next.id;
                      onSetFocusedReservationId(next.id);
                    }
                    const nextBox = geometry.get(next.id);
                    if (nextBox) onScrollToTop(Math.max(0, nextBox.top - 10));
                  }
                }
              }
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                e.stopPropagation();
                onSelectReservation(res);
              }
            }}
            style={{
              top: `${topPosition + 1}px`,
              height: `${cardHeight - 2}px`,
              left: cardLeftStyle,
              width: cardWidthStyle,
              backgroundColor: styling.background,
              borderColor: styling.borderColor,
              borderLeftColor: styling.accent,
              borderLeftWidth: '3.5px',
            }}
            onMouseEnter={(e) => {
              if (isBeingDragged || draggedReservationId) return;
              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              onShowHover({ res, rect, isConflict });
            }}
            onMouseLeave={() => {
              onHideHover(res.id);
            }}
            onContextMenu={() => {
              onHideHover(res.id);
            }}
            className={`timeline-booking absolute rounded-md ${paddingClass} ${styling.bg} border ${styling.border} ${styling.shadow} cursor-grab active:cursor-grabbing hover:z-30 hover:ring-2 hover:ring-blue-400/80 transition-[box-shadow,border-color,opacity,transform] motion-reduce:transition-none flex flex-col justify-between overflow-hidden select-none z-10 group/card focus:ring-2 focus:ring-blue-500 focus:outline-none focus-within:z-40 ${
              isBeingDragged ? 'opacity-30 scale-95 ring-2 ring-blue-500' : 'fx-booking-lift'
            } ${isOverlapping ? 'ring-1 ring-rose-400/50' : ''} ${isRecentlyMoved ? 'ring-2 ring-emerald-500 ring-offset-1' : ''}`}
            title={`${isConflict || isOverlapping ? '⚠️ ¡TOPAMIENTO / RESERVAS PARALELAS!\n' : ''}${res.horaInicio} - ${res.horaFin}\nActividad: ${displayTitle}${hasDistinctSubcategory ? `\nTipo: ${displayTipo}` : ''}\nResponsable: ${displayResponsable}${res.telefonoContacto ? `\nTel: ${res.telefonoContacto}` : ''}\n\n👉 ¡Arrastra esta tarjeta a cualquier espacio u horario para moverla!\n(Haz clic para ver detalles)`}
          >
            {/* Main Content Area */}
            <div className="flex-1 min-h-0 flex items-start justify-between gap-1 overflow-hidden">
              <button
                type="button"
                data-card-primary-trigger
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectReservation(res);
                }}
                aria-label={`Ver detalles: ${displayTitle}, ${res.horaInicio} a ${res.horaFin}, responsable ${displayResponsable}`}
                className="min-w-0 flex-1 h-full text-left flex flex-col justify-start overflow-hidden bg-transparent border-0 p-0 cursor-pointer rounded-xs focus-visible:outline-2 focus-visible:outline-blue-700"
              >
                {/* Header row: Time Badge & Status Badges */}
                <div className={`flex items-center space-x-1 min-w-0 w-full min-h-[13px] ${isVeryShort ? '' : 'mb-0.5'}`}>
                  <GripVertical className="timeline-card-grip w-2.5 h-2.5 text-slate-500 shrink-0 opacity-50 group-hover/card:opacity-100 transition motion-reduce:transition-none" />
                  <span
                    data-reservation-time
                    aria-label={`${res.horaInicio} a ${res.horaFin}`}
                    className="font-mono tabular-nums font-bold text-[10px] leading-3 whitespace-nowrap text-slate-800 bg-white/95 px-0.5 rounded border border-black/10 shrink-0 select-none"
                  >
                    {isOverlapping && layout.totalCols >= 2 ? res.horaInicio : `${res.horaInicio}–${res.horaFin}`}
                  </span>

                  {res.solicitudEliminacion && (
                    <span
                      title="Solicitud de eliminación en espera de autorización"
                      className="text-[7.5px] bg-amber-700 text-white px-1 py-0.2 rounded font-bold uppercase tracking-tight shrink-0 flex items-center gap-0.5"
                    >
                      <span>⏳</span>
                    </span>
                  )}
                  {res.importante === 'Sí' && <Flame className="w-2.5 h-2.5 text-amber-600 shrink-0 ml-0.5" />}
                  {res.reemplazaReservaId && (
                    <span
                      title="Reemplazo por el día"
                      className="text-[7.5px] bg-amber-700 text-white px-1 py-0.2 rounded font-bold uppercase tracking-tight shrink-0"
                    >
                      🔄 Reemplazo
                    </span>
                  )}
                  {isSharedSpace && (
                    <span
                      title={`Reserva compartida en múltiples espacios: ${displayEspacio}`}
                      className="text-[7.5px] bg-indigo-700 text-white px-1 py-0.2 rounded font-bold normal-case tracking-tight shrink-0 truncate max-w-[80px]"
                    >
                      {displayEspacio}
                    </span>
                  )}
                </div>

                {/* Adaptive Text Layout based on Card Height (clean title-only face) */}
                {isVeryShort ? (
                  <div className="flex flex-col justify-center min-w-0 w-full overflow-hidden leading-[13px]">
                    <div className="text-xs font-semibold text-slate-900 truncate leading-[13px]" title={displayTitle}>
                      {displayTitle}
                    </div>
                  </div>
                ) : isShort ? (
                  <div className="flex-1 min-h-0 w-full flex flex-col justify-center overflow-hidden">
                    <div className="text-sm font-semibold text-slate-900 leading-tight line-clamp-2 break-words" title={displayTitle}>
                      {displayTitle}
                    </div>
                  </div>
                ) : isMedium ? (
                  <div className="flex-1 min-h-0 w-full flex flex-col justify-start overflow-hidden">
                    <div className="text-sm font-semibold text-slate-900 leading-tight line-clamp-3 sm:line-clamp-4 break-words" title={displayTitle}>
                      {displayTitle}
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 w-full flex flex-col justify-start overflow-hidden">
                    <div className="text-sm font-semibold text-slate-900 leading-snug line-clamp-5 sm:line-clamp-6 break-words" title={displayTitle}>
                      {displayTitle}
                    </div>
                  </div>
                )}
              </button>

              {/* Single Always-Visible Primary Card Action Button in top row */}
              <div className="flex items-center shrink-0 z-10">
                {onEditReservation ? (
                  <button
                    type="button"
                    aria-label={`Editar reserva ${displayTitle}`}
                    title="Editar reserva"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEditReservation(res);
                    }}
                    className={`inline-flex items-center gap-0.5 rounded bg-white/95 hover:bg-blue-50 text-blue-700 border border-[var(--border-control)] text-[10px] font-bold transition motion-reduce:transition-none cursor-pointer shrink-0 shadow-2xs ${
                      isVeryShort ? 'px-1 py-0' : 'px-1.5 py-0.5'
                    }`}
                  >
                    <Edit2 className="w-3 h-3 shrink-0" />
                    <span className={isNarrowCard ? 'sr-only' : 'hidden @[140px]:inline'}>Editar</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={`Ver detalle de ${displayTitle}`}
                    title="Ver detalle"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectReservation(res);
                    }}
                    className={`inline-flex items-center gap-0.5 rounded bg-white/95 hover:bg-slate-100 text-slate-700 border border-[var(--border-control)] text-[10px] font-bold transition motion-reduce:transition-none cursor-pointer shrink-0 shadow-2xs ${
                      isVeryShort ? 'px-1 py-0' : 'px-1.5 py-0.5'
                    }`}
                  >
                    <Eye className="w-3 h-3 shrink-0" />
                    <span className={isNarrowCard ? 'sr-only' : 'hidden @[140px]:inline'}>Ver detalle</span>
                  </button>
                )}
              </div>
            </div>

            {/* Floating Secondary Actions Cluster (bottom-right overlay so narrow lanes are never crushed) */}
            {showSecondaryCluster && (
              <div
                className={`absolute right-1 bottom-1 z-20 ${
                  focusedReservationId === res.id ? 'flex' : 'hidden'
                } group-hover/card:flex group-focus-within/card:flex items-center space-x-0.5 bg-white/95 p-0.5 rounded shadow-sm border border-[var(--border-control)]`}
              >
                {onReplaceReservation && canReplaceOccurrence(res) && (
                  <button
                    type="button"
                    aria-label={`Reemplazar solo este día: ${displayTitle}`}
                    title="Reemplazar solo este día"
                    onClick={(e) => {
                      e.stopPropagation();
                      onReplaceReservation(res);
                    }}
                    className="p-0.5 rounded hover:bg-amber-700 hover:text-white text-amber-800 transition motion-reduce:transition-none cursor-pointer"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                  </button>
                )}
                {onDuplicateReservation && (
                  <button
                    type="button"
                    aria-label={`Duplicar reserva ${displayTitle}`}
                    title="Duplicar reserva"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDuplicateReservation(res);
                    }}
                    className="p-0.5 rounded hover:bg-indigo-700 hover:text-white text-indigo-700 transition motion-reduce:transition-none cursor-pointer"
                  >
                    <Copy className="w-2.5 h-2.5" />
                  </button>
                )}
                {(onRequestDelete || onDeleteReservation) && (
                  <button
                    type="button"
                    aria-label="Eliminar reserva"
                    title={
                      res.actividadRecurrente === 'Sí' || res.recurrenteId || res.serieRecurrente
                        ? 'Eliminar reserva (opciones de serie)'
                        : 'Eliminar reserva'
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      if (onRequestDelete) {
                        onRequestDelete(res);
                      } else if (onDeleteReservation) {
                        onDeleteReservation(res.id, false);
                      }
                    }}
                    className="p-0.5 rounded hover:bg-rose-700 hover:text-white text-rose-700 transition motion-reduce:transition-none cursor-pointer"
                  >
                    <Trash2 className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});
