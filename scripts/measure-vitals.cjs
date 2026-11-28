const { chromium } = require('playwright');
const { createServer } = require('node:http');
const { readFileSync, existsSync, writeFileSync } = require('node:fs');
const { resolve, extname } = require('node:path');
const { gzipSync } = require('node:zlib');

async function runProfile(browser, { label, phase, count, cpuRate, simulateSlowNetwork }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 844 } });
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === 'http://127.0.0.1:8788' ? route.continue() : route.abort('blockedbyclient')
  );
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  const cdp = await context.newCDPSession(page);
  if (cpuRate > 1) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
  }
  if (simulateSlowNetwork) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1600 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
  }

  await page.addInitScript(({ count }) => {
    const rows = Array.from({ length: count }, (_, i) => ({
      id: `sample-${i}`,
      fecha: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}`,
      horaInicio: `${String(8 + (i % 12)).padStart(2, '0')}:00`,
      horaFin: `${String(9 + (i % 12)).padStart(2, '0')}:00`,
      espacio: i === 0 ? 'SALA 2 / SALA 3' : ['GIMNASIO', 'SALA 2', 'SALA 3', 'AUDITORIO'][i % 4],
      responsable: `Vecino González ${i}`,
      descripcion: `Taller comunitario ${i}`,
      tipoActividad: 'Taller',
      actividadRecurrente: 'No',
      estado: 'activa',
      terminaDiaSiguiente: false,
      version: 0,
    }));
    localStorage.setItem('reservas_comunitarias_cache_v6', JSON.stringify(rows));
    localStorage.setItem(
      'espacios_auth_user',
      JSON.stringify({
        username: 'local-test',
        name: 'Local Test',
        role: 'Administrador',
        initials: 'LT',
        canCreateReservations: true,
        canEditReservations: true,
        canDeleteReservations: true,
      })
    );
    localStorage.setItem('espacios_auth_token_v2', 'benchpayload.benchsig');
    localStorage.setItem('espacios_auth_session_expiry_v1', String(Date.now() + 2 * 60 * 60 * 1000));
    localStorage.setItem('espacios_auth_session_start_v1', String(Date.now()));
    localStorage.setItem('app_view_preference', 'calendar');

    window.__lcpMs = null;
    window.__cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__lcpMs = entry.startTime;
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__cls += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  }, { count });

  const navStart = performance.now();
  await page.goto('http://127.0.0.1:8788', { waitUntil: 'domcontentloaded' });
  await page.locator('#btn-new-reservation').waitFor({ timeout: 60000 });
  await page.waitForLoadState('load');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const readyMs = Number((performance.now() - navStart).toFixed(2));

  await page.locator('#nav-tab-timeline').click();
  await page.locator('[data-reservation-id], #timeline-grid, main').first().waitFor();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const sw1Start = performance.now();
  await page.locator('#nav-tab-calendar').click();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const toCalendarMs = Number((performance.now() - sw1Start).toFixed(2));

  const sw2Start = performance.now();
  await page.locator('#nav-tab-timeline').click();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const toTimelineMs = Number((performance.now() - sw2Start).toFixed(2));

  await page.locator('#nav-header-tab-spaces').click();
  await page.getByText('Tablero de Espacios Comunitarios').waitFor({ timeout: 15000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const sw3Start = performance.now();
  await page.locator('#nav-header-tab-agenda').click();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const toAgendaFromSpacesMs = Number((performance.now() - sw3Start).toFixed(2));

  const vitals = await page.evaluate(() => ({
    lcpMs: window.__lcpMs !== null ? Number(window.__lcpMs.toFixed(2)) : null,
    cls: Number(window.__cls.toFixed(4)),
    heapUsedMb: performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null,
  }));

  await context.close();
  return {
    label,
    phase,
    count,
    cpuRate,
    network: simulateSlowNetwork ? '150ms RTT / 1.6 Mbps' : 'local',
    readyMs,
    ...vitals,
    warmSwitchMs: { toCalendarMs, toTimelineMs, toAgendaFromSpacesMs },
    errors,
  };
}

(async () => {
  const phase = process.argv[2] || 'after';
  const root = resolve(process.argv[3] || 'dist');
  const browser = await chromium.launch({
    executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });

  const server = createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      setTimeout(() => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ configured: false, connected: false, available: false, success: false }));
      }, 150);
      return;
    }
    let filePath = resolve(root, '.' + req.url.split('?')[0]);
    if (!filePath.startsWith(root)) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (!existsSync(filePath) || !extname(filePath)) filePath = resolve(root, 'index.html');
    const type = {
      '.js': 'application/javascript',
      '.css': 'text/css',
      '.html': 'text/html',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.json': 'application/json',
    }[extname(filePath)] || 'application/octet-stream';
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Encoding', 'gzip');
    res.end(gzipSync(readFileSync(filePath)));
  });

  await new Promise((r) => server.listen(8788, '127.0.0.1', r));

  try {
    const throttledStress = await runProfile(browser, {
      label: 'throttledStress',
      phase,
      count: 10000,
      cpuRate: 4,
      simulateSlowNetwork: true,
    });
    const standardDesktop = await runProfile(browser, {
      label: 'standardDesktop',
      phase,
      count: 1000,
      cpuRate: 1,
      simulateSlowNetwork: false,
    });
    const out = { phase, throttledStress, standardDesktop };
    writeFileSync(`outputs/${phase}-vitals.json`, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
