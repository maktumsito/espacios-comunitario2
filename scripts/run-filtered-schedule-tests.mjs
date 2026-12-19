import assert from 'node:assert/strict';
import { register } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Register a minimal loader hook so extensionless TypeScript relative imports and
// type-only imports without `import type` resolve cleanly under Node 22 strip-types
const loaderCode = `
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier) && context.parentURL?.startsWith('file:')) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
      const candidate = path.resolve(parentDir, specifier + ext);
      if (fs.existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:') && url.endsWith('.ts')) {
    const filePath = fileURLToPath(url);
    const source = fs.readFileSync(filePath, 'utf8');
    // Rewrite bare imports from types.ts so Node strip-types treats erased interfaces as type-only
    const patched = source.replace(
      /import\\s+\\{([^}]+)\\}\\s+from\\s+(['"][^'"]*\\/types['"]);/g,
      'import type {$1} from $2;'
    );
    if (patched !== source) {
      return { format: 'module-typescript', source: patched, shortCircuit: true };
    }
  }
  return nextLoad(url, context);
}
`;

register(`data:text/javascript;base64,${Buffer.from(loaderCode, 'utf8').toString('base64')}`, pathToFileURL(path.resolve('.')));

const {
  MAX_FILTERED_SCHEDULE_RANGE_DAYS,
  buildFilteredScheduleFilename,
  buildFilteredScheduleRows,
  escapeXml,
  filterReservationsForSchedule,
  generateFilteredScheduleCsv,
  generateFilteredScheduleExcelXml,
  getFilteredScheduleExcelColumns,
  getWeekdayFromDateStr,
  neutralizeSpreadsheetFormula,
  sanitizeExportFilename,
  summarizeFilteredSchedule,
  validateDateRange
} = await import('../src/utils/filteredScheduleExport.ts');

const SPACES = [
  { id: 'SALA 2', name: 'SALA 2', capacity: 25, category: 'Salas', iconName: 'Users', color: '#2563eb', activo: true },
  { id: 'SALA 3', name: 'SALA 3', capacity: 25, category: 'Salas', iconName: 'Users', color: '#2563eb', activo: true },
  { id: 'AUDITORIO', name: 'AUDITORIO', capacity: 150, category: 'Eventos', iconName: 'Presentation', color: '#c026d3', activo: true },
  { id: 'BODEGA', name: 'BODEGA', capacity: 10, category: 'Otros', iconName: 'Box', color: '#64748b', activo: false }
];

const makeRes = (id, overrides = {}) => ({
  id,
  fecha: '2026-12-07',
  horaInicio: '10:00',
  horaFin: '12:00',
  espacio: 'SALA 2',
  responsable: 'María González',
  tipoActividad: 'Taller',
  descripcion: `Actividad ${id}`,
  actividadRecurrente: 'No',
  rut: '12.345.678-9',
  telefonoContacto: '+56912345678',
  emailContacto: 'maria@example.com',
  domicilio: 'Av. Diaguitas 100',
  ...overrides
});

const results = [];
async function test(id, fn) {
  try {
    await fn();
    results.push({ id, status: 'PASSED' });
  } catch (err) {
    results.push({ id, status: 'FAILED', error: err?.stack || err?.message || String(err) });
  }
}

await test('FS-001: Date range validation and max 366 days bound', () => {
  assert.deepEqual(validateDateRange('2026-12-01', '2026-12-07'), { valid: true, days: 7 });
  assert.equal(validateDateRange('2026-12-10', '2026-12-01').valid, false);
  assert.equal(validateDateRange('2026-02-30', '2026-03-05').valid, false);
  assert.deepEqual(validateDateRange('2026-01-01', '2027-01-01'), {
    valid: true,
    days: MAX_FILTERED_SCHEDULE_RANGE_DAYS
  });
  assert.equal(validateDateRange('2026-01-01', '2027-01-02').valid, false);
});

