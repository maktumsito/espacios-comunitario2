// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useReservationSaveHandler } from '../useReservationSaveHandler';
import { conversionBase, conversionProps } from '../../test/reservationConversionFixture';
import { availableRecurringEditSlots } from '../../utils/recurringAvailability';
import type { Reservation, UpdateScope } from '../../types';

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-06T15:00:00Z'));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const rows: Reservation[] = ['2026-10-06', '2026-10-13', '2026-10-20'].map((fecha, i) => ({
  ...conversionBase, id: `session-${i}`, fecha, actividadRecurrente: 'Sí', serieRecurrente: 'series',
}));
const occupied = { ...conversionBase, id: 'occupied', fecha: rows[1].fecha, horaInicio: '14:00', horaFin: '15:00' };
function props(save = vi.fn().mockResolvedValue(true)) {
  const p = conversionProps(save);
  return Object.assign(p, {
    editingReservation: rows[0], formData: { ...rows[0], horaInicio: '14:00', horaFin: '15:00' },
    isEditingRecurring: true, updateScope: 'series' as UpdateScope,
    initialReservations: rows, affectedReservations: rows,
    allReservations: [...rows, occupied], excludeReservationIds: rows.map(row => row.id),
    onClose: vi.fn(), clearDraft: vi.fn(), showFormFeedback: vi.fn(), setShowConflictDialog: vi.fn(),
  });
}

it.each<UpdateScope>(['series', 'future', 'dateRange', 'selected'])('saves free dates and excludes occupied originals from updates and deletions (%s)', async scope => {
  const save = vi.fn().mockResolvedValue(true), p = props(save);
  p.updateScope = scope; p.rangeStartDate = rows[0].fecha; p.rangeEndDate = rows[2].fecha;
  const originalRows = structuredClone(rows);
  const { result } = renderHook(() => useReservationSaveHandler(p));
  await act(() => result.current.executeSave());
  expect(save).toHaveBeenCalledOnce();
  const batch = save.mock.calls[0][4];
  expect(batch.updatedReservations.map((row: Reservation) => row.fecha)).toEqual([rows[0].fecha, rows[2].fecha]);
  expect(batch.updatedReservations.every((row: Reservation) => row.horaInicio === '14:00')).toBe(true);
  expect(batch.affectedIds).not.toContain(rows[1].id);
  expect(batch.deletedIds).toBeUndefined();
  expect(rows).toEqual(originalRows);
  expect(p.setShowConflictDialog).not.toHaveBeenCalled();
  expect(p.onClose).toHaveBeenCalledOnce();
});

it('does not create occupied dates when expanding the series', async () => {
  const save = vi.fn().mockResolvedValue(true), p = props(save);
  p.affectedReservations = [rows[0]]; p.initialReservations = [rows[0]];
  p.excludeReservationIds = [rows[0].id]; p.allReservations = [rows[0], occupied];
  const { result } = renderHook(() => useReservationSaveHandler(p));
  await act(() => result.current.executeSave());
  const batch = save.mock.calls[0][4];
  expect(batch.updatedReservations.map((row: Reservation) => row.fecha)).toEqual([rows[0].fecha, rows[2].fecha]);
  expect(batch.addedIds).toHaveLength(1);
});

it('keeps the form and draft when every date is occupied', async () => {
  const save = vi.fn(), p = props(save);
  p.allReservations = [...rows, ...rows.map((row, i) => ({ ...occupied, id: `occupied-${i}`, fecha: row.fecha }))];
  const { result } = renderHook(() => useReservationSaveHandler(p));
  await act(() => result.current.executeSave());
  expect(save).not.toHaveBeenCalled();
  expect(p.onClose).not.toHaveBeenCalled(); expect(p.clearDraft).not.toHaveBeenCalled();
  expect(p.showFormFeedback).toHaveBeenCalledWith(expect.stringContaining('No hay fechas disponibles'), 'warning');
});

