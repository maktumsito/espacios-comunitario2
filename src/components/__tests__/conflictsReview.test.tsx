// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Reservation } from '../../types';
import { ConflictsView } from '../ConflictsView';

afterEach(cleanup);

it('links to confirmed overlaps and lets a reader open a reservation without edit controls', () => {
  const original: Reservation = {
    id: 'qa-a', fecha: '2027-05-12', horaInicio: '10:00', horaFin: '11:00',
    espacio: 'SALA 2', responsable: 'Grupo de prueba A', descripcion: 'Taller A',
    tipoActividad: 'TALLER CCD', actividadRecurrente: 'No', estado: 'activa',
  };
  const other = { ...original, id: 'qa-b', responsable: 'Grupo de prueba B', descripcion: 'Taller B' };
  const select = vi.fn();
  render(<ConflictsView reservations={[original, other]} onSelectReservation={select} />);
  const jump = screen.getByRole('link', { name: 'Topamientos de horario (1)' });
  expect(jump.getAttribute('href')).toBe('#conflict-overlaps');
  const region = screen.getByRole('region', { name: 'Topamientos de horario (1)' });
  expect(within(region).queryByRole('button', { name: 'Editar reserva' })).toBeNull();
  expect(within(region).queryByRole('button', { name: /Ver sugerencias/ })).toBeNull();
  const buttons = within(region).getAllByRole('button', { name: 'Ver reserva' });
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[0]);
  expect(select).toHaveBeenCalledExactlyOnceWith(original);
});
