import { z } from 'zod';

const address = z.string().trim().max(254).regex(/^[^\s@\0]+@[^\s@\0]+\.[^\s@\0]{2,}$/);

export const EmailRequestSchema = z.looseObject({
  to: z.union([address, z.array(address).min(1).max(25)]),
  subject: z.string().min(1),
  bodyText: z.string().min(1),
  html: z.string().optional(),
  purpose: z.string().optional(),
});
