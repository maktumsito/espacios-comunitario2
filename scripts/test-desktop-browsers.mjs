import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { build, preview } from 'vite';

const targets = {
  edge: [chromium, 'msedge'],
  chrome: [chromium, 'chrome'],
  firefox: [firefox],
  webkit: [webkit],
};
const selected = process.argv.slice(2);
if (!selected.length) selected.push('edge', 'chrome', 'firefox');
for (const target of selected) assert.ok(Object.hasOwn(targets, target), `Navegador desconocido: ${target}`);

const room = {
  id: 'SALA QA',
  name: 'SALA QA',
  category: 'General',
  iconName: 'Layers',
  color: '#0284c7',
  description: 'Espacio de prueba',
  activo: false,
};

async function configureContext(context, origin, state) {
  await context.addInitScript(actor => {
    if (localStorage.getItem('espacios_auth_user')) return;
    localStorage.setItem('cc_sidebar_hidden_v1', '0');
    localStorage.setItem('espacios_auth_user', JSON.stringify({
      username: 'qa', name: 'Control de calidad', role: 'Administrador', initials: 'QA', ...actor,
    }));
    localStorage.setItem('espacios_auth_token_v2', 'fixture.fixture');
    localStorage.setItem('espacios_auth_session_start_v1', String(Date.now()));
    localStorage.setItem('espacios_auth_session_expiry_v1', String(Date.now() + 3_600_000));
    localStorage.setItem('espacios_auth_token_expiry_v1', String(Date.now() + 3_600_000));
  }, state.actor ?? {});
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const catalog = { id: 'espacios', data: { data: [state.room] } };
    if (url.pathname === '/api/data/listen-batch') {
      return route.fulfill({ json: { success: true, results: request.postDataJSON().queries.map(query => ({
        version: String(state.version),
        docs: query.path === 'configuracion_sistema' ? [catalog] : query.path === 'reservas' ? state.reservations ?? [] : [],
      })) } });
    }
    if (url.pathname === '/api/reservations/commit') {
      const body = request.postDataJSON();
      if (!state.commitReservation) {
        state.unexpectedWrites.push(body);
        return route.fulfill({ status: 400, json: { success: false, error: 'Escritura inesperada' } });
      }
      return state.commitReservation(route, body);
    }
    if (url.pathname === '/api/data/write') {
      const writes = request.postDataJSON().writes;
      const next = writes[0]?.data?.data?.[0];
      if (writes.length !== 1 || writes[0].path !== 'configuracion_sistema/espacios'
        || next?.id !== room.id || typeof next.activo !== 'boolean'
        || request.headers().authorization !== 'Bearer fixture.fixture') {
        state.unexpectedWrites.push(writes);
        return route.fulfill({ status: 400, json: { success: false, error: 'Escritura inesperada' } });
      }
      state.attempts.push(next.activo);
      if (state.reject) {
        state.reject = false;
        return route.fulfill({ status: 403, json: { success: false, error: 'Cambio de prueba denegado' } });
      }
      state.room = next;
      state.version += 1;
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { success: true, docs: [], users: [], connected: false } });
  });
}

async function openAdmin(page, origin) {
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('#nav-tab-admin').click();
}

const activate = page => page.getByRole('button', { name: 'Activar SALA QA', exact: true });
const deactivate = page => page.getByRole('button', { name: 'Desactivar SALA QA', exact: true });

async function checkGuidedReservation(browser, origin, target) {
  for (const width of [320, 390, 768, 1366]) {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height: 860 } });
    const state = { room: { ...room, activo: true }, version: 1, attempts: [], unexpectedWrites: [] };
    try {
      await configureContext(context, origin, state);
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date("2026-10-14T15:00:00Z"));
      const times = [];
      for (let trial = 0; trial < 5; trial++) {
        await page.goto(origin, { waitUntil: 'domcontentloaded' });
        await page.evaluate(() => localStorage.clear());
        await page.reload({ waitUntil: 'domcontentloaded' });
        const create = page.locator(width < 1024 ? '#btn-mobile-new-reservation' : '#btn-new-reservation');
        await create.click();
        const form = page.locator('#reservation-modal-form');
        const description = form.locator('#input-reserva-descripcion');
        await description.pressSequentially('Taller de prueba');
        assert.equal(await description.inputValue(), 'Taller de prueba');
        const next = form.locator('#btn-wizard-next');
        const started = performance.now();
        await next.click();
        assert.equal(await form.locator('#input-reserva-espacio').inputValue(), room.name);
        await next.click();
        const contact = form.locator('#input-reserva-responsable');
        await contact.pressSequentially('Persona de prueba');
        assert.equal(await contact.inputValue(), 'Persona de prueba');
        await next.click();
        await form.locator('#wizard-step-tab-5[aria-current="step"]').waitFor();
        times.push(Math.round(performance.now() - started));
        assert.equal(await form.locator('#wizard-step-tab-4').count(), 0);
        assert.equal(await form.locator('[aria-current="step"]').getAttribute('id'), 'wizard-step-tab-5');
        assert.ok(await form.locator('#btn-submit-reservation').isVisible());
        const documentFits = await page.evaluate(() =>
          document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
        assert.ok(documentFits, 'El formulario no debe desbordar el ancho del documento');
      }
      assert.deepEqual(state.attempts, []);
      assert.deepEqual(state.unexpectedWrites, []);
      console.log(target, width + ' px', 'avance guiado (3 clics), tiempos de la simulaci\u00f3n en ms:', times);
    } finally {
      await context.close();
    }
  }
}

