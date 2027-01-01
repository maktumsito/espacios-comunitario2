import type { Reservation } from '../types';
import { validateReservationWithZod } from '../schemas/reservationSchema';
import { validateStrictCalendarDate, validateTimeRange } from './validationUtils';
import { normalizeReservationInput } from './dataNormalization';
import { parseCsvRecords, parseCsvRowsWithMeta } from './csvParser';
import { findPotentialDuplicatesForCandidate } from './maintenanceDiagnostics';
import { hasReservationMaterialChange } from '../services/reservationWriter';

export interface CsvImportRowPreview {
  rowNumber: number;
  reservation: Reservation;
  action: 'create' | 'update' | 'unchanged' | 'duplicate' | 'rejected';
  reason?: string;
}

export interface CsvImportAnalysis {
  headersValid: boolean;
  missingRequiredHeaders: string[];
  totalRows: number;
  toCreate: Reservation[];
  toUpdate: Reservation[];
  unchanged: Reservation[];
  duplicates: CsvImportRowPreview[];
  rejected: CsvImportRowPreview[];
  previewRows: CsvImportRowPreview[];
  importableReservations: Reservation[];
}

const REQUIRED_NATIVE_OR_MINIMAL_SETS: readonly (readonly string[])[] = [
  ['fecha', 'espacio', 'horaInicio', 'horaFin'],
  ['id', 'fecha', 'espacio']
];

/**
 * Validates CSV structure, detects missing columns, schema errors, unchanged rows,
 * exact/semantic duplicates, and builds a non-destructive preview before database writes.
 */
export function analyzeCsvImportPreview(
  csvContent: string,
  existingReservations: Reservation[]
): CsvImportAnalysis {
  const records = parseCsvRecords(csvContent);
  const headers = (records[0] || []).map(h => h.replace(/^['"]+|['"]+$/g, '').trim());

  const hasValidHeaderSet = REQUIRED_NATIVE_OR_MINIMAL_SETS.some(reqSet =>
    reqSet.every(col => headers.includes(col))
  );
  const missingRequiredHeaders = hasValidHeaderSet
    ? []
    : ['fecha', 'espacio', 'horaInicio', 'horaFin'].filter(col => !headers.includes(col));

  if (!hasValidHeaderSet) {
    return {
      headersValid: false,
      missingRequiredHeaders,
      totalRows: 0,
      toCreate: [],
      toUpdate: [],
      unchanged: [],
      duplicates: [],
      rejected: [],
      previewRows: [],
      importableReservations: []
    };
  }

  const parsedEntries = parseCsvRowsWithMeta(csvContent);
  const parsedRows = parsedEntries.map(entry => normalizeReservationInput(entry.reservation));
  const existingById = new Map(existingReservations.map(r => [r.id, r]));
  const acceptedPool: Reservation[] = [...existingReservations];

  const toCreate: Reservation[] = [];
  const toUpdate: Reservation[] = [];
  const unchanged: Reservation[] = [];
  const duplicates: CsvImportRowPreview[] = [];
  const rejected: CsvImportRowPreview[] = [];
  const previewRows: CsvImportRowPreview[] = [];

  parsedRows.forEach((row, index) => {
    const rowNumber = parsedEntries[index]?.rowNumber ?? index + 2;
    const dateCheck = validateStrictCalendarDate(row.fecha);
    if (!dateCheck.isValid) {
      const item: CsvImportRowPreview = {
        rowNumber,
        reservation: row,
        action: 'rejected',
        reason: dateCheck.error || `Fecha inválida: ${row.fecha}`
      };
      rejected.push(item);
      previewRows.push(item);
      return;
    }

    const timeCheck = validateTimeRange(row.horaInicio, row.horaFin, Boolean(row.terminaDiaSiguiente));
    if (!timeCheck.isValid) {
      const item: CsvImportRowPreview = {
        rowNumber,
        reservation: row,
        action: 'rejected',
        reason: timeCheck.error || `Horario inválido (${row.horaInicio}-${row.horaFin})`
      };
      rejected.push(item);
      previewRows.push(item);
      return;
    }

    const zodResult = validateReservationWithZod(row);
    if (!zodResult.success) {
      const errorList = zodResult.errors ? Object.values(zodResult.errors) : [];
      const item: CsvImportRowPreview = {
        rowNumber,
        reservation: row,
        action: 'rejected',
        reason: errorList.length > 0 ? errorList.slice(0, 2).join('; ') : (zodResult.firstError || 'Datos de reserva no válidos')
      };
      rejected.push(item);
      previewRows.push(item);
      return;
    }

    const validatedRow = zodResult.data as Reservation;
    const existing = existingById.get(validatedRow.id);

    if (existing) {
      if (!hasReservationMaterialChange(existing, validatedRow)) {
        unchanged.push(validatedRow);
        previewRows.push({
          rowNumber,
          reservation: validatedRow,
          action: 'unchanged',
          reason: 'Sin cambios respecto al registro actual'
        });
      } else {
        toUpdate.push(validatedRow);
        previewRows.push({
          rowNumber,
          reservation: validatedRow,
          action: 'update',
          reason: 'Actualización de registro existente'
        });
      }
      return;
    }

    const potentialDuplicates = findPotentialDuplicatesForCandidate(
      validatedRow,
      acceptedPool,
      { excludeIds: [validatedRow.id] }
    );
    const exactMatch = potentialDuplicates.find(m => m.matchType === 'exact_event');
    if (exactMatch) {
      const item: CsvImportRowPreview = {
        rowNumber,
        reservation: validatedRow,
        action: 'duplicate',
        reason: `${exactMatch.reason} (ID coincidente: ${exactMatch.reservation.id})`
      };
      duplicates.push(item);
      previewRows.push(item);
      return;
    }

    acceptedPool.push(validatedRow);
    existingById.set(validatedRow.id, validatedRow);
    toCreate.push(validatedRow);
    previewRows.push({
      rowNumber,
      reservation: validatedRow,
      action: 'create',
      reason: 'Nuevo registro válido'
    });
  });

  return {
    headersValid: true,
    missingRequiredHeaders: [],
    totalRows: parsedRows.length,
    toCreate,
    toUpdate,
    unchanged,
    duplicates,
    rejected,
    previewRows,
    importableReservations: [...toCreate, ...toUpdate]
  };
}
