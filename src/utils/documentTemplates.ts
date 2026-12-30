import type { Reservation, SpaceInfo } from '../types';
import type { AuthUser } from '../services/authService';
import { SPACES_LIST } from '../data/spacesData';
import { normalizeSpace } from './conflictDetector';
import {
  formatIsoToSlashDatePure,
  formatSantiagoTimestampPure,
  getSantiagoDateTimePartsPure,
} from './reservationMetrics';
import {
  COMMITMENT_LETTER_OATH,
  isRecurringCommitmentReservation,
} from './commitmentLetterClauses';

export type DocumentTemplateId =
  | 'carta_compromiso'
  | 'comprobante_reserva'
  | 'constancia_uso_espacio';

export type DocumentRestrictedClaim =
  | 'institutional_signature'
  | 'authorization_act'
  | 'compliance_declaration';

export interface LegalBackingFields {
  actoAutorizaUso: string;
  normativaUsoAplicable: string;
  fundamentoGratuidad: string;
  delegacionFacultades: string;
  autorizadoPor?: string;
}

export interface LegalBackingValidationResult {
  complete: boolean;
  missingFields: Array<keyof LegalBackingFields>;
  invalidReasons: string[];
  fields: LegalBackingFields;
}

export interface DocumentTemplateDefinition {
  id: DocumentTemplateId;
  nombre: string;
  descripcion: string;
  requiresHumanReview: true;
  requiresLegalBackingForOfficialEmission: boolean;
  restrictedClaims: readonly DocumentRestrictedClaim[];
  requiredFields: readonly string[];
}

export interface DocumentEmissionRequest {
  templateId: DocumentTemplateId;
  reservation: Partial<Reservation>;
  spaces?: readonly SpaceInfo[];
  actor?: Partial<AuthUser> | null;
  humanReviewConfirmed: boolean;
  requestedClaims?: readonly DocumentRestrictedClaim[];
  mode?: 'preview' | 'official';
}

export interface DocumentEmissionGuardResult {
  allowed: boolean;
  effectiveMode: 'preview_draft' | 'official';
  requiresHumanReview: true;
  humanReviewConfirmed: boolean;
  legalBacking: LegalBackingValidationResult;
  missingApplicantFields: string[];
  blockedClaims: DocumentRestrictedClaim[];
  blockingReasons: string[];
  warnings: string[];
}

export interface AutocompletedDocumentContext {
  template: DocumentTemplateDefinition;
  folio: string;
  generatedAtSantiago: string;
  timezone: 'America/Santiago';
  applicant: {
    responsable: string;
    rut: string;
    telefonoContacto: string;
    emailContacto: string;
    domicilio: string;
  };
  activity: {
    espacio: string;
    fecha: string;
    fechaFormateada: string;
    horaInicio: string;
    horaFin: string;
    tipoActividad: string;
    tipoPrestamo: string;
    descripcion: string;
    aforoLabel: string;
    esRecurrente: boolean;
  };
  legalBacking: LegalBackingFields;
  guard: DocumentEmissionGuardResult;
}

export const DOCUMENT_TEMPLATES: Record<DocumentTemplateId, DocumentTemplateDefinition> = {
  carta_compromiso: {
    id: 'carta_compromiso',
    nombre: 'Carta de Compromiso y Condiciones de Uso',
    descripcion:
      'Autorización precaria de uso gratuito de espacio municipal con deberes del solicitante y respaldo administrativo.',
    requiresHumanReview: true,
    requiresLegalBackingForOfficialEmission: true,
    restrictedClaims: ['institutional_signature', 'authorization_act', 'compliance_declaration'],
    requiredFields: ['responsable', 'rut', 'espacio', 'fecha', 'horaInicio', 'horaFin'],
  },
  comprobante_reserva: {
    id: 'comprobante_reserva',
    nombre: 'Comprobante Informativo de Reserva',
    descripcion: 'Resumen operativo verificable de horario, espacio y solicitante sin efectos resolutivos.',
    requiresHumanReview: true,
    requiresLegalBackingForOfficialEmission: false,
    restrictedClaims: ['institutional_signature'],
    requiredFields: ['responsable', 'espacio', 'fecha', 'horaInicio', 'horaFin'],
  },
  constancia_uso_espacio: {
    id: 'constancia_uso_espacio',
    nombre: 'Constancia de Uso Autorizado de Espacio',
    descripcion:
      'Documento administrativo de respaldo para actividades autorizadas con cita normativa explícita.',
    requiresHumanReview: true,
    requiresLegalBackingForOfficialEmission: true,
    restrictedClaims: ['institutional_signature', 'authorization_act', 'compliance_declaration'],
    requiredFields: ['responsable', 'rut', 'espacio', 'fecha', 'horaInicio', 'horaFin'],
  },
};

