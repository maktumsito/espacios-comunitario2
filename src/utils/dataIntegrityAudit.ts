import type {
  ActivityTypeItem,
  EquipmentItem,
  Reservation,
  SpaceBlock,
  SpaceInfo,
  SpaceRating
} from '../types';
import { validateReservationWithZod } from '../schemas/reservationSchema';
import { validateEmail, validatePhone, validateRut, validateStrictCalendarDate, validateTimeRange } from './validationUtils';
import { normalizeReservationInput } from './dataNormalization';
import { findDuplicateCandidates } from './maintenanceDiagnostics';
import { normalizeSpaceName } from '../data/spacesData';
import { getConstituentSpaces, isReservationActiveForAvailability } from './conflictDetector';
import { hasReservationMaterialChange } from '../services/reservationWriter';

export type AuditFindingSeverity = 'confirmed_error' | 'inconsistency' | 'warning';

export interface AuditFinding {
  id: string;
  severity: AuditFindingSeverity;
  category:
    | 'duplicate_id'
    | 'invalid_schema'
    | 'invalid_date_time'
    | 'orphan_rating'
    | 'orphan_space_ref'
    | 'orphan_activity_ref'
    | 'orphan_equipment_ref'
    | 'duplicate_candidate'
    | 'invalid_contact'
    | 'normalization_needed'
    | 'series_inconsistency';
  entityType: 'reservation' | 'rating' | 'space_block' | 'catalog';
  entityId: string;
  summary: string;
  reservation?: Reservation;
}

export interface DataIntegrityAuditReport {
  generatedAt: string;
  totalEntitiesScanned: number;
  confirmedErrors: AuditFinding[];
  inconsistencies: AuditFinding[];
  warnings: AuditFinding[];
  metrics: {
    reservationsTotal: number;
    activeReservationsTotal: number;
    ratingsTotal: number;
    blocksTotal: number;
    normalizableCount: number;
  };
}

export interface NormalizationPlanItem {
  before: Reservation;
  after: Reservation;
  changedFields: string[];
}

export interface ControlledNormalizationPlan {
  items: NormalizationPlanItem[];
  skippedInvalidIds: string[];
}

