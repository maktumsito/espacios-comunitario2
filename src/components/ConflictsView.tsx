import { formatDisplayTitle } from '../utils/reservationVisuals';
import React, { useState, useMemo } from 'react';
import { usePagination } from '../hooks/usePagination';
import { PaginationControls } from './common/PaginationControls';
import { Reservation, SpaceBlock, SpaceInfo, EquipmentItem } from '../types';
import { detectAllConflicts, detectReservationsBlockedByMaintenance, timeToMinutes } from '../utils/conflictDetector';
import { getStoredEquipment } from '../services/equipmentService';
import { detectAllEquipmentShortages } from '../utils/businessRulesEngine';
import { getSpaceColor } from '../data/spacesData';
import { getEnabledSpaces } from '../utils/spaceAvailability';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import { DuplicateReview } from './maintenance/DuplicateReview';
import {
  AlertTriangle,
  Clock,
  User,
  Edit2,
  CheckCircle2,
  Calendar,
  RefreshCw,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Wrench
} from 'lucide-react';
import { ConflictRecommendationPanel } from './ConflictRecommendationPanel';

interface ConflictsViewProps {
  reservations: Reservation[];
  spaces?: SpaceInfo[];
  spaceBlocks?: SpaceBlock[];
  equipmentList?: EquipmentItem[];
  onSelectReservation: (reserva: Reservation) => void;
  onEditReservation: (reserva: Reservation) => void;
}

