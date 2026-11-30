// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Reservation } from '../../types';
import { RecurringSeriesScopeSelector } from '../RecurringSeriesScopeSelector';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('distinguishes the whole pending series from the selectable sessions', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-06T15:00:00Z'));
  const earlier: Reservation = {
    id: 'earlier', fecha: '2026-10-06', horaInicio: '10:00', horaFin: '11:00',
    espacio: 'SALA 2', responsable: 'Persona de prueba', tipoActividad: 'TALLER CCD',
    descripcion: 'Taller de prueba', actividadRecurrente: 'S\u00ed',
  };
  const current = { ...earlier, id: 'current', fecha: '2026-10-13' };
  const future = { ...earlier, id: 'future', fecha: '2026-10-20' };
  const setSelected = vi.fn();
  render(<RecurringSeriesScopeSelector
    editingReservation={current}
    seriesReservations={[earlier, current, future]}
    seriesCount={3}
    affectedReservations={[current]}
    updateScope="selected"
    setUpdateScope={vi.fn()}
    rangeStartDate=""
    setRangeStartDate={vi.fn()}
    rangeEndDate=""
    setRangeEndDate={vi.fn()}
    selectedOccurrenceIds={new Set([current.id])}
    setSelectedOccurrenceIds={setSelected}
  />);
  expect(screen.getByRole('button', { name: /Toda la serie pendiente/ }).textContent).toContain('06-10-2026');
  expect(screen.getByRole('button', { name: /Fechas seleccionadas/ }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  expect(screen.queryByRole('checkbox', { name: /06-10-2026/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Marcar todas' }));
  expect(setSelected).toHaveBeenCalledWith(new Set([current.id, future.id]));
});
