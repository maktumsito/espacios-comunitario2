import { AdditionalSpacesEditor } from './AdditionalSpacesEditor';
import { additionalScheduleSlots } from '../utils/recurringSchedule';
import type { AdditionalSpaceSlot } from '../types';
import { CalendarDateInput } from './common/CalendarDateInput';
import { ReservationSectionHeader } from './ReservationSectionHeader';
import { formatDisplayTitle } from '../utils/reservationVisuals';
import React, { Suspense, useMemo } from 'react';
import {
  MapPin,
  Calendar,
  Clock,
  AlertTriangle,
  KeyRound,
  CheckCircle2,
  Check,
  ShieldCheck,
  Repeat,
  Building2,
  Cake
} from 'lucide-react';
import { Reservation, SpaceInfo, SpaceBlock, UpdateScope } from '../types';
import type { DailyBirthdayLimitViolation } from '../utils/birthdayLimit';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import { timeStringToMinutes } from '../utils/validationUtils';
import { timeToMinutes, formatMinutesToTime, findMaintenanceBlockConflicts } from '../utils/conflictDetector';
import { buildAvailabilityIndex, checkIndexedSingleConflict, type AvailabilityIndex } from '../utils/availabilityIndex';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { RecurrenceScheduleSection, type CustomScheduleSlot } from './RecurrenceScheduleSection';

const SpaceAvailabilityTimeline = lazyWithRetry(
  () => import('./SpaceAvailabilityTimeline').then((m) => ({ default: m.SpaceAvailabilityTimeline })),
  'SpaceAvailabilityTimeline'
);
import { ReservationConflictBanner } from './ReservationConflictBanner';
import { ConflictRecommendation } from '../utils/conflictRecommender';
import { AuthUser, isCoordinatorOrAdmin } from '../services/authService';
import { computeSuggestedEndTime } from '../utils/smartAutofill';

interface ReservationStep2DateTimeProps {
  suggestedMinutes?: number | null;
  isWizardMode: boolean;
  wizardStep: 1 | 2 | 3 | 4 | 5;
  formData: Partial<Reservation>;
  setFormData: React.Dispatch<React.SetStateAction<Partial<Reservation>>>;
  availableSpaces: SpaceInfo[];
  allReservations: Reservation[];
  availabilityIndex?: AvailabilityIndex;
  availabilityReady?: boolean;
  spaceBlocks: readonly SpaceBlock[];
  editingReservation?: Reservation | null;
  isDuplicating: boolean;
  isEditingRecurring: boolean;
  updateScope: UpdateScope;
  affectedReservations: Reservation[];
  isEditingSingleOccurrence: boolean;
  singleDateHolidayInfo: { name: string; isIrrenunciable?: boolean } | null;
  singleDateHalfDayInfo?: { name: string; cutoffTime: string; source: 'official' | 'manual'; legalReference?: string } | null;
  halfDayBlockedSlot?: { fecha: string; halfDay: { name: string; cutoffTime: string; source: 'official' | 'manual'; legalReference?: string } } | null;
  handlePrimaryDateChange: (date: string) => void;
  timeValidation: { isValid: boolean; error?: string };
  // Conflicts & Quick Suggestions
  conflicts: Reservation[];
  candidateConflictDates: readonly string[] | string[];
  mainDuration: number;
  allowConflictOverride: boolean;
  setAllowConflictOverride: (allow: boolean) => void;
  birthdayLimitViolations?: DailyBirthdayLimitViolation[];
  allowBirthdayLimitOverride?: boolean;
  setAllowBirthdayLimitOverride?: (allow: boolean) => void;
  showInlineSuggestions?: boolean;
  setShowInlineSuggestions?: (show: boolean) => void;
  handleShiftImmediatelyAfter: (newStartTime: string) => void;
  handleApplyRecommendation: (rec: ConflictRecommendation) => void;
  handleFindNextAvailableSlot: () => void;
  quickFreeSlots?: ConflictRecommendation[];
  quickAltSpaces?: ConflictRecommendation[];
  setShowConflictDialog: (show: boolean) => void;
  // Schedule Unlock outside regular hours
  loanScheduleCheck: { requiresAuthorization: boolean; reason?: string };
  currentUser?: AuthUser | null;
  extendedAuthKey: string;
  setExtendedAuthKey: (key: string) => void;
  isExtensionAuthorized: boolean;
  // Multi-space optional (2nd space)
  enableSingleSecondSpace: boolean;
  setEnableSingleSecondSpace: (enable: boolean) => void;
  singleSecondSpace: string;
  setSingleSecondSpace: (space: string) => void;
  singleSecondStartTime: string;
  setSingleSecondStartTime: (time: string) => void;
  singleSecondEndTime: string;
  additionalSpaces: AdditionalSpaceSlot[];
  setAdditionalSpaces: (slots: AdditionalSpaceSlot[]) => void;
  setSingleSecondEndTime: (time: string) => void;
  singleSecondTimeValidation: { isValid: boolean; error?: string };
  singleSecondSpaceConflicts: Reservation[];
  handleFindNextSlotForSecondSpace: () => void;
  handleSwitchSecondSpaceToAvailable: () => void;
  // Holiday Authorization
  holidayOverrideKey: string;
  setHolidayOverrideKey: (key: string) => void;
  isHolidayAuthorized: boolean;
  // Booking mode & Recurrence
  bookingMode: 'single' | 'specific' | 'pattern';
  setBookingMode: (mode: 'single' | 'specific' | 'pattern') => void;
  generateFullSeries: boolean;
  setGenerateFullSeries: (gen: boolean) => void;
  specificDates: string[];
  setSpecificDates: React.Dispatch<React.SetStateAction<string[]>>;
  dateInputToAdd: string;
  setDateInputToAdd: (date: string) => void;
  currentCalendarMonth: Date;
  setCurrentCalendarMonth: React.Dispatch<React.SetStateAction<Date>>;
  handleAddSpecificDate: (date: string) => void;
  handleToggleSpecificDate: (date: string) => void;
  handleAddRelativeDays: (days: number) => void;
  specificHolidayAnalysis: any;
  useCustomSchedulesPerDate: boolean;
  setUseCustomSchedulesPerDate: (use: boolean) => void;
  dateSchedules: Record<string, CustomScheduleSlot>;
  handleUpdateDateSchedule: (date: string, field: any, value: any) => void;
  handleCopyDateScheduleToAll: (date: string) => void;
  handleAutoFixDateSchedule: (date: string) => void;
  handleAutoFixAllDatesWithConflicts: () => void;
  handleApplyBaseToAllDates: () => void;
  getDateSlotConflict: (date: string) => any;
  selectedDays: number[];
  setSelectedDays: React.Dispatch<React.SetStateAction<number[]>>;
  toggleDay: (dayNum: number) => void;
  recurrenceStartDate: string;
  setRecurrenceStartDate: (date: string) => void;
  recurrenceEndDate: string;
  setRecurrenceEndDate: (date: string) => void;
  includeHolidaysInSeries: boolean;
  setIncludeHolidaysInSeries: (inc: boolean) => void;
  patternHolidayAnalysis: any;
  useCustomSchedulesPerDay: boolean;
  setUseCustomSchedulesPerDay: (use: boolean) => void;
  daySchedules: Record<number, CustomScheduleSlot>;
  handleUpdateDaySchedule: (day: number, field: any, value: any) => void;
  handleCopyDayScheduleToAll: (day: number) => void;
  handleApplyBaseToAllDays: () => void;
  generatedDates: readonly string[] | string[];
}

