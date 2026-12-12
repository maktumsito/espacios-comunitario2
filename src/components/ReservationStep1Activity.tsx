import { useReservationVisuals } from '../contexts/ReservationVisualsContext';
import { ReservationSectionHeader } from './ReservationSectionHeader';
import React from 'react';
import {
  Sparkles,
  CheckCircle2,
  Star,
  Smartphone,
  Check,
  FileSignature
} from 'lucide-react';
import { Reservation, ActivityTypeItem } from '../types';
import { MAX_ACTIVITY_DESCRIPTION_LENGTH } from '../utils/validationUtils';
import { isCommitmentLetterEligible } from '../utils/commitmentLetterPdf';
import { normalizeActivityType } from '../utils/reservationVisuals';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import { suggestMunicipalUnits } from '../utils/smartAutofill';

interface ReservationStep1ActivityProps {
  history?: readonly Reservation[];
  isWizardMode: boolean;
  formData: Partial<Reservation>;
  setFormData: React.Dispatch<React.SetStateAction<Partial<Reservation>>>;
  descriptionValidation: { isValid: boolean; error?: string };
  effectiveActivityNames: string[];
  availableActivityTypes?: ActivityTypeItem[];
  occurrenceDate?: string;
  isEditingSingleOccurrence?: boolean;
  onEditSingleOccurrence?: () => void;
}