async function checkAnalytics(browser, origin, target) {
  for (const width of [390, 1366]) {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height: 860 } });
    const state = { room: { ...room, activo: true }, version: 1, attempts: [], unexpectedWrites: [] };
    try {
      await configureContext(context, origin, state);
      const page = await context.newPage();
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      if (width < 1024) {
        await page.locator('#btn-mobile-more-tools').click();
        await page.getByRole('button', { name: 'Informes', exact: true }).click();
      } else {
        await page.locator('#nav-tab-analytics').click();
      }
      await page.getByRole('heading', { name: 'Informes de reservas' }).waitFor();
      await page.getByRole('button', { name: 'Revisar período, logística y pendientes' }).click();
      await page.getByText(/America\/Santiago/).first().waitFor();
      await page.getByRole('combobox', { name: 'Período', exact: true }).selectOption('mensual');
      await page.getByText(/0 reservas activas · 0 realizadas/).waitFor();
      await page.getByText(/Preparación y equipos \(0\)/).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
      await page.getByRole('button', { name: 'Cerrar revisión' }).click();
      await page.getByRole('button', { name: 'Lista y tabla' }).click();
      const table = page.getByRole('table', { name: 'Cantidad de reservas por hora' });
      assert.equal(await table.getByRole('row').count(), 16);
      await page.getByRole('button', { name: 'Filtrar informe' }).click();
      await page.locator('#filter-search-input:focus').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#btn-report-filters:focus').waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
      assert.deepEqual(state.unexpectedWrites, []);
      console.log(target, width + ' px', 'informe: tabla visible y foco en filtros');
    } finally {
      await context.close();
    }
  }
}

async function checkConflictSuggestion(browser, origin, target) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1366, height: 860 } });
  const state = {
    room: { ...room, activo: true }, version: 1, attempts: [], unexpectedWrites: [],
    reservations: ['a', 'b'].map(id => ({
      id: 'qa-conflict-' + id,
      data: {
        fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00', espacio: room.name,
        responsable: 'Grupo de prueba ' + id, descripcion: 'Actividad de prueba ' + id,
        tipoActividad: 'TALLER CCD', actividadRecurrente: 'No', estado: 'activa', version: 1,
      },
    })),
  };
  try {
    await configureContext(context, origin, state);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await page.clock.setFixedTime(new Date('2026-10-14T15:00:00Z'));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('#nav-tab-conflicts').click();
    await page.getByRole('button', { name: 'Ver sugerencias para mover de horario o sala' }).click();
    await page.getByRole('button', { name: 'Revisar cambio' }).first().click();
    const form = page.locator('#reservation-modal-form');
    await form.getByText(/Revisa la fecha, el horario y el espacio sugeridos/).waitFor();
    await page.waitForFunction(() => {
      const date = document.querySelector('#reservation-modal-form #input-reserva-fecha')?.value;
      const start = document.querySelector('#reservation-modal-form #input-reserva-inicio')?.value;
      return date && start && (date !== '14/10/2026' || start !== '10:00');
    });
    const date = await form.locator('#input-reserva-fecha').inputValue();
    const start = await form.locator('#input-reserva-inicio').inputValue();
    assert.ok(date !== '14/10/2026' || start !== '10:00');
    assert.deepEqual(state.unexpectedWrites, []);
    console.log(target, 'conflictos: la propuesta llega al editor y sigue pendiente de confirmaci\u00f3n');
  } finally {
    await context.close();
  }
}