await test('FS-002: Weekday parsing from YYYY-MM-DD without timezone drift', () => {
  assert.equal(getWeekdayFromDateStr('2026-12-07'), 1);
  assert.equal(getWeekdayFromDateStr('2026-12-08'), 2);
  assert.equal(getWeekdayFromDateStr('2026-12-12'), 6);
  assert.equal(getWeekdayFromDateStr('2026-12-13'), 0);
  assert.equal(getWeekdayFromDateStr('bad-date'), null);
});

await test('FS-003: Space, compound space, weekday, and active status filtering', () => {
  const sample = [
    makeRes('mon-s2', { fecha: '2026-12-07', espacio: 'SALA 2', horaInicio: '14:00' }),
    makeRes('tue-compound', { fecha: '2026-12-08', espacio: 'SALA 2 / SALA 3', horaInicio: '09:00' }),
    makeRes('sat-aud', { fecha: '2026-12-12', espacio: 'AUDITORIO', horaInicio: '11:00' }),
    makeRes('disabled-space', { fecha: '2026-12-07', espacio: 'BODEGA' }),
    makeRes('cancelled', { fecha: '2026-12-07', espacio: 'SALA 2', estado: 'Cancelada' }),
    makeRes('replaced', { fecha: '2026-12-07', espacio: 'SALA 2', reemplazadaPorReservaId: 'other-1' }),
    makeRes('out-of-range', { fecha: '2026-12-20', espacio: 'SALA 2' })
  ];

  const businessSala2 = filterReservationsForSchedule(sample, SPACES, {
    startDate: '2026-12-07',
    endDate: '2026-12-14',
    spaces: ['SALA 2'],
    weekdays: [1, 2, 3, 4, 5]
  });
  assert.deepEqual(businessSala2.map((r) => r.id), ['mon-s2', 'tue-compound']);

  const weekendAll = filterReservationsForSchedule(sample, SPACES, {
    startDate: '2026-12-07',
    endDate: '2026-12-14',
    spaces: [],
    weekdays: [6, 0]
  });
  assert.deepEqual(weekendAll.map((r) => r.id), ['sat-aud']);

  const withInactive = filterReservationsForSchedule(sample, SPACES, {
    startDate: '2026-12-07',
    endDate: '2026-12-14',
    spaces: ['SALA 2'],
    weekdays: [1, 2],
    includeInactive: true,
    groupBy: 'space'
  });
  assert.equal(withInactive.some((r) => r.id === 'cancelled'), true);
  assert.equal(withInactive.some((r) => r.id === 'replaced'), true);
  assert.equal(withInactive.some((r) => r.id === 'disabled-space'), false);
});

await test('FS-004: Grouping sort order (date vs space)', () => {
  const sample = [
    makeRes('b', { fecha: '2026-12-08', horaInicio: '09:00', espacio: 'AUDITORIO' }),
    makeRes('a', { fecha: '2026-12-07', horaInicio: '10:00', espacio: 'SALA 2' }),
    makeRes('c', { fecha: '2026-12-09', horaInicio: '08:00', espacio: 'AUDITORIO' })
  ];

  const byDate = filterReservationsForSchedule(sample, SPACES, {
    startDate: '2026-12-07',
    endDate: '2026-12-10',
    spaces: [],
    weekdays: [],
    groupBy: 'date'
  });
  assert.deepEqual(byDate.map((r) => r.id), ['a', 'b', 'c']);

  const bySpace = filterReservationsForSchedule(sample, SPACES, {
    startDate: '2026-12-07',
    endDate: '2026-12-10',
    spaces: [],
    weekdays: [],
    groupBy: 'space'
  });
  assert.deepEqual(bySpace.map((r) => r.id), ['b', 'c', 'a']);
});

