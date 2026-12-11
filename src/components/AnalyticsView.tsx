import React, { lazy, Suspense, useMemo, useState, useTransition } from 'react';
import { Reservation, SpaceInfo, ActivityTypeItem } from '../types';
import { SPACES_LIST } from '../data/spacesData';
import { computeAnalyticsSummary } from '../utils/reservationMetrics';
import { isReservationActiveForAvailability } from '../utils/conflictDetector';
import {
  Users,
  Calendar,
  Layers,
  Award,
  BarChart,
  PieChart,
  Activity,
  Sparkles
} from 'lucide-react';

const D3SpaceBarChart = lazy(() =>
  import('./D3AnalyticsCharts').then(m => ({ default: m.D3SpaceBarChart }))
);
const D3ActivityDonutChart = lazy(() =>
  import('./D3AnalyticsCharts').then(m => ({ default: m.D3ActivityDonutChart }))
);
const D3HourlyOccupancyChart = lazy(() =>
  import('./D3AnalyticsCharts').then(m => ({ default: m.D3HourlyOccupancyChart }))
);

function parseMinutesFast(timeStr: string): number {
  const colon = timeStr.indexOf(':');
  if (colon === -1) return Number(timeStr) * 60 || 0;
  const h = Number(timeStr.slice(0, colon)) || 0;
  const m = Number(timeStr.slice(colon + 1)) || 0;
  return h * 60 + m;
}

function computeHourlyOccupancy(reservations: readonly Reservation[]) {
  const diff = new Int32Array(16);
  const seenIds = new Set<string>();
  for (let i = 0; i < reservations.length; i++) {
    const r = reservations[i];
    if (!r || !r.horaInicio || !r.horaFin) continue;
    if (r.id) {
      if (seenIds.has(r.id)) continue;
      seenIds.add(r.id);
    }
    if (!isReservationActiveForAvailability(r)) continue;
    const sMin = parseMinutesFast(r.horaInicio);
    let eMin = parseMinutesFast(r.horaFin);
    if (r.terminaDiaSiguiente || eMin <= sMin) eMin += 1440;
    const firstHour = Math.max(8, Math.floor(sMin / 60));
    const lastHour = Math.min(22, Math.floor((eMin - 1) / 60));
    if (firstHour <= lastHour) {
      diff[firstHour - 8] += 1;
      diff[lastHour - 8 + 1] -= 1;
    }
  }
  const result: { hour: string; count: number }[] = new Array(15);
  let running = 0;
  for (let i = 0; i < 15; i++) {
    running += diff[i];
    const hour = i + 8;
    result[i] = {
      hour: `${hour < 10 ? '0' : ''}${hour}:00`,
      count: running,
    };
  }
  return result;
}

const ChartSkeleton: React.FC<{ heightClass?: string }> = ({ heightClass = 'h-[260px]' }) => (
  <div role="status" aria-label="Cargando gráfico" className={`w-full ${heightClass} rounded-xl bg-slate-100 animate-pulse flex items-center justify-center text-xs font-medium text-slate-500`}>
    Cargando visualización…
  </div>
);

