const { chromium } = require('playwright');
const { createServer } = require('node:http');
const { readFileSync, existsSync, writeFileSync, mkdirSync } = require('node:fs');
const { resolve, extname, dirname, join } = require('node:path');
const { gzipSync } = require('node:zlib');

const SPACES_FIXTURE = [
  { id: 'GIMNASIO', name: 'GIMNASIO', category: 'Deportivo', iconName: 'Activity', color: '#0284c7', description: '', activo: true },
  { id: 'SALA 2', name: 'SALA 2', category: 'Salas', iconName: 'Layers', color: '#16a34a', description: '', activo: true },
  { id: 'SALA 3', name: 'SALA 3', category: 'Salas', iconName: 'Layers', color: '#d97706', description: '', activo: true },
  { id: 'AUDITORIO', name: 'AUDITORIO', category: 'Eventos', iconName: 'Mic', color: '#7c3aed', description: '', activo: true },
];

function buildSeededReservations(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `sample-${i}`,
    fecha: `2026-10-${String(5 + (i % 20)).padStart(2, '0')}`,
    horaInicio: `${String(8 + (i % 12)).padStart(2, '0')}:00`,
    horaFin: `${String(9 + (i % 12)).padStart(2, '0')}:00`,
    espacio: ['GIMNASIO', 'SALA 2', 'SALA 3', 'AUDITORIO'][i % 4],
    responsable: `Vecino González ${i}`,
    descripcion: `Taller comunitario ${i}`,
    tipoActividad: i % 5 === 0 ? 'CUMPLEAÑOS' : 'Taller',
    actividadRecurrente: 'No',
    estado: 'activa',
    terminaDiaSiguiente: false,
    version: 0,
  }));
}

function matchesConstraints(row, constraints) {
  if (!Array.isArray(constraints) || !constraints.length) return true;
  for (const c of constraints) {
    if (!c || c.type !== 'where') continue;
    const val = row[c.field];
    if (c.op === '>=' && !(val >= c.value)) return false;
    if (c.op === '<=' && !(val <= c.value)) return false;
    if (c.op === '>' && !(val > c.value)) return false;
    if (c.op === '<' && !(val < c.value)) return false;
    if (c.op === '==' && val !== c.value) return false;
    if (c.op === '!=' && val === c.value) return false;
  }
  return true;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function readJsonBody(req) {
  return new Promise((res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { res(raw ? JSON.parse(raw) : {}); } catch { res({}); }
    });
  });
}