await test('FS-005: PII minimization, CSV formula defense, and Excel XML safety', () => {
  const sample = [
    makeRes('formula-risk', {
      fecha: '2026-12-08',
      descripcion: '=CMD("calc")',
      comentarios: '+SUM(A1:A2) & <script>alert(1)</script>',
      responsable: '@attacker'
    })
  ];

  const criteria = {
    startDate: '2026-12-08',
    endDate: '2026-12-08',
    spaces: ['SALA 2'],
    weekdays: [2],
    includePersonalData: false
  };

  const filtered = filterReservationsForSchedule(sample, SPACES, criteria);
  const rows = buildFilteredScheduleRows(filtered, false);
  assert.equal(rows[0].rut, '');
  assert.equal(rows[0].emailContacto, '');
  assert.ok(rows[0].feriado.length > 0);

  const summary = summarizeFilteredSchedule(rows);
  assert.equal(summary.totalRows, 1);
  assert.equal(summary.holidayCount, 1);

  const csv = generateFilteredScheduleCsv(rows, criteria, ';');
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.match(csv, /'=cmd/i);
  assert.ok(csv.includes("'+SUM"));
  assert.match(csv, /'@attacker/i);
  assert.equal(csv.includes('12.345.678-9'), false);
  assert.equal(csv.includes('maria@example.com'), false);

  const xml = generateFilteredScheduleExcelXml(rows, criteria, {
    generatedAtChile: '01-12-2026 23:40',
    generatedBy: 'Admin Test'
  });
  assert.ok(xml.includes('<?mso-application progid="Excel.Sheet"?>'));
  assert.ok(xml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.match(xml, /&apos;=cmd/i);
  assert.equal(xml.includes('<script>'), false);
  assert.equal(xml.includes('12.345.678-9'), false);

  const expectedExcelHeaders = [
    'Fecha',
    'Día',
    'Hora Inicio',
    'Hora Fin',
    'Espacio',
    'Actividad / Descripción',
    'Tipo Actividad',
    'Tipo Préstamo',
    'Responsable',
    'Estado',
    'Comentarios'
  ];
  assert.deepEqual(
    getFilteredScheduleExcelColumns(false).map((col) => col.header),
    expectedExcelHeaders
  );
  const actualExcelHeaders = Array.from(
    xml.matchAll(/<Cell ss:StyleID="Header"><Data ss:Type="String">([^<]*)<\/Data><\/Cell>/g),
    (match) => match[1]
  );
  assert.deepEqual(actualExcelHeaders, expectedExcelHeaders);
  assert.equal(actualExcelHeaders.includes('Feriado'), false);
  assert.equal(actualExcelHeaders.includes('Unidad Municipal'), false);
  assert.equal(actualExcelHeaders.includes('Participantes'), false);
});

await test('FS-006: Optional PII mode and filename sanitization', () => {
  const rows = buildFilteredScheduleRows([makeRes('with-pii')], true);
  assert.equal(rows[0].rut, '12.345.678-9');
  assert.equal(rows[0].telefonoContacto, '+56912345678');

  const csv = generateFilteredScheduleCsv(rows, {
    startDate: '2026-12-07',
    endDate: '2026-12-07',
    spaces: [],
    weekdays: [],
    includePersonalData: true
  });
  assert.ok(csv.includes('12.345.678-9'));
  assert.ok(csv.includes('maria@example.com'));

  assert.equal(neutralizeSpreadsheetFormula('=1+1'), "'=1+1");
  assert.equal(escapeXml('a & b < c > d "e" \'f\''), 'a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;');
  assert.equal(sanitizeExportFilename('../hack?/planilla', 'pdf'), 'hack_planilla.pdf');
  assert.equal(
    buildFilteredScheduleFilename(
      { startDate: '2026-12-01', endDate: '2026-12-31', spaces: ['SALA 2'] },
      'xls'
    ),
    'planilla_filtrada_2026-12-01_a_2026-12-31_SALA_2.xls'
  );
});

const failed = results.filter((r) => r.status === 'FAILED');
console.log(JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
if (failed.length > 0) {
  process.exitCode = 1;
}
