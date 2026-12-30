import { useDeferredValue, useMemo, useSyncExternalStore } from 'react';
import { Reservation, SpaceInfo } from '../types';
import type { AvailabilityIndex } from '../utils/availabilityIndex';
import {
  getManualHalfDaysVersion,
  isReservationBlockedByHalfDay,
  subscribeManualHalfDays,
  type ChileanHalfDay,
} from '../utils/holidayUtils';
import {
  validateRut,
  validateEmail,
  validatePhone,
  validateTimeRange,
  checkLoanScheduleLimit,
  EXTENDED_HOURS_APPROVAL,
  validateActivityDescription,
  checkSpaceCapacityWarning,
  MAX_ACTIVITY_DESCRIPTION_LENGTH,
  TimeRangeValidationResult,
  RutValidationResult,
  EmailValidationResult,
  PhoneValidationResult,
  LoanScheduleLimitResult,
  ActivityDescriptionValidationResult
} from '../utils/validationUtils';
import { calculateEquipmentAvailability } from '../services/equipmentService';
import { getTimeIntervalsForReservation, isReservationActiveForAvailability } from '../utils/conflictDetector';
import { formatDateDDMMYYYY, WEEKDAYS } from '../utils/dateUtils';
import { CustomScheduleSlot, EquipmentItem } from '../types';
import { sameScheduleSlot, type ScheduleSlot } from '../utils/recurringSchedule';
import {
  findDailyBirthdayLimitViolations,
  formatBirthdayLimitMessage,
  isBirthdayActivityType,
  type DailyBirthdayLimitViolation
} from '../utils/birthdayLimit';
import {
  findPotentialDuplicatesForCandidate,
  type PotentialDuplicateMatch
} from '../utils/maintenanceDiagnostics';

interface UseReservationModalValidationProps {
  preserveExistingSchedule?: boolean;
  skipDuplicateCheck?: boolean;
  availabilityIndex?: AvailabilityIndex;
  reviewSlots?: ScheduleSlot[];
  allReservations?: Reservation[];
  reservationsById: ReadonlyMap<string, Reservation>;
  equipmentList?: EquipmentItem[];
  allowBirthdayLimitOverride?: boolean;
  isManagerUser?: boolean;
  formData: Partial<Reservation>;
  enableSingleSecondSpace: boolean;
  singleSecondStartTime: string;
  singleSecondEndTime: string;
  singleSecondSpace: string;
  bookingMode: 'single' | 'specific' | 'pattern';
  useCustomSchedulesPerDate: boolean;
  dateSchedules: Record<string, CustomScheduleSlot>;
  specificDates: string[];
  useCustomSchedulesPerDay: boolean;
  selectedDays: number[];
  daySchedules: Record<number, CustomScheduleSlot>;
  extendedAuthKey: string;
  availableSpaces: SpaceInfo[];
  generateFullSeries: boolean;
  recurrenceStartDate: string;
  recurrenceEndDate: string;
  generatedDates: readonly string[] | string[];
  isSubmitting: boolean;
  editingReservation?: Reservation | null;
  conflicts: Reservation[];
  candidateConflictDates: string[];
  allowConflictOverride: boolean;
  singleDateHolidayInfo: { name: string } | null;
  isHolidayAuthorized: boolean;
  specificHolidayAnalysis: {
    validDates: readonly string[] | string[];
    omittedHolidays: ReadonlyArray<{ date: string; holiday: { name: string } }>;
  };
  includeHolidaysInSeries: boolean;
  patternHolidayAnalysis: {
    validDates: readonly string[] | string[];
    omittedHolidays: ReadonlyArray<{ date: string; holiday: { name: string } }>;
  };
  showFormFeedback: (message: string, type?: 'error' | 'warning' | 'info' | 'success') => void;
}

