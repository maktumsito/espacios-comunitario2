import { describe, expect, it, vi } from 'vitest';
import { createOptimisticOverlayStore } from '../optimisticOverlay';
import type { Reservation, SpaceBlock, SpaceInfo, SpaceRating } from '../../types';

const makeReservation = (overrides: Partial<Reservation> = {}): Reservation => ({
  id: 'r1',
  fecha: '2026-10-10',
  horaInicio: '10:00',
  horaFin: '11:00',
  espacio: 'SALA 2',
  responsable: 'Vecino',
  descripcion: 'Taller',
  tipoActividad: 'Taller',
  actividadRecurrente: 'No',
  estado: 'activa',
  version: 1,
  ...overrides,
});

const makeSpace = (overrides: Partial<SpaceInfo> = {}): SpaceInfo => ({
  id: 'spc-1',
  name: 'SALA 1',
  category: 'Salas de Clases',
  iconName: 'Layers',
  color: '#2563eb',
  description: '',
  activo: true,
  ...overrides,
});

const makeBlock = (overrides: Partial<SpaceBlock> = {}): SpaceBlock => ({
  id: 'blk-1',
  espacio: 'SALA 2',
  fechaInicio: '2026-10-10',
  fechaFin: '2026-10-12',
  todoElDia: true,
  motivo: 'Mantención',
  descripcion: 'Pintura',
  activo: true,
  createdAt: '2026-10-01T10:00:00Z',
  ...overrides,
});

const makeRating = (overrides: Partial<SpaceRating> = {}): SpaceRating => ({
  id: 'rat-1',
  reservationId: 'r1',
  espacio: 'SALA 2',
  fecha: '2026-10-10',
  tipoActividad: 'Cumpleaños',
  responsable: 'Vecino',
  auxiliarName: 'Auxiliar',
  puntajeGeneral: 5,
  limpieza: 5,
  puntualidad: 5,
  cuidadoInstalaciones: 5,
  comportamiento: 5,
  huboDanos: false,
  dejoBasura: false,
  excedioHorario: false,
  observaciones: '',
  esCumpleanos: true,
  createdAt: '2026-10-10T18:00:00Z',
  ...overrides,
});

describe('optimisticOverlay', () => {
  it('projects reservation upserts/deletes, survives poll reconciliation, and rolls back cleanly', () => {
    const store = createOptimisticOverlayStore();
    const r1 = makeReservation({ id: 'r1', fecha: '2026-10-12', horaInicio: '10:00' });
    const r2 = makeReservation({ id: 'r2', fecha: '2026-10-14', horaInicio: '09:00' });
    const confirmed = [r1, r2];

    const listener = vi.fn();
    const unsub = store.subscribe(listener);

    const rNew = makeReservation({ id: 'r3', fecha: '2026-10-11', horaInicio: '08:00' });
    const handle = store.applyReservationPatch({
      opId: 'op-1',
      upserts: [{ ...r1, espacio: 'SALA 3' }, rNew],
      deletedIds: ['r2'],
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.isPendingReservation('r1')).toBe(true);
    expect(store.isPendingReservation('r2')).toBe(true);
    expect(store.isPendingReservation('r3')).toBe(true);
    expect(store.isPendingReservation('other')).toBe(false);

    const projected = store.projectReservations(confirmed);
    expect(projected.map((r) => r.id)).toEqual(['r3', 'r1']);
    expect(projected[1].espacio).toBe('SALA 3');

    // Background poll snapshot arrives before server confirms op-1
    const pollConfirmed = [r1, r2, makeReservation({ id: 'r4', fecha: '2026-10-15' })];
    expect(store.projectReservations(pollConfirmed).map((r) => r.id)).toEqual(['r3', 'r1', 'r4']);

    handle.rollback();
    handle.rollback(); // idempotent
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.isPendingReservation('r1')).toBe(false);
    expect(store.projectReservations(confirmed)).toEqual(confirmed);

    // Commit flow after applying confirmed state
    const handle2 = store.applyReservationPatch({
      opId: 'op-2',
      upserts: [rNew],
      deletedIds: [],
    });
    const nextConfirmed = [rNew, r1, r2];
    handle2.commit();
    expect(store.projectReservations(nextConfirmed)).toEqual(nextConfirmed);
    unsub();
  });

  it('projects space patches and rolls back to exact confirmed spaces', () => {
    const store = createOptimisticOverlayStore();
    const s1 = makeSpace({ id: 's1', name: 'SALA 1', activo: false });
    const s2 = makeSpace({ id: 's2', name: 'SALA 2', activo: true });
    const confirmed = [s1, s2];

    const handle = store.applySpacePatch('space-1', [{ ...s1, activo: true }, s2]);
    expect(store.projectSpaces(confirmed)[0].activo).toBe(true);

    handle.rollback();
    expect(store.projectSpaces(confirmed)).toEqual(confirmed);
  });

  it('projects space block upserts and deletions with deterministic rollback', () => {
    const store = createOptimisticOverlayStore();
    const b1 = makeBlock({ id: 'b1' });
    const b2 = makeBlock({ id: 'b2', espacio: 'SALA 3' });
    const confirmed = [b1, b2];

    const bNew = makeBlock({ id: 'b3', espacio: 'SALA 4' });
    const handle = store.applySpaceBlockPatch('blk-op', [bNew, { ...b1, motivo: 'Obras' }], ['b2']);
    const projected = store.projectSpaceBlocks(confirmed);
    expect(projected.map((b) => b.id)).toEqual(['b3', 'b1']);
    expect(projected[1].motivo).toBe('Obras');

    handle.rollback();
    expect(store.projectSpaceBlocks(confirmed)).toEqual(confirmed);
  });

  it('projects rating upserts/deletions sorted descending and clears all on clearAll()', () => {
    const store = createOptimisticOverlayStore();
    const rt1 = makeRating({ id: 'rt1', reservationId: 'res1', createdAt: '2026-10-10T10:00:00Z' });
    const rt2 = makeRating({ id: 'rt2', reservationId: 'res2', createdAt: '2026-10-11T10:00:00Z' });
    const rtNew = makeRating({ id: 'rt3', reservationId: 'res3', createdAt: '2026-10-12T10:00:00Z' });

    store.applyRatingPatch('rat-op', [rtNew], ['rt1']);
    expect(store.projectRatings([rt2, rt1]).map((r) => r.id)).toEqual(['rt3', 'rt2']);

    store.clearAll();
    expect(store.projectRatings([rt2, rt1])).toEqual([rt2, rt1]);
  });
});