async function checkAttendance(browser, origin, target) {
  const row = {
    id: 'qa-attendance',
    data: {
      fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00', espacio: room.name,
      tipoActividad: 'TALLER CCD', descripcion: 'Taller para verificar asistencia',
      responsable: 'Grupo de prueba', actividadRecurrente: 'No', version: 2, estado: 'activa',
      realizada: 'Sí', cantidadParticipantes: 15,
      checkInRegistro: {
        estado: 'Sí', participantesReales: 19, registradoPor: 'Control de calidad',
        fechaHora: '2026-10-14T14:00:00Z', notas: 'Registro histórico de prueba',
      },
    },
  };
  const state = { room: { ...room, activo: true }, reservations: [row], version: 1, attempts: [], unexpectedWrites: [] };
  const originalReservation = JSON.stringify(row);
  const screenshotsDir = await mkdtemp(join(tmpdir(), 'espacios-attendance-' + target + '-'));
  for (const canEditReservations of [false, true]) {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 860 } });
    state.actor = { role: 'Auxiliar', canEditReservations };
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.clock.setFixedTime(new Date('2026-10-14T15:00:00Z'));
      await configureContext(context, origin, state);
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.getByText('Taller Para Verificar Asistencia', { exact: true }).first().waitFor();
      await page.getByText('Asistencia: Realizada', { exact: true }).waitFor();
      const attendanceActions = () => page.getByRole('button', { name: /^(?:Registrar asistencia|Asistencia:|Check-in|Marcar como realizada|Marcar como pendiente|Marcar como no asistida)/i });
      assert.equal(await attendanceActions().count(), 0);
      await page.getByRole('button', { name: 'Mostrar acciones de la reserva', exact: true }).click();
      assert.equal(await attendanceActions().count(), 0);
      assert.equal(await page.getByRole('menuitem', { name: /asistencia|check-in|marcar como realizada|marcar como pendiente/i }).count(), 0);
      await page.getByRole('button', { name: 'Mostrar acciones de la reserva', exact: true }).click();
      if (canEditReservations) {
        await page.screenshot({ path: join(screenshotsDir, 'mobile-agenda.png'), fullPage: true });
      }
      await page.getByRole('button', { name: /^Ver detalles de Taller Para Verificar Asistencia/ }).click();
      const detail = page.getByRole('dialog');
      await detail.getByText('19 asistentes registrados', { exact: true }).waitFor();
      await detail.getByText('Realizada (Asistió)', { exact: true }).waitFor();
      await detail.getByText('"Registro histórico de prueba"', { exact: true }).waitFor();
      assert.equal(await attendanceActions().count(), 0);
      assert.equal(await page.locator('#quick-check-in-modal').count(), 0);
      await page.setViewportSize({ width: 1366, height: 860 });
      await detail.getByText('19 asistentes registrados', { exact: true }).waitFor();
      assert.equal(await attendanceActions().count(), 0);
      if (canEditReservations) {
        await page.screenshot({ path: join(screenshotsDir, 'desktop-detail.png'), fullPage: true });
      }
      assert.equal(JSON.stringify(state.reservations[0]), originalReservation);
      assert.deepEqual(state.attempts, []);
      assert.deepEqual(state.unexpectedWrites, []);
    } finally {
      await context.close();
    }
  }
  console.log(target, 'asistencia: historial visible sin check-in, acciones rápidas ni escrituras; capturas:', screenshotsDir);
}

async function checkRatingKeyboard(browser, origin, target) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 860 } });
  const state = {
    room: { ...room, activo: true }, version: 1, attempts: [], unexpectedWrites: [],
    reservations: [{
      id: 'qa-rating',
      data: {
        fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00', espacio: room.name,
        responsable: 'Grupo de prueba', descripcion: 'Cumplea\u00f1os de prueba', tipoActividad: 'CUMPLEA\u00d1OS',
        actividadRecurrente: 'No', estado: 'activa',
      },
    }],
  };
  try {
    await configureContext(context, origin, state);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.clock.setFixedTime(new Date('2026-10-14T18:00:00Z'));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('#btn-mobile-more-tools').click();
    await page.getByRole('button', { name: 'Calificaciones', exact: true }).click();
    await page.getByRole('button', { name: /Calificar Cumplea.os/ }).click();
    const first = page.locator('#rating-general-star-1');
    await first.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const third = page.locator('#rating-general-star-3:focus');
    await third.waitFor();
    assert.ok(await third.isChecked());
    assert.deepEqual(state.unexpectedWrites, []);
    console.log(target, 'calificaciones: teclado y foco conservado en el criterio');
  } finally {
    await context.close();
  }
}