export const OFFICIAL_DOCUMENT_ISSUER_ROLES: readonly string[] = [
  'Administrador',
  'Coordinador',
  'Recepción',
  'Gestión',
];

const PLACEHOLDER_PATTERN =
  /^(?:_+|-+|\.+|n\/?a|tbd|pendiente|por\s+definir|sin\s+respaldo|sin\s+definir|x+)$/i;

function isSubstantiveBackingValue(raw: unknown, minLen = 4): boolean {
  const val = String(raw || '').trim();
  if (val.length < minLen) return false;
  if (PLACEHOLDER_PATTERN.test(val)) return false;
  if (/^[_\-\s.]+$/.test(val)) return false;
  return true;
}

export function getDocumentTemplateDefinition(templateId: DocumentTemplateId): DocumentTemplateDefinition {
  return DOCUMENT_TEMPLATES[templateId] || DOCUMENT_TEMPLATES.carta_compromiso;
}

export function validateLegalBacking(
  reservation: Partial<Reservation>,
  options?: { requireAuthorizer?: boolean }
): LegalBackingValidationResult {
  const fields: LegalBackingFields = {
    actoAutorizaUso: String(reservation.actoAutorizaUso || '').trim(),
    normativaUsoAplicable: String(reservation.normativaUsoAplicable || '').trim(),
    fundamentoGratuidad: String(reservation.fundamentoGratuidad || '').trim(),
    delegacionFacultades: String(reservation.delegacionFacultades || '').trim(),
    autorizadoPor: String(reservation.autorizadoPor || '').trim(),
  };

  const missingFields: Array<keyof LegalBackingFields> = [];
  const invalidReasons: string[] = [];

  const requiredChecks: Array<{ key: keyof LegalBackingFields; label: string; minLen: number }> = [
    { key: 'actoAutorizaUso', label: 'Acto que autoriza uso', minLen: 4 },
    { key: 'normativaUsoAplicable', label: 'Normativa de uso aplicable', minLen: 4 },
    { key: 'fundamentoGratuidad', label: 'Fundamento de gratuidad', minLen: 4 },
    { key: 'delegacionFacultades', label: 'Delegación de facultades', minLen: 4 },
  ];

  for (const check of requiredChecks) {
    const val = fields[check.key] || '';
    if (!val) {
      missingFields.push(check.key);
      invalidReasons.push(`Falta respaldo legal obligatorio: ${check.label}.`);
    } else if (!isSubstantiveBackingValue(val, check.minLen)) {
      missingFields.push(check.key);
      invalidReasons.push(`${check.label} no puede ser un marcador genérico ni menor a ${check.minLen} caracteres.`);
    }
  }

  if (options?.requireAuthorizer) {
    const authVal = fields.autorizadoPor || '';
    if (!isSubstantiveBackingValue(authVal, 3)) {
      missingFields.push('autorizadoPor');
      invalidReasons.push('Falta identificar a la jefatura o funcionario que autoriza (autorizadoPor).');
    }
  }

  return {
    complete: missingFields.length === 0,
    missingFields,
    invalidReasons,
    fields,
  };
}

