import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const localHosts = new Set(['127.0.0.1:3000', '127.0.0.1:8087', '127.0.0.1:9099']);
const date = '2099-11-20';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route =>
    localHosts.has(new URL(route.request().url()).host) ? route.continue() : route.abort(),
  );
});

async function signIn(page: Page, account: string) {
  await page.goto('/');
  await page.getByRole('button', { name: account, exact: true }).click();
  await page.getByLabel(`Contraseña de ${account}`).fill('Pruebas-locales-123!');
  const signedIn = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/auth/session' && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  const response = await signedIn;
  expect(response.ok()).toBe(true);
  const { token } = await response.json();
  expect(typeof token).toBe('string');
  // Use the real session created by the browser and the same API as the reservation form.
  return { Authorization: `Bearer ${token}` };
}

function booking(espacio: string, fecha = date) {
  return {
    id: randomUUID(), fecha, espacio,
    horaInicio: '10:00', horaFin: '11:00', responsable: 'Persona de prueba',
    tipoActividad: 'TALLER', descripcion: 'Actividad de prueba',
    actividadRecurrente: 'No', estado: 'activa', version: 0,
  };
}

async function commit(page: Page, headers: Record<string, string>, row: ReturnType<typeof booking>,
  options: Record<string, unknown> = {},
) {
  const response = await page.request.post('/api/reservations/commit', {
    headers, data: { reservations: [row], options: { operationId: randomUUID(), ...options } },
  });
  return { status: response.status(), body: await response.json() };
}

test('creates, edits and deletes a reservation using a browser session', async ({ page }, info) => {
  const headers = await signIn(page, 'Gestor de prueba');
  const row = booking(info.project.name === 'desktop' ? 'SALA 2' : 'SALA 3');
  const created = await commit(page, headers, row);
  expect(created.body.result?.confirmedIds).toEqual([row.id]);
  const edited = await commit(page, headers, {
    ...created.body.result.reservations[0], descripcion: 'Edición de prueba',
  }, { intent: 'update', expectedVersions: { [row.id]: 1 } });
  expect(edited.body.result?.reservations[0].descripcion).toBe('Edición de prueba');

  const read = await page.request.post('/api/data/read', {
    headers, data: { kind: 'document', path: `reservas/${row.id}` },
  });
  expect(read.ok()).toBe(true);

  const removed = await page.request.post('/api/reservations/commit', {
    headers,
    data: {
      reservations: [],
      options: { operationId: randomUUID(), deletedIds: [row.id], expectedVersions: { [row.id]: 2 } },
    },
  });
  expect((await removed.json()).result?.deletedIds).toEqual([row.id]);
});

test('rejects privileged writes by readers and invalid comments by a manager', async ({ page }) => {
  const reader = await signIn(page, 'Cuenta de prueba');
  const row = { ...booking('SALA 2', '2027-01-01'), solicitaExcepcionCalendario: true };
  const denied = await commit(page, reader, row);
  expect(denied.body.result?.confirmedIds ?? []).toEqual([]);
  expect(denied.body.error).toMatch(/permiso|autoriz/i);

  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  const manager = await signIn(page, 'Gestor de prueba');
  const longComment = { ...booking('SALA 2'), comentarios: 'a'.repeat(2001) };
  const invalid = await commit(page, manager, longComment);
  expect(invalid.status).toBe(400);
  expect(invalid.body.error).toMatch(/comentarios/i);
});

test('enforces the two-birthday limit when three rooms are booked at once', async ({ page }, info) => {
  const headers = await signIn(page, 'Gestor de prueba');
  const day = info.project.name === 'desktop' ? '2099-11-20' : '2099-11-21';
  const rows = ['SALA 2', 'SALA 3', 'SALA 4'].map(room => ({
    ...booking(room, day), tipoActividad: 'Cumpleaños',
  }));
  const results = await Promise.all(rows.map(row => commit(page, headers, row)));
  const confirmed = results.flatMap(result => result.body.result?.reservations ?? []);
  expect(confirmed).toHaveLength(2);
  expect(results.some(result => /cumpleaños/i.test(result.body.error || ''))).toBe(true);
  const cleanup = await page.request.post('/api/reservations/commit', {
    headers,
    data: {
      reservations: [],
      options: {
        operationId: randomUUID(),
        deletedIds: confirmed.map(row => row.id),
        expectedVersions: Object.fromEntries(confirmed.map(row => [row.id, row.version])),
      },
    },
  });
  expect((await cleanup.json()).result?.deletedIds).toHaveLength(2);
});
