import type { Reservation, SpaceInfo } from '../types';
import {
  doSpacesConflict,
  getConstituentSpaces,
  isReservationActiveForAvailability,
  normalizeSpace
} from './conflictDetector';
import { getChileanHolidayInfo } from './holidayUtils';
import { formatDisplayTitle } from './reservationVisuals';
import { loadPdfLibraries } from './loadPdfLibraries';
import { showPrintBlob } from './printWindow';
import { computeFilteredScheduleMetrics } from './reservationMetrics';

export const MAX_FILTERED_SCHEDULE_RANGE_DAYS = 366;

export const WEEKDAY_OPTIONS = [
  { value: 1, short: 'Lun', label: 'Lunes' },
  { value: 2, short: 'Mar', label: 'Martes' },
  { value: 3, short: 'Mié', label: 'Miércoles' },
  { value: 4, short: 'Jue', label: 'Jueves' },
  { value: 5, short: 'Vie', label: 'Viernes' },
  { value: 6, short: 'Sáb', label: 'Sábado' },
  { value: 0, short: 'Dom', label: 'Domingo' }
] as const;

const WEEKDAY_LABEL_BY_INDEX: Record<number, string> = {
  0: 'Domingo',
  1: 'Lunes',
  2: 'Martes',
  3: 'Miércoles',
  4: 'Jueves',
  5: 'Viernes',
  6: 'Sábado'
};

export type FilteredScheduleGroupBy = 'date' | 'space';

export interface FilteredScheduleCriteria {
  startDate: string;
  endDate: string;
  spaces: readonly string[];
  weekdays: readonly number[];
  includeInactive?: boolean;
  groupBy?: FilteredScheduleGroupBy;
  includePersonalData?: boolean;
}

export interface FilteredScheduleRow {
  id: string;
  fecha: string;
  fechaFormateada: string;
  diaSemana: string;
  diaSemanaIndex: number;
  feriado: string;
  horaInicio: string;
  horaFin: string;
  horario: string;
  espacio: string;
  actividad: string;
  tipoActividad: string;
  tipoPrestamo: string;
  unidadMunicipal: string;
  responsable: string;
  cantidadParticipantes: number | '';
  estado: string;
  comentarios: string;
  rut: string;
  telefonoContacto: string;
  emailContacto: string;
  domicilio: string;
}

export interface FilteredScheduleSummary {
  totalRows: number;
  uniqueDates: number;
  uniqueSpaces: number;
  holidayCount: number;
  weekdayCounts: Record<number, number>;
  spaceCounts: Record<string, number>;
}

