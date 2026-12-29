import express from 'express';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { registerBackupApi } from '../backupApi';

const adminUser = {
  username: 'admin',
  name: 'Admin',
  role: 'Administrador',
  passwordHash: 'private-secret',
};

async function withBackupApi(options: {
  getHotViewDocs?: (path: string, kind: 'document' | 'query', constraints?: unknown[]) => any[] | null;
  readConfirmedAccounts?: () => any[] | null;
}, run: (ctx: { post: () => Promise<any>; colGet: ReturnType<typeof vi.fn>; getAll: ReturnType<typeof vi.fn> }) => Promise<void>) {
  const colGet = vi.fn(async () => ({
    docs: [{ id: 'doc1', data: () => ({ id: 'doc1', nombre: 'from-db', passwordHash: 'secret' }) }],
  }));
  const getAll = vi.fn(async (...refs: any[]) =>
    refs.map((r) => ({
      id: r.path.split('/').at(-1),
      exists: true,
      data: () => (r.path.endsWith('/equipamiento') ? { items: [{ id: 'eq1' }] } : { data: [{ id: 'cfg1' }] }),
    })),
  );
  const db: any = {
    collection: vi.fn(() => ({ get: colGet })),
    doc: vi.fn((path: string) => ({ path })),
    getAll,
  };
  const sessions: any = {
    requireAuth: (req: any, _res: any, next: any) => {
      req.user = adminUser;
      next();
    },
  };
  const app = express();
  app.use(express.json());
  registerBackupApi(app, db, sessions, undefined, options);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async () => {
    const res = await fetch(`${base}/api/backups/snapshot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return { status: res.status, ...(await res.json()) };
  };
  try {
    await run({ post, colGet, getAll });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it('reuses all hot views and LiveAccountStore for /api/backups/snapshot with zero Firestore reads', async () => {
  await withBackupApi(
    {
      getHotViewDocs: (path) => {
        if (path === 'reservas') return [{ id: 'r1', data: { fecha: '2026-10-10' } }];
        if (path === 'calificaciones_espacios') return [{ id: 'c1', data: { puntaje: 5 } }];
        if (path === 'bloqueos_espacios') return [{ id: 'b1', data: { activo: true } }];
        if (path === 'configuracion_sistema') {
          return [
            { id: 'espacios', data: { data: [{ id: 'SALA_1' }] } },
            { id: 'tipos_prestamo', data: { data: [{ id: 'TP_1' }] } },
            { id: 'tipos_actividad', data: { data: [{ id: 'TA_1' }] } },
            { id: 'equipamiento', data: { items: [{ id: 'EQ_1' }] } },
          ];
        }
        return null;
      },
      readConfirmedAccounts: () => [adminUser],
    },
    async ({ post, colGet, getAll }) => {
      const resp = await post();
      expect(resp.status).toBe(200);
      expect(colGet).not.toHaveBeenCalled();
      expect(getAll).not.toHaveBeenCalled();
      expect(resp.reusedViews.sort()).toEqual([
        'bloqueos_espacios',
        'calificaciones_espacios',
        'configuracion_sistema',
        'reservas',
        'usuarios_sistema',
      ]);
      expect(resp.snapshot.reservas).toEqual([{ id: 'r1', fecha: '2026-10-10' }]);
      expect(resp.snapshot.usuarios[0].passwordHash).toBe('');
      expect(resp.snapshot.equipamiento).toEqual([{ id: 'EQ_1' }]);
    },
  );
});

it('falls back cleanly to direct Firestore reads when hot views are cold', async () => {
  await withBackupApi(
    { getHotViewDocs: () => null, readConfirmedAccounts: () => null },
    async ({ post, colGet, getAll }) => {
      const resp = await post();
      expect(resp.status).toBe(200);
      expect(resp.reusedViews).toEqual([]);
      expect(colGet).toHaveBeenCalledTimes(4);
      expect(getAll).toHaveBeenCalledTimes(1);
      expect(resp.snapshot.usuarios[0].passwordHash).toBe('');
      expect(resp.snapshot.equipamiento).toEqual([{ id: 'eq1' }]);
    },
  );
});
