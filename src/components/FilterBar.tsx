import { CalendarDateInput } from './common/CalendarDateInput';
import { getEnabledSpaces } from '../utils/spaceAvailability';
import React from "react";
import { FilterState, SpaceInfo, ActivityTypeItem } from "../types";
import { SPACES_LIST, ACTIVITY_TYPES } from "../data/spacesData";
import { X, AlertTriangle } from "lucide-react";
import { clampAndFixCalendarDate } from "../utils/validationUtils";

interface FilterBarProps {
  filters: FilterState;
  onFilterChange: (filters: FilterState) => void;
  onResetFilters: () => void;
  onClose?: () => void;
  totalFiltered: number;
  totalAll: number;
  periodLabel?: string;
  conflictsCount?: number;
  availableSpaces?: SpaceInfo[];
  availableActivityTypes?: ActivityTypeItem[];
}

const FilterBarComponent: React.FC<FilterBarProps> = ({
  filters,
  onFilterChange,
  onResetFilters,
  onClose,
  totalFiltered,
  totalAll,
  periodLabel = "datos cargados",
  conflictsCount = 0,
  availableSpaces: spaceCatalog = SPACES_LIST,
  availableActivityTypes,
}) => {
  const availableSpaces = getEnabledSpaces(spaceCatalog);
  const invalidDates = Boolean(
    filters.fechaDesde &&
      filters.fechaHasta &&
      filters.fechaDesde > filters.fechaHasta,
  );
  const change = (patch: Partial<FilterState>) =>
    onFilterChange({ ...filters, ...patch });
  const inputClass =
    "mt-1 min-h-11 w-full rounded-lg border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition-colors motion-reduce:transition-none focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20";
  const active = [
    ...(filters.search
      ? [{ key: "search", label: `Búsqueda: ${filters.search}`, reset: "" }]
      : []),
    ...(filters.espacio
      ? [{ key: "espacio", label: filters.espacio, reset: "" }]
      : []),
    ...(filters.tipoActividad
      ? [{ key: "tipoActividad", label: filters.tipoActividad, reset: "" }]
      : []),
    ...(filters.fechaDesde
      ? [{ key: "fechaDesde", label: `Desde ${filters.fechaDesde}`, reset: "" }]
      : []),
    ...(filters.fechaHasta
      ? [{ key: "fechaHasta", label: `Hasta ${filters.fechaHasta}`, reset: "" }]
      : []),
  ];
  const anyActive =
    active.length > 0 ||
    filters.soloImportantes ||
    filters.soloRecurrentes ||
    filters.soloConTopamiento;

  return (
    <section
      id="reservation-filters"
      aria-label="Filtros de reservas"
      className="soft-card mb-4 p-4 sm:p-5"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !onClose
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="mx-auto max-w-[1680px] space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="font-semibold text-slate-900">Filtrar reservas</h2>
            <p className="text-sm text-slate-600">Los resultados se actualizan al cambiar los filtros.</p>
          </div>
          {onClose && (
            <button
              id="btn-close-filterbar"
              type="button"
              onClick={onClose}
              aria-label="Ocultar panel de filtros"
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-100 transition-colors motion-reduce:transition-none"
            >
              <X className="h-4 w-4" />
              Cerrar
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <label className="text-sm font-medium text-slate-700">
            Buscar en las reservas
            <input
              id="filter-search-input"
              type="search"
              placeholder="Actividad, solicitante o contacto"
              value={filters.search}
              onChange={(event) => change({ search: event.target.value })}
              className={inputClass}
            />
          </label>
          <label className="text-sm font-medium text-slate-700">
            Espacio
            <select
              id="filter-space-select"
              value={filters.espacio}
              onChange={(event) => change({ espacio: event.target.value })}
              className={inputClass}
            >
              <option value="">Todos los espacios</option>
              {availableSpaces.map((space) => (
                <option key={space.id} value={space.name}>
                  {space.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium text-slate-700">
            Tipo de actividad
            <select
              id="filter-activity-select"
              value={filters.tipoActividad}
              onChange={(event) =>
                change({ tipoActividad: event.target.value })
              }
              className={inputClass}
            >
              <option value="">Todos los tipos</option>
              {(
                availableActivityTypes?.map((item) => item.name) ||
                ACTIVITY_TYPES
              ).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium text-slate-700">
            Desde
            <CalendarDateInput
              id="filter-date-from"
              aria-invalid={invalidDates}
              aria-describedby={
                invalidDates ? "filter-date-range-error" : undefined
              }
              value={filters.fechaDesde}
              onValueChange={(dateValue) =>
                change({
                  fechaDesde:
                    clampAndFixCalendarDate(dateValue).correctedIso ||
                    dateValue,
                })
              }
              className={inputClass}
            />
          </label>
          <label className="text-sm font-medium text-slate-700">
            Hasta
            <CalendarDateInput
              id="filter-date-to"
              aria-invalid={invalidDates}
              aria-describedby={
                invalidDates ? "filter-date-range-error" : undefined
              }
              value={filters.fechaHasta}
              onValueChange={(dateValue) =>
                change({
                  fechaHasta:
                    clampAndFixCalendarDate(dateValue).correctedIso ||
                    dateValue,
                })
              }
              className={inputClass}
            />
          </label>
        </div>
        {invalidDates && (
          <div
            id="filter-date-range-error"
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-950"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              La fecha Desde es posterior a Hasta. Corrige el rango para ver las
              reservas.
            </span>
            <button
              id="btn-swap-filter-dates"
              type="button"
              onClick={() =>
                change({
                  fechaDesde: filters.fechaHasta,
                  fechaHasta: filters.fechaDesde,
                })
              }
              className="min-h-11 font-semibold underline"
            >
              Invertir fechas
            </button>
            <button
              id="btn-clear-filter-dates"
              type="button"
              onClick={() => change({ fechaDesde: "", fechaHasta: "" })}
              className="min-h-11 font-semibold underline"
            >
              Limpiar fechas
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              [
                "soloImportantes",
                "Solo importantes",
                "filter-toggle-importante",
              ],
              [
                "soloRecurrentes",
                "Actividades que se repiten",
                "filter-toggle-recurrentes",
              ],
              [
                "soloConTopamiento",
                `Con conflictos (${conflictsCount})`,
                "filter-toggle-topamientos",
              ],
            ] as const
          ).map(([key, label, id]) => (
            <button
              key={key}
              id={id}
              type="button"
              aria-pressed={Boolean(filters[key])}
              onClick={() => change({ [key]: !filters[key] })}
              className={`min-h-11 rounded-lg border px-3 text-sm transition-colors motion-reduce:transition-none ${filters[key] ? "border-blue-600 bg-blue-50 font-semibold text-blue-900" : "border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white text-slate-700 hover:bg-slate-50"}`}
            >
              {label}
            </button>
          ))}
          {active.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-label={`Quitar filtro ${item.label}`}
              onClick={() => change({ [item.key]: item.reset })}
              className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-blue-600 bg-blue-50 px-3 text-sm text-blue-900 hover:bg-blue-100 transition-colors motion-reduce:transition-none"
            >
              <span className="break-words">{item.label}</span>
              <X className="h-4 w-4 shrink-0" />
            </button>
          ))}
          {anyActive && (
            <button
              id="btn-reset-filters"
              type="button"
              onClick={onResetFilters}
              className="min-h-11 px-3 text-sm font-semibold text-blue-700 hover:text-blue-900 underline"
            >
              Limpiar filtros
            </button>
          )}
        </div>
        <p className="text-sm text-slate-600" role="status">
          {totalFiltered} de {totalAll} reservas en {periodLabel}
        </p>
      </div>
    </section>
  );
};

export const FilterBar = React.memo(FilterBarComponent);