async function checkCsvExports(browser, origin, target) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1366, height: 860 } });
  const state = {
    room: { ...room, activo: true }, version: 1, attempts: [], unexpectedWrites: [],
    reservations: ['TALLER CCD', 'CHARLA'].map((tipoActividad, index) => ({
      id: 'qa-csv-' + index,
      data: {
        fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00', espacio: room.name,
        responsable: 'Grupo de prueba', descripcion: index ? 'Evento excluido' : 'Evento incluido',
        tipoActividad, actividadRecurrente: 'No', estado: 'activa',
      },
    })),
  };
  try {
    await configureContext(context, origin, state);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.clock.setFixedTime(new Date('2026-10-14T18:00:00Z'));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('#btn-agenda-filters').click();
    await page.locator('#filter-activity-select').selectOption('TALLER CCD');
    await page.getByRole('button', { name: /Men. de herramientas del sistema/ }).click();
    await page.getByRole('button', { name: 'Importar, exportar y respaldos' }).click();
    await page.locator('#tab-btn-csv').click();

    async function downloadText(selector) {
      const downloadReady = page.waitForEvent('download');
      await page.locator(selector).click();
      const download = await downloadReady;
      return readFile(await download.path(), 'utf8');
    }

    const filtered = await downloadText('#btn-modal-export-filtered-csv');
    assert.match(filtered, /Evento incluido/);
    assert.doesNotMatch(filtered, /Evento excluido/);
    const all = await downloadText('#btn-modal-export-csv');
    assert.match(all, /Evento incluido/);
    assert.match(all, /Evento excluido/);
    assert.deepEqual(state.unexpectedWrites, []);
    console.log(target, 'exportaci\u00f3n CSV: descarga filtrada y descarga completa de datos cargados');
  } finally {
    await context.close();
  }
}

async function checkBrowser(target, origin) {
  const [engine, channel] = targets[target];
  const browser = await engine.launch({ channel });
  const state = { room, version: 0, reject: true, attempts: [], unexpectedWrites: [] };
  try {
    const options = { serviceWorkers: 'block', viewport: { width: 1440, height: 900 } };
    const context = await browser.newContext(options);
    const observer = await browser.newContext(options);
    await configureContext(context, origin, state);
    await configureContext(observer, origin, state);
    const page = await context.newPage();
    const secondPage = await observer.newPage();
    const errors = [];
    for (const tab of [page, secondPage]) {
      tab.setDefaultTimeout(15_000);
      tab.on('pageerror', error => errors.push(error.message));
    }
    await openAdmin(page, origin);
    await activate(page).click();
    await page.getByRole('alert').getByText('Cambio de prueba denegado', { exact: true }).waitFor();
    assert.equal(state.room.activo, false);

    const refreshedCatalog = page.waitForResponse(response =>
      response.url() === `${origin}/api/data/listen-batch`
      && response.request().postDataJSON().queries.some(query => query.path === 'configuracion_sistema')
      && state.version === 1);
    await activate(page).click();
    await deactivate(page).waitFor();
    await (await refreshedCatalog).finished();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#nav-tab-admin').click();
    await deactivate(page).waitFor();

    await openAdmin(secondPage, origin);
    await deactivate(secondPage).waitFor();
    await secondPage.locator('#nav-tab-spaces').click();
    await secondPage.getByText(room.name, { exact: true }).first().waitFor();

    await deactivate(page).click();
    await activate(page).waitFor();
    await openAdmin(secondPage, origin);
    await activate(secondPage).waitFor();
    await secondPage.locator('#nav-tab-spaces').click();
    await secondPage.getByText(room.name, { exact: true }).waitFor({ state: 'hidden' });
    assert.deepEqual(state.attempts, [true, true, false]);
    assert.deepEqual(state.unexpectedWrites, []);
    assert.deepEqual(errors, []);
    console.log(`${target} ${browser.version()} · rechazo, reintento, recarga y directorio correctos en dos sesiones`);
    await checkGuidedReservation(browser, origin, target);
    await checkAnalytics(browser, origin, target);
    await checkConflictSuggestion(browser, origin, target);
    await checkAttendance(browser, origin, target);
    await checkRatingKeyboard(browser, origin, target);
    await checkCsvExports(browser, origin, target);
  } finally {
    await browser.close();
  }
}

const outDir = await mkdtemp(join(tmpdir(), 'espacios-browser-'));
const previousTestMode = process.env.VITE_LOCAL_TEST_MODE;
let server;
try {
  process.env.VITE_LOCAL_TEST_MODE = 'true';
  await build({ build: { outDir }, logLevel: 'error' });
  server = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const results = await Promise.allSettled(selected.map(target => checkBrowser(target, origin)));
  for (const [index, result] of results.entries()) {
    if (result.status !== 'rejected') continue;
    console.error(selected[index], result.reason);
    process.exitCode = 1;
  }
} finally {
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
  if (previousTestMode === undefined) delete process.env.VITE_LOCAL_TEST_MODE;
  else process.env.VITE_LOCAL_TEST_MODE = previousTestMode;
  await rm(outDir, { recursive: true, force: true });
}
