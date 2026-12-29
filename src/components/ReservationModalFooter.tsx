import React from 'react';
import {
  Copy,
  Trash2,
  Clock,
  RefreshCw,
  Check,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';
import { Reservation } from '../types';
import { resolveSaveAndSyncVisualState } from '../utils/humanErrorPrevention';

interface ReservationModalFooterProps {
  draftMode?: boolean;
  replacementMode?: boolean;
  editingReservation?: Reservation | null;
  isDuplicating: boolean;
  canModifyReservation: boolean;
  canDeleteReservation?: boolean;
  handleDuplicateReservation: () => void;
  handleDeleteFromModal: () => void;
  hasDeleteHandler: boolean;
  isAutosaving: boolean;
  autosaveLastSavedAt: number | null;
  hasUnsavedChanges?: boolean;
  disabledSubmitReason?: string | null;
  formData: Partial<Reservation>;
  setFormData?: React.Dispatch<React.SetStateAction<Partial<Reservation>>>;
  setDescargarCartaAlCrear?: (val: boolean) => void;
  setShowCommitmentLetterModal: (show: boolean) => void;
  isWizardMode: boolean;
  wizardStep: 1 | 2 | 3 | 4 | 5;
  showResourcesStep: boolean;
  onNextStep: () => void;
  onPreviousStep: () => void;
  onClose: () => void;
  isFormSubmitDisabled: boolean;
  isEditingExisting: boolean;
  conflicts: Reservation[];
  candidateConflictDates: readonly string[] | string[];
  allowConflictOverride: boolean;
  hasBirthdayLimitBlock?: boolean;
  requiresExtendedAuth?: boolean;
  isSubmitting: boolean;
  timeValidation: { isValid: boolean };
  enableSingleSecondSpace: boolean;
  singleSecondTimeValidation: { isValid: boolean };
  bookingMode: 'single' | 'specific' | 'pattern';
  generateFullSeries: boolean;
  specificDates: readonly string[] | string[];
  generatedDates: readonly string[] | string[];
  isStep1Completed?: boolean;
  isStep2Completed?: boolean;
  isStep3Completed?: boolean;
  isStep4Completed?: boolean;
}

export const ReservationModalFooter: React.FC<ReservationModalFooterProps> = React.memo(({
  draftMode = false,
  replacementMode = false,
  editingReservation,
  isDuplicating,
  canModifyReservation,
  canDeleteReservation = canModifyReservation,
  handleDuplicateReservation,
  handleDeleteFromModal,
  hasDeleteHandler,
  isAutosaving,
  autosaveLastSavedAt,
  hasUnsavedChanges = false,
  disabledSubmitReason = null,
  isWizardMode,
  wizardStep,
  showResourcesStep,
  onNextStep,
  onPreviousStep,
  onClose,
  isFormSubmitDisabled,
  isEditingExisting,
  conflicts,
  candidateConflictDates,
  allowConflictOverride,
  hasBirthdayLimitBlock = false,
  requiresExtendedAuth = false,
  isSubmitting,
  timeValidation,
  enableSingleSecondSpace,
  singleSecondTimeValidation,
  bookingMode,
  generateFullSeries,
  specificDates,
  generatedDates,
  isStep1Completed,
  isStep2Completed,
  isStep3Completed = true,
  isStep4Completed = true,
}) => {
  const nextStepHint = !isWizardMode || wizardStep === 5
    ? null
    : wizardStep === 1 && !isStep1Completed
    ? 'Escribe un nombre válido para continuar.'
    : wizardStep === 2 && (!isStep2Completed || !timeValidation.isValid)
    ? (!timeValidation.isValid
      ? 'La hora de término debe ser posterior a la hora de inicio.'
      : hasBirthdayLimitBlock
      ? 'Hay fechas que superan el máximo de 2 cumpleaños por día.'
      : requiresExtendedAuth
      ? 'Este horario requiere autorización de horario extendido para continuar.'
      : conflicts.length > 0 || candidateConflictDates.length > 0
      ? 'Revisa los conflictos de horario antes de continuar.'
      : 'Revisa el espacio, las fechas y los avisos de este paso para continuar.')
    : wizardStep === 3 && !isStep3Completed
    ? 'Revisa los datos del solicitante y los campos marcados antes de continuar.'
    : wizardStep === 4 && !isStep4Completed
    ? 'Revisa los recursos y documentos indicados antes de continuar.'
    : null;

  const isSubmitBlocked = isFormSubmitDisabled || (isEditingExisting && !canModifyReservation);
  const submitBlockedHint = isWizardMode && wizardStep === 5 && isSubmitBlocked
    ? (isEditingExisting && !canModifyReservation
        ? 'Solo Administradores o Coordinadores pueden guardar modificaciones sobre reservas existentes.'
        : disabledSubmitReason || nextStepHint)
    : nextStepHint;

  const visualSaveState = resolveSaveAndSyncVisualState({
    hasUnsavedChanges,
    isSubmitting,
    isAutosaving,
    autosaveLastSavedAt
  });

  return (
    <div className="space-y-2.5">
      {(submitBlockedHint || isAutosaving || autosaveLastSavedAt || hasUnsavedChanges) && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {submitBlockedHint ? (
            <p
              id="reservation-next-step-hint"
              role="status"
              className="text-xs sm:text-sm font-medium text-amber-950 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex-1"
            >
              {submitBlockedHint}
            </p>
          ) : (
            <span className="hidden sm:block" aria-hidden="true" />
          )}

          {/* Dedicated Autosave Status Row/Slot (never crowds destructive/duplication buttons on mobile) */}
          <div
            id="autosave-status-indicator"
            role="status"
            aria-label={visualSaveState.ariaLabel}
            className="flex items-center gap-1.5 text-xs text-slate-600 shrink-0 empty:hidden"
          >
            {isAutosaving ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-blue-50 border border-blue-200 px-2.5 py-1 text-blue-800 font-semibold">
                <RefreshCw className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                <span>{visualSaveState.label}</span>
              </span>
            ) : autosaveLastSavedAt ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-emerald-800 font-semibold"
                title="Borrador local guardado en tu navegador"
              >
                <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                <span>{visualSaveState.label}</span>
              </span>
            ) : hasUnsavedChanges ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1 text-amber-900 font-semibold">
                <Clock className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
                <span>{visualSaveState.label}</span>
              </span>
            ) : null}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">
          {/* Botón Duplicar Reserva */}
          {editingReservation && !isDuplicating && (
            <button
              type="button"
              id="btn-modal-duplicate-reservation"
              onClick={handleDuplicateReservation}
              className="min-h-11 px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-300 text-indigo-800 text-xs font-bold shadow-xs transition motion-reduce:transition-none flex items-center space-x-1.5 cursor-pointer"
              title="Crear una copia de esta reserva manteniendo responsable, contacto y datos"
            >
              <Copy className="w-3.5 h-3.5 text-indigo-700" aria-hidden="true" />
              <span className="hidden sm:inline">Duplicar Reserva</span>
              <span className="sm:hidden">Duplicar</span>
            </button>
          )}

          {editingReservation && !isDuplicating && (
            canDeleteReservation ? (
              hasDeleteHandler && (
                <button
                  type="button"
                  id="btn-modal-delete-reservation"
                  onClick={handleDeleteFromModal}
                  className="min-h-11 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-300 text-rose-800 text-xs font-bold shadow-xs transition motion-reduce:transition-none flex items-center space-x-1.5 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4 text-rose-700" aria-hidden="true" />
                  <span className="hidden sm:inline">Eliminar Reserva</span>
                  <span className="sm:hidden">Eliminar</span>
                </button>
              )
            ) : !editingReservation.solicitudEliminacion ? (
              <button
                type="button"
                id="btn-modal-request-delete"
                onClick={handleDeleteFromModal}
                className="min-h-11 px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-bold shadow-xs transition motion-reduce:transition-none flex items-center space-x-1.5 cursor-pointer"
                title="Solicitar eliminación (quedará en espera de autorización por un Administrador o Coordinador)"
              >
                <Clock className="w-4 h-4 text-amber-800" aria-hidden="true" />
                <span className="hidden sm:inline">Solicitar Eliminación</span>
                <span className="sm:hidden">Solicitar Elim.</span>
              </button>
            ) : (
              <span className="min-h-11 px-3 py-1.5 rounded-xl bg-amber-100 text-amber-950 border border-amber-300 text-xs font-bold flex items-center space-x-1">
                <Clock className="w-3.5 h-3.5 text-amber-800" aria-hidden="true" />
                <span>Eliminación en espera</span>
              </span>
            )
          )}
        </div>

        <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto sm:justify-end">
          {isWizardMode && wizardStep > 1 && (
            <button
              type="button"
              id="btn-wizard-prev"
              onClick={onPreviousStep}
              aria-label="Anterior"
              className="min-h-11 px-3 py-2 rounded-lg bg-white hover:bg-slate-50 border border-[var(--border-control)] text-slate-800 text-sm font-medium transition-colors motion-reduce:transition-none flex items-center justify-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Anterior</span>
            </button>
          )}

          <button
            type="button"
            id="btn-cancel-reservation"
            aria-label="Cancelar y cerrar formulario de reserva"
            onClick={onClose}
            className="min-h-11 px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 border border-[var(--border-control)] text-slate-700 text-sm font-medium transition-colors motion-reduce:transition-none cursor-pointer"
          >
            Cancelar
          </button>

          {isWizardMode && wizardStep < 5 ? (
            <button
              id="btn-wizard-next"
              key="wizard-next"
              type="button"
              aria-describedby={nextStepHint ? 'reservation-next-step-hint' : undefined}
              aria-label={wizardStep === 1 ? 'Siguiente: Fecha y espacio' : wizardStep === 2 ? 'Siguiente: Solicitante' : wizardStep === 3 && showResourcesStep ? 'Siguiente: Recursos' : 'Revisar reserva'}
              disabled={
                wizardStep === 1
                  ? !isStep1Completed
                  : wizardStep === 2
                  ? (!isStep2Completed || !timeValidation.isValid)
                  : wizardStep === 3
                  ? !isStep3Completed
                  : wizardStep === 4
                  ? !isStep4Completed
                  : false
              }
              onClick={onNextStep}
              className={`min-h-11 min-w-0 flex-1 px-4 py-2.5 rounded-lg text-sm font-semibold transition-colors motion-reduce:transition-none flex items-center justify-center gap-1.5 sm:flex-none ${
                (wizardStep === 1
                  ? !isStep1Completed
                  : wizardStep === 2
                  ? (!isStep2Completed || !timeValidation.isValid)
                  : wizardStep === 3
                  ? !isStep3Completed
                  : wizardStep === 4
                  ? !isStep4Completed
                  : false)
                  ? 'bg-slate-200 border border-slate-300 text-slate-600 cursor-not-allowed shadow-none'
                  : 'bg-blue-700 hover:bg-blue-800 text-white cursor-pointer shadow-xs'
              }`}
            >
              <span className="sm:hidden">{(wizardStep === 4 || (wizardStep === 3 && !showResourcesStep)) ? 'Revisar reserva' : 'Siguiente'}</span>
              <span className="hidden sm:inline">
                {wizardStep === 1
                  ? 'Siguiente: Fecha y espacio'
                  : wizardStep === 2
                  ? 'Siguiente: Solicitante'
                  : wizardStep === 3 && showResourcesStep
                  ? 'Siguiente: Recursos'
                  : 'Revisar reserva'}
              </span>
              <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          ) : (
            <button
              id="btn-submit-reservation"
              key="submit-reservation"
              type="submit"
              aria-busy={isSubmitting}
              aria-label={draftMode ? 'Aplicar cambios a la importación' : 'Confirmar y guardar reserva de espacio'}
              title={isSubmitBlocked && disabledSubmitReason ? disabledSubmitReason : undefined}
              disabled={isSubmitBlocked}
              className={`min-h-11 min-w-0 flex-1 px-4 py-2.5 rounded-lg text-sm font-semibold transition-colors motion-reduce:transition-none sm:flex-none ${
                isFormSubmitDisabled || (isEditingExisting && !canModifyReservation)
                  ? 'bg-slate-200 border border-slate-300 text-slate-600 cursor-not-allowed shadow-none'
                  : (conflicts.length > 0 || candidateConflictDates.length > 0) && !allowConflictOverride
                  ? 'bg-rose-700 hover:bg-rose-800 text-white cursor-pointer shadow-xs'
                  : isDuplicating
                  ? 'bg-indigo-700 hover:bg-indigo-800 text-white cursor-pointer shadow-xs'
                  : 'bg-blue-700 hover:bg-blue-800 text-white cursor-pointer shadow-xs'
              }`}
            >
              {isSubmitting ? (
                <span className="flex items-center justify-center space-x-1.5">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  <span>Guardando reserva...</span>
                </span>
              ) : isEditingExisting && !canModifyReservation
                ? 'Solo administradores o coordinadores pueden editar'
                : !timeValidation.isValid
                ? 'Revisa la hora de término'
                : enableSingleSecondSpace && !singleSecondTimeValidation.isValid
                ? 'Revisa el horario del segundo espacio'
                : (conflicts.length > 0 || candidateConflictDates.length > 0) && !allowConflictOverride
                ? (candidateConflictDates.length > 1 ? `Resolver conflictos (${candidateConflictDates.length} días)` : 'Revisa el conflicto de horario')
                : draftMode
                ? 'Aplicar cambios a la importación'
                : isDuplicating
                ? (bookingMode === 'specific' && generateFullSeries
                    ? (specificDates.length === 0
                        ? 'Sin fechas seleccionadas (0)'
                        : `Guardar Copia (${enableSingleSecondSpace ? specificDates.length * 2 : specificDates.length} ${specificDates.length === 1 ? 'Reserva' : 'Reservas'})`)
                    : bookingMode === 'pattern' && generateFullSeries
                    ? (generatedDates.length === 0
                        ? 'Sin sesiones válidas (0)'
                        : `Guardar Copia (${enableSingleSecondSpace ? generatedDates.length * 2 : generatedDates.length} ${generatedDates.length === 1 ? 'Sesión' : 'Sesiones'})`)
                    : enableSingleSecondSpace
                    ? 'Guardar Copia (2 Espacios)'
                    : 'Guardar Reserva Duplicada')
                : replacementMode
                ? 'Confirmar reemplazo'
                : editingReservation
                ? 'Guardar Cambios'
                : bookingMode === 'specific' && generateFullSeries
                ? (specificDates.length === 0
                    ? 'Sin fechas seleccionadas (0)'
                    : `Guardar serie (${enableSingleSecondSpace ? specificDates.length * 2 : specificDates.length} reservas)`)
                : bookingMode === 'pattern' && generateFullSeries
                ? (generatedDates.length === 0
                    ? 'Sin sesiones válidas (0)'
                    : `Guardar serie (${enableSingleSecondSpace ? generatedDates.length * 2 : generatedDates.length} reservas)`)
                : enableSingleSecondSpace
                ? 'Guardar reserva (2 espacios)'
                : 'Guardar reserva'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
