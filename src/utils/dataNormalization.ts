import { formatRut, validateRut } from './validationUtils';
import { normalizeSpaceName } from '../data/spacesData';

const CONTROL_AND_ZERO_WIDTH_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g;
const CONTROL_EXCEPT_NEWLINES = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g;

/**
 * Generates a cryptographically strong identifier safe for Firestore paths and <= 128 chars.
 */
export function generateSecureId(prefix = 'RSV'): string {
  const cleanPrefix = (prefix || 'ID').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'ID';
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').toUpperCase()
      : `${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  return `${cleanPrefix}_${uuid.slice(0, 16)}`;
}

/**
 * Normalizes single-line text (names, titles, addresses):
 * preserves legitimate accents, ñ/Ñ, hyphens, apostrophes, and compound names,
 * while removing control characters, zero-width chars, and accidental line breaks.
 */
export function normalizeSingleLineText(value: unknown, maxLength?: number): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .normalize('NFC')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(CONTROL_AND_ZERO_WIDTH_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim();
  return maxLength && maxLength > 0 ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Normalizes person or organization names preserving accents, ñ/Ñ, and compound names.
 */
export function normalizePersonOrEntityName(value: unknown, maxLength = 200): string {
  return normalizeSingleLineText(value, maxLength);
}

/**
 * Validates that a person/entity name has between 2 and maxLength characters and contains
 * at least one letter or digit (Unicode aware for Spanish accents and ñ).
 */
export function validatePersonName(value: unknown, maxLength = 200): { isValid: boolean; normalized: string; error?: string } {
  const normalized = normalizePersonOrEntityName(value, maxLength);
  if (normalized.length < 2) {
    return {
      isValid: false,
      normalized,
      error: 'El nombre del solicitante o responsable debe tener al menos 2 caracteres.',
    };
  }
  if (!/[\p{L}\p{N}]/u.test(normalized)) {
    return {
      isValid: false,
      normalized,
      error: 'El nombre del solicitante debe contener letras o dígitos válidos.',
    };
  }
  return { isValid: true, normalized };
}

/**
 * Normalizes multi-line text fields (comments, descriptions, instructions),
 * preserving intentional line breaks while stripping unsafe control characters.
 */
export function normalizeMultilineText(value: unknown, maxLength?: number): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_EXCEPT_NEWLINES, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return maxLength && maxLength > 0 ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Normalizes email addresses to lowercase trimmed strings.
 */
export function normalizeEmailAddress(value: unknown, maxLength = 254): string {
  if (typeof value !== 'string') return '';
  return normalizeSingleLineText(value, maxLength).toLowerCase();
}

/**
 * Normalizes phone input, safely stripping CSV formula-protection apostrophes (e.g. '+56 9 ...).
 */
export function normalizePhoneInput(value: unknown, maxLength = 40): string {
  if (typeof value !== 'string') return '';
  let cleaned = normalizeSingleLineText(value, maxLength);
  if (/^'[=+\-@\d]/.test(cleaned)) {
    cleaned = cleaned.slice(1).trim();
  }
  return cleaned;
}

/**
 * Formats valid non-empty RUTs into canonical XX.XXX.XXX-Y; keeps invalid text intact
 * so strict schema/form validators reject it explicitly instead of silently wiping it.
 */
export function normalizeRutCanonical(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = normalizeSingleLineText(value, 30);
  if (!cleaned) return '';
  const result = validateRut(cleaned, false);
  return result.isValid ? formatRut(cleaned) : cleaned;
}

/**
 * Normalizes canonical reservation status strings, mapping legacy 'confirmada' to 'activa'.
 */
export function canonicalizeReservationStatus(rawStatus: unknown): string {
  if (typeof rawStatus !== 'string') return 'activa';
  const norm = normalizeSingleLineText(rawStatus, 40).toLowerCase();
  if (!norm || norm === 'confirmada' || norm === 'activo') return 'activa';
  if (norm === 'cancelado' || norm === 'cancelled') return 'cancelada';
  if (norm === 'rechazado' || norm === 'rejected') return 'rechazada';
  if (norm === 'eliminado' || norm === 'deleted') return 'eliminada';
  return norm;
}

/**
 * Normalizes all reservation fields prior to validation and persistence without
 * overwriting valid data or fabricating missing required fields.
 */
export function normalizeReservationInput<T extends Record<string, any>>(input: T): T {
  const fecha = typeof input.fecha === 'string' ? normalizeSingleLineText(input.fecha).split('T')[0] : input.fecha;
  const horaInicio = typeof input.horaInicio === 'string' ? normalizeSingleLineText(input.horaInicio, 10) : input.horaInicio;
  const horaFin = typeof input.horaFin === 'string' ? normalizeSingleLineText(input.horaFin, 10) : input.horaFin;
  const espacio = typeof input.espacio === 'string' && input.espacio.trim()
    ? normalizeSpaceName(normalizeSingleLineText(input.espacio, 150))
    : normalizeSingleLineText(input.espacio, 150);
  const responsable = typeof input.responsable === 'string' ? normalizePersonOrEntityName(input.responsable, 200) : input.responsable;
  const tipoActividad = typeof input.tipoActividad === 'string' ? normalizeSingleLineText(input.tipoActividad, 100) : input.tipoActividad;
  const descripcion = typeof input.descripcion === 'string' ? normalizeMultilineText(input.descripcion, 2000) : input.descripcion;
  const seriesId = normalizeSingleLineText(input.serieRecurrente || input.recurrenteId || '', 150);

  const normalized: Record<string, any> = {
    ...input,
    id: typeof input.id === 'string' ? normalizeSingleLineText(input.id, 128) : input.id,
    fecha,
    horaInicio,
    horaFin,
    espacio,
    responsable,
    tipoActividad,
    descripcion,
    estado: canonicalizeReservationStatus(input.estado),
    terminaDiaSiguiente: Boolean(input.terminaDiaSiguiente),
  };

  if (input.rut !== undefined) normalized.rut = normalizeRutCanonical(input.rut);
  if (input.emailContacto !== undefined) normalized.emailContacto = normalizeEmailAddress(input.emailContacto);
  if (input.telefonoContacto !== undefined) normalized.telefonoContacto = normalizePhoneInput(input.telefonoContacto);
  if (input.domicilio !== undefined) normalized.domicilio = normalizeSingleLineText(input.domicilio, 300);
  if (input.comentarios !== undefined) normalized.comentarios = normalizeMultilineText(input.comentarios, 4000);
  if (input.tipoPrestamo !== undefined) normalized.tipoPrestamo = normalizeSingleLineText(input.tipoPrestamo, 120);
  if (input.unidadMunicipal !== undefined) normalized.unidadMunicipal = normalizeSingleLineText(input.unidadMunicipal, 200);
  if (input.motivoReemplazo !== undefined) normalized.motivoReemplazo = normalizeMultilineText(input.motivoReemplazo, 2000);

  if (seriesId) {
    normalized.serieRecurrente = seriesId;
    normalized.recurrenteId = seriesId;
  }

  if (Array.isArray(input.equipamientoSolicitado)) {
    normalized.equipamientoSolicitado = input.equipamientoSolicitado.map((item: any) => ({
      ...item,
      equipmentId: normalizeSingleLineText(item?.equipmentId, 200),
      equipmentName: normalizeSingleLineText(item?.equipmentName, 200),
      quantity: Number(item?.quantity),
      ...(item?.notes !== undefined ? { notes: normalizeMultilineText(item.notes, 500) } : {}),
    }));
  }

  if (input.montaje && typeof input.montaje === 'object') {
    normalized.montaje = {
      ...input.montaje,
      instrucciones: normalizeMultilineText(input.montaje.instrucciones || '', 2000),
    };
  }

  return normalized as T;
}