const normText = (v?: string) => (v || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');

/**
 * Runs a non-destructive multi-entity integrity audit separating confirmed errors,
 * cross-entity inconsistencies, and preventive warnings.
 */
export function runComprehensiveDataAudit(input: {
  reservations: Reservation[];
  spaces?: SpaceInfo[];
  activityTypes?: ActivityTypeItem[];
  equipment?: EquipmentItem[];
  spaceBlocks?: SpaceBlock[];
  ratings?: SpaceRating[];
}): DataIntegrityAuditReport {
  const {
    reservations,
    spaces = [],
    activityTypes = [],
    equipment = [],
    spaceBlocks = [],
    ratings = []
  } = input;

  const confirmedErrors: AuditFinding[] = [];
  const inconsistencies: AuditFinding[] = [];
  const warnings: AuditFinding[] = [];

  const seenIds = new Set<string>();
  const reservationById = new Map<string, Reservation>();
  const catalogSpaceKeys = new Set(spaces.map(s => normalizeSpaceName(s.name)));
  const catalogActivityKeys = new Set(activityTypes.map(a => normText(a.name)));
  const catalogEquipmentIds = new Set(equipment.map(e => normText(e.id)));
  const catalogEquipmentNames = new Set(equipment.map(e => normText(e.name)));

  let activeCount = 0;
  let normalizableCount = 0;

  for (const res of reservations) {
    if (isReservationActiveForAvailability(res)) activeCount++;

    if (!res.id || res.id.includes('/')) {
      confirmedErrors.push({
        id: `err-id-${Math.random()}`,
        severity: 'confirmed_error',
        category: 'invalid_schema',
        entityType: 'reservation',
        entityId: res.id || '(vacío)',
        summary: 'Reserva sin identificador válido o con "/" prohibido.',
        reservation: res
      });
    } else if (seenIds.has(res.id)) {
      confirmedErrors.push({
        id: `err-dup-id-${res.id}`,
        severity: 'confirmed_error',
        category: 'duplicate_id',
        entityType: 'reservation',
        entityId: res.id,
        summary: `ID de reserva duplicado en memoria: ${res.id}.`,
        reservation: res
      });
    } else {
      seenIds.add(res.id);
      reservationById.set(res.id, res);
    }

    const normalized = normalizeReservationInput(res);
    const zodResult = validateReservationWithZod(normalized);
    if (!zodResult.success) {
      confirmedErrors.push({
        id: `err-zod-${res.id}`,
        severity: 'confirmed_error',
        category: 'invalid_schema',
        entityType: 'reservation',
        entityId: res.id,
        summary: `Reserva ${res.id} (${res.responsable || 'Sin responsable'}): ${zodResult.firstError || 'Datos de reserva no válidos'}`,
        reservation: res
      });
    }

    const dateCheck = validateStrictCalendarDate(res.fecha);
    const timeCheck = validateTimeRange(res.horaInicio, res.horaFin, Boolean(res.terminaDiaSiguiente));
    if (!dateCheck.isValid || !timeCheck.isValid) {
      confirmedErrors.push({
        id: `err-dt-${res.id}`,
        severity: 'confirmed_error',
        category: 'invalid_date_time',
        entityType: 'reservation',
        entityId: res.id,
        summary: `Reserva ${res.id}: ${!dateCheck.isValid ? dateCheck.error : timeCheck.error}`,
        reservation: res
      });
    }

    if (res.rut && !validateRut(res.rut, true).isValid) {
      warnings.push({
        id: `warn-rut-${res.id}`,
        severity: 'warning',
        category: 'invalid_contact',
        entityType: 'reservation',
        entityId: res.id,
        summary: `Reserva ${res.id} (${res.responsable}): RUT con formato o dígito verificador inválido (${res.rut}).`,
        reservation: res
      });
    }
    if (res.emailContacto && !validateEmail(res.emailContacto, true).isValid) {
      warnings.push({
        id: `warn-email-${res.id}`,
        severity: 'warning',
        category: 'invalid_contact',
        entityType: 'reservation',
        entityId: res.id,
        summary: `Reserva ${res.id} (${res.responsable}): correo electrónico inválido (${res.emailContacto}).`,
        reservation: res
      });
    }
    if (res.telefonoContacto && !validatePhone(res.telefonoContacto, true).isValid) {
      warnings.push({
        id: `warn-phone-${res.id}`,
        severity: 'warning',
        category: 'invalid_contact',
        entityType: 'reservation',
        entityId: res.id,
        summary: `Reserva ${res.id} (${res.responsable}): teléfono fuera de formato chileno (${res.telefonoContacto}).`,
        reservation: res
      });
    }

    if (hasReservationMaterialChange(res, normalized)) {
      normalizableCount++;
      warnings.push({
        id: `warn-norm-${res.id}`,
        severity: 'warning',
        category: 'normalization_needed',
        entityType: 'reservation',
        entityId: res.id,
        summary: `Reserva ${res.id} requiere normalización mecánica (espacios/formato de estado/espacio).`,
        reservation: res
      });
    }

    if (isReservationActiveForAvailability(res) && catalogSpaceKeys.size > 0) {
      const constituent = getConstituentSpaces(res.espacio);
      const missingSpaces = constituent.filter(s => !catalogSpaceKeys.has(normalizeSpaceName(s)));
      if (missingSpaces.length > 0) {
        inconsistencies.push({
          id: `inc-space-${res.id}`,
          severity: 'inconsistency',
          category: 'orphan_space_ref',
          entityType: 'reservation',
          entityId: res.id,
          summary: `Reserva ${res.id} referencia espacio fuera de catálogo: ${missingSpaces.join(', ')}.`,
          reservation: res
        });
      }
    }

    if (isReservationActiveForAvailability(res) && catalogActivityKeys.size > 0 && res.tipoActividad) {
      if (!catalogActivityKeys.has(normText(res.tipoActividad))) {
        warnings.push({
          id: `warn-act-${res.id}`,
          severity: 'warning',
          category: 'orphan_activity_ref',
          entityType: 'reservation',
          entityId: res.id,
          summary: `Reserva ${res.id} usa tipo de actividad no catalogado: "${res.tipoActividad}".`,
          reservation: res
        });
      }
    }

    if (
      isReservationActiveForAvailability(res) &&
      (catalogEquipmentIds.size > 0 || catalogEquipmentNames.size > 0) &&
      Array.isArray(res.equipamientoSolicitado)
    ) {
      for (const item of res.equipamientoSolicitado) {
        const matchesId = item.equipmentId && catalogEquipmentIds.has(normText(item.equipmentId));
        const matchesName = item.equipmentName && catalogEquipmentNames.has(normText(item.equipmentName));
        if (!matchesId && !matchesName) {
          inconsistencies.push({
            id: `inc-eq-${res.id}-${item.equipmentId || item.equipmentName}`,
            severity: 'inconsistency',
            category: 'orphan_equipment_ref',
            entityType: 'reservation',
            entityId: res.id,
            summary: `Reserva ${res.id} referencia equipamiento inexistente en inventario: "${item.equipmentName || item.equipmentId}".`,
            reservation: res
          });
        }
      }
    }

    if (
      res.indiceEnSerie !== undefined &&
      res.totalEnSerie !== undefined &&
      res.indiceEnSerie > res.totalEnSerie
    ) {
      inconsistencies.push({
        id: `inc-series-${res.id}`,
        severity: 'inconsistency',
        category: 'series_inconsistency',
        entityType: 'reservation',
        entityId: res.id,
        summary: `Reserva ${res.id} tiene índice en serie (${res.indiceEnSerie}) mayor que total (${res.totalEnSerie}).`,
        reservation: res
      });
    }
  }

  for (const rating of ratings) {
    if (!rating.reservationId || !reservationById.has(rating.reservationId)) {
      inconsistencies.push({
        id: `inc-rating-${rating.id}`,
        severity: 'inconsistency',
        category: 'orphan_rating',
        entityType: 'rating',
        entityId: rating.id,
        summary: `Calificación ${rating.id} referencia reservationId inexistente o fuera de ventana (${rating.reservationId}).`
      });
    }
  }

  for (const block of spaceBlocks) {
    if (catalogSpaceKeys.size > 0 && !catalogSpaceKeys.has(normalizeSpaceName(block.espacio))) {
      inconsistencies.push({
        id: `inc-blk-${block.id}`,
        severity: 'inconsistency',
        category: 'orphan_space_ref',
        entityType: 'space_block',
        entityId: block.id,
        summary: `Bloqueo ${block.id} referencia espacio inexistente: "${block.espacio}".`
      });
    }
    if (block.fechaFin < block.fechaInicio) {
      confirmedErrors.push({
        id: `err-blk-${block.id}`,
        severity: 'confirmed_error',
        category: 'invalid_date_time',
        entityType: 'space_block',
        entityId: block.id,
        summary: `Bloqueo ${block.id} tiene fechaFin (${block.fechaFin}) anterior a fechaInicio (${block.fechaInicio}).`
      });
    }
  }

  const duplicateGroups = findDuplicateCandidates(reservations);
  for (const group of duplicateGroups) {
    const sample = group.reservations[0];
    inconsistencies.push({
      id: `inc-dup-${sample.id}`,
      severity: 'inconsistency',
      category: 'duplicate_candidate',
      entityType: 'reservation',
      entityId: sample.id,
      summary: `Posible duplicado (${group.reservations.length} registros): ${sample.responsable} · ${sample.espacio} · ${sample.fecha} ${sample.horaInicio}-${sample.horaFin}`,
      reservation: sample
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    totalEntitiesScanned: reservations.length + ratings.length + spaceBlocks.length + spaces.length + equipment.length,
    confirmedErrors,
    inconsistencies,
    warnings,
    metrics: {
      reservationsTotal: reservations.length,
      activeReservationsTotal: activeCount,
      ratingsTotal: ratings.length,
      blocksTotal: spaceBlocks.length,
      normalizableCount
    }
  };
}

/**
 * Computes strictly mechanical, non-destructive field normalizations (whitespace trimming,
 * space canonicalization, RUT/email normalization, phone formatting).
 * Never merges or deletes duplicate records automatically.
 */
export function buildControlledNormalizationPlan(
  reservations: Reservation[]
): ControlledNormalizationPlan {
  const items: NormalizationPlanItem[] = [];
  const skippedInvalidIds: string[] = [];

  for (const res of reservations) {
    const normalized = normalizeReservationInput(res);
    if (!hasReservationMaterialChange(res, normalized)) continue;

    const zodResult = validateReservationWithZod(normalized);
    if (!zodResult.success) {
      skippedInvalidIds.push(res.id);
      continue;
    }

    const changedFields: string[] = [];
    const keysToCompare: (keyof Reservation)[] = [
      'espacio',
      'responsable',
      'rut',
      'emailContacto',
      'telefonoContacto',
      'domicilio',
      'tipoActividad',
      'tipoPrestamo',
      'descripcion',
      'comentarios',
      'estado'
    ];
    for (const key of keysToCompare) {
      if ((res[key] ?? '') !== (normalized[key] ?? '')) {
        changedFields.push(String(key));
      }
    }

    items.push({
      before: res,
      after: zodResult.data as Reservation,
      changedFields
    });
  }

  return { items, skippedInvalidIds };
}
