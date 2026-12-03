import type {
  AdditionalSpaceSlot,
  EquipmentItem,
  LoanType,
  Reservation,
  ReservationEquipmentRequest,
  SpaceBlock,
  SpaceInfo,
} from '../types';
import {
  checkSingleConflict,
  findMaintenanceBlockConflicts,
  formatMinutesToTime,
  getTimeIntervalsForReservation,
  isReservationActiveForAvailability,
  normalizeSpace,
  timeToMinutes,
} from './conflictDetector';
import { findEquipmentShortage, normalizeEquipmentName } from './equipmentAllocation';
import { getChileanHolidayInfo } from './holidayUtils';
import {
  findPotentialDuplicatesForCandidate,
  type PotentialDuplicateMatch,
} from './maintenanceDiagnostics';
import { CAKE_CAPACITY, isCakeDate, isMunicipalActivity } from './reservationCakes';
import { normalizeActivityType } from './reservationVisuals';
import {
  checkLoanScheduleLimit,
  getRecommendedSpaceCapacity,
  REGULAR_LOAN_END_MINUTES,
  validateActivityDescription,
  validateEmail,
  validatePhone,
  validateRut,
  validateTimeRange,
} from './validationUtils';

// ==========================================
// 1. SMART FORM DEFAULTS (M2 R2)
// ==========================================

export interface ResolvedLoanTypeMatch {
  loanType: LoanType | null;
  defaultDurationMinutes: number | null;
  matchedBy: 'exact_activity' | 'exact_loan' | 'semantic_map' | 'sport_keyword' | 'none';
}

