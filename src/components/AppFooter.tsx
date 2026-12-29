import React, { useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { RefreshCw, Database, ChevronUp, Cloud, CloudOff } from 'lucide-react';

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
  isFirebaseConnected = false,
  totalReservations = 0,
  onManualSync,
  agendaSummary,
}) => {
  const [isSyncDetailsOpen, setIsSyncDetailsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isSyncDetailsOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (!popoverRef.current?.contains(event.target as Node)) {
        setIsSyncDetailsOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsSyncDetailsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [isSyncDetailsOpen]);

  const formattedLastSync = useMemo(() => {
    if (!lastSyncTime) {
      return 'Pendiente de sincronización';
    }
    try {
      return format(new Date(lastSyncTime), 'dd/MM/yyyy HH:mm:ss');
    } catch {
      return 'No disponible';
    }
  }, [lastSyncTime]);

  return (
    <footer
      id="app-footer"
      className="no-print mt-auto border-t border-slate-200 bg-white/95 px-2.5 py-1 text-xs text-slate-600 sm:px-4"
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
          <p className="lg:hidden text-slate-600 whitespace-nowrap">
            {isSyncing ? 'Sincronizando cambios' : isFirebaseConnected ? 'Conectado' : 'Sin conexión · datos locales'}
          </p>
        )}

        {/* Right: Last sync timestamp, Privacy link, and upward sync details popover */}
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 sm:ml-auto">
          <p id="footer-last-sync-container" className="whitespace-nowrap text-slate-600">
            Última actualización:{' '}
            <span id="footer-last-sync-value" className="font-mono tabular-nums text-slate-700">
              {formattedLastSync}
            </span>
          </p>
          <span className="text-slate-300 select-none" aria-hidden="true">·</span>
          <a
            href="/privacidad.html"
            className="inline-flex items-center whitespace-nowrap text-slate-700 underline underline-offset-2 hover:text-blue-700 py-0.5"
          >
            Privacidad
          </a>
          <span className="text-slate-300 select-none" aria-hidden="true">·</span>
          <div className="relative" ref={popoverRef}>
            <button
              type="button"
              onClick={() => setIsSyncDetailsOpen((open) => !open)}
              aria-expanded={isSyncDetailsOpen}
              aria-controls="footer-sync-popover"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-700 hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap transition-colors motion-reduce:transition-none"
            >
              <ChevronUp
                className={`h-3 w-3 text-slate-500 transition-transform motion-reduce:transition-none ${isSyncDetailsOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
              <span>Detalles de sincronización</span>
            </button>
            {isSyncDetailsOpen && (
              <div
                id="footer-sync-popover"
                role="region"
                aria-label="Detalles de sincronización"
                className="absolute bottom-full right-0 z-50 mb-1.5 w-64 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 shadow-lg space-y-2.5"
              >
                <div className="flex items-center gap-2 font-semibold text-slate-900">
                  {isSyncing ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-blue-700 motion-reduce:animate-none" aria-hidden="true" />
                  ) : isFirebaseConnected ? (
                    <Cloud className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                  ) : (
                    <CloudOff className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                  )}
                  <span>
                    {isSyncing
                      ? 'Sincronizando cambios'
                      : isFirebaseConnected
                        ? 'Conectado a la nube'
                        : 'Usando datos locales'}
                  </span>
                </div>
                <p className="flex items-center gap-2 text-slate-600 tabular-nums">
                  <Database className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                  <span>{totalReservations} reservas cargadas</span>
                </p>
                {onManualSync && (
                  <button
                    id="btn-footer-manual-sync"
                    type="button"
                    onClick={onManualSync}
                    disabled={isSyncing}
                    aria-label="Sincronizar ahora con la base de datos"
                    className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors motion-reduce:transition-none disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin motion-reduce:animate-none' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Sincronizar ahora</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </footer>
  );
};
