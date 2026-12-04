// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ActiveFilterSummary } from '../ActiveFilterSummary';
import { INITIAL_FILTERS } from '../../hooks/useFilteredReservations';

afterEach(cleanup);

it('removes a single filter while retaining the remaining filters and delegates opening and clearing', () => {
  const open = vi.fn();
  function Harness() {
    const [filters, setFilters] = useState({ ...INITIAL_FILTERS, search: 'Taller', soloRecurrentes: true });
    return <ActiveFilterSummary filters={filters} onChange={setFilters} onOpen={open} onClear={() => setFilters(INITIAL_FILTERS)} summary="2 de 5 reservas" />;
  }
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Quitar filtro Buscar' }));
  expect(screen.queryByRole('button', { name: 'Quitar filtro Buscar' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Quitar filtro Recurrentes' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Editar filtros' }));
  expect(open).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(screen.queryByRole('button', { name: /Quitar filtro/ })).toBeNull();
});
