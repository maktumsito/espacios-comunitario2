// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useReservationDateCoverage, clearReservationDateCoverageCache } from '../useReservationDateCoverage';
import type { Reservation } from '../../types';

const query = vi.hoisted(() => vi.fn());
vi.mock('../../services/reservationService', () => ({ queryReservationsByDates: query }));
const agendaRange = { startDate: '2026-10-01', endDate: '2026-10-31' };
const reservation = (id: string, fecha: string) => ({ id, fecha }) as Reservation;
beforeEach(() => { clearReservationDateCoverageCache(); query.mockReset(); });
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

it('preserves previous confirmed rows across datesKey changes and reuses short-TTL confirmed-date cache', async () => {
  const prevRow = reservation('prev-row', '2026-09-30');
  const nextRow = reservation('next-row', '2026-11-01');
  let resolveSecond!: (rows: Reservation[]) => void;

  query.mockResolvedValueOnce([prevRow]);
  const { result, rerender } = renderHook(({ dates }) => useReservationDateCoverage([], agendaRange, dates),
    { initialProps: { dates: ['2026-10-01'] } });
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([prevRow]);
  expect(query).toHaveBeenCalledTimes(1);

  query.mockReturnValueOnce(new Promise<Reservation[]>(resolve => { resolveSecond = resolve; }));
  rerender({ dates: ['2026-10-31'] });
  expect(result.current.isReady).toBe(false);
  // Previous confirmed off-range row remains visible instead of disappearing while next range loads
  expect(result.current.reservations).toEqual([prevRow]);
  await act(async () => resolveSecond([nextRow]));
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([nextRow]);

  // Revisiting ['2026-10-01'] within short TTL stays ready immediately without re-querying
  rerender({ dates: ['2026-10-01'] });
  expect(result.current.isReady).toBe(true);
  expect(result.current.reservations).toEqual([prevRow]);
  expect(query).toHaveBeenCalledTimes(2);
});

it('reactively invalidates cached coverage on data-changed and keeps short-TTL cache working after retry()', async () => {
  const initialRow = reservation('r-init', '2026-09-30');
  const updatedRow = reservation('r-upd', '2026-09-30');
  const retriedRow = reservation('r-retry', '2026-11-01');

  query
    .mockResolvedValueOnce([initialRow])
    .mockResolvedValueOnce([updatedRow])
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce([retriedRow]);

  const { result, rerender } = renderHook(({ dates }) => useReservationDateCoverage([], agendaRange, dates),
    { initialProps: { dates: ['2026-10-01'] } });
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([initialRow]);

  // data-changed immediately invalidates cacheSnapshot and triggers a fresh fetch
  await act(async () => {
    window.dispatchEvent(new Event('data-changed'));
  });
  await waitFor(() => expect(result.current.reservations).toEqual([updatedRow]));
  expect(query).toHaveBeenCalledTimes(2);

  // Switch to another uncovered date that fails, then retry(), then revisit without locking out cache
  rerender({ dates: ['2026-10-31'] });
  await waitFor(() => expect(result.current.hasError).toBe(true));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([retriedRow]);
  expect(query).toHaveBeenCalledTimes(4);

  // Subsequent visit after retry() still hits short-TTL cache
  rerender({ dates: ['2026-10-01'] });
  expect(result.current.isReady).toBe(true);
  expect(result.current.reservations).toEqual([updatedRow]);
  rerender({ dates: ['2026-10-31'] });
  expect(result.current.isReady).toBe(true);
  expect(result.current.reservations).toEqual([retriedRow]);
  expect(query).toHaveBeenCalledTimes(4);
});

