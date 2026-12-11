import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataViewPoller, type DataViewQuery } from '../dataViewPoller';

const queries: DataViewQuery[] = ['reservas', 'calificaciones_espacios', 'usuarios_sistema', 'bloqueos_espacios', 'configuracion_sistema/espacios', 'configuracion_sistema/equipamiento', 'fcm_notificaciones']
  .map(path => ({ path, kind: path.includes('/') ? 'document' : 'query' }));
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

function setup() {
  let visible = true, token = 'session';
  const request = vi.fn(async (batch: DataViewQuery[]) => ({ results: batch.map(q => q.version
    ? { unchanged: true, version: q.version } : { docs: [{ id: q.path, data: {} }], version: `v-${q.path}` }) }));
  const poller = new DataViewPoller(request, () => token, () => visible);
  const next = vi.fn(), error = vi.fn();
  const stops = queries.map(query => poller.subscribe(query, next, error));
  return { poller, request, next, error, stop: () => stops.forEach(stop => stop()), hide: () => { visible = false; }, show: () => { visible = true; }, setToken: (value: string) => { token = value; } };
}

it('groups seven views into one request per minute and sends conditional versions without a refresh loop', async () => {
  const p = setup();
  await vi.advanceTimersByTimeAsync(25);
  expect(p.request).toHaveBeenCalledTimes(1);
  expect(p.request.mock.calls[0][0]).toHaveLength(7);
  expect(p.next).toHaveBeenCalledTimes(7);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(p.request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(p.request).toHaveBeenCalledTimes(2);
  expect(p.request.mock.calls[1][0].every(query => query.version)).toBe(true);
  expect(p.next).toHaveBeenCalledTimes(7);
  p.stop();
});

it('shares duplicate views and pauses hidden tabs until they are visible again', async () => {
  const p = setup();
  const duplicate = vi.fn();
  const stopDuplicate = p.poller.subscribe(queries[0], duplicate, p.error);
  await vi.advanceTimersByTimeAsync(25);
  expect(p.request.mock.calls[0][0]).toHaveLength(7);
  expect(duplicate).toHaveBeenCalledOnce();
  p.hide();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(p.request).toHaveBeenCalledOnce();
  p.show(); p.poller.refresh();
  await vi.advanceTimersByTimeAsync(50);
  expect(p.request).toHaveBeenCalledTimes(2);
  stopDuplicate(); p.stop();
});

it('honors quota cooldown even after repeated focus or write notifications and retains subscribers for recovery', async () => {
  const p = setup();
  p.request.mockRejectedValueOnce(Object.assign(new Error('Cuota agotada'), { status: 503, retryAfterMs: 120_000 }));
  await vi.advanceTimersByTimeAsync(25);
  expect(p.error).toHaveBeenCalledTimes(7);
  for (let i = 0; i < 10; i++) { p.poller.refresh(); await vi.advanceTimersByTimeAsync(1000); }
  expect(p.request).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(110_000);
  expect(p.request).toHaveBeenCalledTimes(2);
  expect(p.next).toHaveBeenCalledTimes(7);
  p.stop();
});

it('rejects expired sessions without retrying and drops late responses from the previous account', async () => {
  const p = setup();
  p.request.mockRejectedValueOnce(Object.assign(new Error('Sesión vencida'), { status: 401 }));
  await vi.advanceTimersByTimeAsync(25);
  p.poller.refresh();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(p.request).toHaveBeenCalledOnce();
  let resolve!: (value: any) => void;
  p.request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  p.poller.refresh(true);
  await vi.advanceTimersByTimeAsync(50);
  p.setToken('new-session'); p.poller.refresh(true);
  resolve({ results: queries.map(() => ({ docs: [{ id: 'old-account' }], version: 'old' })) });
  await vi.advanceTimersByTimeAsync(50);
  expect(p.next).toHaveBeenCalledTimes(7);
  expect(p.next.mock.calls.some(([message]) => message.version === 'old')).toBe(false);
  p.stop();
});

it('does not deliver or schedule work after the last view is removed during a request', async () => {
  const p = setup();
  let resolve!: (value: any) => void;
  p.request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await vi.advanceTimersByTimeAsync(25);
  p.stop();
  resolve({ results: queries.map(() => ({ docs: [], version: 'late' })) });
  await vi.advanceTimersByTimeAsync(600_000);
  expect(p.request).toHaveBeenCalledOnce();
  expect(p.next).not.toHaveBeenCalled();
});

it('reconciles cached reservation views in place when reservation write progress arrives', async () => {
  const query: DataViewQuery = {
    path: 'reservas',
    kind: 'query',
    constraints: [
      { type: 'where', field: 'fecha', op: '>=', value: '2026-10-01' },
      { type: 'where', field: 'fecha', op: '<=', value: '2026-10-31' },
    ],
  };
  const request = vi.fn(async () => ({
    results: [{
      docs: [
        { id: 'r1', data: { id: 'r1', fecha: '2026-10-10', horaInicio: '10:00', descripcion: 'Inicial' } },
        { id: 'r2', data: { id: 'r2', fecha: '2026-10-12', horaInicio: '09:00', descripcion: 'Mantener' } },
      ],
      version: 'v1',
    }],
  }));
  const poller = new DataViewPoller(request, () => 'session', () => true);
  const next = vi.fn();
  const stop = poller.subscribe(query, next, vi.fn());
  await vi.advanceTimersByTimeAsync(25);
  expect(next).toHaveBeenCalledTimes(1);

  poller.applyReservationProgress({
    reservations: [
      { id: 'r1', fecha: '2026-10-15', horaInicio: '11:00', descripcion: 'Editada' },
    ],
    deletedIds: ['r2'],
  });

  expect(next).toHaveBeenCalledTimes(2);
  expect(next.mock.calls[1][0].docs).toEqual([
    { id: 'r1', data: { id: 'r1', fecha: '2026-10-15', horaInicio: '11:00', descripcion: 'Editada' } },
  ]);
  expect(request).toHaveBeenCalledTimes(1);
  stop();
});

it('immediately bypasses backoff cooldown when forceRetry is triggered by the user', async () => {
  const p = setup();
  p.request.mockRejectedValueOnce(Object.assign(new Error('Servicio no disponible'), { status: 503, retryAfterMs: 120_000 }));
  await vi.advanceTimersByTimeAsync(25);
  expect(p.error).toHaveBeenCalledTimes(7);
  expect(p.request).toHaveBeenCalledTimes(1);

  // Regular refresh still respects cooldown, but explicit forceRetry polls right away
  p.poller.forceRetry();
  await vi.advanceTimersByTimeAsync(10);
  expect(p.request).toHaveBeenCalledTimes(2);
  expect(p.next).toHaveBeenCalledTimes(7);
  p.stop();
});

it('re-emits the last snapshot to clear error state when recovery returns unchanged', async () => {
  const p = setup();
  // Initial load succeeds and caches version + docs
  await vi.advanceTimersByTimeAsync(25);
  expect(p.next).toHaveBeenCalledTimes(7);

  // Next poll fails transiently
  p.request.mockRejectedValueOnce(Object.assign(new Error('Error temporal de red'), { status: 503 }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(p.error).toHaveBeenCalledTimes(7);

  // Subsequent recovery poll returns unchanged: true for all views
  await vi.advanceTimersByTimeAsync(60_000);
  expect(p.request).toHaveBeenCalledTimes(3);
  expect(p.next).toHaveBeenCalledTimes(14);
  p.stop();
});

it('retries only the warming view after four seconds and retains conditional versions on manual retry', async () => {
  const p = setup();
  p.request.mockResolvedValueOnce({ results: queries.map((q, i) => i === 0
    ? { error: 'Preparando', code: 'view-warming', status: 503, retryAfterMs: 4000 }
    : { docs: [], version: `v-${q.path}` }) } as any);
  await vi.advanceTimersByTimeAsync(25);
  expect(p.next).toHaveBeenCalledTimes(6);
  await vi.advanceTimersByTimeAsync(3999);
  expect(p.request).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(p.request).toHaveBeenCalledTimes(2);
  expect(p.error).toHaveBeenCalledOnce();
  p.poller.forceRetry(); p.poller.forceRetry();
  await vi.advanceTimersByTimeAsync(0);
  expect(p.request).toHaveBeenCalledTimes(3);
  expect(p.request.mock.calls[2][0].every(q => q.version)).toBe(true);
  p.stop();
});

it('applies ordered deltas, preserves unchanged references and requests a full snapshot after an invalid base', async () => {
  const docs = [{ id: 'a', data: { fecha: '2026-11-01' } }, { id: 'b', data: { fecha: '2026-11-02' } }];
  const request = vi.fn().mockResolvedValueOnce({ results: [{ docs, version: 'epoch:1' }] })
    .mockResolvedValueOnce({ results: [{ version: 'epoch:2', delta: { baseVersion: 'epoch:1', upserts: [{ id: 'c', data: {} }], removedIds: ['b'], orderedIds: ['c', 'a'] } }] })
    .mockResolvedValueOnce({ results: [{ version: 'epoch:3', delta: { baseVersion: 'other:1', upserts: [], removedIds: [], orderedIds: [] } }] })
    .mockResolvedValue({ results: [{ docs, version: 'epoch:4' }] });
  const poller = new DataViewPoller(request, () => 'session', () => true);
  const next = vi.fn();
  const stop = poller.subscribe({ path: 'reservas', kind: 'query', light: true, delta: true }, next, vi.fn());
  await vi.advanceTimersByTimeAsync(25);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(next.mock.calls[1][0].docs.map((doc: any) => doc.id)).toEqual(['c', 'a']);
  expect(next.mock.calls[1][0].docs[1]).toBe(docs[0]);
  await vi.advanceTimersByTimeAsync(60_050);
  expect(request.mock.calls[3][0][0].version).toBeUndefined();
  expect(next.mock.lastCall![0].docs).toEqual(docs);
  stop();
});
it('throttles passive focus notifications and allows mutation refresh immediately', async () => {
  const p = setup();
  await vi.advanceTimersByTimeAsync(25);
  p.poller.refresh(); p.poller.refresh();
  await vi.advanceTimersByTimeAsync(50);
  expect(p.request).toHaveBeenCalledOnce();
  p.poller.refresh(false, true);
  await vi.advanceTimersByTimeAsync(50);
  expect(p.request).toHaveBeenCalledTimes(2);
  p.stop();
});

it('acknowledges an explicit retry even when the confirmed data is unchanged', async () => {
  const p = setup();
  await vi.advanceTimersByTimeAsync(25);
  expect(p.next).toHaveBeenCalledTimes(7);
  p.poller.forceRetry();
  await vi.advanceTimersByTimeAsync(0);
  expect(p.next).toHaveBeenCalledTimes(14);
  p.stop();
});

it('retains unsubscribed views in passive 15s warmCache with zero active entries or timers and expires after TTL', async () => {
  const query: DataViewQuery = { path: 'reservas', kind: 'query', light: true, delta: true };
  const request = vi.fn(async (batch: DataViewQuery[]) => ({
    results: batch.map(q => q.version ? { unchanged: true, version: q.version } : { docs: [{ id: 'r1', data: { fecha: '2026-10-10' } }], version: 'v1' }),
  }));
  const poller = new DataViewPoller(request, () => 'session', () => true);
  const next1 = vi.fn();
  const stop1 = poller.subscribe(query, next1, vi.fn());
  await vi.advanceTimersByTimeAsync(25);
  expect(next1).toHaveBeenCalledTimes(1);
  stop1();
  expect((poller as any).entries.size).toBe(0);

  // Re-subscribe within 15s: immediate warm snapshot + background conditional poll
  await vi.advanceTimersByTimeAsync(10_000);
  expect(request).toHaveBeenCalledTimes(1); // zero background timers fired while unsubscribed
  const next2 = vi.fn();
  const stop2 = poller.subscribe(query, next2, vi.fn());
  expect(next2).toHaveBeenCalledTimes(1);
  expect(next2.mock.calls[0][0].docs).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(25);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][0][0].version).toBe('v1');
  stop2();

  // After 15s TTL expires, warmCache does not emit stale snapshot
  await vi.advanceTimersByTimeAsync(15_001);
  const next3 = vi.fn();
  const stop3 = poller.subscribe(query, next3, vi.fn());
  expect(next3).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(25);
  expect(next3).toHaveBeenCalledTimes(1);
  stop3();
});

it('hydrates bounded reservas and bloqueos_espacios queries via getCoveredSnapshot only from server-confirmed non-failed entries', async () => {
  const activeReservas: DataViewQuery = {
    path: 'reservas',
    kind: 'query',
    light: true,
    constraints: [{ type: 'where', field: 'fecha', op: '>=', value: '2026-09-01' }, { type: 'orderBy', field: 'fecha', direction: 'asc' }],
  };
  const allBlocks: DataViewQuery = { path: 'bloqueos_espacios', kind: 'query' };
  const dailyReservas: DataViewQuery = {
    path: 'reservas',
    kind: 'query',
    light: true,
    constraints: [
      { type: 'where', field: 'fecha', op: '>=', value: '2026-10-14' },
      { type: 'where', field: 'fecha', op: '<=', value: '2026-10-15' },
      { type: 'orderBy', field: 'fecha', direction: 'asc' },
    ],
  };
  const scopedBlocks: DataViewQuery = {
    path: 'bloqueos_espacios',
    kind: 'query',
    constraints: [{ type: 'where', field: 'fechaFin', op: '>=', value: '2026-10-14' }],
  };

  let token = 'session-a';
  const request = vi.fn(async (batch: DataViewQuery[]) => ({
    results: batch.map(q => {
      if (q.path === 'reservas') {
        return {
          version: 'rv1',
          docs: [
            { id: 'r-out', data: { fecha: '2026-10-10', horaInicio: '09:00' } },
            { id: 'r-in-2', data: { fecha: '2026-10-15', horaInicio: '11:00' } },
            { id: 'r-in-1', data: { fecha: '2026-10-14', horaInicio: '08:00' } },
          ],
        };
      }
      return {
        version: 'bv1',
        docs: [
          { id: 'b-old', data: { fechaFin: '2026-10-05' } },
          { id: 'b-cur', data: { fechaFin: '2026-10-20' } },
        ],
      };
    }),
  }));

  const poller = new DataViewPoller(request, () => token, () => true);
  // Before confirmation, getCoveredSnapshot returns undefined
  expect(poller.getCoveredSnapshot(dailyReservas)).toBeUndefined();

  const stopRes = poller.subscribe(activeReservas, vi.fn(), vi.fn());
  const stopBlk = poller.subscribe(allBlocks, vi.fn(), vi.fn());
  await vi.advanceTimersByTimeAsync(25);

  const coveredRes = poller.getCoveredSnapshot(dailyReservas);
  expect(coveredRes?.docs?.map((d: any) => d.id)).toEqual(['r-in-1', 'r-in-2']);

  const coveredBlk = poller.getCoveredSnapshot(scopedBlocks);
  expect(coveredBlk?.docs?.map((d: any) => d.id)).toEqual(['b-cur']);

  // Switching to daily emits slice immediately even after active view unsubscribed into warmCache
  stopRes();
  const dailyNext = vi.fn();
  const stopDaily = poller.subscribe(dailyReservas, dailyNext, vi.fn());
  expect(dailyNext).toHaveBeenCalledTimes(1);
  expect(dailyNext.mock.calls[0][0].docs.map((d: any) => d.id)).toEqual(['r-in-1', 'r-in-2']);

  // Logout / session reset clears warmCache and prevents cross-session emission
  token = '';
  poller.refresh(true);
  expect(poller.getCoveredSnapshot(dailyReservas)).toBeUndefined();
  expect(poller.getCoveredSnapshot(scopedBlocks)).toBeUndefined();

  stopDaily();
  stopBlk();
  poller.stop();
});