function normalizeToken(value?: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

const ACTIVITY_TO_LOAN_FALLBACKS: ReadonlyArray<{
  activityMatch: RegExp;
  loanId: string;
  loanNameMatch: RegExp;
}> = [
  { activityMatch: /^TALLER CCD$/, loanId: 'TALLER_REGULAR', loanNameMatch: /TALLER FORMATIVO CCD/ },
  { activityMatch: /^TALLER MUNICIPAL$/, loanId: 'TALLER_MUNICIPAL', loanNameMatch: /TALLER MUNICIPAL/ },
  { activityMatch: /^TALLER JJV$/, loanId: 'PRESTAMO_COMUNITARIO', loanNameMatch: /PRESTAMO COMUNITARIO/ },
  { activityMatch: /^ENSAYO/, loanId: 'ENSAYO_ARTISTICO', loanNameMatch: /ENSAYO ARTISTICO/ },
  { activityMatch: /^(CHARLA|ACTIVIDAD MUNICIPAL)$/, loanId: 'PRESTAMO_INSTITUCIONAL', loanNameMatch: /PRESTAMO INSTITUCIONAL/ },
  { activityMatch: /^PRESTAMO/, loanId: 'PRESTAMO_COMUNITARIO', loanNameMatch: /PRESTAMO COMUNITARIO/ },
  { activityMatch: /^CUMPLEANOS$/, loanId: 'EVENTO_CELEBRACION', loanNameMatch: /EVENTO|CELEBRACION/ },
];

export function resolveLoanTypeForActivity(
  tipoActividad?: string,
  availableLoanTypes: readonly LoanType[] = [],
  descripcion?: string,
  currentTipoPrestamo?: string
): ResolvedLoanTypeMatch {
  if (!availableLoanTypes || availableLoanTypes.length === 0) {
    return { loanType: null, defaultDurationMinutes: null, matchedBy: 'none' };
  }

  const normActivity = normalizeToken(tipoActividad);
  const normDesc = normalizeToken(descripcion);
  const normCurrentLoan = normalizeToken(currentTipoPrestamo);

  // Sport keyword specialization for generic TALLER CCD / OTROS
  if (
    (normActivity === 'TALLER CCD' || normActivity === 'OTROS' || !normActivity) &&
    /(DEPORT|FUTBOL|BASQUET|VOLEIBOL|GIMNASIO|ATLET|ENTRENAM)/.test(normDesc)
  ) {
    const sportLoan = availableLoanTypes.find(
      (lt) => lt.id === 'USO_DEPORTIVO' || /DEPORTIVO|RECREATIVO/.test(normalizeToken(lt.name))
    );
    if (sportLoan) {
      return {
        loanType: sportLoan,
        defaultDurationMinutes:
          typeof sportLoan.defaultDurationMinutes === 'number' && sportLoan.defaultDurationMinutes > 0
            ? sportLoan.defaultDurationMinutes
            : null,
        matchedBy: 'sport_keyword',
      };
    }
  }

  // Exact match by activity name
  if (normActivity) {
    const exactAct = availableLoanTypes.find((lt) => normalizeToken(lt.name) === normActivity);
    if (exactAct) {
      return {
        loanType: exactAct,
        defaultDurationMinutes:
          typeof exactAct.defaultDurationMinutes === 'number' && exactAct.defaultDurationMinutes > 0
            ? exactAct.defaultDurationMinutes
            : null,
        matchedBy: 'exact_activity',
      };
    }
  }

  // Semantic mapping from ActivityTypeItem -> LoanType
  if (normActivity) {
    for (const rule of ACTIVITY_TO_LOAN_FALLBACKS) {
      if (rule.activityMatch.test(normActivity)) {
        const matched =
          availableLoanTypes.find((lt) => lt.id === rule.loanId) ||
          availableLoanTypes.find((lt) => rule.loanNameMatch.test(normalizeToken(lt.name)));
        if (matched) {
          return {
            loanType: matched,
            defaultDurationMinutes:
              typeof matched.defaultDurationMinutes === 'number' && matched.defaultDurationMinutes > 0
                ? matched.defaultDurationMinutes
                : null,
            matchedBy: 'semantic_map',
          };
        }
      }
    }
  }

  // Fallback to currentTipoPrestamo if explicit
  if (normCurrentLoan) {
    const exactLoan = availableLoanTypes.find((lt) => normalizeToken(lt.name) === normCurrentLoan);
    if (exactLoan) {
      return {
        loanType: exactLoan,
        defaultDurationMinutes:
          typeof exactLoan.defaultDurationMinutes === 'number' && exactLoan.defaultDurationMinutes > 0
            ? exactLoan.defaultDurationMinutes
            : null,
        matchedBy: 'exact_loan',
      };
    }
  }

  return { loanType: null, defaultDurationMinutes: null, matchedBy: 'none' };
}

export function computeAutoEndTime(
  startTime: string,
  durationMinutes: number,
  options: { respectRegularEndCap?: boolean } = {}
): string {
  if (!startTime || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    return startTime || '09:30';
  }
  const startMin = timeToMinutes(startTime);
  const rawEnd = startMin + Math.round(durationMinutes);

  if (options.respectRegularEndCap !== false && startMin < REGULAR_LOAN_END_MINUTES && rawEnd > REGULAR_LOAN_END_MINUTES) {
    return formatMinutesToTime(REGULAR_LOAN_END_MINUTES);
  }
  return formatMinutesToTime(Math.min(23 * 60 + 59, Math.max(startMin + 15, rawEnd)));
}

export function extractHistoricalMunicipalUnits(
  reservations: readonly Reservation[] = [],
  maxItems = 25
): string[] {
  const counts = new Map<string, { label: string; count: number }>();

  for (const row of reservations) {
    if (!row || (row as any).eliminada === true || row.estado === 'eliminada') continue;
    const raw = (row.unidadMunicipal || '').trim().replace(/\s+/g, ' ');
    if (!raw) continue;
    const key = normalizeToken(raw);
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { label: raw, count: 1 });
    }
  }

  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'es'))
    .slice(0, Math.max(0, maxItems))
    .map((entry) => entry.label);
}

export interface ContextualResourceSuggestionInput {
  descripcion?: string;
  tipoActividad?: string;
  espacio?: string;
  cantidadParticipantes?: number;
  availableEquipment: readonly EquipmentItem[];
  existingSelected?: readonly ReservationEquipmentRequest[];
  slotAvailability?: ReadonlyArray<{ item: EquipmentItem; availableQuantity: number }>;
}

export interface ContextualResourceSuggestionResult {
  suggestedItems: ReservationEquipmentRequest[];
  reasonLabel: string;
}