export interface DateRangeValidationResult {
  valid: boolean;
  days: number;
  error?: string;
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;
const CSV_UTF8_BOM = '\uFEFF';

function parseIsoCalendarUtcMs(dateStr: string): number | null {
  const match = String(dateStr || '').trim().match(ISO_DATE_PATTERN);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

/**
 * Returns 0 (Sunday) through 6 (Saturday) directly from a YYYY-MM-DD calendar date
 * using UTC date arithmetic so local host/browser timezone offsets never shift the day.
 */
export function getWeekdayFromDateStr(dateStr: string): number | null {
  const utcMs = parseIsoCalendarUtcMs(dateStr);
  if (utcMs === null) return null;
  return new Date(utcMs).getUTCDay();
}

/**
 * Validates that startDate and endDate are real YYYY-MM-DD dates, ordered correctly,
 * and bounded by MAX_FILTERED_SCHEDULE_RANGE_DAYS (inclusive) to protect Firestore quotas.
 */
export function validateDateRange(startDate: string, endDate: string): DateRangeValidationResult {
  const startMs = parseIsoCalendarUtcMs(startDate);
  const endMs = parseIsoCalendarUtcMs(endDate);
  if (startMs === null || endMs === null) {
    return {
      valid: false,
      days: 0,
      error: 'Ingresa fechas válidas en formato DD/MM/AAAA para el rango.'
    };
  }
  if (startMs > endMs) {
    return {
      valid: false,
      days: 0,
      error: 'La fecha de inicio no puede ser posterior a la fecha de término.'
    };
  }
  const days = Math.floor((endMs - startMs) / MS_PER_DAY) + 1;
  if (days > MAX_FILTERED_SCHEDULE_RANGE_DAYS) {
    return {
      valid: false,
      days,
      error: `El rango máximo permitido es de ${MAX_FILTERED_SCHEDULE_RANGE_DAYS} días (seleccionaste ${days} días).`
    };
  }
  return { valid: true, days };
}

/**
 * Formats an ISO YYYY-MM-DD date string to DD/MM/YYYY without timezone drift.
 */
export function formatIsoToSlashDate(dateStr: string): string {
  const match = String(dateStr || '').trim().match(ISO_DATE_PATTERN);
  if (!match) return dateStr || '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Sanitizes an export filename base and attaches a normalized extension.
 */
export function sanitizeExportFilename(baseName: string, extension: string): string {
  const safeExt = String(extension || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') || 'txt';
  const safeBase = String(baseName || 'planilla_filtrada')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 100) || 'planilla_filtrada';
  return `${safeBase}.${safeExt}`;
}

/**
 * Builds a descriptive, filesystem-safe filename reflecting the applied criteria.
 */
export function buildFilteredScheduleFilename(
  criteria: Pick<FilteredScheduleCriteria, 'startDate' | 'endDate' | 'spaces'>,
  extension: 'csv' | 'xls' | 'pdf'
): string {
  const spaceSlug =
    criteria.spaces.length === 1
      ? `_${criteria.spaces[0]}`
      : criteria.spaces.length > 1
        ? `_${criteria.spaces.length}_espacios`
        : '';
  const base = `planilla_filtrada_${criteria.startDate}_a_${criteria.endDate}${spaceSlug}`;
  return sanitizeExportFilename(base, extension);
}

function getDisabledSpacesSet(spaces: readonly SpaceInfo[]): Set<string> {
  if (!spaces.length) return new Set<string>();
  const enabled = new Set(
    spaces.filter((s) => s.activo !== false).map((s) => normalizeSpace(s.name))
  );
  return new Set(
    spaces
      .filter((s) => s.activo === false)
      .map((s) => normalizeSpace(s.name))
      .filter((name) => Boolean(name) && !enabled.has(name))
  );
}

function isSpaceEnabledForSchedule(spaceName: string, disabledSpaces: ReadonlySet<string>): boolean {
  if (!disabledSpaces.size) return true;
  if (disabledSpaces.has(normalizeSpace(spaceName))) return false;
  return getConstituentSpaces(spaceName).some((part) => !disabledSpaces.has(part));
}

function isInactiveReservation(reservation: Reservation): boolean {
  if (!isReservationActiveForAvailability(reservation)) return true;
  if (reservation.reemplazadaPorReservaId) return true;
  const estado = String(reservation.estado || '').trim().toLowerCase();
  return estado === 'cancelada' || estado === 'rechazada' || estado === 'eliminada';
}

function isExplicitlyDeletedReservation(reservation: Reservation): boolean {
  const raw = reservation as Reservation & { eliminada?: boolean; deleted?: boolean; borrada?: boolean };
  const estado = String(reservation.estado || '').trim().toLowerCase();
  return raw.eliminada === true || raw.deleted === true || raw.borrada === true || estado === 'eliminada';
}

/**
 * Filters and sorts reservations according to date range, weekdays, enabled/selected spaces,
 * active/inactive status, and grouping preference.
 */
export function filterReservationsForSchedule(
  reservations: readonly Reservation[],
  spaces: readonly SpaceInfo[],
  criteria: FilteredScheduleCriteria
): Reservation[] {
  const rangeCheck = validateDateRange(criteria.startDate, criteria.endDate);
  if (!rangeCheck.valid) return [];

  const disabledSpaces = getDisabledSpacesSet(spaces);
  const selectedWeekdays = new Set(criteria.weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6));
  const selectedSpaces = criteria.spaces.map((s) => s.trim()).filter(Boolean);
  const includeInactive = criteria.includeInactive === true;
  const groupBy: FilteredScheduleGroupBy = criteria.groupBy === 'space' ? 'space' : 'date';

  const filtered = reservations.filter((reservation) => {
    if (!reservation.fecha || reservation.fecha < criteria.startDate || reservation.fecha > criteria.endDate) {
      return false;
    }

    if (isExplicitlyDeletedReservation(reservation)) {
      return false;
    }

    if (!includeInactive && isInactiveReservation(reservation)) {
      return false;
    }

    if (!isSpaceEnabledForSchedule(reservation.espacio, disabledSpaces)) {
      return false;
    }

    if (selectedWeekdays.size > 0) {
      const weekday = getWeekdayFromDateStr(reservation.fecha);
      if (weekday === null || !selectedWeekdays.has(weekday)) {
        return false;
      }
    }

    if (selectedSpaces.length > 0) {
      const matchesSelected = selectedSpaces.some((selected) => doSpacesConflict(selected, reservation.espacio));
      if (!matchesSelected) {
        return false;
      }
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    const spaceA = String(a.espacio || '');
    const spaceB = String(b.espacio || '');
    const startA = String(a.horaInicio || '');
    const startB = String(b.horaInicio || '');

    if (groupBy === 'space') {
      return (
        spaceA.localeCompare(spaceB, 'es') ||
        a.fecha.localeCompare(b.fecha) ||
        startA.localeCompare(startB)
      );
    }

    return (
      a.fecha.localeCompare(b.fecha) ||
      startA.localeCompare(startB) ||
      spaceA.localeCompare(spaceB, 'es')
    );
  });
}

function resolveDisplayStatus(reservation: Reservation): string {
  if (reservation.reemplazadaPorReservaId) return 'Reemplazada';
  const raw = String(reservation.estado || '').trim();
  if (!raw || raw.toLowerCase() === 'activa') return 'Confirmada';
  return formatDisplayTitle(raw);
}

/**
 * Projects filtered reservations into clean tabular rows, omitting sensitive PII unless explicitly enabled.
 */
export function buildFilteredScheduleRows(
  filtered: readonly Reservation[],
  includePersonalData = false
): FilteredScheduleRow[] {
  return filtered.map((reservation) => {
    const weekdayIdx = getWeekdayFromDateStr(reservation.fecha) ?? 0;
    const holidayInfo = getChileanHolidayInfo(reservation.fecha);
    const start = (reservation.horaInicio || '').trim();
    const end = (reservation.horaFin || '').trim();
    const horario = start && end ? `${start} - ${end}` : start || end || '-';
    const rawTitle = (reservation.descripcion || '').trim() || (reservation.tipoActividad || '').trim() || 'Sin descripción';
    const participants =
      typeof reservation.cantidadParticipantes === 'number' && Number.isFinite(reservation.cantidadParticipantes)
        ? reservation.cantidadParticipantes
        : '';

    return {
      id: reservation.id,
      fecha: reservation.fecha,
      fechaFormateada: formatIsoToSlashDate(reservation.fecha),
      diaSemana: WEEKDAY_LABEL_BY_INDEX[weekdayIdx] || '',
      diaSemanaIndex: weekdayIdx,
      feriado: holidayInfo ? holidayInfo.name : '',
      horaInicio: start,
      horaFin: end,
      horario,
      espacio: (reservation.espacio || '').trim(),
      actividad: formatDisplayTitle(rawTitle),
      tipoActividad: formatDisplayTitle(reservation.tipoActividad || ''),
      tipoPrestamo: formatDisplayTitle(reservation.tipoPrestamo || ''),
      unidadMunicipal: (reservation.unidadMunicipal || '').trim(),
      responsable: formatDisplayTitle(reservation.responsable || ''),
      cantidadParticipantes: participants,
      estado: resolveDisplayStatus(reservation),
      comentarios: (reservation.comentarios || '').trim(),
      rut: includePersonalData ? String(reservation.rut || '').trim() : '',
      telefonoContacto: includePersonalData ? String(reservation.telefonoContacto || '').trim() : '',
      emailContacto: includePersonalData ? String(reservation.emailContacto || '').trim() : '',
      domicilio: includePersonalData ? String(reservation.domicilio || '').trim() : ''
    };
  });
}

/**
 * Computes summary counts for live KPI badges and export headers via centralized reservationMetrics.
 */
export function summarizeFilteredSchedule(rows: readonly FilteredScheduleRow[]): FilteredScheduleSummary {
  const metrics = computeFilteredScheduleMetrics(rows);
  return {
    totalRows: metrics.totalRows,
    uniqueDates: metrics.uniqueDates,
    uniqueSpaces: metrics.uniqueSpaces,
    holidayCount: metrics.holidayCount,
    weekdayCounts: metrics.weekdayCounts,
    spaceCounts: metrics.spaceCounts
  };
}

/**
 * Prevents spreadsheet Formula Injection (=, +, -, @, |, tab, CR, LF, NUL) in CSV and Excel cells.
 */
export function neutralizeSpreadsheetFormula(value: unknown): string {
  if (value === undefined || value === null) return '';
  const text = String(value);
  if (/^[\0=+\-@|\t\r\n]/.test(text.trimStart())) {
    return `'${text}`;
  }
  return text;
}

export function escapeCsvField(value: unknown, delimiter: string): string {
  const safe = neutralizeSpreadsheetFormula(value);
  const needsQuotes =
    safe.includes(delimiter) ||
    safe.includes('"') ||
    safe.includes('\n') ||
    safe.includes('\r') ||
    safe.startsWith("'");
  if (needsQuotes) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Escapes XML special characters and strips invalid XML 1.0 control characters.
 */
export function escapeXml(value: unknown): string {
  if (value === undefined || value === null) return '';
  // eslint-disable-next-line no-control-regex
  const cleaned = String(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function describeFilteredScheduleFilters(criteria: FilteredScheduleCriteria): {
  rangeText: string;
  weekdaysText: string;
  spacesText: string;
} {
  const rangeText = `${formatIsoToSlashDate(criteria.startDate)} al ${formatIsoToSlashDate(criteria.endDate)}`;
  const activeWeekdays = WEEKDAY_OPTIONS.filter((opt) => criteria.weekdays.includes(opt.value));
  const weekdaysText =
    criteria.weekdays.length === 0 || activeWeekdays.length === 7
      ? 'Todos (Lunes a Domingo)'
      : activeWeekdays.map((opt) => opt.short).join(', ');
  const spacesText =
    criteria.spaces.length === 0 ? 'Todos los espacios habilitados' : criteria.spaces.join(', ');
  return { rangeText, weekdaysText, spacesText };
}

export function getFilteredScheduleColumns(includePersonalData: boolean): Array<{
  header: string;
  width: number;
  getValue: (row: FilteredScheduleRow) => string | number;
}> {
  const base: Array<{ header: string; width: number; getValue: (row: FilteredScheduleRow) => string | number }> = [
    { header: 'Fecha', width: 78, getValue: (r) => r.fechaFormateada },
    { header: 'Día', width: 72, getValue: (r) => r.diaSemana },
    { header: 'Feriado', width: 115, getValue: (r) => r.feriado },
    { header: 'Hora Inicio', width: 65, getValue: (r) => r.horaInicio },
    { header: 'Hora Fin', width: 65, getValue: (r) => r.horaFin },
    { header: 'Espacio', width: 120, getValue: (r) => r.espacio },
    { header: 'Actividad / Descripción', width: 190, getValue: (r) => r.actividad },
    { header: 'Tipo Actividad', width: 110, getValue: (r) => r.tipoActividad },
    { header: 'Tipo Préstamo', width: 100, getValue: (r) => r.tipoPrestamo },
    { header: 'Unidad Municipal', width: 120, getValue: (r) => r.unidadMunicipal },
    { header: 'Responsable', width: 135, getValue: (r) => r.responsable },
    { header: 'Participantes', width: 72, getValue: (r) => r.cantidadParticipantes },
    { header: 'Estado', width: 80, getValue: (r) => r.estado },
    { header: 'Comentarios', width: 170, getValue: (r) => r.comentarios }
  ];

  if (includePersonalData) {
    base.push(
      { header: 'RUT', width: 85, getValue: (r) => r.rut },
      { header: 'Teléfono', width: 92, getValue: (r) => r.telefonoContacto },
      { header: 'Email', width: 145, getValue: (r) => r.emailContacto },
      { header: 'Domicilio', width: 165, getValue: (r) => r.domicilio }
    );
  }

  return base;
}

export function getFilteredScheduleExcelColumns(includePersonalData: boolean): Array<{
  header: string;
  width: number;
  getValue: (row: FilteredScheduleRow) => string | number;
}> {
  const base: Array<{ header: string; width: number; getValue: (row: FilteredScheduleRow) => string | number }> = [
    { header: 'Fecha', width: 78, getValue: (r) => r.fechaFormateada },
    { header: 'Día', width: 72, getValue: (r) => r.diaSemana },
    { header: 'Hora Inicio', width: 65, getValue: (r) => r.horaInicio },
    { header: 'Hora Fin', width: 65, getValue: (r) => r.horaFin },
    { header: 'Espacio', width: 120, getValue: (r) => r.espacio },
    { header: 'Actividad / Descripción', width: 190, getValue: (r) => r.actividad },
    { header: 'Tipo Actividad', width: 110, getValue: (r) => r.tipoActividad },
    { header: 'Tipo Préstamo', width: 100, getValue: (r) => r.tipoPrestamo },
    { header: 'Responsable', width: 135, getValue: (r) => r.responsable },
    { header: 'Estado', width: 80, getValue: (r) => r.estado },
    { header: 'Comentarios', width: 170, getValue: (r) => r.comentarios }
  ];

  if (includePersonalData) {
    base.push(
      { header: 'RUT', width: 85, getValue: (r) => r.rut },
      { header: 'Teléfono', width: 92, getValue: (r) => r.telefonoContacto },
      { header: 'Email', width: 145, getValue: (r) => r.emailContacto },
      { header: 'Domicilio', width: 165, getValue: (r) => r.domicilio }
    );
  }

  return base;
}

/**
 * Generates an RFC 4180 CSV string with UTF-8 BOM and formula injection defense.
 * Uses semicolon delimiter by default for direct opening in Chilean Spanish Excel.
 */
export function generateFilteredScheduleCsv(
  rows: readonly FilteredScheduleRow[],
  criteria: FilteredScheduleCriteria,
  delimiter: ';' | ',' = ';'
): string {
  const columns = getFilteredScheduleColumns(criteria.includePersonalData === true);
  const headerLine = columns.map((col) => escapeCsvField(col.header, delimiter)).join(delimiter);
  const bodyLines = rows.map((row) =>
    columns.map((col) => escapeCsvField(col.getValue(row), delimiter)).join(delimiter)
  );
  return `${CSV_UTF8_BOM}${[headerLine, ...bodyLines].join('\r\n')}`;
}

/**
 * Generates a styled SpreadsheetML 2003 Excel workbook (.xls) with filter summary metadata,
 * column widths, strict XML escaping, and formula injection neutralization.
 */
export function generateFilteredScheduleExcelXml(
  rows: readonly FilteredScheduleRow[],
  criteria: FilteredScheduleCriteria,
  meta?: { generatedAtChile?: string; generatedBy?: string }
): string {
  const includePersonal = criteria.includePersonalData === true;
  const columns = getFilteredScheduleExcelColumns(includePersonal);
  const { rangeText, weekdaysText, spacesText } = describeFilteredScheduleFilters(criteria);
  const generatedAt = meta?.generatedAtChile || new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' });
  const generatedBy = meta?.generatedBy ? ` | Usuario: ${meta.generatedBy}` : '';
  const mergeSpan = Math.max(0, columns.length - 1);

  const columnXml = columns
    .map((col) => `<Column ss:AutoFitWidth="0" ss:Width="${col.width}"/>`)
    .join('\n      ');

  const headerCellsXml = columns
    .map(
      (col) =>
        `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(col.header)}</Data></Cell>`
    )
    .join('');

  const dataRowsXml = rows
    .map((row, index) => {
      const styleId = row.feriado ? 'HolidayCell' : index % 2 === 1 ? 'AltCell' : 'Cell';
      const cells = columns
        .map((col) => {
          const val = col.getValue(row);
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<Cell ss:StyleID="${styleId}"><Data ss:Type="Number">${val}</Data></Cell>`;
          }
          const safeText = neutralizeSpreadsheetFormula(val);
          return `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(safeText)}</Data></Cell>`;
        })
        .join('');
      return `<Row ss:AutoFitHeight="1">${cells}</Row>`;
    })
    .join('\n      ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <DocumentProperties xmlns="urn:schemas-microsoft-com:office:office">
    <Title>Planilla Filtrada de Actividades - CCD Diaguitas</Title>
    <Author>${escapeXml(meta?.generatedBy || 'CCD Diaguitas')}</Author>
  </DocumentProperties>
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Alignment ss:Vertical="Center" ss:WrapText="1"/>
      <Font ss:FontName="Calibri" ss:Size="10" ss:Color="#0F172A"/>
    </Style>
    <Style ss:ID="Title">
      <Font ss:FontName="Calibri" ss:Size="13" ss:Bold="1" ss:Color="#0F172A"/>
      <Interior ss:Color="#EFF6FF" ss:Pattern="Solid"/>
    </Style>
    <Style ss:ID="Meta">
      <Font ss:FontName="Calibri" ss:Size="9" ss:Color="#334155"/>
      <Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/>
    </Style>
    <Style ss:ID="Header">
      <Alignment ss:Horizontal="Left" ss:Vertical="Center" ss:WrapText="1"/>
      <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#1E293B" ss:Pattern="Solid"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#0F172A"/>
      </Borders>
    </Style>
    <Style ss:ID="Cell">
      <Alignment ss:Vertical="Top" ss:WrapText="1"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
      </Borders>
    </Style>
    <Style ss:ID="AltCell">
      <Alignment ss:Vertical="Top" ss:WrapText="1"/>
      <Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
      </Borders>
    </Style>
    <Style ss:ID="HolidayCell">
      <Alignment ss:Vertical="Top" ss:WrapText="1"/>
      <Interior ss:Color="#FEF3C7" ss:Pattern="Solid"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCD34D"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCD34D"/>
      </Borders>
    </Style>
  </Styles>
  <Worksheet ss:Name="Planilla Filtrada">
    <Table>
      ${columnXml}
      <Row ss:Height="24">
        <Cell ss:MergeAcross="${mergeSpan}" ss:StyleID="Title"><Data ss:Type="String">${escapeXml('Centro Comunitario Diaguitas — Planilla Filtrada de Actividades')}</Data></Cell>
      </Row>
      <Row ss:Height="18">
        <Cell ss:MergeAcross="${mergeSpan}" ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(neutralizeSpreadsheetFormula(`Rango: ${rangeText} | Días: ${weekdaysText} | Total: ${rows.length} registros`))}</Data></Cell>
      </Row>
      <Row ss:Height="18">
        <Cell ss:MergeAcross="${mergeSpan}" ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(neutralizeSpreadsheetFormula(`Espacios: ${spacesText} | Emitido (Chile): ${generatedAt}${generatedBy}`))}</Data></Cell>
      </Row>
      <Row ss:Height="22">
        ${headerCellsXml}
      </Row>
      ${dataRowsXml}
    </Table>
  </Worksheet>
</Workbook>`;
}

/**
 * Triggers a safe browser download for UTF-8 CSV or SpreadsheetML Excel files.
 */
export function downloadTextFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Generates an official landscape Oficio PDF via lazy-loaded jsPDF + autoTable
 * and either downloads it or opens it safely in a print viewer tab.
 */
export async function exportFilteredSchedulePdf(
  rows: readonly FilteredScheduleRow[],
  criteria: FilteredScheduleCriteria,
  options?: {
    mode?: 'download' | 'print';
    generatedAtChile?: string;
    generatedBy?: string;
  }
): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfLibraries();
  const mode = options?.mode ?? 'download';
  const includePersonal = criteria.includePersonalData === true;
  const { rangeText, weekdaysText, spacesText } = describeFilteredScheduleFilters(criteria);
  const generatedAt =
    options?.generatedAtChile ||
    new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' });
  const summary = summarizeFilteredSchedule(rows);

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: [215.9, 330.2] // Oficio / Folio horizontal
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 12;
  let cursorY = 12;

  // Institutional header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('MUNICIPALIDAD DE LAS CONDES · CENTRO COMUNITARIO DIAGUITAS', margin, cursorY);
  cursorY += 5.5;

  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text('Planilla Filtrada de Actividades y Uso de Espacios', margin, cursorY);
  cursorY += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `Rango: ${rangeText}   |   Días: ${weekdaysText}   |   Agrupación: ${criteria.groupBy === 'space' ? 'Por espacio' : 'Por fecha'}`,
    margin,
    cursorY
  );
  cursorY += 4.2;

  const spacesLine = doc.splitTextToSize(
    `Espacios: ${spacesText}   |   Total actividades: ${summary.totalRows} (${summary.uniqueSpaces} espacios, ${summary.uniqueDates} fechas)`,
    pageWidth - margin * 2
  );
  doc.text(spacesLine, margin, cursorY);
  cursorY += spacesLine.length * 3.8 + 1;

  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Emitido (hora de Chile): ${generatedAt}${options?.generatedBy ? `   |   Usuario: ${options.generatedBy}` : ''}${includePersonal ? '   |   Incluye datos de contacto' : '   |   Sin datos personales sensibles'}`,
    margin,
    cursorY
  );
  cursorY += 3;

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.5);
  doc.line(margin, cursorY, pageWidth - margin, cursorY);
  cursorY += 3;

  const headers = includePersonal
    ? [['Fecha / Día', 'Horario', 'Espacio', 'Actividad', 'Tipo / Unidad', 'Responsable', 'Contacto', 'Estado', 'Comentarios']]
    : [['Fecha / Día', 'Horario', 'Espacio', 'Actividad', 'Tipo / Unidad', 'Responsable', 'Part.', 'Estado', 'Comentarios']];

  const body = rows.map((row) => {
    const dateCell = row.feriado
      ? `${row.fechaFormateada}\n${row.diaSemana} (Feriado: ${row.feriado})`
      : `${row.fechaFormateada}\n${row.diaSemana}`;
    const typeUnitCell = [row.tipoActividad, row.unidadMunicipal].filter(Boolean).join('\n') || '-';

    if (includePersonal) {
      const contactCell = [
        row.rut ? `RUT: ${row.rut}` : '',
        row.telefonoContacto ? `Tel: ${row.telefonoContacto}` : '',
        row.emailContacto || ''
      ]
        .filter(Boolean)
        .join('\n') || '-';
      return [
        dateCell,
        row.horario,
        row.espacio,
        row.actividad,
        typeUnitCell,
        row.responsable || '-',
        contactCell,
        row.estado,
        row.comentarios || '-'
      ];
    }

    return [
      dateCell,
      row.horario,
      row.espacio,
      row.actividad,
      typeUnitCell,
      row.responsable || '-',
      row.cantidadParticipantes === '' ? '-' : String(row.cantidadParticipantes),
      row.estado,
      row.comentarios || '-'
    ];
  });

  autoTable(doc, {
    startY: cursorY,
    margin: { left: margin, right: margin, bottom: 14 },
    head: headers,
    body,
    theme: 'grid',
    styles: {
      fontSize: 7.5,
      cellPadding: 1.8,
      textColor: [15, 23, 42],
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      valign: 'top'
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252]
    },
    columnStyles: includePersonal
      ? {
          0: { cellWidth: 26, fontStyle: 'bold' },
          1: { cellWidth: 22 },
          2: { cellWidth: 28, fontStyle: 'bold' },
          3: { cellWidth: 48 },
          4: { cellWidth: 30 },
          5: { cellWidth: 32 },
          6: { cellWidth: 46 },
          7: { cellWidth: 22 },
          8: { cellWidth: 52.2 }
        }
      : {
          0: { cellWidth: 28, fontStyle: 'bold' },
          1: { cellWidth: 23 },
          2: { cellWidth: 30, fontStyle: 'bold' },
          3: { cellWidth: 62 },
          4: { cellWidth: 32 },
          5: { cellWidth: 35 },
          6: { cellWidth: 16, halign: 'center' },
          7: { cellWidth: 25 },
          8: { cellWidth: 55.2 }
        }
  });

  const totalPages = doc.getNumberOfPages();
  const pageHeight = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= totalPages; i += 1) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `CCD Diaguitas · Planilla filtrada (${rangeText})`,
      margin,
      pageHeight - 6
    );
    doc.text(
      `Página ${i} de ${totalPages}`,
      pageWidth - margin,
      pageHeight - 6,
      { align: 'right' }
    );
  }

  const filename = buildFilteredScheduleFilename(criteria, 'pdf');
  if (mode === 'print') {
    const pdfBlob = doc.output('blob');
    const viewer = window.open('', '_blank', 'noopener,noreferrer');
    if (viewer) {
      viewer.opener = null;
      showPrintBlob(viewer, pdfBlob);
      return;
    }
  }

  doc.save(filename);
}
