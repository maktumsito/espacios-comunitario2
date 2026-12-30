import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ReservationCommentsSchema } from '../reservationSchema';
import { SpaceBlockSchema } from '../spaceBlockSchema';
import { SpaceRatingInputSchema } from '../spaceRatingSchema';
import { UserAccountSaveSchema, UserPasswordChangeSchema } from '../userAccountSchema';
import { InventoryNameSchema, InventoryQuantitySchema } from '../inventorySchema';
import { EmailRequestSchema } from '../emailRequestSchema';

describe('server write validation', () => {
  it('keeps the reservation comment limit at 2,000 characters', () => {
    expect(ReservationCommentsSchema.safeParse('a'.repeat(2000)).success).toBe(true);
    expect(ReservationCommentsSchema.safeParse('a'.repeat(2001)).success).toBe(false);
  });

  it('uses the same block description limit as Firestore and checks the date range', () => {
    const rules = readFileSync(new URL('../../../firestore.rules', import.meta.url), 'utf8');
    const limit = Number(rules.match(/isOptStr\(data, 'descripcion', (\d+)\)/)?.[1]);
    expect(limit).toBe(1000);
    const block = {
      id: 'block-1', espacio: 'SALA 2', fechaInicio: '2028-02-29', fechaFin: '2028-03-01',
      todoElDia: true, activo: true, motivo: 'Mantención', descripcion: 'a'.repeat(limit),
    };
    expect(SpaceBlockSchema.safeParse(block).success).toBe(true);
    expect(SpaceBlockSchema.safeParse({ ...block, descripcion: block.descripcion + 'a' }).success).toBe(false);
    expect(SpaceBlockSchema.safeParse({ ...block, fechaFin: '2028-02-28' }).success).toBe(false);
    expect(SpaceBlockSchema.safeParse({ ...block, todoElDia: false, horaInicio: '18:00', horaFin: '17:00' }).success).toBe(false);
  });

  it('rejects malformed rating, account, password, inventory and email inputs', () => {
    expect(SpaceRatingInputSchema.safeParse({ reservationId: 'valid', limpieza: 6 }).success).toBe(false);
    expect(SpaceRatingInputSchema.safeParse({ reservationId: 'valid', reservaId: 'different' }).success).toBe(false);
    expect(UserAccountSaveSchema.safeParse({ user: { username: 'test', name: 'Test', role: 'Coordinador', email: 'x' } }).success).toBe(false);
    expect(UserPasswordChangeSchema.safeParse({ username: 'test', newPassword: 'short' }).success).toBe(false);
    expect(InventoryNameSchema.parse('   Sillas    plegables  ')).toBe('Sillas plegables');
    expect(InventoryQuantitySchema.safeParse(-1).success).toBe(false);
    expect(EmailRequestSchema.safeParse({ to: 'malformado', subject: 'Aviso', bodyText: 'Texto' }).success).toBe(false);
  });
});
