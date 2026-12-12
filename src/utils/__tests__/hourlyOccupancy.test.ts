import { expect, it } from 'vitest';
import { recordDeletedId, unrecordDeletedId } from '../deletedReservationsStore';
import { computeHourlyOccupancy } from '../hourlyOccupancy';

it('consulta las eliminaciones locales en cada cálculo sin modificar la reserva', () => {
  const booking = Object.freeze({ id: 'hourly-test', horaInicio: '08:30', horaFin: '09:00' });
  const reservations = Object.freeze([booking]);
  expect(computeHourlyOccupancy(reservations)[0].count).toBe(1);
  try {
    recordDeletedId(booking.id);
    expect(computeHourlyOccupancy(reservations).every(row => row.count === 0)).toBe(true);
  } finally {
    unrecordDeletedId(booking.id);
  }
  expect(computeHourlyOccupancy(reservations)[0].count).toBe(1);
});
