import React, { useCallback, useImperativeHandle, useState } from 'react';
import { AlertTriangle, Clock, Flame, MapPin, Phone, User } from 'lucide-react';
import type { Reservation } from '../../types';
import { useReservationVisuals } from '../../contexts/ReservationVisualsContext';
import { formatDisplayTitle } from '../../utils/reservationVisuals';
import { InteractiveSpaceImage } from '../common/InteractiveSpaceImage';

export interface HoveredCardInfo {
  res: Reservation;
  rect: DOMRect;
  isConflict: boolean;
}

export interface DailyHoverPreviewHandle {
  show: (info: HoveredCardInfo) => void;
  hide: (reservationId?: string) => void;
  clear: () => void;
}

function getHoverPopupStyle(rect: DOMRect): React.CSSProperties {
  const popupWidth = 280;
  const popupEstimatedHeight = 315;
  const padding = 12;

  let left = rect.right + 10;
  if (left + popupWidth > window.innerWidth - padding) {
    left = rect.left - popupWidth - 10;
  }
  if (left < padding) {
    left = Math.max(padding, window.innerWidth - popupWidth - padding);
  }

  let top = rect.top - 6;
  if (top + popupEstimatedHeight > window.innerHeight - padding) {
    top = Math.max(padding, window.innerHeight - popupEstimatedHeight - padding);
  }
  if (top < padding) {
    top = padding;
  }

  return {
    position: 'fixed',
    left: `${left}px`,
    top: `${top}px`,
    width: `${popupWidth}px`,
    // Passive previews stay below modal windows and status notifications.
    zIndex: 50,
    pointerEvents: 'none',
  };
}

interface DailyHoverPreviewProps {
  disabled?: boolean;
}

/**
 * Isolated hover preview popup so pointer movement across timeline cards
 * never re-renders DailyUsageView or any timeline column.
 */
