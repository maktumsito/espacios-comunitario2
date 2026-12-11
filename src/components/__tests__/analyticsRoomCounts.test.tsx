// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsView } from '../AnalyticsView';
import { SPACES_LIST } from '../../data/spacesData';
import type { Reservation } from '../../types';

vi.mock('../D3AnalyticsCharts', () => ({
  D3SpaceBarChart: () => null,
  D3ActivityDonutChart: () => null,
  D3HourlyOccupancyChart: () => null,
}));

afterEach(cleanup);

it('attributes shared bookings and distinguishes catalog names that differ only by accents', () => {
  const names = ['SALÓN NORTE', 'SALON NORTE', 'BÓVEDA', 'SALA 2'];
  const spaces = names.map((name, index) => ({ ...SPACES_LIST[0], name, id: String(index) }));
  const reservations: Reservation[] = ['Salón Norte / sala2', 'Boveda'].map((espacio, i) => ({
    id: String(i), fecha: '2026-11-19', horaInicio: '10:00', horaFin: '11:00',
    descripcion: 'Taller', responsable: 'Docente', tipoActividad: 'Taller',
    espacio, cantidadParticipantes: 4, actividadRecurrente: 'No', estado: 'activa',
  }));
  render(<AnalyticsView reservations={reservations} spaces={spaces} />);
  fireEvent.click(screen.getByRole('button', { name: 'Lista y tabla' }));
  const listCard = screen.getByRole('heading', { name: 'Uso y Demanda por Espacio' }).closest('.rounded-2xl') as HTMLElement;
  for (const room of names) {
    const row = within(listCard).getByText(room, { exact: true }).parentElement?.parentElement;
    expect(row?.textContent).toContain(room === 'SALON NORTE' ? '0 reservas (0.0%) · 0 personas' : '1 reservas (50.0%) · 4 personas');
  }
});

it('renders the non-D3 hourly occupancy table in list mode and updates mode pressed states immediately', () => {
  const reservations: Reservation[] = [
    {
      id: 'h1', fecha: '2026-11-19', horaInicio: '09:00', horaFin: '11:00',
      descripcion: 'Taller mañana', responsable: 'Docente', tipoActividad: 'Taller',
      espacio: 'SALA 2', cantidadParticipantes: 8, actividadRecurrente: 'No', estado: 'activa',
    },
  ];
  render(<AnalyticsView reservations={reservations} spaces={[SPACES_LIST[0]]} />);
  const d3Btn = screen.getByRole('button', { name: 'Gráficos' });
  const listBtn = screen.getByRole('button', { name: 'Lista y tabla' });
  expect(d3Btn.getAttribute('aria-pressed')).toBe('true');
  expect(listBtn.getAttribute('aria-pressed')).toBe('false');

  fireEvent.click(listBtn);
  expect(listBtn.getAttribute('aria-pressed')).toBe('true');
  expect(d3Btn.getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByText('Actualizando vista del informe…')).toBeNull();
  const table = screen.getByRole('table', { name: 'Cantidad de reservas por hora' });
  expect(within(table).getAllByRole('row')).toHaveLength(16);
  expect(within(table).getByRole('row', { name: '09:00 1' })).toBeTruthy();
  expect(within(table).getByRole('row', { name: '10:00 1' })).toBeTruthy();
  expect(within(table).getByRole('row', { name: '11:00 0' })).toBeTruthy();
});
