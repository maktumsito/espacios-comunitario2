import { z } from 'zod';
import { validateRut, validateEmail, validatePhone, validateTimeRange } from '../utils/validationUtils';
import { validatePersonName } from '../utils/dataNormalization';
import { ALLOWED_ATTACHMENT_MIME_TYPES, isSafeAttachmentDataUrl } from '../utils/attachmentSecurity';

export const MIN_OPERATIONAL_YEAR = 2000;
export const MAX_OPERATIONAL_YEAR = 2100;

/**
 * Zod schema for Chilean RUT validation (Módulo 11)
 */
export const RutSchema = z
  .string()
  .optional()
  .or(z.literal(''))
  .refine(
    (val) => {
      if (!val || val.trim() === '') return true;
      const res = validateRut(val, true);
      return res.isValid;
    },
    {
      message: 'R.U.T. inválido: no cumple con el algoritmo Módulo 11 chileno.'
    }
  );

/**
 * Zod schema for Email validation
 */
export const EmailSchema = z
  .string()
  .max(254, 'El correo electrónico no puede exceder 254 caracteres.')
  .optional()
  .or(z.literal(''))
  .refine(
    (val) => {
      if (!val || val.trim() === '') return true;
      const res = validateEmail(val, true);
      return res.isValid;
    },
    {
      message: 'Correo electrónico con formato inválido (ej: nombre@dominio.cl).'
    }
  );

/**
 * Zod schema for Chilean Phone validation (+56 9 XXXX XXXX or similar)
 */
export const PhoneSchema = z
  .string()
  .max(40, 'El número telefónico excede la longitud máxima permitida.')
  .optional()
  .or(z.literal(''))
  .refine(
    (val) => {
      if (!val || val.trim() === '') return true;
      const res = validatePhone(val, true);
      return res.isValid;
    },
    {
      message: 'Teléfono inválido: debe contener 8 o 9 dígitos numéricos chilenos.'
    }
  );

/**
 * Zod schema for single date format (YYYY-MM-DD) within operational bounds (2000..2100)
 */
// Native Zod calendar regex avoids allocating Dates or custom refinement contexts
// per row, while preserving Gregorian leap-year and century checks.
const calendarDateRegex = new RegExp(`^(?!0000)${z.regexes.date.source.slice(1)}`);
export const DateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Formato de fecha inválido (debe ser AAAA-MM-DD).' })
  .regex(calendarDateRegex, { message: 'La fecha indicada no existe.' });

/**
 * Zod schema for time string (HH:mm)
 */
export const TimeStringSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Formato de hora inválido (debe ser HH:mm).' });

export const ReservationCommentsSchema = z.string().max(
  2000, 'Los comentarios exceden el máximo de 2000 caracteres.',
);

export const ALLOWED_RESERVATION_STATUSES = ['activa', 'cancelada', 'rechazada', 'eliminada'] as const;

export const CommitmentLetterAttachmentSchema = z.object({
  name: z.string().min(1).max(200).refine(v => !/[\u0000-\u001f\u007f/\\]/.test(v), 'Nombre de adjunto no válido.'),
  type: z.enum(ALLOWED_ATTACHMENT_MIME_TYPES),
  size: z.number().int().min(0).max(5 * 1024 * 1024),
  dataUrl: z.string().refine(v => v === '' || isSafeAttachmentDataUrl(v), 'El archivo adjunto debe ser PDF, JPG, PNG o WEBP válido.'),
  storagePath: z.string().regex(/^commitment_letters\/[\w.-]+\/[\w.-]+$/).max(300).optional(),
  uploadedAt: z.string().max(64),
  uploadedBy: z.string().max(200).optional(),
  notes: z.string().max(1000).optional(),
}).strip();

/**
 * Full Reservation Schema with cross-field validations
 */
