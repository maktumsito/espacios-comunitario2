import React from "react";
import { Filter, ChevronLeft, ChevronRight, CalendarDays, RefreshCw, Clock, Search, X } from "lucide-react";
import { format } from "date-fns";
import { ViewMode } from "../types";
import { prefetchTarget } from "../utils/prefetchViews";
import { CalendarDateInput } from "./common/CalendarDateInput";
import { clampAndFixCalendarDate, validateStrictCalendarDate } from "../utils/validationUtils";

interface AgendaToolbarProps {
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;
  summary: string;
  availabilityHint?: string;
  filtersOpen: boolean;
  hasActiveFilters: boolean;
  activeFiltersCount?: number;
  onToggleFilters: () => void;
  onOpenAvailability?: () => void;
  onOpenFilteredSchedule?: () => void;
  onPrevPeriod?: () => void;
  onNextPeriod?: () => void;
  onGoToday?: () => void;
  onBackToMonth?: () => void;
  upcomingReplacementsCount?: number;
  onOpenUpcomingReplacement?: () => void;
  selectedDate?: Date;
  onDateChange?: (date: Date) => void;
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  isTodayActive?: boolean;
  isHistoricalLoading?: boolean;
}

/** Changes presentation only; date, filters and subscriptions stay owned by App. */
export const AgendaToolbar = React.memo(function AgendaToolbar({
  view,
  onViewChange,
  summary,
  availabilityHint,
  filtersOpen,
  hasActiveFilters,
  activeFiltersCount = 0,
  onToggleFilters,
  onOpenAvailability,
  onPrevPeriod,
  onNextPeriod,
  onGoToday,
  onBackToMonth,
  upcomingReplacementsCount = 0,
  onOpenUpcomingReplacement,
  selectedDate,
  onDateChange,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  isTodayActive = false,
  isHistoricalLoading = false,
}: AgendaToolbarProps) {
  const selectedIso =
    selectedDate && !Number.isNaN(selectedDate.getTime())
      ? format(selectedDate, "yyyy-MM-dd")
      : "";

  const handleDateInputChange = (rawVal: string) => {
    const trimmed = rawVal.trim();
    if (!trimmed) return;
    const fixed = clampAndFixCalendarDate(trimmed);
    const candidate = fixed.correctedIso || trimmed;
    const validation = validateStrictCalendarDate(candidate, 2020, 2035);
    if (validation.isValid && validation.date && !Number.isNaN(validation.date.getTime())) {
      onDateChange?.(validation.date);
    }
  };

  return (
    <section
      aria-label="Vistas de la agenda"
      className="agenda-controls soft-toolbar mb-1.5 px-2.5 py-1.5 sm:px-3"
    >
      <div className="flex w-full flex-wrap xl:flex-nowrap items-center gap-x-2 gap-y-1.5">
        {/* Contexto: Título + resumen + disponibilidad en texto limpio sin cápsulas */}
        <div className="flex min-w-0 items-center gap-2 shrink">
          <h1 className="text-sm sm:text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Agenda
          </h1>
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-slate-600">
            <p
              className="truncate font-medium text-slate-600 tabular-nums max-w-[180px] 2xl:max-w-[260px]"
              aria-live="polite"
              aria-atomic="true"
              title={summary}
            >
              {summary}
            </p>
            {availabilityHint && (
              <>
                <span className="text-slate-300 select-none shrink-0" aria-hidden="true">·</span>
                <span
                  className="whitespace-nowrap shrink-0 font-semibold text-emerald-800 tabular-nums"
                  title={availabilityHint}
                >
                  {availabilityHint}
                </span>
              </>
            )}
          </div>
          {isHistoricalLoading && (
            <span
              role="status"
              aria-live="polite"
              className="whitespace-nowrap shrink-0 text-xs font-semibold text-blue-700 animate-pulse motion-reduce:animate-none"
            >
              Sincronizando mes histórico...
            </span>
          )}
          {upcomingReplacementsCount > 0 && onOpenUpcomingReplacement && (
            <button
              type="button"
              onClick={onOpenUpcomingReplacement}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 text-xs font-semibold text-amber-950 hover:bg-amber-100 whitespace-nowrap shrink-0 transition-colors motion-reduce:transition-none"
              title="Revisar cambios y reemplazos por un día próximos a regir"
            >
              <RefreshCw className="h-3.5 w-3.5 text-amber-800" aria-hidden="true" />
              <span>
                {upcomingReplacementsCount === 1
                  ? "1 reemplazo próximo"
                  : `${upcomingReplacementsCount} reemplazos próximos`}
              </span>
            </button>
          )}
        </div>

        <div className="hidden xl:block h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />

        {/* Navegación rápida de fecha */}
        {(onPrevPeriod || onGoToday || onNextPeriod || (selectedDate && onDateChange && view !== "calendar")) && (
          <div
            className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-[var(--border-control)] bg-slate-50/90 p-0.5"
            role="group"
            aria-label="Navegación rápida de fecha"
          >
            {onPrevPeriod && (
              <button
                type="button"
                onClick={onPrevPeriod}
                aria-label={view === "calendar" ? "Mes anterior" : "Día anterior"}
                title={view === "calendar" ? "Mes anterior" : "Día anterior"}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-700 hover:bg-white hover:text-slate-900 hover:shadow-2xs transition-colors motion-reduce:transition-none shrink-0"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            {selectedDate && onDateChange && view !== "calendar" && (
              <CalendarDateInput
                value={selectedIso}
                onValueChange={handleDateInputChange}
                min="2020-01-01"
                max="2035-12-31"
                aria-label="Seleccionar fecha"
                style={{ minWidth: "7.5rem", width: "7.75rem", paddingRight: "2rem" }}
                className="h-7 rounded-md border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white px-2 py-0 text-xs font-mono font-semibold tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            )}
            {onGoToday && (
              <button
                type="button"
                onClick={onGoToday}
                title="Ir al día de hoy (Alt+T)"
                aria-pressed={isTodayActive}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors motion-reduce:transition-none ${
                  isTodayActive
                    ? "bg-emerald-700 text-white hover:bg-emerald-800 shadow-2xs"
                    : "text-slate-700 hover:bg-white hover:text-blue-700 hover:shadow-2xs"
                }`}
              >
                <CalendarDays className={`h-3.5 w-3.5 ${isTodayActive ? "text-white" : "text-blue-700"}`} aria-hidden="true" />
                <span>Hoy</span>
              </button>
            )}
            {onNextPeriod && (
              <button
                type="button"
                onClick={onNextPeriod}
                aria-label={view === "calendar" ? "Mes siguiente" : "Día siguiente"}
                title={view === "calendar" ? "Mes siguiente" : "Día siguiente"}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-700 hover:bg-white hover:text-slate-900 hover:shadow-2xs transition-colors motion-reduce:transition-none shrink-0"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {/* Selector de vista Mes | Día | Lista */}
        <div
          className="segmented-pill grid w-full grid-cols-3 sm:inline-flex sm:w-auto shrink-0"
          role="group"
          aria-label="Presentación de la agenda"
        >
          {(
            [
              ["calendar", "Mes", "nav-tab-calendar"],
              ["timeline", "Día", "nav-tab-timeline"],
              ["mobile", "Lista", "nav-tab-mobile"],
            ] as const
          ).map(([value, label, id]) => {
            const active = view === value || (value === "timeline" && view === "daily");
            return (
              <button
                key={value}
                id={id}
                type="button"
                aria-pressed={active}
                onMouseEnter={() => prefetchTarget(value)}
                onFocus={() => prefetchTarget(value)}
                onClick={() => value === "calendar" && view !== "calendar" && onBackToMonth ? onBackToMonth() : onViewChange(value)}
                className={`h-7 rounded-md px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 ${
                  active
                    ? "bg-white text-blue-800 shadow-2xs ring-1 ring-slate-300/90"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Buscador compacto */}
        {onSearchChange !== undefined && (
          <div className="relative flex-1 min-w-[160px] sm:max-w-[230px] xl:max-w-[250px]">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              id="agenda-toolbar-search"
              type="search"
              value={searchValue ?? ""}
              onChange={(e) => onSearchChange(e.target.value)}
              aria-label="Buscar actividades en la agenda"
              placeholder={searchPlaceholder ?? "Buscar actividad, espacio o persona..."}
              className="h-8 w-full rounded-lg border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white pl-8 pr-8 py-1 text-xs text-slate-900 placeholder:text-slate-500 transition-colors motion-reduce:transition-none focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
            {Boolean(searchValue) && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="Limpiar búsqueda"
                title="Limpiar búsqueda"
                className="absolute right-0.5 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors motion-reduce:transition-none"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {/* Acciones de la derecha */}
        <div role="group" aria-label="Herramientas de la agenda" className="flex items-center gap-1.5 sm:ml-auto shrink-0">
          {onOpenAvailability && (
            <button
              type="button"
              onClick={onOpenAvailability}
              onMouseEnter={() => prefetchTarget("SpaceAvailabilityModal")}
              onFocus={() => prefetchTarget("SpaceAvailabilityModal")}
              aria-haspopup="dialog"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 whitespace-nowrap shrink-0 transition-colors active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
            >
              <Clock aria-hidden="true" className="h-3.5 w-3.5 text-emerald-800 shrink-0" />
              <span>Ver disponibilidad</span>
            </button>
          )}
          <button
            id="btn-agenda-filters"
            type="button"
            onClick={onToggleFilters}
            aria-expanded={filtersOpen}
            aria-controls="reservation-filters"
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 ${
              hasActiveFilters || filtersOpen
                ? "border-blue-600 bg-blue-50 text-blue-900"
                : "border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Filter className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Filtros</span>
            {hasActiveFilters && (
              activeFiltersCount > 0 ? (
                <span
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded bg-blue-700 px-1 text-[10px] font-bold tabular-nums text-white"
                  aria-label={`${activeFiltersCount} filtros activos`}
                >
                  {activeFiltersCount}
                </span>
              ) : (
                <span
                  className="h-2 w-2 rounded-full bg-blue-700"
                  aria-label="Hay filtros activos"
                />
              )
            )}
          </button>
        </div>
      </div>
    </section>
  );
});
