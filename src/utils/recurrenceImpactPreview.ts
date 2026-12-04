import type {
  ActivityTypeItem,
  DeleteScope,
  EquipmentItem,
  Reservation,
  ReservationEquipmentRequest,
  SpaceBlock,
  SpaceInfo,
} from '../types';
import {
  buildAvailabilityIndex,
  checkIndexedSingleConflict,
  type AvailabilityIndex,
} from './availabilityIndex';
import {
  detectBatchConflicts,
  findMaintenanceBlockConflicts,
  isReservationActiveForAvailability,
  normalizeSpace,
  type DetectedBlockConflictDetail,
  type DetectedConflictDetail,
} from './conflictDetector';
import { findEquipmentShortage } from './equipmentAllocation';
import { filterOutChileanHolidays, type ChileanHoliday } from './holidayUtils';
import {
  findPotentialDuplicatesForCandidate,
  type PotentialDuplicateMatch,
} from './maintenanceDiagnostics';
import { isCakeDate, isMunicipalActivity } from './reservationCakes';
import { normalizeActivityType } from './reservationVisuals';
import { getRecommendedSpaceCapacity } from './validationUtils';

export type RecurrenceOperationType =
  | 'create'
  | 'modify_series'
  | 'move_scope'
  | 'delete_scope'
  | 'extend_or_shrink'
  | 'workshop_import';

export function getSantiagoTodayIso(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function addDaysIso(dateIso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateIso || '').trim());
  if (!m) return dateIso;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function getDayOfWeekIso(dateIso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateIso || '').trim());
  if (!m) return 0;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)).getUTCDay();
}

export function generatePatternDatesPure(
  startDateIso: string,
  endDateIso: string,
  selectedDays: readonly number[]
): string[] {
  if (!startDateIso || !endDateIso || endDateIso < startDateIso || selectedDays.length === 0) {
    return [];
  }
  const mStart = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDateIso.trim());
  const mEnd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endDateIso.trim());
  if (!mStart || !mEnd) return [];

  const daySet = new Set(selectedDays);
  const startMs = Date.UTC(Number(mStart[1]), Number(mStart[2]) - 1, Number(mStart[3]), 12, 0, 0);
  const endMs = Date.UTC(Number(mEnd[1]), Number(mEnd[2]) - 1, Number(mEnd[3]), 12, 0, 0);
  const dates: string[] = [];

  for (let ts = startMs; ts <= endMs; ts += 86_400_000) {
    const dt = new Date(ts);
    if (daySet.has(dt.getUTCDay())) {
      dates.push(dt.toISOString().slice(0, 10));
    }
    if (dates.length > 750) break;
  }
  return dates;
}

export interface RecurrencePreviewSlot {
  id?: string;
  fecha: string;
  horaInicio: string;
  horaFin: string;
  espacio: string;
  terminaDiaSiguiente?: boolean;
  tipoActividad?: string;
  responsable?: string;
  descripcion?: string;
  cantidadParticipantes?: number;
  cantidadTortas?: number;
  equipamientoSolicitado?: ReservationEquipmentRequest[];
}

export interface RecurrenceImpactPreviewInput {
  operation: RecurrenceOperationType;
  scope?: 'single' | 'future' | 'series' | 'dateRange' | 'selected' | DeleteScope;
  todayStr?: string;
  includeHolidays?: boolean;
  isHolidayAuthorized?: boolean;
  existingSeriesRows?: readonly Reservation[];
  candidateSlots?: readonly RecurrencePreviewSlot[];
  removedRows?: readonly Reservation[];
  allReservations: readonly Reservation[];
  spaces?: readonly SpaceInfo[];
  spaceBlocks?: readonly SpaceBlock[];
  equipmentList?: readonly EquipmentItem[];
  availabilityIndex?: AvailabilityIndex;
  excludeReservationIds?: ReadonlySet<string> | readonly string[];
  excludeSeriesId?: string;
}

export interface RecurrenceBirthdayViolation {
  fecha: string;
  existingCount: number;
  candidateCount: number;
  totalCount: number;
  maxAllowed: number;
}

