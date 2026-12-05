// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { Reservation } from '../../types';
import { SpaceAvailabilityTimeline } from '../SpaceAvailabilityTimeline';

afterEach(cleanup);

it.each([
  { date: '2026-12-09', start: '01:00', end: '02:30', overnight: false, occupied: '2026-12-08', occupiedStart: '21:00', occupiedEnd: '02:00', occupiedOvernight: true },
  { date: '2026-12-09', start: '22:30', end: '02:00', overnight: true, occupied: '2026-12-10', occupiedStart: '01:00', occupiedEnd: '03:00', occupiedOvernight: false },
])('marks overnight conflicts across the selected date boundary', input => {
  const reserved = {
    id: 'overnight', fecha: input.occupied, estado: 'activa', espacio: 'SALA 2',
    horaInicio: input.occupiedStart, horaFin: input.occupiedEnd, terminaDiaSiguiente: input.occupiedOvernight,
    tipoActividad: 'Taller', descripcion: 'Taller', responsable: 'Responsable',
  } as Reservation;
  render(<SpaceAvailabilityTimeline
    space="SALA 2"
    date={input.date}
    allReservations={[reserved]}
    currentStartTime={input.start}
    currentEndTime={input.end}
    terminaDiaSiguiente={input.overnight}
  />);
  expect(screen.getByText(/Topamiento con/)).toBeTruthy();
  expect(screen.queryByText(/Horario Disponible/)).toBeNull();
});
