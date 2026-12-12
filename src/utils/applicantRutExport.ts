import type { Reservation } from '../types';
import {
  isReservationExcludedFromDirectory,
  normalizeApplicantNameKey,
  normalizeApplicantRutKey,
} from '../services/applicantDirectoryService';
import { normalizeRutCanonical } from './dataNormalization';
import { deduplicateReservationsById } from './reservationMetrics';
import { escapeCsvCell } from './csvExportImport';
import { getChileLocalDateString } from './dateUtils';

export interface ApplicantRutRecord {
  nombre: string;
  rut: string;
  rutKey: string;
  reservasCount: number;
}

export interface ExtractApplicantRutOptions {
  /** 'unique' deduplicates by RUT (default); 'all' returns one row per matching reservation. */
  mode?: 'unique' | 'all';
  /** Exclude cancelled or rejected reservations (default true). */
  excludeCancelledOrRejected?: boolean;
}

export interface ApplicantRutExtractionResult {
  records: ApplicantRutRecord[];
  matchingReservationsCount: number;
  excludedWorkshopsOrMunicipalCount: number;
  skippedWithoutRutCount: number;
  totalEvaluatedCount: number;
}

function foldText(value?: string): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Returns true when a reservation is a workshop (TALLER CCD, TALLER MUNICIPAL, TALLER JJV, etc.)
 * or a municipal activity (ACTIVIDAD MUNICIPAL, etc.).
 */
export function isWorkshopOrMunicipalReservation(
  reservation: Pick<Reservation, 'tipoActividad' | 'tipoPrestamo'>
): boolean {
  const act = foldText(reservation.tipoActividad);
  const prest = foldText(reservation.tipoPrestamo);
  return (
    act.includes('taller') ||
    prest.includes('taller') ||
    act.includes('municipal') ||
    prest.includes('municipal')
  );
}

function isCancelledOrRejected(reservation: Partial<Reservation>): boolean {
  const status = foldText(reservation.estado);
  return status === 'cancelada' || status === 'cancelado' || status === 'rechazada' || status === 'rechazado';
}

function formatCleanRut(rawRut?: string): string {
  const trimmed = (rawRut || '').trim();
  if (!trimmed) return '';
  return normalizeRutCanonical(trimmed);
}

function choosePreferredDisplayName(existing: string, candidate: string): string {
  if (!existing) return candidate;
  if (!candidate) return existing;
  // Prefer the more complete name (e.g., full name with surname over first name only)
  if (candidate.length > existing.length) return candidate;
  return existing;
}

/**
 * Extracts people with reservations excluding workshops ("talleres") and municipal activities
 * ("actividad municipal"), keeping only records with both a non-empty name and RUT.
 */
export function extractApplicantNamesWithRut(
  reservations: readonly Reservation[],
  options: ExtractApplicantRutOptions = {}
): ApplicantRutExtractionResult {
  const mode = options.mode ?? 'unique';
  const excludeCancelledOrRejected = options.excludeCancelledOrRejected ?? true;

  const uniqueReservations = deduplicateReservationsById(reservations);
  let totalEvaluatedCount = 0;
  let excludedWorkshopsOrMunicipalCount = 0;
  let skippedWithoutRutCount = 0;
  let matchingReservationsCount = 0;

  const byRut = new Map<string, ApplicantRutRecord>();
  const allRows: ApplicantRutRecord[] = [];

  for (const r of uniqueReservations) {
    if (isReservationExcludedFromDirectory(r)) continue;
    if (excludeCancelledOrRejected && isCancelledOrRejected(r)) continue;

    totalEvaluatedCount++;

    if (isWorkshopOrMunicipalReservation(r)) {
      excludedWorkshopsOrMunicipalCount++;
      continue;
    }

    const nombre = (r.responsable || '').replace(/\s+/g, ' ').trim();
    const rutKey = normalizeApplicantRutKey(r.rut);
    const hasDigits = /\d{2,}/.test(rutKey);

    if (!nombre || !hasDigits) {
      skippedWithoutRutCount++;
      continue;
    }

    const formattedRut = formatCleanRut(r.rut);
    matchingReservationsCount++;

    if (mode === 'all') {
      allRows.push({
        nombre,
        rut: formattedRut,
        rutKey,
        reservasCount: 1,
      });
      continue;
    }

    const existing = byRut.get(rutKey);
    if (!existing) {
      byRut.set(rutKey, {
        nombre,
        rut: formattedRut,
        rutKey,
        reservasCount: 1,
      });
    } else {
      existing.reservasCount += 1;
      existing.nombre = choosePreferredDisplayName(existing.nombre, nombre);
      if (formattedRut.length > existing.rut.length) {
        existing.rut = formattedRut;
      }
    }
  }

  const records = (mode === 'all' ? allRows : Array.from(byRut.values())).sort((a, b) => {
    const nameCmp = normalizeApplicantNameKey(a.nombre).localeCompare(
      normalizeApplicantNameKey(b.nombre),
      'es',
      { sensitivity: 'base' }
    );
    if (nameCmp !== 0) return nameCmp;
    return a.rutKey.localeCompare(b.rutKey);
  });

  return {
    records,
    matchingReservationsCount,
    excludedWorkshopsOrMunicipalCount,
    skippedWithoutRutCount,
    totalEvaluatedCount,
  };
}

function escapeDelimitedCell(value: string, delimiter: ',' | ';'): string {
  const escaped = escapeCsvCell(value);
  if (delimiter === ';' && escaped.includes(';') && !escaped.startsWith('"')) {
    return `"${escaped.replace(/"/g, '""')}"`;
  }
  return escaped;
}

/**
 * Builds a UTF-8 BOM CSV containing strictly Nombre and RUT columns.
 */
export function buildApplicantRutCsv(
  records: readonly Pick<ApplicantRutRecord, 'nombre' | 'rut'>[],
  delimiter: ',' | ';' = ';'
): string {
  const header = ['Nombre', 'RUT'].join(delimiter);
  const rows = records.map((rec) =>
    [escapeDelimitedCell(rec.nombre, delimiter), escapeDelimitedCell(rec.rut, delimiter)].join(delimiter)
  );
  return `\uFEFF${[header, ...rows].join('\r\n')}`;
}

/**
 * Builds tab-separated lines (Nombre\tRUT) ready to paste into Excel, Google Sheets, or chat.
 */
export function buildApplicantRutPlainText(
  records: readonly Pick<ApplicantRutRecord, 'nombre' | 'rut'>[]
): string {
  return records.map((rec) => `${rec.nombre}\t${rec.rut}`).join('\n');
}

export function downloadApplicantRutCsv(
  records: readonly Pick<ApplicantRutRecord, 'nombre' | 'rut'>[],
  filename?: string
): void {
  if (!records.length) return;
  const content = buildApplicantRutCsv(records, ';');
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute(
    'download',
    filename || `solicitantes_nombres_rut_${getChileLocalDateString()}.csv`
  );
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
