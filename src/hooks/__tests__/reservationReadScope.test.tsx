// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useReservationsState } from '../useReservationsState';
import { optimisticOverlay } from '../../services/optimisticOverlay';
import type { Reservation } from '../../types';

const mock = vi.hoisted(() => ({ full: vi.fn(), range: vi.fn(), retryDataViews: vi.fn(), stops: [] as ReturnType<typeof vi.fn>[],
  listeners: [] as { next: (...args: any[]) => void; error: (error: unknown) => void }[], migration: vi.fn() }));
vi.mock('../../firebase/gateway', () => ({ retryDataViews: mock.retryDataViews }));
vi.mock('../../services/reservationService', () => ({
  subscribeToReservations: mock.full, subscribeToReservationsByDateRange: mock.range,
  getLocalCache: () => [], getLastSyncTime: () => null,
  loadHistoricalReservationsMonth: vi.fn(), loadHistoricalReservationsRange: vi.fn(),
  compareReservationsByDate: (a: Reservation, b: Reservation) => (a.fecha || '').localeCompare(b.fecha || ''),
}));
vi.mock('../../services/migrations/cleanMinuteConflictsMigration', () => ({
  hasMinuteConflictMigrationRun: () => false, executeMinuteConflictCleanupMigration: mock.migration,
}));
vi.mock('../../services/toastNotificationService', () => ({ triggerSonnerToast: vi.fn() }));
const october = { startDate: '2026-10-01', endDate: '2026-10-31' };
const november = { startDate: '2026-11-01', endDate: '2026-11-30' };
beforeEach(() => {
  optimisticOverlay.clearAll();
  vi.clearAllMocks(); mock.stops = []; mock.listeners = [];
  const listen = (next: any, error: any) => {
    const stop = vi.fn(); mock.stops.push(stop); mock.listeners.push({ next, error }); next([], false, true); return stop;
  };
  mock.full.mockImplementation(listen);
  mock.range.mockImplementation((_start, _end, next, error) => listen(next, error));
  mock.migration.mockResolvedValue(undefined);
});
afterEach(() => { optimisticOverlay.clearAll(); cleanup(); });

it('creates no reservation listener or maintenance writes before login', () => {
  renderHook(() => useReservationsState({ enabled: false }));
  expect(mock.full).not.toHaveBeenCalled(); expect(mock.range).not.toHaveBeenCalled();
  expect(mock.migration).not.toHaveBeenCalled();
});

it('switches months without duplicating listeners and ignores late callbacks from the previous month', () => {
  const { result, rerender, unmount } = renderHook(({ dateRange }) => useReservationsState({ dateRange, allowMaintenance: false }),
    { initialProps: { dateRange: october } });
  expect(mock.full).not.toHaveBeenCalled(); expect(mock.range).toHaveBeenCalledWith(october.startDate, october.endDate, expect.any(Function), expect.any(Function));
  rerender({ dateRange: { ...october } }); expect(mock.range).toHaveBeenCalledTimes(1);
  act(() => mock.listeners[0].next([{ id: 'a' }], true, false));
  expect(result.current.isReadScopeReady).toBe(true);
  rerender({ dateRange: november }); expect(mock.stops[0]).toHaveBeenCalledOnce();
  expect(result.current.isReadScopeReady).toBe(false);
  act(() => mock.listeners[0].next([{ id: 'stale' }], true, false));
  expect(result.current.reservations).toEqual([]);
  act(() => mock.listeners[1].next([{ id: 'new' }], true, false));
  expect(result.current.reservations.map(r => r.id)).toEqual(['new']);
  expect(mock.migration).not.toHaveBeenCalled();
  unmount(); expect(mock.stops[1]).toHaveBeenCalledOnce();
});

it('waits for confirmation after expanding to the editor/general subscription and supports retry', () => {
  const { result, rerender } = renderHook((props: { dateRange?: typeof october }) => useReservationsState({ ...props, allowMaintenance: false }),
    { initialProps: { dateRange: october } as { dateRange?: typeof october } });
  act(() => mock.listeners[0].next([], true, false));
  rerender({}); expect(mock.full).toHaveBeenCalledOnce(); expect(result.current.isReadScopeReady).toBe(false);
  act(() => mock.listeners[1].error(new Error('offline')));
  expect(result.current.readError).toBe(true);
  act(() => result.current.retryRead());
  expect(mock.retryDataViews).toHaveBeenCalledOnce();
  expect(result.current.isRetryingRead).toBe(true);
  expect(mock.full).toHaveBeenCalledTimes(2); expect(result.current.readError).toBe(false);
  act(() => mock.listeners[2].next([], true, false));
  expect(result.current.isReadScopeReady).toBe(true);
  expect(result.current.isRetryingRead).toBe(false);
});

it('keeps local write events inside the reader scope and removes reservations moved out of it', () => {
  const { result } = renderHook(() => useReservationsState({ dateRange: october, allowMaintenance: false }));
  const row = { id: 'a', fecha: '2026-10-07' } as Reservation;
  act(() => mock.listeners[0].next([row], true, false));
  act(() => window.dispatchEvent(new CustomEvent('reservation-write-progress', {
    detail: { deletedIds: [], reservations: [{ ...row, fecha: '2026-11-07' }] },
  })));
  expect(result.current.reservations).toEqual([]);
});

it('revokes coverage on cache or error until the current scope confirms again', () => {
  const { result } = renderHook(() => useReservationsState({ dateRange: october }));
  act(() => mock.listeners[0].next([], true, false));
  expect(result.current.isReadScopeReady).toBe(true);
  act(() => mock.listeners[0].next([], false, true));
  expect(result.current.isReadScopeReady).toBe(false);
  act(() => mock.listeners[0].next([], true, false));
  act(() => mock.listeners[0].error(new Error('offline')));
  expect(result.current.isReadScopeReady).toBe(false);
  act(() => mock.listeners[0].next([], true, false));
  expect(result.current.isReadScopeReady).toBe(true);
});

it('projects optimistic patches over confirmed snapshots, survives poll updates, and rolls back cleanly', () => {
  const { result } = renderHook(() => useReservationsState({ dateRange: october, allowMaintenance: false }));
  const confirmedRow = { id: 'r1', fecha: '2026-10-05', horaInicio: '09:00', espacio: 'SALA 1' } as Reservation;
  act(() => mock.listeners[0].next([confirmedRow], true, false));
  expect(result.current.isReadScopeReady).toBe(true);

  let handle!: ReturnType<typeof optimisticOverlay.applyReservationPatch>;
  act(() => {
    handle = optimisticOverlay.applyReservationPatch({
      opId: 'op-opt',
      upserts: [{ ...confirmedRow, espacio: 'SALA 3' }],
      deletedIds: [],
    });
  });
  expect(result.current.reservations[0].espacio).toBe('SALA 3');

  // Background poll tick with stale confirmed data does not revert in-flight optimistic UI
  act(() => mock.listeners[0].next([confirmedRow], true, false));
  expect(result.current.reservations[0].espacio).toBe('SALA 3');

  // Rollback restores exact confirmed state
  act(() => handle.rollback());
  expect(result.current.reservations[0].espacio).toBe('SALA 1');
});
