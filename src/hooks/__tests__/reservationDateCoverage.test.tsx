// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useReservationDateCoverage } from '../useReservationDateCoverage';
import type { Reservation } from '../../types';

const query = vi.hoisted(() => vi.fn());
vi.mock('../../services/reservationService', () => ({ queryReservationsByDates: query }));
const agendaRange = { startDate: '2026-10-01', endDate: '2026-10-31' };
const reservation = (id: string, fecha: string) => ({ id, fecha }) as Reservation;
beforeEach(() => query.mockReset());
afterEach(cleanup);

it('reuses confirmed coverage and reads just the missing days around proposed sessions', async () => {
  const stale = reservation('stale', '2026-09-30');
  const current = reservation('current', '2026-10-01');
  const next = reservation('next', '2026-11-01');
  const agenda = [stale, current];
  const { result, rerender } = renderHook(({ dates }) => useReservationDateCoverage(agenda, agendaRange, dates),
    { initialProps: { dates: ['2026-10-07'] } });
  expect(result.current.isReady).toBe(true);
  expect(query).not.toHaveBeenCalled();

  query.mockResolvedValueOnce([next]);
  rerender({ dates: ['2026-10-01', '2026-10-31'] });
  expect(result.current.isReady).toBe(false);
  expect(query).toHaveBeenCalledWith(['2026-09-30', '2026-11-01']);
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([current, next]);
});

it('waits for the latest dates and requires a successful retry after an error', async () => {
  let finishOld!: (rows: Reservation[]) => void;
  query.mockReturnValueOnce(new Promise<Reservation[]>(resolve => { finishOld = resolve; }));
  query.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
  const { result, rerender } = renderHook(({ dates }) => useReservationDateCoverage([], null, dates),
    { initialProps: { dates: ['2026-10-31'] } });
  rerender({ dates: ['2026-12-01'] });
  await waitFor(() => expect(result.current.hasError).toBe(true));
  await act(async () => finishOld([reservation('old', '2026-10-31')]));
  expect(result.current.isReady).toBe(false);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([]);
});
