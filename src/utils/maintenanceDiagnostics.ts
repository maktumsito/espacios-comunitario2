import type { Reservation } from '../types';
import { isReservationActiveForAvailability } from './conflictDetector';
import { normalizeSpaceName } from '../data/spacesData';

export interface DuplicateCandidate { key: string; reservations: Reservation[]; }
const normalized = (value?: string) => (value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');

/** Candidates require matching event identity and interval; a collision alone is not a duplicate. */
export function findDuplicateCandidates(rows: Reservation[]): DuplicateCandidate[] {
  const groups = new Map<string, Reservation[]>();
  for (const row of rows) {
    if (!row.id || !row.espacio || !isReservationActiveForAvailability(row) || !row.fecha || !row.horaInicio || !row.horaFin ||
      !normalized(row.responsable) || !normalized(row.descripcion)) continue;
    const key = JSON.stringify([row.fecha, normalized(normalizeSpaceName(row.espacio)), row.horaInicio, row.horaFin,
      Boolean(row.terminaDiaSiguiente), normalized(row.responsable), normalized(row.descripcion), normalized(row.tipoActividad), row.serieRecurrente || '']);
    const group = groups.get(key) || [];
    if (!group.some(existing => existing.id === row.id)) group.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()].filter(([, group]) => group.length > 1)
    .map(([key, reservations]) => ({ key, reservations })).sort((a, b) => a.reservations[0].fecha.localeCompare(b.reservations[0].fecha));
}

export interface PotentialDuplicateMatch {
  reservation: Reservation;
  matchType: 'exact_event' | 'overlapping_applicant' | 'same_rut_or_phone';
  reason: string;
}

const digitsOnly = (value?: string) => (value || '').replace(/\D/g, '');
const cleanRutKey = (value?: string) => (value || '').replace(/[.\-\s]/g, '').toUpperCase();

function toIntervalMinutes(horaInicio: string, horaFin: string, terminaDiaSiguiente?: boolean): [number, number] | null {
  const m1 = /^(\d{2}):(\d{2})$/.exec(horaInicio || '');
  const m2 = /^(\d{2}):(\d{2})$/.exec(horaFin || '');
  if (!m1 || !m2) return null;
  const start = Number(m1[1]) * 60 + Number(m1[2]);
  let end = Number(m2[1]) * 60 + Number(m2[2]);
  if (terminaDiaSiguiente || end <= start) end += 24 * 60;
  return [start, end];
}

/**
 * Detects potential duplicate reservations for a form candidate before submission.
 * Own record IDs and own series occurrences are excluded so editing a reservation
 * never flags itself as a duplicate.
 */
export function findPotentialDuplicatesForCandidate(
  candidate: {
    fecha?: string;
    espacio?: string;
    horaInicio?: string;
    horaFin?: string;
    terminaDiaSiguiente?: boolean;
    responsable?: string;
    rut?: string;
    telefonoContacto?: string;
    descripcion?: string;
    tipoActividad?: string;
  },
  existingReservations: readonly Reservation[],
  options?: {
    excludeIds?: ReadonlySet<string> | readonly string[];
    excludeSeriesId?: string;
  }
): PotentialDuplicateMatch[] {
  if (!candidate.fecha || !candidate.horaInicio || !candidate.horaFin) return [];
  const candidateInterval = toIntervalMinutes(candidate.horaInicio, candidate.horaFin, candidate.terminaDiaSiguiente);
  if (!candidateInterval) return [];

  const excludeSet = options?.excludeIds instanceof Set
    ? options.excludeIds
    : new Set(options?.excludeIds || []);

  const candSpace = normalized(normalizeSpaceName(candidate.espacio || ''));
  const candResp = normalized(candidate.responsable);
  const candDesc = normalized(candidate.descripcion);
  const candRut = cleanRutKey(candidate.rut);
  const candPhone = digitsOnly(candidate.telefonoContacto);
  const candPhoneSuffix = candPhone.length >= 8 ? candPhone.slice(-8) : '';

  if (!candResp && !candRut && !candPhoneSuffix && !candDesc) return [];

  const matches: PotentialDuplicateMatch[] = [];

  for (const row of existingReservations) {
    if (!row.id || excludeSet.has(row.id)) continue;
    if (options?.excludeSeriesId && (row.serieRecurrente === options.excludeSeriesId || row.recurrenteId === options.excludeSeriesId)) {
      continue;
    }
    if (!isReservationActiveForAvailability(row) || row.fecha !== candidate.fecha) continue;

    const rowInterval = toIntervalMinutes(row.horaInicio, row.horaFin, row.terminaDiaSiguiente);
    if (!rowInterval) continue;
    const overlaps = candidateInterval[0] < rowInterval[1] && candidateInterval[1] > rowInterval[0];
    if (!overlaps) continue;

    const rowSpace = normalized(normalizeSpaceName(row.espacio || ''));
    const sameSpace = Boolean(candSpace && rowSpace && candSpace === rowSpace);
    const sameTimeExact = row.horaInicio === candidate.horaInicio && row.horaFin === candidate.horaFin;
    const rowResp = normalized(row.responsable);
    const rowDesc = normalized(row.descripcion);
    const rowRut = cleanRutKey(row.rut);
    const rowPhoneDigits = digitsOnly(row.telefonoContacto);
    const rowPhoneSuffix = rowPhoneDigits.length >= 8 ? rowPhoneDigits.slice(-8) : '';

    const sameResp = Boolean(candResp && rowResp && candResp === rowResp);
    const sameRut = Boolean(candRut && rowRut && candRut === rowRut);
    const samePhone = Boolean(candPhoneSuffix && rowPhoneSuffix && candPhoneSuffix === rowPhoneSuffix);
    const sameDesc = Boolean(candDesc && rowDesc && candDesc === rowDesc);

    if (sameSpace && sameTimeExact && sameResp && (sameDesc || !candDesc)) {
      matches.push({
        reservation: row,
        matchType: 'exact_event',
        reason: `Coincidencia exacta de fecha, horario (${row.horaInicio}-${row.horaFin}), espacio y responsable`
      });
    } else if (sameSpace && (sameResp || sameDesc)) {
      matches.push({
        reservation: row,
        matchType: 'overlapping_applicant',
        reason: sameResp
          ? `Mismo responsable y horario solapado en ${row.espacio} (${row.horaInicio}-${row.horaFin})`
          : `Misma descripción y horario solapado en ${row.espacio} (${row.horaInicio}-${row.horaFin})`
      });
    } else if (sameRut || samePhone || (sameResp && sameTimeExact)) {
      matches.push({
        reservation: row,
        matchType: 'same_rut_or_phone',
        reason: sameRut
          ? `Mismo RUT registrado el mismo día en horario solapado (${row.espacio} ${row.horaInicio}-${row.horaFin})`
          : samePhone
            ? `Mismo teléfono registrado en horario solapado (${row.espacio} ${row.horaInicio}-${row.horaFin})`
            : `Mismo responsable en otro espacio en horario exacto (${row.espacio} ${row.horaInicio}-${row.horaFin})`
      });
    }
  }

  return matches;
}


export function automaticBackupsToRotate<T extends { id: string; tipo: string; timestamp: string; protected?: boolean; storageStatus?: string }>(rows: T[], keep = 5): T[] {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('Debe conservarse al menos una copia automática.');
  return rows.filter(row => row.tipo === 'automatica_15_dias' && !row.protected &&
    row.storageStatus !== 'local_only' && Number.isFinite(Date.parse(row.timestamp)))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(keep);
}
