// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { SpaceRating } from '../../types';
import { RatingsDashboardView } from '../RatingsDashboardView';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('keeps the period total distinct from filtered results and clears them together', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-14T18:00:00Z'));
  const base: SpaceRating = {
    id: 'qa-rating-clean', reservationId: 'qa-a', fecha: '2026-10-13', espacio: 'SALA 2',
    responsable: 'Mar\u00eda de prueba', tipoActividad: 'CUMPLEA\u00d1OS', esCumpleanos: true,
    auxiliarName: 'Persona de prueba', puntajeGeneral: 5, limpieza: 5, puntualidad: 5,
    cuidadoInstalaciones: 5, comportamiento: 5, huboDanos: false, dejoBasura: false,
    excedioHorario: false, observaciones: '', createdAt: '2026-10-13T18:00:00Z',
  };
  render(<RatingsDashboardView
    reservations={[]}
    ratings={[base, { ...base, id: 'qa-rating-incident', reservationId: 'qa-b', responsable: 'Otro grupo', huboDanos: true }]}
    onOpenRatingModal={vi.fn()} onDeleteRating={vi.fn()}
  />);
  const status = screen.getByRole('status');
  expect(status.textContent).toBe('2 de 2 evaluaciones');
  const search = screen.getByRole('searchbox', { name: /Buscar evaluaciones/ });
  fireEvent.change(search, { target: { value: '  maria  ' } });
  expect(status.textContent).toBe('1 de 2 evaluaciones');
  fireEvent.click(screen.getByRole('button', { name: /Incidentes/ }));
  expect(status.textContent).toBe('0 de 2 evaluaciones');
  expect(screen.getByRole('button', { name: 'Todos (2)' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(status.textContent).toBe('2 de 2 evaluaciones');
  expect(screen.getByRole('button', { name: 'Todos (2)' }).getAttribute('aria-pressed')).toBe('true');
});