export function suggestContextualResources(
  input: ContextualResourceSuggestionInput
): ContextualResourceSuggestionResult {
  const {
    descripcion = '',
    tipoActividad = '',
    espacio = '',
    cantidadParticipantes = 0,
    availableEquipment = [],
    existingSelected = [],
    slotAvailability,
  } = input;

  if (!availableEquipment.length) {
    return { suggestedItems: [], reasonLabel: '' };
  }

  const text = normalizeEquipmentName(`${descripcion} ${tipoActividad} ${espacio}`);
  const existingIds = new Set(existingSelected.map((e) => e.equipmentId));
  const wantedTerms: Array<{ pattern: RegExp; reason: string }> = [];

  if (/(charla|present|diapo|capacita|asamblea|ceremonia|auditorio|conferen|cine)/.test(text)) {
    wantedTerms.push({ pattern: /proyector|data show|telon|notebook|puntero/, reason: 'presentación audiovisual' });
  }
  if (/(danza|baile|musica|coro|ensayo|audio|sonido|zumba|espejos|acto)/.test(text) || cantidadParticipantes > 25) {
    wantedTerms.push({ pattern: /parlante|amplificador|microfono/, reason: 'sonido y amplificación' });
  }
  if (/(taller|reunion|cumplean|celebrac|manual|tejido|cam|adulto mayor|vecin)/.test(text)) {
    wantedTerms.push({ pattern: /mesa|silla/, reason: 'mobiliario de apoyo' });
  }
  if (/(deport|futbol|basquet|voleibol|gimnasio|multicancha)/.test(text)) {
    wantedTerms.push({ pattern: /balon|cono|malla|parlante/, reason: 'equipamiento deportivo o audio' });
  }

  if (wantedTerms.length === 0) {
    return { suggestedItems: [], reasonLabel: '' };
  }

  const availabilityById = new Map<string, number>();
  if (slotAvailability) {
    for (const entry of slotAvailability) {
      availabilityById.set(entry.item.id, entry.availableQuantity);
    }
  }

  const suggestedItems: ReservationEquipmentRequest[] = [];
  const reasons = new Set<string>();

  for (const eq of availableEquipment) {
    if (existingIds.has(eq.id)) continue;
    const stock = availabilityById.has(eq.id) ? availabilityById.get(eq.id)! : eq.totalQuantity;
    if (stock <= 0) continue;

    const eqNorm = normalizeEquipmentName(`${eq.name} ${eq.category}`);
    for (const term of wantedTerms) {
      if (term.pattern.test(eqNorm)) {
        suggestedItems.push({
          equipmentId: eq.id,
          equipmentName: eq.name,
          quantity: 1,
        });
        reasons.add(term.reason);
        break;
      }
    }
  }

  return {
    suggestedItems: suggestedItems.slice(0, 4),
    reasonLabel: Array.from(reasons).join(', '),
  };
}

// ==========================================
// 2. PRE-CONFIRMATION READINESS ENGINE (M2 R3)
// ==========================================

export type ReadinessSeverity = 'block' | 'warning' | 'info';
export type ReadinessCategory =
  | 'incomplete'
  | 'capacity'
  | 'quota'
  | 'duplicate'
  | 'restriction'
  | 'logistics'
  | 'conflict';

export interface ReadinessIssue {
  code: string;
  severity: ReadinessSeverity;
  category: ReadinessCategory;
  message: string;
  field?: string;
}

export interface SpaceCapacityDelta {
  spaceName: string;
  capacity: number;
  requested: number;
  availableDelta: number; // cupoDisponible = capacity - requested
  exceeded: boolean;
}

export interface ReservationReadinessInput {
  formData: Partial<Reservation>;
  bookingMode?: 'single' | 'specific' | 'pattern';
  specificDates?: readonly string[];
  generatedDates?: readonly string[];
  reviewSlots?: ReadonlyArray<{
    fecha: string;
    espacio: string;
    horaInicio: string;
    horaFin: string;
    terminaDiaSiguiente?: boolean;
    sourceId?: string;
  }>;
  availableSpaces?: readonly SpaceInfo[];
  allSpaces?: readonly SpaceInfo[];
  allReservations?: readonly Reservation[];
  spaceBlocks?: readonly SpaceBlock[];
  equipmentList?: readonly EquipmentItem[];
  enableSingleSecondSpace?: boolean;
  singleSecondSpace?: string;
  singleSecondStartTime?: string;
  singleSecondEndTime?: string;
  additionalSpaces?: readonly AdditionalSpaceSlot[];
  conflicts?: readonly Reservation[];
  candidateConflictDates?: readonly string[];
  allowConflictOverride?: boolean;
  isExtensionAuthorized?: boolean;
  isHolidayAuthorized?: boolean;
  allowBirthdayLimitOverride?: boolean;
  requestedCakes?: number;
  estimatedCakeStock?: number | null;
  cakeCapacity?: number;
  cakeStockFailed?: boolean;
  potentialDuplicates?: readonly PotentialDuplicateMatch[];
  editingReservation?: Reservation | null;
  equipmentShortageError?: string;
  preserveExistingSchedule?: boolean;
}

