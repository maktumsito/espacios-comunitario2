// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  usesDataApi: vi.fn(() => true),
  dataRequest: vi.fn(),
  runTransaction: vi.fn(),
  getDoc: vi.fn(),
}));

vi.mock('../../firebase/gateway', () => ({
  usesDataApi: mocks.usesDataApi,
  dataRequest: mocks.dataRequest,
  runTransaction: mocks.runTransaction,
  getDoc: mocks.getDoc,
  doc: (_db: any, col: string, id: string) => ({ path: `${col}/${id}` }),
}));

vi.mock('../../firebase/config', () => ({
  getDb: () => ({}),
}));

import { readCakeStockClient, adjustCakeStockClient } from '../cakeStockService';

describe('cakeStockService dual-mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.usesDataApi.mockReturnValue(true);
  });

  it('reads cake stock through /api/reservations/cake-stock when usesDataApi() is true', async () => {
    mocks.dataRequest.mockResolvedValueOnce({ capacity: 30, available: 18 });
    const stock = await readCakeStockClient();
    expect(stock).toEqual({ capacity: 30, available: 18 });
    expect(mocks.dataRequest).toHaveBeenCalledWith('/api/reservations/cake-stock', {});
    expect(mocks.getDoc).not.toHaveBeenCalled();
  });

  it('adjusts cake stock through /api/reservations/cake-stock/adjust with operationId when usesDataApi() is true', async () => {
    mocks.dataRequest.mockResolvedValueOnce({ capacity: 35, available: 23 });
    const stock = await adjustCakeStockClient('op-cake-1', 5, '  Reposición  ');
    expect(stock).toEqual({ capacity: 35, available: 23 });
    expect(mocks.dataRequest).toHaveBeenCalledWith('/api/reservations/cake-stock/adjust', {
      operationId: 'op-cake-1',
      delta: 5,
      reason: 'Reposición',
    });
    expect(mocks.runTransaction).not.toHaveBeenCalled();
  });

  it('rejects non-integer or zero delta without making a request', async () => {
    await expect(adjustCakeStockClient('op-bad', 0, '')).rejects.toThrow();
    await expect(adjustCakeStockClient('op-bad-2', 1.5, '')).rejects.toThrow();
    expect(mocks.dataRequest).not.toHaveBeenCalled();
  });
});
