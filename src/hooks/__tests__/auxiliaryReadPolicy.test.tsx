// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRatingsState } from '../useRatingsState';
import { useAdminConfig } from '../useAdminConfig';
import { useSpaceBlocks } from '../useSpaceBlocks';

const mocks = vi.hoisted(() => ({ ratings: vi.fn(), equipment: vi.fn(), users: vi.fn(), config: vi.fn(),
  stopRatings: vi.fn(), stopEquipment: vi.fn(), email: vi.fn(), blocks: vi.fn(), retry: vi.fn() }));
vi.mock('../../firebase/gateway', async original => ({ ...await original<any>(), retryDataViews: mocks.retry }));
vi.mock('../../services/spaceBlockService', async original => ({ ...await original<any>(), subscribeToSpaceBlocks: mocks.blocks }));
vi.mock('../../services/ratingService', async original => ({ ...await original<any>(),
  subscribeToRatings: mocks.ratings, checkAutomaticMondayEmail: mocks.email,
}));
vi.mock('../../services/equipmentService', async original => ({ ...await original<any>(), subscribeToEquipment: mocks.equipment }));
vi.mock('../../services/authService', async original => ({ ...await original<any>(), subscribeToUsers: mocks.users }));
vi.mock('../../services/adminConfigService', async original => ({ ...await original<any>(), subscribeToAdminConfig: mocks.config }));
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  mocks.ratings.mockReturnValue(mocks.stopRatings); mocks.equipment.mockReturnValue(mocks.stopEquipment);
  mocks.users.mockReturnValue(vi.fn()); mocks.config.mockReturnValue(vi.fn());
});
afterEach(cleanup);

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