export interface ReservationReadinessReport {
  ready: boolean;
  blockingIssues: ReadinessIssue[];
  warnings: ReadinessIssue[];
  infos: ReadinessIssue[];
  allIssues: ReadinessIssue[];
  incompleteFields: string[];
  capacityDeltas: SpaceCapacityDelta[];
  cakeQuota: {
    applicable: boolean;
    requested: number;
    estimatedRemaining: number | null;
    capacity: number;
    failed: boolean;
    exceeded: boolean;
  };
  birthdayQuota: {
    applicable: boolean;
    maxPerDay: number;
    violatedDates: string[];
    maxExistingOnDay: number;
    overridden: boolean;
  };
  duplicateSummary: {
    count: number;
    matches: PotentialDuplicateMatch[];
  };
}

function isCommitmentCategoryEligible(tipoActividad?: string, tipoPrestamo?: string): boolean {
  const combined = `${normalizeToken(tipoActividad)} ${normalizeToken(tipoPrestamo)}`;
  return combined.includes('PRESTAMO') || combined.includes('CUMPLEAN');
}

export function evaluateReservationReadiness(
  input: ReservationReadinessInput
): ReservationReadinessReport {
  const {
    formData,
    bookingMode = 'single',
    specificDates = [],
    generatedDates = [],
    reviewSlots = [],
    availableSpaces = [],
    allSpaces,
    allReservations = [],
    spaceBlocks = [],
    equipmentList = [],
    enableSingleSecondSpace = false,
    singleSecondSpace = '',
    additionalSpaces = [],
    conflicts,
    candidateConflictDates = [],
    allowConflictOverride = false,
    isExtensionAuthorized,
    isHolidayAuthorized = false,
    allowBirthdayLimitOverride = false,
    requestedCakes,
    estimatedCakeStock = null,
    cakeCapacity = CAKE_CAPACITY,
    cakeStockFailed = false,
    potentialDuplicates,
    editingReservation,
    equipmentShortageError,
    preserveExistingSchedule = false,
  } = input;

  const issues: ReadinessIssue[] = [];
  const incompleteFields: string[] = [];

  // 1. Incomplete required fields & format validation
  const descCheck = validateActivityDescription(formData.descripcion);
  if (!descCheck.isValid) {
    incompleteFields.push('descripcion');
    issues.push({
      code: 'INCOMPLETE_DESCRIPTION',
      severity: 'block',
      category: 'incomplete',
      field: 'descripcion',
      message: descCheck.error || 'Ingresa el nombre de la actividad.',
    });
  }

  if (!formData.tipoActividad?.trim()) {
    incompleteFields.push('tipoActividad');
    issues.push({
      code: 'INCOMPLETE_ACTIVITY_TYPE',
      severity: 'block',
      category: 'incomplete',
      field: 'tipoActividad',
      message: 'Selecciona el tipo de actividad.',
    });
  }

  if (!formData.espacio?.trim()) {
    incompleteFields.push('espacio');
    issues.push({
      code: 'INCOMPLETE_SPACE',
      severity: 'block',
      category: 'incomplete',
      field: 'espacio',
      message: 'Selecciona un espacio disponible.',
    });
  }

  const targetDate = formData.fecha || editingReservation?.fecha || '';
  if (bookingMode === 'single' && !targetDate) {
    incompleteFields.push('fecha');
    issues.push({
      code: 'INCOMPLETE_DATE',
      severity: 'block',
      category: 'incomplete',
      field: 'fecha',
      message: 'Indica la fecha de la reserva.',
    });
  } else if (bookingMode === 'specific' && specificDates.length === 0 && !preserveExistingSchedule) {
    incompleteFields.push('fecha');
    issues.push({
      code: 'INCOMPLETE_SPECIFIC_DATES',
      severity: 'block',
      category: 'incomplete',
      field: 'fecha',
      message: 'Selecciona al menos una fecha específica.',
    });
  } else if (bookingMode === 'pattern' && generatedDates.length === 0 && !preserveExistingSchedule) {
    incompleteFields.push('fecha');
    issues.push({
      code: 'INCOMPLETE_PATTERN_DATES',
      severity: 'block',
      category: 'incomplete',
      field: 'fecha',
      message: 'El patrón recurrente no genera sesiones válidas.',
    });
  }

  const timeCheck = validateTimeRange(
    formData.horaInicio || '',
    formData.horaFin || '',
    Boolean(formData.terminaDiaSiguiente)
  );
  if (!timeCheck.isValid) {
    incompleteFields.push('horario');
    issues.push({
      code: 'INVALID_TIME_RANGE',
      severity: 'block',
      category: 'incomplete',
      field: 'horaFin',
      message: timeCheck.error || 'Horario inválido.',
    });
  }

  if (!formData.responsable || formData.responsable.trim().length < 2) {
    incompleteFields.push('responsable');
    issues.push({
      code: 'INCOMPLETE_APPLICANT',
      severity: 'block',
      category: 'incomplete',
      field: 'responsable',
      message: 'Ingresa el nombre del solicitante o responsable (mínimo 2 caracteres).',
    });
  }

  const rutCheck = validateRut(formData.rut || '', true);
  if (!rutCheck.isValid) {
    issues.push({
      code: 'INVALID_RUT',
      severity: 'block',
      category: 'incomplete',
      field: 'rut',
      message: rutCheck.error || 'RUT inválido.',
    });
  }
  const emailCheck = validateEmail(formData.emailContacto || '', true);
  if (!emailCheck.isValid) {
    issues.push({
      code: 'INVALID_EMAIL',
      severity: 'block',
      category: 'incomplete',
      field: 'emailContacto',
      message: emailCheck.error || 'Correo electrónico inválido.',
    });
  }
  const phoneCheck = validatePhone(formData.telefonoContacto || '', true);
  if (!phoneCheck.isValid) {
    issues.push({
      code: 'INVALID_PHONE',
      severity: 'block',
      category: 'incomplete',
      field: 'telefonoContacto',
      message: phoneCheck.error || 'Teléfono inválido.',
    });
  }

  // 2. Space active & capacity / aforo (cupoDisponible = capacity - requested)
  const spaceCatalog = allSpaces || availableSpaces;
  const requestedParticipants = Math.max(0, Number(formData.cantidadParticipantes) || 0);
  const candidateSpaceNames = new Set<string>();
  if (formData.espacio?.trim()) candidateSpaceNames.add(formData.espacio.trim());
  if (enableSingleSecondSpace && singleSecondSpace.trim()) {
    candidateSpaceNames.add(singleSecondSpace.trim());
  }
  for (const extra of additionalSpaces) {
    if (extra.espacio?.trim()) candidateSpaceNames.add(extra.espacio.trim());
  }
  for (const slot of reviewSlots) {
    if (slot.espacio?.trim()) candidateSpaceNames.add(slot.espacio.trim());
  }

  const capacityDeltas: SpaceCapacityDelta[] = [];
  for (const spaceName of candidateSpaceNames) {
    const matchingSpace = spaceCatalog.find(
      (s) => normalizeSpace(s.name) === normalizeSpace(spaceName)
    );
    if (matchingSpace && matchingSpace.activo === false) {
      issues.push({
        code: 'SPACE_DISABLED',
        severity: 'block',
        category: 'logistics',
        field: 'espacio',
        message: `El espacio '${spaceName}' se encuentra inactivo y no admite nuevas reservas.`,
      });
    }

    const capacity = getRecommendedSpaceCapacity(spaceName, [...spaceCatalog]);
    const availableDelta = capacity - requestedParticipants;
    const exceeded = requestedParticipants > 0 && requestedParticipants > capacity;
    capacityDeltas.push({
      spaceName,
      capacity,
      requested: requestedParticipants,
      availableDelta,
      exceeded,
    });
    if (exceeded) {
      issues.push({
        code: 'CAPACITY_EXCEEDED',
        severity: 'warning',
        category: 'capacity',
        field: 'cantidadParticipantes',
        message: `Aforo excedido en ${spaceName}: ${requestedParticipants} participantes solicitados para capacidad sugerida de ${capacity} (déficit de ${Math.abs(availableDelta)} cupo(s)).`,
      });
    }
  }

  // 3. Slots to evaluate for conflicts, blocks, holidays, birthday quota, and equipment
  const slotsToCheck =
    reviewSlots.length > 0
      ? reviewSlots
      : targetDate && formData.horaInicio && formData.horaFin && formData.espacio
      ? [
          {
            fecha: targetDate,
            espacio: formData.espacio,
            horaInicio: formData.horaInicio,
            horaFin: formData.horaFin,
            terminaDiaSiguiente: Boolean(formData.terminaDiaSiguiente),
            sourceId: editingReservation?.id,
          },
        ]
      : [];

  // 3a. Conflicts
  const detectedConflicts: Reservation[] = conflicts
    ? [...conflicts]
    : slotsToCheck.flatMap((slot) =>
        checkSingleConflict(
          {
            id: slot.sourceId || editingReservation?.id,
            fecha: slot.fecha,
            horaInicio: slot.horaInicio,
            horaFin: slot.horaFin,
            espacio: slot.espacio,
            terminaDiaSiguiente: slot.terminaDiaSiguiente,
          },
          allReservations,
          slot.sourceId || editingReservation?.id,
          formData.serieRecurrente || formData.recurrenteId
        )
      );

  if (detectedConflicts.length > 0 || candidateConflictDates.length > 0) {
    issues.push({
      code: 'SPACE_TIME_CONFLICT',
      severity: allowConflictOverride ? 'warning' : 'block',
      category: 'conflict',
      field: 'espacio',
      message: allowConflictOverride
        ? `Topamiento horario autorizado manualmente (${detectedConflicts.length || candidateConflictDates.length} conflicto(s)).`
        : `Se detectaron ${detectedConflicts.length || candidateConflictDates.length} topamiento(s) horario(s) sin resolver ni autorizar.`,
    });
  }

  // 3b. Maintenance blocks
  if (spaceBlocks.length > 0 && slotsToCheck.length > 0) {
    const blockConflicts = findMaintenanceBlockConflicts(
      slotsToCheck.map((s) => ({
        fecha: s.fecha,
        espacio: s.espacio,
        horaInicio: s.horaInicio,
        horaFin: s.horaFin,
        terminaDiaSiguiente: s.terminaDiaSiguiente,
      })),
      spaceBlocks
    );
    if (blockConflicts.length > 0) {
      issues.push({
        code: 'MAINTENANCE_BLOCK_CONFLICT',
        severity: 'block',
        category: 'logistics',
        field: 'espacio',
        message: `El espacio tiene un bloqueo activo por ${blockConflicts[0].block.motivo} el ${blockConflicts[0].fecha} (${blockConflicts[0].overlap}).`,
      });
    }
  }

  // 3c. Extended hours & holidays
  const scheduleCheck = checkLoanScheduleLimit(
    formData.horaInicio || '',
    formData.horaFin || '',
    Boolean(formData.terminaDiaSiguiente)
  );
  const extAuthorized =
    isExtensionAuthorized !== undefined
      ? isExtensionAuthorized
      : Boolean(formData.horarioExtendidoAutorizado);
  if (scheduleCheck.requiresAuthorization && !extAuthorized) {
    issues.push({
      code: 'EXTENSION_AUTH_REQUIRED',
      severity: 'block',
      category: 'restriction',
      field: 'horaFin',
      message: scheduleCheck.reason || 'El horario extendido requiere autorización de Coordinador o Administrador.',
    });
  }

  if (bookingMode === 'single' && targetDate && !preserveExistingSchedule) {
    const holiday = getChileanHolidayInfo(targetDate);
    if (holiday && !isHolidayAuthorized) {
      issues.push({
        code: 'HOLIDAY_AUTH_REQUIRED',
        severity: 'block',
        category: 'restriction',
        field: 'fecha',
        message: `La fecha ${targetDate} corresponde a un feriado nacional (${holiday.name}) y requiere clave de autorización.`,
      });
    }
  }

  // 3d. Activity-type restrictions
  if (normalizeActivityType(formData.tipoActividad) === 'TALLER MUNICIPAL' && !formData.unidadMunicipal?.trim()) {
    issues.push({
      code: 'MUNICIPAL_UNIT_MISSING',
      severity: 'warning',
      category: 'restriction',
      field: 'unidadMunicipal',
      message: 'Taller Municipal sin dirección o departamento responsable indicado.',
    });
  }

  if (
    isCommitmentCategoryEligible(formData.tipoActividad, formData.tipoPrestamo) ||
    formData.requiereCartaCompromiso
  ) {
    issues.push({
      code: 'COMMITMENT_LETTER_CONTEXT',
      severity: 'info',
      category: 'restriction',
      message: 'Actividad sujeta a Carta de Compromiso.',
    });
  }

  // 3e. Daily birthday quota (max 2/day)
  const isBirthday = normalizeActivityType(formData.tipoActividad) === 'CUMPLEANOS';
  const violatedDates: string[] = [];
  let maxExistingOnDay = 0;

  if (isBirthday && slotsToCheck.length > 0) {
    const excludeIds = new Set<string>();
    if (editingReservation?.id) excludeIds.add(editingReservation.id);
    for (const s of slotsToCheck) {
      if (s.sourceId) excludeIds.add(s.sourceId);
    }

    const candByDate = new Map<string, Set<string>>();
    for (const s of slotsToCheck) {
      if (!s.fecha) continue;
      const set = candByDate.get(s.fecha) || new Set<string>();
      const seriesKey = (formData.serieRecurrente || formData.recurrenteId || '').trim();
      set.add(seriesKey ? `series:${seriesKey}:${s.fecha}` : `cand:${editingReservation?.id || 'new'}:${s.fecha}`);
      candByDate.set(s.fecha, set);
    }

    for (const [dateKey, candKeys] of candByDate.entries()) {
      const existingKeys = new Set<string>();
      for (const r of allReservations) {
        if (!r.fecha || excludeIds.has(r.id)) continue;
        if (normalizeActivityType(r.tipoActividad) !== 'CUMPLEANOS') continue;
        if (!isReservationActiveForAvailability(r, new Set())) continue;
        if (r.fecha.trim().split('T')[0] !== dateKey) continue;
        const sId = (r.serieRecurrente || r.recurrenteId || '').trim();
        existingKeys.add(sId ? `series:${sId}:${dateKey}` : `id:${r.id}`);
      }
      if (existingKeys.size > maxExistingOnDay) maxExistingOnDay = existingKeys.size;
      if (existingKeys.size + candKeys.size > 2) {
        violatedDates.push(dateKey);
      }
    }

    if (violatedDates.length > 0) {
      issues.push({
        code: 'BIRTHDAY_DAILY_LIMIT',
        severity: allowBirthdayLimitOverride ? 'warning' : 'block',
        category: 'quota',
        field: 'fecha',
        message: allowBirthdayLimitOverride
          ? `Excepción autorizada al límite de 2 cumpleaños diarios (${violatedDates.join(', ')}).`
          : `Cupo diario de cumpleaños alcanzado (máximo 2 por día) en: ${violatedDates.join(', ')}.`,
      });
    }
  }

  // 3f. Municipal cake quota (15/yr)
  const municipal = isMunicipalActivity(formData.tipoActividad);
  const computedRequestedCakes =
    requestedCakes !== undefined
      ? requestedCakes
      : Number(formData.cantidadTortas) || 0;
  const cakeApplicable =
    municipal &&
    (computedRequestedCakes > 0 ||
      slotsToCheck.some((s) => isCakeDate(s.fecha)));
  const cakeExceeded = Boolean(
    computedRequestedCakes > 0 &&
      estimatedCakeStock !== null &&
      estimatedCakeStock < 0
  );

  if (computedRequestedCakes > 0 && cakeStockFailed) {
    issues.push({
      code: 'CAKE_STOCK_UNAVAILABLE',
      severity: 'block',
      category: 'quota',
      message: 'No se pudo verificar el saldo anual de tortas municipales. Recarga el inventario antes de confirmar.',
    });
  } else if (cakeExceeded) {
    issues.push({
      code: 'CAKE_QUOTA_EXCEEDED',
      severity: 'block',
      category: 'quota',
      message: `Cupo anual de tortas municipales insuficiente (quedan ${Math.max(0, (estimatedCakeStock ?? 0) + computedRequestedCakes)} disponibles de ${cakeCapacity}; déficit de ${Math.abs(estimatedCakeStock!)}).`,
    });
  }

  // 3g. Equipment shortages & montaje completeness
  let shortageMsg = equipmentShortageError || '';
  if (!shortageMsg && (formData.equipamientoSolicitado?.length || 0) > 0 && equipmentList.length > 0 && slotsToCheck.length > 0) {
    const candRows: Reservation[] = slotsToCheck.map((s, idx) => ({
      id: s.sourceId || editingReservation?.id || `READINESS_CAND_${idx}`,
      fecha: s.fecha,
      horaInicio: s.horaInicio,
      horaFin: s.horaFin,
      espacio: s.espacio,
      terminaDiaSiguiente: Boolean(s.terminaDiaSiguiente),
      responsable: formData.responsable || 'Solicitante',
      tipoActividad: formData.tipoActividad || 'TALLER CCD',
      descripcion: formData.descripcion || 'Actividad',
      actividadRecurrente: 'No',
      equipamientoSolicitado: formData.equipamientoSolicitado,
      estado: 'activa',
    }));
    const focusIds = new Set(candRows.map((c) => c.id));
    const mergedRows = [
      ...allReservations.filter((r) => !focusIds.has(r.id)),
      ...candRows,
    ];
    shortageMsg = findEquipmentShortage(mergedRows, equipmentList, focusIds) || '';
  }

  if (shortageMsg) {
    issues.push({
      code: 'EQUIPMENT_SHORTAGE',
      severity: 'block',
      category: 'logistics',
      field: 'equipamientoSolicitado',
      message: shortageMsg,
    });
  }

  if (formData.montaje && !formData.montaje.instrucciones?.trim()) {
    issues.push({
      code: 'SETUP_INSTRUCTIONS_EMPTY',
      severity: 'warning',
      category: 'logistics',
      field: 'montaje',
      message: 'Se configuró montaje de sala sin instrucciones operativas de apoyo.',
    });
  }

  // 3h. Potential duplicates
  let resolvedDuplicates: PotentialDuplicateMatch[] = potentialDuplicates ? [...potentialDuplicates] : [];
  if (!potentialDuplicates && allReservations.length > 0 && slotsToCheck.length > 0) {
    const excludeIds = new Set<string>();
    if (editingReservation?.id) excludeIds.add(editingReservation.id);
    for (const s of slotsToCheck) {
      if (s.sourceId) excludeIds.add(s.sourceId);
    }
    const excludeSeriesId = formData.serieRecurrente || formData.recurrenteId;
    const seen = new Set<string>();
    for (const s of slotsToCheck.slice(0, 12)) {
      const slotMatches = findPotentialDuplicatesForCandidate(
        {
          fecha: s.fecha,
          espacio: s.espacio,
          horaInicio: s.horaInicio,
          horaFin: s.horaFin,
          terminaDiaSiguiente: s.terminaDiaSiguiente,
          responsable: formData.responsable,
          rut: formData.rut,
          telefonoContacto: formData.telefonoContacto,
          descripcion: formData.descripcion,
          tipoActividad: formData.tipoActividad,
        },
        allReservations,
        { excludeIds, excludeSeriesId }
      );
      for (const m of slotMatches) {
        if (!seen.has(m.reservation.id)) {
          seen.add(m.reservation.id);
          resolvedDuplicates.push(m);
        }
      }
    }
    resolvedDuplicates = resolvedDuplicates.slice(0, 5);
  }

  if (resolvedDuplicates.length > 0) {
    issues.push({
      code: 'POTENTIAL_DUPLICATE_FOUND',
      severity: 'warning',
      category: 'duplicate',
      message: `Se detectaron ${resolvedDuplicates.length} posible(s) reserva(s) duplicada(s) en horario coincidente.`,
    });
  }

  // 3i. Validate interval structure exists on candidate slots
  if (slotsToCheck.length > 0) {
    const hasInvalidSlot = slotsToCheck.some((s) => getTimeIntervalsForReservation(s).length === 0);
    if (hasInvalidSlot && timeCheck.isValid) {
      issues.push({
        code: 'INVALID_INTERVAL_SLOT',
        severity: 'block',
        category: 'incomplete',
        message: 'Uno o más tramos horarios no producen un intervalo válido.',
      });
    }
  }

  const blockingIssues = issues.filter((i) => i.severity === 'block');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const infos = issues.filter((i) => i.severity === 'info');

  return {
    ready: blockingIssues.length === 0,
    blockingIssues,
    warnings,
    infos,
    allIssues: issues,
    incompleteFields,
    capacityDeltas,
    cakeQuota: {
      applicable: cakeApplicable,
      requested: computedRequestedCakes,
      estimatedRemaining: estimatedCakeStock,
      capacity: cakeCapacity,
      failed: cakeStockFailed,
      exceeded: cakeExceeded,
    },
    birthdayQuota: {
      applicable: isBirthday,
      maxPerDay: 2,
      violatedDates,
      maxExistingOnDay,
      overridden: allowBirthdayLimitOverride,
    },
    duplicateSummary: {
      count: resolvedDuplicates.length,
      matches: resolvedDuplicates,
    },
  };
}