it('does not leak stale, deleted, or cross-session rows on auth-session-changed, data-changed, reservation-write-progress, datesKey empty, or fetch rejection', async () => {
  const sessionARow = reservation('r-session-a', '2026-09-30');
  const sessionBRow = reservation('r-session-b', '2026-09-30');

  query.mockResolvedValueOnce([sessionARow]);
  const { result, rerender } = renderHook(
    ({ dates }) => useReservationDateCoverage([], agendaRange, dates),
    { initialProps: { dates: ['2026-10-01'] } },
  );
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([sessionARow]);

  // 1) auth-session-changed clears fallback rows during refetch (undefined) and on error (null)
  let rejectAuthRefetch!: (err: Error) => void;
  query.mockReturnValueOnce(
    new Promise<Reservation[]>((_, reject) => {
      rejectAuthRefetch = reject;
    }),
  );
  await act(async () => {
    window.dispatchEvent(new Event('auth-session-changed'));
  });
  expect(result.current.isReady).toBe(false);
  expect(result.current.reservations).toEqual([]);

  await act(async () => {
    rejectAuthRefetch(new Error('auth refresh failed'));
  });
  await waitFor(() => expect(result.current.hasError).toBe(true));
  expect(result.current.reservations).toEqual([]);

  // Recover with session B row
  query.mockResolvedValueOnce([sessionBRow]);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([sessionBRow]);

  // 2) data-changed clears fallback rows during refetch and on error
  let rejectDataRefetch!: (err: Error) => void;
  query.mockReturnValueOnce(
    new Promise<Reservation[]>((_, reject) => {
      rejectDataRefetch = reject;
    }),
  );
  await act(async () => {
    window.dispatchEvent(new Event('data-changed'));
  });
  expect(result.current.isReady).toBe(false);
  expect(result.current.reservations).toEqual([]);

  await act(async () => {
    rejectDataRefetch(new Error('data refresh failed'));
  });
  await waitFor(() => expect(result.current.hasError).toBe(true));
  expect(result.current.reservations).toEqual([]);

  // Recover again
  query.mockResolvedValueOnce([sessionBRow]);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([sessionBRow]);

  // 3) reservation-write-progress clears fallback rows even while navigating to another uncovered date
  let resolveOtherDate!: (rows: Reservation[]) => void;
  query.mockReturnValueOnce(
    new Promise<Reservation[]>(resolve => {
      resolveOtherDate = resolve;
    }),
  );
  rerender({ dates: ['2026-10-31'] });
  expect(result.current.isReady).toBe(false);
  // Normal navigation without invalidation preserves previous confirmed row while loading
  expect(result.current.reservations).toEqual([sessionBRow]);

  // Now reservation-write-progress deletes sessionBRow while still loading the new date
  let rejectAfterWrite!: (err: Error) => void;
  query.mockReturnValueOnce(
    new Promise<Reservation[]>((_, reject) => {
      rejectAfterWrite = reject;
    }),
  );
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('reservation-write-progress', {
        detail: { deletedIds: ['r-session-b'], reservations: [] },
      }),
    );
  });
  expect(result.current.reservations).toEqual([]);

  await act(async () => {
    resolveOtherDate([]);
    rejectAfterWrite(new Error('write refetch failed'));
  });
  await waitFor(() => expect(result.current.hasError).toBe(true));
  expect(result.current.reservations).toEqual([]);

  // 4) Fetch rejection on normal navigation drops prior confirmed rows and does not resurrect them on next navigation
  const confirmedOct = reservation('r-oct', '2026-09-30');
  query.mockResolvedValueOnce([confirmedOct]);
  rerender({ dates: ['2026-10-01'] });
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([confirmedOct]);

  query.mockRejectedValueOnce(new Error('network error'));
  rerender({ dates: ['2026-10-31'] });
  await waitFor(() => expect(result.current.hasError).toBe(true));
  expect(result.current.reservations).toEqual([]);

  query.mockReturnValueOnce(new Promise<Reservation[]>(() => {}));
  rerender({ dates: ['2026-11-05'] });
  expect(result.current.isReady).toBe(false);
  expect(result.current.reservations).toEqual([]);

  // 5) Navigating to a fully covered date (datesKey === '') clears fallback rows
  query.mockResolvedValueOnce([confirmedOct]);
  rerender({ dates: ['2026-10-01'] });
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([confirmedOct]);

  rerender({ dates: ['2026-10-07'] });
  expect(result.current.isReady).toBe(true);
  expect(result.current.reservations).toEqual([]);

  query.mockReturnValueOnce(new Promise<Reservation[]>(() => {}));
  rerender({ dates: ['2026-11-10'] });
  expect(result.current.isReady).toBe(false);
  expect(result.current.reservations).toEqual([]);
});

it('evicts cached source date from confirmedDateCache when reservation-write-progress moves an existing reservation to another date', async () => {
  const sourceD1 = '2026-09-30';
  const targetD2 = '2026-11-01';
  const unrelatedRow = reservation('r-unrelated', '2026-11-15');
  const initialR1 = reservation('r1', sourceD1);
  const movedR1 = reservation('r1', targetD2);

  // Cache D1 (via 2026-10-01), D2 (via 2026-10-31), and unrelated dates (via 2026-11-15)
  query
    .mockResolvedValueOnce([initialR1])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([unrelatedRow]);

  const { result, rerender } = renderHook(
    ({ dates }) => useReservationDateCoverage([], agendaRange, dates),
    { initialProps: { dates: ['2026-10-01'] } },
  );
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([initialR1]);

  rerender({ dates: ['2026-10-31'] });
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([]);

  rerender({ dates: ['2026-11-15'] });
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([unrelatedRow]);
  expect(query).toHaveBeenCalledTimes(3);

  // Move r1 from D1 to D2 with empty deletedIds
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('reservation-write-progress', {
        detail: { reservations: [movedR1], deletedIds: [] },
      }),
    );
  });

  // Unrelated cached dates stay fresh without re-querying
  expect(result.current.isReady).toBe(true);
  expect(result.current.reservations).toEqual([unrelatedRow]);
  expect(query).toHaveBeenCalledTimes(3);

  // Source date D1 must have been evicted and must re-query rather than returning stale r1
  query.mockResolvedValueOnce([]);
  rerender({ dates: ['2026-10-01'] });
  expect(query).toHaveBeenCalledTimes(4);
  expect(query).toHaveBeenLastCalledWith([sourceD1]);
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([]);

  // Destination date D2 must also have been evicted and fetch moved r1
  query.mockResolvedValueOnce([movedR1]);
  rerender({ dates: ['2026-10-31'] });
  expect(query).toHaveBeenCalledTimes(5);
  expect(query).toHaveBeenLastCalledWith([targetD2]);
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.reservations).toEqual([movedR1]);
});
