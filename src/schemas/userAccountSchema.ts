import { z } from 'zod';

const username = z.string().trim().min(1).max(150).toLowerCase();
const password = z.string().trim().min(8).max(256);

export const UserAccountSaveSchema = z.object({
  originalUsername: username.or(z.literal('')).optional(),
  user: z.looseObject({
    username,
    name: z.string().trim().min(1).max(200),
    role: z.enum(['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Auxiliar', 'Técnico']),
    email: z.string().max(200).refine(value => !value.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())).optional(),
    phone: z.string().max(40).optional(),
    initials: z.string().max(8).optional(),
    avatarColor: z.string().max(50).regex(/^[a-z0-9-]+$/i).optional(),
    isCustom: z.boolean().optional(),
  }),
  password: password.or(z.literal('')).optional(),
});

export const UserPasswordChangeSchema = z.object({
  username,
  currentPassword: z.string().max(256).optional(),
  newPassword: password,
  override: z.boolean().optional(),
});
