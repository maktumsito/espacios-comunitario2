import express from 'express';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { registerDataApi } from '../dataApi';
import { registerBackupMaintenanceApi } from '../backupMaintenanceApi';
import {
  EXTERNAL_ATTACHMENT_THRESHOLD,
  resolveReservationAttachment,
  writeReservations,
} from '../../src/services/reservationWriter';
import type { Reservation } from '../../src/types';

function createInMemoryFirestore(initialRows: [string, any][]) {
  const rows = new Map<string, any>(initialRows);
  const makeSnap = (path: string): any => ({
    id: path.split('/').at(-1),
    ref: { path },
    exists: rows.has(path),
    data: () => rows.get(path),
    get: (field: string) => rows.get(path)?.[field],
  });

  const makeQuery = (
    colPath: string,
    opts: {
      wheres: Array<[string, string, any]>;
      orders: Array<[string, 'asc' | 'desc']>;
      after?: any[];
      lim?: number;
    } = { wheres: [], orders: [] },
  ): any => ({
    path: colPath,
    select: () => makeQuery(colPath, opts),
    where: (field: string, op: string, value: any) =>
      makeQuery(colPath, { ...opts, wheres: [...opts.wheres, [field, op, value]] }),
    orderBy: (field: string, dir: 'asc' | 'desc' = 'asc') =>
      makeQuery(colPath, { ...opts, orders: [...opts.orders, [field, dir]] }),
    startAfter: (...values: any[]) =>
      makeQuery(colPath, { ...opts, after: values }),
    limit: (count: number) =>
      makeQuery(colPath, { ...opts, lim: count }),
    get: async () => {
      const prefix = `${colPath}/`;
      let entries = [...rows.entries()]
        .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .map(([path, data]) => ({ path, id: path.slice(prefix.length), data }));

      for (const [field, op, val] of opts.wheres) {
        entries = entries.filter((entry) => {
          const actual = field === '__name__' ? entry.id : entry.data?.[field];
          if (op === '==') return actual === val;
          if (op === '>=') return actual >= val;
          if (op === '<=') return actual <= val;
          if (op === 'in') return Array.isArray(val) && val.includes(actual);
          return true;
        });
      }

      if (opts.orders.length) {
        entries.sort((a, b) => {
          for (const [field, dir] of opts.orders) {
            const av = field === '__name__' ? a.id : a.data?.[field];
            const bv = field === '__name__' ? b.id : b.data?.[field];
            if (av === bv) continue;
            const cmp = av < bv ? -1 : 1;
            return dir === 'desc' ? -cmp : cmp;
          }
          return 0;
        });
      }

      if (opts.after && opts.orders.length) {
        entries = entries.filter((entry) => {
          for (let i = 0; i < opts.after!.length && i < opts.orders.length; i++) {
            const [field, dir] = opts.orders[i];
            const actual = field === '__name__' ? entry.id : entry.data?.[field];
            const cursorVal = opts.after![i];
            if (actual === cursorVal) continue;
            return dir === 'desc' ? actual < cursorVal : actual > cursorVal;
          }
          return false;
        });
      }

      if (opts.lim !== undefined) {
        entries = entries.slice(0, opts.lim);
      }
      const docs = entries.map((e) => makeSnap(e.path));
      return { docs, size: docs.length, empty: docs.length === 0 };
    },
  });

  const db: any = {
    rows,
    doc: (path: string) => ({
      path,
      id: path.split('/').at(-1),
      get: async () => makeSnap(path),
      set: async (data: any) => { rows.set(path, data); },
      delete: async () => { rows.delete(path); },
    }),
    collection: (path: string) => makeQuery(path),
    getAll: async (...refs: any[]) => refs.map((r) => makeSnap(r.path)),
    runTransaction: async (callback: any) => {
      const writes: Array<() => void> = [];
      const tx = {
        get: async (ref: any) => (typeof ref.get === 'function' ? ref.get() : makeSnap(ref.path)),
        create: (ref: any, data: any) => writes.push(() => rows.set(ref.path, data)),
        set: (ref: any, data: any) => writes.push(() => rows.set(ref.path, data)),
        update: (ref: any, data: any) => writes.push(() => rows.set(ref.path, { ...rows.get(ref.path), ...data })),
        delete: (ref: any) => writes.push(() => rows.delete(ref.path)),
      };
      const result = await callback(tx);
      writes.forEach((fn) => fn());
      return result;
    },
  };
  return db;
}

