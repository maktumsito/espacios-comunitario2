// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { Reservation } from '../../types';
import { ApplicantDirectoryView } from '../ApplicantDirectoryView';

afterEach(cleanup);

const base: Reservation = {
  id: 'prueba-1',
  fecha: '2026-10-14',
  horaInicio: '10:00',
  horaFin: '11:00',
  espacio: 'SALA 2',
  responsable: 'Mar\u00eda de prueba',
  rut: '12.345.678-5',
  tipoActividad: 'PR\u00c9STAMO',
  descripcion: 'Actividad de prueba',
  actividadRecurrente: 'No',
};

it('combines normalized search and history filters, and resets both in one action', () => {
  render(<ApplicantDirectoryView reservations={[
    base,
    { ...base, id: 'prueba-2', rut: '11.111.111-1', responsable: 'Persona de ensayo', tipoActividad: 'ENSAYO' },
  ]} ratings={[]} />);
  const search = screen.getByRole('searchbox', { name: /Buscar solicitantes/ });
  fireEvent.change(search, { target: { value: 'maria' } });
  expect(screen.getByRole('status').textContent).toContain('1 de 2 solicitantes');
  fireEvent.change(search, { target: { value: '12345678-5' } });
  expect(screen.getByRole('status').textContent).toContain('1 de 2 solicitantes');
  const frequent = screen.getByRole('button', { name: /Uso Frecuente/ });
  fireEvent.click(frequent);
  expect(frequent.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('status').textContent).toContain('0 de 2 solicitantes');
  fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(frequent.getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByRole('status').textContent).toContain('2 de 2 solicitantes');
});
