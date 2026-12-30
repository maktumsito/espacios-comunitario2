import { z } from 'zod';

export const InventoryNameSchema = z.string().trim()
  .transform(value => value.replace(/\s+/g, ' '))
  .pipe(z.string().min(1).max(120));

export const InventoryQuantitySchema = z.number().int().nonnegative();
