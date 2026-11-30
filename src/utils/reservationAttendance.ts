import type { Reservation } from '../types';

/** Legacy "No" also marks new reservations, so only a check-in confirms a no-show. */
export function getAttendanceStatus(reservation: Pick<Reservation, 'realizada' | 'checkInRegistro'>): NonNullable<Reservation['checkInRegistro']>['estado'] {
  const recorded = reservation.realizada || reservation.checkInRegistro?.estado;
  if (recorded === 'Sí') return 'Sí';
  if (recorded === 'No' && reservation.checkInRegistro?.estado === 'No') return 'No';
  return 'Pendiente';
}
