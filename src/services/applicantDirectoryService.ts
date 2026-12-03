import { Reservation, SpaceRating, ApplicantSummary } from '../types';
import { getReadonlyDeletedIds } from '../utils/deletedReservationsStore';
import { computeReservationDurationMinutes, deduplicateReservationsById } from '../utils/reservationMetrics';

export type ApplicantActivityCategory = 'PRÉSTAMO' | 'ENSAYO' | 'CUMPLEAÑOS' | 'OTROS';

export function normalizeApplicantNameKey(name?: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeApplicantRutKey(rut?: string): string {
  return rut ? rut.trim().toUpperCase().replace(/[^0-9K]/g, '') : '';
}

/**
 * Exact identity matcher for applicant directory and rating history:
 * matches by clean RUT when both records have RUT, or by exact normalized full name
 * (never partial substring includes that would merge distinct people).
 */
export function matchesApplicantIdentity(
  target: { responsable?: string; rut?: string },
  candidate: { responsable?: string; rut?: string }
): boolean {
  const targetRut = normalizeApplicantRutKey(target.rut);
  const candidateRut = normalizeApplicantRutKey(candidate.rut);
  if (targetRut && candidateRut) {
    return targetRut === candidateRut;
  }
  const targetName = normalizeApplicantNameKey(target.responsable);
  const candidateName = normalizeApplicantNameKey(candidate.responsable);
  return Boolean(targetName && candidateName && targetName === candidateName);
}

export function isReservationExcludedFromDirectory(
  r: Partial<Reservation> | null | undefined,
  deletedIds?: ReadonlySet<string>
): boolean {
  if (!r) return true;
  const deleted = deletedIds || getReadonlyDeletedIds();
  if (r.id && deleted.has(r.id)) return true;
  if ((r as any).eliminada === true || r.solicitudEliminacion?.aprobada === true) return true;
  const status = String(r.estado || '').trim().toLowerCase();
  return status === 'eliminada' || status === 'eliminado' || status === 'deleted';
}

/**
 * Categorizes an activity into one of the allowed applicant types:
 * PRÉSTAMO, ENSAYO, CUMPLEAÑOS, or OTROS.
 * Returns null if the activity is institutional (TALLER CCD, TALLER MUNICIPAL, TALLER JJV, ACTIVIDAD MUNICIPAL, CHARLA).
 */
export function categorizeApplicantActivity(
  tipoActividad?: string,
  tipoPrestamo?: string,
  descripcion?: string
): ApplicantActivityCategory | null {
  const normalize = (val?: string) =>
    (val || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

  const act = normalize(tipoActividad);
  const prest = normalize(tipoPrestamo);

  // Strictly exclude municipal/institutional activities, workshops and lectures
  if (
    act.includes('taller') ||
    prest.includes('taller') ||
    act.includes('municipal') ||
    prest.includes('municipal') ||
    act.includes('charla') ||
    prest.includes('charla')
  ) {
    return null;
  }

  // 1. Cumpleaños
  if (act.includes('cumplean') || prest.includes('cumplean')) {
    return 'CUMPLEAÑOS';
  }

  // 2. Ensayos
  if (act.includes('ensayo') || prest.includes('ensayo')) {
    return 'ENSAYO';
  }

  // 3. Préstamos
  if (act.includes('prestamo') || prest.includes('prestamo')) {
    return 'PRÉSTAMO';
  }

  // 4. Otros
  if (act.includes('otro') || prest.includes('otro')) {
    return 'OTROS';
  }

  // Fallback on description keywords if tipoActividad was not explicitly set
  const desc = normalize(descripcion);
  if (desc.includes('cumplean')) return 'CUMPLEAÑOS';
  if (desc.includes('ensayo')) return 'ENSAYO';
  if (desc.includes('prestamo')) return 'PRÉSTAMO';
  if (desc.includes('otro')) return 'OTROS';

  return null;
}

/**
 * Evaluates whether a reservation belongs to the Applicant Registry.
 * Only loans, rehearsals, birthdays and others are permitted.
 */
export function isApplicantReservation(r: {
  tipoActividad?: string;
  tipoPrestamo?: string;
  descripcion?: string;
}): boolean {
  return categorizeApplicantActivity(r?.tipoActividad, r?.tipoPrestamo, r?.descripcion) !== null;
}

/**
 * Aggregates only applicant reservations (préstamos, ensayos, cumpleaños, otros)
 * and ratings into a consolidated applicant summary list.
 */
export function buildApplicantSummaries(
  reservations: readonly Reservation[],
  ratings: readonly SpaceRating[]
): ApplicantSummary[] {
  const map = new Map<string, {
    responsable: string;
    rut?: string;
    telefonoContacto?: string;
    emailContacto?: string;
    domicilio?: string;
    reservas: Reservation[];
  }>();

  const deletedSet = getReadonlyDeletedIds();
  const uniqueReservations = deduplicateReservationsById(reservations);

  // Index reservations: ONLY non-deleted applicant activities (préstamos, ensayos, cumpleaños, otros)
  for (const r of uniqueReservations) {
    if (isReservationExcludedFromDirectory(r, deletedSet)) continue;
    // Strictly filter by allowed applicant activity types
    if (!isApplicantReservation(r)) continue;

    const rawName = (r.responsable || '').trim();
    if (!rawName) continue;
    
    // Normalization key: preferential RUT or normalized full name (accents/spaces folded)
    const rutKey = normalizeApplicantRutKey(r.rut);
    const nameKey = normalizeApplicantNameKey(rawName);
    const key = rutKey ? `RUT_${rutKey}` : `NAME_${nameKey}`;

    let entry = map.get(key);
    if (!entry) {
      entry = {
        responsable: rawName,
        rut: r.rut,
        telefonoContacto: r.telefonoContacto,
        emailContacto: r.emailContacto,
        domicilio: r.domicilio,
        reservas: []
      };
      map.set(key, entry);
    } else {
      // Keep best contact info if missing
      if (!entry.rut && r.rut) entry.rut = r.rut;
      if (!entry.telefonoContacto && r.telefonoContacto) entry.telefonoContacto = r.telefonoContacto;
      if (!entry.emailContacto && r.emailContacto) entry.emailContacto = r.emailContacto;
      if (!entry.domicilio && r.domicilio) entry.domicilio = r.domicilio;
    }

    entry.reservas.push(r);
  }

  // Pre-calculate ratings map by normalized applicant name and reservationId for O(1) lookup
  const normalizeApplicantName = (name?: string) =>
    (name || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const ratingsByApplicant = new Map<string, SpaceRating[]>();
  const ratingsByReservationId = new Map<string, SpaceRating[]>();
  for (const rat of ratings) {
    if (rat.reservationId) {
      const byRes = ratingsByReservationId.get(rat.reservationId) || [];
      byRes.push(rat);
      ratingsByReservationId.set(rat.reservationId, byRes);
    }
    const ratName = normalizeApplicantName(rat.responsable);
    if (!ratName) continue;
    const existing = ratingsByApplicant.get(ratName) || [];
    existing.push(rat);
    ratingsByApplicant.set(ratName, existing);
  }

  const summaries: ApplicantSummary[] = [];

  for (const entry of map.values()) {
    const totalReservas = entry.reservas.length;
    let activas = 0;
    let cumplidas = 0;
    let canceladas = 0;
    let totalMinutes = 0;
    let cartasCount = 0;
    let latestDate = '';

    const spaceUsageMap = new Map<string, number>();
    const activityTypesSet = new Set<string>();
    const actCount = {
      prestamos: 0,
      ensayos: 0,
      cumpleanos: 0,
      otros: 0
    };

    for (const r of entry.reservas) {
      if (r.estado === 'cancelada') {
        canceladas++;
      } else if (r.realizada === 'Sí') {
        cumplidas++;
      } else {
        activas++;
      }

      if (r.cartaCompromisoAdjunta) {
        cartasCount++;
      }

      if (r.fecha && (!latestDate || r.fecha > latestDate)) {
        latestDate = r.fecha;
      }

      const sp = r.espacio || 'Desconocido';
      spaceUsageMap.set(sp, (spaceUsageMap.get(sp) || 0) + 1);

      // Track activity category
      const cat = categorizeApplicantActivity(r.tipoActividad, r.tipoPrestamo, r.descripcion);
      if (cat === 'PRÉSTAMO') {
        actCount.prestamos++;
        activityTypesSet.add('PRÉSTAMO');
      } else if (cat === 'ENSAYO') {
        actCount.ensayos++;
        activityTypesSet.add('ENSAYO');
      } else if (cat === 'CUMPLEAÑOS') {
        actCount.cumpleanos++;
        activityTypesSet.add('CUMPLEAÑOS');
      } else if (cat === 'OTROS') {
        actCount.otros++;
        activityTypesSet.add('OTROS');
      }

      totalMinutes += computeReservationDurationMinutes(r);
    }

    // Match ratings in O(1) via pre-indexed reservation IDs and normalized applicant name
    const cleanName = normalizeApplicantName(entry.responsable);
    const matchedRatingsMap = new Map<string, SpaceRating>();
    for (const r of entry.reservas) {
      for (const rat of ratingsByReservationId.get(r.id) || []) {
        matchedRatingsMap.set(rat.id || `${rat.reservationId}_${rat.createdAt}`, rat);
      }
    }
    for (const rat of ratingsByApplicant.get(cleanName) || []) {
      matchedRatingsMap.set(rat.id || `${rat.reservationId}_${rat.createdAt}`, rat);
    }
    const applicantRatings = Array.from(matchedRatingsMap.values());

    let ratingSum = 0;
    let incidentesCount = 0;
    for (const rat of applicantRatings) {
      ratingSum += (rat.puntajeGeneral || 0);
      if (rat.huboDanos || rat.dejoBasura || rat.excedioHorario || (rat.puntajeGeneral && rat.puntajeGeneral <= 2)) {
        incidentesCount++;
      }
    }

    const espaciosSorted = Array.from(spaceUsageMap.entries())
      .map(([espacio, count]) => ({ espacio, count }))
      .sort((a, b) => b.count - a.count);

    summaries.push({
      responsable: entry.responsable,
      rut: entry.rut,
      telefonoContacto: entry.telefonoContacto,
      emailContacto: entry.emailContacto,
      domicilio: entry.domicilio,
      totalReservas,
      reservasActivas: activas,
      reservasCumplidas: cumplidas,
      reservasCanceladas: canceladas,
      totalHorasUsadas: Math.round((totalMinutes / 60) * 10) / 10,
      espaciosMasUsados: espaciosSorted.slice(0, 3),
      promedioCalificacion: applicantRatings.length > 0 ? ratingSum / applicantRatings.length : undefined,
      calificacionesCount: applicantRatings.length,
      incidentesCount,
      cartasAdjuntasCount: cartasCount,
      ultimaActividad: latestDate,
      tiposActividad: Array.from(activityTypesSet),
      actividadesCount: actCount
    });
  }

  // Default sort by most active
  return summaries.sort((a, b) => b.totalReservas - a.totalReservas);
}

// ==========================================
// BIDIRECTIONAL APPLICANT LOOKUP & DIAGNOSTICS (M2 R2)
// ==========================================

export function normalizeApplicantPhoneKey(phone?: string): string {
  if (!phone) return '';
  let digits = String(phone).replace(/\D/g, '');
  if (!digits || digits.length < 8) return '';
  if (digits.startsWith('56') && digits.length >= 10) {
    digits = digits.slice(2);
  }
  if (digits.length === 8) {
    digits = `9${digits}`;
  }
  if (digits.length > 9) {
    digits = digits.slice(-9);
  }
  return digits.length >= 8 ? digits : '';
}

export function normalizeApplicantEmailKey(email?: string): string {
  const clean = (email || '').trim().toLowerCase();
  return clean.includes('@') ? clean : '';
}

function getSantiagoTodayIso(): string {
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

function daysBetweenIsoDates(olderIso: string, newerIso: string): number {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec((olderIso || '').trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec((newerIso || '').trim());
  if (!m1 || !m2) return 0;
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]), 12, 0, 0);
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]), 12, 0, 0);
  return Math.floor((t2 - t1) / 86_400_000);
}