export const ReservationStep1Activity: React.FC<ReservationStep1ActivityProps> = React.memo(({
  history = [],
  isWizardMode,
  formData,
  setFormData,
  descriptionValidation,
  effectiveActivityNames,
  occurrenceDate,
  isEditingSingleOccurrence = false,
  onEditSingleOccurrence
}) => {
  const { getReservationTypeVisual } = useReservationVisuals();
  const typeVisual = getReservationTypeVisual({ tipoActividad: formData.tipoActividad || effectiveActivityNames[0] });
  const requiresLetter = isCommitmentLetterEligible(formData.tipoActividad, formData.tipoPrestamo);
  const municipal = normalizeActivityType(formData.tipoActividad || effectiveActivityNames[0]) === 'TALLER MUNICIPAL';
  const units = React.useMemo(() => municipal ? suggestMunicipalUnits(formData.unidadMunicipal || '', history) : [],
    [municipal, formData.unidadMunicipal, history]);

  return (
    <div id="wizard-step-section-1" className="space-y-4">
      {/* Header of Step 1 */}
      <ReservationSectionHeader title="1. Actividad" description="Escribe el nombre y elige el tipo de actividad." icon={<Sparkles className="h-4 w-4" />} />

      {/* Row 1: Nombre de la Actividad */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor="input-reserva-descripcion" className="font-semibold text-slate-700 flex items-center space-x-1.5">
            <span>Nombre de la Actividad *</span>
            {formData.descripcion && descriptionValidation.isValid && (
              <span className="text-[10px] text-emerald-600 font-bold flex items-center space-x-0.5">
                <CheckCircle2 className="w-3 h-3" />
              </span>
            )}
          </label>
          <div className="flex items-center space-x-2 text-[11px]">
            <span
              className={`font-mono font-medium transition ${
                (formData.descripcion?.length || 0) > MAX_ACTIVITY_DESCRIPTION_LENGTH
                  ? 'text-rose-600 font-bold'
                  : (formData.descripcion?.length || 0) >= MAX_ACTIVITY_DESCRIPTION_LENGTH - 30
                  ? 'text-amber-600 font-bold'
                  : 'text-slate-400'
              }`}
            >
              {formData.descripcion?.length || 0}/{MAX_ACTIVITY_DESCRIPTION_LENGTH}
            </span>
          </div>
        </div>
        <input
          id="input-reserva-descripcion"
          type="text"
          required
          autoFocus={isWizardMode}
          maxLength={MAX_ACTIVITY_DESCRIPTION_LENGTH}
          placeholder="Ej.: Taller de danza"
          aria-invalid={Boolean(formData.descripcion && !descriptionValidation.isValid)}
          aria-describedby={formData.descripcion && !descriptionValidation.isValid ? 'activity-name-error' : undefined}
          value={formData.descripcion || ''}
          onChange={(e) => setFormData((prev) => ({ ...prev, descripcion: e.target.value }))}
          className={`w-full px-3.5 py-2.5 bg-white border rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 shadow-xs font-medium ${
            formData.descripcion && !descriptionValidation.isValid
              ? 'border-rose-400 bg-rose-50/20 text-rose-950 focus:ring-rose-400'
              : 'border-slate-200 focus:ring-blue-500'
          }`}
        />
        {formData.descripcion && !descriptionValidation.isValid && (
          <p id="activity-name-error" role="alert" className="text-sm font-medium text-rose-700">
            {descriptionValidation.error}
          </p>
        )}
        {occurrenceDate && onEditSingleOccurrence && (
          <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-900 space-y-2">
            {isEditingSingleOccurrence ? (
              <p role="status">El nombre y los demás cambios se guardarán solo para el {formatDateDDMMYYYY(occurrenceDate)}. Las demás fechas conservarán su nombre.</p>
            ) : (
              <>
                <p>Para poner un nombre distinto al {formatDateDDMMYYYY(occurrenceDate)}, selecciona solo esta fecha antes de guardar.</p>
                <button type="button" onClick={() => {
                  onEditSingleOccurrence();
                  document.getElementById('input-reserva-descripcion')?.focus();
                }} className="font-semibold underline cursor-pointer hover:text-indigo-700">
                  Cambiar nombre solo para esta fecha
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Row 2: Tipo de Actividad / Categoría */}
      <div className="space-y-1.5">
        <label htmlFor="input-reserva-tipo" className="font-semibold text-slate-700 flex items-center space-x-1.5">
          <Sparkles className="w-3.5 h-3.5 text-blue-600" />
          <span>Tipo de actividad *</span>
        </label>
        <select
          id="input-reserva-tipo"
          value={formData.tipoActividad || effectiveActivityNames[0]}
          onChange={(e) => {
            const val = e.target.value;
            const requires = isCommitmentLetterEligible(val, val);
            setFormData((prev) => ({
              ...prev,
              tipoActividad: val,
              tipoPrestamo: val,
              requiereCartaCompromiso: requires ? true : prev.requiereCartaCompromiso
            }));
          }}
          className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-xs font-semibold cursor-pointer"
        >
          {effectiveActivityNames.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        {municipal && (
          <div className="space-y-1.5 pt-2">
            <label htmlFor="input-reserva-unidad-municipal" className="block font-semibold text-slate-700">
              ¿A qué dirección o departamento pertenece?
            </label>
            <input
              id="input-reserva-unidad-municipal"
              list="unidades-municipales"
              type="text"
              maxLength={200}
              placeholder="Ej.: Dirección de Desarrollo Comunitario, Departamento de Deportes"
              aria-describedby="unidad-municipal-help"
              value={formData.unidadMunicipal || ''}
              onChange={(e) => setFormData((prev) => ({ ...prev, unidadMunicipal: e.target.value }))}
              className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-xs"
            />
            <datalist id="unidades-municipales">{units.map(unit => <option key={unit} value={unit} />)}</datalist>
            <p id="unidad-municipal-help" className="text-xs text-slate-500">
              Opcional. Indica la dirección o departamento municipal responsable del taller.
            </p>
          </div>
        )}
        <p className="flex items-center gap-2 text-sm text-slate-600">
          <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: typeVisual.accent }} aria-hidden="true" />
          Así se verá {typeVisual.label} en la agenda.
        </p>
      </div>

      {/* Early notice for Carta de Compromiso if applicable */}
      {requiresLetter ? (
        <div className="p-3 bg-amber-50/90 rounded-xl border border-amber-200 flex items-start space-x-2 text-amber-950">
          <FileSignature className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-[11px] leading-relaxed">
            <span className="font-bold">Requiere carta de compromiso. </span>
            <span>
              Podrás revisarla en Recursos.
            </span>
          </div>
        </div>
      ) : <p className="text-sm text-slate-500">Puedes agregar recursos, documentos o notas al revisar la reserva.</p>}

      {/* Actividad Importante / Prioridad Institucional */}
      <div className="space-y-1.5">
        <label className="font-semibold text-slate-700 flex items-center justify-between text-xs">
          <span className="flex items-center space-x-1.5">
            <Star className={`w-3.5 h-3.5 ${formData.importante === 'Sí' ? 'text-amber-500 fill-amber-400' : 'text-slate-400'}`} />
            <span>Destacar actividad <span className="font-normal text-slate-500">(opcional)</span></span>
          </span>
          {formData.importante === 'Sí' && (
            <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full border border-amber-300 flex items-center space-x-1">
              <Smartphone className="w-2.5 h-2.5" />
              <span>Envía aviso</span>
            </span>
          )}
        </label>
        <button
          type="button"
          aria-pressed={formData.importante === 'Sí'}
          onClick={() => setFormData((prev) => ({ ...prev, importante: prev.importante === 'Sí' ? 'No' : 'Sí' }))}
          className={`w-full text-left p-3 rounded-xl border-2 transition cursor-pointer flex items-center justify-between shadow-2xs ${
            formData.importante === 'Sí'
              ? 'bg-amber-50/90 border-amber-300 text-amber-900'
              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center space-x-2.5 min-w-0">
            <div className={`p-1.5 rounded-lg ${formData.importante === 'Sí' ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-400'}`}>
              <Star className={`w-4 h-4 ${formData.importante === 'Sí' ? 'fill-white' : ''}`} />
            </div>
            <div className="min-w-0">
              <span className="text-sm font-semibold block">
                {formData.importante === 'Sí' ? 'Actividad destacada' : 'Actividad habitual'}
              </span>
              <span className="text-sm text-slate-600 block">
                {formData.importante === 'Sí' ? 'Se enviará un aviso a los coordinadores.' : 'Activa para avisar a los coordinadores.'}
              </span>
            </div>
          </div>

          <div
            className={`w-5 h-5 rounded-full flex items-center justify-center border ${
              formData.importante === 'Sí' ? 'bg-amber-500 border-amber-600 text-white' : 'bg-white border-slate-300 text-transparent'
            }`}
          >
            <Check className="w-3 h-3 stroke-[3]" />
          </div>
        </button>
      </div>
    </div>
  );
});