export interface RecurrenceCapacityWarning {
  spaceName: string;
  capacity: number;
  requested: number;
  message: string;
}

export interface RecurrenceImpactPreview {
  operation: RecurrenceOperationType;
  todayStr: string;
  affectedDates: string[];
  historicalPreserved: Reservation[];
  historicalInScope: Reservation[];
  preservedReplacements: Reservation[];
  omittedHolidays: Array<{ date: string; holiday: ChileanHoliday }>;
  removedRows: Reservation[];
  conflicts: DetectedConflictDetail[];
  maintenanceBlocks: DetectedBlockConflictDetail[];
  disabledSpaces: string[];
  equipmentShortages: string[];
  capacityWarnings: RecurrenceCapacityWarning[];
  birthdayViolations: RecurrenceBirthdayViolation[];
  duplicateMatches: PotentialDuplicateMatch[];
  affectedResources: {
    totalSessionsDelta: number;
    cakesDelta: number;
    equipmentSummary: Array<{
      equipmentId: string;
      equipmentName: string;
      quantityPerSession: number;
      totalAcrossAffected: number;
    }>;
  };
  hasBlockingIssues: boolean;
  summaryLines: string[];
}

export function buildRecurrenceImpactPreview(
  input: RecurrenceImpactPreviewInput
): RecurrenceImpactPreview {
  const todayStr = input.todayStr || getSantiagoTodayIso();
  const {
    operation,
    scope,
    includeHolidays = false,
    isHolidayAuthorized = false,
    existingSeriesRows = [],
    candidateSlots = [],
    removedRows = [],
    allReservations,
    spaces = [],
    spaceBlocks = [],
    equipmentList = [],
    excludeReservationIds,
    excludeSeriesId,
  } = input;

  // 1. Identify preserved replacements and historical sessions (< todayStr)
  const preservedReplacements = existingSeriesRows.filter(
    (r) => Boolean(r.reemplazadaPorReservaId || r.reemplazaReservaId)
  );
  const historicalRowsAll = existingSeriesRows.filter(
    (r) => r.fecha && r.fecha < todayStr && isReservationActiveForAvailability(r, new Set())
  );

  // Separate removed/affected rows vs strictly preserved historical sessions
  const allowPastSingle = scope === 'single' && (operation === 'delete_scope' || operation === 'modify_series');
  const historicalInScope =
    operation === 'delete_scope'
      ? removedRows.filter((r) => r.fecha && r.fecha < todayStr)
      : allowPastSingle
      ? candidateSlots
          .filter((s) => s.fecha && s.fecha < todayStr)
          .map((s) => existingSeriesRows.find((r) => r.id === s.id || r.fecha === s.fecha))
          .filter((r): r is Reservation => Boolean(r))
      : [];

  const inScopeIds = new Set(historicalInScope.map((r) => r.id));
  const historicalPreserved = historicalRowsAll.filter((r) => !inScopeIds.has(r.id));

  // Filter candidate slots for bulk operations to protect < todayStr history
  const protectPast = !(scope === 'single' && (operation === 'modify_series' || operation === 'move_scope' || operation === 'delete_scope'));
  const eligibleCandidates = candidateSlots.filter((s) =>
    s.fecha ? (!protectPast || s.fecha >= todayStr) : false
  );

  // 2. Holiday check & omission
  const rawDates = [...new Set(eligibleCandidates.map((s) => s.fecha))].sort();
  const holidayEval = filterOutChileanHolidays(rawDates);
  const omitHolidays = !(includeHolidays && isHolidayAuthorized);
  const omittedHolidaySet = new Set(
    omitHolidays ? holidayEval.omittedHolidays.map((h) => h.date) : []
  );

  const effectiveCandidates = eligibleCandidates.filter(
    (s) => !omittedHolidaySet.has(s.fecha)
  );

  // 3. Build reservation objects for conflict, block, capacity, equipment, and birthday checks
  const candReservations: Reservation[] = effectiveCandidates.map((s, idx) => ({
    id: s.id || `PREVIEW_${operation}_${s.fecha}_${idx}`,
    fecha: s.fecha,
    horaInicio: s.horaInicio,
    horaFin: s.horaFin,
    espacio: s.espacio,
    terminaDiaSiguiente: Boolean(s.terminaDiaSiguiente),
    tipoActividad: s.tipoActividad || existingSeriesRows[0]?.tipoActividad || 'TALLER CCD',
    responsable: s.responsable || existingSeriesRows[0]?.responsable || 'Responsable',
    descripcion: s.descripcion || existingSeriesRows[0]?.descripcion || 'Actividad recurrente',
    cantidadParticipantes:
      s.cantidadParticipantes ?? existingSeriesRows[0]?.cantidadParticipantes,
    cantidadTortas: s.cantidadTortas,
    equipamientoSolicitado:
      s.equipamientoSolicitado ?? existingSeriesRows[0]?.equipamientoSolicitado,
    actividadRecurrente: 'Sí',
    estado: 'activa',
  }));

  const excludeSet =
    excludeReservationIds instanceof Set
      ? new Set(excludeReservationIds)
      : new Set(excludeReservationIds || []);
  for (const r of existingSeriesRows) {
    if (r.id) excludeSet.add(r.id);
  }
  for (const r of removedRows) {
    if (r.id) excludeSet.add(r.id);
  }

  // 4. Conflicts (use availabilityIndex when provided for fast single/batch filtering)
  const index: AvailabilityIndex =
    input.availabilityIndex || buildAvailabilityIndex(allReservations);
  let conflicts: DetectedConflictDetail[] = [];
  if (candReservations.length > 0) {
    // Filter allReservations down to relevant candidates from index plus intra-batch check
    const relevantExisting = new Set<Reservation>();
    for (const c of candReservations) {
      for (const hit of checkIndexedSingleConflict(index, c, excludeSet, excludeSeriesId)) {
        relevantExisting.add(hit);
      }
    }
    conflicts = detectBatchConflicts(
      candReservations,
      [...relevantExisting],
      excludeSet,
      excludeSeriesId
    );
  }

  // 5. Maintenance blocks
  const maintenanceBlocks =
    spaceBlocks.length > 0 && candReservations.length > 0
      ? findMaintenanceBlockConflicts(candReservations, spaceBlocks)
      : [];

  // 6. Disabled spaces
  const disabledSpacesSet = new Set<string>();
  if (spaces.length > 0) {
    const inactiveSet = new Set(
      spaces.filter((s) => s.activo === false).map((s) => normalizeSpace(s.name))
    );
    for (const c of candReservations) {
      if (inactiveSet.has(normalizeSpace(c.espacio))) {
        disabledSpacesSet.add(c.espacio);
      }
    }
  }
  const disabledSpaces = [...disabledSpacesSet];

  // 7. Capacity warnings
  const capacityWarningsMap = new Map<string, RecurrenceCapacityWarning>();
  for (const c of candReservations) {
    const requested = Number(c.cantidadParticipantes) || 0;
    if (requested <= 0 || !c.espacio) continue;
    const capacity = getRecommendedSpaceCapacity(c.espacio, [...spaces]);
    if (requested > capacity && !capacityWarningsMap.has(c.espacio)) {
      capacityWarningsMap.set(c.espacio, {
        spaceName: c.espacio,
        capacity,
        requested,
        message: `${c.espacio}: ${requested} participantes superan la capacidad sugerida (${capacity}).`,
      });
    }
  }
  const capacityWarnings = [...capacityWarningsMap.values()];

  // 8. Equipment shortages
  const equipmentShortages: string[] = [];
  if (equipmentList.length > 0 && candReservations.some((c) => (c.equipamientoSolicitado?.length || 0) > 0)) {
    const focusIds = new Set(candReservations.map((c) => c.id));
    const filteredExisting = allReservations.filter((r) => !excludeSet.has(r.id) && !focusIds.has(r.id));
    const shortage = findEquipmentShortage(
      [...filteredExisting, ...candReservations],
      equipmentList,
      focusIds
    );
    if (shortage) equipmentShortages.push(shortage);
  }

  // 9. Daily birthday limit (max 2/day)
  const birthdayViolations: RecurrenceBirthdayViolation[] = [];
  const birthdayCandsByDate = new Map<string, number>();
  for (const c of candReservations) {
    if (normalizeActivityType(c.tipoActividad) !== 'CUMPLEANOS') continue;
    birthdayCandsByDate.set(c.fecha, (birthdayCandsByDate.get(c.fecha) || 0) + 1);
  }
  for (const [dateKey, candCount] of birthdayCandsByDate.entries()) {
    const existingKeys = new Set<string>();
    for (const r of allReservations) {
      if (!r.fecha || excludeSet.has(r.id)) continue;
      if (excludeSeriesId && (r.serieRecurrente === excludeSeriesId || r.recurrenteId === excludeSeriesId)) {
        continue;
      }
      if (!isReservationActiveForAvailability(r, new Set())) continue;
      if (normalizeActivityType(r.tipoActividad) !== 'CUMPLEANOS') continue;
      if (r.fecha.trim().split('T')[0] !== dateKey) continue;
      const sId = (r.serieRecurrente || r.recurrenteId || '').trim();
      existingKeys.add(sId ? `series:${sId}:${dateKey}` : `id:${r.id}`);
    }
    const totalCount = existingKeys.size + candCount;
    if (totalCount > 2) {
      birthdayViolations.push({
        fecha: dateKey,
        existingCount: existingKeys.size,
        candidateCount: candCount,
        totalCount,
        maxAllowed: 2,
      });
    }
  }

  // 10. Potential duplicates (sample up to 12 dates)
  const duplicateMatches: PotentialDuplicateMatch[] = [];
  const seenDupIds = new Set<string>();
  for (const c of candReservations.slice(0, 12)) {
    const matches = findPotentialDuplicatesForCandidate(c, allReservations, {
      excludeIds: excludeSet,
      excludeSeriesId,
    });
    for (const m of matches) {
      if (!seenDupIds.has(m.reservation.id)) {
        seenDupIds.add(m.reservation.id);
        duplicateMatches.push(m);
      }
    }
  }

  // 11. Affected dates & resources delta
  const affectedDates =
    operation === 'delete_scope'
      ? [...new Set(removedRows.map((r) => r.fecha).filter(Boolean))].sort()
      : [...new Set(candReservations.map((c) => c.fecha))].sort();

  const effectiveRemoved =
    operation === 'delete_scope'
      ? removedRows
      : operation === 'extend_or_shrink'
      ? removedRows.filter((r) => r.fecha >= todayStr)
      : [];

  let cakesDelta = 0;
  for (const c of candReservations) {
    if (isMunicipalActivity(c.tipoActividad) && isCakeDate(c.fecha) && Number(c.cantidadTortas) > 0) {
      cakesDelta += Number(c.cantidadTortas) || 0;
    }
  }
  for (const r of effectiveRemoved) {
    if (isMunicipalActivity(r.tipoActividad) && isCakeDate(r.fecha) && Number(r.cantidadTortas) > 0) {
      cakesDelta -= Number(r.cantidadTortas) || 0;
    }
  }

  const equipTotals = new Map<string, { equipmentId: string; equipmentName: string; perSession: number; count: number }>();
  const resourceRows = operation === 'delete_scope' ? effectiveRemoved : candReservations;
  for (const row of resourceRows) {
    for (const eq of row.equipamientoSolicitado || []) {
      const qty = Number(eq.quantity) || 0;
      if (qty <= 0) continue;
      const prev = equipTotals.get(eq.equipmentId);
      if (prev) {
        prev.count += qty;
        prev.perSession = Math.max(prev.perSession, qty);
      } else {
        equipTotals.set(eq.equipmentId, {
          equipmentId: eq.equipmentId,
          equipmentName: eq.equipmentName,
          perSession: qty,
          count: qty,
        });
      }
    }
  }

  const totalSessionsDelta =
    operation === 'delete_scope'
      ? -effectiveRemoved.length
      : candReservations.length - effectiveRemoved.length;

  const hasBlockingIssues =
    conflicts.length > 0 ||
    maintenanceBlocks.length > 0 ||
    disabledSpaces.length > 0 ||
    equipmentShortages.length > 0 ||
    birthdayViolations.length > 0;

  const summaryLines: string[] = [];
  if (affectedDates.length > 0) {
    summaryLines.push(
      `${affectedDates.length} fecha(s) afectada(s) (${affectedDates[0]} a ${affectedDates[affectedDates.length - 1]}).`
    );
  }
  if (historicalPreserved.length > 0) {
    summaryLines.push(
      `${historicalPreserved.length} sesión(es) histórica(s) anteriores a ${todayStr} se conservan intactas.`
    );
  }
  if (historicalInScope.length > 0) {
    summaryLines.push(
      `Atención: ${historicalInScope.length} sesión(es) pasadas (< ${todayStr}) incluidas en el alcance de eliminación.`
    );
  }
  if (omitHolidays && holidayEval.omittedHolidays.length > 0) {
    summaryLines.push(
      `${holidayEval.omittedHolidays.length} feriado(s) nacional(es) omitido(s).`
    );
  }
  if (preservedReplacements.length > 0) {
    summaryLines.push(
      `${preservedReplacements.length} excepción(es) por reemplazo preservadas sin sobrescribir.`
    );
  }
  if (conflicts.length > 0) {
    summaryLines.push(`${conflicts.length} conflicto(s) horario(s) detectado(s).`);
  }
  if (maintenanceBlocks.length > 0) {
    summaryLines.push(`${maintenanceBlocks.length} bloqueo(s) de mantención activo(s).`);
  }
  if (equipmentShortages.length > 0) {
    summaryLines.push(...equipmentShortages);
  }
  if (birthdayViolations.length > 0) {
    summaryLines.push(`Cupo diario de cumpleaños excedido en ${birthdayViolations.length} fecha(s).`);
  }

  return {
    operation,
    todayStr,
    affectedDates,
    historicalPreserved,
    historicalInScope,
    preservedReplacements,
    omittedHolidays: omitHolidays ? [...holidayEval.omittedHolidays] : [],
    removedRows: [...effectiveRemoved],
    conflicts,
    maintenanceBlocks,
    disabledSpaces,
    equipmentShortages,
    capacityWarnings,
    birthdayViolations,
    duplicateMatches: duplicateMatches.slice(0, 5),
    affectedResources: {
      totalSessionsDelta,
      cakesDelta,
      equipmentSummary: Array.from(equipTotals.values()).map((e) => ({
        equipmentId: e.equipmentId,
        equipmentName: e.equipmentName,
        quantityPerSession: e.perSession,
        totalAcrossAffected: e.count,
      })),
    },
    hasBlockingIssues,
    summaryLines,
  };
}