export interface ApplicantProfileVariants {
  names: string[];
  ruts: string[];
  phones: string[];
  emails: string[];
  domicilios: string[];
}

export interface ApplicantProfileRecord {
  profileKey: string;
  responsable: string;
  rut?: string;
  telefonoContacto?: string;
  emailContacto?: string;
  domicilio?: string;
  lastActivityDate: string;
  reservationCount: number;
  variants: ApplicantProfileVariants;
}

export interface ApplicantLookupIndex {
  profiles: ApplicantProfileRecord[];
  byRut: Map<string, ApplicantProfileRecord[]>;
  byEmail: Map<string, ApplicantProfileRecord[]>;
  byPhone: Map<string, ApplicantProfileRecord[]>;
  byName: Map<string, ApplicantProfileRecord[]>;
}

export type ApplicantDiagnosticSeverity = 'contradictory' | 'outdated' | 'incomplete';

export interface ApplicantDiagnosticIssue {
  code:
    | 'CROSS_IDENTITY_CONFLICT'
    | 'FIELD_CONTRADICTION'
    | 'HISTORICAL_CONFLICTING_VARIANTS'
    | 'STALE_APPLICANT_RECORD'
    | 'INCOMPLETE_APPLICANT_CONTACT';
  severity: ApplicantDiagnosticSeverity;
  field?: 'responsable' | 'rut' | 'telefonoContacto' | 'emailContacto' | 'domicilio';
  message: string;
  currentValue?: string;
  historicalValue?: string;
  alternativeValues?: string[];
}

