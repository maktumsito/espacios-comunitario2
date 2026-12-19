import { describe, expect, it } from 'vitest';
import type { Reservation, SpaceInfo } from '../../types';
import {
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
} from '../filteredScheduleExport';

const SPACES: SpaceInfo[] = [
  { id: 'SALA 2', name: 'SALA 2', capacity: 25, description: 'Sala de prueba', category: 'Salas', iconName: 'Users', color: '#2563eb', activo: true },
  { id: 'SALA 3', name: 'SALA 3', capacity: 25, description: 'Sala de prueba', category: 'Salas', iconName: 'Users', color: '#2563eb', activo: true },
  { id: 'AUDITORIO', name: 'AUDITORIO', capacity: 150, description: 'Auditorio de prueba', category: 'Eventos', iconName: 'Presentation', color: '#c026d3', activo: true },
  { id: 'BODEGA', name: 'BODEGA', capacity: 10, description: 'Bodega de prueba', category: 'Otros', iconName: 'Box', color: '#64748b', activo: false }
];

const makeRes = (id: string, overrides: Partial<Reservation> = {}): Reservation => ({
  id,
  fecha: '2026-12-07', // Monday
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

describe('filteredScheduleExport', () => {
  it('validates date ranges and enforces MAX_FILTERED_SCHEDULE_RANGE_DAYS', () => {
    expect(validateDateRange('2026-12-01', '2026-12-07')).toEqual({ valid: true, days: 7 });
    expect(validateDateRange('2026-12-10', '2026-12-01').valid).toBe(false);
    expect(validateDateRange('2026-02-30', '2026-03-05').valid).toBe(false);

    const exactMax = validateDateRange('2026-01-01', '2027-01-01');
    expect(exactMax).toEqual({ valid: true, days: MAX_FILTERED_SCHEDULE_RANGE_DAYS });
    expect(validateDateRange('2026-01-01', '2027-01-02').valid).toBe(false);
  });

  it('computes weekday from YYYY-MM-DD without timezone drift', () => {
    expect(getWeekdayFromDateStr('2026-12-07')).toBe(1); // Monday
    expect(getWeekdayFromDateStr('2026-12-08')).toBe(2); // Tuesday (also Chilean holiday)
    expect(getWeekdayFromDateStr('2026-12-12')).toBe(6); // Saturday
    expect(getWeekdayFromDateStr('2026-12-13')).toBe(0); // Sunday
    expect(getWeekdayFromDateStr('invalid')).toBeNull();
  });

  it('filters by date range, weekdays, enabled spaces, compound spaces, and active status', () => {
    const sample: Reservation[] = [
      makeRes('mon-s2', { fecha: '2026-12-07', espacio: 'SALA 2', horaInicio: '14:00' }),
      makeRes('tue-compound', { fecha: '2026-12-08', espacio: 'SALA 2 / SALA 3', horaInicio: '09:00' }),
      makeRes('sat-aud', { fecha: '2026-12-12', espacio: 'AUDITORIO', horaInicio: '11:00' }),
      makeRes('disabled-space', { fecha: '2026-12-07', espacio: 'BODEGA' }),
      makeRes('cancelled', { fecha: '2026-12-07', espacio: 'SALA 2', estado: 'Cancelada' }),
      makeRes('replaced', { fecha: '2026-12-07', espacio: 'SALA 2', reemplazadaPorReservaId: 'other-1' }),
      makeRes('out-of-range', { fecha: '2026-12-20', espacio: 'SALA 2' })
    ];

    // Business days + SALA 2 -> matches mon-s2 and tue-compound (via compound SALA 2 / SALA 3)
    const businessSala2 = filterReservationsForSchedule(sample, SPACES, {
      startDate: '2026-12-07',
      endDate: '2026-12-14',
      spaces: ['SALA 2'],
      weekdays: [1, 2, 3, 4, 5]
    });
    expect(businessSala2.map((r) => r.id)).toEqual(['mon-s2', 'tue-compound']);

    // Weekend only, all spaces -> matches sat-aud only
    const weekendAll = filterReservationsForSchedule(sample, SPACES, {
      startDate: '2026-12-07',
      endDate: '2026-12-14',
      spaces: [],
      weekdays: [6, 0]
    });
    expect(weekendAll.map((r) => r.id)).toEqual(['sat-aud']);

    // Include inactive -> brings back cancelled and replaced, still excludes disabled BODEGA
    const withInactive = filterReservationsForSchedule(sample, SPACES, {
      startDate: '2026-12-07',
      endDate: '2026-12-14',
      spaces: ['SALA 2'],
      weekdays: [1, 2],
      includeInactive: true,
      groupBy: 'space'
    });
    expect(withInactive.map((r) => r.id)).toContain('cancelled');
    expect(withInactive.map((r) => r.id)).toContain('replaced');
    expect(withInactive.map((r) => r.id)).not.toContain('disabled-space');
  });

  it('minimizes PII by default and exports safe CSV and SpreadsheetML Excel XML', () => {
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
    expect(rows[0].rut).toBe('');
    expect(rows[0].emailContacto).toBe('');
    expect(rows[0].feriado).toBeTruthy(); // Dec 8 is Inmaculada Concepción

    const summary = summarizeFilteredSchedule(rows);
    expect(summary.totalRows).toBe(1);
    expect(summary.holidayCount).toBe(1);

    const csv = generateFilteredScheduleCsv(rows, criteria, ';');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toMatch(/'=cmd/i);
    expect(csv).toContain("'+SUM");
    expect(csv).toMatch(/'@attacker/i);
    expect(csv).not.toContain('12.345.678-9');
    expect(csv).not.toContain('maria@example.com');

    const xml = generateFilteredScheduleExcelXml(rows, criteria, {
      generatedAtChile: '01-12-2026 23:40',
      generatedBy: 'Admin Test'
    });
    expect(xml).toContain('<?mso-application progid="Excel.Sheet"?>');
    expect(xml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(xml).toMatch(/&apos;=cmd/i);
    expect(xml).not.toContain('<script>');
    expect(xml).not.toContain('12.345.678-9');
  });

  it('exports exactly the requested columns in order for Excel', () => {
    const expectedHeaders = [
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

    expect(getFilteredScheduleExcelColumns(false).map((col) => col.header)).toEqual(expectedHeaders);

    const rows = buildFilteredScheduleRows([makeRes('cols-check')], false);
    const xml = generateFilteredScheduleExcelXml(rows, {
      startDate: '2026-12-07',
      endDate: '2026-12-07',
      spaces: ['SALA 2'],
      weekdays: [1],
      includePersonalData: false
    });
    const headerMatches = Array.from(
      xml.matchAll(/<Cell ss:StyleID="Header"><Data ss:Type="String">([^<]*)<\/Data><\/Cell>/g),
      (match) => match[1]
    );
    expect(headerMatches).toEqual(expectedHeaders);
    expect(headerMatches).not.toContain('Feriado');
    expect(headerMatches).not.toContain('Unidad Municipal');
    expect(headerMatches).not.toContain('Participantes');
  });

  it('includes PII only when explicitly enabled and sanitizes export filenames', () => {
    const rows = buildFilteredScheduleRows([makeRes('with-pii')], true);
    expect(rows[0].rut).toBe('12.345.678-9');
    expect(rows[0].telefonoContacto).toBe('+56912345678');

    const csv = generateFilteredScheduleCsv(rows, {
      startDate: '2026-12-07',
      endDate: '2026-12-07',
      spaces: [],
      weekdays: [],
      includePersonalData: true
    });
    expect(csv).toContain('12.345.678-9');
    expect(csv).toContain('maria@example.com');

    expect(neutralizeSpreadsheetFormula('=1+1')).toBe("'=1+1");
    expect(escapeXml('a & b < c > d "e" \'f\'')).toBe('a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;');
    expect(sanitizeExportFilename('../hack?/planilla', 'pdf')).toBe('hack_planilla.pdf');
    expect(
      buildFilteredScheduleFilename(
        { startDate: '2026-12-01', endDate: '2026-12-31', spaces: ['SALA 2'] },
        'xls'
      )
    ).toBe('planilla_filtrada_2026-12-01_a_2026-12-31_SALA_2.xls');
  });
});
