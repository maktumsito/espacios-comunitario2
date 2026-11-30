import type {
  EquipmentItem,
  Reservation,
  SpaceBlock,
  SpaceInfo
} from '../types';
import {
  type AuthUser,
  isCoordinatorOrAdmin,
  userCanCreateReservations,
  userCanDeleteReservations,
  userCanEditReservations
} from '../services/authService';
import { calculateEquipmentAvailability } from '../services/equipmentService';
import { hasReservationOccupancyChange } from '../services/reservationWriter';
import {
  findDailyBirthdayLimitViolations,
  formatBirthdayLimitMessage
} from './birthdayLimit';
import {
  type DetectedBlockConflictDetail,
  detectBatchConflicts,
  findMaintenanceBlockConflicts,
  formatBlockConflictMessage,
  formatConflictMessage,
  formatMinutesToTime,
  getConstituentSpaces,
  getTimeIntervalsForReservation,
  isReservationActiveForAvailability,
  normalizeSpace
} from './conflictDetector';
import { canonicalizeReservationStatus } from './dataNormalization';
import { formatDateDDMMYYYY, getChileLocalDateString } from './dateUtils';
import { findEquipmentShortage, resolveEquipment } from './equipmentAllocation';
import {
  getChileanHolidayInfo,
  isChileanHoliday,
  verifyHolidayOverrideKey
} from './holidayUtils';
import { getDisabledSpaceNames } from './spaceAvailability';
import {
  checkLoanScheduleLimit,
  checkSpaceCapacityWarning,
  validateTimeRange,
  verifyExtensionAuthKey
} from './validationUtils';

export type ReservationLifecycleState =
  | 'activa'
  | 'cancelada'
  | 'rechazada'
  | 'eliminada';

export interface StateTransitionResult {
  allowed: boolean;
  fromState: ReservationLifecycleState;
  toState: ReservationLifecycleState;
  reason?: string;
}

export interface BusinessRuleViolation {
  code: string;
  message: string;
  field?: string;
  reservationId?: string;
}

export interface BusinessRuleWarning {
  code: string;
  message: string;
  reservationId?: string;
}

export interface BusinessRulesValidationOptions {
  candidates: readonly Reservation[];
  existingReservations: readonly Reservation[];
  spaces?: readonly SpaceInfo[];
  spaceBlocks?: readonly SpaceBlock[];
  equipmentCatalog?: readonly EquipmentItem[];
  user?: Partial<AuthUser> | null;
  mode?: 'create' | 'edit' | 'import' | 'move';
  previousById?: ReadonlyMap<string, Reservation>;
  allowConflictOverride?: boolean;
  allowBirthdayLimitOverride?: boolean;
  allowHolidayOverride?: boolean;
  allowExtensionOverride?: boolean;
  allowDeletedRestore?: boolean;
  holidayOverrideKey?: string;
  extensionOverrideKey?: string;
  excludeReservationIds?: ReadonlySet<string> | readonly string[];
  excludeSeriesId?: string;
}

export interface BusinessRulesValidationResult {
  valid: boolean;
  errors: BusinessRuleViolation[];
  warnings: BusinessRuleWarning[];
}

export interface MaintenanceImpactResult {
  affectedCount: number;
  conflicts: DetectedBlockConflictDetail[];
}

export interface EquipmentStockReductionShortfall {
  date: string;
  startTime: string;
  endTime: string;
  committed: number;
  deficit: number;
  reservationIds: string[];
}

export interface EquipmentStockReductionResult {
  allowed: boolean;
  maxCommitted: number;
  shortfalls: EquipmentStockReductionShortfall[];
  message?: string;
}

export interface SpaceCapacityReductionResult {
  hasImpact: boolean;
  maxParticipantsFound: number;
  affectedReservations: Reservation[];
  message?: string;
}