export interface ApplicantLookupMatch {
  profile: ApplicantProfileRecord;
  matchedBy: 'rut' | 'email' | 'phone' | 'name';
  ambiguousMatches: number;
  hasContradictions: boolean;
  isOutdated: boolean;
  isIncomplete: boolean;
  daysSinceLastActivity: number;
  issues: ApplicantDiagnosticIssue[];
  suggestedFill: {
    responsable?: string;
    rut?: string;
    telefonoContacto?: string;
    emailContacto?: string;
    domicilio?: string;
  };
}

function pushUniqueVariant(
  list: string[],
  rawValue: string | undefined,
  normalizer: (val?: string) => string
): void {
  const trimmed = (rawValue || '').trim();
  if (!trimmed) return;
  const norm = normalizer(trimmed);
  if (!norm) return;
  if (!list.some((existing) => normalizer(existing) === norm)) {
    list.push(trimmed);
  }
}

function pushToIndexMap(
  map: Map<string, ApplicantProfileRecord[]>,
  key: string,
  profile: ApplicantProfileRecord
): void {
  if (!key) return;
  const list = map.get(key) || [];
  if (!list.includes(profile)) {
    list.push(profile);
    map.set(key, list);
  }
}

export function buildApplicantLookupIndex(
  reservations: readonly Reservation[]
): ApplicantLookupIndex {
  const deletedSet = getReadonlyDeletedIds();
  const uniqueReservations = deduplicateReservationsById(reservations)
    .filter((r) => !isReservationExcludedFromDirectory(r, deletedSet))
    .sort((a, b) => {
      const dateCmp = (b.fecha || '').localeCompare(a.fecha || '');
      if (dateCmp !== 0) return dateCmp;
      const bStamp = b.updatedAt || b.createdAt || '';
      const aStamp = a.updatedAt || a.createdAt || '';
      return bStamp.localeCompare(aStamp);
    });

  const profileMap = new Map<string, ApplicantProfileRecord>();
  const nameToNoRutKey = new Map<string, string>();

  for (const r of uniqueReservations) {
    const rawName = (r.responsable || '').trim();
    const nameKey = normalizeApplicantNameKey(rawName);
    const rutKey = normalizeApplicantRutKey(r.rut);
    const emailKey = normalizeApplicantEmailKey(r.emailContacto);
    const phoneKey = normalizeApplicantPhoneKey(r.telefonoContacto);

    if (!nameKey && !rutKey && !emailKey && !phoneKey) continue;

    let profileKey = '';
    if (rutKey) {
      profileKey = `RUT_${rutKey}`;
      const existingNoRutKey = nameKey ? nameToNoRutKey.get(nameKey) : undefined;
      if (existingNoRutKey && !profileMap.has(profileKey)) {
        const existingNoRut = profileMap.get(existingNoRutKey);
        if (existingNoRut && !normalizeApplicantRutKey(existingNoRut.rut)) {
          profileMap.delete(existingNoRutKey);
          nameToNoRutKey.delete(nameKey);
          existingNoRut.profileKey = profileKey;
          existingNoRut.rut = r.rut?.trim() || existingNoRut.rut;
          profileMap.set(profileKey, existingNoRut);
        }
      }
    } else if (nameKey) {
      const existingByName = Array.from(profileMap.values()).find(
        (p) => normalizeApplicantNameKey(p.responsable) === nameKey
      );
      profileKey = existingByName ? existingByName.profileKey : `NAME_${nameKey}`;
      if (!existingByName) {
        nameToNoRutKey.set(nameKey, profileKey);
      }
    } else if (emailKey) {
      profileKey = `EMAIL_${emailKey}`;
    } else {
      profileKey = `PHONE_${phoneKey}`;
    }

    let profile = profileMap.get(profileKey);
    if (!profile) {
      profile = {
        profileKey,
        responsable: rawName || r.emailContacto?.trim() || r.telefonoContacto?.trim() || r.rut?.trim() || '',
        rut: r.rut?.trim() || undefined,
        telefonoContacto: r.telefonoContacto?.trim() || undefined,
        emailContacto: r.emailContacto?.trim() || undefined,
        domicilio: r.domicilio?.trim() || undefined,
        lastActivityDate: r.fecha || '',
        reservationCount: 0,
        variants: {
          names: [],
          ruts: [],
          phones: [],
          emails: [],
          domicilios: [],
        },
      };
      profileMap.set(profileKey, profile);
    }

    profile.reservationCount += 1;
    if (r.fecha && (!profile.lastActivityDate || r.fecha > profile.lastActivityDate)) {
      profile.lastActivityDate = r.fecha;
    }

    if (!profile.responsable && rawName) profile.responsable = rawName;
    if (!profile.rut && r.rut?.trim()) profile.rut = r.rut.trim();
    if (!profile.telefonoContacto && r.telefonoContacto?.trim()) {
      profile.telefonoContacto = r.telefonoContacto.trim();
    }
    if (!profile.emailContacto && r.emailContacto?.trim()) {
      profile.emailContacto = r.emailContacto.trim();
    }
    if (!profile.domicilio && r.domicilio?.trim()) {
      profile.domicilio = r.domicilio.trim();
    }

    pushUniqueVariant(profile.variants.names, rawName, normalizeApplicantNameKey);
    pushUniqueVariant(profile.variants.ruts, r.rut, normalizeApplicantRutKey);
    pushUniqueVariant(profile.variants.phones, r.telefonoContacto, normalizeApplicantPhoneKey);
    pushUniqueVariant(profile.variants.emails, r.emailContacto, normalizeApplicantEmailKey);
    pushUniqueVariant(profile.variants.domicilios, r.domicilio, normalizeApplicantNameKey);
  }

  const profiles = Array.from(profileMap.values());
  const byRut = new Map<string, ApplicantProfileRecord[]>();
  const byEmail = new Map<string, ApplicantProfileRecord[]>();
  const byPhone = new Map<string, ApplicantProfileRecord[]>();
  const byName = new Map<string, ApplicantProfileRecord[]>();

  for (const profile of profiles) {
    for (const v of profile.variants.ruts) pushToIndexMap(byRut, normalizeApplicantRutKey(v), profile);
    for (const v of profile.variants.emails) pushToIndexMap(byEmail, normalizeApplicantEmailKey(v), profile);
    for (const v of profile.variants.phones) pushToIndexMap(byPhone, normalizeApplicantPhoneKey(v), profile);
    for (const v of profile.variants.names) pushToIndexMap(byName, normalizeApplicantNameKey(v), profile);
  }

  return { profiles, byRut, byEmail, byPhone, byName };
}