interface AnalyticsViewProps {
  reservations: Reservation[];
  spaces?: SpaceInfo[];
  activityTypes?: ActivityTypeItem[];
  hasActiveFilters?: boolean;
  filtersOpen?: boolean;
  onOpenFilters?: () => void;
  onOpenSpaceAgenda?: (space: string) => void;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  reservations,
  spaces = SPACES_LIST,
  activityTypes,
  hasActiveFilters = false,
  filtersOpen = false,
  onOpenFilters,
  onOpenSpaceAgenda,
}) => {
  const [chartMode, setChartMode] = useState<'d3' | 'list'>('d3');
  const [pendingChartMode, setPendingChartMode] = useState<'d3' | 'list'>('d3');
  const [isModePending, startModeTransition] = useTransition();

  const handleChartModeChange = (nextMode: 'd3' | 'list') => {
    setPendingChartMode(nextMode);
    if (nextMode === 'list') {
      setChartMode('list');
      return;
    }
    startModeTransition(() => {
      setChartMode('d3');
    });
  };

  const hourlyData = useMemo(
    () => (chartMode === 'list' ? computeHourlyOccupancy(reservations) : []),
    [chartMode, reservations]
  );

  const {
    total,
    importantes,
    recurrentes,
    totalParticipantes,
    realizadasCount,
    noAsistidasCount,
    dateRangeLabel,
    spaceCounts,
    activityCounts,
    topResponsibles
  } = useMemo(
    () => computeAnalyticsSummary(reservations, spaces, activityTypes),
    [reservations, spaces, activityTypes]
  );

  const mostBooked = spaceCounts.find(space => space.count > 0);

  return (
    <div className="max-w-7xl mx-auto p-4 space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h1 className="text-xl font-bold tracking-tight text-slate-900">Informes de reservas</h1>
          <p className="text-sm text-slate-700">
            {hasActiveFilters ? 'Resultados con los filtros de reservas activos.' : 'Resultados de las reservas cargadas.'} {dateRangeLabel}
            {' '}El historial sin consultar queda fuera del informe.
          </p>
        </div>
        {onOpenFilters && (
          <button id="btn-report-filters" type="button" aria-expanded={filtersOpen}
            aria-controls={filtersOpen ? "reservation-filters" : undefined} onClick={onOpenFilters} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50">
            {filtersOpen ? 'Ocultar filtros del informe' : hasActiveFilters ? 'Revisar filtros del informe' : 'Filtrar informe'}
          </button>
        )}
      </header>
      {/* Key Metric Highlights */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center space-x-3.5">
          <div className="p-3 bg-blue-50 text-blue-600 rounded-xl border border-blue-100">
            <Calendar className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-black text-slate-900 tabular-nums">{total}</div>
            <div className="text-xs text-slate-500 font-medium">Reservas activas</div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center space-x-3.5">
          <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl border border-emerald-100">
            <Sparkles className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <div className="text-sm sm:text-base font-black text-emerald-700 truncate">
              {mostBooked?.name ?? 'Sin datos'}
            </div>
            <div className="text-xs text-slate-500 font-medium">Espacio con más reservas</div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center space-x-3.5">
          <div className="p-3 bg-sky-50 text-sky-600 rounded-xl border border-sky-100">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-black text-sky-600 tabular-nums">{totalParticipantes.toLocaleString()}</div>
            <div className="text-xs text-slate-600 font-medium">Participantes previstos</div>
            <p className="mt-1 text-xs text-slate-700">{realizadasCount} realizadas · {noAsistidasCount} ausencias registradas</p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex items-center space-x-3.5">
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl border border-indigo-100">
            <Layers className="w-6 h-6" />
          </div>
          <div>
            <div className="text-2xl font-black text-indigo-600 tabular-nums">{recurrentes}</div>
            <div className="text-xs text-slate-500 font-medium">Reservas recurrentes · {importantes} importantes</div>
          </div>
        </div>
      </div>

      {/* View Switcher: Gráficos vs Lista Detallada */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs">
        <h2 className="text-sm font-semibold text-slate-900">Ver datos</h2>
        <div role="group" aria-label="Presentación del informe" className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 border border-slate-200 text-sm font-semibold">
          <button
            type="button"
            aria-pressed={pendingChartMode === 'd3'}
            onClick={() => handleChartModeChange('d3')}
            className={`min-h-11 px-3 py-1.5 rounded-lg transition-all flex items-center space-x-1.5 cursor-pointer ${
              pendingChartMode === 'd3'
                ? 'bg-white text-indigo-700 shadow-xs font-bold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Gráficos</span>
          </button>
          <button
            type="button"
            aria-pressed={pendingChartMode === 'list'}
            onClick={() => handleChartModeChange('list')}
            className={`min-h-11 px-3 py-1.5 rounded-lg transition-all flex items-center space-x-1.5 cursor-pointer ${
              pendingChartMode === 'list'
                ? 'bg-white text-indigo-700 shadow-xs font-bold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BarChart className="w-3.5 h-3.5" />
            <span>Lista y tabla</span>
          </button>
        </div>
      </div>

      {isModePending && pendingChartMode === 'd3' && (
        <div role="status" className="text-xs font-medium text-indigo-700 px-1">
          Actualizando vista del informe…
        </div>
      )}

      {/* Hourly Occupancy Area Chart (D3.js) */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
          <div className="flex items-center space-x-2">
            <Activity className="w-5 h-5 text-blue-600" />
            <div>
              <h3 className="font-bold text-base text-slate-900">Reservas por hora</h3>
              <p className="text-xs text-slate-500">
                Reservas que coinciden con cada hora, sumadas para todas las fechas del informe.
              </p>
            </div>
          </div>
        </div>
        {chartMode === 'd3' ? (
          <Suspense fallback={<ChartSkeleton heightClass="h-[180px]" />}>
            <D3HourlyOccupancyChart reservations={reservations} showTable={false} />
          </Suspense>
        ) : (
          <table className="w-full max-w-md text-sm text-slate-700">
            <caption className="sr-only">Cantidad de reservas por hora</caption>
            <thead className="border-b border-slate-300">
              <tr><th scope="col" className="p-2 text-left">Hora</th><th scope="col" className="p-2 text-right">Reservas</th></tr>
            </thead>
            <tbody>
              {hourlyData.map(({ hour, count }) => (
                <tr key={hour} className="border-b border-slate-200">
                  <th scope="row" className="p-2 text-left font-normal">{hour}</th>
                  <td className="p-2 text-right tabular-nums">{count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Analytics Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Espacios más demandados */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200">
            <div className="flex items-center space-x-2">
              <BarChart className="w-5 h-5 text-blue-600" />
              <h3 className="font-bold text-base text-slate-900">Uso y Demanda por Espacio</h3>
            </div>
          </div>

          {chartMode === 'd3' ? (
            <Suspense fallback={<ChartSkeleton />}>
              <D3SpaceBarChart data={spaceCounts} />
            </Suspense>
          ) : (
            <div className="space-y-3.5">
              {spaceCounts.map((s) => (
                <div key={s.id} className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs">
                    <div className="flex items-center space-x-2 font-semibold text-slate-800">
                      <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: s.color }} />
                      <span>{s.name}</span>
                      {s.activo === false && (
                        <span className="rounded-full border border-slate-200 bg-slate-100 px-1.5 py-0.2 text-[10px] font-semibold text-slate-500">
                          Inactivo
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-slate-500">
                      {s.count} reservas ({s.percentage}%) · {s.participants} personas
                    </span>
                  </div>
                  {onOpenSpaceAgenda && s.activo !== false && s.count > 0 && (
                    <button type="button" onClick={() => onOpenSpaceAgenda(s.name)}
                      className="min-h-11 text-sm font-semibold text-blue-700 hover:underline">
                      Ver reservas de {s.name} en la agenda
                    </button>
                  )}
                  <div aria-hidden="true" className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${s.percentage}%`,
                        backgroundColor: s.color || '#3b82f6'
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Tipo de Actividad */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200">
            <div className="flex items-center space-x-2">
              <PieChart className="w-5 h-5 text-indigo-600" />
              <h3 className="font-bold text-base text-slate-900">Distribución por Tipo de Actividad</h3>
            </div>
          </div>

          {chartMode === 'd3' ? (
            <Suspense fallback={<ChartSkeleton />}>
              <D3ActivityDonutChart data={activityCounts} />
            </Suspense>
          ) : (
            <div className="space-y-3.5">
              {activityCounts.map((a) => (
                <div key={a.type} className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs">
                    <span className="font-semibold text-slate-800">{a.type}</span>
                    <span className="font-mono text-slate-500">
                      {a.count} ({a.percentage}%)
                    </span>
                  </div>
                  <div aria-hidden="true" className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                    <div
                      className="bg-indigo-600 h-full rounded-full transition-all duration-500"
                      style={{ width: `${a.percentage}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Monitores y Talleristas más activos */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4 lg:col-span-2">
          <div className="flex items-center space-x-2 pb-3 border-b border-slate-200">
            <Award className="w-5 h-5 text-amber-500" />
            <h3 className="font-bold text-base text-slate-900">Personas responsables con más reservas</h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
            {topResponsibles.map((r, idx) => (
              <div
                key={r.name}
                className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5 flex flex-col justify-between"
              >
                <div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase">#{idx + 1} Responsable</div>
                  <div className="font-bold text-sm text-slate-900 line-clamp-1">{r.name}</div>
                </div>
                <div className="flex items-center justify-between text-xs font-medium text-slate-600 pt-2 border-t border-slate-200/60">
                  <span>{r.count} reservas</span>
                  <span className="text-slate-400">{r.workshopsCount} actividades distintas</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
