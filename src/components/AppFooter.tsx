import React, { useMemo } from 'react';
import { format } from 'date-fns';
import { RefreshCw } from 'lucide-react';

interface AgendaFooterSummary {
  activitiesCount: number;
  spacesCount: number;
}

interface AppFooterProps {
  lastSyncTime: number | null;
  isSyncing?: boolean;
  isFirebaseConnected?: boolean;
  totalReservations?: number;
  onManualSync?: () => void;
  agendaSummary?: AgendaFooterSummary;
}

const CATEGORY_SWATCHES = [
  { label: 'Taller Municipal', bg: 'bg-[#dbeafe]', border: 'border-[#bfdbfe]' },
  { label: 'Taller JJV', bg: 'bg-[#fef3c7]', border: 'border-[#fde047]' },
  { label: 'Taller CCD / Deportes', bg: 'bg-[#dcfce7]', border: 'border-[#bbf7d0]' },
  { label: 'Préstamo / CAM', bg: 'bg-[#d1fae5]', border: 'border-[#a7f3d0]' },
  { label: 'Ensayo / Danza', bg: 'bg-[#ffedd5]', border: 'border-[#fed7aa]' },
] as const;

export const AppFooter: React.FC<AppFooterProps> = ({
  lastSyncTime,
  isSyncing = false,
  onManualSync,
  agendaSummary,
}) => {
  const formattedLastSync = useMemo(() => {
    if (!lastSyncTime) return '';
    try {
      return format(new Date(lastSyncTime), 'dd/MM/yyyy HH:mm');
    } catch {
      return '';
    }
  }, [lastSyncTime]);

  return (
    <footer
      id="app-footer"
      className="no-print mt-auto border-t border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs text-slate-600 sm:px-4"
      role="contentinfo"
    >
      <div className="mx-auto flex w-full max-w-none flex-wrap items-center justify-between gap-x-3 gap-y-1 leading-tight">
        {/* Left: Categories legend + day summary when viewing daily schedule */}
        {agendaSummary ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
            <span className="font-semibold text-slate-700 whitespace-nowrap">Categorías:</span>
            {CATEGORY_SWATCHES.map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1 whitespace-nowrap text-slate-600">
                <span className={`h-2.5 w-2.5 rounded-xs border ${item.bg} ${item.border} shrink-0`} aria-hidden="true" />
                <span>{item.label}</span>
              </span>
            ))}
            <span className="hidden sm:inline text-slate-300 select-none" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums whitespace-nowrap text-slate-700">
              Total: <strong>{agendaSummary.activitiesCount}</strong> {agendaSummary.activitiesCount === 1 ? 'actividad' : 'actividades'} en <strong>{agendaSummary.spacesCount}</strong> {agendaSummary.spacesCount === 1 ? 'espacio' : 'espacios'}
            </span>
          </div>
        ) : (
          <span className="text-slate-600 font-medium whitespace-nowrap">
            Centro Comunitario Diaguitas
          </span>
        )}

        {/* Right: Last update time, manual refresh button, and Privacy link */}
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 sm:ml-auto">
          {formattedLastSync && (
            <p id="footer-last-sync-container" className="whitespace-nowrap text-slate-600">
              Actualizado:{' '}
              <span id="footer-last-sync-value" className="font-mono tabular-nums text-slate-700">
                {formattedLastSync}
              </span>
            </p>
          )}
          {onManualSync && (
            <>
              {formattedLastSync && <span className="text-slate-300 select-none" aria-hidden="true">·</span>}
              <button
                id="btn-footer-manual-sync"
                type="button"
                onClick={onManualSync}
                disabled={isSyncing}
                aria-label="Actualizar agenda"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-slate-700 hover:bg-slate-100 hover:text-blue-700 whitespace-nowrap transition-colors motion-reduce:transition-none disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isSyncing ? 'animate-spin motion-reduce:animate-none' : ''}`}
                  aria-hidden="true"
                />
                <span>Actualizar</span>
              </button>
            </>
          )}
          <span className="text-slate-300 select-none" aria-hidden="true">·</span>
          <a
            href="/privacidad.html"
            className="inline-flex items-center whitespace-nowrap text-slate-700 underline underline-offset-2 hover:text-blue-700 py-0.5"
          >
            Privacidad
          </a>
        </div>
      </div>
    </footer>
  );
};
