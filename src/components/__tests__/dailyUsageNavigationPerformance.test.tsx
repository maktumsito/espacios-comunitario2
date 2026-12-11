// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DailyUsageView } from '../DailyUsageView';
import { SPACES_LIST } from '../../data/spacesData';
import { buildReservationDateIndex } from '../../utils/reservationIndex';
import type { Reservation } from '../../types';

vi.mock('../../hooks/useTimelineViewport', () => ({
  useTimelineViewport: () => ({ start: 0, end: 2000 }),
  intersectsViewport: (top: number, height: number, start: number, end: number) => top < end && top + height > start,
}));

afterEach(cleanup);

const spaces = ['SALA 2', 'SALA 3'].map((name) => SPACES_LIST.find((s) => s.name === name)!);

const sampleReservations: Reservation[] = [
  {
    id: 'r-day1',
    fecha: '2026-10-15',
    espacio: 'SALA 2',
    horaInicio: '10:00',
    horaFin: '12:00',
    responsable: 'Equipo A',
    tipoActividad: 'Taller',
    descripcion: 'Actividad Día 1',
    actividadRecurrente: 'No',
  },
  {
    id: 'r-overnight',
    fecha: '2026-10-15',
    espacio: 'SALA 3',
    horaInicio: '22:00',
    horaFin: '02:00',
    terminaDiaSiguiente: true,
    responsable: 'Equipo Nocturno',
    tipoActividad: 'Evento',
    descripcion: 'Actividad Nocturna',
    actividadRecurrente: 'No',
  },
  {
    id: 'r-day2',
    fecha: '2026-10-16',
    espacio: 'SALA 2 / SALA 3',
    horaInicio: '14:00',
    horaFin: '16:00',
    responsable: 'Equipo B',
    tipoActividad: 'Taller',
    descripcion: 'Actividad Día 2',
    actividadRecurrente: 'No',
  },
];

it('navigates across days smoothly, preserves scrollTop between days, and recenters on Hoy', () => {
  const onDateChange = vi.fn();
  const dateIndex = buildReservationDateIndex(sampleReservations);

  const { container } = render(
    <DailyUsageView
      reservations={sampleReservations}
      reservationDateIndex={dateIndex}
      spaces={spaces}
      initialDate={new Date(2026, 9, 15, 12, 0, 0)}
      onDateChange={onDateChange}
      conflictReservationIds={new Set()}
      onSelectReservation={vi.fn()}
      onNewReservationWithSlot={vi.fn()}
    />
  );

  expect(container.querySelectorAll('[data-reservation-id="r-day1"]')).toHaveLength(1);

  const scrollContainer = container.querySelector('.overflow-x-auto.overflow-y-auto') as HTMLDivElement;
  expect(scrollContainer).toBeTruthy();

  // Simulate user scrolling to a custom vertical position
  scrollContainer.scrollTop = 420;

  // Navigate to next day
  fireEvent.click(screen.getByRole('button', { name: 'Ir al día siguiente' }));
  expect(onDateChange).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[data-calendar-surface="daily"]')?.getAttribute('data-calendar-date')).toBe('2026-10-16');
  expect(scrollContainer.scrollTop).toBe(420);

  // Day 2 should render compound booking in both constituent rooms + overnight continuation
  expect(container.querySelectorAll('[data-reservation-id="r-day2"]')).toHaveLength(2);
  expect(container.querySelectorAll('[data-reservation-id="r-overnight"]')).toHaveLength(1);

  // Navigate back to previous day
  fireEvent.click(screen.getByRole('button', { name: 'Ir al día anterior' }));
  expect(container.querySelector('[data-calendar-surface="daily"]')?.getAttribute('data-calendar-date')).toBe('2026-10-15');
  expect(scrollContainer.scrollTop).toBe(420);

  // Clicking "Hoy" triggers recentering when applicable
  fireEvent.click(screen.getByRole('button', { name: 'Ir a la fecha de hoy' }));
  expect(onDateChange).toHaveBeenCalledTimes(3);
});