export const ReservationStep2DateTime: React.FC<ReservationStep2DateTimeProps> = React.memo(({
  isWizardMode,
  suggestedMinutes,
  wizardStep,
  formData,
  setFormData,
  availableSpaces,
  allReservations,
  availabilityIndex: suppliedAvailabilityIndex,
  availabilityReady = true,
  spaceBlocks,
  editingReservation,
  isDuplicating,
  isEditingRecurring,
  updateScope,
  affectedReservations,
  isEditingSingleOccurrence,
  singleDateHolidayInfo,
  singleDateHalfDayInfo = null,
  halfDayBlockedSlot = null,
  handlePrimaryDateChange,
  timeValidation,
  conflicts,
  candidateConflictDates,
  mainDuration,
  allowConflictOverride,
  setAllowConflictOverride,
  birthdayLimitViolations = [],
  allowBirthdayLimitOverride = false,
  setAllowBirthdayLimitOverride,
  handleShiftImmediatelyAfter,
  handleApplyRecommendation,
  handleFindNextAvailableSlot,
  setShowConflictDialog,
  loanScheduleCheck,
  currentUser,
  extendedAuthKey,
  setExtendedAuthKey,
  isExtensionAuthorized,
  enableSingleSecondSpace,
  setEnableSingleSecondSpace,
  singleSecondSpace,
  setSingleSecondSpace,
  singleSecondStartTime,
  setSingleSecondStartTime,
  singleSecondEndTime,
  additionalSpaces,
  setAdditionalSpaces,
  setSingleSecondEndTime,
  singleSecondSpaceConflicts,
  handleFindNextSlotForSecondSpace,
  handleSwitchSecondSpaceToAvailable,
  holidayOverrideKey,
  setHolidayOverrideKey,
  isHolidayAuthorized,
  bookingMode,
  setBookingMode,
  generateFullSeries,
  setGenerateFullSeries,
  specificDates,
  setSpecificDates,
  dateInputToAdd,
  setDateInputToAdd,
  currentCalendarMonth,
  setCurrentCalendarMonth,
  handleAddSpecificDate,
  handleToggleSpecificDate,
  handleAddRelativeDays,
  specificHolidayAnalysis,
  useCustomSchedulesPerDate,
  setUseCustomSchedulesPerDate,
  dateSchedules,
  handleUpdateDateSchedule,
  handleCopyDateScheduleToAll,
  handleAutoFixDateSchedule,
  handleAutoFixAllDatesWithConflicts,
  handleApplyBaseToAllDates,
  getDateSlotConflict,
  selectedDays,
  setSelectedDays,
  toggleDay,
  recurrenceStartDate,
  setRecurrenceStartDate,
  recurrenceEndDate,
  setRecurrenceEndDate,
  includeHolidaysInSeries,
  setIncludeHolidaysInSeries,
  patternHolidayAnalysis,
  useCustomSchedulesPerDay,
  setUseCustomSchedulesPerDay,
  daySchedules,
  handleUpdateDaySchedule,
  handleCopyDayScheduleToAll,
  handleApplyBaseToAllDays,
  generatedDates
}) => {
  const showStep2 = !isWizardMode || wizardStep === 2;
  const step2AvailabilityIndex = useMemo(
    () => (showStep2 && availabilityReady ? (suppliedAvailabilityIndex ?? buildAvailabilityIndex(allReservations)) : null),
    [showStep2, availabilityReady, suppliedAvailabilityIndex, allReservations]
  );
  const roomAvailabilityStatuses = useMemo(() => {
    if (!showStep2 || !availabilityReady || !step2AvailabilityIndex || !formData.fecha || !formData.horaInicio || !formData.horaFin || !timeValidation.isValid || availableSpaces.length <= 1) {
      return [];
    }
    return availableSpaces.map((sp) => {
      const candidate = {
        fecha: formData.fecha!,
        horaInicio: formData.horaInicio!,
        horaFin: formData.horaFin!,
        espacio: sp.name,
        terminaDiaSiguiente: Boolean(formData.terminaDiaSiguiente),
      };
      const roomConflicts = checkIndexedSingleConflict(step2AvailabilityIndex, candidate, editingReservation?.id);
      const blocked = findMaintenanceBlockConflicts([candidate], spaceBlocks).length > 0;
      const isFree = !blocked && roomConflicts.length === 0;
      const roomStatus = blocked
        ? 'Bloqueado por mantención'
        : isFree
        ? 'Disponible en este horario'
        : `Ocupado (${roomConflicts.length} tope)`;
      return { sp, isFree, roomStatus };
    });
  }, [
    showStep2,
    availabilityReady,
    step2AvailabilityIndex,
    formData.fecha,
    formData.horaInicio,
    formData.horaFin,
    formData.terminaDiaSiguiente,
    timeValidation.isValid,
    availableSpaces,
    editingReservation?.id,
    spaceBlocks
  ]);

  if (!showStep2) {
    return null;
  }

  return (
    <div id="wizard-step-section-2" className="scroll-mt-14 space-y-4">
      <ReservationSectionHeader title="2. Fecha y espacio" description="Elige dónde y cuándo se realizará. Si se repite, indica las fechas." icon={<MapPin className="h-4 w-4" />} />

      {/* Topamiento Conflict Banner if detected with Instant 1-Click Resolution */}
      {availabilityReady && <ReservationConflictBanner
        conflicts={conflicts}
        candidateConflictDates={candidateConflictDates}
        formData={formData}
        mainDuration={mainDuration}
        allReservations={allReservations}
        availableSpaces={availableSpaces}
        editingReservation={editingReservation}
        allowConflictOverride={allowConflictOverride}
        canOverrideConflicts={isCoordinatorOrAdmin(currentUser)}
        setAllowConflictOverride={setAllowConflictOverride}
        onOpenConflictDialog={() => setShowConflictDialog(true)}
        onShiftImmediatelyAfter={handleShiftImmediatelyAfter}
        onApplyRecommendation={handleApplyRecommendation}
        onFindNextAvailableSlot={handleFindNextAvailableSlot}
      />}

      {availabilityReady && birthdayLimitViolations.length > 0 && (
        <div
          id="birthday-limit-warning-banner"
          role="status"
          className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 text-amber-950 space-y-2.5 shadow-xs"
        >
          <div className="flex items-start gap-2.5">
            <Cake className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1 flex-1 text-xs">
              <p className="font-bold text-amber-950">
                Límite diario de cumpleaños alcanzado (máximo 2 por día en el centro)
              </p>
              <ul className="space-y-0.5 text-amber-900">
                {birthdayLimitViolations.slice(0, 4).map((v) => (
                  <li key={v.fecha}>
                    • <strong>{formatDateDDMMYYYY(v.fecha)}</strong>: ya hay {v.existingCount} cumpleaños registrados
                    {v.existingReservations.length > 0
                      ? ` (${v.existingReservations.map((r) => formatDisplayTitle(r.espacio)).join(', ')})`
                      : ''}.
                  </li>
                ))}
                {birthdayLimitViolations.length > 4 && (
                  <li>• y {birthdayLimitViolations.length - 4} fecha(s) adicional(es).</li>
                )}
              </ul>
              <p className="text-amber-900">
                Para continuar, elige otra fecha o cambia el tipo de actividad.
              </p>
            </div>
          </div>
          {isCoordinatorOrAdmin(currentUser) && setAllowBirthdayLimitOverride && (
            <label className="flex items-center gap-2 pt-2 border-t border-amber-200 text-xs font-semibold text-amber-950 cursor-pointer">
              <input
                id="checkbox-override-birthday-limit"
                type="checkbox"
                checked={allowBirthdayLimitOverride}
                onChange={(e) => setAllowBirthdayLimitOverride(e.target.checked)}
                className="w-4 h-4 rounded text-amber-600 focus:ring-amber-500"
              />
              <span>Autorizar excepción de límite diario de cumpleaños ({currentUser?.role})</span>
            </label>
          )}
        </div>
      )}

      {/* Row 3: Espacio, Fecha y Horarios */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="space-y-1.5 sm:col-span-2">
          <label htmlFor="input-reserva-espacio" className="font-semibold text-slate-700 flex items-center space-x-1.5">
            <MapPin className="w-3.5 h-3.5 text-blue-500" />
            <span>Espacio Requerido *</span>
          </label>
          <select
            id="input-reserva-espacio"
            aria-label="Espacio Requerido"
            value={formData.espacio || availableSpaces[0]?.name}
            onChange={(e) => {
              const espacio = e.target.value;
              setFormData(prev => ({ ...prev, espacio }));
              // Custom schedules take precedence over the base space when saving.
              // Keep their primary room in sync with an explicit main-space change.
              if (!isEditingSingleOccurrence) {
                if (useCustomSchedulesPerDate) Object.keys(dateSchedules).forEach(date =>
                  handleUpdateDateSchedule(date, 'espacio', espacio));
                if (useCustomSchedulesPerDay) Object.keys(daySchedules).forEach(day =>
                  handleUpdateDaySchedule(Number(day), 'espacio', espacio));
              }
            }}
            className="w-full min-h-11 px-3.5 py-2.5 bg-white border border-[var(--border-control)] rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 shadow-xs font-bold cursor-pointer"
          >
            {formData.espacio && !availableSpaces.some((s) => s.name === formData.espacio) && (
              <option value={formData.espacio}>
                {formData.espacio} (Inactivo)
              </option>
            )}
            {availableSpaces.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5 sm:col-span-2">
          <label htmlFor="input-reserva-fecha" className="font-semibold text-slate-700 flex items-center justify-between">
            <span className="flex items-center space-x-1.5">
              <Calendar className="w-3.5 h-3.5 text-blue-500" />
              <span>
                {isEditingRecurring && updateScope !== 'single'
                  ? 'Fecha Base de la Serie'
                  : isEditingSingleOccurrence
                  ? 'Fecha de esta Ocurrencia *'
                  : bookingMode === 'specific'
                  ? 'Fecha Principal / Inicial *'
                  : bookingMode === 'pattern'
                  ? 'Fecha Inicio Serie *'
                  : 'Fecha *'}
              </span>
            </span>
            {singleDateHolidayInfo && (
              <span className="text-[10px] font-bold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full border border-rose-200 flex items-center space-x-1">
                <span>🇨🇱</span>
                <span>Feriado: {singleDateHolidayInfo.name}</span>
              </span>
            )}
            {!singleDateHolidayInfo && singleDateHalfDayInfo && (
              <span className="text-[11px] font-semibold text-amber-800 flex items-center gap-1 tabular-nums">
                <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>Media jornada · cierre {singleDateHalfDayInfo.cutoffTime}</span>
              </span>
            )}
          </label>
          <CalendarDateInput
            id="input-reserva-fecha"
            aria-label="Fecha de la reserva"
            required
            disabled={isEditingRecurring && updateScope !== 'single'}
            value={formData.fecha || ''}
            onValueChange={(dateValue) => handlePrimaryDateChange(dateValue)}
            className={`w-full min-h-11 px-3.5 py-2.5 rounded-xl font-mono focus:outline-none focus:ring-2 shadow-xs ${
              isEditingRecurring && updateScope !== 'single'
                ? 'bg-slate-100 text-slate-700 cursor-not-allowed border border-[var(--border-control)] font-bold'
                : singleDateHolidayInfo
                ? 'bg-white border-rose-500 ring-1 ring-rose-500 focus:ring-rose-500 text-slate-900'
                : singleDateHalfDayInfo
                ? 'bg-white border-amber-500 ring-1 ring-amber-400 focus:ring-amber-500 text-slate-900'
                : 'bg-white border-[var(--border-control)] focus:ring-blue-600 text-slate-900'
            }`}
          />
          {isEditingRecurring && updateScope !== 'single' ? (
            <p className="text-[11px] text-indigo-700 font-medium">
              Modificación por lote ({affectedReservations.length} reservas): Los cambios se aplicarán a las fechas disponibles del alcance seleccionado. Las fechas con topes se omitirán y sus sesiones se conservarán sin cambios.
            </p>
          ) : isEditingSingleOccurrence ? (
            <p className="text-[11px] text-indigo-700 font-medium">
              Puedes mover esta ocurrencia a otra fecha si es necesario. El resto de la serie conservará sus fechas originales.
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5 sm:col-span-2">
          <label htmlFor="input-reserva-inicio" className="font-semibold text-slate-800 flex items-center justify-between">
            <span className="flex items-center space-x-1.5">
              <Clock className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>Hora Inicio *</span>
            </span>
            <span className="text-[10px] font-normal text-slate-600">
              Estándar: 08:30
            </span>
          </label>
          <input
            id="input-reserva-inicio"
            aria-label="Hora de inicio de la reserva"
            type="time"
            required
            value={formData.horaInicio || '08:30'}
            onChange={(e) => {
              const newStart = e.target.value;
              setFormData(prev => ({
                ...prev,
                horaInicio: newStart
              }));
            }}
            className={`w-full min-h-11 px-3.5 py-2.5 bg-white border rounded-xl text-slate-900 font-mono focus:outline-none focus:ring-2 shadow-xs font-bold ${
              !timeValidation.isValid
                ? 'border-rose-500 bg-rose-50/30 text-rose-950 focus:ring-rose-500'
                : 'border-[var(--border-control)] focus:ring-blue-600'
            }`}
          />
          <p className="text-[10px] text-slate-600">
            Carga predeterminada desde las 08:30. Si requiere un horario más temprano, ingréselo de manera manual.
          </p>
        </div>

        <div className="space-y-1.5 sm:col-span-2">
          <label htmlFor="input-reserva-fin" className="font-semibold text-slate-800 flex items-center space-x-1.5">
            <Clock className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
            <span>Hora Término *</span>
          </label>
          <input
            id="input-reserva-fin"
            aria-label="Hora de término de la reserva"
            type="time"
            required
            value={formData.horaFin || '11:00'}
            onChange={(e) => {
              const newEnd = e.target.value;
              setFormData(prev => ({
                ...prev,
                horaFin: newEnd
              }));
              if (enableSingleSecondSpace) {
                setSingleSecondStartTime(newEnd);
                try {
                  const endMin = timeToMinutes(newEnd);
                  const eNext = Math.min(1439, endMin + 30);
                  setSingleSecondEndTime(formatMinutesToTime(eNext));
                } catch {
                  // ignore
                }
              }
            }}
            className={`w-full min-h-11 px-3.5 py-2.5 bg-white border rounded-xl text-slate-900 font-mono focus:outline-none focus:ring-2 shadow-xs font-bold ${
              !timeValidation.isValid
                ? 'border-rose-500 bg-rose-50/30 text-rose-950 focus:ring-rose-500'
                : 'border-[var(--border-control)] focus:ring-blue-600'
            }`}
          />
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[10px] text-slate-600 mr-0.5">Duración rápida:</span>
            {!!suggestedMinutes && formData.horaInicio && !formData.terminaDiaSiguiente && (
              <button type="button" className="min-h-11 rounded-md border border-[var(--border-control)] bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100 cursor-pointer"
                onClick={() => setFormData(prev => ({ ...prev, horaFin: computeSuggestedEndTime(prev.horaInicio!, suggestedMinutes) }))}>
                Fin sugerido {computeSuggestedEndTime(formData.horaInicio, suggestedMinutes)}
              </button>
            )}
            {([60, 90, 120, 180] as const).map((mins) => (
              <button
                key={mins}
                type="button"
                onClick={() => {
                  const sMin = timeToMinutes(formData.horaInicio || '08:30');
                  const nextEnd = formatMinutesToTime(Math.min(23 * 60 + 45, sMin + mins));
                  setFormData((prev) => ({ ...prev, horaFin: nextEnd }));
                }}
                className="min-h-11 rounded-md border border-[var(--border-control)] bg-slate-50 hover:bg-blue-50 hover:border-blue-600 hover:text-blue-800 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition motion-reduce:transition-none cursor-pointer"
              >
                +{mins === 90 ? '1.5h' : `${mins / 60}h`}
              </button>
            ))}
          </div>
        </div>

        {!timeValidation.isValid && (
          <div
            id="time-validation-error-message"
            role="alert"
            className="sm:col-span-4 p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-center space-x-2.5 shadow-2xs animate-fadeIn motion-reduce:animate-none font-semibold"
          >
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
            <span>⚠️ {timeValidation.error || 'La hora de término debe ser posterior a la de inicio.'}</span>
          </div>
        )}

        {/* QUICK VISUAL ROOM AVAILABILITY STRIP FOR CHOSEN DATE & TIME */}
        {availabilityReady && formData.fecha && formData.horaInicio && formData.horaFin && timeValidation.isValid && availableSpaces.length > 1 && (
          <div className="sm:col-span-4 rounded-xl border border-slate-200 bg-white p-3 space-y-2 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-slate-800 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                <span>Estado de salas para {formatDateDDMMYYYY(formData.fecha)} ({formData.horaInicio}–{formData.horaFin})</span>
              </span>
              <span className="text-[11px] text-slate-600">Clic en una sala verde para elegirla</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {roomAvailabilityStatuses.map(({ sp, isFree, roomStatus }) => {
                const isSelected = (formData.espacio || availableSpaces[0]?.name) === sp.name;
                return (
                  <button
                    key={sp.id}
                    type="button"
                    onClick={() => {
                      setFormData((prev) => ({ ...prev, espacio: sp.name }));
                      if (!isEditingSingleOccurrence) {
                        if (useCustomSchedulesPerDate) Object.keys(dateSchedules).forEach((date) => handleUpdateDateSchedule(date, 'espacio', sp.name));
                        if (useCustomSchedulesPerDay) Object.keys(daySchedules).forEach((day) => handleUpdateDaySchedule(Number(day), 'espacio', sp.name));
                      }
                    }}
                    className={`min-h-11 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer ${
                      isSelected
                        ? 'border-blue-700 bg-blue-700 text-white shadow-xs'
                        : isFree
                        ? 'border-emerald-600 bg-emerald-50/70 text-emerald-950 hover:bg-emerald-100'
                        : 'border-rose-500 bg-rose-50/60 text-rose-900 opacity-85 hover:opacity-100'
                    }`}
                    title={`${sp.name}${sp.capacity ? ` (Cap. ${sp.capacity})` : ''} · ${roomStatus}`}
                  >
                    <span className={`h-2 w-2 rounded-full shrink-0 ${isSelected ? 'bg-white' : isFree ? 'bg-emerald-600' : 'bg-rose-600'}`} />
                    <span>{formatDisplayTitle(sp.name)}</span>
                    {sp.capacity && (
                      <span className={`text-[10px] font-mono ${isSelected ? 'text-blue-100' : 'text-slate-600'}`}>
                        ({sp.capacity})
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Visual Real-Time Availability Timeline & Slot Advisor */}
        {availabilityReady && <div className="sm:col-span-4">
          <Suspense fallback={<div className="h-24 animate-pulse motion-reduce:animate-none rounded-xl border border-slate-200 bg-slate-50" />}>
            <SpaceAvailabilityTimeline
              space={formData.espacio || availableSpaces[0]?.name || ''}
              date={formData.fecha || editingReservation?.fecha || ''}
              currentStartTime={formData.horaInicio || '08:30'}
              currentEndTime={formData.horaFin || '09:30'}
              allReservations={allReservations}
              spaceBlocks={spaceBlocks}
              excludeReservationId={editingReservation?.id}
              terminaDiaSiguiente={Boolean(formData.terminaDiaSiguiente)}
              onSelectTimeRange={(start, end) => {
                setFormData(prev => ({
                  ...prev,
                  horaInicio: start,
                  horaFin: end
                }));
              }}
            />
          </Suspense>
        </div>}

        {/* Banner y Control de Desbloqueo de Horario: Aparece AUTOMÁTICAMENTE solo cuando el horario está fuera del horario normal (08:30 a 22:00 hrs) */}
        {loanScheduleCheck.requiresAuthorization && (
          <div
            id="banner-desbloqueo-horario"
            className="sm:col-span-4 p-3.5 rounded-xl bg-amber-50/95 border border-amber-300 space-y-3 shadow-2xs animate-fadeIn motion-reduce:animate-none"
          >
            <div className="flex items-start space-x-2.5">
              <KeyRound className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <p className="font-bold text-amber-950 text-xs flex items-center space-x-1.5">
                    <span>🔓 Desbloqueo de Horario (Fuera de Rango Normal 08:30 a 22:00 hrs)</span>
                  </p>
                  {isCoordinatorOrAdmin(currentUser) && (
                    <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                      Perfil {currentUser?.role || 'Admin'} con facultad de desbloqueo
                    </span>
                  )}
                </div>
                <p className="text-amber-800 text-[11.5px] leading-relaxed">
                  {loanScheduleCheck.reason} Este horario opera fuera de la franja regular (08:30 a 22:00 hrs) y requiere desbloqueo oficial para registrarse.
                </p>
              </div>
            </div>

            {/* Opción adicional cuando el horario es nocturno o cruza medianoche */}
            {(formData.terminaDiaSiguiente || (timeStringToMinutes(formData.horaInicio || '') >= 18 * 60)) && (
              <div className="p-2 bg-white/80 rounded-lg border border-amber-200 flex items-center justify-between">
                <label htmlFor="checkbox-termina-dia-siguiente" className="flex items-center space-x-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    id="checkbox-termina-dia-siguiente"
                    checked={Boolean(formData.terminaDiaSiguiente)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setFormData((prev) => ({ ...prev, terminaDiaSiguiente: checked }));
                    }}
                    className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-slate-300 cursor-pointer"
                  />
                  <span className="text-xs font-semibold text-slate-700">
                    La actividad finaliza al día siguiente (+1 día / cruza medianoche)
                  </span>
                </label>
                {formData.terminaDiaSiguiente && (
                  <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md flex items-center space-x-1">
                    <span>🌙</span>
                    <span>Cruza medianoche</span>
                  </span>
                )}
              </div>
            )}

            <div className="pt-2 border-t border-amber-200/80 space-y-2.5">
              {isCoordinatorOrAdmin(currentUser) ? (
                <>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <label htmlFor="input-clave-extension" className="text-xs font-semibold text-amber-950 flex items-center space-x-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-amber-700" />
                      <span>Clave de autorización de horario extendido *:</span>
                    </label>
                    <div className="flex items-center space-x-2">
                      <input
                        id="input-clave-extension"
                        type="password"
                        placeholder="Ingresa clave de autorización"
                        value={extendedAuthKey}
                        onChange={(e) => setExtendedAuthKey(e.target.value)}
                        className={`min-h-11 px-3 py-1.5 text-xs font-mono bg-white border rounded-lg focus:outline-none focus:ring-2 w-44 shadow-2xs ${
                          isExtensionAuthorized
                            ? 'border-emerald-600 ring-1 ring-emerald-600 text-emerald-950 font-bold'
                            : 'border-[var(--border-control)] focus:ring-amber-600 text-slate-900'
                        }`}
                      />
                      {isExtensionAuthorized ? (
                        <span className="text-emerald-800 bg-emerald-100 border border-emerald-300 text-[11px] font-bold px-2 py-1 rounded-md flex items-center space-x-1 shadow-2xs">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Autorizado</span>
                        </span>
                      ) : (
                        <span className="text-amber-800 bg-amber-100 border border-amber-300 text-[11px] font-semibold px-2 py-1 rounded-md">
                          Autorización requerida
                        </span>
                      )}
                    </div>
                  </div>

                  {isExtensionAuthorized ? (
                    <p className="text-[11px] text-emerald-700 font-semibold flex items-center space-x-1 bg-emerald-50/80 p-2 rounded-lg border border-emerald-200">
                      <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>
                        Horario extendido autorizado por {currentUser?.name || currentUser?.username || 'Coordinador/Admin'}.
                      </span>
                    </p>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-amber-100/60 p-2 rounded-lg border border-amber-200">
                      <p className="text-[11px] text-amber-900">
                        Autoriza este horario fuera de la franja habitual (08:30 a 22:00 hrs) para continuar.
                      </p>
                      <button
                        type="button"
                        onClick={() => setExtendedAuthKey('ccd2026')}
                        className="min-h-11 text-xs text-indigo-800 bg-white hover:bg-indigo-50 border border-[var(--border-control)] font-bold px-3 py-1.5 rounded-lg transition motion-reduce:transition-none shadow-2xs cursor-pointer whitespace-nowrap"
                      >
                        Autorizar con perfil {currentUser?.role || 'Admin'}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs font-medium text-amber-950 bg-amber-100/70 p-2.5 rounded-lg border border-amber-200">
                  Este horario está fuera de la franja habitual (08:30 a 22:00 hrs). Ajusta las horas dentro de ese rango o solicita a un Administrador o Coordinador que autorice y registre la reserva.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {(!editingReservation || isDuplicating) && !(bookingMode === 'specific' && useCustomSchedulesPerDate) && !(bookingMode === 'pattern' && useCustomSchedulesPerDay) && (
        <div className="p-3.5 bg-blue-50/70 rounded-2xl border border-blue-200 space-y-3">
          <div>
            <h4 className="font-bold text-xs text-slate-800">Espacios y tramos adicionales</h4>
            <p className="text-[11px] text-slate-600">Agrega todos los espacios o tramos que necesites, cada uno con su propio horario.{bookingMode !== 'single' && ' Se aplicarán a cada fecha seleccionada.'}</p>
          </div>
          <AdditionalSpacesEditor
            slots={additionalScheduleSlots({ horaInicio: '', horaFin: '', hasSecondSlot: enableSingleSecondSpace, secondEspacio: singleSecondSpace, secondHoraInicio: singleSecondStartTime, secondHoraFin: singleSecondEndTime, additionalSlots: additionalSpaces })}
            onChange={slots => {
              const [second, ...remaining] = slots;
              setEnableSingleSecondSpace(Boolean(second));
              if (second) {
                setSingleSecondSpace(second.espacio);
                setSingleSecondStartTime(second.horaInicio);
                setSingleSecondEndTime(second.horaFin);
              }
              setAdditionalSpaces(remaining);
            }}
            availableSpaces={availableSpaces} baseSpace={formData.espacio} baseEnd={formData.horaFin}
            participants={formData.cantidadParticipantes} allowOvernight={formData.terminaDiaSiguiente}
          />
          {availabilityReady && singleSecondSpaceConflicts.length > 0 && (
            <div className="space-y-2 text-xs text-rose-800">
              <p>El segundo espacio está ocupado en el horario seleccionado.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={handleFindNextSlotForSecondSpace} className="min-h-11 rounded-lg border border-rose-500 bg-rose-100 px-3 py-2 font-semibold hover:bg-rose-200 cursor-pointer">Buscar horario libre</button>
                <button type="button" onClick={handleSwitchSecondSpaceToAvailable} className="min-h-11 rounded-lg border border-emerald-600 bg-emerald-100 px-3 py-2 font-semibold text-emerald-900 hover:bg-emerald-200 cursor-pointer">Cambiar a sala disponible</button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SINGLE DATE HOLIDAY BANNER & CCD AUTHORIZATION */}
      {singleDateHolidayInfo && bookingMode === 'single' && (
        <div className="p-4 rounded-2xl bg-gradient-to-r from-rose-50 to-amber-50 border-2 border-rose-300 text-rose-950 space-y-3 shadow-xs">
          <div className="flex items-start space-x-3">
            <div className="p-2.5 bg-rose-200/80 text-rose-900 rounded-xl mt-0.5 shrink-0 text-xl flex items-center justify-center">
              🇨🇱
            </div>
            <div className="flex-1 space-y-1">
              <div className="flex items-center space-x-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wide text-rose-900">
                  Feriado Nacional en Chile: {singleDateHolidayInfo.name}
                </h4>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-200 text-rose-900">
                  {singleDateHolidayInfo.isIrrenunciable ? 'Feriado Irrenunciable' : 'Día Inhábil Oficial'}
                </span>
              </div>
              <p className="text-xs text-rose-800 leading-relaxed">
                La fecha seleccionada ({formatDateDDMMYYYY(formData.fecha || editingReservation?.fecha || '')}) es un día feriado en Chile.
                Por defecto las reservas en días feriados están <strong>bloqueadas/omitidas</strong>.
                Para autorizar el uso excepcional de este espacio en feriado, debes ingresar la clave especial <strong>CCD</strong>.
              </p>
            </div>
          </div>

          {/* Clave CCD Authorization Input */}
          <div className="pt-2 border-t border-rose-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center space-x-2 text-xs font-bold text-rose-900">
              <KeyRound className="w-4 h-4 text-rose-700 shrink-0" />
              <span>Clave de Autorización para Feriados (CCD):</span>
            </div>
            <div className="flex items-center space-x-2">
              <input
                id="input-reserva-clave-ccd"
                type="password"
                placeholder="Ingresa clave CCD"
                value={holidayOverrideKey}
                onChange={(e) => setHolidayOverrideKey(e.target.value)}
                aria-describedby="holiday-feedback-status"
                className="min-h-11 px-3 py-1.5 bg-white border border-[var(--border-control)] rounded-xl text-xs font-mono font-bold tracking-wider text-slate-900 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-rose-500 w-44 shadow-2xs"
              />
              {isHolidayAuthorized ? (
                <span id="holiday-feedback-status" className="flex items-center space-x-1 text-emerald-800 bg-emerald-100 px-2.5 py-1 rounded-xl text-[11px] font-bold border border-emerald-300 shadow-2xs">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Feriado Autorizado</span>
                </span>
              ) : (
                <span id="holiday-feedback-status" className="text-[10px] text-rose-700 bg-rose-100 px-2 py-1 rounded-lg font-semibold border border-rose-200">
                  🚫 Clave requerida para avanzar
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* HALF-DAY (MEDIA JORNADA 13:30) BANNER & CCD AUTHORIZATION */}
      {!singleDateHolidayInfo && (singleDateHalfDayInfo || halfDayBlockedSlot) && (
        <div className="p-4 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100 space-y-3">
          <div className="flex items-start gap-3">
            <div className="p-2 bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 rounded-lg mt-0.5 shrink-0">
              <Clock className="w-4 h-4" />
            </div>
            <div className="flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <h4 className="text-xs font-bold text-amber-950 dark:text-amber-100">
                  Media Jornada: {(halfDayBlockedSlot?.halfDay || singleDateHalfDayInfo)?.name}
                </h4>
                <span className="text-xs text-amber-700 dark:text-amber-300 tabular-nums">
                  · Bloqueado desde las {(halfDayBlockedSlot?.halfDay || singleDateHalfDayInfo)?.cutoffTime || '13:30'}
                </span>
              </div>
              <p className="text-xs text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                {halfDayBlockedSlot ? (
                  <>
                    El día <strong>{formatDateDDMMYYYY(halfDayBlockedSlot.fecha)}</strong> opera con media jornada hasta las <strong className="tabular-nums">{halfDayBlockedSlot.halfDay.cutoffTime}</strong>. Todo horario posterior está bloqueado por defecto; ajusta la hora de término a las <strong className="tabular-nums">13:30</strong> o ingresa la clave especial <strong>CCD</strong> para autorizar esta excepción.
                  </>
                ) : (
                  <>
                    Esta fecha opera con media jornada ({singleDateHalfDayInfo?.legalReference || 'organismos públicos de Chile'}). Puedes agendar normalmente hasta las <strong className="tabular-nums">{singleDateHalfDayInfo?.cutoffTime || '13:30'}</strong>; los horarios posteriores requieren clave especial <strong>CCD</strong>.
                  </>
                )}
              </p>
            </div>
          </div>

          {halfDayBlockedSlot && (
            <div className="pt-2.5 border-t border-amber-200/90 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-950 dark:text-amber-100">
                <KeyRound className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                <span>Clave de Autorización Especial (CCD):</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="input-reserva-clave-ccd"
                  type="password"
                  placeholder="Ingresa clave CCD"
                  value={holidayOverrideKey}
                  onChange={(e) => setHolidayOverrideKey(e.target.value)}
                  aria-describedby="halfday-feedback-status"
                  className="min-h-11 px-3 py-1.5 bg-white dark:bg-slate-900 border border-[var(--border-control)] rounded-lg text-xs font-mono font-bold tracking-wider text-slate-900 dark:text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500 w-44"
                />
                {isHolidayAuthorized ? (
                  <span id="halfday-feedback-status" className="flex items-center gap-1 text-emerald-800 dark:text-emerald-200 text-xs font-semibold">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>Autorizado (CCD)</span>
                  </span>
                ) : (
                  <span id="halfday-feedback-status" className="text-xs text-amber-800 dark:text-amber-300 font-medium">
                    Clave requerida para pasar las 13:30
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modalidad de Reserva / Repetición */}
      <div className="space-y-1.5">
        <label htmlFor="input-reserva-recurrente" className="font-semibold text-slate-700 flex items-center space-x-1.5">
          <Repeat className="w-3.5 h-3.5 text-blue-600" />
          <span>¿Esta actividad se repite?</span>
        </label>
        <select
          id="input-reserva-recurrente"
          aria-label="Modalidad de Reserva o Repetición"
          disabled={isEditingSingleOccurrence}
          value={isEditingSingleOccurrence ? 'single' : bookingMode}
          onChange={(e) => {
            const val = e.target.value as 'single' | 'specific' | 'pattern';
            setBookingMode(val);
            if (val === 'single') {
              setFormData(prev => ({ ...prev, actividadRecurrente: 'No', tipoRecurrencia: '' }));
            } else if (val === 'specific') {
              setFormData(prev => ({ ...prev, actividadRecurrente: 'Sí', tipoRecurrencia: 'especificas' }));
              setGenerateFullSeries(true);
              if (formData.fecha && !specificDates.includes(formData.fecha)) {
                setSpecificDates([formData.fecha]);
              }
            } else if (val === 'pattern') {
              setFormData(prev => ({ ...prev, actividadRecurrente: 'Sí', tipoRecurrencia: 'semanal' }));
              setGenerateFullSeries(true);
            }
          }}
          className={`w-full min-h-11 px-3.5 py-2.5 border rounded-xl font-bold shadow-xs transition motion-reduce:transition-none focus:outline-none focus:ring-2 cursor-pointer ${
            isEditingSingleOccurrence
              ? 'bg-slate-100 border-[var(--border-control)] text-slate-700 cursor-not-allowed'
              : bookingMode !== 'single'
              ? 'bg-blue-50 border-blue-600 text-blue-950 focus:ring-blue-600'
              : 'bg-white border-[var(--border-control)] text-slate-900 focus:ring-blue-600'
          }`}
        >
          <option value="single">
            {isEditingSingleOccurrence
              ? `Modificando solo esta fecha (${formatDateDDMMYYYY(editingReservation?.fecha || formData.fecha || '')})`
              : 'No, solo esta fecha (1 sesión)'}
          </option>
          {!isEditingSingleOccurrence && (
            <>
              <option value="specific">Sí, elegir fechas puntuales en el calendario</option>
              <option value="pattern">Sí, repetir todas las semanas hasta una fecha de término</option>
            </>
          )}
        </select>
        {isEditingSingleOccurrence && (
          <p className="text-[11px] text-slate-500">
            La selección de fechas múltiples está deshabilitada porque estás editando una ocurrencia aislada.
          </p>
        )}
      </div>

      {/* Section: Modalidad Fechas Específicas / Patrón Semanal */}
      <RecurrenceScheduleSection
        bookingMode={bookingMode}
        isEditingSingleOccurrence={isEditingSingleOccurrence}
        editingReservation={editingReservation}
        generateFullSeries={generateFullSeries}
        setGenerateFullSeries={setGenerateFullSeries}
        formData={formData}
        setFormData={setFormData}
        specificDates={specificDates}
        setSpecificDates={setSpecificDates}
        dateInputToAdd={dateInputToAdd}
        setDateInputToAdd={setDateInputToAdd}
        currentCalendarMonth={currentCalendarMonth}
        setCurrentCalendarMonth={setCurrentCalendarMonth}
        handleAddSpecificDate={handleAddSpecificDate}
        handleToggleSpecificDate={handleToggleSpecificDate}
        handleAddRelativeDays={handleAddRelativeDays}
        specificHolidayAnalysis={specificHolidayAnalysis}
        holidayOverrideKey={holidayOverrideKey}
        setHolidayOverrideKey={setHolidayOverrideKey}
        isHolidayAuthorized={isHolidayAuthorized}
        useCustomSchedulesPerDate={useCustomSchedulesPerDate}
        setUseCustomSchedulesPerDate={setUseCustomSchedulesPerDate}
        dateSchedules={dateSchedules}
        handleUpdateDateSchedule={handleUpdateDateSchedule}
        handleCopyDateScheduleToAll={handleCopyDateScheduleToAll}
        handleAutoFixDateSchedule={handleAutoFixDateSchedule}
        handleAutoFixAllDatesWithConflicts={handleAutoFixAllDatesWithConflicts}
        handleApplyBaseToAllDates={handleApplyBaseToAllDates}
        getDateSlotConflict={availabilityReady ? getDateSlotConflict : () => []}
        availableSpaces={availableSpaces}
        selectedDays={selectedDays}
        setSelectedDays={setSelectedDays}
        toggleDay={toggleDay}
        recurrenceStartDate={recurrenceStartDate}
        setRecurrenceStartDate={setRecurrenceStartDate}
        recurrenceEndDate={recurrenceEndDate}
        setRecurrenceEndDate={setRecurrenceEndDate}
        includeHolidaysInSeries={includeHolidaysInSeries}
        setIncludeHolidaysInSeries={setIncludeHolidaysInSeries}
        patternHolidayAnalysis={patternHolidayAnalysis}
        useCustomSchedulesPerDay={useCustomSchedulesPerDay}
        setUseCustomSchedulesPerDay={setUseCustomSchedulesPerDay}
        daySchedules={daySchedules}
        handleUpdateDaySchedule={handleUpdateDaySchedule}
        handleCopyDayScheduleToAll={handleCopyDayScheduleToAll}
        handleApplyBaseToAllDays={handleApplyBaseToAllDays}
        generatedDates={generatedDates}
        enableSingleSecondSpace={enableSingleSecondSpace}
        singleSecondSpace={singleSecondSpace}
        singleSecondStartTime={singleSecondStartTime}
        singleSecondEndTime={singleSecondEndTime}
        additionalSpaces={additionalSpaces}
      />
    </div>
  );
});
