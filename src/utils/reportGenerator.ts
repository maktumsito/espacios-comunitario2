import type { Reservation, SpaceInfo, SpaceRating } from '../types';
import { SPACES_LIST } from '../data/spacesData';
import { escapeHtml, isSafeMailtoEmail } from './attachmentSecurity';
import { isReservationActiveForAvailability } from './conflictDetector';
import {
  buildFilteredScheduleFilename,
  buildFilteredScheduleRows,
  describeFilteredScheduleFilters,
  escapeCsvField,
  escapeXml,
  filterReservationsForSchedule,
  getFilteredScheduleColumns,
  neutralizeSpreadsheetFormula,
  summarizeFilteredSchedule,
  validateDateRange,
  WEEKDAY_OPTIONS,
  type FilteredScheduleCriteria,
  type FilteredScheduleGroupBy,
  type FilteredScheduleRow,
  type FilteredScheduleSummary,
} from './filteredScheduleExport';
import { loadPdfLibraries } from './loadPdfLibraries';
import { showPrintBlob } from './printWindow';
import {
  addCalendarDaysIsoPure,
  computeAnalyticsSummary,
  computeFilteredScheduleMetrics,
  formatIsoToSlashDatePure,
  formatSantiagoTimestampPure,
  getSantiagoDateTimePartsPure,
  getSantiagoLocalDateStringPure,
  getWeekdayFromIsoPure,
  type AnalyticsSummary,
} from './reservationMetrics';
import { formatDisplayTitle, normalizeActivityType } from './reservationVisuals';

export type ReportPeriodType =
  | 'diario'
  | 'semanal'
  | 'mensual'
  | 'anual'
  | 'personalizado';

export interface FilteredReportAppliedFilters {
  spaces: readonly string[];
  weekdays: readonly number[];
  includeInactive: boolean;
  groupBy: FilteredScheduleGroupBy;
  includePersonalData: boolean;
  activityTypes?: readonly string[];
}

export interface FilteredReportMetadata {
  periodType: ReportPeriodType;
  startDate: string;
  endDate: string;
  appliedFilters: FilteredReportAppliedFilters;
  generatedAtSantiago: string;
  recordCount: number;
  timezone: 'America/Santiago';
  generatedBy?: string;
}

export interface VerifiableReportKpis {
  totalRegistros: number;
  activasCount: number;
  canceladasCount: number;
  rechazadasCount: number;
  realizadasCount: number;
  noAsistidasCount: number;
  pendientesCheckInCount: number;
  recurrentesCount: number;
  importantesCount: number;
  feriadosCount: number;
  espaciosUtilizados: number;
  fechasCubiertas: number;
  totalHorasProgramadas: number;
  participantesPrevistos: number;
  participantesRealesConfirmados: number;
  tasaAsistenciaRealPct: string;
  analytics: AnalyticsSummary;
}

export interface AdministrativeReportBundle {
  metadata: FilteredReportMetadata;
  kpis: VerifiableReportKpis;
  scheduleSummary: FilteredScheduleSummary;
  rows: FilteredScheduleRow[];
  filteredReservations: Reservation[];
}

const REPORT_PERIOD_LABELS: Record<ReportPeriodType, string> = {
  diario: 'Diario',
  semanal: 'Semanal',
  mensual: 'Mensual',
  anual: 'Anual',
  personalizado: 'Personalizado',
};

export function formatSantiagoReportTimestamp(date: Date = new Date()): string {
  return formatSantiagoTimestampPure(date);
}

export function resolvePeriodBounds(
  periodType: Exclude<ReportPeriodType, 'personalizado'>,
  referenceDateIso?: string
): { startDate: string; endDate: string } {
  const base =
    referenceDateIso && /^\d{4}-\d{2}-\d{2}$/.test(referenceDateIso.trim())
      ? referenceDateIso.trim()
      : getSantiagoLocalDateStringPure();

  if (periodType === 'diario') {
    return { startDate: base, endDate: base };
  }

  if (periodType === 'semanal') {
    const weekday = getWeekdayFromIsoPure(base) ?? 1;
    const diffToMonday = weekday === 0 ? -6 : 1 - weekday;
    const startDate = addCalendarDaysIsoPure(base, diffToMonday);
    return { startDate, endDate: addCalendarDaysIsoPure(startDate, 6) };
  }

  const [yearStr, monthStr] = base.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);

  if (periodType === 'mensual') {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return {
      startDate: `${yearStr}-${monthStr}-01`,
      endDate: `${yearStr}-${monthStr}-${String(lastDay).padStart(2, '0')}`,
    };
  }

  // 'anual'
  return {
    startDate: `${yearStr}-01-01`,
    endDate: `${yearStr}-12-31`,
  };
}