export const ConflictsView: React.FC<ConflictsViewProps> = ({
  reservations,
  spaces,
  spaceBlocks,
  equipmentList,
  onSelectReservation,
  onEditReservation
}) => {
  const [expandedSuggestions, setExpandedSuggestions] = useState<Record<string, boolean>>({});
  const enabledSpaces = useMemo(() => (spaces ? getEnabledSpaces(spaces) : undefined), [spaces]);
  const resolveSpaceColor = (spaceName: string): string => {
    const match = spaces?.find((s) => s.name.toUpperCase() === spaceName.toUpperCase());
    return match?.color || getSpaceColor(spaceName);
  };
  const conflicts = useMemo(()=>detectAllConflicts(reservations),[reservations]);
  const maintenanceCollisions = useMemo(()=>spaceBlocks ? detectReservationsBlockedByMaintenance(reservations, spaceBlocks) : [],[reservations,spaceBlocks]);
  const equipmentShortages = useMemo(
    () =>
      detectAllEquipmentShortages(
        reservations,
        equipmentList && equipmentList.length > 0 ? equipmentList : getStoredEquipment()
      ),
    [reservations, equipmentList]
  );

  const pagination = usePagination(conflicts, { initialPageSize: 20 });
  const maintenancePagination = usePagination(maintenanceCollisions, { initialPageSize: 20 });
  const toggleSuggestions = (key: string) => {
    setExpandedSuggestions(prev => ({
      ...prev,
      [key]: !prev[key]
    }));
  };

  return (
    <div className="max-w-7xl mx-auto p-4 space-y-6">
      {/* Banner */}
      <div className="bg-rose-50 border border-rose-200 rounded-2xl p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start space-x-4">
          <div className="p-3 bg-rose-100 text-rose-600 rounded-xl border border-rose-200 shrink-0">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-rose-950 flex items-center space-x-2">
              <span>Inspector de Solapamientos y Conflictos de Horario</span>
              <span className="text-xs px-2.5 py-0.5 rounded-full bg-rose-600 text-white font-mono font-medium">
                {conflicts.length} detectados
              </span>
            </h2>
            <p className="text-xs text-rose-700/90 mt-1">
              Se detectan reservas activas que comparten el mismo espacio físico y rango horario. Cada topamiento requiere revisar sus reservas; un horario con minutos no demuestra que sea un duplicado.
            </p>
          </div>
        </div>

      </div>
      <DuplicateReview reservations={reservations} onReview={onSelectReservation} />

      {/* Maintenance Collision Section if any exist */}
      {maintenanceCollisions.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center space-x-3">
              <div className="p-2.5 bg-amber-200 text-amber-900 rounded-xl">
                <Wrench className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-amber-950 flex items-center gap-2">
                  <span>Reservas afectadas por Mantenciones o Bloqueos de Espacio</span>
                  <span className="px-2 py-0.5 rounded-full bg-amber-600 text-white text-xs font-mono">
                    {maintenanceCollisions.length}
                  </span>
                </h3>
                <p className="text-xs text-amber-800 mt-0.5">
                  Las siguientes reservas activas coinciden con periodos en los que el espacio está cerrado por mantenimiento, reparaciones o actividades institucionales.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <PaginationControls {...maintenancePagination} onPageChange={maintenancePagination.setCurrentPage} itemLabel="bloqueos" />
            {maintenancePagination.paginatedItems.map((mc, idx) => {
              const res = mc.reserva as Reservation;
              return (
                <div
                  key={`maint-${res.id || idx}-${mc.fecha}`}
                  className="bg-white border border-amber-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 text-xs">{formatDisplayTitle(res.tipoActividad || res.descripcion || 'Reserva')}</span>
                      <span className="text-xs font-mono px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold">{formatDisplayTitle(mc.espacio)}</span>
                      <span className="text-xs px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 font-semibold">{mc.block.motivo}</span>
                    </div>
                    <div className="flex items-center gap-4 text-xs text-slate-500">
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        {formatDateDDMMYYYY(mc.fecha)}
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        {res.horaInicio} - {res.horaFin} (Bloqueo: {mc.overlap})
                      </span>
                      <span className="flex items-center gap-1">
                        <User className="w-3.5 h-3.5 text-slate-400" />
                        {formatDisplayTitle(res.responsable || 'Sin responsable')}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onSelectReservation(res)}
                      className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition"
                    >
                      Ver
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditReservation(res)}
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold transition flex items-center gap-1"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                      <span>Reagendar</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {equipmentShortages.length > 0 && (
        <div className="bg-rose-50 border border-rose-300 rounded-2xl p-5 space-y-3 shadow-xs">
          <div className="flex items-center space-x-2.5 text-rose-900">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
            <h3 className="text-sm font-extrabold">
              Déficit de Equipamiento Físico Compartido ({equipmentShortages.length})
            </h3>
          </div>
          <div className="space-y-2">
            {equipmentShortages.map((shortage) => (
              <div
                key={`${shortage.date}-${shortage.equipmentId}-${shortage.intervalLabel}`}
                className="bg-white border border-rose-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 text-xs">
                  <div className="font-bold text-slate-900 flex flex-wrap items-center gap-2">
                    <span>{shortage.equipmentName}</span>
                    <span className="text-[11px] font-mono bg-rose-100 text-rose-800 px-2 py-0.5 rounded-md border border-rose-200">
                      Solicitado: {shortage.requestedTotal} / Stock: {shortage.availableStock} (Déficit: {shortage.deficit})
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {formatDateDDMMYYYY(shortage.date)} · {shortage.intervalLabel} ·{' '}
                    {shortage.reservations.map((r) => `${r.tipoActividad} (${r.espacio})`).join(', ')}
                  </div>
                </div>
                {shortage.reservations[0] && (
                  <button
                    type="button"
                    onClick={() => onEditReservation(shortage.reservations[0])}
                    className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold transition shrink-0"
                  >
                    Revisar reserva
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {conflicts.length === 0 && maintenanceCollisions.length === 0 && equipmentShortages.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-500 space-y-3 shadow-xs">
          <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 mx-auto flex items-center justify-center border border-emerald-200">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-900">¡No hay conflictos de horario!</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Todos los espacios y talleres tienen horarios asignados sin solapamientos en las fechas programadas.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <PaginationControls {...pagination} onPageChange={pagination.setCurrentPage} itemLabel="topamientos" />
          {pagination.paginatedItems.map((conflict, idx) => {
            const spaceColor = resolveSpaceColor(conflict.espacio);
            const isRecA = conflict.reservaA.actividadRecurrente === 'Sí' || Boolean(conflict.reservaA.serieRecurrente || conflict.reservaA.recurrenteId);
            const isRecB = conflict.reservaB.actividadRecurrente === 'Sí' || Boolean(conflict.reservaB.serieRecurrente || conflict.reservaB.recurrenteId);
            const conflictKey = `${conflict.reservaA.id}-${conflict.reservaB.id}-${idx}`;
            const isExpanded = Boolean(expandedSuggestions[conflictKey]);

            return (
              <div
                key={`${conflict.reservaA.id}-${conflict.reservaB.id}-${idx}`}
                className="bg-white border border-rose-200 hover:border-rose-300 rounded-2xl p-5 shadow-xs space-y-4 transition"
              >
                {/* Header tag */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3.5 border-b border-slate-200 gap-3">
                  <div className="flex items-center space-x-3">
                    <span
                      className="w-4 h-4 rounded-md shrink-0 shadow-2xs"
                      style={{ backgroundColor: spaceColor }}
                    />
                    <div>
                      <div className="flex items-center space-x-2">
                        <span className="font-extrabold text-sm text-slate-900">
                          {formatDisplayTitle(conflict.espacio)}
                        </span>
                        <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                          {formatDateDDMMYYYY(conflict.fecha)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="inline-flex items-center space-x-1.5 text-xs font-bold px-3 py-1.5 rounded-xl bg-rose-100/90 text-rose-900 border border-rose-300 shadow-2xs">
                    <Clock className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                    <span>Solapamiento: {conflict.solapamiento}</span>
                  </div>
                </div>

                {/* Mini visual overlap timeline (08:00 - 22:00) */}
                {(() => {
                  const DAY_S = 8 * 60;
                  const DAY_E = 22 * 60;
                  const SPAN = DAY_E - DAY_S;
                  const bar = (start: string, end: string) => {
                    const s = Math.max(DAY_S, Math.min(DAY_E, timeToMinutes(start)));
                    const e = Math.max(s + 15, Math.min(DAY_E, timeToMinutes(end)));
                    return { left: `${((s - DAY_S) / SPAN) * 100}%`, width: `${((e - s) / SPAN) * 100}%` };
                  };
                  return (
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] font-mono text-slate-500">
                        <span>08:00</span>
                        <span className="font-sans font-semibold text-slate-600">Cruce horario en {formatDisplayTitle(conflict.espacio)}</span>
                        <span>22:00</span>
                      </div>
                      <div className="relative h-2 rounded-full bg-emerald-100 overflow-hidden">
                        <div style={bar(conflict.reservaA.horaInicio, conflict.reservaA.horaFin)} className="absolute inset-y-0 rounded-full bg-blue-500/85" />
                      </div>
                      <div className="relative h-2 rounded-full bg-emerald-100 overflow-hidden">
                        <div style={bar(conflict.reservaB.horaInicio, conflict.reservaB.horaFin)} className="absolute inset-y-0 rounded-full bg-rose-500/85" />
                      </div>
                    </div>
                  );
                })()}

                {/* The 2 Conflicting Reservations side-by-side */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Reserva A */}
                  <div data-reservation-id={conflict.reservaA.id} className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3 flex flex-col justify-between">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center space-x-1.5 text-xs font-mono font-bold text-blue-800 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-lg">
                          <Clock className="w-3.5 h-3.5 text-blue-600" />
                          <span>{conflict.reservaA.horaInicio} - {conflict.reservaA.horaFin}</span>
                        </div>
                        {isRecA && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 flex items-center space-x-1">
                            <RefreshCw className="w-2.5 h-2.5" />
                            <span>Serie Recurrente ({conflict.reservaA.totalEnSerie || '—'} clases)</span>
                          </span>
                        )}
                      </div>

                      <div>
                        <h4 className="font-bold text-sm text-slate-900">
                          {formatDisplayTitle(conflict.reservaA.descripcion || conflict.reservaA.tipoActividad)}
                        </h4>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Tipo: <span className="font-medium text-slate-700">{formatDisplayTitle(conflict.reservaA.tipoActividad)}</span>
                        </p>
                      </div>

                      <div className="text-xs text-slate-600 flex items-center justify-between pt-2 border-t border-slate-200">
                        <span>Responsable: <strong className="text-slate-800">{formatDisplayTitle(conflict.reservaA.responsable)}</strong></span>
                        {conflict.reservaA.telefonoContacto && (
                          <span className="text-[11px] text-slate-500 font-mono">{conflict.reservaA.telefonoContacto}</span>
                        )}
                      </div>
                    </div>

                    <div className="pt-2">
                      <button
                        onClick={() => onEditReservation(conflict.reservaA)}
                        className={`w-full flex items-center justify-center space-x-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition shadow-xs cursor-pointer ${
                          isRecA
                            ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                            : 'bg-blue-600 hover:bg-blue-700 text-white'
                        }`}
                      >
                        {isRecA ? <RefreshCw className="w-3.5 h-3.5" /> : <Edit2 className="w-3.5 h-3.5" />}
                        <span>{isRecA ? 'Resolver y Corregir Toda la Serie' : 'Resolver / Editar Reserva'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Reserva B */}
                  <div className="p-4 rounded-2xl bg-rose-50/40 border border-rose-200 space-y-3 flex flex-col justify-between">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center space-x-1.5 text-xs font-mono font-bold text-rose-800 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-lg">
                          <Clock className="w-3.5 h-3.5 text-rose-600" />
                          <span>{conflict.reservaB.horaInicio} - {conflict.reservaB.horaFin}</span>
                        </div>
                        {isRecB && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 flex items-center space-x-1">
                            <RefreshCw className="w-2.5 h-2.5" />
                            <span>Serie Recurrente ({conflict.reservaB.totalEnSerie || '—'} clases)</span>
                          </span>
                        )}
                      </div>

                      <div>
                        <h4 className="font-bold text-sm text-slate-900">
                          {formatDisplayTitle(conflict.reservaB.descripcion || conflict.reservaB.tipoActividad)}
                        </h4>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Tipo: <span className="font-medium text-slate-700">{formatDisplayTitle(conflict.reservaB.tipoActividad)}</span>
                        </p>
                      </div>

                      <div className="text-xs text-slate-600 flex items-center justify-between pt-2 border-t border-rose-200">
                        <span>Responsable: <strong className="text-slate-800">{formatDisplayTitle(conflict.reservaB.responsable)}</strong></span>
                        {conflict.reservaB.telefonoContacto && (
                          <span className="text-[11px] text-slate-500 font-mono">{conflict.reservaB.telefonoContacto}</span>
                        )}
                      </div>
                    </div>

                    <div className="pt-2">
                      <button
                        onClick={() => onEditReservation(conflict.reservaB)}
                        className={`w-full flex items-center justify-center space-x-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition shadow-xs cursor-pointer ${
                          isRecB
                            ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                            : 'bg-blue-600 hover:bg-blue-700 text-white'
                        }`}
                      >
                        {isRecB ? <RefreshCw className="w-3.5 h-3.5" /> : <Edit2 className="w-3.5 h-3.5" />}
                        <span>{isRecB ? 'Resolver y Corregir Toda la Serie' : 'Resolver / Editar Reserva'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Smart Recommendation Accordion */}
                <div className="pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => toggleSuggestions(conflictKey)}
                      className="text-xs font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-xl border border-indigo-200 transition flex items-center space-x-1.5 cursor-pointer shadow-2xs"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                      <span>{isExpanded ? 'Ocultar sugerencias inteligentes' : 'Ver sugerencias para mover de horario o sala'}</span>
                      {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                    <span className="text-[11px] text-slate-500 font-medium">
                      Alternativas calculadas para Reserva B ({conflict.reservaB.horaInicio} - {conflict.reservaB.horaFin})
                    </span>
                  </div>

                  {isExpanded && (
                    <div className="mt-3">
                      <ConflictRecommendationPanel
                        defaultOpen={false}
                        title="Opciones recomendadas para reubicar la actividad"
                        subtitle="Puedes cambiarla a otro horario libre en este espacio, a otra sala disponible, o a otro día:"
                        currentSlot={{
                          fecha: conflict.reservaB.fecha,
                          horaInicio: conflict.reservaB.horaInicio,
                          horaFin: conflict.reservaB.horaFin,
                          espacio: conflict.reservaB.espacio,
                          cantidadParticipantes: conflict.reservaB.cantidadParticipantes
                        }}
                        allReservations={reservations}
                        customSpacesList={enabledSpaces}
                        excludeReservationId={conflict.reservaB.id}
                        onApplyRecommendation={(rec) => {
                          // Opens edit modal with this updated slot
                          onEditReservation({
                            ...conflict.reservaB,
                            fecha: rec.fecha,
                            horaInicio: rec.horaInicio,
                            horaFin: rec.horaFin,
                            espacio: rec.espacio
                          });
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
