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
      className="agenda-controls soft-toolbar mb-3 px-3 py-3 sm:px-4"
    >
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-xl font-bold tracking-tight text-slate-900">
          Agenda
        </h1>
        <p className="text-xs font-medium text-slate-600" aria-live="polite" aria-atomic="true">
          {summary}
        </p>
        {availabilityHint && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden="true" />
            <span>{availabilityHint}</span>
          </span>
        )}
        {isHistoricalLoading && (
          <span
            role="status"
            aria-live="polite"
            className="inline-flex items-center gap-1.5 rounded-full border border-blue-300 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-800 animate-pulse motion-reduce:animate-none"
          >
            <span>Sincronizando mes histórico...</span>
          </span>
        )}
        {upcomingReplacementsCount > 0 && onOpenUpcomingReplacement && (
          <button
            type="button"
            onClick={onOpenUpcomingReplacement}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-bold text-amber-950 hover:bg-amber-100 transition-colors motion-reduce:transition-none"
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
      <div className="flex w-full flex-wrap items-center gap-2 border-t border-slate-200/90 pt-3">
        {(onPrevPeriod || onGoToday || onNextPeriod || (selectedDate && onDateChange && view !== "calendar")) && (
          <div
            className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-control)] bg-slate-50 p-0.5"
            role="group"
            aria-label="Navegación rápida de fecha"
          >
            {onPrevPeriod && (
              <button
                type="button"
                onClick={onPrevPeriod}
                aria-label={view === "calendar" ? "Mes anterior" : "Día anterior"}
                title={view === "calendar" ? "Mes anterior" : "Día anterior"}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-1 text-slate-700 hover:bg-white hover:text-slate-900 hover:shadow-2xs transition motion-reduce:transition-none"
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
                className="min-h-11 rounded-md border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white px-2.5 py-1.5 text-xs sm:text-sm font-medium text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            )}
            {onGoToday && (
              <button
                type="button"
                onClick={onGoToday}
                title="Ir al día de hoy (Alt+T)"
                aria-pressed={isTodayActive}
                className={`inline-flex min-h-11 items-center gap-1 rounded-md px-2.5 text-xs font-bold transition motion-reduce:transition-none ${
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
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-1 text-slate-700 hover:bg-white hover:text-slate-900 hover:shadow-2xs transition motion-reduce:transition-none"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        <div
          className="segmented-pill grid w-full grid-cols-3 sm:flex sm:w-auto"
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
                className={`min-h-11 rounded-md px-2.5 text-xs font-semibold transition-all active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 ${
                  active
                    ? "bg-white text-blue-800 shadow-xs ring-1 ring-slate-300"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
        {onSearchChange !== undefined && (
          <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
              aria-hidden="true"
            />
            <input
              id="agenda-toolbar-search"
              type="search"
              value={searchValue ?? ""}
              onChange={(e) => onSearchChange(e.target.value)}
              aria-label="Buscar actividades en la agenda"
              placeholder={searchPlaceholder ?? "Buscar actividad, espacio o persona..."}
              className="min-h-11 w-full rounded-lg border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white pl-9 pr-11 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition-colors motion-reduce:transition-none focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
            {Boolean(searchValue) && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="Limpiar búsqueda"
                title="Limpiar búsqueda"
                className="absolute right-0.5 top-1/2 -translate-y-1/2 inline-flex min-h-10 min-w-10 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors motion-reduce:transition-none"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        <div role="group" aria-label="Herramientas de la agenda" className="flex flex-wrap items-center gap-2 sm:ml-auto">
        {onOpenAvailability && (
          <button
            type="button"
            onClick={onOpenAvailability}
            onMouseEnter={() => prefetchTarget("SpaceAvailabilityModal")}
            onFocus={() => prefetchTarget("SpaceAvailabilityModal")}
            aria-haspopup="dialog"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100 transition-colors active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            <Clock aria-hidden="true" className="h-3.5 w-3.5 text-emerald-800" />
            <span>Ver disponibilidad</span>
          </button>
        )}
        <button
          id="btn-agenda-filters"
          type="button"
          onClick={onToggleFilters}
          aria-expanded={filtersOpen}
          aria-controls="reservation-filters"
          className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 ${
            hasActiveFilters || filtersOpen
              ? "border-blue-600 bg-blue-50 text-blue-900"
              : "border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <Filter className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Filtros</span>
          {hasActiveFilters && (
            activeFiltersCount > 0 ? (
              <span
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-blue-700 px-1.5 text-[11px] font-bold text-white"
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
