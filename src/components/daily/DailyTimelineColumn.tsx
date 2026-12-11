import React from 'react';
import { Copy, Edit2, Flame, GripVertical, Hammer, RotateCcw, Trash2 } from 'lucide-react';
import type { Reservation, SpaceBlock, SpaceInfo } from '../../types';
import { normalizeSpaceName } from '../../data/spacesData';
import { timeToMinutes } from '../../utils/conflictDetector';
import { formatDisplayTitle } from '../../utils/reservationVisuals';
import { canReplaceOccurrence } from '../../utils/reservationReplacement';
import { intersectsViewport } from '../../hooks/useTimelineViewport';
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
            aria-label={isEarlySlot ? `Reservar ${space.name} desde las 08:30` : `Reservar ${space.name} a las ${startH}`}
            className="absolute inset-x-0 w-full text-left bg-transparent border-0 cursor-pointer hover:bg-blue-50/30 transition-colors z-5 flex items-center justify-center group/cell p-0"
            title={
              isEarlySlot
                ? `Haga clic para reservar en ${space.name} desde las 08:30 (ingreso manual si requiere antes)`
                : `Haga clic para reservar en ${space.name} a las ${startH}`
            }
          >
            <span className="opacity-0 group-hover/cell:opacity-100 text-[10px] font-semibold text-blue-600 bg-white/80 px-1.5 py-0.5 rounded shadow-2xs transition pointer-events-none">
              + Reservar
            </span>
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
          ? 'p-1 px-1.5'
          : isShort
          ? 'p-1.5'
          : isMedium
          ? 'p-1.5 sm:p-2'
          : 'p-2 sm:p-2.5';

        return (
          <div
            key={res.id}
            data-reservation-id={res.id}
            data-short={isVeryShort || undefined}
            ref={(node) => {
              if (node && pendingFocusRef.current === res.id) {
                pendingFocusRef.current = null;
                node.focus({ preventScroll: true });
              }
            }}
            onFocus={() => onSetFocusedReservationId(res.id)}
            onBlur={() => onSetFocusedReservationId((current) => (current === res.id ? null : current))}
            role="button"
            tabIndex={0}
            aria-label={`Reserva de ${displayTipo}, ${res.horaInicio} a ${res.horaFin}, responsable ${displayResponsable}. Presiona Enter o Espacio para ver detalles.`}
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
                const next = spaceBookings[bookingIndex + (e.shiftKey ? -1 : 1)];
                if (next) {
                  e.preventDefault();
                  pendingFocusRef.current = next.id;
                  onSetFocusedReservationId(next.id);
                  const nextBox = geometry.get(next.id);
                  if (nextBox) onScrollToTop(Math.max(0, nextBox.top - 10));
                }
              }
              if (e.key === 'Enter' || e.key === ' ') {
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
            className={`timeline-booking absolute rounded-md ${paddingClass} ${styling.bg} border ${styling.border} ${styling.shadow} cursor-grab active:cursor-grabbing hover:z-30 hover:ring-2 hover:ring-blue-400/80 transition-[box-shadow,border-color,opacity] flex flex-col justify-between overflow-hidden select-none z-10 group/card focus:ring-2 focus:ring-blue-500 focus:outline-none focus:z-40 ${
              isBeingDragged ? 'opacity-30 scale-95 ring-2 ring-blue-500' : ''
            } ${isOverlapping ? 'ring-1 ring-rose-400/50' : ''}`}
            title={`${isConflict || isOverlapping ? '⚠️ ¡TOPAMIENTO / RESERVAS PARALELAS!\n' : ''}${res.horaInicio} - ${res.horaFin}\nActividad: ${displayTitle}${hasDistinctSubcategory ? `\nTipo: ${displayTipo}` : ''}\nResponsable: ${displayResponsable}${res.telefonoContacto ? `\nTel: ${res.telefonoContacto}` : ''}\n\n👉 ¡Arrastra esta tarjeta a cualquier espacio u horario para moverla!\n(Haz clic para ver detalles)`}
          >
            {/* Main Content Area */}
            <div className="flex-1 min-h-0 flex flex-col justify-start overflow-hidden">
              {/* Header row: Time Badge, Status Badges & Quick Action Icons */}
              <div className={`relative flex items-center justify-between min-h-[13px] gap-1 ${isVeryShort ? '' : 'mb-0.5'}`}>
                <div className="flex items-center space-x-1 min-w-0">
                  <GripVertical className="timeline-card-grip w-2.5 h-2.5 text-slate-400 shrink-0 opacity-40 group-hover/card:opacity-100 transition" />
                  <span
                    data-reservation-time
                    aria-label={`${res.horaInicio} a ${res.horaFin}`}
                    className="font-mono tabular-nums font-bold text-[10px] leading-3 whitespace-nowrap text-slate-700 bg-white/95 px-0.5 rounded border border-black/5 shrink-0 select-none"
                  >
                    {isOverlapping && layout.totalCols >= 2 ? res.horaInicio : `${res.horaInicio}–${res.horaFin}`}
                  </span>

                  {res.solicitudEliminacion && (
                    <span
                      title="Solicitud de eliminación en espera de autorización"
                      className="text-[7.5px] bg-amber-500 text-white px-1 py-0.2 rounded font-bold uppercase tracking-tight shrink-0 flex items-center gap-0.5"
                    >
                      <span>⏳</span>
                    </span>
                  )}
                  {res.importante === 'Sí' && <Flame className="w-2.5 h-2.5 text-amber-600 shrink-0 ml-0.5" />}
                  {res.reemplazaReservaId && (
                    <span
                      title="Reemplazo por el día"
                      className="text-[7.5px] bg-amber-600 text-white px-1 py-0.2 rounded font-bold uppercase tracking-tight shrink-0"
                    >
                      🔄 Reemplazo
                    </span>
                  )}
                  {isSharedSpace && (
                    <span
                      title={`Reserva compartida en múltiples espacios: ${displayEspacio}`}
                      className="text-[7.5px] bg-indigo-600/90 text-white px-1 py-0.2 rounded font-bold normal-case tracking-tight shrink-0 truncate max-w-[80px]"
                    >
                      {displayEspacio}
                    </span>
                  )}
                </div>

                {/* Quick edit/duplicate/delete icons on hover */}
                <div className="absolute right-0 top-0 hidden group-hover/card:flex group-focus-within/card:flex items-center space-x-0.5 shrink-0 bg-white/95 p-0.5 rounded shadow-2xs">
                  {onReplaceReservation && canReplaceOccurrence(res) && (
                    <button
                      type="button"
                      title="Reemplazar solo este día"
                      onClick={(e) => {
                        e.stopPropagation();
                        onReplaceReservation(res);
                      }}
                      className="p-0.5 rounded hover:bg-amber-600 hover:text-white text-amber-700 transition"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                    </button>
                  )}
                  {onDuplicateReservation && (
                    <button
                      type="button"
                      title="Duplicar reserva"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDuplicateReservation(res);
                      }}
                      className="p-0.5 rounded hover:bg-indigo-600 hover:text-white text-indigo-600 transition"
                    >
                      <Copy className="w-2.5 h-2.5" />
                    </button>
                  )}
                  {onEditReservation && (
                    <button
                      type="button"
                      title="Editar reserva"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditReservation(res);
                      }}
                      className="p-0.5 rounded hover:bg-slate-900/10 text-slate-700 transition"
                    >
                      <Edit2 className="w-2.5 h-2.5" />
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
                      className="p-0.5 rounded hover:bg-rose-600 hover:text-white text-rose-600 transition"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Adaptive Text Layout based on Card Height (clean title-only face) */}
              {isVeryShort ? (
                <div className="flex flex-col justify-center min-w-0 overflow-hidden leading-tight">
                  <div className="text-xs font-semibold text-slate-900 truncate leading-3" title={displayTitle}>
                    {displayTitle}
                  </div>
                </div>
              ) : isShort ? (
                <div className="flex-1 min-h-0 flex flex-col justify-center overflow-hidden">
                  <div className="text-sm font-semibold text-slate-900 leading-tight line-clamp-2 break-words" title={displayTitle}>
                    {displayTitle}
                  </div>
                </div>
              ) : isMedium ? (
                <div className="flex-1 min-h-0 flex flex-col justify-start overflow-hidden">
                  <div className="text-sm font-semibold text-slate-900 leading-tight line-clamp-3 sm:line-clamp-4 break-words" title={displayTitle}>
                    {displayTitle}
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col justify-start overflow-hidden">
                  <div className="text-sm font-semibold text-slate-900 leading-snug line-clamp-5 sm:line-clamp-6 break-words" title={displayTitle}>
                    {displayTitle}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
});