export function inferReportPeriodType(
  startDate: string,
  endDate: string,
  explicitType?: ReportPeriodType
): ReportPeriodType {
  if (explicitType) {
    if (explicitType === 'personalizado') return 'personalizado';
    const expected = resolvePeriodBounds(explicitType, startDate);
    if (expected.startDate === startDate && expected.endDate === endDate) {
      return explicitType;
    }
  }
  if (!startDate || !endDate) return 'personalizado';
  if (startDate === endDate) return 'diario';

  const weekly = resolvePeriodBounds('semanal', startDate);
  if (weekly.startDate === startDate && weekly.endDate === endDate) return 'semanal';

  const monthly = resolvePeriodBounds('mensual', startDate);
  if (monthly.startDate === startDate && monthly.endDate === endDate) return 'mensual';

  const annual = resolvePeriodBounds('anual', startDate);
  if (annual.startDate === startDate && annual.endDate === endDate) return 'anual';

  return 'personalizado';
}

export function computeVerifiableReportKpis(
  filteredReservations: readonly Reservation[],
  rows: readonly FilteredScheduleRow[],
  spaces: readonly SpaceInfo[] = SPACES_LIST,
  range?: { startDate?: string; endDate?: string }
): VerifiableReportKpis {
  const analytics = computeAnalyticsSummary(filteredReservations, spaces, {
    startDate: range?.startDate,
    endDate: range?.endDate,
  });
  const sched = computeFilteredScheduleMetrics(rows, filteredReservations);

  const hasCheckIns = analytics.attendanceSummary.checkedInWithActualCount > 0;

  return {
    totalRegistros: rows.length,
    activasCount: analytics.total,
    canceladasCount: analytics.canceladasCount,
    rechazadasCount: analytics.rechazadasCount,
    realizadasCount: analytics.realizadasCount,
    noAsistidasCount: analytics.noAsistidasCount,
    pendientesCheckInCount: analytics.attendanceSummary.pendingCheckInCount,
    recurrentesCount: analytics.recurrentes,
    importantesCount: analytics.importantes,
    feriadosCount: sched.holidayCount,
    espaciosUtilizados: sched.uniqueSpaces,
    fechasCubiertas: sched.uniqueDates,
    totalHorasProgramadas: sched.totalHours,
    participantesPrevistos: analytics.attendanceSummary.forecastParticipantsTotal,
    participantesRealesConfirmados: analytics.attendanceSummary.actualParticipantsTotal,
    tasaAsistenciaRealPct: hasCheckIns
      ? `${analytics.attendanceSummary.participationVsForecastPct}%`
      : 'N/A',
    analytics,
  };
}

export function buildAdministrativeReportBundle(
  reservations: readonly Reservation[],
  spaces: readonly SpaceInfo[] = SPACES_LIST,
  criteria: FilteredScheduleCriteria & {
    periodType?: ReportPeriodType;
    activityTypes?: readonly string[];
    generatedBy?: string;
    now?: Date;
  }
): AdministrativeReportBundle {
  const rangeCheck = validateDateRange(criteria.startDate, criteria.endDate);
  let filteredReservations = rangeCheck.valid
    ? filterReservationsForSchedule(reservations, spaces, criteria)
    : [];

  const activityFilters = (criteria.activityTypes || [])
    .map((a) => normalizeActivityType(a))
    .filter(Boolean);
  if (activityFilters.length > 0) {
    const allowedSet = new Set(activityFilters);
    filteredReservations = filteredReservations.filter((r) =>
      allowedSet.has(normalizeActivityType(r.tipoActividad))
    );
  }

  const includePersonalData = criteria.includePersonalData === true;
  const rows = buildFilteredScheduleRows(filteredReservations, includePersonalData);
  const scheduleSummary = summarizeFilteredSchedule(rows);
  const kpis = computeVerifiableReportKpis(filteredReservations, rows, spaces, {
    startDate: criteria.startDate,
    endDate: criteria.endDate,
  });

  const periodType = inferReportPeriodType(
    criteria.startDate,
    criteria.endDate,
    criteria.periodType
  );

  const metadata: FilteredReportMetadata = {
    periodType,
    startDate: criteria.startDate,
    endDate: criteria.endDate,
    appliedFilters: {
      spaces: [...criteria.spaces],
      weekdays: [...criteria.weekdays],
      includeInactive: criteria.includeInactive === true,
      groupBy: criteria.groupBy === 'space' ? 'space' : 'date',
      includePersonalData,
      ...(criteria.activityTypes && criteria.activityTypes.length > 0
        ? { activityTypes: [...criteria.activityTypes] }
        : {}),
    },
    generatedAtSantiago: formatSantiagoReportTimestamp(criteria.now),
    recordCount: rows.length,
    timezone: 'America/Santiago',
    ...(criteria.generatedBy ? { generatedBy: criteria.generatedBy } : {}),
  };

  return {
    metadata,
    kpis,
    scheduleSummary,
    rows,
    filteredReservations,
  };
}

