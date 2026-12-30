import { z } from 'zod';

const score = z.number().min(1).max(5).optional();
const id = z.string().trim().regex(/^[\w-]{1,128}$/);

export const SpaceRatingInputSchema = z.object({
  id: id.optional(),
  reservaId: id.optional(),
  reservationId: id.optional(),
  puntaje: score,
  puntajeGeneral: score,
  limpieza: score,
  puntualidad: score,
  cuidadoInstalaciones: score,
  comportamiento: score,
  telefonoContacto: z.string().max(50).optional(),
  emailContacto: z.string().max(150).optional(),
  auxiliarName: z.string().max(150).optional(),
  esCumpleanos: z.boolean().optional(),
  huboDanos: z.boolean().optional(),
  dejoBasura: z.boolean().optional(),
  excedioHorario: z.boolean().optional(),
  minutosExceso: z.number().int().min(0).max(1440).optional(),
  detalleDanos: z.string().max(1000).optional(),
  observaciones: z.string().max(2000).optional(),
}).refine(value => !value.reservaId || !value.reservationId || value.reservaId === value.reservationId, {
  path: ['reservationId'],
  message: 'Los identificadores de reserva no coinciden.',
});
