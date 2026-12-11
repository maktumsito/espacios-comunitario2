// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRatingsState } from '../useRatingsState';
import { useAdminConfig } from '../useAdminConfig';
import { useSpaceBlocks } from '../useSpaceBlocks';
import { optimisticOverlay } from '../../services/optimisticOverlay';

const mocks = vi.hoisted(() => ({ ratings: vi.fn(), equipment: vi.fn(), users: vi.fn(), config: vi.fn(),
  stopRatings: vi.fn(), stopEquipment: vi.fn(), email: vi.fn(), blocks: vi.fn(), retry: vi.fn(),
  saveSpace: vi.fn(), reorderSpaces: vi.fn(), saveBlock: vi.fn(), deleteBlock: vi.fn(),
  saveRating: vi.fn(), deleteRating: vi.fn() }));
vi.mock('../../firebase/gateway', async original => ({ ...await original<any>(), retryDataViews: mocks.retry }));
vi.mock('../../services/spaceBlockService', async original => ({ ...await original<any>(),
  subscribeToSpaceBlocks: mocks.blocks, saveSpaceBlock: mocks.saveBlock, deleteSpaceBlock: mocks.deleteBlock,
}));
vi.mock('../../services/ratingService', async original => ({ ...await original<any>(),
  subscribeToRatings: mocks.ratings, checkAutomaticMondayEmail: mocks.email,
  saveSpaceRating: mocks.saveRating, deleteSpaceRating: mocks.deleteRating,
}));
vi.mock('../../services/equipmentService', async original => ({ ...await original<any>(), subscribeToEquipment: mocks.equipment }));
vi.mock('../../services/authService', async original => ({ ...await original<any>(), subscribeToUsers: mocks.users }));
vi.mock('../../services/adminConfigService', async original => ({ ...await original<any>(),
  subscribeToAdminConfig: mocks.config, saveSpaceItem: mocks.saveSpace, reorderSpaces: mocks.reorderSpaces,
}));
beforeEach(() => {
  optimisticOverlay.clearAll();
  vi.clearAllMocks(); localStorage.clear();
  mocks.ratings.mockReturnValue(mocks.stopRatings); mocks.equipment.mockReturnValue(mocks.stopEquipment);
  mocks.users.mockReturnValue(vi.fn()); mocks.config.mockReturnValue(vi.fn());
});
afterEach(() => { optimisticOverlay.clearAll(); cleanup(); });

it('loads ratings only when requested and leaves automatic email checks disabled for readers', () => {
  const rows = [{ id: 'a' }] as any;
  const { rerender } = renderHook(({ enabled }) => useRatingsState(rows, { enabled, automaticEmailEnabled: false }),
    { initialProps: { enabled: false } });
  expect(mocks.ratings).not.toHaveBeenCalled(); expect(mocks.email).not.toHaveBeenCalled();
  rerender({ enabled: true }); expect(mocks.ratings).toHaveBeenCalledOnce(); expect(mocks.email).not.toHaveBeenCalled();
  rerender({ enabled: false }); expect(mocks.stopRatings).toHaveBeenCalledOnce();
});

it('defers equipment while keeping permission and calendar configuration listeners active', () => {
  const toast = vi.fn();
  const { rerender, unmount } = renderHook(({ equipmentEnabled, enabled }: { equipmentEnabled: boolean; enabled?: boolean }) =>
    useAdminConfig(null, toast, { equipmentEnabled, enabled }),
    { initialProps: { equipmentEnabled: false, enabled: true } });
  expect(mocks.equipment).not.toHaveBeenCalled(); expect(mocks.users).toHaveBeenCalledOnce(); expect(mocks.config).toHaveBeenCalledOnce();
  rerender({ equipmentEnabled: true, enabled: true }); expect(mocks.equipment).toHaveBeenCalledOnce();
  rerender({ equipmentEnabled: false, enabled: true }); expect(mocks.stopEquipment).toHaveBeenCalledOnce();
  unmount();
});

it('defers all admin configuration and user listeners when unauthenticated (enabled: false)', () => {
  const toast = vi.fn();
  renderHook(() => useAdminConfig(null, toast, { enabled: false, equipmentEnabled: false }));
  expect(mocks.users).not.toHaveBeenCalled();
  expect(mocks.config).not.toHaveBeenCalled();
  expect(mocks.equipment).not.toHaveBeenCalled();
});