export const ReservationSchema = z
  .object({
    id: z.string().min(1, 'El ID de la reserva es obligatorio.').max(128).regex(/^[^/]+$/, 'ID de reserva inválido.'),
    fecha: DateStringSchema,
    horaInicio: TimeStringSchema,
    horaFin: TimeStringSchema.or(z.literal('24:00')),
    espacio: z.string().trim().min(1, 'El espacio o sala es obligatorio.').max(150),
    responsable: z
      .string()
      .trim()
      .min(2, 'El nombre del solicitante o responsable debe tener al menos 2 caracteres.')
      .max(200)
      .refine((val) => validatePersonName(val).isValid, {
        message: 'El nombre del solicitante o responsable no contiene caracteres válidos.'
      }),
    tipoActividad: z.string().trim().min(1, 'El tipo de actividad es obligatorio.').max(100),
    cantidadTortas: z.number().int().min(0).max(500).optional(),
    descripcion: z.string().trim().min(1, 'La descripción o nombre de la actividad es obligatorio.').max(2000),
    actividadRecurrente: z.string().max(50).default('No'),
    rut: RutSchema,
    emailContacto: EmailSchema,
    telefonoContacto: PhoneSchema,
    cantidadParticipantes: z.number().int('La cantidad de participantes debe ser un número entero.').min(0).max(10000).optional(),
    realizada: z.string().max(50).optional(),
    checkInRegistro: z.object({
      registradoPor: z.string().max(200),
      fechaHora: z.string().max(64),
      estado: z.enum(['Sí', 'No', 'Pendiente']),
      participantesReales: z.number().int().min(0).optional(),
      notas: z.string().max(2000).optional(),
    }).strip().optional(),
    terminaDiaSiguiente: z.boolean().optional(),
    horarioExtendidoAutorizado: z.boolean().optional(),
    feriadoAutorizado: z.boolean().optional(),
    mediaJornadaAutorizada: z.boolean().optional(),
    estado: z.enum(ALLOWED_RESERVATION_STATUSES, {
      message: 'Estado de reserva inválido. Debe ser activa, cancelada, rechazada o eliminada.'
    }).default('activa'),
    comentarios: ReservationCommentsSchema.optional(),
    editadoPor: z.string().max(200).optional(),
    fechaEdicion: z.string().max(64).optional(),
    importante: z.string().max(50).optional(),
    informeSemanal: z.string().max(2000).optional(),
    googleEventId: z.string().max(200).optional(),
    requiereCartaCompromiso: z.boolean().optional(),
    descargarCartaAlCrear: z.boolean().optional(),
    cartaCompromisoDescargada: z.boolean().optional(),
    cartaCompromisoAdjunta: CommitmentLetterAttachmentSchema.optional(),
    montaje: z.object({
      tipo: z.enum(['auditorio', 'aula', 'u', 'circulo', 'mesas', 'despejado']),
      instrucciones: z.string().max(2000),
    }).strip().optional(),
    equipamientoSolicitado: z.array(z.object({
      equipmentId: z.string().min(1).max(200),
      equipmentName: z.string().max(200),
      quantity: z.number().int().positive().max(1000),
      notes: z.string().max(500).optional(),
    }).strip()).max(100).optional(),
    serieRecurrente: z.string().max(150).optional(),
    recurrenteId: z.string().max(150).optional(),
    indiceEnSerie: z.number().int().positive().optional(),
    totalEnSerie: z.number().int().positive().optional(),
    tipoRecurrencia: z.string().max(64).optional(),
    diasSemana: z.string().max(200).optional(),
    fechaInicioRecurrencia: DateStringSchema.optional().or(z.literal('')),
    fechaFinRecurrencia: DateStringSchema.optional().or(z.literal('')),
    reemplazaReservaId: z.string().min(1).max(128).optional(),
    reemplazadaPorReservaId: z.string().min(1).max(128).optional(),
    motivoReemplazo: z.string().max(2000).optional(),
    diasAvisoReemplazo: z.number().int().min(1).max(30).optional(),
    tipoPrestamo: z.string().max(120).optional(),
    unidadMunicipal: z.string().max(200).optional(),
    domicilio: z.string().max(300, 'El domicilio excede el máximo de 300 caracteres.').optional(),
    claveAutorizacion: z.string().max(200).optional(),
    claveAutorizacionFeriado: z.string().max(200).optional(),
    autorizadoPor: z.string().max(200).optional(),
    actoAutorizaUso: z.string().max(500).optional(),
    normativaUsoAplicable: z.string().max(500).optional(),
    fundamentoGratuidad: z.string().max(1000).optional(),
    delegacionFacultades: z.string().max(500).optional(),
    solicitudEliminacion: z.object({
      solicitadoPor: z.string().max(200),
      solicitadoPorNombre: z.string().max(200).optional(),
      solicitadoPorRol: z.string().max(100).optional(),
      fechaSolicitud: z.string().max(64),
      motivo: z.string().max(2000).optional(),
      esSerie: z.boolean().optional(),
      alcance: z.enum(['single', 'future', 'series']).optional(),
      fechaDesde: z.string().max(32).optional(),
      seleccion: z.array(z.object({ id: z.string().max(128), version: z.number().int() }).strip()).max(500).optional(),
      serieId: z.string().max(200).optional(),
      aprobada: z.boolean().optional(),
    }).strip().optional(),
    createdAt: z.string().max(64).optional(),
    updatedAt: z.string().max(64).optional(),
    createdBy: z.string().max(200).optional(),
    version: z.number().int().min(0).optional(),
    restoredStateVersion: z.number().int().min(0).optional(),
    lastOperationId: z.string().max(200).optional(),
  })
  .strip()
  .superRefine((data, ctx) => {
    const year = Number((data.fecha || '').slice(0, 4));
    if (year < MIN_OPERATIONAL_YEAR || year > MAX_OPERATIONAL_YEAR) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `El año debe estar comprendido entre ${MIN_OPERATIONAL_YEAR} y ${MAX_OPERATIONAL_YEAR}.`,
        path: ['fecha'],
      });
    }
    const timeRes = validateTimeRange(data.horaInicio, data.horaFin, Boolean(data.terminaDiaSiguiente));
    if (!timeRes.isValid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: timeRes.error || 'El rango horario no es válido: la hora de término debe ser posterior a la hora de inicio.',
        path: ['horaFin'],
      });
    }
    if (
      data.fechaInicioRecurrencia &&
      data.fechaFinRecurrencia &&
      data.fechaFinRecurrencia < data.fechaInicioRecurrencia
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'La fecha de término de la recurrencia no puede ser anterior a la fecha de inicio.',
        path: ['fechaFinRecurrencia'],
      });
    }
    if (
      typeof data.indiceEnSerie === 'number' &&
      typeof data.totalEnSerie === 'number' &&
      data.indiceEnSerie > data.totalEnSerie
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'El índice de la sesión en la serie no puede superar el total de sesiones.',
        path: ['indiceEnSerie'],
      });
    }
  });

export type ValidatedReservation = z.infer<typeof ReservationSchema>;

/**
 * Helper to validate an individual reservation and return user-friendly errors
 */
export function validateReservationWithZod(data: unknown): {
  success: boolean;
  data?: ValidatedReservation;
  errors?: Record<string, string>;
  firstError?: string;
} {
  const result = ReservationSchema.safeParse(data);
  if (result.success) {
    return { success: true, data: result.data };
  }

  const errors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const field = issue.path.join('.') || 'general';
    if (!errors[field]) {
      errors[field] = issue.message;
    }
  }

  const firstError = result.error.issues[0]?.message || 'Datos de reserva no válidos.';
  return { success: false, errors, firstError };
}
