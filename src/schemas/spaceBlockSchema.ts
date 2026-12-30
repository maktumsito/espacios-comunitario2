import { z } from 'zod';
import { DateStringSchema, TimeStringSchema } from './reservationSchema';

export const SpaceBlockSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[^/]+$/),
  espacio: z.string().trim().min(1).max(150),
  fechaInicio: DateStringSchema,
  fechaFin: DateStringSchema,
  horaInicio: TimeStringSchema.or(z.literal('')).optional(),
  horaFin: TimeStringSchema.or(z.literal('24:00')).or(z.literal('')).optional(),
  todoElDia: z.boolean(),
  motivo: z.string().trim().min(1).max(100),
  descripcion: z.string().max(1000).optional(),
  responsableMantenimiento: z.string().max(150).optional(),
  contactoEmpresa: z.string().max(100).optional(),
  bloquearSubEspacios: z.boolean().optional(),
  activo: z.boolean(),
  createdAt: z.string().max(50).optional(),
  createdBy: z.string().max(100).optional(),
  esRecurrente: z.boolean().optional(),
  diasSemana: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  fechaFinRecurrencia: DateStringSchema.or(z.literal('')).optional(),
  serieBloqueoId: z.string().max(128).optional(),
}).superRefine((block, ctx) => {
  if (block.fechaInicio > block.fechaFin) {
    ctx.addIssue({ code: 'custom', path: ['fechaFin'], message: 'La fecha de término no puede ser anterior al inicio.' });
  }
  if (!block.todoElDia && (!block.horaInicio || !block.horaFin || block.horaFin <= block.horaInicio)) {
    ctx.addIssue({ code: 'custom', path: ['horaFin'], message: 'Indica un intervalo de horas válido.' });
  }
  if (block.esRecurrente && block.fechaFinRecurrencia && block.fechaFinRecurrencia < block.fechaInicio) {
    ctx.addIssue({ code: 'custom', path: ['fechaFinRecurrencia'], message: 'El término de la serie no puede ser anterior al inicio.' });
  }
});
