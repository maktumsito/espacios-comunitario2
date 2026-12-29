import React from 'react';
import { X } from 'lucide-react';
import type { FilterState } from '../types';

interface Props {
  filters: FilterState;
  onChange: React.Dispatch<React.SetStateAction<FilterState>>;
  onOpen: () => void;
  onClear: () => void;
  summary: string;
}

const labels: Record<keyof FilterState, string> = {
  search: 'Buscar', espacio: 'Espacio', tipoActividad: 'Actividad',
  fechaDesde: 'Desde', fechaHasta: 'Hasta', soloRecurrentes: 'Recurrentes',
  soloImportantes: 'Importantes', soloConTopamiento: 'Con conflictos',
};

export function ActiveFilterSummary({ filters, onChange, onOpen, onClear, summary }: Props) {
  return (
    <div role="region" aria-label="Filtros activos" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-blue-300 bg-blue-50/90 px-3 py-2 text-xs">
      <span className="font-medium text-blue-950">{summary}</span>
      {(Object.keys(labels) as (keyof FilterState)[]).filter(key => typeof filters[key] === 'string' ? String(filters[key]).trim() : filters[key]).map(key => (
        <button key={key} type="button" aria-label={`Quitar filtro ${labels[key]}`} onClick={() => onChange(previous => ({ ...previous, [key]: typeof previous[key] === 'boolean' ? false : '' }))}
          className="inline-flex min-h-11 max-w-full items-center gap-1 rounded-full border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white px-3 text-blue-900 hover:bg-blue-100 transition-colors motion-reduce:transition-none">
          <span className="truncate">{labels[key]}{typeof filters[key] === 'string' ? `: ${filters[key]}` : ''}</span>
          <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </button>
      ))}
      <div className="ml-auto flex items-center gap-2">
        <button type="button" onClick={onOpen} className="min-h-11 rounded-lg px-2.5 font-semibold text-blue-800 hover:bg-blue-100 underline transition-colors motion-reduce:transition-none">Editar filtros</button>
        <button type="button" onClick={onClear} className="min-h-11 rounded-lg px-2.5 font-semibold text-blue-800 hover:bg-blue-100 transition-colors motion-reduce:transition-none">Limpiar filtros</button>
      </div>
    </div>
  );
}
