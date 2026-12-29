import type { ScheduleSlot } from '../utils/recurringSchedule';
import { ReservationSectionHeader } from './ReservationSectionHeader';
import { SETUP_LABELS } from '../utils/roomDistribution';
import { formatDisplayTitle } from '../utils/reservationVisuals';
import React from 'react';
import {
  CheckCircle2,
  User,
  Package,
  Sparkles,
  Edit2,
  MapPin,
  AlertTriangle
} from 'lucide-react';
import { Reservation } from '../types';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import { isCommitmentLetterEligible } from '../utils/commitmentLetterPdf';
import { buildRecurrenceHumanSummary } from '../utils/recurrenceSummary';
import { formatBirthdayLimitMessage, type DailyBirthdayLimitViolation } from '../utils/birthdayLimit';

export interface ReservationStep5ReviewProps {
  reviewSlots?: ScheduleSlot[];
  isWizardMode: boolean;
  wizardStep: 1 | 2 | 3 | 4 | 5;
  formData: Partial<Reservation>;
  bookingMode: 'single' | 'specific' | 'pattern';
  specificDates: string[];
  enableSingleSecondSpace: boolean;
  singleSecondSpace?: string;
  singleSecondStartTime?: string;
  singleSecondEndTime?: string;
  generatedDates: readonly string[] | string[];
  selectedDays?: number[];
  recurrenceStartDate?: string;
  recurrenceEndDate?: string;
  omittedHolidaysCount?: number;
  useCustomSchedulesPerDay?: boolean;
  useCustomSchedulesPerDate?: boolean;
  birthdayLimitViolations?: DailyBirthdayLimitViolation[];
  allowBirthdayLimitOverride?: boolean;
  conflicts: Reservation[];
  candidateConflictDates: readonly string[] | string[];
  showResourcesStep?: boolean;
  onGoToStep: (step: 1 | 2 | 3 | 4 | 5) => void;
  descargarCartaAlCrear: boolean;
}