function buildFiltersSummaryText(metadata: FilteredReportMetadata): string {
  const { appliedFilters } = metadata;
  const { rangeText, weekdaysText, spacesText } = describeFilteredScheduleFilters({
    startDate: metadata.startDate,
    endDate: metadata.endDate,
    spaces: appliedFilters.spaces,
    weekdays: appliedFilters.weekdays,
    includeInactive: appliedFilters.includeInactive,
    groupBy: appliedFilters.groupBy,
    includePersonalData: appliedFilters.includePersonalData,
  });
  const actText =
    appliedFilters.activityTypes && appliedFilters.activityTypes.length > 0
      ? ` | Tipos: ${appliedFilters.activityTypes.join(', ')}`
      : '';
  const inactiveText = appliedFilters.includeInactive
    ? 'Incluye canceladas/rechazadas'
    : 'Solo activas';
  const piiText = appliedFilters.includePersonalData
    ? 'Con datos personales'
    : 'Sin datos personales';
  return `Período: ${REPORT_PERIOD_LABELS[metadata.periodType]} (${rangeText}) | Espacios: ${spacesText} | Días: ${weekdaysText} | Agrupación: ${appliedFilters.groupBy === 'space' ? 'Por espacio' : 'Por fecha'} | ${inactiveText} | ${piiText}${actText}`;
}

export function generateReportCsv(
  bundle: AdministrativeReportBundle,
  delimiter: ';' | ',' = ';'
): string {
  const { metadata, kpis, rows } = bundle;
  const columns = getFilteredScheduleColumns(metadata.appliedFilters.includePersonalData);
  const filtersSummary = buildFiltersSummaryText(metadata);

  const metaLines = [
    ['INFORME ADMINISTRATIVO VERIFICABLE', 'Centro Comunitario Diaguitas'],
    ['Período', `${REPORT_PERIOD_LABELS[metadata.periodType]} (${metadata.startDate} a ${metadata.endDate})`],
    ['Filtros Aplicados', filtersSummary],
    ['Zona Horaria', metadata.timezone],
    ['Fecha de Generación', metadata.generatedAtSantiago],
    ['Total Registros', String(metadata.recordCount)],
    [
      'Indicadores Verificables',
      `Activas: ${kpis.activasCount} | Canceladas: ${kpis.canceladasCount} | Rechazadas: ${kpis.rechazadasCount} | Realizadas: ${kpis.realizadasCount} | Horas: ${kpis.totalHorasProgramadas} | Participantes Previstos: ${kpis.participantesPrevistos} | Participantes Reales (Check-in): ${kpis.participantesRealesConfirmados} | Asistencia vs Previsto: ${kpis.tasaAsistenciaRealPct}`,
    ],
    [],
  ].map((pair) => pair.map((cell) => escapeCsvField(cell, delimiter)).join(delimiter));

  const headerLine = columns.map((col) => escapeCsvField(col.header, delimiter)).join(delimiter);
  const bodyLines = rows.map((row) =>
    columns.map((col) => escapeCsvField(col.getValue(row), delimiter)).join(delimiter)
  );

  return `\uFEFF${[...metaLines, headerLine, ...bodyLines].join('\r\n')}`;
}