(async () => {
  const phase = process.argv[2] || 'after';
  const root = resolve(process.argv[3] || 'dist');
  const cpuRate = Number(process.env.BENCH_CPU_RATE || 1);
  const runs = Math.max(1, Number(process.env.BENCH_RUNS || 7));
  const warmups = Math.max(0, Number(process.env.BENCH_WARMUPS || 2));
  const outputPath = resolve(process.env.BENCH_OUTPUT || `outputs/${phase}-browser.json`);
  const screenshotsDir = process.env.BENCH_SCREENSHOTS_DIR ? resolve(process.env.BENCH_SCREENSHOTS_DIR) : null;
  const port = Number(process.env.BENCH_PORT || 8787);
  const origin = `http://127.0.0.1:${port}`;
  mkdirSync(dirname(outputPath), { recursive: true });
  if (screenshotsDir) mkdirSync(screenshotsDir, { recursive: true });

  let activeRows = [];
  const browser = await chromium.launch({
    executablePath: process.env.EDGE_PATH || undefined,
    headless: true,
  });

  const server = createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];
    if (pathname === '/api/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', serverAuthEnabled: true, googleEmergencyRedirect: false }));
      return;
    }
    if (pathname === '/api/data/listen-batch') {
      const body = await readJsonBody(req);
      const queries = Array.isArray(body.queries) ? body.queries : [];
      const results = queries.map((q) => {
        if (q.version) return { unchanged: true, version: q.version };
        if (q.path === 'reservas') {
          const docs = activeRows
            .filter((r) => matchesConstraints(r, q.constraints))
            .map((r) => ({ id: r.id, data: r }));
          return { version: `v-res-${activeRows.length}`, docs };
        }
        if (q.path === 'configuracion_sistema/espacios') {
          return { version: 'v-spaces', docs: [{ id: 'espacios', data: { data: SPACES_FIXTURE } }] };
        }
        if (q.path === 'configuracion_sistema/equipamiento') {
          return { version: 'v-equip', docs: [{ id: 'equipamiento', data: { data: [] } }] };
        }
        if (q.path === 'usuarios_sistema') {
          return { version: 'v-users', docs: [{ id: 'local-test', data: { username: 'local-test', name: 'Local Test', role: 'Administrador', initials: 'LT' } }] };
        }
        return { version: `v-${q.path}`, docs: [] };
      });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, results }));
      return;
    }
    if (pathname === '/api/data/read') {
      const body = await readJsonBody(req);
      if (body.path === 'reservas') {
        const docs = activeRows
          .filter((r) => matchesConstraints(r, body.constraints))
          .map((r) => ({ id: r.id, data: r }));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: true, docs }));
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, docs: [] }));
      return;
    }
    if (pathname.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ configured: false, connected: false, available: false, success: true, locations: [], items: [], capacity: 20, available: 20, config: null, state: {} }));
      return;
    }
    let filePath = resolve(root, '.' + pathname);
    if (!filePath.startsWith(root)) { res.writeHead(403); res.end(); return; }
    if (!existsSync(filePath) || !extname(filePath)) filePath = resolve(root, 'index.html');
    const type = {
      '.js': 'application/javascript',
      '.css': 'text/css',
      '.html': 'text/html',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.json': 'application/json',
      '.ico': 'image/x-icon',
      '.webmanifest': 'application/manifest+json',
    }[extname(filePath)] || 'application/octet-stream';
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Encoding', 'gzip');
    res.end(gzipSync(readFileSync(filePath)));
  });

  await new Promise((res) => server.listen(port, '127.0.0.1', res));
  const output = [];
  try {
    const widths = (process.env.BENCH_WIDTHS || '390,1200').split(',').map(Number);
    const counts = (process.env.BENCH_COUNTS || '500,2500,10000').split(',').map(Number);
    for (const width of widths) {
      for (const count of counts) {
        console.log(`${phase}: ${width}px / ${count} reservations / CPU ${cpuRate}x`);
        activeRows = buildSeededReservations(count);
        const context = await browser.newContext({ viewport: { width, height: 844 } });
        // Only the isolated static origin is reachable. ALL external requests abort.
        await context.route('**/*', (route) =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'),
        );
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date('2026-10-14T15:00:00Z'));
        const errors = [];
        page.on('pageerror', (err) => errors.push(err.message));
        const cdp = await context.newCDPSession(page);
        await cdp.send('Performance.enable');
        if (cpuRate > 1) {
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
        }
        await page.addInitScript(({ count: seedCount, rows }) => {
          localStorage.setItem('reservas_comunitarias_cache_v6', JSON.stringify(rows));
          localStorage.setItem('espacios_auth_user', JSON.stringify({
            username: 'local-test',
            name: 'Local Test',
            role: 'Administrador',
            initials: 'LT',
            isMasterAdmin: true,
            canCreateReservations: true,
            canEditReservations: true,
            canDeleteReservations: true,
          }));
          const sessionStart = String(Date.now());
          const sessionId = 'benchmark-local';
          localStorage.setItem('espacios_auth_session_expiry_v1', String(Date.now() + 2 * 60 * 60 * 1000));
          localStorage.setItem('espacios_auth_session_start_v1', sessionStart);
          localStorage.setItem('espacios_auth_session_id_v1', sessionId);
          sessionStorage.setItem('espacios_auth_credential_v1', JSON.stringify({
            identity: JSON.stringify(['local-test', sessionStart, sessionId]),
            token: 'benchpayload.benchsig',
          }));
          sessionStorage.setItem('gestindeespacios_preferred_view_mode', 'calendar');
          window.__benchCount = seedCount;
          window.__mutations = 0;
          new MutationObserver(() => { window.__mutations++; }).observe(document, {
            subtree: true, childList: true, attributes: true, characterData: true,
          });
        }, { count, rows: activeRows });

        const loadStart = Date.now();
        await page.goto(origin, { waitUntil: 'domcontentloaded' });
        const newBtnSelector = width >= 1024 ? '#btn-new-reservation' : '#btn-mobile-new-reservation';
        await page.locator(newBtnSelector).waitFor({ timeout: 60000 });
        await page.waitForLoadState('load');
        // Wait for October 2026 seeded reservations to actually render (never benchmark an empty month!)
        await page.waitForFunction(() => {
          const text = document.body?.innerText || '';
          return text.includes('Taller') || document.querySelectorAll('[data-reservation-id], [data-testid*="reservation"]').length > 0;
        }, null, { timeout: 20000 });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const initialLoadMs = Date.now() - loadStart;
        const renderedInfo = await page.evaluate(() => {
          const bodyText = document.body?.innerText || '';
          const tallerMatches = (bodyText.match(/Taller/g) || []).length;
          return {
            hasOctober2026: /octubre\s+2026|2026/i.test(bodyText),
            tallerVisibleMatches: tallerMatches,
            navigationTransferBytes: performance.getEntriesByType('navigation')[0]?.transferSize || 0,
            totalResourceBytes: performance.getEntriesByType('resource').reduce((acc, r) => acc + (r.transferSize || 0), 0),
          };
        });
        output.push({ name: 'initial-load', count, width, cpuRate, medianMs: initialLoadMs, p95Ms: initialLoadMs, ...renderedInfo });

        if (screenshotsDir && count === 2500) {
          await page.screenshot({ path: join(screenshotsDir, `${phase}-${width}-agenda-mes.png`), fullPage: false });
        }
        if (process.env.BENCH_INITIAL_ONLY === 'true') { await context.close(); continue; }

        const frames = () => page.evaluate(() => new Promise((res) =>
          requestAnimationFrame(() => requestAnimationFrame(() =>
            res({ duration: performance.now() - window.__start, mutations: window.__mutations - window.__before }))),
        ));

        async function measured(name, action, prepare = async () => {}, customRuns = runs, customWarmups = warmups) {
          const samples = [];
          for (let i = 0; i < customRuns + customWarmups; i++) {
            await prepare();
            await page.evaluate(() => { window.__start = performance.now(); window.__before = window.__mutations; });
            await action();
            const timing = await frames();
            if (i >= customWarmups) samples.push(timing);
          }
          const sorted = samples.map((x) => x.duration).sort((a, b) => a - b);
          const sortedMut = samples.map((s) => s.mutations).sort((a, b) => a - b);
          output.push({
            name, count, width, cpuRate,
            medianMs: percentile(sorted, 50),
            p95Ms: percentile(sorted, 95),
            minMs: Number(sorted[0].toFixed(2)),
            maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
            domMutationMedian: sortedMut[Math.floor(sortedMut.length / 2)],
          });
        }

        // 1. Open ReservationModal + continuous form typing
        await measured('open-form', async () => {
          await page.locator(newBtnSelector).click();
          await page.locator('#reservation-modal-form-body').waitFor();
        }, async () => {
          const close = page.getByRole('button', { name: 'Cerrar modal', exact: true });
          if (await close.count()) await close.click();
        });
        if (!await page.locator('#input-reserva-descripcion').isVisible()) {
          await page.locator('#toggle-wizard-mode-btn').click();
          await page.locator('#input-reserva-descripcion').waitFor();
        }
        if (screenshotsDir && count === 2500) {
          await page.screenshot({ path: join(screenshotsDir, `${phase}-${width}-reservation-modal.png`), fullPage: false });
        }
        await measured('typing-modal', async () => {
          const input = page.locator('#input-reserva-descripcion');
          await input.fill('Taller ' + Math.random().toString(36).slice(2, 8));
        });
        await page.getByRole('button', { name: 'Cerrar modal', exact: true }).click();

        // 2. Search / Filter (both mobile & desktop)
        const filterToggle = page.locator('#btn-agenda-filters');
        if (await filterToggle.isVisible()) {
          await filterToggle.click();
          await page.locator('#filter-search-input').waitFor({ timeout: 5000 }).catch(() => {});
        }
        if (await page.locator('#filter-search-input').isVisible()) {
          await measured('search-ui', async () => {
            await page.locator('#filter-search-input').fill('gonzalez 12');
          }, async () => {
            await page.locator('#filter-search-input').fill('');
          });
          await page.locator('#filter-search-input').fill('');
          if (await filterToggle.isVisible()) await filterToggle.click();
        }

        // 3. Agenda view switches (Mes <-> Día <-> Lista)
        if (await page.locator('#nav-tab-timeline').isVisible()) {
          await measured('switch-calendar-to-daily', async () => {
            await page.locator('#nav-tab-timeline').click();
          }, async () => {
            await page.locator('#nav-tab-calendar').click();
          });
          if (screenshotsDir && count === 2500) {
            await page.locator('#nav-tab-timeline').click();
            await frames();
            await page.screenshot({ path: join(screenshotsDir, `${phase}-${width}-agenda-dia.png`), fullPage: false });
          }
          await measured('switch-mobile-to-calendar', async () => {
            await page.locator('#nav-tab-calendar').click();
          }, async () => {
            await page.locator('#nav-tab-mobile').click();
          });
          if (screenshotsDir && count === 2500 && width < 768) {
            await page.locator('#nav-tab-mobile').click();
            await frames();
            await page.screenshot({ path: join(screenshotsDir, `${phase}-${width}-agenda-lista.png`), fullPage: false });
            await page.locator('#nav-tab-calendar').click();
          }
        }

        // 4. Desktop secondary view switches + screenshots + memory stability check
        if (width >= 1024) {
          const tabs = [
            ['spaces', '#nav-header-tab-spaces'],
            ['conflicts', '#nav-header-tab-conflicts'],
            ['ratings', '#nav-header-tab-ratings'],
            ['analytics', '#nav-header-tab-analytics'],
            ['admin', '#nav-header-tab-admin'],
          ];
          for (const [label, sel] of tabs) {
            if (await page.locator(sel).isVisible()) {
              await measured(`view-${label}`, async () => {
                await page.locator(sel).click();
                await page.waitForTimeout(30);
              }, async () => {
                await page.locator('#nav-header-tab-agenda').click();
                await page.waitForTimeout(20);
              }, Math.min(runs, 5), 1);
              if (screenshotsDir && count === 2500) {
                await page.locator(sel).click();
                await page.waitForTimeout(250);
                await frames();
                await page.screenshot({ path: join(screenshotsDir, `${phase}-${width}-view-${label}.png`), fullPage: false });
              }
            }
          }
          await page.locator('#nav-header-tab-agenda').click();
          await frames();
        }

        // 5. JS heap memory growth check over 10 repeated open/close cycles
        const readHeapMb = async () => {
          await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
          const { metrics } = await cdp.send('Performance.getMetrics');
          const used = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value || 0;
          return Number((used / (1024 * 1024)).toFixed(2));
        };
        const heapBeforeMb = await readHeapMb();
        for (let cycle = 0; cycle < 10; cycle++) {
          await page.locator(newBtnSelector).click();
          await page.locator('#reservation-modal-form-body').waitFor();
          await page.getByRole('button', { name: 'Cerrar modal', exact: true }).click();
          if (width >= 1024) {
            await page.locator('#nav-header-tab-conflicts').click();
            await page.locator('#nav-header-tab-agenda').click();
          }
        }
        const heapAfterMb = await readHeapMb();
        output.push({
          name: 'memory-10-cycles',
          count, width, cpuRate,
          heapBeforeMb,
          heapAfterMb,
          heapDeltaMb: Number((heapAfterMb - heapBeforeMb).toFixed(2)),
          errors,
        });

        writeFileSync(outputPath, JSON.stringify({ phase, engine: 'Edge headless', cpuRate, runs, warmups, cloud: 'blocked', output }, null, 2));
        await context.close();
      }
    }
    writeFileSync(outputPath, JSON.stringify({ phase, engine: 'Edge headless', cpuRate, runs, warmups, cloud: 'blocked', output }, null, 2));
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
