import type {
  EquipmentItem,
  Reservation,
  ReservationEquipmentRequest,
  RoomSetupType,
  SpaceInfo,
} from '../types';
import type { AuthUser } from '../services/authService';
import type { AutomationControlState } from './automationControl';
import {
  createAutomationEvent,
  type AutomationDispatchResult,
  type AutomationEventBus,
} from './automationEventBus';
import { DEFAULT_EQUIPMENT_ITEMS } from '../data/equipmentData';
import { SPACES_LIST } from '../data/spacesData';
import {
  getTimeIntervalsForReservation,
  isReservationActiveForAvailability,
  normalizeSpace,
} from './conflictDetector';
import { normalizeEquipmentName, resolveEquipment } from './equipmentAllocation';
import { CAKE_CAPACITY, isCakeDate, isMunicipalActivity } from './reservationCakes';
import {
  addCalendarDaysIsoPure,
  formatIsoToSlashDatePure,
  formatSantiagoTimestampPure,
  getSantiagoDateTimePartsPure,
  getSantiagoLocalDateStringPure,
  getWeekdayFromIsoPure,
} from './reservationMetrics';
import { normalizeActivityType } from './reservationVisuals';

export type LogisticsPeriodMode = 'diario' | 'semanal';

export const LOGISTICS_SETUP_LABELS: Record<RoomSetupType, string> = {
  auditorio: 'Auditorio',
  aula: 'Aula',
  u: 'En U',
  circulo: 'Círculo',
  mesas: 'Mesas de trabajo',
  despejado: 'Espacio despejado',
};

export const LOGISTICS_SETUP_INSTRUCTIONS: Record<RoomSetupType, string> = {
  auditorio:
    'Organizar sillas en filas orientadas hacia la presentación. Confirmar pasillos y espacio de circulación en terreno.',
  aula: 'Orientar mesas y sillas hacia el relator. Confirmar mobiliario y circulación en terreno.',
  u: 'Disponer mesas y sillas en U, con el centro libre. Confirmar cantidades y circulación en terreno.',
  circulo: 'Disponer sillas en círculo para facilitar la conversación. Mantener el centro despejado.',
  mesas:
    'Agrupar mesas para trabajo en equipos. Confirmar cuántas personas admite cada mesa y el espacio de circulación.',
  despejado:
    'Dejar libre el área central de la actividad. Revisar en terreno la ubicación de recursos y objetos móviles.',
};

export const PHYSICAL_RELEASE_AUTHORIZED_ROLES: readonly string[] = [
  'Administrador',
  'Coordinador',
  'Auxiliar',
  'Recepción',
  'Gestión',
];

export interface InventoryArticleAlertInput {
  locationId: string;
  locationName: string;
  articleId: string;
  articleName: string;
  quantity: number;
  minimumQuantity: number | null;
}

export type PhysicalReleaseStatus =
  | 'not_applicable'
  | 'pending_physical_confirmation'
  | 'physically_confirmed';

export interface PhysicalResourceReleaseState {
  reservationId: string;
  requiresPhysicalConfirmation: true;
  status: PhysicalReleaseStatus;
  confirmedBy?: string;
  confirmedAtSantiago?: string;
  notes?: string;
  hasEquipment: boolean;
  totalUnits: number;
  canAutoRelease: false;
}

export interface PhysicalReleaseConfirmInput {
  reservation: Reservation;
  actor: Partial<AuthUser> | null | undefined;
  humanConfirmed: boolean;
  notes?: string;
  confirmedItems?: readonly ReservationEquipmentRequest[];
}

export interface PhysicalReleaseGuardResult {
  allowed: boolean;
  requiresPhysicalConfirmation: true;
  reason?: string;
  releaseState: PhysicalResourceReleaseState;
  dispatchResult?: AutomationDispatchResult;
}

export interface LogisticsPrepItem {
  reservationId: string;
  fecha: string;
  fechaFormateada: string;
  horaInicio: string;
  horaFin: string;
  terminaDiaSiguiente: boolean;
  espacio: string;
  actividad: string;
  tipoActividad: string;
  responsable: string;
  estado: string;
  importante: boolean;
  cantidadParticipantes: number;
  montaje: {
    configured: boolean;
    tipo: RoomSetupType | null;
    label: string;
    instrucciones: string;
  };
  equipamiento: Array<{
    equipmentId: string;
    equipmentName: string;
    quantity: number;
    notes?: string;
    existsInCatalog: boolean;
  }>;
  totalEquipmentUnits: number;
  cantidadTortas: number;
  comentarios: string;
  physicalReleaseState: PhysicalResourceReleaseState;
  incompatibilityCount: number;
  pendingAlertCount: number;
}

export type LogisticsIncompatibilitySeverity = 'alta' | 'media' | 'baja';

export type LogisticsIncompatibilityCode =
  | 'OUTDOOR_SENSITIVE_EQUIPMENT'
  | 'KITCHEN_HYGIENE_CONFLICT'
  | 'SILENT_SPACE_AUDIO_CONFLICT'
  | 'CLEAR_SETUP_FURNITURE_CONFLICT'
  | 'UNKNOWN_EQUIPMENT_REFERENCE'
  | 'EQUIPMENT_STOCK_SHORTAGE'
  | 'SETUP_SPACE_MISMATCH'
  | 'CAKE_NON_MUNICIPAL_OR_OUT_OF_WINDOW';

export interface LogisticsIncompatibility {
  id: string;
  code: LogisticsIncompatibilityCode;
  severity: LogisticsIncompatibilitySeverity;
  reservationId: string;
  fecha: string;
  espacio: string;
  actividad: string;
  equipmentId?: string;
  equipmentName?: string;
  message: string;
  suggestedAction: string;
}

