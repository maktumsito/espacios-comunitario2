import { formatDisplayTitle } from '../utils/reservationVisuals';
import React from 'react';
import {
  User,
  Phone,
  Mail,
  Home,
  CheckCircle2,
  AlertTriangle,
  Users
} from 'lucide-react';
import { Reservation } from '../types';
import { ResponsibleHistoryAlert } from '../services/ratingService';
import { formatRut } from '../utils/validationUtils';
import { detectApplicantContradictions, detectOutdatedApplicantRecord, lookupApplicantByRut } from '../utils/smartAutofill';
import { formatChileanPhoneSmart, sanitizeFieldOnBlur } from '../utils/humanErrorPrevention';
import { formatDateDDMMYYYY } from '../utils/dateUtils';

export interface ApplicantContactSectionProps {
  formData: Partial<Reservation>;
  setFormData: React.Dispatch<React.SetStateAction<Partial<Reservation>>>;
  handleResponsableChange: (name: string) => void;
  uniqueResponsablesList: Array<{ responsable: string; rut?: string; telefono?: string; email?: string }>;
  hasAutoFilledContact: boolean;
  phoneValidation: { isValid: boolean; error?: string };
  rutValidation: { isValid: boolean; error?: string };
  emailValidation: { isValid: boolean; error?: string };
  primarySpaceCapacityWarning: { hasWarning: boolean; recommendedCapacity: number; requestedCount: number };
  secondSpaceCapacityWarning?: { hasWarning: boolean; recommendedCapacity: number; requestedCount: number } | null;
  singleSecondSpace?: string;
  responsibleHistoryAlert: ResponsibleHistoryAlert;
  descargarCartaAlCrear: boolean;
  setDescargarCartaAlCrear: (val: boolean) => void;
  setShowCommitmentLetterModal: (val: boolean) => void;
  editingReservation?: Reservation | null;
  effectiveFormDataForLetter?: any;
  effectiveSeriesSlotsForLetter?: any;
  allReservations?: readonly Reservation[];
}

const MAX_DATALIST_OPTIONS = 60;

