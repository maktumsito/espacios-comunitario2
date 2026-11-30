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
  setWizardStep: React.Dispatch<React.SetStateAction<1 | 2 | 3 | 4 | 5>>;
  scrollToModalTop: () => void;
  onClose: () => void;
  validateStep1: (showFeedback: boolean) => boolean;
  validateStep2: (showFeedback: boolean) => boolean;
  validateStep3?: (showFeedback: boolean) => boolean;
  validateStep4?: (showFeedback: boolean) => boolean;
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
  formData,
  setFormData,
  setDescargarCartaAlCrear,
  setShowCommitmentLetterModal,
  isWizardMode,
  wizardStep,
  setWizardStep,
  scrollToModalTop,
  onClose,
  validateStep1,
  validateStep2,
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
  validateStep3,
  validateStep4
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
    <div className="space-y-2">
      {submitBlockedHint && (
        <p id="reservation-next-step-hint" role="status" className="text-sm text-slate-700">
          {submitBlockedHint}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">
          {/* Botón Duplicar Reserva */}
          {editingReservation && !isDuplicating && (
            <button
              type="button"
              id="btn-modal-duplicate-reservation"
              onClick={handleDuplicateReservation}
              className="px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-xs font-bold shadow-xs transition flex items-center space-x-1.5 cursor-pointer"
              title="Crear una copia de esta reserva manteniendo responsable, contacto y datos"
            >
              <Copy className="w-3.5 h-3.5 text-indigo-600" />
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
                  className="px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-bold shadow-xs transition flex items-center space-x-1.5 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4 text-rose-600" />
                  <span className="hidden sm:inline">Eliminar Reserva</span>
                  <span className="sm:hidden">Eliminar</span>
                </button>
              )
            ) : !editingReservation.solicitudEliminacion ? (
              <button
                type="button"
                id="btn-modal-request-delete"
                onClick={handleDeleteFromModal}
                className="px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-bold shadow-xs transition flex items-center space-x-1.5 cursor-pointer"
                title="Solicitar eliminación (quedará en espera de autorización por un Administrador o Coordinador)"
              >
                <Clock className="w-4 h-4 text-amber-700" />
                <span className="hidden sm:inline">Solicitar Eliminación</span>
                <span className="sm:hidden">Solicitar Elim.</span>
              </button>
            ) : (
              <span className="px-3 py-1.5 rounded-xl bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold flex items-center space-x-1">
                <Clock className="w-3.5 h-3.5 text-amber-700" />
                <span>Eliminación en espera</span>
              </span>
            )
          )}

          {/* Autosave Status Indicator */}
          <div id="autosave-status-indicator" role="status" aria-label={visualSaveState.ariaLabel} className="flex items-center gap-1.5 text-xs text-slate-500 empty:hidden">
            {isAutosaving ? (
              <span className="flex items-center space-x-1 text-blue-600 font-medium">
                <RefreshCw className="w-3 h-3 animate-spin" />
                <span>{visualSaveState.label}</span>
              </span>
            ) : autosaveLastSavedAt ? (
              <span className="flex items-center space-x-1 text-emerald-600 font-medium" title="Borrador local guardado en tu navegador">
                <Check className="w-3 h-3 text-emerald-600" />
                <span>{visualSaveState.label}</span>
              </span>
            ) : hasUnsavedChanges ? (
              <span className="flex items-center space-x-1 text-amber-700 font-medium">
                <Clock className="w-3 h-3 text-amber-600" />
                <span>{visualSaveState.label}</span>
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto sm:justify-end">
          {isWizardMode && wizardStep > 1 && (
            <button
              type="button"
              id="btn-wizard-prev"
              onClick={() => {
                setWizardStep((prev) => (prev > 1 ? ((prev - 1) as 1 | 2 | 3 | 4) : 1));
                scrollToModalTop();
              }}
              aria-label="Anterior"
              className="min-h-11 px-3 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-medium transition-colors flex items-center justify-center gap-1"
            >
              <ChevronLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Anterior</span>
            </button>
          )}

          <button
            type="button"
            id="btn-cancel-reservation"
            aria-label="Cancelar y cerrar formulario de reserva"
            onClick={onClose}
            className="min-h-11 px-3 py-2 rounded-lg text-slate-600 hover:bg-slate-100 text-sm font-medium transition-colors"
          >
            Cancelar
          </button>

          {isWizardMode && wizardStep < 5 ? (
            <button
              id="btn-wizard-next"
              key="wizard-next"
              type="button"
              aria-describedby={nextStepHint ? 'reservation-next-step-hint' : undefined}
              aria-label={wizardStep === 1 ? 'Siguiente: Fecha y espacio' : wizardStep === 2 ? 'Siguiente: Solicitante' : wizardStep === 3 ? 'Siguiente: Recursos' : 'Revisar reserva'}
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
              onClick={(event) => {
                event.preventDefault();
                if (wizardStep === 1) {
                  if (validateStep1 && !validateStep1(true)) return;
                  setWizardStep(2);
                  scrollToModalTop();
                } else if (wizardStep === 2) {
                  if (!timeValidation.isValid) {
                    validateStep2 && validateStep2(true);
                    return;
                  }
                  if (validateStep2 && !validateStep2(true)) return;
                  setWizardStep(3);
                  scrollToModalTop();
                } else if (wizardStep === 3) {
                  if (validateStep3 && !validateStep3(true)) return;
                  setWizardStep(4);
                  scrollToModalTop();
                } else if (wizardStep === 4) {
                  if (validateStep4 && !validateStep4(true)) return;
                  setWizardStep(5);
                  scrollToModalTop();
                }
              }}
              className={`min-h-11 min-w-0 flex-1 px-4 py-2.5 rounded-lg text-white text-sm font-semibold transition-colors flex items-center justify-center gap-1.5 sm:flex-none ${
                (wizardStep === 1
                  ? !isStep1Completed
                  : wizardStep === 2
                  ? (!isStep2Completed || !timeValidation.isValid)
                  : wizardStep === 3
                  ? !isStep3Completed
                  : wizardStep === 4
                  ? !isStep4Completed
                  : false)
                  ? 'bg-slate-300 text-slate-500 cursor-not-allowed shadow-none'
                  : 'bg-blue-600 hover:bg-blue-700 cursor-pointer'
              }`}
            >
              <span className="sm:hidden">{wizardStep === 4 ? 'Revisar reserva' : 'Siguiente'}</span>
              <span className="hidden sm:inline">
                {wizardStep === 1
                  ? 'Siguiente: Fecha y espacio'
                  : wizardStep === 2
                  ? 'Siguiente: Solicitante'
                  : wizardStep === 3
                  ? 'Siguiente: Recursos'
                  : 'Revisar reserva'}
              </span>
              <ChevronRight className="w-4 h-4 shrink-0" />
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
              className={`min-h-11 min-w-0 flex-1 px-4 py-2.5 rounded-lg text-white text-sm font-semibold transition-colors sm:flex-none ${
                isFormSubmitDisabled || (isEditingExisting && !canModifyReservation)
                  ? 'bg-slate-400 opacity-60 cursor-not-allowed shadow-none'
                  : (conflicts.length > 0 || candidateConflictDates.length > 0) && !allowConflictOverride
                  ? 'bg-rose-600 hover:bg-rose-700 cursor-pointer'
                  : isDuplicating
                  ? 'bg-indigo-600 hover:bg-indigo-700 cursor-pointer'
                  : 'bg-blue-600 hover:bg-blue-700 cursor-pointer'
              }`}
            >
              {isSubmitting ? (
                <span className="flex items-center justify-center space-x-1.5">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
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
