// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { Reservation } from '../../types';
import { AnalyticsView } from '../AnalyticsView';
import { D3HourlyOccupancyChart } from '../D3AnalyticsCharts';

afterEach(cleanup);

function booking(horaInicio: string, horaFin: string, overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: '', fecha: '2026-11-19', horaInicio, horaFin, espacio: 'SALA 2',
    responsable: 'Prueba', tipoActividad: 'Taller', descripcion: 'Prueba',
    cantidadParticipantes: 1, actividadRecurrente: 'No', estado: 'activa', ...overrides,
  };
}

const hours = Array.from({ length: 15 }, (_, i) => i + 8);
const cases: [string, Reservation[], number[]][] = [
  ['sin reservas', [], []],
  ['horarios incompletos', [booking('', '10:00'), booking('09:00', '')], []],
  ['componentes inválidos se convierten a cero', [booking('mal', '09:00'), booking('11:xx', '12:00')], [8, 11]],
  ['horas sin minutos', [booking('9', '11')], [9, 10]],
  ['fin a medianoche', [booking('21:45', '24:00')], [21, 22]],
  ['fuera de los límites', [booking('07:00', '08:00'), booking('23:00', '24:00')], []],
  ['primer y último minuto', [booking('07:59', '08:01'), booking('22:59', '23:01')], [8, 22]],
  ['fin exacto y solapamiento', [booking('08:30', '10:00'), booking('09:00', '10:01')], [8, 9, 9, 10]],
  ['cruce implícito', [booking('21:00', '09:00')], [21, 22]],
  ['cruce explícito', [booking('20:00', '21:00', { terminaDiaSiguiente: true })], [20, 21, 22]],
  ['inicio igual al fin', [booking('10:00', '10:00')], hours.slice(2)],
  ['primer ID con horario gana', [booking('08:00', '09:00', { id: 'a' }), booking('11:00', '12:00', { id: 'a' })], [8]],
  ['un horario vacío no consume el ID', [booking('', '09:00', { id: 'a' }), booking('11:00', '12:00', { id: 'a' })], [11]],
  ['una cancelación sí consume el ID', [
    booking('08:00', '09:00', { id: 'a', estado: 'cancelada' }), booking('11:00', '12:00', { id: 'a' }),
  ], []],
  ['sin ID', [booking('10:00', '11:00', { id: undefined }), booking('10:00', '11:00', { id: undefined })], [10, 10]],
  ['inactivas', ['cancelada', 'rechazada', 'eliminada', 'inactiva'].map(estado => booking('08:00', '23:00', { estado })), []],
];

function readRows() {
  const table = screen.getByRole('table', { name: 'Cantidad de reservas por hora' });
  return Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr'), row =>
    Array.from(row.cells, cell => cell.textContent)
  );
}

it.each(cases)('%s en lista y D3', (_, reservations, occupied) => {
  const expected = hours.map(hour => [
    String(hour).padStart(2, '0') + ':00', String(occupied.filter(h => h === hour).length),
  ]);
  const view = render(<AnalyticsView reservations={reservations} />);
  fireEvent.click(screen.getByRole('button', { name: 'Lista y tabla' }));
  expect(readRows()).toEqual(expected);
  view.unmount();
  render(<D3HourlyOccupancyChart reservations={reservations} showTable />);
  expect(readRows()).toEqual(expected);
});

it('actualiza el gráfico al volver de la lista con otras reservas', async () => {
  const view = render(<AnalyticsView reservations={[booking('08:00', '09:00')]} />);
  const chart = () => screen.findByRole('img', { name: /^Reservas por hora/ });
  const dots = (element: HTMLElement) => element.querySelectorAll('circle.dot');
  const initial = dots(await chart());
  expect(initial).toHaveLength(15);
  const occupiedY = initial[0].getAttribute('cy');
  expect(occupiedY).not.toBe(initial[14].getAttribute('cy'));
  fireEvent.click(screen.getByRole('button', { name: 'Lista y tabla' }));
  view.rerender(<AnalyticsView reservations={[booking('22:00', '23:00')]} />);
  expect(readRows()[14]).toEqual(['22:00', '1']);
  fireEvent.click(screen.getByRole('button', { name: 'Gráficos' }));
  expect(dots(await chart())[14].getAttribute('cy')).toBe(occupiedY);
});