export function useReservationModalValidation({
  preserveExistingSchedule = false,
  skipDuplicateCheck = false,
  availabilityIndex: _availabilityIndex,
  reviewSlots = [],
  allReservations = [],
  reservationsById,
  equipmentList = [],
  allowBirthdayLimitOverride = false,
  isManagerUser = false,
  formData,
  enableSingleSecondSpace,
  singleSecondStartTime,
  singleSecondEndTime,
  singleSecondSpace,
  bookingMode,
  useCustomSchedulesPerDate,
  dateSchedules,
  specificDates,
  useCustomSchedulesPerDay,
  selectedDays,
  daySchedules,
  extendedAuthKey,
  availableSpaces,
  generateFullSeries,
  recurrenceStartDate,
  recurrenceEndDate,
  generatedDates,
  isSubmitting,
  editingReservation,
  conflicts,
  candidateConflictDates,
  allowConflictOverride,
  singleDateHolidayInfo,
  isHolidayAuthorized,
  specificHolidayAnalysis,
  includeHolidaysInSeries,
  patternHolidayAnalysis,
  showFormFeedback
}: UseReservationModalValidationProps) {
  // Real-time validations for time range
  const timeValidation = useMemo<TimeRangeValidationResult>(() => {
    const primary = validateTimeRange(formData.horaInicio || '', formData.horaFin || '', Boolean(formData.terminaDiaSiguiente));
    if (!primary.isValid || preserveExistingSchedule) return primary;
    for (const slot of reviewSlots || []) {
      if (!slot.espacio) return { ...primary, isValid: false, error: `Selecciona un espacio para el ${formatDateDDMMYYYY(slot.fecha)}.` };
      const timing = validateTimeRange(slot.horaInicio, slot.horaFin, Boolean(slot.terminaDiaSiguiente));
      if (!timing.isValid) return { ...timing, error: `${slot.espacio}, ${formatDateDDMMYYYY(slot.fecha)}: ${timing.error}` };
    }
    return primary;
  }, [formData.horaInicio, formData.horaFin, formData.terminaDiaSiguiente, reviewSlots, preserveExistingSchedule]);

  const singleSecondTimeValidation = useMemo<{ isValid: boolean; error?: string }>(() => {
    if (!enableSingleSecondSpace || (bookingMode === 'specific' && useCustomSchedulesPerDate) || (bookingMode === 'pattern' && useCustomSchedulesPerDay)) return { isValid: true, error: undefined };
    return validateTimeRange(singleSecondStartTime || '', singleSecondEndTime || '', Boolean(formData.terminaDiaSiguiente) && singleSecondEndTime <= singleSecondStartTime);
  }, [enableSingleSecondSpace, singleSecondStartTime, singleSecondEndTime, bookingMode, useCustomSchedulesPerDate, useCustomSchedulesPerDay, formData.terminaDiaSiguiente]);

  const rutValidation = useMemo<RutValidationResult>(() => {
    return validateRut(formData.rut || '', true);
  }, [formData.rut]);

  const emailValidation = useMemo<EmailValidationResult>(() => {
    return validateEmail(formData.emailContacto || '', true);
  }, [formData.emailContacto]);

  const phoneValidation = useMemo<PhoneValidationResult>(() => {
    return validatePhone(formData.telefonoContacto || '', true);
  }, [formData.telefonoContacto]);

  const loanScheduleCheck = useMemo<LoanScheduleLimitResult>(() => {
    if (reviewSlots) {
      for (const slot of reviewSlots) {
        const check = checkLoanScheduleLimit(slot.horaInicio, slot.horaFin, Boolean(slot.terminaDiaSiguiente));
        if (!check.requiresAuthorization) continue;
        const existing = slot.sourceId ? reservationsById.get(slot.sourceId) : undefined;
        if (!(existing && sameScheduleSlot(existing, slot) && existing.horarioExtendidoAutorizado)) return check;
      }
      return {isOutsideRegularHours:false,requiresAuthorization:false};
    }
    // Check main schedule
    const mainCheck = checkLoanScheduleLimit(
      formData.horaInicio || '',
      formData.horaFin || '',
      Boolean(formData.terminaDiaSiguiente)
    );
    if (mainCheck.requiresAuthorization) return mainCheck;

    // Check single second space
    if (enableSingleSecondSpace && singleSecondStartTime && singleSecondEndTime) {
      const secondCheck = checkLoanScheduleLimit(
        singleSecondStartTime,
        singleSecondEndTime,
        false
      );
      if (secondCheck.requiresAuthorization) {
        return {
          isOutsideRegularHours: true,
          requiresAuthorization: true,
          reason: `El segundo espacio (${singleSecondSpace || '2° Espacio'}) tiene horario extendido: ${secondCheck.reason}`
        };
      }
    }

    // Check custom schedules per date
    if (bookingMode === 'specific' && useCustomSchedulesPerDate) {
      for (const d of specificDates) {
        const slot = dateSchedules[d];
        if (slot) {
          const sCheck = checkLoanScheduleLimit(slot.horaInicio || '', slot.horaFin || '', false);
          if (sCheck.requiresAuthorization) {
            return {
              isOutsideRegularHours: true,
              requiresAuthorization: true,
              reason: `La fecha ${formatDateDDMMYYYY(d)} opera en horario extendido: ${sCheck.reason}`
            };
          }
          if (slot.hasSecondSlot && slot.secondHoraInicio && slot.secondHoraFin) {
            const s2Check = checkLoanScheduleLimit(slot.secondHoraInicio, slot.secondHoraFin, false);
            if (s2Check.requiresAuthorization) {
              return {
                isOutsideRegularHours: true,
                requiresAuthorization: true,
                reason: `La fecha ${formatDateDDMMYYYY(d)} (2° espacio) opera en horario extendido: ${s2Check.reason}`
              };
            }
          }
        }
      }
    }

    // Check custom schedules per day
    if (bookingMode === 'pattern' && useCustomSchedulesPerDay) {
      for (const dayNum of selectedDays) {
        const slot = daySchedules[dayNum];
        if (slot) {
          const dayName = WEEKDAYS.find((w) => w.dayNum === dayNum)?.full || 'Día';
          const sCheck = checkLoanScheduleLimit(slot.horaInicio || '', slot.horaFin || '', false);
          if (sCheck.requiresAuthorization) {
            return {
              isOutsideRegularHours: true,
              requiresAuthorization: true,
              reason: `El día ${dayName} opera en horario extendido: ${sCheck.reason}`
            };
          }
        }
      }
    }

    return mainCheck;
  }, [
    reviewSlots,
    reservationsById,
    formData.horaInicio,
    formData.horaFin,
    formData.terminaDiaSiguiente,
    enableSingleSecondSpace,
    singleSecondStartTime,
    singleSecondEndTime,
    singleSecondSpace,
    bookingMode,
    useCustomSchedulesPerDate,
    specificDates,
    dateSchedules,
    useCustomSchedulesPerDay,
    selectedDays,
    daySchedules
  ]);

  const isExtensionAuthorized = useMemo(() => {
    if (!loanScheduleCheck.requiresAuthorization) return true;
    return isManagerUser && extendedAuthKey === EXTENDED_HOURS_APPROVAL;
  }, [loanScheduleCheck.requiresAuthorization, extendedAuthKey, isManagerUser]);

  const descriptionValidation = useMemo<ActivityDescriptionValidationResult>(() => {
    return validateActivityDescription(formData.descripcion, MAX_ACTIVITY_DESCRIPTION_LENGTH);
  }, [formData.descripcion]);

  const primarySpaceCapacityWarning = useMemo(() => {
    return checkSpaceCapacityWarning(formData.espacio || '', formData.cantidadParticipantes, availableSpaces);
  }, [formData.espacio, formData.cantidadParticipantes, availableSpaces]);

  const secondSpaceCapacityWarning = useMemo(() => {
    if (!enableSingleSecondSpace || !singleSecondSpace) return null;
    return checkSpaceCapacityWarning(singleSecondSpace, formData.cantidadParticipantes, availableSpaces);
  }, [enableSingleSecondSpace, singleSecondSpace, formData.cantidadParticipantes, availableSpaces]);

  const patternDatesValidation = useMemo<{ isValid: boolean; error?: string }>(() => {
    if (preserveExistingSchedule || bookingMode !== 'pattern' || !generateFullSeries) return { isValid: true, error: undefined };
    if (!recurrenceStartDate || !recurrenceEndDate) {
      return { isValid: false, error: 'Debe ingresar las fechas de inicio y término de la serie.' };
    }
    if (recurrenceEndDate < recurrenceStartDate) {
      return { isValid: false, error: 'La fecha de término de la serie no puede ser anterior a la fecha de inicio.' };
    }
    if (selectedDays.length === 0) {
      return { isValid: false, error: 'Debes seleccionar al menos un día de la semana.' };
    }
    if (generatedDates.length === 0) {
      return { isValid: false, error: 'El rango y días seleccionados no generan ninguna sesión válida (0 sesiones calculadas).' };
    }
    return { isValid: true, error: undefined };
  }, [preserveExistingSchedule, bookingMode, generateFullSeries, recurrenceStartDate, recurrenceEndDate, selectedDays, generatedDates]);

  const specificDatesValidation = useMemo<{ isValid: boolean; error?: string }>(() => {
    if (preserveExistingSchedule || bookingMode !== 'specific' || !generateFullSeries) return { isValid: true, error: undefined };
    if (specificDates.length === 0) {
      return { isValid: false, error: 'Debes seleccionar al menos una fecha específica.' };
    }
    return { isValid: true, error: undefined };
  }, [preserveExistingSchedule, bookingMode, generateFullSeries, specificDates]);

  const birthdayLimitViolations = useMemo<DailyBirthdayLimitViolation[]>(() => {
    if (!isBirthdayActivityType(formData.tipoActividad)) {
      return [];
    }
    const candidates: Partial<Reservation>[] =
      reviewSlots && reviewSlots.length > 0
        ? reviewSlots.map((slot, idx) => ({
            id: slot.sourceId || `CANDIDATE_SLOT_${idx}_${slot.fecha}`,
            tipoActividad: formData.tipoActividad,
            fecha: slot.fecha,
            horaInicio: slot.horaInicio,
            horaFin: slot.horaFin,
            espacio: slot.espacio,
            terminaDiaSiguiente: slot.terminaDiaSiguiente,
            serieRecurrente: formData.serieRecurrente,
            recurrenteId: formData.recurrenteId,
            estado: formData.estado || 'activa',
          }))
        : formData.fecha
        ? [
            {
              id: editingReservation?.id || 'CANDIDATE_SINGLE',
              tipoActividad: formData.tipoActividad,
              fecha: formData.fecha,
              horaInicio: formData.horaInicio,
              horaFin: formData.horaFin,
              espacio: formData.espacio,
              terminaDiaSiguiente: formData.terminaDiaSiguiente,
              serieRecurrente: formData.serieRecurrente,
              recurrenteId: formData.recurrenteId,
              estado: formData.estado || 'activa',
            },
          ]
        : [];

    const excludeReservationIds =
      reviewSlots && reviewSlots.length > 0
        ? reviewSlots.map((slot) => slot.sourceId).filter((id): id is string => Boolean(id))
        : editingReservation?.id
        ? [editingReservation.id]
        : [];

    return findDailyBirthdayLimitViolations(candidates, allReservations, {
      excludeReservationIds,
    });
  }, [
    reviewSlots,
    formData.tipoActividad,
    formData.fecha,
    formData.horaInicio,
    formData.horaFin,
    formData.espacio,
    formData.terminaDiaSiguiente,
    formData.serieRecurrente,
    formData.recurrenteId,
    formData.estado,
    editingReservation?.id,
    allReservations
  ]);

  const hasBirthdayLimitBlock = useMemo(() => {
    return Boolean(birthdayLimitViolations.length > 0 && !(allowBirthdayLimitOverride && isManagerUser));
  }, [birthdayLimitViolations.length, allowBirthdayLimitOverride, isManagerUser]);

  const reservationsByDate = useMemo<Map<string, Reservation[]>>(() => {
    const byDate = new Map<string, Reservation[]>();
    for (const row of allReservations) {
      if (!row?.fecha || !isReservationActiveForAvailability(row)) continue;
      const list = byDate.get(row.fecha);
      if (list) list.push(row);
      else byDate.set(row.fecha, [row]);
    }
    return byDate;
  }, [allReservations]);

  const deferredDuplicateResponsable = useDeferredValue(formData.responsable);
  const deferredDuplicateRut = useDeferredValue(formData.rut);
  const deferredDuplicateTelefono = useDeferredValue(formData.telefonoContacto);
  const deferredDuplicateDescripcion = useDeferredValue(formData.descripcion);
  const deferredDuplicateTipoActividad = useDeferredValue(formData.tipoActividad);
  const deferredDuplicateFecha = useDeferredValue(formData.fecha);
  const deferredDuplicateEspacio = useDeferredValue(formData.espacio);
  const deferredDuplicateHoraInicio = useDeferredValue(formData.horaInicio);
  const deferredDuplicateHoraFin = useDeferredValue(formData.horaFin);
  const deferredDuplicateTerminaDiaSiguiente = useDeferredValue(formData.terminaDiaSiguiente);
  const deferredDuplicateReviewSlots = useDeferredValue(reviewSlots);

  const potentialDuplicates = useMemo<PotentialDuplicateMatch[]>(() => {
    if (skipDuplicateCheck || !allReservations.length) return [];
    const excludeIds = new Set<string>();
    if (editingReservation?.id) excludeIds.add(editingReservation.id);
    if (deferredDuplicateReviewSlots) {
      for (const slot of deferredDuplicateReviewSlots) {
        if (slot.sourceId) excludeIds.add(slot.sourceId);
      }
    }
    const excludeSeriesId = formData.serieRecurrente || formData.recurrenteId;
    const seen = new Set<string>();
    const matches: PotentialDuplicateMatch[] = [];

    const datesToCheck =
      deferredDuplicateReviewSlots && deferredDuplicateReviewSlots.length > 0
        ? deferredDuplicateReviewSlots.map((slot) => ({
            fecha: slot.fecha,
            espacio: slot.espacio,
            horaInicio: slot.horaInicio,
            horaFin: slot.horaFin,
            terminaDiaSiguiente: slot.terminaDiaSiguiente
          }))
        : deferredDuplicateFecha
        ? [
            {
              fecha: deferredDuplicateFecha,
              espacio: deferredDuplicateEspacio,
              horaInicio: deferredDuplicateHoraInicio,
              horaFin: deferredDuplicateHoraFin,
              terminaDiaSiguiente: deferredDuplicateTerminaDiaSiguiente
            }
          ]
        : [];

    for (const slotCandidate of datesToCheck.slice(0, 12)) {
      const dateCandidates = slotCandidate.fecha ? reservationsByDate.get(slotCandidate.fecha) : undefined;
      if (!dateCandidates?.length) continue;
      const slotMatches = findPotentialDuplicatesForCandidate(
        {
          ...slotCandidate,
          responsable: deferredDuplicateResponsable,
          rut: deferredDuplicateRut,
          telefonoContacto: deferredDuplicateTelefono,
          descripcion: deferredDuplicateDescripcion,
          tipoActividad: deferredDuplicateTipoActividad
        },
        dateCandidates,
        { excludeIds, excludeSeriesId }
      );
      for (const m of slotMatches) {
        if (!seen.has(m.reservation.id)) {
          seen.add(m.reservation.id);
          matches.push(m);
        }
      }
    }

    return matches.slice(0, 5);
  }, [
    skipDuplicateCheck,
    allReservations.length,
    reservationsByDate,
    editingReservation?.id,
    deferredDuplicateReviewSlots,
    formData.serieRecurrente,
    formData.recurrenteId,
    deferredDuplicateFecha,
    deferredDuplicateEspacio,
    deferredDuplicateHoraInicio,
    deferredDuplicateHoraFin,
    deferredDuplicateTerminaDiaSiguiente,
    deferredDuplicateResponsable,
    deferredDuplicateRut,
    deferredDuplicateTelefono,
    deferredDuplicateDescripcion,
    deferredDuplicateTipoActividad
  ]);

  const equipmentShortageError = useMemo(() => {
    const requested = (formData.equipamientoSolicitado || []).filter(
      (item) => Number(item.quantity) > 0
    );
    if (requested.length === 0 || equipmentList.length === 0) return '';

    const candidateSlots =
      reviewSlots.length > 0
        ? reviewSlots.map((slot) => ({
            fecha: slot.fecha,
            horaInicio: slot.horaInicio,
            horaFin: slot.horaFin,
            terminaDiaSiguiente: Boolean(
              slot.terminaDiaSiguiente ?? formData.terminaDiaSiguiente
            )
          }))
        : formData.fecha && formData.horaInicio && formData.horaFin
          ? [
              {
                fecha: formData.fecha,
                horaInicio: formData.horaInicio,
                horaFin: formData.horaFin,
                terminaDiaSiguiente: Boolean(formData.terminaDiaSiguiente)
              }
            ]
          : [];

    if (candidateSlots.length === 0) return '';

    const excludeId = editingReservation?.id;
    const excludeSeriesId =
      !preserveExistingSchedule && editingReservation
        ? undefined
        : editingReservation?.serieRecurrente || editingReservation?.recurrenteId;

    for (const slot of candidateSlots) {
      for (const interval of getTimeIntervalsForReservation(slot)) {
        const availability = calculateEquipmentAvailability(
          interval.date,
          interval.startMin,
          interval.endMin,
          allReservations,
          equipmentList,
          excludeId,
          excludeSeriesId
        );
        for (const req of requested) {
          const match = availability.find((entry) => entry.item.id === req.equipmentId);
          if (match && Number(req.quantity) > match.availableQuantity) {
            return `Stock insuficiente para '${match.item.name}' el ${formatDateDDMMYYYY(interval.date)}: solicitas ${req.quantity}, quedan ${match.availableQuantity} disponible(s).`;
          }
        }
      }
    }
    return '';
  }, [
    formData.equipamientoSolicitado,
    formData.fecha,
    formData.horaInicio,
    formData.horaFin,
    formData.terminaDiaSiguiente,
    reviewSlots,
    equipmentList,
    allReservations,
    editingReservation,
    preserveExistingSchedule
  ]);

  const isFormSubmitDisabled = useMemo(() => {
    if (isSubmitting) return true;
    if (!timeValidation.isValid) return true;
    if (!descriptionValidation.isValid) return true;
    if (enableSingleSecondSpace && !singleSecondTimeValidation.isValid) return true;
    if (!rutValidation.isValid) return true;
    if (!emailValidation.isValid) return true;
    if (!phoneValidation.isValid) return true;
    if (loanScheduleCheck.requiresAuthorization && !isExtensionAuthorized) return true;
    if (hasBirthdayLimitBlock) return true;
    if (equipmentShortageError) return true;
    if (!patternDatesValidation.isValid) return true;
    if (!specificDatesValidation.isValid) return true;
    if (!formData.responsable?.trim()) return true;
    if (!formData.tipoActividad) return true;
    if (!formData.espacio) return true;
    if (bookingMode === 'single' && !formData.fecha) return true;
    return false;
  }, [
    isSubmitting,
    timeValidation.isValid,
    descriptionValidation.isValid,
    enableSingleSecondSpace,
    singleSecondTimeValidation.isValid,
    rutValidation.isValid,
    emailValidation.isValid,
    phoneValidation.isValid,
    loanScheduleCheck.requiresAuthorization,
    isExtensionAuthorized,
    hasBirthdayLimitBlock,
    equipmentShortageError,
    patternDatesValidation.isValid,
    specificDatesValidation.isValid,
    formData.responsable,
    formData.tipoActividad,
    formData.espacio,
    bookingMode,
    formData.fecha
  ]);

  const disabledSubmitReason = useMemo<string | null>(() => {
    if (isSubmitting) return 'Guardando información de la reserva en curso...';
    if (!descriptionValidation.isValid) {
      return descriptionValidation.error || 'Ingresa un nombre válido para la actividad.';
    }
    if (!timeValidation.isValid) {
      return timeValidation.error || 'La hora de término debe ser posterior a la hora de inicio.';
    }
    if (enableSingleSecondSpace && !singleSecondTimeValidation.isValid) {
      return singleSecondTimeValidation.error || 'Revisa el horario del segundo espacio.';
    }
    if (!rutValidation.isValid) return rutValidation.error || 'Verifica el R.U.T. ingresado.';
    if (!emailValidation.isValid) return emailValidation.error || 'Verifica el correo electrónico.';
    if (!phoneValidation.isValid) return phoneValidation.error || 'Verifica el número telefónico.';
    if (loanScheduleCheck.requiresAuthorization && !isExtensionAuthorized) {
      return 'Este horario está fuera de la franja habitual (08:30–22:00) y requiere autorización.';
    }
    if (hasBirthdayLimitBlock) {
      return formatBirthdayLimitMessage(birthdayLimitViolations);
    }
    if (equipmentShortageError) return equipmentShortageError;
    if (!patternDatesValidation.isValid) {
      return patternDatesValidation.error || 'Revisa las fechas del patrón recurrente.';
    }
    if (!specificDatesValidation.isValid) {
      return specificDatesValidation.error || 'Selecciona al menos una fecha válida.';
    }
    if (!formData.responsable?.trim()) {
      return 'Ingresa el nombre de la persona u organización responsable.';
    }
    if (!formData.tipoActividad) return 'Selecciona el tipo de actividad.';
    if (!formData.espacio) return 'Selecciona un espacio disponible.';
    if (bookingMode === 'single' && !formData.fecha) return 'Selecciona la fecha de la reserva.';
    return null;
  }, [
    isSubmitting,
    descriptionValidation.isValid,
    descriptionValidation.error,
    timeValidation.isValid,
    timeValidation.error,
    enableSingleSecondSpace,
    singleSecondTimeValidation.isValid,
    singleSecondTimeValidation.error,
    rutValidation.isValid,
    rutValidation.error,
    emailValidation.isValid,
    emailValidation.error,
    phoneValidation.isValid,
    phoneValidation.error,
    loanScheduleCheck.requiresAuthorization,
    isExtensionAuthorized,
    hasBirthdayLimitBlock,
    birthdayLimitViolations,
    equipmentShortageError,
    patternDatesValidation.isValid,
    patternDatesValidation.error,
    specificDatesValidation.isValid,
    specificDatesValidation.error,
    formData.responsable,
    formData.tipoActividad,
    formData.espacio,
    bookingMode,
    formData.fecha
  ]);

  const manualHalfDaysVersion = useSyncExternalStore(
    subscribeManualHalfDays,
    getManualHalfDaysVersion,
    () => 0
  );

  // Detect any candidate slot blocked by a Chilean/manual half-day (after 13:30) without prior authorization
  const halfDayBlockedSlot = useMemo<{ fecha: string; halfDay: ChileanHalfDay } | null>(() => {
    void manualHalfDaysVersion;
    if (preserveExistingSchedule) return null;
    const candidates: Array<{
      fecha?: string;
      horaInicio?: string;
      horaFin?: string;
      terminaDiaSiguiente?: boolean;
      espacio?: string;
      sourceId?: string;
    }> = reviewSlots && reviewSlots.length > 0
      ? reviewSlots
      : [
          {
            fecha: formData.fecha || editingReservation?.fecha,
            horaInicio: formData.horaInicio,
            horaFin: formData.horaFin,
            terminaDiaSiguiente: Boolean(formData.terminaDiaSiguiente),
            espacio: formData.espacio,
            sourceId: editingReservation?.id,
          },
          ...(enableSingleSecondSpace
            ? [{
                fecha: formData.fecha || editingReservation?.fecha,
                horaInicio: singleSecondStartTime,
                horaFin: singleSecondEndTime,
                terminaDiaSiguiente: false,
                espacio: singleSecondSpace,
              }]
            : []),
        ];

    for (const slot of candidates) {
      if (!slot.fecha) continue;
      const halfDay = isReservationBlockedByHalfDay(slot);
      if (!halfDay) continue;
      const existing = slot.sourceId ? reservationsById.get(slot.sourceId) : undefined;
      const alreadyAuthorized =
        Boolean(existing?.mediaJornadaAutorizada) &&
        existing?.fecha === slot.fecha &&
        sameScheduleSlot(existing, {
          fecha: slot.fecha,
          espacio: slot.espacio || existing.espacio,
          horaInicio: slot.horaInicio || existing.horaInicio,
          horaFin: slot.horaFin || existing.horaFin,
          terminaDiaSiguiente: Boolean(slot.terminaDiaSiguiente),
        });
      if (!alreadyAuthorized) {
        return { fecha: slot.fecha, halfDay };
      }
    }
    return null;
  }, [
    manualHalfDaysVersion,
    preserveExistingSchedule,
    reviewSlots,
    formData.fecha,
    formData.horaInicio,
    formData.horaFin,
    formData.terminaDiaSiguiente,
    formData.espacio,
    editingReservation?.fecha,
    editingReservation?.id,
    enableSingleSecondSpace,
    singleSecondStartTime,
    singleSecondEndTime,
    singleSecondSpace,
    reservationsById,
  ]);

  const hasStep1Conflict = useMemo(() => {
    return Boolean((conflicts.length > 0 || candidateConflictDates.length > 0) && !allowConflictOverride);
  }, [conflicts.length, candidateConflictDates.length, allowConflictOverride]);

  // --- 5-Step Wizard Completion Booleans & Validators ---
  const isStep1ActivityCompleted = useMemo(() => {
    return Boolean(
      formData.descripcion &&
      formData.descripcion.trim().length >= 2 &&
      descriptionValidation.isValid
    );
  }, [formData.descripcion, descriptionValidation.isValid]);

  const isStep2DateTimeCompleted = useMemo(() => {
    if (!formData.espacio) return false;
    const targetDate = formData.fecha || editingReservation?.fecha;
    if (!targetDate) return false;
    if (!timeValidation.isValid) return false;
    if (enableSingleSecondSpace && !singleSecondTimeValidation.isValid) return false;
    if (hasStep1Conflict) return false;
    if (hasBirthdayLimitBlock) return false;
    if (loanScheduleCheck.requiresAuthorization && !isExtensionAuthorized) return false;

    if (!preserveExistingSchedule && bookingMode === 'single') {
      if (singleDateHolidayInfo && !isHolidayAuthorized) return false;
    }
    if (!preserveExistingSchedule && bookingMode === 'specific') {
      if (specificDates.length === 0) return false;
      if (specificHolidayAnalysis.omittedHolidays.length > 0) {
        if (includeHolidaysInSeries || isHolidayAuthorized) {
          if (!isHolidayAuthorized) return false;
        } else {
          if (specificHolidayAnalysis.validDates.length === 0) return false;
        }
      }
    }
    if (!preserveExistingSchedule && bookingMode === 'pattern') {
      if (includeHolidaysInSeries && !isHolidayAuthorized && patternHolidayAnalysis.omittedHolidays.length > 0) return false;
      if (generatedDates.length === 0) return false;
    }
    if (halfDayBlockedSlot && !isHolidayAuthorized) return false;
    return true;
  }, [
    preserveExistingSchedule,
    formData.espacio,
    formData.fecha,
    editingReservation?.fecha,
    timeValidation.isValid,
    enableSingleSecondSpace,
    singleSecondTimeValidation.isValid,
    hasStep1Conflict,
    hasBirthdayLimitBlock,
    loanScheduleCheck.requiresAuthorization,
    isExtensionAuthorized,
    bookingMode,
    singleDateHolidayInfo,
    isHolidayAuthorized,
    halfDayBlockedSlot,
    specificDates.length,
    specificHolidayAnalysis.omittedHolidays.length,
    specificHolidayAnalysis.validDates.length,
    includeHolidaysInSeries,
    patternHolidayAnalysis.omittedHolidays.length,
    generatedDates.length
  ]);

  const isStep3ApplicantCompleted = useMemo(() => {
    return Boolean(
      formData.responsable &&
      formData.responsable.trim().length >= 2 &&
      (!formData.rut || rutValidation.isValid) &&
      (!formData.emailContacto || emailValidation.isValid) &&
      (!formData.telefonoContacto || phoneValidation.isValid)
    );
  }, [formData.responsable, formData.rut, rutValidation.isValid, formData.emailContacto, emailValidation.isValid, formData.telefonoContacto, phoneValidation.isValid]);

  const isStep4ResourcesCompleted = useMemo(() => {
    return !equipmentShortageError;
  }, [equipmentShortageError]);

  const validateStep1Activity = (showAlert = true): boolean => {
    if (!formData.descripcion || !formData.descripcion.trim()) {
      if (showAlert) showFormFeedback('⚠️ Por favor ingresa el nombre de la actividad, taller o evento.', 'warning');
      return false;
    }
    if (!descriptionValidation.isValid) {
      if (showAlert) showFormFeedback(`⚠️ ${descriptionValidation.error || 'Nombre de actividad inválido.'}`, 'warning');
      return false;
    }
    return true;
  };

  const validateStep2DateTime = (showAlert = true): boolean => {
    if (!timeValidation.isValid) {
      if (showAlert) showFormFeedback(`⚠️ ${timeValidation.error || 'La hora de término debe ser posterior a la hora de inicio.'}`, 'warning');
      return false;
    }
    if (enableSingleSecondSpace && !singleSecondTimeValidation.isValid) {
      if (showAlert) showFormFeedback(`⚠️ ${singleSecondTimeValidation.error || 'La hora de término del segundo espacio debe ser posterior a la de inicio.'}`, 'warning');
      return false;
    }

    if (!preserveExistingSchedule && bookingMode === 'single') {
      const targetDate = formData.fecha || editingReservation?.fecha;
      if (!targetDate) {
        if (showAlert) showFormFeedback('⚠️ Por favor indica la fecha de la reserva.', 'warning');
        return false;
      }
      if (singleDateHolidayInfo && !isHolidayAuthorized) {
        if (showAlert) {
          showFormFeedback(
            `🚫 FECHA EN DÍA FERIADO NACIONAL: El día ${formatDateDDMMYYYY(targetDate)} es feriado (${singleDateHolidayInfo.name}). Para autorizarla debes solicitar autorización a un administrador o coordinador.`,
            'warning'
          );
        }
        return false;
      }
    }

    if (!preserveExistingSchedule && bookingMode === 'specific') {
      if (specificDates.length === 0) {
        if (showAlert) showFormFeedback('⚠️ Por favor selecciona al menos una fecha específica en el calendario.', 'warning');
        return false;
      }
      if (specificHolidayAnalysis.omittedHolidays.length > 0) {
        if (includeHolidaysInSeries || isHolidayAuthorized) {
          if (!isHolidayAuthorized) {
            if (showAlert) showFormFeedback('🚫 Para incluir reservas en días feriados de Chile, debes ingresar la clave de autorización especial "CCD" correcta.', 'warning');
            return false;
          }
        } else {
          if (specificHolidayAnalysis.validDates.length === 0) {
            if (showAlert) {
              showFormFeedback(`🚫 Todas las fechas seleccionadas son días feriados en Chile (${specificHolidayAnalysis.omittedHolidays.map(h => `${formatDateDDMMYYYY(h.date)}: ${h.holiday.name}`).join(', ')}). Los feriados están bloqueados por defecto. Para autorizarlos debes solicitar autorización a un administrador o coordinador.`, 'warning');
            }
            return false;
          }
        }
      }
    }

    if (!preserveExistingSchedule && bookingMode === 'pattern') {
      if (includeHolidaysInSeries && !isHolidayAuthorized && patternHolidayAnalysis.omittedHolidays.length > 0) {
        if (showAlert) showFormFeedback('🚫 Para incluir los días feriados en la serie semanal, debes ingresar la clave de autorización especial "CCD" correcta.', 'warning');
        return false;
      }
      if (generatedDates.length === 0) {
        if (showAlert) showFormFeedback('⚠️ El patrón semanal no genera fechas válidas en el rango seleccionado.', 'warning');
        return false;
      }
    }

    if (halfDayBlockedSlot && !isHolidayAuthorized) {
      if (showAlert) {
        showFormFeedback(
          `🚫 MEDIA JORNADA (BLOQUEO DESDE ${halfDayBlockedSlot.halfDay.cutoffTime}): El día ${formatDateDDMMYYYY(halfDayBlockedSlot.fecha)} corresponde a ${halfDayBlockedSlot.halfDay.name}. Todo horario posterior a las ${halfDayBlockedSlot.halfDay.cutoffTime} está bloqueado. Para autorizarlo excepcionalmente solicita autorización a un administrador o coordinador.`,
          'warning'
        );
      }
      return false;
    }

    if (loanScheduleCheck.requiresAuthorization && !isExtensionAuthorized) {
      if (showAlert) {
        showFormFeedback(
          isManagerUser
            ? '⚠️ Autorización requerida: La actividad opera en horario extendido (antes de las 08:30 hrs o después de las 22:00 hrs). Ingresa la clave de autorización para continuar.'
            : '⚠️ Este horario está fuera de la franja habitual (08:30 a 22:00 hrs). Solicita autorización a un Administrador o Coordinador.',
          'warning'
        );
      }
      return false;
    }

    if (hasBirthdayLimitBlock) {
      if (showAlert) {
        showFormFeedback(formatBirthdayLimitMessage(birthdayLimitViolations), 'error');
      }
      return false;
    }

    if (hasStep1Conflict) {
      if (showAlert) {
        showFormFeedback('⚠️ Topamiento detectado: El espacio ya está ocupado en ese horario. Puedes resolverlo con un clic (ej: "Mover después"), activar la casilla "Permitir guardar a pesar del conflicto", o cambiar de espacio antes de continuar.', 'warning');
      }
      return false;
    }
    return true;
  };

  const validateStep3Applicant = (showAlert = true): boolean => {
    if (!formData.responsable || !formData.responsable.trim()) {
      if (showAlert) showFormFeedback('⚠️ Por favor ingresa el nombre de la persona u organización responsable solicitante.', 'warning');
      return false;
    }
    if (formData.rut && !rutValidation.isValid) {
      if (showAlert) showFormFeedback(`⚠️ RUT inválido: ${rutValidation.error || 'Verifica el RUT ingresado.'}`, 'warning');
      return false;
    }
    if (formData.emailContacto && !emailValidation.isValid) {
      if (showAlert) showFormFeedback(`⚠️ Correo electrónico inválido: ${emailValidation.error || 'Formato de correo no válido.'}`, 'warning');
      return false;
    }
    if (formData.telefonoContacto && !phoneValidation.isValid) {
      if (showAlert) showFormFeedback(`⚠️ Teléfono inválido: ${phoneValidation.error || 'Formato de teléfono no válido.'}`, 'warning');
      return false;
    }
    return true;
  };

  const validateStep4Resources = (showAlert = true): boolean => {
    if (equipmentShortageError) {
      if (showAlert) showFormFeedback(`⚠️ ${equipmentShortageError}`, 'warning');
      return false;
    }
    return true;
  };

  return {
    timeValidation,
    singleSecondTimeValidation,
    rutValidation,
    emailValidation,
    phoneValidation,
    loanScheduleCheck,
    isExtensionAuthorized,
    descriptionValidation,
    primarySpaceCapacityWarning,
    secondSpaceCapacityWarning,
    patternDatesValidation,
    specificDatesValidation,
    isFormSubmitDisabled,
    disabledSubmitReason,
    hasStep1Conflict,
    halfDayBlockedSlot,
    birthdayLimitViolations,
    hasBirthdayLimitBlock,
    equipmentShortageError,
    potentialDuplicates,
    // 5-step wizard exports
    isStep1ActivityCompleted,
    isStep2DateTimeCompleted,
    isStep3ApplicantCompleted,
    isStep4ResourcesCompleted,
    validateStep1Activity,
    validateStep2DateTime,
    validateStep3Applicant,
    validateStep4Resources
  };
}