export function generateReportExcelXml(bundle: AdministrativeReportBundle): string {
  const { metadata, kpis, rows } = bundle;
  const includePersonal = metadata.appliedFilters.includePersonalData;
  const columns = getFilteredScheduleColumns(includePersonal);
  const filtersSummary = buildFiltersSummaryText(metadata);
  const generatedBy = metadata.generatedBy ? ` | Usuario: ${metadata.generatedBy}` : '';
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

  const kpiSummary = `Registros: ${metadata.recordCount} | Activas: ${kpis.activasCount} | Canceladas: ${kpis.canceladasCount} | Realizadas: ${kpis.realizadasCount} | Horas: ${kpis.totalHorasProgramadas}h | Previstos: ${kpis.participantesPrevistos} | Reales Check-in: ${kpis.participantesRealesConfirmados} (${kpis.tasaAsistenciaRealPct})`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <DocumentProperties xmlns="urn:schemas-microsoft-com:office:office">
    <Title>Informe Administrativo Filtrado - CCD Diaguitas</Title>
    <Author>${escapeXml(metadata.generatedBy || 'CCD Diaguitas')}</Author>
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
  <Worksheet ss:Name="Informe Administrativo">
    <Table>
      ${columnXml}
      <Row ss:Height="24">
        <Cell ss:MergeAcross="${mergeSpan}" ss:StyleID="Title"><Data ss:Type="String">${escapeXml('Centro Comunitario Diaguitas — Informe Administrativo Filtrado')}</Data></Cell>
      </Row>
      <Row ss:Height="18">
        <Cell ss:MergeAcross="${mergeSpan}" ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(neutralizeSpreadsheetFormula(filtersSummary))}</Data></Cell>
      </Row>
      <Row ss:Height="18">
        <Cell ss:MergeAcross="${mergeSpan}" ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(neutralizeSpreadsheetFormula(`Generado: ${metadata.generatedAtSantiago} | Zona Horaria: ${metadata.timezone}${generatedBy}`))}</Data></Cell>
      </Row>
      <Row ss:Height="18">
        <Cell ss:MergeAcross="${mergeSpan}" ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(neutralizeSpreadsheetFormula(kpiSummary))}</Data></Cell>
      </Row>
      <Row ss:Height="22">
        ${headerCellsXml}
      </Row>
      ${dataRowsXml}
    </Table>
  </Worksheet>