function normalizeRole(role?: string): string {
  return (role || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isAuthorizedIssuerActor(actor?: Partial<AuthUser> | null): boolean {
  if (!actor) return false;
  const role = normalizeRole(actor.role);
  if (!role || role === 'sistema' || role === 'system') return false;
  return OFFICIAL_DOCUMENT_ISSUER_ROLES.some((r) => normalizeRole(r) === role);
}

export function evaluateDocumentEmissionGuard(
  request: DocumentEmissionRequest
): DocumentEmissionGuardResult {
  const template = getDocumentTemplateDefinition(request.templateId);
  const res = request.reservation || {};
  const requestedClaims: readonly DocumentRestrictedClaim[] =
    request.requestedClaims && request.requestedClaims.length > 0
      ? request.requestedClaims
      : template.restrictedClaims;

  const requireAuthorizer = requestedClaims.includes('authorization_act');
  const legalBacking = validateLegalBacking(res, { requireAuthorizer });

  const missingApplicantFields: string[] = [];
  for (const field of template.requiredFields) {
    const val = String((res as Record<string, unknown>)[field] ?? '').trim();
    if (!val) missingApplicantFields.push(field);
  }

  const blockingReasons: string[] = [];
  const warnings: string[] = [];

  if (request.mode === 'preview') {
    warnings.push('Modo vista previa/borrador activo: se omiten firmas y declaraciones oficiales.');
  }

  if (request.humanReviewConfirmed !== true) {
    blockingReasons.push(
      'Se requiere revisión y confirmación humana explícita antes de emitir un documento oficial.'
    );
  }

  const estado = String(res.estado || '').trim().toLowerCase();
  if (!res.id) {
    blockingReasons.push('La reserva aún no tiene identificador persistido (solo borrador).');
  }
  if (estado === 'cancelada' || estado === 'rechazada' || estado === 'eliminada' || res.reemplazadaPorReservaId) {
    blockingReasons.push('No se pueden emitir documentos oficiales para reservas canceladas, rechazadas, eliminadas o reemplazadas.');
  }

  if (missingApplicantFields.length > 0) {
    blockingReasons.push(
      `Faltan datos mínimos del solicitante o actividad: ${missingApplicantFields.join(', ')}.`
    );
  }

  const requiresLegalBacking =
    template.requiresLegalBackingForOfficialEmission ||
    requestedClaims.includes('authorization_act') ||
    requestedClaims.includes('compliance_declaration');

  if (requiresLegalBacking && !legalBacking.complete) {
    blockingReasons.push(...legalBacking.invalidReasons);
  }

  if (request.actor !== undefined) {
    if (!isAuthorizedIssuerActor(request.actor)) {
      blockingReasons.push(
        'El usuario/actor no cuenta con rol autorizado para emisión institucional (Administrador, Coordinador, Recepción o Gestión).'
      );
    }
  }

  const canBeOfficial = request.mode !== 'preview' && blockingReasons.length === 0;
  const blockedClaims: DocumentRestrictedClaim[] = canBeOfficial ? [] : [...requestedClaims];

  return {
    allowed: canBeOfficial,
    effectiveMode: canBeOfficial ? 'official' : 'preview_draft',
    requiresHumanReview: true,
    humanReviewConfirmed: request.humanReviewConfirmed === true,
    legalBacking,
    missingApplicantFields,
    blockedClaims,
    blockingReasons,
    warnings,
  };
}

export function formatDocumentFolioPure(id?: string, dateStr?: string): string {
  const santiagoYear = String(getSantiagoDateTimePartsPure().year);
  const year =
    dateStr && /^\d{4}/.test(dateStr.trim()) ? dateStr.trim().slice(0, 4) : santiagoYear;
  const rawId = id || 'NUEVO';
  const clean = rawId.replace(/[^A-Za-z0-9]/g, '').slice(-6).toUpperCase();
  return `CC-${year}-${clean || '001'}`;
}

export function autocompleteDocumentContext(
  reservation: Partial<Reservation>,
  templateId: DocumentTemplateId = 'carta_compromiso',
  spaces: readonly SpaceInfo[] = SPACES_LIST,
  guardOptions?: {
    actor?: Partial<AuthUser> | null;
    humanReviewConfirmed?: boolean;
    requestedClaims?: readonly DocumentRestrictedClaim[];
    mode?: 'preview' | 'official';
  }
): AutocompletedDocumentContext {
  const template = getDocumentTemplateDefinition(templateId);
  const santiagoParts = getSantiagoDateTimePartsPure();
  const fecha = (reservation.fecha || santiagoParts.dateStr).split('T')[0].trim();
  const espacioRaw = (reservation.espacio || '').trim();
  const matchedSpace = spaces.find(
    (s) => normalizeSpace(s.name) === normalizeSpace(espacioRaw)
  );

  let aforoLabel = 'SEGÚN CAPACIDAD';
  if (
    typeof reservation.cantidadParticipantes === 'number' &&
    Number.isFinite(reservation.cantidadParticipantes) &&
    reservation.cantidadParticipantes > 0
  ) {
    const qty = Math.round(reservation.cantidadParticipantes);
    aforoLabel = qty === 1 ? '1 PERSONA' : `${qty} PERSONAS`;
  } else if (matchedSpace?.capacity) {
    aforoLabel = `SEGÚN CAPACIDAD DEL ESPACIO (${matchedSpace.capacity} PERSONAS MÁX)`;
  } else if (espacioRaw) {
    aforoLabel = 'SEGÚN CAPACIDAD DEL ESPACIO';
  }

  const guard = evaluateDocumentEmissionGuard({
    templateId,
    reservation,
    spaces,
    actor: guardOptions?.actor,
    humanReviewConfirmed: Boolean(guardOptions?.humanReviewConfirmed),
    requestedClaims: guardOptions?.requestedClaims,
    mode: guardOptions?.mode ?? 'official',
  });

  // Deterministic autocomplete: strictly from Reservation/SpaceInfo, NEVER inventing legal citations
  return {
    template,
    folio: formatDocumentFolioPure(reservation.id, fecha),
    generatedAtSantiago: formatSantiagoTimestampPure(),
    timezone: 'America/Santiago',
    applicant: {
      responsable: String(reservation.responsable || '').trim().toUpperCase(),
      rut: String(reservation.rut || '').trim().toUpperCase(),
      telefonoContacto: String(reservation.telefonoContacto || '').trim().toUpperCase(),
      emailContacto: String(reservation.emailContacto || '').trim().toUpperCase(),
      domicilio: String(reservation.domicilio || '').trim().toUpperCase(),
    },
    activity: {
      espacio: espacioRaw.toUpperCase(),
      fecha,
      fechaFormateada: formatIsoToSlashDatePure(fecha),
      horaInicio: (reservation.horaInicio || '').trim(),
      horaFin: (reservation.horaFin || '').trim(),
      tipoActividad: String(reservation.tipoActividad || '').trim().toUpperCase(),
      tipoPrestamo: String(reservation.tipoPrestamo || '').trim().toUpperCase(),
      descripcion: String(reservation.descripcion || '').trim().toUpperCase(),
      aforoLabel,
      esRecurrente: isRecurringCommitmentReservation(reservation),
    },
    legalBacking: guard.legalBacking.fields,
    guard,
  };
}

export function renderGuardedDocumentText(context: AutocompletedDocumentContext): string {
  const { template, folio, generatedAtSantiago, applicant, activity, legalBacking, guard } = context;
  const isOfficial = guard.effectiveMode === 'official';

  const statusHeader = isOfficial
    ? `[DOCUMENTO OFICIAL REVISADO — FOLIO ${folio}]`
    : `[BORRADOR — REQUIERE REVISIÓN HUMANA Y RESPALDO LEGAL]`;

  const lines: string[] = [
    template.nombre.toUpperCase(),
    'CENTRO COMUNITARIO DIAGUITAS — MUNICIPALIDAD DE LAS CONDES',
    statusHeader,
    `Folio: ${folio} | Emitido: ${generatedAtSantiago}`,
    '',
    '1. IDENTIFICACIÓN DEL SOLICITANTE / TITULAR RESPONSABLE',
    `Nombre Completo: ${applicant.responsable || '__________________________________________'}`,
    `Cédula / R.U.T.: ${applicant.rut || '______________________'}`,
    `Teléfono Contacto: ${applicant.telefonoContacto || '__________________________________________'}`,
    `Correo Electrónico: ${applicant.emailContacto || '______________________'}`,
    `Domicilio / Dirección: ${applicant.domicilio || '__________________________________________'}`,
    '',
    '2. DETALLES DEL ESPACIO Y HORARIO',
    `Fecha: ${activity.fechaFormateada || activity.fecha} | Horario: ${activity.horaInicio || '--:--'} a ${activity.horaFin || '--:--'} hrs.`,
    `Espacio: ${activity.espacio || 'POR DEFINIR'} | Tipo: ${activity.tipoActividad || 'N/D'}`,
    `Aforo Estimado: ${activity.aforoLabel}`,
    `Propósito / Evento: ${activity.descripcion || 'USO DE ESPACIO COMUNITARIO'}`,
    '',
    '3. RESPALDO ADMINISTRATIVO Y NORMATIVO',
    `Acto que autoriza uso: ${legalBacking.actoAutorizaUso || '[SIN RESPALDO REGISTRADO]'}`,
    `Normativa aplicable: ${legalBacking.normativaUsoAplicable || '[SIN NORMATIVA REGISTRADA]'}`,
    `Fundamento de gratuidad: ${legalBacking.fundamentoGratuidad || '[SIN FUNDAMENTO REGISTRADO]'}`,
    `Delegación de facultades: ${legalBacking.delegacionFacultades || '[SIN DELEGACIÓN REGISTRADA]'}`,
    ...(legalBacking.autorizadoPor ? [`Autorizado por: ${legalBacking.autorizadoPor}`] : []),
    '',
  ];

  if (isOfficial) {
    if (template.id === 'carta_compromiso') {
      lines.push(
        '4. COMPROMISO Y CONDICIONES DE USO',
        'El uso del espacio se otorga como permiso municipal gratuito y esencialmente precario sujeto al cumplimiento de las reglas de la carta y de las instrucciones impartidas por la administración, facultándose la cancelación inmediata del préstamo ante cualquier incumplimiento (Arts. 5° letra c), 36 y 63 letras f), g) e i) Ley N° 18.695; Arts. 2194 y 2195 inc. 1° Código Civil; Art. 61 Ley N° 19.880).',
        ...(activity.esRecurrente
          ? [
              'Reserva recurrente: el Centro Comunitario Diaguitas priorizará el espacio señalado, pero podrá asignar otro espacio disponible o suspender una o más sesiones avisando con al menos 48 horas de anticipación por correo electrónico, teléfono, SMS o WhatsApp registrados (salvo caso fortuito o fuerza mayor, Art. 45 Código Civil).',
            ]
          : []),
        COMMITMENT_LETTER_OATH,
        ''
      );
    } else if (template.id === 'constancia_uso_espacio') {
      lines.push(
        '4. CONSTANCIA',
        'Se deja constancia administrativa del uso autorizado conforme al respaldo normativo indicado precedentemente.',
        ''
      );
    }

    lines.push(
      '__________________________________________________________________________________________',
      'FIRMA DEL SOLICITANTE                        ADMINISTRACIÓN CENTRO COMUNITARIO DIAGUITAS',
      `Nombre: ${applicant.responsable || '____________________________________'}`,
      `RUT: ${applicant.rut || '____________________________________'}`,
      'Firma y Timbre de Autorización'
    );
  } else {
    lines.push(
      '------------------------------------------------------------------------------------------',
      'ESTADO: BORRADOR SIN VALIDEZ OFICIAL',
      'Pendiente de revisión humana y respaldo legal administrativo (sin firma institucional ni declaración oficial).',
      ...(guard.blockingReasons.length > 0
        ? ['Requisitos pendientes:', ...guard.blockingReasons.map((r) => ` - ${r}`)]
        : [])
    );
  }

  return lines.join('\n');
}
export function renderDocumentTemplatePreview(id: 'CARTA_COMPROMISO' | 'AVISO_OPERATIVO', reservation: Partial<Reservation>) {
  const content = id === 'CARTA_COMPROMISO'
    ? renderGuardedDocumentText(autocompleteDocumentContext(reservation, 'carta_compromiso', undefined, { mode: 'preview' }))
    : ['Aviso operativo (borrador)', reservation.descripcion, reservation.espacio, reservation.fecha,
        [reservation.horaInicio, reservation.horaFin].filter(Boolean).join(' – ')].filter(Boolean).join('\n');
  return { content, body: content, requiresHumanReview: true, hasInstitutionalSignature: false };
}