export const ReservationStep5Review: React.FC<ReservationStep5ReviewProps> = React.memo(({
  reviewSlots,
  isWizardMode,
  wizardStep,
  formData,
  bookingMode,
  specificDates,
  enableSingleSecondSpace,
  generatedDates,
  selectedDays = [],
  recurrenceStartDate,
  recurrenceEndDate,
  omittedHolidaysCount = 0,
  useCustomSchedulesPerDay = false,
  useCustomSchedulesPerDate = false,
  birthdayLimitViolations = [],
  allowBirthdayLimitOverride = false,
  conflicts,
  candidateConflictDates,
  showResourcesStep,
  onGoToStep,
  descargarCartaAlCrear
}) => {
  if (isWizardMode && wizardStep !== 5) return null;

  const requiresLetter = isCommitmentLetterEligible(formData.tipoActividad, formData.tipoPrestamo) || Boolean(formData.requiereCartaCompromiso);
  const totalCount = reviewSlots?.length ?? (bookingMode === 'single'
    ? (enableSingleSecondSpace ? 2 : 1)
    : bookingMode === 'specific'
    ? (enableSingleSecondSpace ? specificDates.length * 2 : specificDates.length)
    : (generatedDates.length || 0));

  const hasConflicts = conflicts.length > 0 || candidateConflictDates.length > 0;
  const humanSummary = buildRecurrenceHumanSummary({
    bookingMode,
    espacio: formData.espacio,
    fecha: formData.fecha,
    horaInicio: formData.horaInicio,
    horaFin: formData.horaFin,
    selectedDays,
    recurrenceStartDate,
    recurrenceEndDate,
    generatedDates,
    specificDates,
    reviewSlots,
    omittedHolidaysCount,
    useCustomSchedulesPerDay,
    useCustomSchedulesPerDate,
    hasMultipleSpaces: enableSingleSecondSpace,
  });

  return (
    <div id="reservation-step-5-container" className="space-y-4">
      {/* Step Header */}
      <ReservationSectionHeader title="Revisar reserva" description="Comprueba los datos. La reserva se guardará cuando confirmes." icon={<CheckCircle2 className="h-4 w-4" />} />

      {/* Total Sessions Banner */}
      <div className="p-3 bg-blue-50 border border-blue-200 rounded-2xl flex items-center justify-between gap-3">
        <div className="flex items-center space-x-2.5">
          <div className="w-8 h-8 rounded-xl bg-blue-700 text-white font-black text-sm flex items-center justify-center shrink-0">
            {totalCount}
          </div>
          <div>
            <h4 className="text-xs font-bold text-blue-950">
              {totalCount === 1 ? '1 Reserva para Registrar' : `${totalCount} Reservas para Registrar`}
            </h4>
            <p className="text-[11px] text-blue-900 font-medium">
              {humanSummary}
            </p>
          </div>
        </div>
        <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-blue-200/80 text-blue-950 shrink-0">
          {bookingMode === 'single' ? 'Individual' : 'Múltiple'}
        </span>
      </div>

      {birthdayLimitViolations.length > 0 && (
        <div className={`p-3 rounded-xl border text-xs flex items-start space-x-2 ${
          allowBirthdayLimitOverride
            ? 'bg-amber-50 border-amber-300 text-amber-950'
            : 'bg-rose-50 border-rose-300 text-rose-950'
        }`}>
          <AlertTriangle className={`w-4 h-4 shrink-0 mt-0.5 ${allowBirthdayLimitOverride ? 'text-amber-700' : 'text-rose-600'}`} aria-hidden="true" />
          <div className="space-y-0.5">
            <span className="font-bold">
              {allowBirthdayLimitOverride
                ? 'Excepción autorizada: límite diario de cumpleaños'
                : 'Límite diario de cumpleaños alcanzado:'}
            </span>
            <p className="text-[11px]">{formatBirthdayLimitMessage(birthdayLimitViolations)}</p>
          </div>
        </div>
      )}

      {/* Conflict Alert if applicable */}
      {hasConflicts && (
        <div className="p-3 bg-rose-50 border border-rose-300 rounded-xl text-rose-950 flex items-start space-x-2 text-xs">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            <span className="font-bold">Advertencia de Topamiento Horario:</span>
            <p className="text-[11px] text-rose-900">
              Se detectaron conflictos en uno o más horarios. Puedes volver al Paso 2 para resolverlos o solicitar autorización excepcional.
            </p>
          </div>
        </div>
      )}

      {/* Structured Review Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        {/* Card 1: Actividad */}
        <div className="p-3.5 bg-white rounded-xl border border-slate-200 shadow-2xs space-y-2">
          <div className="flex items-center justify-between pb-1.5 border-b border-slate-100">
            <span className="font-bold text-slate-800 flex items-center space-x-1.5">
              <Sparkles className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>1. Actividad</span>
            </span>
            <button
              type="button"
              onClick={() => onGoToStep(1)}
              className="min-h-11 px-1 text-xs text-blue-700 hover:text-blue-900 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Edit2 className="w-3 h-3" aria-hidden="true" />
              <span>Modificar</span>
            </button>
          </div>
          <div className="space-y-1">
            <div className="font-bold text-slate-900 text-sm">{formatDisplayTitle(formData.descripcion || 'Sin nombre')}</div>
            <div className="flex items-center space-x-2 text-[11px]">
              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-semibold border border-slate-200">
                {formatDisplayTitle(formData.tipoActividad || 'General')}
              </span>
              {formData.importante === 'Sí' && (
                <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold border border-amber-300">
                  ⭐ Destacada
                </span>
              )}
            </div>
            {formData.unidadMunicipal && (
              <div className="text-[11px] text-slate-600">
                Dirección / departamento: <strong className="text-slate-800">{formData.unidadMunicipal}</strong>
              </div>
            )}
          </div>
        </div>

        {/* Card 2: Espacio y Horarios */}
        <div className="p-3.5 bg-white rounded-xl border border-slate-200 shadow-2xs space-y-2">
          <div className="flex items-center justify-between pb-1.5 border-b border-slate-100">
            <span className="font-bold text-slate-800 flex items-center space-x-1.5">
              <MapPin className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>2. Espacio y Horario</span>
            </span>
            <button
              type="button"
              onClick={() => onGoToStep(2)}
              className="min-h-11 px-1 text-xs text-blue-700 hover:text-blue-900 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Edit2 className="w-3 h-3" aria-hidden="true" />
              <span>Modificar</span>
            </button>
          </div>
          <div className="max-h-64 overflow-y-auto pr-1 space-y-1 text-[11px]">
            {(reviewSlots || [{ fecha: formData.fecha || '', espacio: formData.espacio || '', horaInicio: formData.horaInicio || '', horaFin: formData.horaFin || '' }]).map((slot, index) => (
              <div key={`${slot.fecha}-${index}`} className="border-b border-slate-100 py-1 last:border-0">
                <div className="font-bold text-slate-900">{formatDisplayTitle(slot.espacio || 'Espacio')}</div>
                <div className="text-slate-600">{formatDateDDMMYYYY(slot.fecha)} · {slot.horaInicio} - {slot.horaFin}{slot.terminaDiaSiguiente && ' (+1 día)'}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Card 3: Solicitante */}
        <div className="p-3.5 bg-white rounded-xl border border-slate-200 shadow-2xs space-y-2">
          <div className="flex items-center justify-between pb-1.5 border-b border-slate-100">
            <span className="font-bold text-slate-800 flex items-center space-x-1.5">
              <User className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>3. Solicitante y Contacto</span>
            </span>
            <button
              type="button"
              onClick={() => onGoToStep(3)}
              className="min-h-11 px-1 text-xs text-blue-700 hover:text-blue-900 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Edit2 className="w-3 h-3" aria-hidden="true" />
              <span>Modificar</span>
            </button>
          </div>
          <div className="space-y-0.5 text-[11px]">
            <div className="font-bold text-slate-900 text-sm break-words">{formatDisplayTitle(formData.responsable || 'No indicado')}</div>
            {formData.telefonoContacto && (
              <div className="text-slate-600">Tel: {formData.telefonoContacto}</div>
            )}
            {formData.emailContacto && (
              <div className="text-slate-600 break-all">{formData.emailContacto}</div>
            )}
            <div className="text-slate-600 font-medium">
              Aforo estimado: {formData.cantidadParticipantes || 0} personas
            </div>
          </div>
        </div>

        {/* Card 4: Recursos y Documentos */}
        <div className="p-3.5 bg-white rounded-xl border border-slate-200 shadow-2xs space-y-2">
          <div className="flex items-center justify-between pb-1.5 border-b border-slate-100">
            <span className="font-bold text-slate-800 flex items-center space-x-1.5">
              <Package className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>Recursos y documentos</span>
            </span>
            <button
              type="button"
              onClick={() => onGoToStep(4)}
              className="min-h-11 px-1 text-xs text-blue-700 hover:text-blue-900 font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Edit2 className="w-3 h-3" aria-hidden="true" />
              <span>{showResourcesStep ? "Modificar recursos" : "Agregar recursos o notas"}</span>
            </button>
          </div>
          <div className="space-y-1 text-[11px]">
            <div>
              <span className="text-slate-600">Equipamiento: </span>
              <span className="font-semibold text-slate-900">
                {formData.equipamientoSolicitado && formData.equipamientoSolicitado.length > 0
                  ? formData.equipamientoSolicitado.map(e => `${e.equipmentName} (${e.quantity})`).join(', ')
                  : 'Ninguno'}
              </span>
            </div>
            <div>
              <span className="text-slate-600">Carta Compromiso: </span>
              <span className="font-semibold text-slate-900">
                {requiresLetter ? 'Requerida' : 'Opcional'} {requiresLetter && descargarCartaAlCrear ? '(Descarga automática)' : ''}
              </span>
            </div>
            {formData.comentarios && (
              <div className="text-slate-700 whitespace-pre-wrap break-words">
                Notas: {formData.comentarios}
              </div>
            )}
            {formData.montaje && <p className="text-slate-700 whitespace-pre-wrap">Montaje: {SETUP_LABELS[formData.montaje.tipo]}. {formData.montaje.instrucciones}</p>}
          </div>
        </div>
      </div>
    </div>
  );
});

ReservationStep5Review.displayName = 'ReservationStep5Review';
