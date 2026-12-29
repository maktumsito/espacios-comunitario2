// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useReservationAlerts } from '../useReservationAlerts';
import type { Reservation } from '../../types';
import { getDueReplacementReminders } from '../../utils/replacementReminders';

type Constraint = [field: string, op: string, value: unknown];
type Listener = (snapshot: { metadata: { fromCache: boolean; hasPendingWrites: boolean }; docs: unknown[] }) => void;
const mocks = vi.hoisted(() => ({ listen: vi.fn() }));

vi.mock('../../firebase/config', () => ({ getDb: () => ({}) }));
vi.mock('../../firebase/gateway', async importOriginal => ({
  ...await importOriginal<typeof import('../../firebase/gateway')>(),
  collection: (_db: unknown, path: string) => path,
  documentId: () => '__name__',
  where: (...args: Constraint) => args,
  orderBy: (field: string) => [field, 'orderBy', 'asc'],
  limit: (count: number) => ['limit', 'limit', count],
  query: (_collection: string, ...constraints: Constraint[]) => constraints,
}));
vi.mock('../../firebase/sharedSnapshot', () => ({ sharedOnSnapshot: mocks.listen }));

function notify(field: string, rows: Reservation[], fromCache = false) {
  const call = mocks.listen.mock.calls.find(([constraints]) =>
    (constraints as Constraint[]).some(([name]) => name === field));
  const next = call?.[1] as Listener;
  act(() => next({
    metadata: { fromCache, hasPendingWrites: false },
    docs: rows.map(row => ({ id: row.id, data: () => row })),
  }));
}

const selectedMonth: Reservation[] = [];
const base: Reservation = {
  id: 'reservation', fecha: '2026-10-03', horaInicio: '10:00', horaFin: '11:00', espacio: 'SALA 2',
  responsable: 'Vecino', descripcion: 'Reunión', tipoActividad: 'Reunión', actividadRecurrente: 'No', estado: 'activa',
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-03T15:00:00Z'));
  mocks.listen.mockReset();
  mocks.listen.mockImplementation(() => vi.fn());
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('reads important activities and pending requests outside the agenda and waits for confirmed results', () => {
  const { result } = renderHook(() => useReservationAlerts(selectedMonth,
    { username: 'gestor', scoped: true, canReviewDeletions: true }));
  expect(result.current.pendingReservationsReady).toBe(false);
  expect(mocks.listen).toHaveBeenCalledWith(expect.arrayContaining([
    ['fecha', '>=', '2026-10-03'], ['fecha', '<=', '2026-11-02'], ['reemplazaReservaId', '>', ''],
  ]), expect.any(Function));

  const pending: Reservation = {
    ...base, id: 'pending', fecha: '2026-08-01',
    solicitudEliminacion: { solicitadoPor: 'funcionario', fechaSolicitud: '2026-08-01T15:00:00Z' },
  };
  notify('solicitudEliminacion.fechaSolicitud', [pending], true);
  expect(result.current.pendingReservationsReady).toBe(false);

  notify('solicitudEliminacion.fechaSolicitud', [pending]);
  expect(result.current.pendingReservationsReady).toBe(true);
  expect(result.current.pendingReservations.map(row => row.id)).toEqual(['pending']);
  notify('solicitudEliminacion.fechaSolicitud', []);
  expect(result.current.pendingReservations).toEqual([]);

  notify('importante', [{ ...base, id: 'important', importante: 'Sí' }]);
  expect(result.current.importantReservations.map(row => row.id)).toEqual(['important']);
});

it('resolves the original separately and reacts to changes in its replacement relationship', () => {
  const { result, rerender } = renderHook(({ scoped }) => useReservationAlerts(selectedMonth,
    { username: 'funcionario', scoped, canReviewDeletions: false }), { initialProps: { scoped: true } });
  expect(mocks.listen).toHaveBeenCalledTimes(2);
  const replacement: Reservation = { ...base, id: 'replacement', fecha: '2026-10-04', reemplazaReservaId: 'original' };
  notify('reemplazaReservaId', [replacement]);
  expect(result.current.replacementReservations).toEqual([]);
  expect(mocks.listen).toHaveBeenCalledWith([['__name__', 'in', ['original']]], expect.any(Function));

  const dueIds = () => getDueReplacementReminders(result.current.replacementReservations, result.current.today).map(row => row.id);
  notify('__name__', [{ ...base, id: 'original', estado: 'cancelada', reemplazadaPorReservaId: 'replacement' }]);
  expect(dueIds()).toEqual(['replacement']);
  notify('__name__', [{ ...base, id: 'original', estado: 'activa' }]);
  expect(dueIds()).toEqual([]);

  rerender({ scoped: false });
  expect(result.current.replacementReservations).toBe(selectedMonth);
  expect(mocks.listen).toHaveBeenCalledTimes(3);
  for (const unsubscribe of mocks.listen.mock.results) expect(unsubscribe.value).toHaveBeenCalledOnce();
});