export type LogisticsPendingReason =
  | 'MISSING_MONTAJE_FOR_EVENT'
  | 'MISSING_EQUIPMENT_FOR_MULTIMEDIA_EVENT'
  | 'PENDING_PHYSICAL_RETURN_CONFIRMATION'
  | 'LOW_WAREHOUSE_STOCK'
  | 'CAKE_LOGISTICS_PREPARATION'
  | 'EQUIPMENT_SHORTAGE_UNRESOLVED';

export interface LogisticsPendingAlert {
  id: string;
  reason: LogisticsPendingReason;
  priority: 'alta' | 'media' | 'baja';
  fecha?: string;
  reservationId?: string;
  entityLabel: string;
  message: string;
  suggestedAction: string;
}

export interface LogisticsSummaryOptions {
  periodMode?: LogisticsPeriodMode;
  anchorDate?: string;
  startDate?: string;
  endDate?: string;
  spaces?: readonly SpaceInfo[];
  equipmentCatalog?: readonly EquipmentItem[];
  warehouseLowStockItems?: readonly InventoryArticleAlertInput[];
  physicalConfirmations?: ReadonlyMap<string, PhysicalResourceReleaseState>;
  nowSantiagoMinutes?: number;
  todaySantiago?: string;
}

export interface LogisticsSummary {
  periodMode: LogisticsPeriodMode;
  startDate: string;
  endDate: string;
  generatedAtSantiago: string;
  prepItems: LogisticsPrepItem[];
  equipmentTotals: Array<{
    equipmentId: string;
    equipmentName: string;
    totalUnitsRequested: number;
    reservationsCount: number;
  }>;
  totalCakesInPeriod: number;
  totalEquipmentUnitsInPeriod: number;
  incompatibilities: LogisticsIncompatibility[];
  pendingAlerts: LogisticsPendingAlert[];
  pendingPhysicalConfirmationsCount: number;
}

function isValidIsoDate(val?: string): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val.trim()));
}

export function resolveLogisticsPeriodBounds(
  periodMode: LogisticsPeriodMode,
  anchorDate?: string,
  customStart?: string,
  customEnd?: string
): { startDate: string; endDate: string } {
  if (isValidIsoDate(customStart) && isValidIsoDate(customEnd) && customStart <= customEnd) {
    return { startDate: customStart.trim(), endDate: customEnd.trim() };
  }
  const base = isValidIsoDate(anchorDate) ? anchorDate.trim() : getSantiagoLocalDateStringPure();
  if (periodMode === 'diario') {
    return { startDate: base, endDate: base };
  }
  const weekday = getWeekdayFromIsoPure(base) ?? 1;
  const diffToMonday = weekday === 0 ? -6 : 1 - weekday;
  const startDate = addCalendarDaysIsoPure(base, diffToMonday);
  const endDate = addCalendarDaysIsoPure(startDate, 6);
  return { startDate, endDate };
}