export function lookupApplicantWithDiagnostics(
  input: {
    responsable?: string;
    rut?: string;
    telefonoContacto?: string;
    emailContacto?: string;
    domicilio?: string;
  },
  index: ApplicantLookupIndex,
  options: { referenceDate?: string; staleDays?: number } = {}
): ApplicantLookupMatch | null {
  const rutKey = normalizeApplicantRutKey(input.rut);
  const emailKey = normalizeApplicantEmailKey(input.emailContacto);
  const phoneKey = normalizeApplicantPhoneKey(input.telefonoContacto);
  const nameKey = normalizeApplicantNameKey(input.responsable);

  if (!rutKey && !emailKey && !phoneKey && !nameKey) return null;

  const rutMatches = rutKey ? index.byRut.get(rutKey) || [] : [];
  const emailMatches = emailKey ? index.byEmail.get(emailKey) || [] : [];
  const phoneMatches = phoneKey ? index.byPhone.get(phoneKey) || [] : [];
  const nameMatches = nameKey ? index.byName.get(nameKey) || [] : [];

  let matchedBy: 'rut' | 'email' | 'phone' | 'name' | null = null;
  let candidates: ApplicantProfileRecord[] = [];

  if (rutMatches.length > 0) {
    matchedBy = 'rut';
    candidates = rutMatches;
  } else if (emailMatches.length > 0) {
    matchedBy = 'email';
    candidates = emailMatches;
  } else if (phoneMatches.length > 0) {
    matchedBy = 'phone';
    candidates = phoneMatches;
  } else if (nameMatches.length > 0) {
    matchedBy = 'name';
    candidates = nameMatches;
  }

  if (!matchedBy || candidates.length === 0) return null;

  const profile = candidates[0];
  const issues: ApplicantDiagnosticIssue[] = [];

  // Cross-identity guard: check if another entered field uniquely points to a different profile
  const crossCheckSets: Array<{ label: string; field: ApplicantDiagnosticIssue['field']; list: ApplicantProfileRecord[] }> = [
    { label: 'nombre', field: 'responsable', list: nameMatches },
    { label: 'RUT', field: 'rut', list: rutMatches },
    { label: 'correo', field: 'emailContacto', list: emailMatches },
    { label: 'teléfono', field: 'telefonoContacto', list: phoneMatches },
  ];

  let hasCrossIdentityConflict = false;
  for (const check of crossCheckSets) {
    if (check.list.length > 0 && !check.list.includes(profile)) {
      hasCrossIdentityConflict = true;
      issues.push({
        code: 'CROSS_IDENTITY_CONFLICT',
        severity: 'contradictory',
        field: check.field,
        message: `El ${check.label} ingresado corresponde a otro solicitante registrado (${check.list[0].responsable}) distinto de ${profile.responsable}. Revisa antes de usar datos previos.`,
        currentValue:
          check.field === 'responsable'
            ? input.responsable
            : check.field === 'rut'
            ? input.rut
            : check.field === 'emailContacto'
            ? input.emailContacto
            : input.telefonoContacto,
        historicalValue: profile.responsable,
      });
    }
  }

  const checkFieldContradiction = (
    field: 'responsable' | 'rut' | 'telefonoContacto' | 'emailContacto' | 'domicilio',
    label: string,
    currentRaw: string | undefined,
    historicalVariants: string[],
    normalizer: (v?: string) => string
  ) => {
    const currentNorm = normalizer(currentRaw);
    if (historicalVariants.length > 1) {
      issues.push({
        code: 'HISTORICAL_CONFLICTING_VARIANTS',
        severity: 'contradictory',
        field,
        message: `El historial registra ${historicalVariants.length} valores distintos para ${label}: ${historicalVariants.join(' / ')}.`,
        currentValue: currentRaw?.trim() || undefined,
        historicalValue: historicalVariants[0],
        alternativeValues: historicalVariants,
      });
    }
    if (currentNorm && historicalVariants.length > 0) {
      const matchesAny = historicalVariants.some((v) => normalizer(v) === currentNorm);
      if (!matchesAny) {
        issues.push({
          code: 'FIELD_CONTRADICTION',
          severity: 'contradictory',
          field,
          message: `El ${label} ingresado ("${currentRaw?.trim()}") difiere del último registrado ("${historicalVariants[0]}").`,
          currentValue: currentRaw?.trim(),
          historicalValue: historicalVariants[0],
          alternativeValues: historicalVariants,
        });
      }
    }
  };

  if (!hasCrossIdentityConflict) {
    checkFieldContradiction('responsable', 'nombre', input.responsable, profile.variants.names, normalizeApplicantNameKey);
    checkFieldContradiction('rut', 'RUT', input.rut, profile.variants.ruts, normalizeApplicantRutKey);
    checkFieldContradiction('telefonoContacto', 'teléfono', input.telefonoContacto, profile.variants.phones, normalizeApplicantPhoneKey);
    checkFieldContradiction('emailContacto', 'correo electrónico', input.emailContacto, profile.variants.emails, normalizeApplicantEmailKey);
    checkFieldContradiction('domicilio', 'domicilio', input.domicilio, profile.variants.domicilios, normalizeApplicantNameKey);
  }

  const staleDays = options.staleDays ?? 180;
  const referenceDate = options.referenceDate || getSantiagoTodayIso();
  const daysSinceLastActivity = profile.lastActivityDate
    ? Math.max(0, daysBetweenIsoDates(profile.lastActivityDate, referenceDate))
    : 0;
  const isOutdated = Boolean(profile.lastActivityDate && daysSinceLastActivity > staleDays);

  if (isOutdated) {
    issues.push({
      code: 'STALE_APPLICANT_RECORD',
      severity: 'outdated',
      message: `Última actividad registrada el ${profile.lastActivityDate} (hace ${daysSinceLastActivity} días, > ${staleDays} días). Confirma si teléfono, correo y domicilio siguen vigentes.`,
      historicalValue: profile.lastActivityDate,
    });
  }

  const effectiveRut = (input.rut || '').trim() || profile.rut || '';
  const effectivePhone = (input.telefonoContacto || '').trim() || profile.telefonoContacto || '';
  const effectiveEmail = (input.emailContacto || '').trim() || profile.emailContacto || '';
  const missingFields: string[] = [];
  if (!effectiveRut) missingFields.push('RUT');
  if (!effectivePhone) missingFields.push('teléfono');
  if (!effectiveEmail) missingFields.push('correo electrónico');

  const isIncomplete = missingFields.length > 0;
  if (isIncomplete) {
    issues.push({
      code: 'INCOMPLETE_APPLICANT_CONTACT',
      severity: 'incomplete',
      message: `Perfil incompleto en historial/formulario: falta ${missingFields.join(', ')}.`,
    });
  }

  const hasContradictions = issues.some((i) => i.severity === 'contradictory');

  // Non-destructive suggestedFill: ONLY fill empty fields with single unambiguous values
  const suggestedFill: ApplicantLookupMatch['suggestedFill'] = {};
  if (!hasCrossIdentityConflict && candidates.length === 1) {
    if (!input.responsable?.trim() && profile.variants.names.length === 1) {
      suggestedFill.responsable = profile.variants.names[0];
    }
    if (!input.rut?.trim() && profile.variants.ruts.length === 1) {
      suggestedFill.rut = profile.variants.ruts[0];
    }
    if (!input.telefonoContacto?.trim() && profile.variants.phones.length === 1) {
      suggestedFill.telefonoContacto = profile.variants.phones[0];
    }
    if (!input.emailContacto?.trim() && profile.variants.emails.length === 1) {
      suggestedFill.emailContacto = profile.variants.emails[0];
    }
    if (!input.domicilio?.trim() && profile.variants.domicilios.length === 1) {
      suggestedFill.domicilio = profile.variants.domicilios[0];
    }
  }

  return {
    profile,
    matchedBy,
    ambiguousMatches: candidates.length,
    hasContradictions,
    isOutdated,
    isIncomplete,
    daysSinceLastActivity,
    issues,
    suggestedFill,
  };
}