export interface EquipmentShortageAlert {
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

export interface BusinessRuleCatalogEntry {
  id: string;
  domain: string;
  rule: string;
  enforcedAt: readonly ('UI' | 'CRUD' | 'Server')[];
  overridePolicy: string;
}

export const BUSINESS_RULES_CATALOG: readonly BusinessRuleCatalogEntry[] = [
  {
    id: 'BR-01',
    domain: 'Ciclo de vida',
    rule: 'Solo reservas activas ocupan sala, cupo o equipamiento físico.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Sin excepción.'
  },
  {
    id: 'BR-02',
    domain: 'Estados',
    rule: 'Un registro eliminado no puede editarse, recibir check-in ni solicitar nueva eliminación fuera de restauración administrativa.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Solo restauración explícita por Admin/Coordinador.'
  },
  {
    id: 'BR-03',
    domain: 'Asistencia',
    rule: 'Solo las reservas activas permiten registrar asistencia (QuickCheckIn / toggle rápida).',
    enforcedAt: ['UI', 'CRUD'],
    overridePolicy: 'Reactivar previamente la reserva si estaba cancelada o rechazada.'
  },
  {
    id: 'BR-04',
    domain: 'Eliminación',
    rule: 'Personal sin permiso directo debe enviar solicitud única; no se permiten solicitudes duplicadas ni sobre registros ya eliminados.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Aprobación o rechazo exclusivo de Admin/Coordinador autorizados.'
  },
  {
    id: 'BR-05',
    domain: 'Integridad básica',
    rule: 'Todo horario debe validar inicio < término (o término post-medianoche explícito) y responsable/espacio/actividad obligatorios.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Sin excepción.'
  },
  {
    id: 'BR-06',
    domain: 'Espacios',
    rule: 'No se pueden agendar nuevas reservas activas en espacios desactivados (activo === false) ni en sub-salas componentes inhabilitadas.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Rehabilitar el espacio en Administración.'
  },
  {
    id: 'BR-07',
    domain: 'Horario extendido',
    rule: 'Franja ordinaria 08:30–22:00. Fuera de ella exige rol Administrador/Coordinador o autorización válida.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Autorización exclusiva Admin/Coordinador.'
  },
  {
    id: 'BR-08',
    domain: 'Feriados Chile',
    rule: 'Días feriados oficiales quedan bloqueados por defecto.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Solo Administrador/Coordinador con clave especial de autorización.'
  },
  {
    id: 'BR-09',
    domain: 'Mantenciones',
    rule: 'Ninguna reserva activa puede superponerse con un bloqueo activo de mantenimiento/obras del espacio o sus sub-espacios.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Sin excepción mientras el bloqueo esté activo.'
  },
  {
    id: 'BR-10',
    domain: 'Solapamientos',
    rule: 'No se permiten topamientos de horario en la misma sala ni en salas compuestas (SALA 3 / SALA 2) ni cruces nocturnos post-2026-08-27.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Override explícito exclusivo de Admin/Coordinador.'
  },
  {
    id: 'BR-11',
    domain: 'Cumpleaños',
    rule: 'Límite institucional máximo de 2 cumpleaños activos por fecha calendario.',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Override explícito exclusivo de Admin/Coordinador.'
  },
  {
    id: 'BR-12',
    domain: 'Equipamiento',
    rule: 'El préstamo de equipamiento no puede superar el stock físico disponible en ningún bloque horario (incluyendo extensión al día siguiente).',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Sin excepción física.'
  },
  {
    id: 'BR-13',
    domain: 'Aforo de sala',
    rule: 'Superar la capacidad referencial de la sala genera advertencia operativa en UI/validación (estricto en distribución automática).',
    enforcedAt: ['UI', 'CRUD', 'Server'],
    overridePolicy: 'Advertencia informativa en reserva estándar; estricto en reparto automático.'
  },
  {
    id: 'BR-14',
    domain: 'Coherencia Admin ↔ Mantención',
    rule: 'Al crear o editar un bloqueo de mantención, se previsualizan las reservas activas afectadas.',
    enforcedAt: ['UI'],
    overridePolicy: 'Alerta preventiva antes de guardar.'
  },
  {
    id: 'BR-15',
    domain: 'Coherencia Admin ↔ Stock',
    rule: 'No se puede reducir el stock total de un equipamiento por debajo del máximo ya comprometido en reservas activas vigentes.',
    enforcedAt: ['UI', 'CRUD'],
    overridePolicy: 'Reasignar o reducir préstamos activos antes de rebajar stock.'
  }
] as const;

export function normalizeLifecycleState(
  rawStatus?: unknown
): ReservationLifecycleState {
  const canonical = canonicalizeReservationStatus(rawStatus);
  if (canonical === 'cancelada' || canonical === 'suspendida') {
    return 'cancelada';
  }
  if (canonical === 'rechazada') {
    return 'rechazada';
  }
  if (canonical === 'eliminada') {
    return 'eliminada';
  }
  return 'activa';
}

export function canTransitionReservationState(
  fromStatus: unknown,
  toStatus: unknown,
  user?: Partial<AuthUser> | null,
  options: { allowDeletedRestore?: boolean } = {}
): StateTransitionResult {
  const fromState = normalizeLifecycleState(fromStatus);
  const toState = normalizeLifecycleState(toStatus);

  if (fromState === 'eliminada') {
    if (options.allowDeletedRestore && isCoordinatorOrAdmin(user as AuthUser)) {
      return { allowed: true, fromState, toState };
    }
    return {
      allowed: false,
      fromState,
      toState,
      reason:
        'Un registro eliminado no admite modificaciones ni cambios directos de estado.'
    };
  }

  if (!user) {
    return {
      allowed: false,
      fromState,
      toState,
      reason: 'Debes iniciar sesión para cambiar el estado de una reserva.'
    };
  }

  const typedUser = user as AuthUser;

  if (toState === 'eliminada') {
    if (!userCanDeleteReservations(typedUser) && !isCoordinatorOrAdmin(typedUser)) {
      return {
        allowed: false,
        fromState,
        toState,
        reason:
          'Solo Administradores o Coordinadores autorizados pueden eliminar reservas directamente.'
      };
    }
    return { allowed: true, fromState, toState };
  }

  if (fromState === 'rechazada' && toState === 'activa') {
    if (!isCoordinatorOrAdmin(typedUser)) {
      return {
        allowed: false,
        fromState,
        toState,
        reason:
          'Solo un Administrador o Coordinador puede reactivar una reserva rechazada.'
      };
    }
    return { allowed: true, fromState, toState };
  }

  if (fromState !== toState) {
    if (!userCanEditReservations(typedUser) && !isCoordinatorOrAdmin(typedUser)) {
      return {
        allowed: false,
        fromState,
        toState,
        reason: 'No tienes permisos para cambiar el estado de esta reserva.'
      };
    }
  }

  return { allowed: true, fromState, toState };
}

export function canRecordAttendance(
  reservation?: Partial<Reservation> | null
): { allowed: boolean; reason?: string } {
  if (!reservation) {
    return { allowed: false, reason: 'No hay reserva seleccionada.' };
  }
  const state = normalizeLifecycleState(reservation.estado);
  if (state !== 'activa') {
    return {
      allowed: false,
      reason: `No se puede registrar asistencia en una reserva en estado '${state}'.`
    };
  }
  return { allowed: true };
}

export function canRequestDeletion(
  reservation?: Partial<Reservation> | null,
  user?: Partial<AuthUser> | null
): { allowed: boolean; reason?: string } {
  if (!reservation) {
    return { allowed: false, reason: 'No hay reserva seleccionada.' };
  }
  if (!user) {
    return {
      allowed: false,
      reason: 'Debes iniciar sesión para solicitar una eliminación.'
    };
  }
  const state = normalizeLifecycleState(reservation.estado);
  if (state === 'eliminada') {
    return {
      allowed: false,
      reason: 'Esta reserva ya fue eliminada y no admite nuevas solicitudes.'
    };
  }
  if (reservation.solicitudEliminacion) {
    return {
      allowed: false,
      reason:
        'Ya existe una solicitud de eliminación pendiente para esta reserva.'
    };
  }
  return { allowed: true };
}

function spaceContainsDisabled(
  spaceName: string | undefined,
  disabledSpaces: ReadonlySet<string>
): string | null {
  if (!spaceName || disabledSpaces.size === 0) return null;
  const fullNorm = normalizeSpace(spaceName);
  if (disabledSpaces.has(fullNorm)) return spaceName;
  const constituents = getConstituentSpaces(spaceName);
  for (const part of constituents) {
    if (disabledSpaces.has(part)) return part;
  }
  return null;
}

function buildPostEditSnapshot(
  candidates: readonly Reservation[],
  existingReservations: readonly Reservation[],
  excludeReservationIds?: ReadonlySet<string> | readonly string[],
  excludeSeriesId?: string
): Reservation[] {
  const replaceMap = new Map<string, Reservation>();
  for (const cand of candidates) {
    if (cand.id) replaceMap.set(cand.id, cand);
  }
  const excludeSet =
    excludeReservationIds instanceof Set
      ? excludeReservationIds
      : new Set(excludeReservationIds || []);

  const merged: Reservation[] = [];
  for (const row of existingReservations) {
    if (excludeSet.has(row.id)) continue;
    if (
      excludeSeriesId &&
      (row.serieRecurrente === excludeSeriesId || row.recurrenteId === excludeSeriesId)
    ) {
      continue;
    }
    const replacement = replaceMap.get(row.id);
    if (replacement) {
      merged.push(replacement);
      replaceMap.delete(row.id);
    } else {
      merged.push(row);
    }
  }
  for (const cand of replaceMap.values()) {
    merged.push(cand);
  }
  return merged;
}

function sameEquipmentRequests(
  a?: Reservation['equipamientoSolicitado'],
  b?: Reservation['equipamientoSolicitado']
): boolean {
  const norm = (list?: Reservation['equipamientoSolicitado']) =>
    (list || [])
      .filter((item) => Number(item.quantity) > 0)
      .map((item) => `${item.equipmentId}:${item.equipmentName}:${item.quantity}`)
      .sort()
      .join('|');
  return norm(a) === norm(b);
}

export function validateReservationBusinessRules(
  options: BusinessRulesValidationOptions
): BusinessRulesValidationResult {
  const {
    candidates,
    existingReservations,
    spaces = [],
    spaceBlocks = [],
    equipmentCatalog = [],
    user,
    mode = 'edit',
    previousById,
    allowConflictOverride = false,
    allowBirthdayLimitOverride = false,
    allowHolidayOverride = false,
    allowExtensionOverride = false,
    allowDeletedRestore = false,
    holidayOverrideKey = '',
    extensionOverrideKey = '',
    excludeReservationIds,
    excludeSeriesId
  } = options;

  const errors: BusinessRuleViolation[] = [];
  const warnings: BusinessRuleWarning[] = [];

  if (!candidates || candidates.length === 0) {
    return { valid: true, errors, warnings };
  }

  const typedUser = (user || null) as AuthUser | null;
  const isManagerActor =
    isCoordinatorOrAdmin(typedUser) || Boolean(typedUser?.isMasterAdmin);
  const existingMap = new Map<string, Reservation>(
    existingReservations.map((r) => [r.id, r])
  );
  const disabledSpaces = getDisabledSpaceNames(spaces);

  if (user !== undefined) {
    if (!typedUser) {
      errors.push({
        code: 'AUTH_REQUIRED',
        message: 'Debes iniciar sesión para realizar operaciones sobre reservas.'
      });
    } else if (mode === 'create' && !userCanCreateReservations(typedUser)) {
      errors.push({
        code: 'PERMISSION_DENIED_CREATE',
        message: 'No tienes autorización para crear nuevas reservas.'
      });
    } else if (
      (mode === 'edit' || mode === 'move') &&
      !userCanEditReservations(typedUser)
    ) {
      errors.push({
        code: 'PERMISSION_DENIED_EDIT',
        message: 'No tienes autorización para modificar reservas.'
      });
    }
  }

  const userIsManager = isManagerActor;
  if (previousById) {
    // Keep same local binding semantics below
  }
  const activeOccupancyChanged: Reservation[] = [];
  const activeEquipmentChanged: Reservation[] = [];

  for (const cand of candidates) {
    const previous = previousById?.get(cand.id) || existingMap.get(cand.id);
    const targetState = normalizeLifecycleState(cand.estado);

    if (previous) {
      const transition = canTransitionReservationState(
        previous.estado,
        cand.estado,
        typedUser || {
          username: 'system',
          name: 'System',
          role: 'Administrador',
          initials: 'SY',
          avatarColor: '#2563eb',
          isMasterAdmin: true
        },
        { allowDeletedRestore }
      );
      if (user !== undefined && !transition.allowed) {
        errors.push({
          code: 'INVALID_STATE_TRANSITION',
          message: transition.reason || 'Transición de estado no permitida.',
          field: 'estado',
          reservationId: cand.id
        });
      } else if (
        user === undefined &&
        normalizeLifecycleState(previous.estado) === 'eliminada' &&
        !allowDeletedRestore
      ) {
        errors.push({
          code: 'INVALID_STATE_TRANSITION',
          message:
            'Un registro eliminado no admite modificaciones ni cambios de estado.',
          field: 'estado',
          reservationId: cand.id
        });
      }
    }

    if (
      targetState !== 'activa' &&
      cand.realizada === 'Sí' &&
      (!previous || previous.realizada !== 'Sí')
    ) {
      errors.push({
        code: 'CHECKIN_ON_INACTIVE',
        message:
          'No se puede marcar como realizada una reserva cancelada, rechazada o eliminada.',
        field: 'realizada',
        reservationId: cand.id
      });
    }

    if (!cand.espacio?.trim() || !cand.fecha?.trim() || !cand.tipoActividad?.trim()) {
      errors.push({
        code: 'REQUIRED_FIELDS_MISSING',
        message: 'Espacio, fecha y tipo de actividad son obligatorios.',
        reservationId: cand.id
      });
    }

    if (!cand.responsable?.trim()) {
      errors.push({
        code: 'REQUIRED_RESPONSIBLE_MISSING',
        message: 'El nombre del responsable o solicitante es obligatorio.',
        field: 'responsable',
        reservationId: cand.id
      });
    }

    if (cand.horaInicio && cand.horaFin) {
      const timeOrder = validateTimeRange(
        cand.horaInicio,
        cand.horaFin,
        Boolean(cand.terminaDiaSiguiente)
      );
      if (!timeOrder.isValid) {
        errors.push({
          code: 'INVALID_TIME_RANGE',
          message:
            timeOrder.error ||
            'La hora de término debe ser posterior a la hora de inicio.',
          field: 'horaFin',
          reservationId: cand.id
        });
      }
    } else {
      errors.push({
        code: 'REQUIRED_TIME_MISSING',
        message: 'Hora de inicio y término son obligatorias.',
        reservationId: cand.id
      });
    }

    if (
      cand.cantidadParticipantes !== undefined &&
      (!Number.isFinite(Number(cand.cantidadParticipantes)) ||
        Number(cand.cantidadParticipantes) < 0)
    ) {
      errors.push({
        code: 'INVALID_PARTICIPANTS',
        message: 'La cantidad de participantes no puede ser negativa.',
        field: 'cantidadParticipantes',
        reservationId: cand.id
      });
    }

    const isActiveCandidate = isReservationActiveForAvailability(
      cand,
      new Set()
    );
    if (!isActiveCandidate) continue;

    const occupancyChanged = !previous || hasReservationOccupancyChange(previous, cand);
    if (occupancyChanged) {
      activeOccupancyChanged.push(cand);

      // Disabled space guard
      const sameUntouchedSpace =
        Boolean(previous) &&
        isReservationActiveForAvailability(previous, new Set()) &&
        normalizeSpace(previous!.espacio) === normalizeSpace(cand.espacio);
      if (!sameUntouchedSpace && spaces.length > 0) {
        const disabledMatch = spaceContainsDisabled(cand.espacio, disabledSpaces);
        if (disabledMatch) {
          errors.push({
            code: 'SPACE_DISABLED',
            message: `El espacio '${disabledMatch}' se encuentra desactivado temporalmente y no admite nuevas reservas.`,
            field: 'espacio',
            reservationId: cand.id
          });
        }
      }

      // Extended hours guard
      if (cand.horaInicio && cand.horaFin) {
        const limit = checkLoanScheduleLimit(
          cand.horaInicio,
          cand.horaFin,
          Boolean(cand.terminaDiaSiguiente)
        );
        if (limit.requiresAuthorization) {
          const alreadyAuthorizedSameSchedule =
            Boolean(previous?.horarioExtendidoAutorizado) &&
            previous?.horaInicio === cand.horaInicio &&
            previous?.horaFin === cand.horaFin &&
            Boolean(previous?.terminaDiaSiguiente) ===
              Boolean(cand.terminaDiaSiguiente);
          const hasValidExtensionAuth =
            allowExtensionOverride ||
            alreadyAuthorizedSameSchedule ||
            Boolean(cand.horarioExtendidoAutorizado) ||
            verifyExtensionAuthKey(
              extensionOverrideKey || cand.claveAutorizacion || ''
            );

          if (!hasValidExtensionAuth) {
            errors.push({
              code: 'EXTENSION_AUTH_REQUIRED',
              message:
                limit.reason ||
                'La reserva está fuera de la franja habitual (08:30–22:00 hrs) y requiere autorización.',
              field: 'horaFin',
              reservationId: cand.id
            });
          } else if (
            typedUser &&
            !userIsManager &&
            !alreadyAuthorizedSameSchedule &&
            !allowExtensionOverride
          ) {
            errors.push({
              code: 'EXTENSION_MANAGER_REQUIRED',
              message:
                'Solo un Administrador o Coordinador puede autorizar horarios extendidos.',
              field: 'horaFin',
              reservationId: cand.id
            });
          }
        }
      }

      // Chilean holiday guard
      const alreadyActiveSameDate =
        Boolean(previous) &&
        isReservationActiveForAvailability(previous, new Set()) &&
        previous!.fecha === cand.fecha;
      if (!alreadyActiveSameDate && cand.fecha && isChileanHoliday(cand.fecha)) {
        const holidayInfo = getChileanHolidayInfo(cand.fecha);
        const holidayAuthorized =
          allowHolidayOverride ||
          verifyHolidayOverrideKey(
            holidayOverrideKey || cand.claveAutorizacionFeriado || ''
          );
        if (!holidayAuthorized) {
          errors.push({
            code: 'HOLIDAY_BLOCKED',
            message: `El ${formatDateDDMMYYYY(cand.fecha)} es feriado en Chile (${holidayInfo?.name || 'Feriado nacional'}) y requiere autorización especial.`,
            field: 'fecha',
            reservationId: cand.id
          });
        } else if (typedUser && !userIsManager && !allowHolidayOverride) {
          errors.push({
            code: 'HOLIDAY_MANAGER_REQUIRED',
            message:
              'Solo un Administrador o Coordinador puede autorizar reservas en feriados nacionales.',
            field: 'fecha',
            reservationId: cand.id
          });
        }
      }
    }

    const equipChanged =
      !previous ||
      occupancyChanged ||
      !sameEquipmentRequests(
        previous.equipamientoSolicitado,
        cand.equipamientoSolicitado
      );
    if (
      equipChanged &&
      cand.equipamientoSolicitado &&
      cand.equipamientoSolicitado.some((item) => Number(item.quantity) > 0)
    ) {
      activeEquipmentChanged.push(cand);
    }

    if (spaces.length > 0 && cand.espacio) {
      const capWarning = checkSpaceCapacityWarning(
        cand.espacio,
        Number(cand.cantidadParticipantes || 0),
        spaces as SpaceInfo[]
      );
      if (capWarning.hasWarning && capWarning.message) {
        warnings.push({
          code: 'CAPACITY_EXCEEDED',
          message: capWarning.message,
          reservationId: cand.id
        });
      }
    }
  }

  // Maintenance block conflicts
  if (activeOccupancyChanged.length > 0 && spaceBlocks.length > 0) {
    const blockConflicts = findMaintenanceBlockConflicts(
      activeOccupancyChanged,
      spaceBlocks
    );
    if (blockConflicts.length > 0) {
      errors.push({
        code: 'MAINTENANCE_BLOCK_CONFLICT',
        message: formatBlockConflictMessage(blockConflicts[0]),
        field: 'fecha',
        reservationId: blockConflicts[0].reserva.id
      });
    }
  }

  // Space / time overlap conflicts
  if (activeOccupancyChanged.length > 0) {
    const excludeSet = new Set<string>(excludeReservationIds || []);
    candidates.forEach((c) => {
      if (c.id) excludeSet.add(c.id);
    });
    const conflicts = detectBatchConflicts(
      activeOccupancyChanged,
      existingReservations,
      excludeSet,
      excludeSeriesId
    );
    if (conflicts.length > 0) {
      if (!allowConflictOverride) {
        errors.push({
          code: 'SPACE_TIME_CONFLICT',
          message: formatConflictMessage(conflicts[0]),
          field: 'horaInicio',
          reservationId: conflicts[0].reserva.id
        });
      } else if (typedUser && !userIsManager) {
        errors.push({
          code: 'CONFLICT_OVERRIDE_MANAGER_REQUIRED',
          message:
            'Solo un Administrador o Coordinador puede autorizar topamientos de horario.',
          field: 'horaInicio',
          reservationId: conflicts[0].reserva.id
        });
      }
    }
  }

  // Daily birthday quota
  const birthdayCandidates = activeOccupancyChanged.filter(
    (c) => isReservationActiveForAvailability(c, new Set())
  );
  if (birthdayCandidates.length > 0) {
    const excludeSet = new Set<string>(excludeReservationIds || []);
    candidates.forEach((c) => {
      if (c.id) excludeSet.add(c.id);
    });
    const filteredExisting = excludeSeriesId
      ? existingReservations.filter(
          (r) =>
            r.serieRecurrente !== excludeSeriesId &&
            r.recurrenteId !== excludeSeriesId
        )
      : existingReservations;
    const birthdayViolations = findDailyBirthdayLimitViolations(
      birthdayCandidates,
      filteredExisting,
      { excludeReservationIds: excludeSet }
    );
    if (birthdayViolations.length > 0) {
      if (!allowBirthdayLimitOverride) {
        errors.push({
          code: 'BIRTHDAY_DAILY_LIMIT',
          message: formatBirthdayLimitMessage(birthdayViolations),
          field: 'tipoActividad'
        });
      } else if (typedUser && !userIsManager) {
        errors.push({
          code: 'BIRTHDAY_OVERRIDE_MANAGER_REQUIRED',
          message:
            'Solo un Administrador o Coordinador puede exceder el límite de 2 cumpleaños diarios.',
          field: 'tipoActividad'
        });
      }
    }
  }

  // Physical equipment stock allocation (including overnight post-midnight intervals)
  if (activeEquipmentChanged.length > 0 && equipmentCatalog.length > 0) {
    const snapshot = buildPostEditSnapshot(
      candidates,
      existingReservations,
      excludeReservationIds,
      excludeSeriesId
    );
    const focusIds = activeEquipmentChanged.map((c) => c.id);
    const sameDayShortage = findEquipmentShortage(
      snapshot,
      equipmentCatalog as EquipmentItem[],
      new Set(focusIds)
    );
    if (sameDayShortage) {
      errors.push({
        code: 'EQUIPMENT_STOCK_EXCEEDED',
        message: sameDayShortage,
        field: 'equipamiento'
      });
    } else {
      // Check every slot interval including next-day overnight hours
      for (const cand of activeEquipmentChanged) {
        const intervals = getTimeIntervalsForReservation(cand);
        const requestedIds = new Set(
          (cand.equipamientoSolicitado || [])
            .filter((req) => Number(req.quantity) > 0)
            .map(
              (req) =>
                resolveEquipment(req, equipmentCatalog as EquipmentItem[])?.id ||
                req.equipmentId
            )
        );
        let foundOvernightError = false;
        for (const slot of intervals) {
          const availList = calculateEquipmentAvailability(
            slot.date,
            slot.startMin,
            slot.endMin,
            snapshot,
            equipmentCatalog as EquipmentItem[]
          );
          const exceeded = availList.find(
            (entry) =>
              requestedIds.has(entry.item.id) &&
              entry.usedQuantity > entry.totalQuantity
          );
          if (exceeded) {
            errors.push({
              code: 'EQUIPMENT_STOCK_EXCEEDED',
              message: `Stock insuficiente para '${exceeded.item.name}' el ${formatDateDDMMYYYY(slot.date)} (${formatMinutesToTime(slot.startMin)}–${formatMinutesToTime(slot.endMin)}): comprometido ${exceeded.usedQuantity} de ${exceeded.totalQuantity} disponibles.`,
              field: 'equipamiento',
              reservationId: cand.id
            });
            foundOvernightError = true;
            break;
          }
        }
        if (foundOvernightError) break;
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

export function evaluateMaintenanceBlockImpact(
  blockDraft: Partial<SpaceBlock>,
  reservations: readonly Reservation[]
): MaintenanceImpactResult {
  if (!blockDraft.espacio || !blockDraft.fechaInicio || !blockDraft.fechaFin) {
    return { affectedCount: 0, conflicts: [] };
  }
  const activeReservations = reservations.filter((r) =>
    isReservationActiveForAvailability(r, new Set())
  );
  if (activeReservations.length === 0) {
    return { affectedCount: 0, conflicts: [] };
  }
  const normalizedBlock: SpaceBlock = {
    id: blockDraft.id || 'DRAFT_BLOCK',
    espacio: blockDraft.espacio,
    fechaInicio: blockDraft.fechaInicio,
    fechaFin: blockDraft.fechaFin,
    motivo: blockDraft.motivo || 'Mantenimiento',
    descripcion: blockDraft.descripcion || '',
    todoElDia: Boolean(blockDraft.todoElDia),
    horaInicio: blockDraft.todoElDia ? undefined : blockDraft.horaInicio || '08:00',
    horaFin: blockDraft.todoElDia ? undefined : blockDraft.horaFin || '22:30',
    bloquearSubEspacios: Boolean(blockDraft.bloquearSubEspacios),
    activo: blockDraft.activo !== false,
    createdBy: blockDraft.createdBy || 'Admin',
    createdAt: blockDraft.createdAt || ''
  };
  if (!normalizedBlock.activo) {
    return { affectedCount: 0, conflicts: [] };
  }
  const conflicts = findMaintenanceBlockConflicts(activeReservations, [
    normalizedBlock
  ]);
  return {
    affectedCount: conflicts.length,
    conflicts
  };
}

export function evaluateEquipmentStockReduction(
  item: EquipmentItem,
  nextTotalQuantity: number,
  reservations: readonly Reservation[],
  equipmentCatalog: readonly EquipmentItem[],
  todayIso = getChileLocalDateString()
): EquipmentStockReductionResult {
  const safeNextQty = Math.max(0, Math.floor(Number(nextTotalQuantity) || 0));
  const upcomingActive = reservations.filter((r) => {
    if (!isReservationActiveForAvailability(r, new Set())) return false;
    if (todayIso && r.fecha < todayIso) return false;
    return (r.equipamientoSolicitado || []).some((req) => {
      if (Number(req.quantity) <= 0) return false;
      const resolved = resolveEquipment(req, equipmentCatalog as EquipmentItem[]);
      return (resolved?.id || req.equipmentId) === item.id;
    });
  });

  if (upcomingActive.length === 0) {
    return { allowed: true, maxCommitted: 0, shortfalls: [] };
  }

  let maxCommitted = 0;
  const seenSlots = new Set<string>();
  const shortfalls: EquipmentStockReductionShortfall[] = [];

  for (const res of upcomingActive) {
    for (const slot of getTimeIntervalsForReservation(res)) {
      const slotKey = `${slot.date}|${slot.startMin}|${slot.endMin}`;
      if (seenSlots.has(slotKey)) continue;
      seenSlots.add(slotKey);

      const avail = calculateEquipmentAvailability(
        slot.date,
        slot.startMin,
        slot.endMin,
        reservations,
        equipmentCatalog as EquipmentItem[]
      ).find((entry) => entry.item.id === item.id);

      if (!avail) continue;
      if (avail.usedQuantity > maxCommitted) {
        maxCommitted = avail.usedQuantity;
      }
      if (avail.usedQuantity > safeNextQty) {
        shortfalls.push({
          date: slot.date,
          startTime: formatMinutesToTime(slot.startMin),
          endTime: formatMinutesToTime(slot.endMin),
          committed: avail.usedQuantity,
          deficit: avail.usedQuantity - safeNextQty,
          reservationIds: avail.occupyingReservations.map((o) => o.reservationId)
        });
      }
    }
  }

  shortfalls.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  const allowed = shortfalls.length === 0;

  return {
    allowed,
    maxCommitted,
    shortfalls,
    message: allowed
      ? undefined
      : `No es posible reducir '${item.name}' a ${safeNextQty} unidad(es): ya hay hasta ${maxCommitted} unidad(es) comprometidas en reservas activas (${formatDateDDMMYYYY(shortfalls[0].date)} ${shortfalls[0].startTime}–${shortfalls[0].endTime}).`
  };
}

export function evaluateSpaceCapacityReduction(
  space: SpaceInfo,
  nextCapacity: number | undefined,
  reservations: readonly Reservation[],
  todayIso = getChileLocalDateString()
): SpaceCapacityReductionResult {
  if (nextCapacity === undefined || nextCapacity <= 0) {
    return { hasImpact: false, maxParticipantsFound: 0, affectedReservations: [] };
  }
  const targetNorm = normalizeSpace(space.name);
  const affected = reservations.filter((r) => {
    if (!isReservationActiveForAvailability(r, new Set())) return false;
    if (todayIso && r.fecha < todayIso) return false;
    const count = Number(r.cantidadParticipantes || 0);
    if (count <= nextCapacity) return false;
    const constituents = getConstituentSpaces(r.espacio);
    return normalizeSpace(r.espacio) === targetNorm || constituents.includes(targetNorm);
  });

  if (affected.length === 0) {
    return { hasImpact: false, maxParticipantsFound: 0, affectedReservations: [] };
  }

  const maxParticipantsFound = Math.max(
    ...affected.map((r) => Number(r.cantidadParticipantes || 0))
  );
  return {
    hasImpact: true,
    maxParticipantsFound,
    affectedReservations: affected,
    message: `Aviso: ${affected.length} reserva(s) activa(s) en ${space.name} tienen hasta ${maxParticipantsFound} participantes registrados (superan el nuevo aforo de ${nextCapacity}).`
  };
}

export function detectAllEquipmentShortages(
  reservations: readonly Reservation[],
  equipmentCatalog: readonly EquipmentItem[],
  todayIso?: string
): EquipmentShortageAlert[] {
  if (!equipmentCatalog.length || !reservations.length) return [];

  const activeWithEquipment = reservations.filter((r) => {
    if (!isReservationActiveForAvailability(r, new Set())) return false;
    if (todayIso && r.fecha < todayIso) return false;
    return Boolean(
      r.equipamientoSolicitado &&
        r.equipamientoSolicitado.some((e) => Number(e.quantity) > 0)
    );
  });

  if (activeWithEquipment.length === 0) return [];

  const alerts: EquipmentShortageAlert[] = [];
  const seenKeys = new Set<string>();
  const reservationById = new Map(reservations.map((r) => [r.id, r]));

  for (const res of activeWithEquipment) {
    for (const slot of getTimeIntervalsForReservation(res)) {
      const availList = calculateEquipmentAvailability(
        slot.date,
        slot.startMin,
        slot.endMin,
        reservations,
        equipmentCatalog as EquipmentItem[]
      );

      for (const entry of availList) {
        if (entry.usedQuantity <= entry.totalQuantity) continue;
        const ids = entry.occupyingReservations
          .map((o) => o.reservationId)
          .sort();
        const key = `${slot.date}|${entry.item.id}|${ids.join(',')}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        alerts.push({
          date: slot.date,
          equipmentId: entry.item.id,
          equipmentName: entry.item.name,
          requestedTotal: entry.usedQuantity,
          availableStock: entry.totalQuantity,
          deficit: entry.usedQuantity - entry.totalQuantity,
          intervalLabel: `${formatMinutesToTime(slot.startMin)}–${formatMinutesToTime(slot.endMin)}`,
          reservationIds: ids,
          reservations: ids
            .map((id) => reservationById.get(id))
            .filter((r): r is Reservation => Boolean(r))
        });
      }
    }
  }

  return alerts.sort(
    (a, b) => a.date.localeCompare(b.date) || a.equipmentName.localeCompare(b.equipmentName)
  );
}