function normalizeRoleName(role?: string): string {
  return (role || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isAuthorizedPhysicalReleaseRole(role?: string): boolean {
  const norm = normalizeRoleName(role);
  if (!norm || norm === 'sistema' || norm === 'system') return false;
  return PHYSICAL_RELEASE_AUTHORIZED_ROLES.some((r) => normalizeRoleName(r) === norm);
}

function getPositiveEquipmentRequests(reservation: Partial<Reservation>): ReservationEquipmentRequest[] {
  if (!Array.isArray(reservation.equipamientoSolicitado)) return [];
  return reservation.equipamientoSolicitado.filter(
    (req) => req && Number.isFinite(Number(req.quantity)) && Number(req.quantity) > 0
  );
}

export function evaluatePhysicalResourceRelease(
  reservation: Reservation,
  existingConfirmation?: PhysicalResourceReleaseState | null
): PhysicalResourceReleaseState {
  const requests = getPositiveEquipmentRequests(reservation);
  const totalUnits = requests.reduce((sum, req) => sum + Math.round(Number(req.quantity) || 0), 0);
  const hasEquipment = totalUnits > 0;

  if (!hasEquipment) {
    return {
      reservationId: reservation.id,
      requiresPhysicalConfirmation: true,
      status: 'not_applicable',
      hasEquipment: false,
      totalUnits: 0,
      canAutoRelease: false,
    };
  }

  if (existingConfirmation && existingConfirmation.status === 'physically_confirmed') {
    return {
      ...existingConfirmation,
      reservationId: reservation.id,
      requiresPhysicalConfirmation: true,
      hasEquipment: true,
      totalUnits,
      canAutoRelease: false,
    };
  }

  return {
    reservationId: reservation.id,
    requiresPhysicalConfirmation: true,
    status: 'pending_physical_confirmation',
    hasEquipment: true,
    totalUnits,
    canAutoRelease: false,
  };
}

export async function confirmPhysicalResourceRelease(
  input: PhysicalReleaseConfirmInput,
  options?: {
    eventBus?: AutomationEventBus;
    controlState?: AutomationControlState;
  }
): Promise<PhysicalReleaseGuardResult> {
  const baseState = evaluatePhysicalResourceRelease(input.reservation);

  if (!baseState.hasEquipment) {
    return {
      allowed: false,
      requiresPhysicalConfirmation: true,
      reason: 'La reserva no registra equipamiento físico pendiente de devolución.',
      releaseState: baseState,
    };
  }

  if (input.humanConfirmed !== true) {
    return {
      allowed: false,
      requiresPhysicalConfirmation: true,
      reason:
        'Confirmación física humana obligatoria: no se permite liberar recursos físicos automáticamente sin verificación presencial.',
      releaseState: baseState,
    };
  }

  if (!input.actor || !isAuthorizedPhysicalReleaseRole(input.actor.role)) {
    return {
      allowed: false,
      requiresPhysicalConfirmation: true,
      reason:
        'Actor no autorizado para confirmar devolución física (AUTO-RSC-02 requiere Administrador, Coordinador, Auxiliar, Recepción o Gestión).',
      releaseState: baseState,
    };
  }

  const confirmedBy = (input.actor.name || input.actor.username || 'Usuario').trim();
  const confirmedAtSantiago = formatSantiagoTimestampPure();
  let dispatchResult: AutomationDispatchResult | undefined;

  if (options?.eventBus) {
    const actorId = (input.actor.username || input.actor.name || 'usuario').trim();
    const event = createAutomationEvent({
      type: 'resource.released',
      entityId: input.reservation.id,
      entityType: 'reservation',
      actorId,
      actorType: 'user',
      idempotencyKey: `phys_release:${input.reservation.id}:${input.reservation.fecha}`,
      payload: {
        espacio: input.reservation.espacio,
        fecha: input.reservation.fecha,
        totalUnits: baseState.totalUnits,
        itemsCount: (input.confirmedItems || input.reservation.equipamientoSolicitado || []).length,
        requiresPhysicalConfirmation: true,
        humanConfirmed: true,
      },
    });

    dispatchResult = await options.eventBus.dispatch(event, {
      actor: input.actor,
      humanConfirmed: true,
      controlState: options.controlState,
    });

    const rsc02Blocked = dispatchResult.blocked.find((b) => b.ruleId === 'AUTO-RSC-02');
    if (rsc02Blocked) {
      return {
        allowed: false,
        requiresPhysicalConfirmation: true,
        reason: `Bloqueado por control de automatización (${rsc02Blocked.reason}).`,
        releaseState: baseState,
        dispatchResult,
      };
    }
  }

  const confirmedState: PhysicalResourceReleaseState = {
    reservationId: input.reservation.id,
    requiresPhysicalConfirmation: true,
    status: 'physically_confirmed',
    confirmedBy,
    confirmedAtSantiago,
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    hasEquipment: true,
    totalUnits: baseState.totalUnits,
    canAutoRelease: false,
  };

  return {
    allowed: true,
    requiresPhysicalConfirmation: true,
    releaseState: confirmedState,
    ...(dispatchResult ? { dispatchResult } : {}),
  };
}

/**
 * Registers AUTO-RSC-02 handler on the M1 AutomationEventBus.
 * Guarantees physical equipment is never marked returned on automatic events
 * without humanConfirmed === true and an authorized human actor.
 */
export function registerLogisticsAutomationHandlers(
  eventBus: AutomationEventBus,
  onPhysicalConfirmed?: (reservationId: string, actorId: string) => void
): () => void {
  return eventBus.registerHandler('AUTO-RSC-02', (event, context) => {
    if (event.actorType !== 'user' || context.humanConfirmed !== true) {
      return {
        released: false,
        requiresPhysicalConfirmation: true,
        canAutoRelease: false,
        reason: 'HUMAN_CONFIRMATION_REQUIRED',
      };
    }
    if (event.type === 'resource.released' && onPhysicalConfirmed) {
      onPhysicalConfirmed(event.entityId, event.actorId);
    }
    return {
      released: event.type === 'resource.released',
      requiresPhysicalConfirmation: true,
      canAutoRelease: false,
      status:
        event.type === 'resource.released'
          ? 'physically_confirmed'
          : 'pending_physical_confirmation',
    };
  });
}

function findMatchingSpace(spaceName: string, spaceCatalog: readonly SpaceInfo[]): SpaceInfo | undefined {
  const norm = normalizeSpace(spaceName);
  return spaceCatalog.find((s) => normalizeSpace(s.name) === norm);
}

function isOutdoorSpace(spaceName: string, spaceInfo?: SpaceInfo): boolean {
  const norm = normalizeSpace(spaceName);
  if (
    norm.includes('PATIO EXTERIOR') ||
    norm.includes('MULTICANCHA') ||
    norm.includes('EXTERIOR')
  ) {
    return true;
  }
  return spaceInfo?.category === 'Exterior';
}

function isKitchenSpace(spaceName: string): boolean {
  return normalizeSpace(spaceName).includes('COCINA');
}

function isSilentSpace(spaceName: string): boolean {
  const norm = normalizeSpace(spaceName);
  return norm.includes('BIBLIOTECA') || norm.includes('BOX 1');
}

function isIndoorSensitiveEquipment(req: ReservationEquipmentRequest, item?: EquipmentItem): boolean {
  const id = (req.equipmentId || item?.id || '').toUpperCase();
  const normName = normalizeEquipmentName(req.equipmentName || item?.name || '');
  if (
    id === 'EQ_PROYECTOR_HD' ||
    id === 'EQ_TELON_MOVIL' ||
    id === 'EQ_NOTEBOOK_PRESENTACION' ||
    id === 'EQ_PUNTERO_LASER'
  ) {
    return true;
  }
  if (item?.category === 'Informática') return true;
  return (
    normName.includes('proyector') ||
    normName.includes('data show') ||
    normName.includes('telon') ||
    normName.includes('notebook')
  );
}

function isAudioAmplificationEquipment(req: ReservationEquipmentRequest, item?: EquipmentItem): boolean {
  const id = (req.equipmentId || item?.id || '').toUpperCase();
  const normName = normalizeEquipmentName(req.equipmentName || item?.name || '');
  if (
    id === 'EQ_PARLANTE_PORTATIL' ||
    id === 'EQ_MICRO_INALAMBRICO' ||
    id === 'EQ_MICRO_SOLAPERO'
  ) {
    return true;
  }
  if (item?.category === 'Audio') return true;
  return (
    normName.includes('parlante') ||
    normName.includes('microfono') ||
    normName.includes('sonido')
  );
}

function isFurnitureEquipment(req: ReservationEquipmentRequest, item?: EquipmentItem): boolean {
  const id = (req.equipmentId || item?.id || '').toUpperCase();
  const normName = normalizeEquipmentName(req.equipmentName || item?.name || '');
  if (id === 'EQ_MESAS_PLEGABLES' || id === 'EQ_SILLAS_PLEGABLES') return true;
  if (item?.category === 'Mobiliario') return true;
  return normName.includes('mesa') || normName.includes('silla');
}

export function detectEquipmentActivityIncompatibilities(
  reservation: Reservation,
  equipmentCatalog: readonly EquipmentItem[] = DEFAULT_EQUIPMENT_ITEMS,
  spaceCatalog: readonly SpaceInfo[] = SPACES_LIST
): LogisticsIncompatibility[] {
  const issues: LogisticsIncompatibility[] = [];
  const spaceName = (reservation.espacio || '').trim();
  const spaceInfo = findMatchingSpace(spaceName, spaceCatalog);
  const actividad = (reservation.descripcion || reservation.tipoActividad || 'Sin descripción').trim();
  const setupTipo = reservation.montaje?.tipo ?? null;
  const setupInstructions = (reservation.montaje?.instrucciones || '').trim();
  const comentariosNorm = normalizeEquipmentName(reservation.comentarios || '');
  const requests = getPositiveEquipmentRequests(reservation);

  for (const req of requests) {
    const resolved = resolveEquipment(req, equipmentCatalog);

    if (!resolved) {
      issues.push({
        id: `${reservation.id}:UNKNOWN:${req.equipmentId || req.equipmentName}`,
        code: 'UNKNOWN_EQUIPMENT_REFERENCE',
        severity: 'alta',
        reservationId: reservation.id,
        fecha: reservation.fecha,
        espacio: spaceName,
        actividad,
        equipmentId: req.equipmentId,
        equipmentName: req.equipmentName,
        message: `El equipo solicitado "${req.equipmentName || req.equipmentId}" no existe en el catálogo actual.`,
        suggestedAction: 'Reemplazar o retirar el ítem inexistente antes de preparar la jornada.',
      });
    }

    if (isOutdoorSpace(spaceName, spaceInfo) && isIndoorSensitiveEquipment(req, resolved)) {
      issues.push({
        id: `${reservation.id}:OUTDOOR:${req.equipmentId || req.equipmentName}`,
        code: 'OUTDOOR_SENSITIVE_EQUIPMENT',
        severity: 'alta',
        reservationId: reservation.id,
        fecha: reservation.fecha,
        espacio: spaceName,
        actividad,
        equipmentId: resolved?.id || req.equipmentId,
        equipmentName: resolved?.name || req.equipmentName,
        message: `Equipo sensible de interior (${resolved?.name || req.equipmentName}) solicitado para espacio exterior (${spaceName}).`,
        suggestedAction:
          'Confirmar resguardo climático/eléctrico o reasignar a sala interior (Auditorio o Sala multiuso).',
      });
    }

    if (
      isKitchenSpace(spaceName) &&
      (resolved?.id === 'EQ_COLCHONETAS' ||
        resolved?.category === 'Deportes' ||
        normalizeEquipmentName(req.equipmentName || '').includes('colchoneta'))
    ) {
      issues.push({
        id: `${reservation.id}:KITCHEN:${req.equipmentId || req.equipmentName}`,
        code: 'KITCHEN_HYGIENE_CONFLICT',
        severity: 'alta',
        reservationId: reservation.id,
        fecha: reservation.fecha,
        espacio: spaceName,
        actividad,
        equipmentId: resolved?.id || req.equipmentId,
        equipmentName: resolved?.name || req.equipmentName,
        message: `Incompatibilidad higiénica/operativa: "${resolved?.name || req.equipmentName}" en COCINA.`,
        suggestedAction: 'Retirar equipamiento deportivo o trasladar la actividad a Tatami/Gimnasio.',
      });
    }

    if (
      isSilentSpace(spaceName) &&
      isAudioAmplificationEquipment(req, resolved) &&
      !/(autoriz|bajo volumen|moderad|audifon|acustic)/.test(comentariosNorm)
    ) {
      issues.push({
        id: `${reservation.id}:SILENT:${req.equipmentId || req.equipmentName}`,
        code: 'SILENT_SPACE_AUDIO_CONFLICT',
        severity: 'media',
        reservationId: reservation.id,
        fecha: reservation.fecha,
        espacio: spaceName,
        actividad,
        equipmentId: resolved?.id || req.equipmentId,
        equipmentName: resolved?.name || req.equipmentName,
        message: `Amplificación de audio (${resolved?.name || req.equipmentName}) solicitada en espacio silencioso (${spaceName}).`,
        suggestedAction:
          'Verificar volumen moderado en comentarios o reubicar en Auditorio / Sala de Espejos.',
      });
    }

    if (setupTipo === 'despejado' && isFurnitureEquipment(req, resolved)) {
      issues.push({
        id: `${reservation.id}:CLEAR_FURNITURE:${req.equipmentId || req.equipmentName}`,
        code: 'CLEAR_SETUP_FURNITURE_CONFLICT',
        severity: 'media',
        reservationId: reservation.id,
        fecha: reservation.fecha,
        espacio: spaceName,
        actividad,
        equipmentId: resolved?.id || req.equipmentId,
        equipmentName: resolved?.name || req.equipmentName,
        message: `Montaje "Espacio despejado" incompatible con mobiliario adicional (${resolved?.name || req.equipmentName}, ${req.quantity} u.).`,
        suggestedAction:
          'Cambiar montaje a "Mesas de trabajo" / "Auditorio" o confirmar retiro de mobiliario extra.',
      });
    }
  }

  // Setup vs space mismatch
  const isSmallRoom =
    isKitchenSpace(spaceName) ||
    normalizeSpace(spaceName) === 'BOX 1' ||
    (spaceInfo?.capacity !== undefined && spaceInfo.capacity <= 15);
  const actTypeNorm = normalizeActivityType(reservation.tipoActividad);
  if (setupTipo === 'auditorio' && isSmallRoom) {
    issues.push({
      id: `${reservation.id}:SETUP_SMALL_AUDITORIO`,
      code: 'SETUP_SPACE_MISMATCH',
      severity: 'baja',
      reservationId: reservation.id,
      fecha: reservation.fecha,
      espacio: spaceName,
      actividad,
      message: `Montaje "Auditorio" no recomendado para espacio reducido (${spaceName}${spaceInfo?.capacity ? `, cap. ${spaceInfo.capacity}` : ''}).`,
      suggestedAction: 'Ajustar montaje a "Mesas de trabajo", "Aula" o "Círculo".',
    });
  } else if (
    setupTipo === 'despejado' &&
    (actTypeNorm === 'CHARLA' || actTypeNorm === 'ASAMBLEA') &&
    !setupInstructions
  ) {
    issues.push({
      id: `${reservation.id}:SETUP_CHARLA_CLEAR`,
      code: 'SETUP_SPACE_MISMATCH',
      severity: 'baja',
      reservationId: reservation.id,
      fecha: reservation.fecha,
      espacio: spaceName,
      actividad,
      message: `Actividad tipo ${reservation.tipoActividad} con montaje "Espacio despejado" sin instrucciones.`,
      suggestedAction: 'Confirmar si requiere sillas en auditorio o especificar instrucciones de montaje.',
    });
  }

  // Cake rule check
  const tortas = Math.round(Number(reservation.cantidadTortas) || 0);
  if (tortas > 0 && (!isMunicipalActivity(reservation.tipoActividad) || !isCakeDate(reservation.fecha))) {
    issues.push({
      id: `${reservation.id}:CAKE_WINDOW`,
      code: 'CAKE_NON_MUNICIPAL_OR_OUT_OF_WINDOW',
      severity: 'alta',
      reservationId: reservation.id,
      fecha: reservation.fecha,
      espacio: spaceName,
      actividad,
      message: `Se registran ${tortas} torta(s) municipales fuera de regla (solo ACTIVIDAD MUNICIPAL vigente en ventana de convenio).`,
      suggestedAction: 'Validar autorización de tortas o corregir a 0 unidades.',
    });
  }

  return issues;
}

interface ShortageIntervalAlert {
  date: string;
  equipmentId: string;
  equipmentName: string;
  requestedTotal: number;
  availableStock: number;
  deficit: number;
  intervalLabel: string;
  reservationIds: string[];
  reservations: Reservation[];
}

function formatMinHHMM(min: number): string {
  const clamped = Math.max(0, Math.min(1440, min));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function detectEquipmentShortagesInRange(
  allReservations: readonly Reservation[],
  equipmentCatalog: readonly EquipmentItem[],
  startDate: string,
  endDate: string
): ShortageIntervalAlert[] {
  if (!equipmentCatalog.length || !allReservations.length) return [];

  type SweepEvent = { time: number; delta: number; reservation: Reservation };
  const buckets = new Map<string, { item: EquipmentItem; date: string; events: SweepEvent[] }>();

  const prevDate = addCalendarDaysIsoPure(startDate, -1);

  for (const res of allReservations) {
    if (!isReservationActiveForAvailability(res)) continue;
    if (!res.fecha || res.fecha < prevDate || res.fecha > endDate) continue;
    const requests = getPositiveEquipmentRequests(res);
    if (requests.length === 0) continue;

    const aggregatedPerItem = new Map<string, { item: EquipmentItem; qty: number }>();
    for (const req of requests) {
      const item = resolveEquipment(req, equipmentCatalog);
      if (!item) continue;
      const qty = Math.round(Number(req.quantity) || 0);
      if (qty <= 0) continue;
      const prev = aggregatedPerItem.get(item.id);
      aggregatedPerItem.set(item.id, { item, qty: qty + (prev?.qty || 0) });
    }

    const intervals = getTimeIntervalsForReservation(res).filter(
      (iv) => iv.date >= startDate && iv.date <= endDate
    );
    if (intervals.length === 0) continue;

    for (const { item, qty } of aggregatedPerItem.values()) {
      for (const iv of intervals) {
        const key = `${iv.date}|${item.id}`;
        const bucket = buckets.get(key) || { item, date: iv.date, events: [] };
        bucket.events.push({ time: iv.startMin, delta: qty, reservation: res });
        bucket.events.push({ time: iv.endMin, delta: -qty, reservation: res });
        buckets.set(key, bucket);
      }
    }
  }

  const alerts: ShortageIntervalAlert[] = [];
  const seenKeys = new Set<string>();

  for (const { item, date, events } of buckets.values()) {
    events.sort((a, b) => a.time - b.time || a.delta - b.delta);
    let used = 0;
    const activeMap = new Map<string, { qty: number; reservation: Reservation }>();

    for (let i = 0; i < events.length; ) {
      const t = events[i].time;
      while (i < events.length && events[i].time === t) {
        const ev = events[i++];
        used += ev.delta;
        const prev = activeMap.get(ev.reservation.id);
        const nextQty = (prev?.qty || 0) + ev.delta;
        if (nextQty <= 0) {
          activeMap.delete(ev.reservation.id);
        } else {
          activeMap.set(ev.reservation.id, { qty: nextQty, reservation: ev.reservation });
        }
      }
      if (used > item.totalQuantity && activeMap.size > 0) {
        const nextTime = i < events.length ? events[i].time : t;
        const activeEntries = Array.from(activeMap.values());
        const ids = activeEntries.map((e) => e.reservation.id).sort();
        const dedupKey = `${date}|${item.id}|${ids.join(',')}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        alerts.push({
          date,
          equipmentId: item.id,
          equipmentName: item.name,
          requestedTotal: used,
          availableStock: item.totalQuantity,
          deficit: used - item.totalQuantity,
          intervalLabel: `${formatMinHHMM(t)}–${formatMinHHMM(Math.max(t, nextTime))}`,
          reservationIds: ids,
          reservations: activeEntries.map((e) => e.reservation),
        });
      }
    }
  }

  return alerts.sort(
    (a, b) => a.date.localeCompare(b.date) || a.equipmentName.localeCompare(b.equipmentName)
  );
}

function parseHHMMToMinutes(timeStr?: string): number | null {
  if (!timeStr) return null;
  const parts = timeStr.trim().split(':');
  if (parts.length !== 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 24 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

export function buildLogisticsSummary(
  reservations: readonly Reservation[],
  options: LogisticsSummaryOptions = {}
): LogisticsSummary {
  const periodMode: LogisticsPeriodMode = options.periodMode || 'diario';
  const { startDate, endDate } = resolveLogisticsPeriodBounds(
    periodMode,
    options.anchorDate,
    options.startDate,
    options.endDate
  );
  const spaces = options.spaces && options.spaces.length > 0 ? options.spaces : SPACES_LIST;
  const equipmentCatalog =
    options.equipmentCatalog && options.equipmentCatalog.length > 0
      ? options.equipmentCatalog
      : DEFAULT_EQUIPMENT_ITEMS;

  const santiagoNow = getSantiagoDateTimePartsPure();
  const todaySantiago = options.todaySantiago || santiagoNow.dateStr;
  const nowMinutes =
    typeof options.nowSantiagoMinutes === 'number'
      ? options.nowSantiagoMinutes
      : Number(santiagoNow.timeStr.slice(0, 2)) * 60 + Number(santiagoNow.timeStr.slice(3, 5));

  const seenIds = new Set<string>();
  const periodReservations = reservations
    .filter((r) => {
      if (!r || !r.fecha) return false;
      if (r.id) {
        if (seenIds.has(r.id)) return false;
        seenIds.add(r.id);
      }
      if (!isReservationActiveForAvailability(r)) return false;
      return r.fecha >= startDate && r.fecha <= endDate;
    })
    .sort(
      (a, b) =>
        a.fecha.localeCompare(b.fecha) ||
        (a.horaInicio || '').localeCompare(b.horaInicio || '') ||
        (a.espacio || '').localeCompare(b.espacio || '', 'es')
    );

  const incompatibilities: LogisticsIncompatibility[] = [];
  const pendingAlerts: LogisticsPendingAlert[] = [];
  const equipmentTotalsMap = new Map<
    string,
    { equipmentId: string; equipmentName: string; totalUnitsRequested: number; reservationIds: Set<string> }
  >();

  let totalCakesInPeriod = 0;
  let totalEquipmentUnitsInPeriod = 0;
  let pendingPhysicalConfirmationsCount = 0;

  const shortages = detectEquipmentShortagesInRange(
    reservations,
    equipmentCatalog,
    startDate,
    endDate
  );

  for (const s of shortages) {
    for (const resId of s.reservationIds) {
      const targetRes = s.reservations.find((r) => r.id === resId);
      incompatibilities.push({
        id: `SHORTAGE:${s.date}:${s.equipmentId}:${resId}`,
        code: 'EQUIPMENT_STOCK_SHORTAGE',
        severity: 'alta',
        reservationId: resId,
        fecha: s.date,
        espacio: targetRes?.espacio || 'Múltiples',
        actividad: targetRes?.descripcion || targetRes?.tipoActividad || 'Actividad',
        equipmentId: s.equipmentId,
        equipmentName: s.equipmentName,
        message: `Déficit simultáneo de ${s.equipmentName} el ${formatIsoToSlashDatePure(s.date)} (${s.intervalLabel}): ${s.requestedTotal} solicitados vs ${s.availableStock} disponibles.`,
        suggestedAction: 'Reasignar horario, reducir unidades o coordinar préstamo alternativo.',
      });
    }

    pendingAlerts.push({
      id: `ALERT_SHORTAGE:${s.date}:${s.equipmentId}:${s.intervalLabel}`,
      reason: 'EQUIPMENT_SHORTAGE_UNRESOLVED',
      priority: 'alta',
      fecha: s.date,
      reservationId: s.reservationIds[0],
      entityLabel: `${s.equipmentName} (${formatIsoToSlashDatePure(s.date)})`,
      message: `Faltan ${s.deficit} unidad(es) de ${s.equipmentName} entre ${s.intervalLabel} (${s.requestedTotal}/${s.availableStock}).`,
      suggestedAction: 'Revisar reservas concurrentes en el mismo bloque horario.',
    });
  }

  const prepItems: LogisticsPrepItem[] = [];

  for (const res of periodReservations) {
    const resIncompatibilities = detectEquipmentActivityIncompatibilities(
      res,
      equipmentCatalog,
      spaces
    );
    incompatibilities.push(...resIncompatibilities);

    const existingConfirm = options.physicalConfirmations?.get(res.id) ?? null;
    const physicalReleaseState = evaluatePhysicalResourceRelease(res, existingConfirm);
    if (physicalReleaseState.status === 'pending_physical_confirmation') {
      pendingPhysicalConfirmationsCount += 1;
    }

    const eqRequests = getPositiveEquipmentRequests(res);
    const resolvedEquip = eqRequests.map((req) => {
      const found = resolveEquipment(req, equipmentCatalog);
      const qty = Math.round(Number(req.quantity) || 0);
      totalEquipmentUnitsInPeriod += qty;

      const aggKey = found?.id || req.equipmentId || req.equipmentName;
      const existingAgg = equipmentTotalsMap.get(aggKey);
      if (existingAgg) {
        existingAgg.totalUnitsRequested += qty;
        existingAgg.reservationIds.add(res.id);
      } else {
        equipmentTotalsMap.set(aggKey, {
          equipmentId: found?.id || req.equipmentId,
          equipmentName: found?.name || req.equipmentName,
          totalUnitsRequested: qty,
          reservationIds: new Set([res.id]),
        });
      }

      return {
        equipmentId: found?.id || req.equipmentId,
        equipmentName: found?.name || req.equipmentName,
        quantity: qty,
        ...(req.notes ? { notes: req.notes } : {}),
        existsInCatalog: Boolean(found),
      };
    });

    const totalUnits = resolvedEquip.reduce((sum, e) => sum + e.quantity, 0);
    const tortas = Math.max(0, Math.round(Number(res.cantidadTortas) || 0));
    if (tortas > 0 && isMunicipalActivity(res.tipoActividad) && isCakeDate(res.fecha)) {
      totalCakesInPeriod += tortas;
    }

    let itemAlertCount = 0;

    if (physicalReleaseState.status === 'pending_physical_confirmation') {
      const endMin = parseHHMMToMinutes(res.horaFin);
      const hasEnded =
        res.fecha < todaySantiago ||
        (res.fecha === todaySantiago && endMin !== null && !res.terminaDiaSiguiente && nowMinutes >= endMin);
      pendingAlerts.push({
        id: `ALERT_PHYS:${res.id}`,
        reason: 'PENDING_PHYSICAL_RETURN_CONFIRMATION',
        priority: hasEnded ? 'alta' : 'media',
        fecha: res.fecha,
        reservationId: res.id,
        entityLabel: `${res.espacio} · ${res.descripcion || res.tipoActividad}`,
        message: hasEnded
          ? `Devolución física pendiente (${totalUnits} u. de equipamiento) tras horario de término (${res.horaFin}).`
          : `Equipamiento asignado (${totalUnits} u.) pendiente de confirmación física de entrega/devolución.`,
        suggestedAction: 'Verificar físicamente en sala/bodega y confirmar devolución manual.',
      });
      itemAlertCount += 1;
    }

    if (tortas > 0) {
      pendingAlerts.push({
        id: `ALERT_CAKE:${res.id}`,
        reason: 'CAKE_LOGISTICS_PREPARATION',
        priority: 'media',
        fecha: res.fecha,
        reservationId: res.id,
        entityLabel: `${res.espacio} · ${res.descripcion || res.tipoActividad}`,
        message: `Preparar ${tortas} torta(s) municipal(es) (cupo anual ${CAKE_CAPACITY}) para ${formatIsoToSlashDatePure(res.fecha)} ${res.horaInicio}.`,
        suggestedAction: 'Coordinar recepción, refrigeración y entrega en horario de inicio.',
      });
      itemAlertCount += 1;
    }

    const actTypeNorm = normalizeActivityType(res.tipoActividad);
    const participants = Math.max(0, Math.round(Number(res.cantidadParticipantes) || 0));
    if (
      !res.montaje?.tipo &&
      (participants >= 15 ||
        actTypeNorm === 'CHARLA' ||
        actTypeNorm === 'CUMPLEANOS' ||
        actTypeNorm === 'ACTIVIDAD MUNICIPAL')
    ) {
      pendingAlerts.push({
        id: `ALERT_MONTAJE:${res.id}`,
        reason: 'MISSING_MONTAJE_FOR_EVENT',
        priority: 'baja',
        fecha: res.fecha,
        reservationId: res.id,
        entityLabel: `${res.espacio} · ${res.descripcion || res.tipoActividad}`,
        message: `Actividad sin configuración de montaje registrada (${participants || 'aforo s/i'} participantes).`,
        suggestedAction: 'Confirmar disposición de sillas/mesas antes del inicio.',
      });
      itemAlertCount += 1;
    }

    const textCombined = normalizeEquipmentName(
      `${res.descripcion || ''} ${res.tipoActividad || ''} ${res.comentarios || ''}`
    );
    if (
      totalUnits === 0 &&
      /(proyector|data show|presentacion|charla|asamblea|microfono|sonido)/.test(textCombined)
    ) {
      pendingAlerts.push({
        id: `ALERT_MULTIMEDIA:${res.id}`,
        reason: 'MISSING_EQUIPMENT_FOR_MULTIMEDIA_EVENT',
        priority: 'baja',
        fecha: res.fecha,
        reservationId: res.id,
        entityLabel: `${res.espacio} · ${res.descripcion || res.tipoActividad}`,
        message: 'La descripción sugiere uso audiovisual/audio, pero no tiene equipamiento asignado.',
        suggestedAction: 'Validar si requiere proyector, telón o micrófono.',
      });
      itemAlertCount += 1;
    }

    const setupTipo = res.montaje?.tipo ?? null;
    const setupLabel = setupTipo ? LOGISTICS_SETUP_LABELS[setupTipo] || setupTipo : 'Sin definir';
    const setupInstrucciones =
      res.montaje?.instrucciones?.trim() ||
      (setupTipo ? LOGISTICS_SETUP_INSTRUCTIONS[setupTipo] || '' : '');

    prepItems.push({
      reservationId: res.id,
      fecha: res.fecha,
      fechaFormateada: formatIsoToSlashDatePure(res.fecha),
      horaInicio: res.horaInicio,
      horaFin: res.horaFin,
      terminaDiaSiguiente: Boolean(res.terminaDiaSiguiente),
      espacio: res.espacio,
      actividad: (res.descripcion || res.tipoActividad || 'Sin descripción').trim(),
      tipoActividad: res.tipoActividad || '',
      responsable: res.responsable || '',
      estado: res.estado || 'activa',
      importante: res.importante === 'Sí',
      cantidadParticipantes: participants,
      montaje: {
        configured: Boolean(setupTipo),
        tipo: setupTipo,
        label: setupLabel,
        instrucciones: setupInstrucciones,
      },
      equipamiento: resolvedEquip,
      totalEquipmentUnits: totalUnits,
      cantidadTortas: tortas,
      comentarios: (res.comentarios || '').trim(),
      physicalReleaseState,
      incompatibilityCount: resIncompatibilities.length,
      pendingAlertCount: itemAlertCount,
    });
  }

  for (const item of options.warehouseLowStockItems || []) {
    if (item.minimumQuantity == null || item.quantity > item.minimumQuantity) continue;
    pendingAlerts.push({
      id: `ALERT_WAREHOUSE:${item.locationId}:${item.articleId}`,
      reason: 'LOW_WAREHOUSE_STOCK',
      priority: item.quantity === 0 ? 'alta' : 'media',
      entityLabel: `${item.locationName} · ${item.articleName}`,
      message:
        item.quantity === 0
          ? `Sin stock en bodega "${item.locationName}" (mínimo configurado: ${item.minimumQuantity}).`
          : `Stock bajo en bodega "${item.locationName}": ${item.quantity} u. (mínimo: ${item.minimumQuantity}).`,
      suggestedAction: 'Gestionar reposición de bodega con Administración.',
    });
  }

  const priorityRank: Record<'alta' | 'media' | 'baja', number> = {
    alta: 0,
    media: 1,
    baja: 2,
  };

  incompatibilities.sort(
    (a, b) =>
      priorityRank[a.severity] - priorityRank[b.severity] ||
      a.fecha.localeCompare(b.fecha) ||
      a.espacio.localeCompare(b.espacio, 'es')
  );

  pendingAlerts.sort(
    (a, b) =>
      priorityRank[a.priority] - priorityRank[b.priority] ||
      (a.fecha || '9999-99-99').localeCompare(b.fecha || '9999-99-99') ||
      a.entityLabel.localeCompare(b.entityLabel, 'es')
  );

  const equipmentTotals = Array.from(equipmentTotalsMap.values())
    .map((entry) => ({
      equipmentId: entry.equipmentId,
      equipmentName: entry.equipmentName,
      totalUnitsRequested: entry.totalUnitsRequested,
      reservationsCount: entry.reservationIds.size,
    }))
    .sort((a, b) => b.totalUnitsRequested - a.totalUnitsRequested || a.equipmentName.localeCompare(b.equipmentName, 'es'));

  return {
    periodMode,
    startDate,
    endDate,
    generatedAtSantiago: formatSantiagoTimestampPure(),
    prepItems,
    equipmentTotals,
    totalCakesInPeriod,
    totalEquipmentUnitsInPeriod,
    incompatibilities,
    pendingAlerts,
    pendingPhysicalConfirmationsCount,
  };
}
export function buildLogisticsPreparationList(rows: readonly Reservation[], options: LogisticsSummaryOptions = {}) {
  if (options.anchorDate || options.startDate || options.endDate || options.periodMode) {
    return buildLogisticsSummary(rows, options).prepItems;
  }
  const dates = rows.map(row => row.fecha).filter(isValidIsoDate).sort();
  return buildLogisticsSummary(rows, { ...options, startDate: dates[0], endDate: dates.at(-1) }).prepItems;
}

export function requiresPhysicalReturnConfirmation(row: Reservation, confirmation?: PhysicalResourceReleaseState) {
  const state = evaluatePhysicalResourceRelease(row, confirmation?.reservationId === row.id ? confirmation : undefined);
  return state.hasEquipment && state.status !== 'physically_confirmed';
}

export function detectPendingResourceAlerts(rows: readonly Reservation[], equipmentCatalog: readonly EquipmentItem[], options: LogisticsSummaryOptions = {}) {
  return buildLogisticsSummary(rows, { ...options, equipmentCatalog }).pendingAlerts;
}