it('retains the form when persistence reports a concurrent conflict', async () => {
  const p = props(vi.fn().mockResolvedValue(false));
  const { result } = renderHook(() => useReservationSaveHandler(p));
  await act(() => result.current.executeSave());
  expect(p.onClose).not.toHaveBeenCalled(); expect(p.clearDraft).not.toHaveBeenCalled();
});

it('keeps conflict checks enabled at persistence even when override was previously selected', async () => {
  const save = vi.fn().mockResolvedValue(true), p = props(save);
  p.allowConflictOverride = true;
  const { result } = renderHook(() => useReservationSaveHandler(p));
  await act(() => result.current.executeSave(true));
  expect(save.mock.calls[0][5]).toBe(false);
  expect(save.mock.calls[0][4].updatedReservations).toHaveLength(2);
});

it('still blocks a single-occurrence edit with a conflict', async () => {
  const save = vi.fn(), p = props(save);
  p.updateScope = 'single'; p.isEditingSingleOccurrence = true;
  p.excludeReservationIds = [rows[0].id];
  p.allReservations = [...rows, { ...occupied, fecha: rows[0].fecha }];
  const { result } = renderHook(() => useReservationSaveHandler(p));
  await act(() => result.current.executeSave());
  expect(save).not.toHaveBeenCalled();
  expect(p.setShowConflictDialog).toHaveBeenCalledWith(true);
});

it('omits the start date of an overnight session when its next-day hours are occupied', () => {
  const slot = { ...rows[0], sourceId: rows[0].id, horaInicio: '23:00', horaFin: '01:00', terminaDiaSiguiente: true };
  const result = availableRecurringEditSlots([slot], [rows[0], {
    ...occupied, fecha: '2026-10-07', horaInicio: '00:30', horaFin: '02:00',
  }], [rows[0].id]);
  expect(result.slots).toEqual([]);
  expect(result.omittedDates).toEqual([rows[0].fecha]);
});

it('omits every space on a date if an additional space has a maintenance block', () => {
  const slots = rows.flatMap(row => [
    { ...row, sourceId: row.id, horaInicio: '14:00', horaFin: '15:00' },
    { ...row, sourceId: undefined, espacio: 'SALA 3', horaInicio: '16:00', horaFin: '17:00' },
  ]);
  const result = availableRecurringEditSlots(slots, rows, rows.map(row => row.id), [{
    id: 'block', espacio: 'SALA 3', fechaInicio: rows[1].fecha, fechaFin: rows[1].fecha,
    todoElDia: true, motivo: 'Mantención', descripcion: 'Trabajo', activo: true, createdAt: '',
  }]);
  expect(result.omittedDates).toEqual([rows[1].fecha]);
  expect(result.slots).toHaveLength(4);
});

it('rechecks remaining overnight sessions against restored original occupancy', () => {
  const first = { ...rows[0], horaInicio: '09:00', horaFin: '10:00' };
  const next = { ...rows[1], fecha: '2026-10-07', horaInicio: '00:30', horaFin: '02:00' };
  const blocker = { ...occupied, fecha: next.fecha, horaInicio: '14:00', horaFin: '15:00' };
  const result = availableRecurringEditSlots([
    { ...first, sourceId: first.id, horaInicio: '23:00', horaFin: '01:00', terminaDiaSiguiente: true },
    { ...next, sourceId: next.id, horaInicio: '14:00', horaFin: '15:00' },
  ], [first, next, blocker], [first.id, next.id]);
  expect(result.slots).toEqual([]);
  expect(result.omittedDates).toEqual([first.fecha, next.fecha]);
});

it('keeps unchanged sessions even if historical occupancy overlaps', () => {
  const result = availableRecurringEditSlots([{ ...rows[0], sourceId: rows[0].id }], [rows[0], { ...rows[0], id: 'historical-overlap' }], [rows[0].id]);
  expect(result.slots).toHaveLength(1);
  expect(result.omittedDates).toEqual([]);
});
