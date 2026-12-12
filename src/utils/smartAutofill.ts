import type { Reservation } from '../types';
import { validateRut, formatRut } from './validationUtils';
import { extractHistoricalMunicipalUnits } from './reservationReadiness';
import { getChileLocalDateString, addChileCalendarDays } from './dateUtils';

export { computeAutoEndTime as computeSuggestedEndTime } from './reservationReadiness';
export { canUseManagerOverrides } from './userPermissions';

const normalize = (s = '') => s.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function suggestMontajeForActivity({ tipoActividad, espacio }: Pick<Reservation,'tipoActividad'|'espacio'>) {
  if (/charla|conferencia|seminario/.test(normalize(tipoActividad)) && /auditorio/.test(normalize(espacio))) return 'auditorio';
  return undefined;
}

export function suggestMunicipalUnits(prefix: string, history: readonly Reservation[]) {
  const q = normalize(prefix);
  return extractHistoricalMunicipalUnits(history, history.length).filter(label => normalize(label).includes(q)).slice(0,25);
}

export function applicantKey(rut = '') {
  return validateRut(rut, false).isValid ? formatRut(rut) : '';
}

type Contact = Pick<Reservation, 'responsable' | 'rut' | 'fecha' | 'telefonoContacto' | 'emailContacto' | 'domicilio'> & Partial<Pick<Reservation, 'estado'>>;
export function lookupApplicantByRut(rut: string, history: readonly Contact[]) {
  const key = applicantKey(rut);
  if (!key) return;
  let best: Contact | undefined;
  for (const row of history) {
    if (row.estado === 'eliminada' || applicantKey(row.rut) !== key) continue;
    if (!best || row.fecha >= best.fecha) best = row;
  }
  if (!best) return;
  const { responsable, telefonoContacto, emailContacto, domicilio, fecha } = best;
  return { responsable, telefonoContacto, emailContacto, domicilio, fecha, rut: key };
}

export function detectOutdatedApplicantRecord(record: Partial<Reservation>, today = getChileLocalDateString()) {
  const isOutdated = !record.fecha || record.fecha < addChileCalendarDays(today, -180);
  return { isOutdated, needsReview: isOutdated || !record.telefonoContacto?.trim() };
}

export function detectApplicantContradictions(incoming: Partial<Reservation>, history: readonly Contact[]) {
  const previous = lookupApplicantByRut(incoming.rut || '', history);
  const contradictions = (['telefonoContacto','emailContacto','responsable'] as const).filter(field => {
    const value = (s = '') => field === 'telefonoContacto' ? s.replace(/\D/g,'').replace(/^56(?=\d{9}$)/,'') : normalize(s);
    const a = value(incoming[field]), b = value(previous?.[field]);
    return a && b && a !== b;
  });
  const hasContradiction = contradictions.length > 0;
  return { contradictions, hasContradiction, hasContradictions: hasContradiction, needsReview: hasContradiction };
}