it('waits for confirmed blocks and resubscribes after an error if the poller cannot retry', () => {
  mocks.blocks.mockImplementation(next => {
    next([], false);
    return vi.fn();
  });
  mocks.retry.mockReturnValue(false);
  const { result } = renderHook(() => useSpaceBlocks({ startDate: '2026-10-01' }));
  const [confirmFirst, failFirst] = mocks.blocks.mock.calls[0];
  expect(result.current.isBlocksReadReady).toBe(false);
  act(() => confirmFirst([], true));
  expect(result.current.isBlocksReadReady).toBe(true);
  act(() => failFirst(new Error('offline')));
  expect(result.current.blocksReadError).toBe(true);
  expect(result.current.isBlocksReadReady).toBe(false);

  act(() => result.current.retryBlocksRead());
  expect(mocks.retry).toHaveBeenCalledWith('bloqueos_espacios');
  expect(mocks.blocks).toHaveBeenCalledTimes(2);
  expect(result.current.blocksReadError).toBe(false);
  act(() => confirmFirst([], true));
  expect(result.current.isBlocksReadReady).toBe(false);
  act(() => mocks.blocks.mock.calls[1][0]([], true));
  expect(result.current.isBlocksReadReady).toBe(true);
});

it('optimistically updates spaces, space blocks, and ratings and rolls back cleanly on server error', async () => {
  // 1. Admin spaces optimistic save + rollback
  const initialSpace = { id: 'spc-1', name: 'SALA QA', category: 'Salas de Clases', iconName: 'Layers', color: '#2563eb', description: '', activo: false };
  mocks.config.mockImplementation((cb: any) => {
    cb({ spaces: [initialSpace] });
    return vi.fn();
  });
  let rejectSpace!: (err: Error) => void;
  mocks.saveSpace.mockReturnValueOnce(new Promise((_, rej) => { rejectSpace = rej; }));
  const admin = renderHook(() => useAdminConfig(null, vi.fn(), { enabled: true, equipmentEnabled: false }));
  expect(admin.result.current.spaces[0].activo).toBe(false);

  let spacePromise!: Promise<void>;
  act(() => {
    spacePromise = admin.result.current.handleSaveSpace({ ...initialSpace, activo: true });
  });
  expect(admin.result.current.spaces[0].activo).toBe(true);
  // spacesRef passed to saveSpaceItem stays strictly bound to confirmed spaces (activo: false)
  expect(mocks.saveSpace).toHaveBeenCalledWith({ ...initialSpace, activo: true }, [initialSpace]);
  await act(async () => {
    rejectSpace(new Error('Cambio de prueba denegado'));
    await expect(spacePromise).rejects.toThrow('Cambio de prueba denegado');
  });
  expect(admin.result.current.spaces[0].activo).toBe(false);

  // 2. Space blocks optimistic save + rollback
  const block = { id: 'blk-1', espacio: 'SALA 2', fechaInicio: '2026-10-10', fechaFin: '2026-10-12', todoElDia: true, motivo: 'Mantención', descripcion: 'Obras', activo: true, createdAt: '' };
  mocks.blocks.mockImplementation((next: any) => { next([], true); return vi.fn(); });
  let rejectBlock!: (err: Error) => void;
  mocks.saveBlock.mockReturnValueOnce(new Promise((_, rej) => { rejectBlock = rej; }));
  const blocksHook = renderHook(() => useSpaceBlocks({ startDate: '2026-10-01' }));
  let blockPromise!: Promise<any>;
  act(() => { blockPromise = blocksHook.result.current.handleSaveBlock(block); });
  expect(blocksHook.result.current.spaceBlocks).toHaveLength(1);
  await act(async () => {
    rejectBlock(new Error('Sin permisos'));
    await expect(blockPromise).rejects.toThrow('Sin permisos');
  });
  expect(blocksHook.result.current.spaceBlocks).toHaveLength(0);

  // 3. Ratings optimistic save + confirmed state update + rollback
  const rating = {
    id: 'rat-1', reservationId: 'res-1', espacio: 'SALA 2', fecha: '2026-10-01',
    tipoActividad: 'Cumpleaños', responsable: 'Vecino', auxiliarName: 'Aux',
    puntajeGeneral: 5, limpieza: 5, puntualidad: 5, cuidadoInstalaciones: 5, comportamiento: 5,
    huboDanos: false, dejoBasura: false, excedioHorario: false, observaciones: '', esCumpleanos: true, createdAt: '2026-10-01T18:00:00Z',
  };
  mocks.ratings.mockImplementation((cb: any) => { cb([]); return vi.fn(); });
  let resolveRating!: (saved: any) => void;
  mocks.saveRating.mockReturnValueOnce(new Promise(res => { resolveRating = res; }));
  const ratingsHook = renderHook(() => useRatingsState([], { enabled: true, automaticEmailEnabled: false }));
  let ratingPromise!: Promise<void>;
  act(() => { ratingPromise = ratingsHook.result.current.handleSaveRating(rating); });
  expect(ratingsHook.result.current.ratings).toHaveLength(1);
  await act(async () => {
    resolveRating({ ...rating, id: 'rat-confirmed' });
    await ratingPromise;
  });
  expect(ratingsHook.result.current.ratings.map(r => r.id)).toEqual(['rat-confirmed']);
});