</Workbook>`;
}

export async function exportReportPdf(
  bundle: AdministrativeReportBundle,
  options?: { mode?: 'download' | 'print' }
): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfLibraries();
  const mode = options?.mode ?? 'download';
  const { metadata, kpis, rows } = bundle;
  const includePersonal = metadata.appliedFilters.includePersonalData;
  const filtersSummary = buildFiltersSummaryText(metadata);

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: [215.9, 330.2],
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 12;
  let cursorY = 12;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('MUNICIPALIDAD DE LAS CONDES · CENTRO COMUNITARIO DIAGUITAS', margin, cursorY);
  cursorY += 5.5;

  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Informe Administrativo ${REPORT_PERIOD_LABELS[metadata.periodType]} de Actividades`,
    margin,
    cursorY
  );
  cursorY += 5.2;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  const filterLines = doc.splitTextToSize(filtersSummary, pageWidth - margin * 2);
  doc.text(filterLines, margin, cursorY);
  cursorY += filterLines.length * 3.6 + 1;

  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Emitido: ${metadata.generatedAtSantiago} | Zona horaria: ${metadata.timezone}${metadata.generatedBy ? ` | Usuario: ${metadata.generatedBy}` : ''}`,
    margin,
    cursorY
  );
  cursorY += 3.5;

  autoTable(doc, {
    startY: cursorY,
    margin: { left: margin, right: margin },
    head: [[
      'Registros',
      'Activas',
      'Realizadas',
      'Cancel./Rechaz.',
      'Espacios',
      'Horas Prog.',
      'Part. Previstos',
      'Part. Reales (Check-in)',
    ]],
    body: [[
      String(kpis.totalRegistros),
      String(kpis.activasCount),
      String(kpis.realizadasCount),
      `${kpis.canceladasCount} / ${kpis.rechazadasCount}`,
      String(kpis.espaciosUtilizados),
      `${kpis.totalHorasProgramadas} h`,
      String(kpis.participantesPrevistos),
      `${kpis.participantesRealesConfirmados} (${kpis.tasaAsistenciaRealPct})`,
    ]],
    theme: 'grid',
    styles: { fontSize: 7.5, cellPadding: 1.5, halign: 'center' },
    headStyles: { fillColor: [24, 43, 73], textColor: [255, 255, 255], fontStyle: 'bold' },
  });

  // @ts-expect-error autoTable attaches lastAutoTable
  cursorY = doc.lastAutoTable.finalY + 3;

  const headers = includePersonal
    ? [['Fecha / Día', 'Horario', 'Espacio', 'Actividad', 'Tipo / Unidad', 'Responsable', 'Contacto', 'Estado']]
    : [['Fecha / Día', 'Horario', 'Espacio', 'Actividad', 'Tipo / Unidad', 'Responsable', 'Part.', 'Estado']];

  const body = rows.map((row) => {
    const dateCell = row.feriado
      ? `${row.fechaFormateada}\n${row.diaSemana} (Feriado: ${row.feriado})`
      : `${row.fechaFormateada}\n${row.diaSemana}`;
    const activityCell = row.comentarios ? `${row.actividad}\nObs: ${row.comentarios}` : row.actividad;
    const typeUnitCell = [row.tipoActividad, row.unidadMunicipal].filter(Boolean).join('\n') || '-';
    if (includePersonal) {
      const contactCell =
        [
          row.rut ? `RUT: ${row.rut}` : '',
          row.telefonoContacto ? `Tel: ${row.telefonoContacto}` : '',
          row.emailContacto || '',
        ]
          .filter(Boolean)
          .join('\n') || '-';
      return [
        dateCell,
        row.horario,
        row.espacio,
        activityCell,
        typeUnitCell,
        row.responsable || '-',
        contactCell,
        row.estado,
      ];
    }
    return [
      dateCell,
      row.horario,
      row.espacio,
      activityCell,
      typeUnitCell,
      row.responsable || '-',
      row.cantidadParticipantes === '' ? '-' : String(row.cantidadParticipantes),
      row.estado,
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
      valign: 'top',
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8,
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  const totalPages = doc.getNumberOfPages();
  const pageHeight = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `CCD Diaguitas · Informe ${REPORT_PERIOD_LABELS[metadata.periodType]} (${metadata.startDate} a ${metadata.endDate})`,
      margin,
      pageHeight - 6
    );
    doc.text(`Página ${i} de ${totalPages}`, pageWidth - margin, pageHeight - 6, {
      align: 'right',
    });
  }

  const filename = buildFilteredScheduleFilename(
    {
      startDate: metadata.startDate,
      endDate: metadata.endDate,
      spaces: metadata.appliedFilters.spaces,
    },
    'pdf'
  );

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

// ==========================================
// PURE MONDAY BIRTHDAY / RATINGS REPORT ENGINE
// (Zero firebase / date-fns imports for Node 22)
// ==========================================

export const DEFAULT_MONDAY_RECIPIENT_EMAILS: readonly string[] = Object.freeze([
  'cristianshute@gmail.com',
]);

const BIRTHDAY_KEYWORDS_REGEX = /(cumple|cumplea[nñ]os?|bday|fiesta infantil)/i;

export interface MondayBirthdayReportPreview {
  periodStart: string;
  periodEnd: string;
  timezone: 'America/Santiago';
  generatedAtSantiago: string;
  recipients: readonly string[];
  subject: string;
  metrics: {
    evaluatedCount: number;
    pendingCount: number;
    incidentsCount: number;
    averageScore: number | null;
  };
  evaluations: ReadonlyArray<{
    ratingId: string;
    fecha: string;
    espacio: string;
    responsable: string;
    puntajeGeneral: number;
    hasIncident: boolean;
    incidentSummary: string[];
  }>;
  pendingReservations: ReadonlyArray<{
    id: string;
    fecha: string;
    espacio: string;
    responsable: string;
    horario: string;
  }>;
  plainTextBody: string;
  htmlBody: string;
  mailtoUrl: string;
}

export interface ServerEmailSendPayload {
  to: string[];
  subject: string;
  bodyText: string;
  html: string;
  purpose: 'monday_birthday_ratings_report';
}

export function isWeekendIsoPure(dateStr: string): boolean {
  const day = getWeekdayFromIsoPure(dateStr);
  return day === 0 || day === 6;
}

export function isCamOrMunicipalActivityPure(r: Reservation): boolean {
  if (!r) return false;
  const desc = r.descripcion || '';
  const resp = r.responsable || '';
  const act = r.tipoActividad || '';
  const prest = r.tipoPrestamo || '';
  const comentarios = r.comentarios || '';

  if (
    act.toUpperCase().includes('MUNICIPAL') ||
    prest.toUpperCase().includes('MUNICIPAL') ||
    desc.toUpperCase().includes('ACTIVIDAD MUNICIPAL') ||
    desc.toUpperCase().includes('ACTIVIDADES MUNICIPALES')
  ) {
    return true;
  }

  const camRegex = /\bCAM\b/i;
  return (
    camRegex.test(desc) ||
    camRegex.test(resp) ||
    camRegex.test(act) ||
    camRegex.test(prest) ||
    camRegex.test(comentarios)
  );
}

export function isBirthdayReservationPure(r: Reservation): boolean {
  if (!r) return false;
  if (isCamOrMunicipalActivityPure(r)) return false;
  if (normalizeActivityType(r.tipoActividad) === 'CUMPLEANOS') return true;
  const combined = `${r.descripcion || ''} ${r.tipoActividad || ''} ${r.tipoPrestamo || ''} ${r.comentarios || ''}`;
  return BIRTHDAY_KEYWORDS_REGEX.test(combined);
}

export function isEligibleForRatingPure(r: Reservation): boolean {
  if (isCamOrMunicipalActivityPure(r)) return false;
  return isBirthdayReservationPure(r);
}

export function getPastWeekendRangeSantiago(referenceDate: Date = new Date()): {
  startDate: string;
  endDate: string;
} {
  const { dateStr, dayOfWeek } = getSantiagoDateTimePartsPure(referenceDate);
  let diffToSat: number;
  if (dayOfWeek === 1) diffToSat = -2;
  else if (dayOfWeek === 0) diffToSat = -1;
  else if (dayOfWeek === 6) diffToSat = 0;
  else diffToSat = -(dayOfWeek + 1);

  const startDate = addCalendarDaysIsoPure(dateStr, diffToSat);
  const endDate = addCalendarDaysIsoPure(startDate, 1);
  return { startDate, endDate };
}

export function getPastWeekendRatingsPure(
  ratings: readonly SpaceRating[],
  referenceDate: Date = new Date()
): { startDate: string; endDate: string; weekendRatings: readonly SpaceRating[] } {
  const { startDate, endDate } = getPastWeekendRangeSantiago(referenceDate);
  const weekendRatings = ratings.filter(
    (r) => (r.fecha === startDate || r.fecha === endDate) && r.esCumpleanos !== false
  );
  return { startDate, endDate, weekendRatings };
}

export function buildMondayBirthdayReportPreview(
  ratings: readonly SpaceRating[],
  reservations: readonly Reservation[],
  referenceDate: Date = new Date(),
  recipientEmails: readonly string[] = DEFAULT_MONDAY_RECIPIENT_EMAILS
): MondayBirthdayReportPreview {
  const { startDate, endDate, weekendRatings } = getPastWeekendRatingsPure(ratings, referenceDate);
  const birthdayRatings = weekendRatings.filter((r) => r.esCumpleanos !== false);
  const ratedResIds = new Set(ratings.map((r) => r.reservationId));

  const pendingReservations = reservations
    .filter((r) => {
      if (!r || !isReservationActiveForAvailability(r)) return false;
      if (r.fecha !== startDate && r.fecha !== endDate) return false;
      if (!isEligibleForRatingPure(r)) return false;
      return !ratedResIds.has(r.id);
    })
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || (a.horaInicio || '').localeCompare(b.horaInicio || ''))
    .map((r) => ({
      id: r.id,
      fecha: r.fecha,
      espacio: r.espacio,
      responsable: r.responsable,
      horario: `${r.horaInicio || ''} - ${r.horaFin || ''}`.trim(),
    }));

  const evaluations = birthdayRatings.map((r) => {
    const incidentSummary: string[] = [];
    if (r.huboDanos) {
      incidentSummary.push(`Daños: ${r.detalleDanos || 'Sin detalle especificado'}`);
    }
    if (r.dejoBasura) {
      incidentSummary.push('Dejó basura acumulada o suciedad fuera de lugar.');
    }
    if (r.excedioHorario) {
      incidentSummary.push(`Excedió horario (${r.minutosExceso || 15} min).`);
    }
    if (typeof r.puntajeGeneral === 'number' && r.puntajeGeneral <= 2) {
      incidentSummary.push(`Puntaje general bajo (${r.puntajeGeneral}/5).`);
    }
    return {
      ratingId: r.id,
      fecha: r.fecha,
      espacio: r.espacio,
      responsable: r.responsable,
      puntajeGeneral: r.puntajeGeneral,
      hasIncident: incidentSummary.length > 0,
      incidentSummary,
    };
  });

  const incidentsCount = evaluations.filter((e) => e.hasIncident).length;
  const validScores = birthdayRatings
    .map((r) => Number(r.puntajeGeneral))
    .filter((n) => Number.isFinite(n) && n > 0);
  const averageScore =
    validScores.length > 0
      ? Math.round((validScores.reduce((a, b) => a + b, 0) / validScores.length) * 10) / 10
      : null;

  const startFormatted = formatIsoToSlashDatePure(startDate);
  const endFormatted = formatIsoToSlashDatePure(endDate);
  const generatedAtSantiago = formatSantiagoTimestampPure(referenceDate);
  const subject = `Resumen Semanal de Evaluaciones - Préstamos Cumpleaños (${startFormatted} al ${endFormatted})`;

  const avgText =
    averageScore !== null ? `${averageScore.toFixed(1)} / 5.0` : 'Sin evaluaciones registradas';

  const bodySections: string[] = [
    'Estimada Jefatura / Administración,',
    '',
    `Adjuntamos el informe consolidado de evaluaciones sobre préstamos de CUMPLEAÑOS del fin de semana (${startFormatted} al ${endFormatted}, zona horaria America/Santiago).`,
    `Generado: ${generatedAtSantiago}`,
    '',
    '========================================================',
    'RESUMEN EJECUTIVO: PRÉSTAMOS DE CUMPLEAÑOS',
    '========================================================',
    `• Cumpleaños evaluados: ${birthdayRatings.length}`,
    `• Cumpleaños del fin de semana pendientes de evaluación: ${pendingReservations.length}`,
    `• Evaluaciones con incidentes o daños reportados: ${incidentsCount}`,
    `• Promedio general de satisfacción: ${avgText}`,
    '',
  ];

  if (birthdayRatings.length === 0) {
    bodySections.push('No se registraron evaluaciones de cumpleaños para el fin de semana indicado.', '');
  } else {
    bodySections.push(
      '========================================================',
      'DETALLE DE EVALUACIONES DE CUMPLEAÑOS',
      '========================================================',
      ''
    );

    birthdayRatings.forEach((r, idx) => {
      const details: string[] = [
        `${idx + 1}. [CUMPLEAÑOS] ${r.espacio.toUpperCase()} - ${formatIsoToSlashDatePure(r.fecha)}`,
        `   • Actividad / Evento: ${r.tipoActividad}`,
        `   • Solicitante / Responsable: ${r.responsable}${r.telefonoContacto ? ` (Tel: ${r.telefonoContacto})` : ''}`,
        `   • Evaluado por: ${r.auxiliarName}`,
        `   • Calificación General: ${r.puntajeGeneral} / 5`,
        `     - Limpieza y Orden: ${r.limpieza}/5 | Puntualidad: ${r.puntualidad}/5 | Mobiliario: ${r.cuidadoInstalaciones}/5 | Convivencia: ${r.comportamiento}/5`,
      ];
      if (r.huboDanos) {
        details.push(`   • DAÑOS REPORTADOS: ${r.detalleDanos || 'Sin detalle especificado'}`);
      }
      if (r.dejoBasura) {
        details.push('   • OBSERVACIÓN DE LIMPIEZA: Dejó basura acumulada o suciedad fuera de lugar.');
      }
      if (r.excedioHorario) {
        details.push(`   • TIEMPO: Excedió horario de salida (${r.minutosExceso || 15} min).`);
      }
      if (r.observaciones) {
        details.push(`   • Observaciones: "${r.observaciones}"`);
      }
      bodySections.push(details.join('\n'), '');
    });
  }

  if (pendingReservations.length > 0) {
    bodySections.push(
      '========================================================',
      'CUMPLIMIENTO PENDIENTE (SIN EVALUACIÓN REGISTRADA)',
      '========================================================'
    );
    for (const p of pendingReservations) {
      bodySections.push(
        `• ${formatIsoToSlashDatePure(p.fecha)} ${p.horario} | ${p.espacio} | ${formatDisplayTitle(p.responsable)}`
      );
    }
    bodySections.push('');
  }

  const safeRecipients = recipientEmails.filter((e) => isSafeMailtoEmail(e));
  bodySections.push(
    '========================================================',
    'Centro Comunitario Diaguitas · Municipalidad de Las Condes',
    `Destinatarios: ${safeRecipients.join(', ')}`
  );

  const plainTextBody = bodySections.join('\n');
  const mailtoUrl = `mailto:${safeRecipients.join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainTextBody)}`;

  const evalRowsHtml = evaluations
    .map(
      (ev) => `<tr>
        <td style="padding:6px;border:1px solid #cbd5e1;">${escapeHtml(formatIsoToSlashDatePure(ev.fecha))}</td>
        <td style="padding:6px;border:1px solid #cbd5e1;">${escapeHtml(ev.espacio)}</td>
        <td style="padding:6px;border:1px solid #cbd5e1;">${escapeHtml(ev.responsable)}</td>
        <td style="padding:6px;border:1px solid #cbd5e1;text-align:center;">${escapeHtml(ev.puntajeGeneral)}/5</td>
        <td style="padding:6px;border:1px solid #cbd5e1;">${ev.incidentSummary.length ? escapeHtml(ev.incidentSummary.join('; ')) : 'Sin incidentes'}</td>
      </tr>`
    )
    .join('');

  const pendingRowsHtml = pendingReservations
    .map(
      (p) => `<li>${escapeHtml(formatIsoToSlashDatePure(p.fecha))} (${escapeHtml(p.horario)}) · <strong>${escapeHtml(p.espacio)}</strong> — ${escapeHtml(p.responsable)}</li>`
    )
    .join('');

  const htmlBody = `<div style="font-family:Arial,sans-serif;color:#0f172a;max-width:720px;">
  <h2 style="margin:0 0 6px;color:#182b49;">Resumen Semanal de Evaluaciones — Cumpleaños</h2>
  <p style="margin:0 0 12px;color:#475569;font-size:13px;">Período fin de semana: <strong>${escapeHtml(startFormatted)} al ${escapeHtml(endFormatted)}</strong> · Generado: ${escapeHtml(generatedAtSantiago)}</p>
  <table style="border-collapse:collapse;width:100%;margin-bottom:14px;font-size:13px;">
    <tr>
      <th style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;">Evaluados</th>
      <th style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;">Pendientes</th>
      <th style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;">Incidentes</th>
      <th style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;">Promedio</th>
    </tr>
    <tr>
      <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;"><strong>${birthdayRatings.length}</strong></td>
      <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;"><strong>${pendingReservations.length}</strong></td>
      <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;"><strong>${incidentsCount}</strong></td>
      <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;"><strong>${escapeHtml(avgText)}</strong></td>
    </tr>
  </table>
  ${
    evaluations.length > 0
      ? `<table style="border-collapse:collapse;width:100%;margin-bottom:14px;font-size:12px;">
          <thead>
            <tr style="background:#1e293b;color:#ffffff;">
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:left;">Fecha</th>
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:left;">Espacio</th>
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:left;">Solicitante</th>
              <th style="padding:6px;border:1px solid #cbd5e1;">Nota</th>
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:left;">Incidentes</th>
            </tr>
          </thead>
          <tbody>${evalRowsHtml}</tbody>
        </table>`
      : '<p style="font-size:13px;color:#475569;">No se registraron evaluaciones de cumpleaños para el fin de semana indicado.</p>'
  }
  ${
    pendingReservations.length > 0
      ? `<h3 style="margin:12px 0 6px;font-size:14px;">Pendientes de evaluación (${pendingReservations.length})</h3><ul style="font-size:12px;color:#334155;">${pendingRowsHtml}</ul>`
      : ''
  }
  <p style="margin-top:16px;font-size:11px;color:#64748b;">Centro Comunitario Diaguitas · Municipalidad de Las Condes</p>
</div>`;

  return {
    periodStart: startDate,
    periodEnd: endDate,
    timezone: 'America/Santiago',
    generatedAtSantiago,
    recipients: safeRecipients,
    subject,
    metrics: {
      evaluatedCount: birthdayRatings.length,
      pendingCount: pendingReservations.length,
      incidentsCount,
      averageScore,
    },
    evaluations,
    pendingReservations,
    plainTextBody,
    htmlBody,
    mailtoUrl,
  };
}

export function buildMondayServerEmailPayload(
  preview: MondayBirthdayReportPreview
): ServerEmailSendPayload {
  const validRecipients = preview.recipients
    .filter((email) => isSafeMailtoEmail(email))
    .slice(0, 25);
  const to =
    validRecipients.length > 0 ? validRecipients : [...DEFAULT_MONDAY_RECIPIENT_EMAILS];
  const subject = String(preview.subject || 'Resumen Semanal de Evaluaciones')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, 200);
  const bodyText = String(preview.plainTextBody || '').slice(0, 10_000);
  const html = String(preview.htmlBody || '').slice(0, 50_000);

  return {
    to,
    subject,
    bodyText,
    html,
    purpose: 'monday_birthday_ratings_report',
  };
}
