// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  usesDataApi: vi.fn(() => true),
  dataRequest: vi.fn(),
  getDocs: vi.fn(),
}));

vi.mock('../../firebase/gateway', () => ({
  usesDataApi: mocks.usesDataApi,
  dataRequest: mocks.dataRequest,
  getDocs: mocks.getDocs,
  collection: (_db: any, name: string) => ({ path: name }),
  orderBy: (f: string, d?: string) => ({ f, d }),
  limit: (n: number) => ({ n }),
  query: (ref: any) => ref,
}));

vi.mock('../../firebase/config', () => ({
  getDb: () => ({}),
}));

vi.mock('../reservationOperationJournal', () => ({
  readPendingOperations: vi.fn(async () => []),
}));

vi.mock('../storageService', () => ({
  getLocalStorageStats: () => ({ usedKb: 10, quotaKb: 5000, ratio: 0.002 }),
}));

import { readSystemDiagnostics } from '../systemMaintenanceService';

describe('systemMaintenanceService dual-mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses /api/maintenance/status with AbortSignal when usesDataApi() is true', async () => {
    mocks.usesDataApi.mockReturnValue(true);
    const serverStatus = {
      checkedAt: '2026-10-14T15:00:00Z',
      backups: [],
      limited: false,
      slotCleanup: { checkedAt: '2026-10-14T12:00:00Z', daysOld: 30, purgedCount: 4, ok: true },
      logs: [],
    };
    mocks.dataRequest.mockResolvedValueOnce(serverStatus);
    const diag = await readSystemDiagnostics();
    expect(mocks.dataRequest).toHaveBeenCalledWith('/api/maintenance/status', {}, expect.any(AbortSignal));
    expect(diag.remote?.slotCleanup?.purgedCount).toBe(4);
    expect(mocks.getDocs).not.toHaveBeenCalled();
  });

  it('falls back to client SDK queries and tolerates partial rejection when usesDataApi() is false', async () => {
    mocks.usesDataApi.mockReturnValue(false);
    mocks.getDocs
      .mockResolvedValueOnce({ docs: [{ id: 'b1', data: () => ({ timestamp: '2026-10-14T00:00:00Z', tipo: 'manual' }) }] })
      .mockRejectedValueOnce(new Error('audit denied'));
    const diag = await readSystemDiagnostics();
    expect(diag.remote).not.toBeNull();
    expect(diag.remote?.backups).toHaveLength(1);
    expect(diag.remote?.limited).toBe(true);
  });
});