async function withServer(
  initialRows: [string, any][],
  run: (ctx: { post: (path: string, body: any) => Promise<any>; db: any }) => Promise<void>,
) {
  const db = createInMemoryFirestore(initialRows);
  const sessions: any = {
    requireAuth: (req: any, _res: any, next: any) => {
      req.user = { username: 'admin', name: 'Admin', role: 'Administrador', isMasterAdmin: true };
      next();
    },
    invalidateAccount: vi.fn(),
  };
  const app = express();
  app.use(express.json());
  const stop = registerDataApi(app, db, sessions);
  registerBackupMaintenanceApi(app, db, sessions);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: any) => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };
  try {
    await run({ post, db });
  } finally {
    stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Firestore query, pagination, light read, and external attachment optimizations', () => {
  it('supports validated startAfter cursor pagination on /api/data/read and rejects invalid cursors', async () => {
    await withServer(
      [
        ['audit_logs/a1', { timestamp: '2026-10-03T10:00:00Z', action: 'CREATE' }],
        ['audit_logs/a2', { timestamp: '2026-10-02T10:00:00Z', action: 'UPDATE' }],
        ['audit_logs/a3', { timestamp: '2026-10-02T10:00:00Z', action: 'UPDATE' }],
        ['audit_logs/a4', { timestamp: '2026-10-01T10:00:00Z', action: 'DELETE' }],
      ],
      async ({ post }) => {
        const page1 = await post('/api/data/read', {
          path: 'audit_logs',
          kind: 'query',
          constraints: [
            { type: 'orderBy', field: 'timestamp', direction: 'desc' },
            { type: 'orderBy', field: '__name__', direction: 'desc' },
            { type: 'limit', count: 2 },
          ],
        });
        expect(page1.status).toBe(200);
        expect(page1.docs.map((d: any) => d.id)).toEqual(['a1', 'a3']);

        const last = page1.docs[1];
        const page2 = await post('/api/data/read', {
          path: 'audit_logs',
          kind: 'query',
          constraints: [
            { type: 'orderBy', field: 'timestamp', direction: 'desc' },
            { type: 'orderBy', field: '__name__', direction: 'desc' },
            { type: 'startAfter', values: [last.data.timestamp, last.id] },
            { type: 'limit', count: 2 },
          ],
        });
        expect(page2.status).toBe(200);
        expect(page2.docs.map((d: any) => d.id)).toEqual(['a2', 'a4']);

        const invalidCursor = await post('/api/data/read', {
          path: 'audit_logs',
          kind: 'query',
          constraints: [{ type: 'startAfter', values: [{ forged: true }] }],
        });
        expect(invalidCursor.status).toBe(400);
      },
    );
  });

  it('supports light mode on /api/data/read and hydrates externalized attachments on full/single reads', async () => {
    const bigPdf = 'data:application/pdf;base64,' + 'A'.repeat(20_000);
    await withServer(
      [
        [
          'reservas/r_inline',
          {
            id: 'r_inline',
            fecha: '2026-11-10',
            cartaCompromisoAdjunta: {
              name: 'inline.pdf',
              type: 'application/pdf',
              size: 1200,
              uploadedAt: '2026-11-01T00:00:00Z',
              dataUrl: 'data:application/pdf;base64,' + 'B'.repeat(900),
            },
          },
        ],
        [
          'reservas/r_ext',
          {
            id: 'r_ext',
            fecha: '2026-11-11',
            cartaCompromisoAdjunta: {
              name: 'externa.pdf',
              type: 'application/pdf',
              size: 20000,
              uploadedAt: '2026-11-01T00:00:00Z',
              dataUrl: '',
              storedExternally: true,
            },
          },
        ],
        [
          'reservas/r_ext/adjuntos/carta_compromiso',
          {
            name: 'externa.pdf',
            type: 'application/pdf',
            size: 20000,
            uploadedAt: '2026-11-01T00:00:00Z',
            dataUrl: bigPdf,
          },
        ],
      ],
      async ({ post }) => {
        const lightList = await post('/api/data/read', {
          path: 'reservas',
          kind: 'query',
          light: true,
        });
        expect(lightList.status).toBe(200);
        expect(lightList.docs.find((d: any) => d.id === 'r_inline').data.cartaCompromisoAdjunta.dataUrl).toBe('');
        expect(lightList.docs.find((d: any) => d.id === 'r_ext').data.cartaCompromisoAdjunta.dataUrl).toBe('');

        const singleDoc = await post('/api/data/read', {
          path: 'reservas/r_ext',
          kind: 'document',
        });
        expect(singleDoc.status).toBe(200);
        expect(singleDoc.docs[0].data.cartaCompromisoAdjunta.dataUrl).toBe(bigPdf);

        const fullBackupRead = await post('/api/data/read', {
          path: 'reservas',
          kind: 'query',
        });
        expect(fullBackupRead.status).toBe(200);
        expect(fullBackupRead.docs.find((d: any) => d.id === 'r_ext').data.cartaCompromisoAdjunta.dataUrl).toBe(bigPdf);
        expect(fullBackupRead.docs.find((d: any) => d.id === 'r_inline').data.cartaCompromisoAdjunta.dataUrl).toContain('BBBB');
      },
    );
  });

  it('paginates /api/security/audit-logs and /api/maintenance/status with deterministic cursors', async () => {
    await withServer(
      [
        ['security_audit_logs/s1', { timestamp: '2026-10-03T10:00:00Z', eventType: 'LOGIN' }],
        ['security_audit_logs/s2', { timestamp: '2026-10-02T10:00:00Z', eventType: 'LOGIN' }],
        ['security_audit_logs/s3', { timestamp: '2026-10-01T10:00:00Z', eventType: 'LOGIN' }],
        ['copias_seguridad/b1', { timestamp: '2026-10-03T00:00:00Z', tipo: 'manual', totalReservas: 10 }],
        ['copias_seguridad/b2', { timestamp: '2026-10-02T00:00:00Z', tipo: 'manual', totalReservas: 9 }],
        ['copias_seguridad/b3', { timestamp: '2026-10-01T00:00:00Z', tipo: 'manual', totalReservas: 8 }],
      ],
      async ({ post }) => {
        const secPage1 = await post('/api/security/audit-logs', { limit: 2 });
        expect(secPage1.status).toBe(200);
        expect(secPage1.logs.map((l: any) => l.id)).toEqual(['s1', 's2']);
        expect(secPage1.hasMore).toBe(true);
        expect(secPage1.nextCursor).toEqual({ timestamp: '2026-10-02T10:00:00Z', id: 's2' });

        const secPage2 = await post('/api/security/audit-logs', { limit: 2, cursor: secPage1.nextCursor });
        expect(secPage2.status).toBe(200);
        expect(secPage2.logs.map((l: any) => l.id)).toEqual(['s3']);
        expect(secPage2.hasMore).toBe(false);
        expect(secPage2.nextCursor).toBeNull();

        const bkpPage1 = await post('/api/maintenance/status', { limit: 2 });
        expect(bkpPage1.status).toBe(200);
        expect(bkpPage1.backups.map((b: any) => b.id)).toEqual(['b1', 'b2']);
        expect(bkpPage1.hasMore).toBe(true);

        const bkpPage2 = await post('/api/maintenance/status', { limit: 2, cursor: bkpPage1.nextCursor });
        expect(bkpPage2.status).toBe(200);
        expect(bkpPage2.backups.map((b: any) => b.id)).toEqual(['b3']);
        expect(bkpPage2.hasMore).toBe(false);

        const badCursor = await post('/api/maintenance/status', { cursor: { timestamp: '2026-10-01', id: '../bad' } });
        expect(badCursor.status).toBe(400);
      },
    );
  });

  it('externalizes >16KB commitment letters on write, preserves them across light edits, and cleans up on removal/delete', async () => {
    const db = createInMemoryFirestore([]);
    const heavyDataUrl = 'data:application/pdf;base64,' + 'A'.repeat(EXTERNAL_ATTACHMENT_THRESHOLD + 500);
    const baseRow: Reservation = {
      id: 'res-heavy-1',
      fecha: '2026-11-20',
      horaInicio: '10:00',
      horaFin: '11:00',
      espacio: 'SALA 2',
      responsable: 'María Pérez',
      tipoActividad: 'Taller',
      descripcion: 'Actividad con carta pesada',
      actividadRecurrente: 'No',
      estado: 'activa',
      version: 0,
      cartaCompromisoAdjunta: {
        name: 'carta_firmada.pdf',
        type: 'application/pdf',
        size: 18_000,
        uploadedAt: '2026-11-01T12:00:00Z',
        dataUrl: heavyDataUrl,
      },
    };

    const serverHooks = { before: async () => () => {} };
    const created = await writeReservations(db, [baseRow], (r) => r, {
      operationId: 'op-heavy-create',
      intent: 'create',
      serverHooks,
    });
    expect(created.confirmedIds).toEqual(['res-heavy-1']);

    // Main reservation doc stores metadata only + storedExternally flag
    const storedMain = db.rows.get('reservas/res-heavy-1');
    expect(storedMain.cartaCompromisoAdjunta.dataUrl).toBe('');
    expect(storedMain.cartaCompromisoAdjunta.storedExternally).toBe(true);
    // Heavy payload lives in subcollection
    const storedSub = db.rows.get('reservas/res-heavy-1/adjuntos/carta_compromiso');
    expect(storedSub.dataUrl).toBe(heavyDataUrl);

    // Lightweight metadata edit preserves external attachment without failing validation
    const resolved = resolveReservationAttachment(
      { ...baseRow, version: 1, cartaCompromisoAdjunta: { ...baseRow.cartaCompromisoAdjunta!, dataUrl: '' } },
      storedMain,
    );
    expect(resolved?.storedExternally).toBe(true);

    const edited = await writeReservations(
      db,
      [
        {
          ...baseRow,
          version: 1,
          descripcion: 'Editada desde lista liviana',
          cartaCompromisoAdjunta: { ...baseRow.cartaCompromisoAdjunta!, dataUrl: '', storedExternally: true },
        },
      ],
      (r) => r,
      { operationId: 'op-heavy-edit', intent: 'update', serverHooks },
    );
    expect(edited.confirmedIds).toEqual(['res-heavy-1']);
    expect(db.rows.get('reservas/res-heavy-1/adjuntos/carta_compromiso').dataUrl).toBe(heavyDataUrl);

    // Deleting reservation removes the external attachment subdoc too
    const deleted = await writeReservations(db, [], (r) => r, {
      operationId: 'op-heavy-delete',
      deletedIds: ['res-heavy-1'],
      expectedVersions: { 'res-heavy-1': 2 },
      serverHooks,
    });
    expect(deleted.deletedIds).toEqual(['res-heavy-1']);
    expect(db.rows.has('reservas/res-heavy-1')).toBe(false);
    expect(db.rows.has('reservas/res-heavy-1/adjuntos/carta_compromiso')).toBe(false);
  });
});