// ==========================================
// WORKSHOP HISTORY PRE-SUGGESTION (M2 R3)
// ==========================================

export interface WorkshopSuggestionRowInput {
  row: number;
  name: string;
  teacher: string;
}

export interface WorkshopHistorySuggestion {
  row: number;
  suggestedSpace?: string;
  suggestedCategory?: string;
  confidence: 'exact' | 'professor' | 'workshop' | 'none';
  matchCount: number;
  sourceLabel: string;
}

function normalizeHistoryKey(value?: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Computes non-binding space & activity-category suggestions for WorkshopImport rows
 * based on active historical reservations for the same professor and/or workshop name.
 * Never overrides business rules (inactive spaces are excluded) or saves autonomously.
 */
export function suggestWorkshopDefaultsFromHistory(
  rows: readonly WorkshopSuggestionRowInput[],
  reservations: readonly Reservation[],
  spaces: readonly SpaceInfo[],
  activityTypes: readonly ActivityTypeItem[] = []
): Record<number, WorkshopHistorySuggestion> {
  const result: Record<number, WorkshopHistorySuggestion> = {};
  if (!rows.length) return result;

  const enabledSpaceByNorm = new Map<string, string>();
  for (const sp of spaces) {
    if (sp.activo !== false) {
      enabledSpaceByNorm.set(normalizeSpace(sp.name), sp.name);
    }
  }

  const validCategoryByNorm = new Map<string, string>();
  for (const act of activityTypes) {
    validCategoryByNorm.set(normalizeHistoryKey(act.name), act.name);
  }

  const activeHistory = reservations.filter(
    (r) =>
      r &&
      (r as any).eliminada !== true &&
      r.estado !== 'eliminada' &&
      r.estado !== 'rechazada'
  );

  for (const row of rows) {
    const targetName = normalizeHistoryKey(row.name);
    const targetTeacher = normalizeHistoryKey(row.teacher);

    const exactMatches: Reservation[] = [];
    const workshopMatches: Reservation[] = [];
    const teacherMatches: Reservation[] = [];

    for (const r of activeHistory) {
      const rDesc = normalizeHistoryKey(r.descripcion);
      const rTeacher = normalizeHistoryKey(r.responsable);
      const sameWorkshop = Boolean(targetName && rDesc && rDesc === targetName);
      const sameTeacher = Boolean(targetTeacher && rTeacher && rTeacher === targetTeacher);

      if (sameWorkshop && sameTeacher) exactMatches.push(r);
      else if (sameWorkshop) workshopMatches.push(r);
      else if (sameTeacher) teacherMatches.push(r);
    }

    let pool: Reservation[] = [];
    let confidence: WorkshopHistorySuggestion['confidence'] = 'none';
    if (exactMatches.length > 0) {
      pool = exactMatches;
      confidence = 'exact';
    } else if (teacherMatches.length > 0) {
      pool = teacherMatches;
      confidence = 'professor';
    } else if (workshopMatches.length > 0) {
      pool = workshopMatches;
      confidence = 'workshop';
    }

    if (pool.length === 0) {
      result[row.row] = {
        row: row.row,
        confidence: 'none',
        matchCount: 0,
        sourceLabel: '',
      };
      continue;
    }

    // Score frequency + recency (newest fecha gets slight tie-breaker weight)
    const spaceScores = new Map<string, { label: string; count: number; latest: string }>();
    const categoryScores = new Map<string, { label: string; count: number; latest: string }>();

    for (const r of pool) {
      const normSp = normalizeSpace(r.espacio);
      const enabledName = enabledSpaceByNorm.get(normSp);
      if (enabledName) {
        const cur = spaceScores.get(normSp) || { label: enabledName, count: 0, latest: '' };
        cur.count += 1;
        if (r.fecha && r.fecha > cur.latest) cur.latest = r.fecha;
        spaceScores.set(normSp, cur);
      }

      const normCat = normalizeHistoryKey(r.tipoActividad);
      const canonicalCat =
        validCategoryByNorm.size > 0 ? validCategoryByNorm.get(normCat) : r.tipoActividad?.trim();
      if (canonicalCat) {
        const cur = categoryScores.get(normCat) || { label: canonicalCat, count: 0, latest: '' };
        cur.count += 1;
        if (r.fecha && r.fecha > cur.latest) cur.latest = r.fecha;
        categoryScores.set(normCat, cur);
      }
    }

    const bestSpace = Array.from(spaceScores.values()).sort(
      (a, b) => b.count - a.count || b.latest.localeCompare(a.latest)
    )[0];
    const bestCategory = Array.from(categoryScores.values()).sort(
      (a, b) => b.count - a.count || b.latest.localeCompare(a.latest)
    )[0];

    const sourceLabel =
      confidence === 'exact'
        ? `Sugerido por historial (${pool.length} sesión(es) previas de ${row.name} / ${row.teacher})`
        : confidence === 'professor'
        ? `Sugerido por historial del docente (${pool.length} sesión(es) previas)`
        : `Sugerido por historial del taller (${pool.length} sesión(es) previas)`;

    result[row.row] = {
      row: row.row,
      suggestedSpace: bestSpace?.label,
      suggestedCategory: bestCategory?.label,
      confidence,
      matchCount: pool.length,
      sourceLabel,
    };
  }

  return result;
}