export const DailyHoverPreview = React.forwardRef<DailyHoverPreviewHandle, DailyHoverPreviewProps>(
  function DailyHoverPreview({ disabled = false }, ref) {
    const { getReservationTypeVisual } = useReservationVisuals();
    const [hoveredCardInfo, setHoveredCardInfo] = useState<HoveredCardInfo | null>(null);

    const show = useCallback((info: HoveredCardInfo) => {
      setHoveredCardInfo(info);
    }, []);

    const hide = useCallback((reservationId?: string) => {
      if (!reservationId) {
        setHoveredCardInfo(null);
        return;
      }
      setHoveredCardInfo((current) => (current?.res.id === reservationId ? null : current));
    }, []);

    const clear = useCallback(() => {
      setHoveredCardInfo(null);
    }, []);

    useImperativeHandle(ref, () => ({ show, hide, clear }), [show, hide, clear]);

    if (disabled || !hoveredCardInfo) return null;

    const hoverRes = hoveredCardInfo.res;
    const hoverVisual = getReservationTypeVisual(hoverRes);
    const hoverTitle = (hoverRes.descripcion && hoverRes.descripcion.trim()) ? hoverRes.descripcion.trim() : hoverRes.tipoActividad;
    const hoverDisplayTitle = formatDisplayTitle(hoverTitle);
    const isConflict = hoveredCardInfo.isConflict;

    return (
      <div
        style={getHoverPopupStyle(hoveredCardInfo.rect)}
        className="bg-white/95 backdrop-blur-md rounded-xl shadow-2xl border border-slate-300 overflow-hidden text-slate-800 animate-in fade-in zoom-in-95 duration-150 transition-all motion-reduce:animate-none motion-reduce:transition-none select-none ring-1 ring-black/10"
      >
        {/* Top category accent bar + compact room photograph */}
        <div className="relative">
          <div
            className="h-1 w-full"
            style={{ backgroundColor: hoverVisual.accent }}
          />
          <InteractiveSpaceImage
            spaceName={hoverRes.espacio}
            eager
            sheen={false}
            scrim="subtle"
            className="h-20 w-full border-b border-slate-200/80"
          >
            <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-white truncate drop-shadow-sm">
                <MapPin className="w-3 h-3 text-white/90 shrink-0" />
                <span className="truncate">{formatDisplayTitle(hoverRes.espacio)}</span>
              </span>
            </div>
          </InteractiveSpaceImage>
        </div>

        <div className="p-3">
        {/* Header: Time, Space & Status */}
        <div className="flex items-center justify-between gap-1.5 mb-2 pb-1.5 border-b border-slate-100">
          <div className="flex items-center space-x-1.5 font-mono text-xs font-bold text-slate-900 tabular-nums">
            <Clock className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span>{hoverRes.horaInicio} – {hoverRes.horaFin}</span>
          </div>
          <div className="flex items-center space-x-1">
            {isConflict && (
              <span className="text-[9px] bg-rose-600 text-white px-1.5 py-0.5 rounded font-black uppercase tracking-tight flex items-center gap-0.5">
                <AlertTriangle className="w-2.5 h-2.5" />
                <span>Topamiento</span>
              </span>
            )}
            {hoverRes.importante === 'Sí' && (
              <span className="text-[9px] bg-amber-100 text-amber-900 border border-amber-300 px-1.5 py-0.5 rounded font-bold flex items-center gap-0.5">
                <Flame className="w-2.5 h-2.5 text-amber-600" />
                <span>Importante</span>
              </span>
            )}
            {hoverRes.solicitudEliminacion && (
              <span className="text-[9px] bg-amber-500 text-white px-1.5 py-0.5 rounded font-bold uppercase tracking-tight">
                ⏳ En espera
              </span>
            )}
          </div>
        </div>

        {/* Activity Title */}
        <div className="mb-2">
          <h4 className="text-xs font-bold text-slate-900 leading-snug line-clamp-3">
            {hoverDisplayTitle}
          </h4>
        </div>

        {/* Details Box */}
        <div className="bg-slate-50/90 rounded-lg p-2 space-y-1.5 border border-slate-200/70 text-[11px]">
          {/* Tipo de Reserva */}
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-slate-600 font-medium">Tipo de reserva:</span>
            <span
              className="font-semibold px-2 py-0.5 rounded-full text-[10px] border text-slate-900"
              style={{ backgroundColor: hoverVisual.background, borderColor: hoverVisual.border }}
            >
              {formatDisplayTitle(hoverRes.tipoActividad || hoverVisual.label)}
            </span>
          </div>

          {/* Responsable */}
          <div className="flex items-start justify-between gap-2 pt-1 border-t border-slate-200/50">
            <span className="text-slate-600 font-medium shrink-0 flex items-center gap-1">
              <User className="w-3 h-3 text-slate-500" />
              <span>Responsable:</span>
            </span>
            <span className="font-bold text-slate-800 text-right truncate max-w-[150px]" title={formatDisplayTitle(hoverRes.responsable)}>
              {formatDisplayTitle(hoverRes.responsable || 'No especificado')}
            </span>
          </div>

          {/* Espacio */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 font-medium shrink-0 flex items-center gap-1">
              <MapPin className="w-3 h-3 text-slate-500" />
              <span>Espacio:</span>
            </span>
            <span className="font-semibold text-slate-700 text-right truncate max-w-[150px]">
              {formatDisplayTitle(hoverRes.espacio)}
            </span>
          </div>

          {/* Contact Phone if present */}
          {hoverRes.telefonoContacto && (
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/50">
              <span className="text-slate-600 font-medium shrink-0 flex items-center gap-1">
                <Phone className="w-3 h-3 text-slate-500" />
                <span>Teléfono:</span>
              </span>
              <span className="font-mono text-[10.5px] font-semibold text-slate-700">
                {hoverRes.telefonoContacto}
              </span>
            </div>
          )}
        </div>

        {/* Footer instruction */}
        <div className="mt-2 pt-1.5 border-t border-slate-100 text-[10px] text-slate-600 flex items-center justify-between">
          <span>💡 Clic para ver detalles completos</span>
        </div>
        </div>
      </div>
    );
  }
);