export const ApplicantContactSection: React.FC<ApplicantContactSectionProps> = ({
  formData,
  setFormData,
  handleResponsableChange,
  uniqueResponsablesList,
  hasAutoFilledContact,
  phoneValidation,
  rutValidation,
  emailValidation,
  primarySpaceCapacityWarning,
  secondSpaceCapacityWarning,
  singleSecondSpace,
  responsibleHistoryAlert,
  allReservations,
  editingReservation,
}) => {
  const [responsableTouched, setResponsableTouched] = React.useState(false);
  React.useEffect(() => {
    setResponsableTouched(false);
  }, [formData.id]);

  const showResponsableError = responsableTouched && !(formData.responsable || '').trim();
  const deferredResponsable = React.useDeferredValue(formData.responsable || '');
  const visibleResponsablesOptions = React.useMemo(() => {
    if (uniqueResponsablesList.length <= MAX_DATALIST_OPTIONS) {
      return uniqueResponsablesList;
    }
    const query = deferredResponsable.trim().toLowerCase();
    if (!query) {
      return uniqueResponsablesList.slice(0, MAX_DATALIST_OPTIONS);
    }
    const prefix: typeof uniqueResponsablesList = [];
    const contains: typeof uniqueResponsablesList = [];
    for (let i = 0; i < uniqueResponsablesList.length; i++) {
      const item = uniqueResponsablesList[i];
      const lower = item.responsable.toLowerCase();
      if (lower.startsWith(query)) {
        prefix.push(item);
        if (prefix.length >= MAX_DATALIST_OPTIONS) break;
      } else if (contains.length < MAX_DATALIST_OPTIONS && lower.includes(query)) {
        contains.push(item);
      }
    }
    if (prefix.length >= MAX_DATALIST_OPTIONS) return prefix;
    return prefix.concat(contains.slice(0, MAX_DATALIST_OPTIONS - prefix.length));
  }, [uniqueResponsablesList, deferredResponsable]);
  const previous = React.useMemo(() => {
    if (!formData.rut || !rutValidation.isValid || !allReservations) return;
    const history = editingReservation ? allReservations.filter(row => row.id !== editingReservation.id) : allReservations;
    return lookupApplicantByRut(formData.rut, history);
  }, [allReservations, editingReservation, formData.rut, rutValidation.isValid]);
  const conflict = previous && detectApplicantContradictions(formData, [previous]).hasContradiction;
  const needsConfirmation = previous && detectOutdatedApplicantRecord(previous).needsReview;
  const canFill = previous && (['responsable','telefonoContacto','emailContacto','domicilio'] as const)
    .some(field => !formData[field] && previous[field]);
  return (
    <div className="space-y-6" id="section-applicant-contact">
      <section aria-labelledby="applicant-identification-heading" className="min-w-0 space-y-3">
        <h4 id="applicant-identification-heading" className="text-sm font-semibold text-slate-900">Identificación del solicitante</h4>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {/* Responsable Input */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="input-reserva-responsable" className="font-semibold text-slate-800 flex items-center space-x-1.5">
              <User className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>Responsable / Solicitante *</span>
            </label>
            {hasAutoFilledContact && (
              <span className="text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-md">
                ✓ Autocompletado
              </span>
            )}
          </div>
          <input
            id="input-reserva-responsable"
            list="datalist-responsables"
            type="text"
            required
            placeholder="Nombre del monitor o solicitante"
            aria-invalid={showResponsableError}
            aria-describedby={showResponsableError ? 'responsable-error' : undefined}
            value={formData.responsable || ''}
            onChange={(e) => handleResponsableChange(e.target.value)}
            onBlur={(e) => {
              setResponsableTouched(true);
              const clean = sanitizeFieldOnBlur(e.target.value, 'singleline');
              if (clean !== (formData.responsable || '')) handleResponsableChange(clean);
            }}
            className={`w-full min-h-11 px-3.5 py-2.5 bg-white border rounded-xl text-slate-900 placeholder-slate-500 focus:outline-none focus:ring-2 shadow-xs font-medium transition motion-reduce:transition-none ${
              showResponsableError
                ? 'border-rose-500 bg-rose-50/30 text-rose-950 focus:ring-rose-500'
                : 'border-[var(--border-control)] focus:ring-blue-600'
            }`}
          />
          {showResponsableError && (
            <p id="responsable-error" aria-live="polite" className="text-xs font-semibold text-rose-700 flex items-center gap-1.5 mt-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-600" aria-hidden="true" />
              <span>Ingresa el nombre del responsable o solicitante.</span>
            </p>
          )}
          <datalist id="datalist-responsables">
            {visibleResponsablesOptions.map((item) => (
              <option key={item.responsable} value={item.responsable}>
                {item.rut ? `RUT: ${item.rut}` : ''}
              </option>
            ))}
          </datalist>
        </div>

        {/* RUT */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="input-reserva-rut" className="font-semibold text-slate-800">
              R.U.T. Solicitante <span className="text-xs font-normal text-slate-600">(opcional)</span>
            </label>
            {formData.rut && rutValidation.isValid && (
              <span className="text-[10px] text-emerald-700 font-bold flex items-center space-x-0.5">
                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                <span>Válido</span>
              </span>
            )}
          </div>
          <input
            id="input-reserva-rut"
            type="text"
            placeholder="Ej: 12.345.678-9"
            value={formData.rut || ''}
            aria-invalid={Boolean(formData.rut && !rutValidation.isValid)}
            aria-describedby={formData.rut && !rutValidation.isValid ? 'rut-error' : undefined}
            onChange={(e) => {
              const val = e.target.value;
              const formatted = formatRut(val);
              setFormData({ ...formData, rut: formatted || val });
            }}
            className={`w-full min-h-11 px-3.5 py-2.5 bg-white border rounded-xl text-slate-900 placeholder-slate-500 focus:outline-none focus:ring-2 shadow-xs font-mono transition motion-reduce:transition-none ${
              formData.rut && !rutValidation.isValid
                ? 'border-rose-500 bg-rose-50/30 text-rose-950 focus:ring-rose-500'
                : 'border-[var(--border-control)] focus:ring-blue-600'
            }`}
          />
          {previous && (canFill || conflict || needsConfirmation) && (
            <div role="status" className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-sm text-amber-950">
              {conflict ? 'Los datos difieren del historial de este RUT. Confírmalos con el solicitante.' :
                needsConfirmation ? 'Confirma el contacto. El registro anterior es antiguo o no tiene teléfono.' : null}
              {!conflict && canFill && <button type="button" className="block min-h-11 font-semibold underline cursor-pointer"
                onClick={() => setFormData(prev => ({ ...prev,
                  responsable: prev.responsable || previous.responsable,
                  telefonoContacto: prev.telefonoContacto || previous.telefonoContacto,
                  emailContacto: prev.emailContacto || previous.emailContacto,
                  domicilio: prev.domicilio || previous.domicilio,
                }))}>Completar campos vacíos desde el historial</button>}
            </div>
          )}
          {formData.rut && !rutValidation.isValid && (
            <p id="rut-error" aria-live="polite" className="text-xs font-semibold text-rose-700 flex items-center gap-1.5 mt-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-600" aria-hidden="true" />
              <span>{rutValidation.error}</span>
            </p>
          )}
        </div>

        </div>
      </section>
      <section aria-labelledby="applicant-contact-heading" className="min-w-0 space-y-3">
        <h4 id="applicant-contact-heading" className="text-sm font-semibold text-slate-900">Datos de contacto</h4>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {/* Teléfono */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="input-reserva-telefono" className="font-semibold text-slate-800 flex items-center space-x-1.5">
              <Phone className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>Teléfono <span className="text-xs font-normal text-slate-600">(opcional)</span></span>
            </label>
            {formData.telefonoContacto && phoneValidation.isValid && (
              <span className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-md flex items-center space-x-1">
                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                <span>Válido</span>
              </span>
            )}
          </div>
          <input
            id="input-reserva-telefono"
            type="tel"
            placeholder="+56 9 1234 5678"
            value={formData.telefonoContacto || ''}
            aria-invalid={Boolean(formData.telefonoContacto && !phoneValidation.isValid)}
            aria-describedby={formData.telefonoContacto && !phoneValidation.isValid ? 'phone-error' : undefined}
            onChange={(e) => setFormData({ ...formData, telefonoContacto: e.target.value })}
            onBlur={(e) => {
              const formatted = formatChileanPhoneSmart(e.target.value);
              if (formatted !== (formData.telefonoContacto || '')) {
                setFormData((prev) => ({ ...prev, telefonoContacto: formatted }));
              }
            }}
            className={`w-full min-h-11 px-3.5 py-2.5 bg-white border rounded-xl text-slate-900 placeholder-slate-500 focus:outline-none focus:ring-2 shadow-xs transition motion-reduce:transition-none ${
              formData.telefonoContacto && !phoneValidation.isValid
                ? 'border-rose-500 bg-rose-50/30 text-rose-950 focus:ring-rose-500'
                : 'border-[var(--border-control)] focus:ring-blue-600'
            }`}
          />
          {formData.telefonoContacto && !phoneValidation.isValid && (
            <p id="phone-error" aria-live="polite" className="text-xs font-semibold text-rose-700 flex items-center gap-1.5 mt-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-600" aria-hidden="true" />
              <span>{phoneValidation.error}</span>
            </p>
          )}
        </div>

        {/* Email */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="input-reserva-email" className="font-semibold text-slate-800 flex items-center space-x-1.5">
              <Mail className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>Correo Electrónico <span className="text-xs font-normal text-slate-600">(opcional)</span></span>
            </label>
            {formData.emailContacto && emailValidation.isValid && (
              <span className="text-[10px] text-emerald-700 font-bold flex items-center space-x-0.5">
                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                <span>Válido</span>
              </span>
            )}
          </div>
          <input
            id="input-reserva-email"
            type="email"
            placeholder="vecino@correo.cl"
            value={formData.emailContacto || ''}
            aria-invalid={Boolean(formData.emailContacto && !emailValidation.isValid)}
            aria-describedby={formData.emailContacto && !emailValidation.isValid ? 'email-error' : undefined}
            onChange={(e) => setFormData({ ...formData, emailContacto: e.target.value })}
            onBlur={(e) => {
              const clean = sanitizeFieldOnBlur(e.target.value, 'email');
              if (clean !== (formData.emailContacto || '')) {
                setFormData((prev) => ({ ...prev, emailContacto: clean }));
              }
            }}
            className={`w-full min-h-11 px-3.5 py-2.5 bg-white border rounded-xl text-slate-900 placeholder-slate-500 focus:outline-none focus:ring-2 shadow-xs transition motion-reduce:transition-none ${
              formData.emailContacto && !emailValidation.isValid
                ? 'border-rose-500 bg-rose-50/30 text-rose-950 focus:ring-rose-500'
                : 'border-[var(--border-control)] focus:ring-blue-600'
            }`}
          />
          {formData.emailContacto && !emailValidation.isValid && (
            <p id="email-error" aria-live="polite" className="text-xs font-semibold text-rose-700 flex items-center gap-1.5 mt-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-600" aria-hidden="true" />
              <span>{emailValidation.error}</span>
            </p>
          )}
        </div>

          <div className="sm:col-span-2">
        {/* Domicilio */}
        <div className="space-y-1.5">
          <label htmlFor="input-reserva-domicilio" className="font-semibold text-slate-800 flex items-center space-x-1.5">
            <Home className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
            <span>Domicilio / Dirección <span className="text-xs font-normal text-slate-600">(opcional)</span></span>
          </label>
          <input
            id="input-reserva-domicilio"
            type="text"
            placeholder="Calle, Número, Depto"
            value={formData.domicilio || ''}
            onChange={(e) => setFormData({ ...formData, domicilio: e.target.value })}
            onBlur={(e) => {
              const clean = sanitizeFieldOnBlur(e.target.value, 'singleline');
              if (clean !== (formData.domicilio || '')) {
                setFormData((prev) => ({ ...prev, domicilio: clean }));
              }
            }}
            className="w-full min-h-11 px-3.5 py-2.5 bg-white border border-[var(--border-control)] rounded-xl text-slate-900 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600 shadow-xs"
          />
        </div>
          </div>
        </div>
      </section>
      <section aria-labelledby="applicant-attendance-heading" className="min-w-0 space-y-3">
        <h4 id="applicant-attendance-heading" className="text-sm font-semibold text-slate-900">Asistencia estimada</h4>
        <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2">
        {/* Participantes */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="input-reserva-participantes" className="font-semibold text-slate-800 flex items-center space-x-1.5">
              <Users className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>Participantes</span>
            </label>
            <span className="text-[11px] text-slate-600 font-medium">
              Sugerido: ~{primarySpaceCapacityWarning.recommendedCapacity} pers.
            </span>
          </div>
          <input
            id="input-reserva-participantes"
            type="number"
            min="1"
            max="2000"
            aria-describedby="participantes-capacity-hint"
            value={formData.cantidadParticipantes || 10}
            onChange={(e) => setFormData({ ...formData, cantidadParticipantes: Math.max(1, Number(e.target.value) || 0) })}
            className={`w-full min-h-11 px-3.5 py-2.5 bg-white border rounded-xl text-slate-900 focus:outline-none focus:ring-2 shadow-xs font-semibold ${
              primarySpaceCapacityWarning.hasWarning
                ? 'border-amber-600 ring-1 ring-amber-500 focus:ring-amber-600 bg-amber-50/20'
                : 'border-[var(--border-control)] focus:ring-blue-600'
            }`}
          />
        </div>
          <p id="participantes-capacity-hint" className="pb-2 text-sm leading-5 text-slate-600">Indica el total esperado de asistentes. La capacidad sugerida es orientativa.</p>
        </div>
      {/* Capacity Recommendation Non-blocking Warning Banner */}
      {(primarySpaceCapacityWarning.hasWarning || (secondSpaceCapacityWarning && secondSpaceCapacityWarning.hasWarning)) && (
        <div className="p-3 rounded-xl bg-amber-50/90 border border-amber-300 text-amber-950 text-xs flex items-start space-x-2.5 shadow-2xs">
          <span className="text-base mt-0.5 shrink-0">ℹ️</span>
          <div className="space-y-1">
            <p className="font-bold text-amber-900">Aviso de Capacidad y Aforo Sugerido (Informativo):</p>
            {primarySpaceCapacityWarning.hasWarning && (
              <p className="text-amber-800 text-[11px]">
                • <strong>{formatDisplayTitle(formData.espacio || 'Espacio principal')}:</strong> Aforo sugerido de <strong>{primarySpaceCapacityWarning.recommendedCapacity} personas</strong> (has indicado {primarySpaceCapacityWarning.requestedCount} participantes).
              </p>
            )}
            {secondSpaceCapacityWarning && secondSpaceCapacityWarning.hasWarning && (
              <p className="text-amber-800 text-[11px]">
                • <strong>2° Espacio ({formatDisplayTitle(singleSecondSpace)}):</strong> Aforo sugerido de <strong>{secondSpaceCapacityWarning.recommendedCapacity} personas</strong> (has indicado {secondSpaceCapacityWarning.requestedCount} participantes).
              </p>
            )}
            <p className="text-[10px] text-amber-700/90 italic pt-0.5">
              Nota: Este aforo es una recomendación orientativa y no restringe la creación o guardado de la reserva.
            </p>
          </div>
        </div>
      )}

      </section>

      {/* Antecedente de Calificaciones Previas */}
      {responsibleHistoryAlert.hasHistory && (
        <div
          className={`p-3.5 rounded-2xl border transition shadow-2xs space-y-2 ${
            responsibleHistoryAlert.hasCriticalIncidents
              ? 'bg-rose-50/95 border-rose-300 text-rose-950 ring-1 ring-rose-200'
              : responsibleHistoryAlert.averageRating >= 4
              ? 'bg-emerald-50/90 border-emerald-300 text-emerald-950'
              : 'bg-amber-50/90 border-amber-300 text-amber-950'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center space-x-2">
              <span className="text-base">
                {responsibleHistoryAlert.hasCriticalIncidents ? '⚠️' : '⭐'}
              </span>
              <div className="space-y-0.5">
                <h5 className="text-xs font-bold uppercase tracking-wide">
                  {responsibleHistoryAlert.hasCriticalIncidents
                    ? 'Alerta de Antecedentes Previos del Solicitante'
                    : 'Historial de Préstamos Previos'}
                </h5>
                <p className="text-xs font-semibold">
                  {responsibleHistoryAlert.warningMessage}
                </p>
              </div>
            </div>

            <span className="px-2.5 py-1 rounded-xl text-xs font-black font-mono bg-white/80 border border-slate-200 shrink-0">
              {responsibleHistoryAlert.averageRating.toFixed(1)} / 5.0 ⭐
            </span>
          </div>

          {responsibleHistoryAlert.incidents && responsibleHistoryAlert.incidents.length > 0 && (
            <div className="pt-2 border-t border-rose-200/80 text-[11px] space-y-1">
              <span className="font-bold text-rose-900 block">Detalle de incidentes registrados en préstamos anteriores:</span>
              <ul className="list-disc list-inside space-y-0.5 text-rose-800">
                {responsibleHistoryAlert.incidents.map((inc, i) => (
                  <li key={i}>
                    <strong>{formatDateDDMMYYYY(inc.fecha)} ({formatDisplayTitle(inc.espacio)}):</strong> {inc.huboDanos ? `Daños: ${inc.detalleDanos || 'Sí'}` : ''} {inc.dejoBasura ? '• Dejó basura acumulada' : ''} {inc.observaciones ? `• "${inc.observaciones}"` : ''} (Evaluador: {inc.auxiliarName})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
