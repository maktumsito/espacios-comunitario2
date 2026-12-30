import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import {
  initializeApp as clientApp,
  deleteApp as deleteClient,
} from "firebase/app";
import {
  getFirestore as clientDb,
  connectFirestoreEmulator,
  doc,
  setDoc,
  getDoc,
  terminate,
} from "firebase/firestore";
import {
  getAuth,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
} from "firebase/auth";
import { AppSessions } from "../appSession";
import { hashPassword } from "../passwords";
import { accountId, registerDataApi } from "../dataApi";
import { registerReservationApi, readAudit, commitTrusted } from "../reservationApi";
import { registerBackupApi } from "../backupApi";
import { registerBackupMaintenanceApi } from '../backupMaintenanceApi';
import { claimDelivery, startDelivery, finishDelivery } from "../deliveryLease";
import { backupChecksum } from "../../src/utils/backupIntegrity";
import { isChileanHoliday } from "../../src/utils/holidayUtils";
import { cakeEmail, dispatchCakeNotices } from '../reservationCakes';

const enabled = process.env.FIRESTORE_EMULATOR_HOST === "127.0.0.1:8087";
describe.skipIf(!enabled)(
  "trusted API with real rules and transactions",
  () => {
    const app = initializeApp(
        { projectId: "demo-espacios" },
        "trusted-api-test",
      ),
      db = getFirestore(app);
    const sdkApp = clientApp(
        { projectId: "demo-espacios", apiKey: "local-only" },
        "denied-sdk-test",
      ),
      sdk = clientDb(sdkApp);
    connectFirestoreEmulator(sdk, "127.0.0.1", 8087);
    const accounts = new AppSessions(async (name) => {
      const s = await db.doc(`usuarios_sistema/${accountId(name)}`).get();
      return s.exists ? (s.data() as any) : null;
    }, "synthetic-trusted-server-secret-32-characters");
    const api = express();
    api.use(express.json({ limit: "50mb" }));
    accounts.register(api);
    const stop = registerDataApi(api, db, accounts);
    registerReservationApi(api, db, accounts);
    registerBackupApi(api, db, accounts);
    registerBackupMaintenanceApi(api, db, accounts);
    let server: ReturnType<typeof api.listen>,
      base: string,
      editor: string,
      reader: string;
    const row = (id: string, date = "2026-10-13") => ({
      id,
      fecha: date,
      horaInicio: "10:00",
      horaFin: "11:00",
      espacio: "SALA 2",
      responsable: "Synthetic",
      tipoActividad: "Taller",
      descripcion: "Synthetic",
      actividadRecurrente: "No",
      estado: "activa",
      terminaDiaSiguiente: false,
      version: 0,
    });
    const post = async (path: string, body: any, token = editor) => {
      const r = await fetch(base + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      return { status: r.status, ...(await r.json()) };
    };
    beforeAll(async () => {
      server = api.listen(0, "127.0.0.1");
      await new Promise<void>((r) => server.once("listening", r));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    beforeEach(async () => {
      await fetch(
        "http://127.0.0.1:8087/emulator/v1/projects/demo-espacios/databases/(default)/documents",
        { method: "DELETE" },
      );
      const passwordHash = await hashPassword("Synthetic-only-123!");
      await db
        .doc("usuarios_sistema/editor")
        .set({
          username: "editor",
          name: "Editor",
          role: "Administrador",
          isMasterAdmin: true,
          passwordHash,
        });
      await db
        .doc("usuarios_sistema/reader")
        .set({
          username: "reader",
          name: "Reader",
          role: "Auxiliar",
          passwordHash,
          canCreateReservations: false,
          canEditReservations: false,
          canDeleteReservations: false,
        });
      editor = (
        await post(
          "/api/auth/session",
          { username: "editor", password: "Synthetic-only-123!" },
          "",
        )
      ).token;
      reader = (
        await post(
          "/api/auth/session",
          { username: "reader", password: "Synthetic-only-123!" },
          "",
        )
      ).token;
    }, 30000);
    afterAll(async () => {
      stop();
      await new Promise<void>((r) => server.close(() => r()));
      await terminate(sdk);
      await deleteClient(sdkApp);
      await db.terminate();
      await deleteApp(app);
    });
    it('confirms actual attendance separately from planned participants and rejects a stale update', async () => {
      const original = { ...row('attendance-versioned', '2099-10-13'), cantidadParticipantes: 15, realizada: 'Pendiente' };
      const created = await post('/api/reservations/commit', {
        reservations: [original],
        options: { operationId: 'attendance-seed', intent: 'create' },
      });
      expect(created.result.confirmedIds).toEqual([original.id]);
      const saved = created.result.reservations[0];
      const attendance = {
        registradoPor: 'Editor', fechaHora: '2099-10-13T15:00:00Z',
        estado: 'S\u00ed', participantesReales: 19, notas: 'Registro de prueba',
      };
      const update = (operationId: string, count: number) => post('/api/reservations/commit', {
        reservations: [{ ...saved, realizada: attendance.estado, checkInRegistro: { ...attendance, participantesReales: count } }],
        options: { operationId, intent: 'update', expectedVersions: { [original.id]: saved.version } },
      });
      const recorded = await update('attendance-confirmed', 19);
      expect(recorded.result.confirmedIds).toEqual([original.id]);
      const rejected = await update('attendance-stale', 21);
      expect(rejected.result.confirmedIds).toEqual([]);
      expect(rejected.discardPending).toBe(true);
      expect((await db.doc('reservas/' + original.id).get()).data()).toMatchObject({
        cantidadParticipantes: 15,
        realizada: attendance.estado,
        checkInRegistro: attendance,
      });
    });

    it('preserves a signed letter from lightweight cache through trusted commits and full backup reads', async () => {
      const letter = { name: 'carta.pdf', type: 'application/pdf', size: 600, uploadedAt: '2026-11-01', dataUrl: 'data:application/pdf;base64,' + 'a'.repeat(800) };
      const seed = await post('/api/reservations/commit', { reservations: [{ ...row('letter', '2099-10-13'), cartaCompromisoAdjunta: letter }], options: { operationId: 'letter-seed' } });
      expect(seed.status).toBe(200);
      const query = { path: 'reservas', kind: 'query', light: true };
      const listed = await post('/api/data/listen-batch', { queries: [query] });
      const cached = { id: 'letter', ...listed.results[0].docs[0].data };
      expect(cached.cartaCompromisoAdjunta.dataUrl).toBe('');
      const edited = await post('/api/reservations/commit', { reservations: [{ ...cached, descripcion: 'Editada desde caché' }], options: { operationId: 'letter-edit' } });
      expect(edited.status).toBe(200);
      expect((await db.doc('reservas/letter').get()).data()!.cartaCompromisoAdjunta).toEqual(letter);
      const backupRead = await post('/api/data/read', { path: 'reservas', kind: 'query' });
      expect(backupRead.docs[0].data.cartaCompromisoAdjunta).toEqual(letter);
      const missingFile = await post('/api/reservations/commit', { reservations: [{ ...cached, id: 'new-letter', version: 0 }], options: { operationId: 'letter-invalid' } });
      expect(missingFile.error).toMatch(/carta/i);
      expect(missingFile.discardPending).toBe(true);
      expect((await db.doc('reservas/new-letter').get()).exists).toBe(false);
      const replacement = { ...letter, uploadedAt: '2026-11-02', dataUrl: 'data:application/pdf;base64,bmV3' };
      const replaced = await post('/api/reservations/commit', { reservations: [{ ...edited.result.reservations[0], cartaCompromisoAdjunta: replacement }], options: { operationId: 'letter-replace' } });
      expect(replaced.error).toBeUndefined();
      const staleLetter = await post('/api/reservations/commit', { reservations: [{ ...cached, version: replaced.result.reservations[0].version }], options: { operationId: 'letter-stale' } });
      expect(staleLetter.error).toMatch(/carta/i);
      expect((await db.doc('reservas/letter').get()).data()!.cartaCompromisoAdjunta).toEqual(replacement);
      const removed = { ...replaced.result.reservations[0] };
      delete removed.cartaCompromisoAdjunta;
      const removal = await post('/api/reservations/commit', { reservations: [removed], options: { operationId: 'letter-remove' } });
      expect(removal.status).toBe(200);
      expect((await db.doc('reservas/letter').get()).data()!.cartaCompromisoAdjunta).toBeUndefined();
      const serializedBackup = JSON.stringify(backupRead.docs[0].data);
      const restored = await post('/api/reservations/commit', { reservations: [{ ...JSON.parse(serializedBackup), id: 'letter', version: removal.result.reservations[0].version }], options: { operationId: 'letter-restore' } });
      expect(restored.error).toBeUndefined();
      expect((await db.doc('reservas/letter').get()).data()!.cartaCompromisoAdjunta).toEqual(letter);
    });
    const cake = (id: string, date: string, cantidadTortas: number) => ({
      ...row(id, date), tipoActividad: 'ACTIVIDAD MUNICIPAL', descripcion: 'Celebración municipal', cantidadTortas,
    });
    const commit = (operationId: string, reservations: any[], options = {}) =>
      post('/api/reservations/commit', { reservations, options: { operationId, ...options } });
    const cakeStock = () => post('/api/reservations/cake-stock', {});

    it('respects gzip preferences and preserves the reservation list', async () => {
      await db.doc('reservas/encoding').set({ ...row('encoding'), descripcion: 'a'.repeat(3000) });
      const read = (encoding: string) => fetch(base + '/api/data/read', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + editor, 'Content-Type': 'application/json', 'Accept-Encoding': encoding },
        body: JSON.stringify({ path: 'reservas', kind: 'query' }),
      });
      const compressed = await read('gzip');
      const plain = await read('gzip;q=0, identity;q=1');
      expect(compressed.headers.get('content-encoding')).toBe('gzip');
      expect(plain.headers.get('content-encoding')).toBeNull();
      expect(await plain.json()).toEqual(await compressed.json());
      expect((await read('identity;q=0, gzip;q=0')).status).toBe(406);
    });

    it('stores physical stock by location and protects entered quantities', async () => {
      expect(await post('/api/inventario/lugares', {}, reader)).toMatchObject({ status: 403 });
      expect(await post('/api/inventario/lugares', {})).toMatchObject({ locations: [] });
      const create = (name: string) => post('/api/inventario/crear-lugar', { name });
      const { location: storage } = await create('Bodega principal');
      const { location: office } = await create('Oficina');
      expect(await create(' BODEGA  PRINCIPAL ')).toMatchObject({ status: 200, location: storage });
      expect(await post('/api/inventario/lugares', {})).toMatchObject({ locations: [storage, office] });

      const save = (quantity: number, previousQuantity: number | null, locationId = storage.id) =>
        post('/api/inventario/guardar-articulo', { locationId, name: 'Sillas', quantity, previousQuantity });
      expect(await save(-1, null)).toMatchObject({ status: 400 });
      expect(await save(12, null, 'f'.repeat(64))).toMatchObject({ status: 404 });
      expect(await save(12, null)).toMatchObject({ status: 200, item: { name: 'Sillas', quantity: 12 } });
      expect(await save(12, null)).toMatchObject({ status: 200 });
      expect(await save(4, null, office.id)).toMatchObject({ status: 200 });
      expect(await save(0, 12)).toMatchObject({ status: 200 });
      expect(await save(3, 12)).toMatchObject({ status: 409 });
      expect(await post('/api/inventario/articulos', { locationId: storage.id }))
        .toMatchObject({ items: [{ name: 'Sillas', quantity: 0 }] });
      expect(await post('/api/inventario/articulos', { locationId: office.id }))
        .toMatchObject({ items: [{ name: 'Sillas', quantity: 4 }] });

      const removal = { locationId: storage.id, generation: storage.generation };
      expect(await post('/api/inventario/eliminar-lugar', removal, reader)).toMatchObject({ status: 403 });
      expect(await post('/api/inventario/eliminar-lugar', removal)).toMatchObject({ status: 200 });
      expect(await post('/api/inventario/eliminar-lugar', removal)).toMatchObject({ status: 200 });
      expect(await post('/api/inventario/lugares', {})).toMatchObject({ locations: [office] });
      expect(await post('/api/inventario/articulos', removal)).toMatchObject({ status: 404 });
      expect(await save(2, 0)).toMatchObject({ status: 404 });
      const { location: recreated } = await create('Bodega principal');
      const newPlace = { locationId: recreated.id, generation: recreated.generation };
      expect(recreated.generation).not.toBe(storage.generation);
      expect(await post('/api/inventario/eliminar-lugar', removal)).toMatchObject({ status: 409 });
      expect(await save(2, 0)).toMatchObject({ status: 409 });
      expect(await post('/api/inventario/articulos', newPlace)).toMatchObject({ status: 200, items: [] });
      expect(await post('/api/inventario/guardar-articulo', {
        ...newPlace, name: 'Sillas', quantity: 5, previousQuantity: null,
      })).toMatchObject({ status: 200, item: { quantity: 5 } });
      expect(await post('/api/inventario/articulos', newPlace))
        .toMatchObject({ items: [{ name: 'Sillas', quantity: 5 }] });

      const alert = (minimumQuantity: number | null, previousMinimumQuantity: number | null, quantity = 5) =>
        post('/api/inventario/guardar-articulo', {
          ...newPlace, name: 'Sillas', quantity, previousQuantity: quantity,
          minimumQuantity, previousMinimumQuantity,
        });
      expect(await alert(-1, null)).toMatchObject({ status: 400 });
      expect(await alert(5, null)).toMatchObject({ status: 200, item: { minimumQuantity: 5 } });
      expect(await alert(0, null)).toMatchObject({ status: 409 });
      expect(await alert(0, 5)).toMatchObject({ status: 200, item: { minimumQuantity: 0 } });
      expect(await post('/api/inventario/guardar-articulo', {
        ...newPlace, name: 'Sillas', quantity: 0, previousQuantity: 5,
      })).toMatchObject({ status: 200, item: { quantity: 0, minimumQuantity: 0 } });
      expect(await post('/api/inventario/articulos', newPlace))
        .toMatchObject({ items: [{ quantity: 0, minimumQuantity: 0 }] });
      expect(await alert(null, 0, 0)).toMatchObject({ status: 200, item: { minimumQuantity: null } });
    });

    it('checks the type, integer quantity and inclusive dates, and sends one notice for several dates and spaces', async () => {
      expect(await cakeStock()).toMatchObject({ available: 15 });
      for (const invalid of [
        cake('too_early', '2026-11-14', 1),
        cake('too_late', '2027-11-16', 1),
        cake('decimal', '2027-11-15', 1.5),
        { ...cake('wrong_type', '2027-11-15', 1), tipoActividad: 'TALLER MUNICIPAL' },
      ]) {
        expect(await commit(invalid.id, [invalid])).toHaveProperty('error', expect.any(String));
      }
      const first = { ...cake('cake_first', '2026-11-15', 2), serieRecurrente: 'cakes' };
      const last = { ...cake('cake_last', '2027-11-15', 3), serieRecurrente: 'cakes' };
      const otherSpace = { ...first, id: 'cake_other_space', espacio: 'SALA 3', cantidadTortas: 0 };
      expect(await commit('duplicated_date', [first, { ...otherSpace, cantidadTortas: 1 }])).toHaveProperty('error', expect.stringContaining('esta fecha'));
      expect(await cakeStock()).toMatchObject({ available: 15 });
      expect(await commit('cake_dates', [first, otherSpace, last])).not.toHaveProperty('error');
      expect(await commit('cake_dates', [first, otherSpace, last])).not.toHaveProperty('error');
      expect(await cakeStock()).toMatchObject({ available: 10 });
      const send = vi.fn(async (_email: ReturnType<typeof cakeEmail>) => ({ success: true, messageId: 'simulated-gmail-id' }));
      await Promise.all([dispatchCakeNotices(db, send), dispatchCakeNotices(db, send)]);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toMatchObject({
        to: ['p.flores@lascondes.cl', 'cshute@lascondes.cl', 'magomez@lascondes.cl'],
        bodyText: expect.stringMatching(/15\/11\/2026\nReserva creada por: Editor\nTortas solicitadas en este registro: 2[\s\S]*15\/11\/2027\nReserva creada por: Editor\nTortas solicitadas en este registro: 3[\s\S]*Total solicitado en este registro: 5\nTortas que quedan en stock: 10 de 15/),
      });
    });

    it('serializes competing assignments, returns cakes and rejects a restore without stock', async () => {
      const assigned = cake('initial_cakes', '2026-11-15', 14);
      expect(await commit('reserve_14', [assigned])).not.toHaveProperty('error');
      const results = await Promise.all([
        commit('compete_one', [cake('competitor_one', '2027-11-15', 1)]),
        commit('compete_two', [{ ...cake('competitor_two', '2027-11-15', 1), espacio: 'SALA 3' }]),
      ]);
      expect(results.filter(result => result.error)).toEqual([
        expect.objectContaining({ error: expect.stringContaining('Saldo actual: 0') }),
      ]);
      expect(await cakeStock()).toMatchObject({ available: 0 });
      expect(await commit('reduce_cakes', [{ ...assigned, cantidadTortas: 13, version: 1 }])).not.toHaveProperty('error');
      expect(await cakeStock()).toMatchObject({ available: 1 });
      expect(await commit('cancel_cakes', [{ ...assigned, cantidadTortas: 13, estado: 'cancelada', version: 2 }])).not.toHaveProperty('error');
      expect(await cakeStock()).toMatchObject({ available: 14 });
      expect(await commit('assign_returned_cakes', [cake('replacement_cakes', '2027-11-12', 14)])).not.toHaveProperty('error');
      expect(await commit('restore_without_stock', [], { restoreLogId: 'AUDIT_OP_cancel_cakes' }))
        .toHaveProperty('error', expect.stringContaining('Saldo actual: 0'));
      expect(await cakeStock()).toMatchObject({ available: 0 });
      const send = vi.fn(async () => ({ success: true }));
      await dispatchCakeNotices(db, send);
      expect(send).toHaveBeenCalledTimes(5);
    });

    it('reports cake assignment changes, retries definite failures and holds uncertain deliveries for review', async () => {
      const original = cake('moving_cakes', '2027-11-10', 2);
      const moved = { ...original, fecha: '2027-11-11', version: 1 };
      expect(await commit('assign_cakes', [original])).not.toHaveProperty('error');
      expect(await commit('move_cakes', [moved])).not.toHaveProperty('error');
      expect(await commit('increase_cakes', [{ ...moved, version: 2, cantidadTortas: 4 }])).not.toHaveProperty('error');
      expect(await commit('move_past_campaign', [{ ...moved, version: 3, fecha: '2027-11-16', cantidadTortas: 4 }])).not.toHaveProperty('error');
      expect(await cakeStock()).toMatchObject({ available: 15 });
      const saved = await db.doc('reservas/moving_cakes').get();
      expect(saved.data()).not.toHaveProperty('cantidadTortas');

      const retry = db.doc('_reservation_cake_mail/reservation-assign_cakes');
      const uncertain = db.doc('_reservation_cake_mail/reservation-increase_cakes');
      const send = vi.fn(async (email: ReturnType<typeof cakeEmail>) => ({
        success: false, safeToRetry: email.bodyText.includes('10/11/2027'),
      }));
      await dispatchCakeNotices(db, send);
      expect(send).toHaveBeenCalledTimes(3);
      expect((await retry.get()).data()).toMatchObject({ state: 'pending', available: 13 });
      expect((await uncertain.get()).data()).toMatchObject({ state: 'needs_reconciliation', available: 11 });
      expect(send.mock.calls.find(([email]) => email.bodyText.includes('11/11/2027') && email.bodyText.includes('Tortas solicitadas'))?.[0].bodyText)
        .toContain('11/11/2027\nReserva creada por: Editor\nTortas solicitadas en este registro: 2');
      expect(send.mock.calls.find(([email]) => email.bodyText.includes('Tortas devueltas al stock'))?.[0].bodyText)
        .toContain('Tortas devueltas al stock: 4\nTortas asignadas antes: 4\nTortas asignadas ahora: 0');
      await retry.update({ nextAttemptAt: 0 });
      const deliver = vi.fn(async () => ({ success: true }));
      await dispatchCakeNotices(db, deliver);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect((await retry.get()).data()).toMatchObject({ state: 'sent' });
    });

    it('updates administrative cake stock immediately and queues one email per addition or removal', async () => {
      const adjust = (operationId: string, delta: number, token = editor) =>
        post('/api/reservations/cake-stock/adjust', { operationId, delta, reason: '' }, token);
      expect(await adjust('denied', 5, reader)).toMatchObject({ status: 403 });
      expect(await adjust('added', 5)).toMatchObject({ capacity: 20, available: 20 });
      expect(await adjust('added', 5)).toMatchObject({ capacity: 20, available: 20 });
      expect(await commit('use_added', [cake('large_cake_order', '2027-11-12', 17)])).not.toHaveProperty('error');
      expect(await cakeStock()).toMatchObject({ capacity: 20, available: 3 });
      expect(await adjust('too_many', -4)).toMatchObject({ status: 409 });
      expect(await adjust('removed', -2)).toMatchObject({ capacity: 18, available: 1 });
      expect(await cakeStock()).toMatchObject({ capacity: 18, available: 1 });
      const send = vi.fn(async (_email: ReturnType<typeof cakeEmail>) => ({ success: true }));
      await dispatchCakeNotices(db, send);
      const emails = send.mock.calls.map(([email]) => email);
      expect(emails).toHaveLength(3);
      expect(emails).toContainEqual(expect.objectContaining({
        subject: 'Ajuste de stock de tortas',
        bodyText: 'Ajuste de stock realizado por: Editor\nTortas agregadas al stock: 5\nTortas que quedan en stock: 20 de 20.',
      }));
      expect(emails).toContainEqual(expect.objectContaining({
        subject: 'Ajuste de stock de tortas',
        bodyText: 'Ajuste de stock realizado por: Editor\nTortas retiradas del stock: 2\nTortas que quedan en stock: 1 de 18.',
      }));
    });

    it('saves 75 recurring sessions from March to November 2027 and resumes without duplicates', async () => {
      const dates: string[] = [];
      for (let day = new Date('2027-03-01T12:00:00Z'); day <= new Date('2027-11-30T12:00:00Z'); day.setUTCDate(day.getUTCDate() + 1)) {
        const date = day.toISOString().slice(0, 10);
        if ([2, 4].includes(day.getUTCDay()) && !isChileanHoliday(date)) dates.push(date);
      }
      const rows = dates.slice(0, 75).map((date, i) => ({
        ...row(`recurring-2027-${i}`, date), actividadRecurrente: 'Sí',
        serieRecurrente: 'SER_2027_MAR_NOV', recurrenteId: 'SER_2027_MAR_NOV',
      }));
      expect(rows).toHaveLength(75);
      expect(rows[0].fecha).toMatch(/^2027-03/);
      expect(rows.at(-1)!.fecha).toMatch(/^2027-11/);
      const payload = { reservations: rows, options: { operationId: 'recurring-2027', intent: 'create' } };
      const saved = await post('/api/reservations/commit', payload);
      expect(saved.error).toBeUndefined();
      expect(saved.result.pendingIds).toEqual([]);
      expect(saved.result.confirmedIds).toHaveLength(75);
      const retry = await post('/api/reservations/commit', payload);
      expect(retry.error).toBeUndefined();
      expect(retry.result.confirmedIds).toHaveLength(75);
      expect((await db.collection('reservas').get()).size).toBe(75);
      expect((await db.collection('schedule_slots').get()).size).toBe(75);
      for (const snapshot of (await db.collection('reservas').get()).docs)
        expect(snapshot.data().version).toBe(1);
      const audit = await readAudit(db, 'AUDIT_OP_recurring-2027');
      expect(audit.newState).toHaveLength(75);
    }, 30000);
    it('allows only one of two concurrent clients through the authenticated API', async () => {
      const outcomes = await Promise.all(['client-api-one', 'client-api-two'].map(id => post('/api/reservations/commit', {
        reservations: [row(id)], options: { operationId: id, intent: 'create' },
      })));
      expect(outcomes.filter(result => !result.error && result.result?.confirmedIds.length === 1)).toHaveLength(1);
      expect(outcomes.filter(result => result.error)).toHaveLength(1);
      expect(outcomes.find(result => result.error)?.error).toMatch(/conflicto|reservó/i);
      const saved = await db.collection('reservas').get();
      expect(saved.size).toBe(1);
      const slot = await db.doc('schedule_slots/2026-10-13_SALA%202').get();
      expect(slot.data()?.bookings.map((booking: any) => booking.id)).toEqual([saved.docs[0].id]);
    }, 30000);
    it('requires the server for reservations and slots, even for a verified manager', async () => {
      const directApp = clientApp({ projectId: 'demo-espacios', apiKey: 'local-only' }, 'direct-permissions-test');
      const directDb = clientDb(directApp);
      const auth = getAuth(directApp);
      connectFirestoreEmulator(directDb, '127.0.0.1', 8087);
      connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      const email = `direct-${crypto.randomUUID()}@example.test`;
      const profile = db.doc(`usuarios_sistema/${email.replace('@', '%40').replaceAll('.', '_')}`);
      try {
        const { user } = await createUserWithEmailAndPassword(auth, email, 'Synthetic-only-123!');
        await getAdminAuth(app).updateUser(user.uid, { emailVerified: true });
        await user.getIdToken(true);
        await profile.set({ role: 'Coordinador', email, estado: 'Activo', canCreateReservations: true });
        const booking = row('direct-permissions');
        await db.doc('reservas/direct-permissions').set(booking);
        expect((await getDoc(doc(directDb, 'reservas', booking.id))).exists()).toBe(true);
        for (const collection of ['reservas', 'reservas_comunitarias_v2', 'schedule_slots']) {
          await expect(setDoc(doc(directDb, collection, 'direct-write'), row('direct-write')))
            .rejects.toMatchObject({ code: 'permission-denied' });
        }
        await expect(setDoc(doc(directDb, 'reservas', booking.id), { ...booking, descripcion: 'Cambio' }))
          .rejects.toMatchObject({ code: 'permission-denied' });
      } finally {
        await terminate(directDb);
        await deleteClient(directApp);
      }
    });

    it("denies anonymous SDK/REST, forged authors and reader writes, but allows signed reads", async () => {
      await expect(
        setDoc(doc(sdk, "reservas", "forged"), row("forged")),
      ).rejects.toThrow();
      await expect(
        getDoc(doc(sdk, "usuarios_sistema", "editor")),
      ).rejects.toThrow();
      expect(
        (
          await fetch(
            "http://127.0.0.1:8087/v1/projects/demo-espacios/databases/(default)/documents/reservas/forged",
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: '{"fields":{}}',
            },
          )
        ).ok,
      ).toBe(false);
      expect(
        (await post("/api/data/read", { path: "reservas", kind: "query" }, ""))
          .status,
      ).toBe(401);
      expect(
        (
          await post(
            "/api/data/read",
            { path: "reservas", kind: "query" },
            reader,
          )
        ).status,
      ).toBe(200);
      const auth = getAuth(sdkApp);
      connectAuthEmulator(auth, "http://127.0.0.1:9099", {
        disableWarnings: true,
      });
      await createUserWithEmailAndPassword(
        auth,
        `reader-${crypto.randomUUID()}@example.test`,
        "Synthetic-only-123!",
      );
      expect(auth.currentUser).not.toBeNull();
      await expect(
        setDoc(
          doc(sdk, "reservas", "authenticated-forged"),
          row("authenticated-forged"),
        ),
      ).rejects.toThrow();
      expect(
        (
          await post("/api/data/write", {
            writes: [
              {
                path: "audit_logs/forged",
                type: "set",
                data: { user: "Forged" },
              },
            ],
          })
        ).status,
      ).toBe(403);
      const denied = await post(
        "/api/reservations/commit",
        {
          reservations: [row("reader-write")],
          options: { operationId: "reader-write" },
        },
        reader,
      );
      expect(denied.error).toMatch(/permiso/);
      expect((await db.doc("reservas/reader-write").get()).exists).toBe(false);
      const profile = await post("/api/data/read", {
        path: "usuarios_sistema/editor",
        kind: "document",
      });
      expect(profile.docs[0].data.passwordHash).toBe("");
    });
    it("invalidates login and renewal immediately after password rotation", async () => {
      expect(
        (
          await post("/api/users/password", {
            username: "editor",
            currentPassword: "Synthetic-only-123!",
            newPassword: "Different-only-456!",
          })
        ).status,
      ).toBe(200);
      expect(
        (await post("/api/data/read", { path: "reservas", kind: "query" }))
          .status,
      ).toBe(401);
      expect((await post("/api/auth/session/refresh", {})).status).toBe(401);
      expect(
        (
          await post(
            "/api/auth/session",
            { username: "editor", password: "Different-only-456!" },
            "",
          )
        ).status,
      ).toBe(200);
    });
    it('enforces permissions assigned by the legacy Cristian administrator on real reservation transactions and active sessions', async () => {
      await db.doc(`usuarios_sistema/${accountId('cristian shute')}`).set({
        username: 'cristian shute', name: 'Titular de prueba', role: 'Administrador',
        passwordHash: await hashPassword('Fixture-master-123!'),
      });
      const master = await post('/api/auth/session', { username: 'cristian shute', password: 'Fixture-master-123!' }, '');
      const user = { username: 'ana.prueba', name: 'Ana de prueba', role: 'Auxiliar',
        canCreateReservations: true, canEditReservations: false, canDeleteReservations: false };
      expect((await post('/api/users/save', { user, password: 'Fixture-ana-123!' }, master.token)).status).toBe(200);
      const loginUser = () => post('/api/auth/session', { username: user.username, password: 'Fixture-ana-123!' }, '');
      let ana = await loginUser();
      expect(ana.status).toBe(200);
      const created = await post('/api/reservations/commit', { reservations: [row('ana-reservation')],
        options: { operationId: 'ana-create', intent: 'create' } }, ana.token);
      expect(created.status).toBe(200);
      const original = created.result.reservations[0];
      const edit = { reservations: [{ ...original, descripcion: 'Editada por Ana' }], options: { operationId: 'ana-edit', intent: 'update' } };
      expect((await post('/api/reservations/commit', edit, ana.token)).error).toMatch(/permiso/);
      expect((await db.doc('reservas/ana-reservation').get()).get('version')).toBe(1);
      expect((await post('/api/users/save', { user: { ...user, canEditReservations: true } }, editor)).status).toBe(403);
      expect((await post('/api/users/save', { user: { ...user, canEditReservations: true } }, master.token)).status).toBe(200);
      expect((await post('/api/auth/session/refresh', {}, ana.token)).status).toBe(401);
      ana = await loginUser();
      expect(ana.status).toBe(200);
      expect((await post('/api/reservations/commit', edit, ana.token)).error).toBeUndefined();
      expect((await db.doc('reservas/ana-reservation').get()).get('version')).toBe(2);
      const remove = { reservations: [], options: { operationId: 'ana-delete', deletedIds: ['ana-reservation'], expectedVersions: { 'ana-reservation': 2 } } };
      expect((await post('/api/reservations/commit', remove, ana.token)).error).toMatch(/permiso/);
      expect((await db.doc('reservas/ana-reservation').get()).exists).toBe(true);
      expect((await post('/api/users/save', { user: { ...user, canEditReservations: true, canDeleteReservations: true } }, master.token)).status).toBe(200);
      expect((await post('/api/auth/session/refresh', {}, ana.token)).status).toBe(401);
      ana = await loginUser();
      expect(ana.status).toBe(200);
      expect((await post('/api/reservations/commit', remove, ana.token)).error).toBeUndefined();
      expect((await db.doc('reservas/ana-reservation').get()).exists).toBe(false);
      expect((await post('/api/users/save', { user: { ...user, canCreateReservations: false } }, master.token)).status).toBe(200);
      expect((await post('/api/auth/session/refresh', {}, ana.token)).status).toBe(401);
      ana = await loginUser();
      expect(ana.status).toBe(200);
      expect((await post('/api/reservations/commit', { reservations: [row('ana-blocked')],
        options: { operationId: 'ana-blocked', intent: 'create' } }, ana.token)).error).toMatch(/permiso/);
      expect((await db.doc('reservas/ana-blocked').get()).exists).toBe(false);
    });

    it('preserves existing passwords on profile edits and authenticates a reassigned password', async () => {
      const before = (await db.doc('usuarios_sistema/reader').get()).get('passwordHash');
      const user = { username: 'reader', name: 'Lector actualizado', role: 'Auxiliar' };
      expect((await post('/api/users/save', { user, password: '' })).status).toBe(200);
      expect((await db.doc('usuarios_sistema/reader').get()).get('passwordHash')).toBe(before);
      expect((await post('/api/auth/session/refresh', {}, reader)).status).toBe(200);
      expect((await post('/api/users/save', { user, password: '  Reassigned-123!  ' })).status).toBe(200);
      expect((await post('/api/auth/session/refresh', {}, reader)).status).toBe(401);
      expect((await post('/api/auth/session', { username: 'reader', password: 'Synthetic-only-123!' }, '')).status).toBe(401);
      expect((await post('/api/auth/session', { username: 'reader', password: 'Reassigned-123!' }, '')).status).toBe(200);
    });
    it('protects backup conservation on the server, blocks old write paths and deletes parts atomically with an audit record', async () => {
      await db.doc(`usuarios_sistema/${accountId('cristian shute')}`).set({username:'cristian shute',name:'Titular',role:'Administrador',passwordHash:await hashPassword('Fixture-owner-123!')});
      const owner = await post('/api/auth/session',{username:'cristian shute',password:'Fixture-owner-123!'},'');
      await db.doc('copias_seguridad/backup-first').set({tipo:'manual',timestamp:'2026-10-23T12:00:00Z'});
      await db.doc('copias_seguridad/backup-keep').set({tipo:'manual',timestamp:'2026-10-24T12:00:00Z'});
      await db.doc('copias_seguridad/backup-first/partes/part-0').set({index:0,payload:'fixture'});
      expect((await post('/api/maintenance/backups/protect',{backupId:'backup-first',protected:true},editor)).status).toBe(403);
      expect((await post('/api/maintenance/backups/protect',{backupId:'backup-first',protected:true},owner.token)).status).toBe(200);
      expect((await post('/api/maintenance/backups/delete',{backupId:'backup-first'},owner.token)).status).toBe(409);
      for (const type of ['update','delete']) expect((await post('/api/data/write',{writes:[{path:'copias_seguridad/backup-first',type,data:{protected:false}}]},owner.token)).status).toBe(403);
      expect((await post('/api/data/write',{writes:[{path:'copias_seguridad/backup-first',type:'set',data:{tipo:'manual',checksum:'different',timestamp:'2026-10-24T12:00:00Z'}}]},owner.token)).status).toBe(409);
      expect((await post('/api/data/write',{writes:[{path:'copias_seguridad/backup-first/partes/new-part',type:'set',data:{payload:'forged'}}]},owner.token)).status).toBe(409);
      expect((await post('/api/maintenance/backups/protect',{backupId:'backup-first',protected:false},owner.token)).status).toBe(200);
      expect((await post('/api/maintenance/backups/delete',{backupId:'backup-first',mode:'rotation'},owner.token)).status).toBe(409);
      expect((await post('/api/maintenance/backups/delete',{backupId:'backup-first'},owner.token)).status).toBe(200);
      expect((await db.doc('copias_seguridad/backup-first').get()).exists).toBe(false);
      expect((await db.collection('copias_seguridad/backup-first/partes').get()).empty).toBe(true);
      expect((await post('/api/maintenance/backups/delete',{backupId:'backup-keep'},owner.token)).status).toBe(409);
      const status = await post('/api/maintenance/status',{},owner.token);
      expect(status.status).toBe(200);
      expect(status.backups.map((b:any)=>b.id)).toEqual(['backup-keep']);
      expect(status.logs.map((log:any)=>log.action).sort()).toEqual(['backup_deleted','backup_protected','backup_unprotected']);
      expect((await post('/api/maintenance/status',{},reader)).status).toBe(403);
    });

    it('creates immutable backup parts before publishing their metadata and enforces automatic retention on the server', async () => {
      await db.doc(`usuarios_sistema/${accountId('cristian shute')}`).set({username:'cristian shute',name:'Titular',role:'Administrador',passwordHash:await hashPassword('Fixture-owner-123!')});
      const owner = await post('/api/auth/session',{username:'cristian shute',password:'Fixture-owner-123!'},'');
      expect((await post('/api/data/write',{writes:[{path:'copias_seguridad/new-copy/partes/part-0',type:'set',data:{index:0,payload:'content'}}]})).status).toBe(200);
      expect((await post('/api/data/write',{writes:[{path:'copias_seguridad/new-copy',type:'set',data:{checksum:'fixture-checksum',timestamp:'2026-10-24T12:00:00Z',tipo:'manual'}}]})).status).toBe(200);
      expect((await post('/api/data/write',{writes:[{path:'copias_seguridad/new-copy',type:'set',data:{checksum:'fixture-checksum',timestamp:'2026-10-24T12:00:00Z',tipo:'manual'}}]})).status).toBe(200);
      for(let index=0;index<7;index++) await db.doc(`copias_seguridad/auto-${index}`).set({tipo:'automatica_15_dias',timestamp:`2026-10-2${index}T12:00:00Z`});
      expect((await post('/api/maintenance/backups/delete',{backupId:'auto-6',mode:'rotation'},owner.token)).status).toBe(409);
      expect((await post('/api/maintenance/backups/delete',{backupId:'auto-0',mode:'rotation'},owner.token)).status).toBe(200);
      expect((await db.doc('copias_seguridad/auto-0').get()).exists).toBe(false);
      expect((await db.doc('copias_seguridad/new-copy').get()).exists).toBe(true);
    });
    it("rejects stale edits and deletions, captures authoritative audit and retries after later edits safely", async () => {
      const request = {
        reservations: [{ ...row("race"), createdBy: "Forged" }],
        options: { operationId: "create-race", intent: "create" },
      };
      const created = await post("/api/reservations/commit", request);
      expect(created.error).toBeUndefined();
      expect(created.result.reservations[0].createdBy).toBe("Editor");
      const initial = created.result.reservations[0];
      const outcomes = await Promise.all(
        ["one", "two"].map((id) =>
          post("/api/reservations/commit", {
            reservations: [{ ...initial, descripcion: id }],
            options: { operationId: `edit-${id}`, intent: "update" },
          }),
        ),
      );
      expect(outcomes.filter((r) => !r.error)).toHaveLength(1);
      const deletion = await post("/api/reservations/commit", {
        reservations: [],
        options: {
          operationId: "stale-delete",
          deletedIds: ["race"],
          expectedVersions: { race: 1 },
        },
      });
      expect(deletion.error).toMatch(/otro usuario/);
      const retry = await post("/api/reservations/commit", request);
      expect(retry.error).toBeUndefined();
      expect(retry.result.reservations[0].version).toBe(2);
      const audit = await readAudit(db, "AUDIT_OP_create-race");
      expect((audit.newState as any[])[0].version).toBe(1);
      expect(audit.user).toBe("Editor");
      expect(
        (await db.doc("schedule_slots/2026-10-13_SALA%202").get()).get(
          "bookings",
        ),
      ).toHaveLength(1);
    });
    it("avoids unchanged slot writes and stores small audit snapshots without extra part documents", async () => {
      const created = await post('/api/reservations/commit', { reservations: [row('quota')],
        options: { operationId: 'quota-create', intent: 'create' } });
      expect(created.error).toBeUndefined();
      const slotRef = db.doc('schedule_slots/2026-10-13_SALA%202');
      const initialSlot = await slotRef.get();
      const edited = await post('/api/reservations/commit', {
        reservations: [{ ...created.result.reservations[0], descripcion: 'Metadata only' }],
        options: { operationId: 'quota-edit', intent: 'update' },
      });
      expect(edited.error).toBeUndefined();
      expect((await slotRef.get()).updateTime?.isEqual(initialSlot.updateTime!)).toBe(true);
      const auditRef = db.doc('audit_logs/AUDIT_OP_quota-edit');
      const initialAudit = await auditRef.get();
      expect((await auditRef.collection('partes').get()).empty).toBe(true);
      const audit = await readAudit(db, auditRef.id);
      expect(audit.previousState).toHaveLength(1);
      expect((audit.newState as any[])[0].descripcion).toBe('Metadata only');
      expect(edited.auditEntry.newState).toEqual(audit.newState);
      expect(edited.auditEntry).not.toHaveProperty('fingerprint');
      expect(edited.auditEntry).not.toHaveProperty('operationActor');
      expect(edited.result).not.toHaveProperty('auditEntry');
      const retry = await post('/api/reservations/commit', {
        reservations: [{ ...created.result.reservations[0], descripcion: 'Metadata only' }],
        options: { operationId: 'quota-edit', intent: 'update' },
      });
      expect(retry.error).toBeUndefined();
      expect((await auditRef.get()).updateTime?.isEqual(initialAudit.updateTime!)).toBe(true);
      expect((await slotRef.get()).updateTime?.isEqual(initialSlot.updateTime!)).toBe(true);
    });
    it('rejects comments outside the Firestore limit before writing', async () => {
      const response = await post('/api/reservations/commit', {
        reservations: [{ ...row('long-comment'), comentarios: 'a'.repeat(2001) }],
        options: { operationId: 'long-comment' },
      });
      expect(response.status).toBe(400);
      expect(response.error).toMatch(/comentarios/);
      expect((await db.doc('reservas/long-comment').get()).exists).toBe(false);
    });

    it('retains large audit snapshots in parts and reconstructs them completely', async () => {
      const comentarios = '\u00e1'.repeat(2000);
      const descripcion = '\u00e1'.repeat(2000);
      const reservations = ['SALA 2', 'SALA 3', 'SALA 4'].map((espacio, index) => ({
        ...row('large-quota-' + index),
        espacio,
        descripcion,
        comentarios,
      }));
      const created = await post('/api/reservations/commit', {
        reservations, options: { operationId: 'large-quota' },
      });
      expect(created.status).toBe(200);
      expect(created.result.confirmedIds).toEqual(reservations.map(item => item.id));
      const ref = db.doc('audit_logs/AUDIT_OP_large-quota');
      expect((await ref.get()).get('operationParts')).toHaveLength(1);
      expect((await ref.collection('partes').get()).size).toBe(1);
      expect((await readAudit(db, ref.id)).newState).toEqual(
        expect.arrayContaining(reservations.map(item => expect.objectContaining({ id: item.id, comentarios: item.comentarios }))),
      );
    });
    it('preserves every audit part when resuming an operation split across transactions', async () => {
      const rows = Array.from({ length: 220 }, (_, i) => ({ ...row(`multipart-${i}`), espacio: `ESPACIO ${i}` }));
      const actor = { username: 'editor', name: 'Editor', role: 'Administrador', isMasterAdmin: true };
      const options = { operationId: 'multipart-quota', intent: 'create' as const };
      await expect(commitTrusted(db, accounts, editor, actor, rows, { ...options, onProgress: progress => {
        if (progress.pendingIds.length) throw new Error('Simulated disconnect');
      } })).rejects.toThrow('Simulated disconnect');
      const result = await commitTrusted(db, accounts, editor, actor, rows, options);
      expect(new Set(result.confirmedIds).size).toBe(220);
      expect(result.pendingIds).toEqual([]);
      expect(result.auditEntry.operationParts).toHaveLength(2);
      const audit = await readAudit(db, 'AUDIT_OP_multipart-quota');
      expect(audit.previousState).toEqual([]);
      expect(new Set((audit.newState as any[]).map(r => r.id)).size).toBe(220);
    });
    it('checks long maintenance ranges and next-day overnight blocks with the bounded query', async () => {
      await db.doc('bloqueos_espacios/long').set({ espacio: 'SALA 2', fechaInicio: '2026-01-01',
        fechaFin: '2026-10-13', activo: true, todoElDia: true, motivo: 'Long block' });
      const long = await post('/api/reservations/commit', { reservations: [row('long')], options: { operationId: 'long' } });
      expect(long.error).toMatch(/mantenimiento/);
      await db.doc('bloqueos_espacios/long').delete();
      await db.doc('bloqueos_espacios/next-day').set({ espacio: 'SALA 2', fechaInicio: '2026-10-14',
        fechaFin: '2026-10-14', activo: true, todoElDia: true, motivo: 'Next day' });
      const night = await post('/api/reservations/commit', {
        reservations: [{
          ...row('night-quota'), horaInicio: '23:00', horaFin: '01:00',
          terminaDiaSiguiente: true, horarioExtendidoAutorizado: true,
        }],
        options: { operationId: 'night-quota' },
      });
      expect(night.error).toMatch(/mantenimiento/);
      const cancelled = await post('/api/reservations/commit', {
        reservations: [{ ...row('cancelled-quota'), estado: 'cancelada' }], options: { operationId: 'cancelled-quota' },
      });
      expect(cancelled.error).toBeUndefined();
      expect((await db.collection('schedule_slots').get()).empty).toBe(true);
    });
    it("restores authoritative audit once across two concurrent clients", async () => {
      const initial = (
        await post("/api/reservations/commit", {
          reservations: [row("restore")],
          options: { operationId: "restore-create" },
        })
      ).result.reservations[0];
      await post("/api/reservations/commit", {
        reservations: [{ ...initial, descripcion: "Changed" }],
        options: { operationId: "restore-edit" },
      });
      const restore = () =>
        post("/api/reservations/commit", {
          reservations: [],
          options: {
            operationId: "untrusted",
            restoreLogId: "AUDIT_OP_restore-edit",
          },
        });
      const responses = await Promise.all([restore(), restore()]);
      expect(responses.some((r) => !r.error)).toBe(true);
      expect((await db.doc("reservas/restore").get()).get("descripcion")).toBe(
        "Synthetic",
      );
      expect(
        (await db.doc("audit_logs/AUDIT_OP_restore-edit").get()).get(
          "isReverted",
        ),
      ).toBe(true);
      expect((await restore()).error).toBeUndefined();
      expect((await db.doc("reservas/restore").get()).get("version")).toBe(3);
    });
    it("keeps authorized holiday reservations available and caches shared queries", async () => {
      const r = await post("/api/reservations/commit", {
        reservations: [
          { ...row("holiday", "2026-12-25"), solicitaExcepcionCalendario: true },
        ],
        options: { operationId: "holiday" },
      });
      expect(r.error).toBeUndefined();
      const storedHoliday = await db.doc("reservas/holiday").get();
      expect(storedHoliday.get("feriadoAutorizado")).toBe(true);
      expect(storedHoliday.get("claveAutorizacionFeriado")).toBeUndefined();
      const editedHoliday = await post("/api/reservations/commit", {
        reservations: [{ ...row("holiday", "2026-12-25"), version: 1, descripcion: "Editada" }],
        options: { operationId: "holiday-edit", intent: "update", expectedVersions: { holiday: 1 } },
      });
      expect(editedHoliday.error).toBeUndefined();
      const movedHoliday = await post("/api/reservations/commit", {
        reservations: [{ ...row("holiday", "2027-01-01"), version: 2, feriadoAutorizado: true }],
        options: { operationId: "holiday-move", intent: "update", expectedVersions: { holiday: 2 } },
      });
      expect(movedHoliday.result?.confirmedIds).toEqual([]);
      expect(movedHoliday.error).toMatch(/feriado requiere autorización/i);
      expect((await db.doc("reservas/holiday").get()).get("fecha")).toBe("2026-12-25");
      expect((await db.doc("reservas/holiday").get()).get("claveAutorizacionFeriado")).toBeUndefined();
      const deniedHoliday = await post("/api/reservations/commit", {
        reservations: [{ ...row("holiday-denied", "2026-12-25"), espacio: "SALA 3" }],
        options: { operationId: "holiday-denied" },
      });
      expect(deniedHoliday.error).toMatch(/feriado requiere autorización/i);
      expect(storedHoliday.get("solicitaExcepcionCalendario")).toBeUndefined();
      const first = await post("/api/data/listen", {
        path: "reservas",
        kind: "query",
      }); // NDJSON endpoint is tested separately below.
      expect(first.docs[0].id).toBe("holiday");
      expect(
        (
          await post("/api/data/listen", {
            path: "reservas",
            kind: "query",
            version: first.version,
          })
        ).unchanged,
      ).toBe(true);
    });
    it("enforces live permission revocation and maintenance blocks inside the transaction", async () => {
      await db
        .doc("usuarios_sistema/editor")
        .update({ canCreateReservations: false });
      const denied = await post("/api/reservations/commit", {
        reservations: [row("revoked")],
        options: { operationId: "revoked" },
      });
      expect(denied.error).toMatch(/permiso/);
      await db
        .doc("usuarios_sistema/editor")
        .update({ canCreateReservations: true });
      await db
        .doc("bloqueos_espacios/blocked")
        .set({
          id: "blocked",
          espacio: "SALA 2",
          fechaInicio: "2026-10-13",
          fechaFin: "2026-10-13",
          todoElDia: true,
          activo: true,
          motivo: "Synthetic maintenance",
        });
      const blocked = await post("/api/reservations/commit", {
        reservations: [row("blocked")],
        options: { operationId: "blocked" },
      });
      expect(blocked.error).toMatch(/mantenimiento/);
      expect((await db.doc("reservas/blocked").get()).exists).toBe(false);
      expect((await db.doc("audit_logs/AUDIT_OP_blocked").get()).exists).toBe(
        false,
      );
    });
    it("allows one scheduled delivery across instances and prevents retries after uncertain acknowledgement", async () => {
      const claims = await Promise.all([
        claimDelivery(db, "2026-10-08"),
        claimDelivery(db, "2026-10-08"),
      ]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      const claim = claims.find(Boolean)!;
      await startDelivery(db, claim);
      expect(
        await claimDelivery(db, "2026-10-08", Date.now() + 31 * 60000),
      ).toBeNull();
      await finishDelivery(db, claim, false);
      expect(await claimDelivery(db, "2026-10-08")).toBeNull();
      const next = await claimDelivery(db, "2026-10-09");
      expect(next).not.toBeNull();
    });
    it('distribution snapshot reads the authoritative date range and configurable catalogs', async () => {
      const date = '2099-10-06';
      await db.doc('reservas/previous-night').set({ ...row('previous-night', '2099-10-05'), horaInicio: '23:00', horaFin: '09:00', terminaDiaSiguiente: true });
      await db.doc('reservas/next-day').set(row('next-day', '2099-10-07'));
      await db.doc('reservas/after-range').set(row('after-range', '2099-10-08'));
      await db.doc('bloqueos_espacios/next-day').set({ fechaInicio: '2099-10-07', fechaFin: '2099-10-08', activo: true });
      await db.doc('configuracion_sistema/espacios').set({ data: [{ id: 'custom', name: 'SALA NUEVA', capacity: 18 }] });
      await db.doc('configuracion_sistema/equipamiento').set({ items: [] });
      const result = await post('/api/reservations/planning-snapshot', { fecha: date }, reader);
      expect(result.snapshot.reservations.map((r: any) => r.id)).toEqual(['previous-night']);
      expect(result.snapshot.spaces[0].name).toBe('SALA NUEVA');
      expect(result.snapshot.equipment).toEqual([]);
      expect(result.snapshot.blocks).toEqual([]);
      const range = await post('/api/reservations/planning-snapshot', { fecha: date, fechaFin: '2099-10-07' }, reader);
      expect(range.snapshot.fechaFin).toBe('2099-10-07');
      expect(range.snapshot.reservations.map((r: any) => r.id).sort()).toEqual(['next-day', 'previous-night']);
      expect(range.snapshot.blocks.map((b: any) => b.id)).toEqual(['next-day']);
      expect((await post('/api/reservations/planning-snapshot', { fecha: date, fechaFin: '2099-10-05' }, reader)).status).toBe(400);
      expect((await post('/api/reservations/planning-snapshot', { fecha: date, fechaFin: '2099-11-06' }, reader)).status).toBe(400);
      expect((await post('/api/reservations/planning-snapshot', { fecha: '2099-02-30' })).status).toBe(400);
      expect((await post('/api/reservations/planning-snapshot', { fecha: date }, '')).status).toBe(401);
    });
    it('inactive spaces reject new occupancy but retain historical edits, cancellation and reactivation of the catalog', async () => {
      const date = '2099-10-06';
      await post('/api/reservations/commit', { reservations: [row('inactive-existing', date)], options: { operationId: 'inactive-seed' } });
      const source = (await db.doc('reservas/inactive-existing').get()).data();
      const catalog = [{ id: 'SALA 2', name: 'SALA 2', activo: false, capacity: 20 }, { id: 'SALA 3', name: 'SALA 3', activo: true, capacity: 30 }];
      await db.doc('configuracion_sistema/espacios').set({ data: catalog });
      const rejected = await post('/api/reservations/commit', { reservations: [{ ...row('inactive-new', date), horaInicio: '12:00', horaFin: '13:00' }], options: { operationId: 'inactive-new' } });
      expect(rejected.error).toMatch(/desactivado/);
      expect((await db.doc('reservas/inactive-new').get()).exists).toBe(false);
      const shifted = await post('/api/reservations/commit', { reservations: [{ ...source, horaInicio: '12:00', horaFin: '13:00' }], options: { operationId: 'inactive-shift' } });
      expect(shifted.error).toMatch(/desactivado/);
      const corrected = await post('/api/reservations/commit', { reservations: [{ ...source, descripcion: 'Datos corregidos' }], options: { operationId: 'inactive-correct' } });
      expect(corrected.error).toBeUndefined();
      const cancelled = await post('/api/reservations/commit', { reservations: [{ ...corrected.result.reservations[0], estado: 'cancelada' }], options: { operationId: 'inactive-cancel' } });
      expect(cancelled.error).toBeUndefined();
      const restored = await post('/api/reservations/commit', { reservations: [{ ...cancelled.result.reservations[0], estado: 'activa' }], options: { operationId: 'inactive-reactivate-reservation' } });
      expect(restored.error).toMatch(/desactivado/);
      const snapshot = await post('/api/reservations/planning-snapshot', { fecha: date });
      expect(snapshot.snapshot.spaces.map((s: any) => s.name)).toEqual(['SALA 2', 'SALA 3']);
      expect(snapshot.snapshot.spaces[0].activo).toBe(false);
      expect(snapshot.snapshot.reservations).toHaveLength(1);
      await db.doc('configuracion_sistema/espacios').set({ data: catalog.map(space => ({ ...space, activo: true })) });
      const activated = await post('/api/reservations/commit', { reservations: [{ ...row('inactive-new', date), horaInicio: '12:00', horaFin: '13:00' }], options: { operationId: 'inactive-after-reactivation' } });
      expect(activated.error).toBeUndefined();
    });
    it('distribution swaps selected recurring occurrences and creates a new activity in one idempotent commit', async () => {
      const date = '2099-10-06';
      const sourceA = { ...row('dist-a', date), serieRecurrente: 'dist-series', recurrenteId: 'dist-series', indiceEnSerie: 1, emailContacto: 'equipo@example.cl', montaje: { tipo: 'circulo', instrucciones: 'Conservar circulación.' } };
      const sourceB = { ...row('dist-b', date), espacio: 'SALA 3' };
      await post('/api/reservations/commit', { reservations: [sourceA, sourceB, { ...sourceA, id: 'dist-next', fecha: '2099-10-13', indiceEnSerie: 2 }], options: { operationId: 'dist-seed' } });
      const a = (await db.doc('reservas/dist-a').get()).data(), b = (await db.doc('reservas/dist-b').get()).data();
      const body = { reservations: [{ ...a, espacio: 'SALA 3', cantidadParticipantes: 15 }, { ...b, espacio: 'SALA 2', cantidadParticipantes: 15 }, { ...row('dist-new', date), espacio: 'SALA 4', cantidadParticipantes: 10 }], options: { distributionDate: date, requireAtomic: true, expectedVersions: { 'dist-a': 1, 'dist-b': 1, 'dist-new': -1 }, operationId: 'dist-apply' } };
      const applied = await post('/api/reservations/commit', body);
      expect(applied.error).toBeUndefined();
      expect(applied.result.confirmedIds).toHaveLength(3);
      expect((await db.doc('reservas/dist-a').get()).data()).toMatchObject({ espacio: 'SALA 3', serieRecurrente: 'dist-series', emailContacto: 'equipo@example.cl', montaje: sourceA.montaje, version: 2 });
      expect((await db.doc('reservas/dist-next').get()).get('espacio')).toBe('SALA 2');
      const retry = await post('/api/reservations/commit', body);
      expect(retry.result.confirmedIds).toHaveLength(3);
      expect((await db.doc('reservas/dist-a').get()).get('version')).toBe(2);
      const audit = await readAudit(db, 'AUDIT_OP_dist-apply');
      expect(audit.affectedCount).toBe(3);
      expect(audit.description).toMatch(/Distribución/);
    });
    it('distribution activates explicitly approved rooms and books them in one audited, idempotent operation', async () => {
      const date = '2099-10-06';
      const catalog = [{ id: 'closed-room', name: 'SALA 2', capacity: 20, activo: false }];
      await db.doc('configuracion_sistema/espacios').set({ data: catalog, preservedSetting: 'keep' });
      const body = { reservations: [{ ...row('activation-new', date), cantidadParticipantes: 15 }], options: {
        operationId: 'activation-confirm', distributionDate: date, requireAtomic: true, expectedVersions: { 'activation-new': -1 }, activateSpaceIds: ['closed-room'],
      } };
      const applied = await post('/api/reservations/commit', body);
      expect(applied.error).toBeUndefined();
      expect((await db.doc('configuracion_sistema/espacios').get()).get('data')[0].activo).toBe(true);
      expect((await db.doc('configuracion_sistema/espacios').get()).get('preservedSetting')).toBe('keep');
      expect((await db.doc('reservas/activation-new').get()).get('version')).toBe(1);
      expect((await db.doc('audit_logs/AUDIT_OP_activation-confirm').get()).get('activatedSpaces')).toEqual([{ id: 'closed-room', name: 'SALA 2' }]);
      // A later manual deactivation must survive retry of an already acknowledged plan.
      await db.doc('configuracion_sistema/espacios').update({ data: catalog });
      const retry = await post('/api/reservations/commit', body);
      expect(retry.error).toBeUndefined();
      expect(retry.result.confirmedIds).toEqual(['activation-new']);
      expect((await db.doc('configuracion_sistema/espacios').get()).get('data')[0].activo).toBe(false);
      expect((await db.collection('reservas').get()).size).toBe(1);
    });
    it('distribution leaves rooms inactive when maintenance or stale versions reject the plan', async () => {
      const date = '2099-10-06';
      const catalog = [{ id: 'closed-room', name: 'SALA 2', capacity: 20, activo: false }];
      await db.doc('configuracion_sistema/espacios').set({ data: catalog });
      await db.doc('bloqueos_espacios/activation-block').set({ espacio: 'SALA 2', fechaInicio: date, fechaFin: date, activo: true, todoElDia: true, motivo: 'Obras' });
      const body = { reservations: [{ ...row('activation-blocked', date), cantidadParticipantes: 15 }], options: {
        operationId: 'activation-blocked', distributionDate: date, requireAtomic: true, expectedVersions: { 'activation-blocked': -1 }, activateSpaceIds: ['closed-room'],
      } };
      const blocked = await post('/api/reservations/commit', body);
      expect(blocked.error).toMatch(/mantenimiento/);
      expect((await db.doc('configuracion_sistema/espacios').get()).get('data')[0].activo).toBe(false);
      expect((await db.doc('reservas/activation-blocked').get()).exists).toBe(false);
      expect((await db.doc('audit_logs/AUDIT_OP_activation-blocked').get()).exists).toBe(false);
      await db.doc('bloqueos_espacios/activation-block').delete();
      await db.doc('reservas/activation-existing').set({ ...row('activation-existing', date), version: 2 });
      const stale = await post('/api/reservations/commit', { reservations: [{ ...row('activation-existing', date), cantidadParticipantes: 15, version: 1 }], options: {
        operationId: 'activation-stale', distributionDate: date, requireAtomic: true, expectedVersions: { 'activation-existing': 1 }, activateSpaceIds: ['closed-room'],
      } });
      expect(stale.error).toMatch(/otro usuario/);
      expect((await db.doc('configuracion_sistema/espacios').get()).get('data')[0].activo).toBe(false);
    });
    it('distribution rejects unapproved, unrelated or unauthorized activation requests', async () => {
      const date = '2099-10-06';
      const catalog = [{ id: 'closed-room', name: 'SALA 2', capacity: 20, activo: false }, { id: 'other-room', name: 'SALA 3', capacity: 30, activo: false }];
      await db.doc('configuracion_sistema/espacios').set({ data: catalog });
      const base = { reservations: [{ ...row('activation-denied', date), cantidadParticipantes: 15 }], options: {
        operationId: 'activation-no-approval', distributionDate: date, requireAtomic: true, expectedVersions: { 'activation-denied': -1 },
      } };
      expect((await post('/api/reservations/commit', base)).error).toMatch(/desactivado/);
      const unrelated = await post('/api/reservations/commit', { ...base, options: { ...base.options, operationId: 'activation-unrelated', activateSpaceIds: ['other-room'] } });
      expect(unrelated.error).toMatch(/no forman parte/);
      await db.doc('usuarios_sistema/editor').update({ role: 'Recepción', canCreateReservations: true });
      const denied = await post('/api/reservations/commit', { ...base, options: { ...base.options, operationId: 'activation-role-denied', activateSpaceIds: ['closed-room'] } });
      expect(denied.error).toBeTruthy();
      expect(denied.discardPending).toBe(true);
      expect((await db.doc('configuracion_sistema/espacios').get()).get('data').every((s: any) => s.activo === false)).toBe(true);
      expect((await db.doc('reservas/activation-denied').get()).exists).toBe(false);
    });
    it('distribution rejects stale versions, insufficient capacity and legacy bookings without partial writes', async () => {
      const date = '2099-10-06';
      await post('/api/reservations/commit', { reservations: [row('dist-stale', date)], options: { operationId: 'dist-stale-seed' } });
      const stale = (await db.doc('reservas/dist-stale').get()).data();
      await post('/api/reservations/commit', { reservations: [{ ...stale, descripcion: 'Otra edición' }], options: { operationId: 'dist-foreign' } });
      const result = await post('/api/reservations/commit', { reservations: [{ ...stale, espacio: 'SALA 3', cantidadParticipantes: 15 }, { ...row('dist-blocked-new', date), espacio: 'SALA 4', cantidadParticipantes: 10 }], options: { operationId: 'dist-stale-apply', requireAtomic: true, distributionDate: date, expectedVersions: { 'dist-stale': 1, 'dist-blocked-new': -1 } } });
      expect(result.error).toMatch(/otro usuario/);
      expect((await db.doc('reservas/dist-blocked-new').get()).exists).toBe(false);
      const overCapacity = await post('/api/reservations/commit', { reservations: [{ ...row('dist-large', date), espacio: 'SALA 4', cantidadParticipantes: 100 }], options: { operationId: 'dist-large', requireAtomic: true, distributionDate: date, expectedVersions: { 'dist-large': -1 } } });
      expect(overCapacity.error).toMatch(/capacidad/);
      await db.doc('reservas/dist-legacy').set({ ...row('dist-legacy', date), espacio: 'SALA 5' });
      const legacy = await post('/api/reservations/commit', { reservations: [{ ...row('dist-legacy-conflict', date), espacio: 'SALA 5', cantidadParticipantes: 10 }], options: { operationId: 'dist-legacy-conflict', requireAtomic: true, distributionDate: date, expectedVersions: { 'dist-legacy-conflict': -1 } } });
      expect(legacy.error).toMatch(/Conflicto/);
      expect((await db.doc('reservas/dist-legacy-conflict').get()).exists).toBe(false);
    });
    it('distribution enforces mixed creation and edit permissions inside the transaction', async () => {
      const date = '2099-10-06';
      await post('/api/reservations/commit', { reservations: [row('dist-permissions', date)], options: { operationId: 'dist-permissions-seed' } });
      const source = (await db.doc('reservas/dist-permissions').get()).data();
      await db.doc('usuarios_sistema/editor').update({ canCreateReservations: false, canEditReservations: true });
      const result = await post('/api/reservations/commit', { reservations: [{ ...source, espacio: 'SALA 3', cantidadParticipantes: 15 }, { ...row('dist-no-permission', date), espacio: 'SALA 4', cantidadParticipantes: 10 }], options: { operationId: 'dist-permissions-apply', requireAtomic: true, distributionDate: date, expectedVersions: { 'dist-permissions': 1, 'dist-no-permission': -1 } } });
      expect(result.error).toMatch(/permiso/);
      expect(result.discardPending).toBe(true);
      expect((await db.doc('reservas/dist-permissions').get()).get('espacio')).toBe('SALA 2');
      expect((await db.doc('reservas/dist-no-permission').get()).exists).toBe(false);
    });
    it('inventory serializes concurrent requests for the same resource in different rooms and releases cancelled bookings', async () => {
      const date = '2099-10-06';
      const equipment = { id: 'shared-projector', name: 'Proyector compartido', category: 'Audiovisual', totalQuantity: 1 };
      const requested = [{ equipmentId: equipment.id, equipmentName: equipment.name, quantity: 1 }];
      await db.doc('configuracion_sistema/equipamiento').set({ items: [equipment] });
      const results = await Promise.all(['a', 'b'].map((id, i) => post('/api/reservations/commit', { reservations: [{ ...row(`inventory-${id}`, date), espacio: i ? 'SALA 3' : 'SALA 2', equipamientoSolicitado: requested }], options: { operationId: `inventory-${id}` } })));
      expect(results.filter(r => !r.error)).toHaveLength(1);
      expect(results.find(r => r.error).error).toMatch(/Equipamiento insuficiente/);
      const winner = results.find(r => !r.error).result.reservations[0];
      await post('/api/reservations/commit', { reservations: [{ ...winner, estado: 'cancelada' }], options: { operationId: 'inventory-cancel' } });
      const retry = await post('/api/reservations/commit', { reservations: [{ ...row('inventory-released', date), equipamientoSolicitado: requested }], options: { operationId: 'inventory-released' } });
      expect(retry.error).toBeUndefined();
      expect((await db.collection('equipment_day_guards').get()).size).toBe(1);
    });
    it('distribution lets only one of two computers claim a room and rejects the entire losing plan', async () => {
      const date = '2099-10-06';
      const results = await Promise.all(['a', 'b'].map(id => post('/api/reservations/commit', {
        reservations: [{ ...row(`race-${id}`, date), cantidadParticipantes: 12 }, { ...row(`race-extra-${id}`, date), espacio: id === 'a' ? 'SALA 3' : 'SALA 4', cantidadParticipantes: 12 }],
        options: { operationId: `race-${id}`, distributionDate: date, requireAtomic: true, expectedVersions: { [`race-${id}`]: -1, [`race-extra-${id}`]: -1 } },
      })));
      expect(results.filter(r => !r.error)).toHaveLength(1);
      expect((await db.collection('reservas').get()).size).toBe(2);
      expect((await db.collection('audit_logs').get()).size).toBe(1);
    });
    it('inventory includes legacy overnight bookings even before resource guards exist', async () => {
      const date = '2099-10-06';
      const requested = [{ equipmentId: 'EQ_PROYECTOR_HD', equipmentName: 'Proyector / Data Show HD', quantity: 3 }];
      await db.doc('reservas/inventory-night').set({ ...row('inventory-night', '2099-10-05'), horaInicio: '23:00', horaFin: '11:00', terminaDiaSiguiente: true, equipamientoSolicitado: requested });
      const result = await post('/api/reservations/commit', { reservations: [{ ...row('inventory-next', date), espacio: 'SALA 3', equipamientoSolicitado: requested }], options: { operationId: 'inventory-next' } });
      expect(result.error).toMatch(/insuficiente/);
      expect((await db.doc('reservas/inventory-next').get()).exists).toBe(false);
    });
    it("restores every exported catalog/entity and refuses tampered content before any write", async () => {
      const profile = {
        username: "editor",
        name: "Restored editor",
        role: "Administrador",
        isMasterAdmin: true,
      };
      const data = {
        version: "2.3.0",
        exportadoEn: "2026-10-08T00:00:00.000Z",
        reservas: [],
        espacios: [{ id: "space", name: "Restored space" }],
        tiposPrestamo: ["Restored loan"],
        tiposActividad: ["Restored activity"],
        equipamiento: [{ id: "item", name: "Restored equipment" }],
        usuarios: [profile],
        calificaciones: [{ id: "rating", value: 4 }],
        bloqueos: [{ id: "block", fecha: "2026-10-13" }],
      };
      const serialized = JSON.stringify(data),
        record = {
          data,
          checksum: await backupChecksum(serialized),
          tamanoBytes: Buffer.byteLength(serialized),
          totalReservas: 0,
          totalEspacios: 1,
          totalEquipamiento: 1,
          totalUsuarios: 1,
          totalCalificaciones: 1,
        };
      const previousHash = (await db.doc("usuarios_sistema/editor").get()).get(
        "passwordHash",
      );
      expect((await post("/api/backups/validate", { record })).status).toBe(
        200,
      );
      expect((await post("/api/backups/entities", { record })).status).toBe(
        200,
      );
      expect(
        (await db.doc("configuracion_sistema/espacios").get()).get("data")[0]
          .name,
      ).toBe("Restored space");
      expect(
        (await db.doc("calificaciones_espacios/rating").get()).exists,
      ).toBe(true);
      expect((await db.doc("bloqueos_espacios/block").get()).exists).toBe(true);
      expect(
        (await db.doc("usuarios_sistema/editor").get()).get("passwordHash"),
      ).toBe(previousHash);
      const tampered = structuredClone(record);
      tampered.data.espacios[0].name = "Tampered";
      expect(
        (await post("/api/backups/entities", { record: tampered })).status,
      ).toBe(400);
      expect(
        (await db.doc("configuracion_sistema/espacios").get()).get("data")[0]
          .name,
      ).toBe("Restored space");
    });

    it('checks the live role before approving a reservation in a manual half-day', async () => {
      const fecha = '2099-11-20';
      await db.doc('configuracion_sistema/horarios_funcionamiento').set({
        data: [{ id: 'manual-test', date: fecha, name: 'Cierre de prueba', cutoffTime: '13:30' }],
      });
      const booking = {
        ...row('halfday-managed', fecha), horaInicio: '14:00', horaFin: '15:00',
        solicitaExcepcionCalendario: true,
      };
      const commit = (operationId: string) => post('/api/reservations/commit', {
        reservations: [booking], options: { operationId },
      });
      await db.doc('usuarios_sistema/editor').update({
        role: 'Recepción', isMasterAdmin: false, canCreateReservations: true,
      });
      const denied = await commit('halfday-reader');
      expect(denied.result?.confirmedIds ?? []).toEqual([]);
      expect((await db.doc('reservas/halfday-managed').get()).exists).toBe(false);

      await db.doc('usuarios_sistema/editor').update({ role: 'Coordinador' });
      const approved = await commit('halfday-manager');
      expect(approved.result?.confirmedIds).toEqual(['halfday-managed']);
      const stored = await db.doc('reservas/halfday-managed').get();
      expect(stored.get('mediaJornadaAutorizada')).toBe(true);
      expect(stored.get('solicitaExcepcionCalendario')).toBeUndefined();
    });

    it('requires a manager approval when booking across midnight', async () => {
      const overnight = {
        ...row('overnight-managed', '2099-11-20'),
        horaInicio: '22:00',
        horaFin: '02:00',
        terminaDiaSiguiente: true,
      };
      const write = (reservation: typeof overnight & { horarioExtendidoAutorizado?: boolean }, operationId: string) =>
        post('/api/reservations/commit', { reservations: [reservation], options: { operationId } });
      const rejected = await write(overnight, 'overnight-no-approval');
      expect(rejected.error).toMatch(/horario extendido/i);
      expect((await db.doc('reservas/overnight-managed').get()).exists).toBe(false);
      const approved = await write({ ...overnight, horarioExtendidoAutorizado: true }, 'overnight-approved');
      expect(approved.result.confirmedIds).toEqual(['overnight-managed']);
    });

    it('serializes birthdays in separate rooms for the same day', async () => {
      const fecha = '2099-11-20';
      const spaces = ['SALA 2', 'SALA 3', 'SALA 4'];
      const results = await Promise.all(spaces.map((espacio, index) => {
        const id = `race-birthday-${index}`;
        return post('/api/reservations/commit', {
          reservations: [{ ...row(id, fecha), espacio, tipoActividad: 'CUMPLEAÑOS' }],
          options: { operationId: id },
        });
      }));
      expect(results.flatMap((response) => response.result?.confirmedIds ?? [])).toHaveLength(2);
      const persisted = await db.collection('reservas').where('fecha', '==', fecha).get();
      expect(persisted.size).toBe(2);
    });

    it('enforces max 2 active birthdays per day on commit and restricts overrides to managers', async () => {
      const date = '2099-11-20';
      const bday = (id: string, espacio: string) => ({
        ...row(id, date),
        espacio,
        tipoActividad: 'CUMPLEAÑOS',
        descripcion: `Cumpleaños ${id}`,
      });
      const seed = await post('/api/reservations/commit', {
        reservations: [bday('bday-1', 'SALA 2'), bday('bday-2', 'SALA 4')],
        options: { operationId: 'bday-seed' },
      });
      expect(seed.status).toBe(200);
      expect(seed.result.confirmedIds).toEqual(['bday-1', 'bday-2']);

      const blocked = await post('/api/reservations/commit', {
        reservations: [bday('bday-3', 'SALA 3')],
        options: { operationId: 'bday-3-blocked' },
      });
      expect(blocked.discardPending).toBe(true);
      expect(blocked.result.confirmedIds).toEqual([]);
      expect(blocked.error).toMatch(/cumpleaños/i);
      expect((await db.doc('reservas/bday-3').get()).exists).toBe(false);

      await db.doc('usuarios_sistema/editor').update({ role: 'Recepción', isMasterAdmin: false });
      try {
        const nonManagerOverride = await post('/api/reservations/commit', {
          reservations: [bday('bday-3-nonmgr', 'SALA 3')],
          options: { operationId: 'bday-3-nonmgr', allowBirthdayLimitOverride: true },
        });
        expect(nonManagerOverride.status).toBe(403);
        expect((await db.doc('reservas/bday-3-nonmgr').get()).exists).toBe(false);
      } finally {
        await db.doc('usuarios_sistema/editor').update({ role: 'Administrador', isMasterAdmin: true });
      }

      const managerOverride = await post('/api/reservations/commit', {
        reservations: [bday('bday-3-mgr', 'SALA 3')],
        options: { operationId: 'bday-3-mgr', allowBirthdayLimitOverride: true },
      });
      expect(managerOverride.error).toBeUndefined();
      expect((await db.doc('reservas/bday-3-mgr').get()).exists).toBe(true);
    });
  },
);
