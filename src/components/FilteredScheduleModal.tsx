import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  Loader2,
  Printer,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import type { Reservation, SpaceInfo } from '../types';
import { SPACES_LIST } from '../data/spacesData';
import { AuthUser, isCoordinatorOrAdmin } from '../services/authService';
import {
  fetchReservationsByDateRange,
  queryReservationsByDateRange
} from '../services/reservationService';
import { recordAuditEntry } from '../services/auditLogService';
import { getStoredAuthUser } from '../services/authService';
import { showToast } from '../services/toastNotificationService';
import { addChileCalendarDays, getChileLocalDateString } from '../utils/dateUtils';
import { getEnabledSpaces } from '../utils/spaceAvailability';
import {
  WEEKDAY_OPTIONS,
  type FilteredScheduleCriteria,
  type FilteredScheduleGroupBy,
  buildFilteredScheduleFilename,
  buildFilteredScheduleRows,
  downloadTextFile,
  exportFilteredSchedulePdf,
  filterReservationsForSchedule,
  generateFilteredScheduleCsv,
  generateFilteredScheduleExcelXml,
  getWeekdayFromDateStr,
  summarizeFilteredSchedule,
  validateDateRange
} from '../utils/filteredScheduleExport';
import { BaseModal } from './common/BaseModal';
import { CalendarDateInput } from './common/CalendarDateInput';

export interface FilteredScheduleModalProps {
  isOpen: boolean;
  onClose: () => void;
  reservations: readonly Reservation[];
  spaces?: readonly SpaceInfo[];
  currentUser?: AuthUser | null;
  initialDate?: string;
}

const PREVIEW_ROW_LIMIT = 100;
const ALL_WEEKDAY_VALUES: readonly number[] = [1, 2, 3, 4, 5, 6, 0];
const BUSINESS_WEEKDAY_VALUES: readonly number[] = [1, 2, 3, 4, 5];
const WEEKEND_WEEKDAY_VALUES: readonly number[] = [6, 0];

function getMonthBoundsFromIso(isoDate: string): { start: string; end: string } {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-\d{2}$/);
  if (!match) {
    const today = getChileLocalDateString();
    return getMonthBoundsFromIso(today);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  return {
    start: `${year}-${mm}-01`,
    end: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`
  };
}

function getNextMonthBoundsFromIso(isoDate: string): { start: string; end: string } {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-\d{2}$/);
  const base = match ? { year: Number(match[1]), month: Number(match[2]) } : (() => {
    const today = getChileLocalDateString().split('-');
    return { year: Number(today[0]), month: Number(today[1]) };
  })();
  const nextMonth = base.month === 12 ? 1 : base.month + 1;
  const nextYear = base.month === 12 ? base.year + 1 : base.year;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const mm = String(nextMonth).padStart(2, '0');
  return {
    start: `${nextYear}-${mm}-01`,
    end: `${nextYear}-${mm}-${String(lastDay).padStart(2, '0')}`
  };
}

function getWeekBoundsFromIso(isoDate: string): { start: string; end: string } {
  const weekday = getWeekdayFromDateStr(isoDate) ?? 1;
  const diffToMonday = weekday === 0 ? -6 : 1 - weekday;
  const start = addChileCalendarDays(isoDate, diffToMonday);
  return { start, end: addChileCalendarDays(start, 6) };
}

function formatChileNowTime(): string {
  return new Date().toLocaleTimeString('es-CL', {
    timeZone: 'America/Santiago',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

export const FilteredScheduleModal: React.FC<FilteredScheduleModalProps> = ({
  isOpen,
  onClose,
  reservations,
  spaces = SPACES_LIST,
  currentUser,
  initialDate
}) => {
  const todayChile = useMemo(() => getChileLocalDateString(), []);
  const anchorDate = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : todayChile;
  const initialWeek = useMemo(() => getWeekBoundsFromIso(anchorDate), [anchorDate]);

  const [startDate, setStartDate] = useState<string>(initialWeek.start);
  const [endDate, setEndDate] = useState<string>(initialWeek.end);
  const [selectedSpaces, setSelectedSpaces] = useState<string[]>([]);
  const [selectedWeekdays, setSelectedWeekdays] = useState<number[]>([...ALL_WEEKDAY_VALUES]);
  const [groupBy, setGroupBy] = useState<FilteredScheduleGroupBy>('date');
  const [includeInactive, setIncludeInactive] = useState<boolean>(false);
  const [includePersonalData, setIncludePersonalData] = useState<boolean>(false);

  // Live range fetching state
  const [liveResult, setLiveResult] = useState<{ range: string; reservations: Reservation[] } | null>(null);
  const [settledRange, setSettledRange] = useState<string | null>(null);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const [commentOverrides, setCommentOverrides] = useState<Map<string, string>>(() => new Map());
  const [previewPage, setPreviewPage] = useState(0);
  const [lastExcludedId, setLastExcludedId] = useState<string | null>(null);
  const [isLoadingLive, setIsLoadingLive] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  const requestSeqRef = useRef<number>(0);
  const rangeKey = startDate + ':' + endDate;
  const liveReservations = liveResult?.range === rangeKey ? liveResult.reservations : null;
  const canIncludePii = isCoordinatorOrAdmin(currentUser);
  const enabledSpaces = useMemo(() => getEnabledSpaces(spaces), [spaces]);

  useEffect(() => {
    if (!canIncludePii && includePersonalData) {
      setIncludePersonalData(false);
    }
  }, [canIncludePii, includePersonalData]);

  // Reset error/feedback when opening
  useEffect(() => {
    setCommentOverrides(new Map());
    if (isOpen) {
      setExportFeedback(null);
    }
  }, [isOpen]);

  const rangeValidation = useMemo(
    () => validateDateRange(startDate, endDate),
    [startDate, endDate]
  );

  const loadRangeData = useCallback(
    async (forceServerRefresh: boolean) => {
      if (!isOpen || !rangeValidation.valid) return;
      const reqId = ++requestSeqRef.current;
      setIsLoadingLive(true);
      setLiveError(null);
      setExportFeedback(null);
      try {
        const fetched = forceServerRefresh
          ? await queryReservationsByDateRange(startDate, endDate)
          : await fetchReservationsByDateRange(startDate, endDate);
        if (requestSeqRef.current !== reqId) return;
        setLiveResult({ range: startDate + ':' + endDate, reservations: fetched });
        setLastSyncedAt(formatChileNowTime());
        if (forceServerRefresh) {
          showToast.success(`Datos actualizados en vivo (${fetched.length} registros en el rango).`);
        }
      } catch (err) {
        if (requestSeqRef.current !== reqId) return;
        setLiveResult(null);
        const msg = err instanceof Error ? err.message : 'No se pudo consultar el servidor en vivo.';
        setLiveError(`${msg} Mostrando datos disponibles en memoria local.`);
      } finally {
        if (requestSeqRef.current === reqId) {
          setSettledRange(startDate + ':' + endDate);
          setIsLoadingLive(false);
        }
      }
    },
    [isOpen, rangeValidation.valid, startDate, endDate]
  );

  useEffect(() => {
    if (!isOpen || !rangeValidation.valid) return;
    void loadRangeData(false);
    return () => { requestSeqRef.current += 1; };
  }, [isOpen, rangeValidation.valid, startDate, endDate, loadRangeData]);

  const sourceReservations = liveReservations ?? reservations;

  const criteria: FilteredScheduleCriteria = useMemo(
    () => ({
      startDate,
      endDate,
      spaces: selectedSpaces,
      weekdays: selectedWeekdays,
      includeInactive,
      groupBy,
      includePersonalData: canIncludePii && includePersonalData
    }),
    [
      startDate,
      endDate,
      selectedSpaces,
      selectedWeekdays,
      includeInactive,
      groupBy,
      canIncludePii,
      includePersonalData
    ]
  );

  const filteredReservations = useMemo(
    () => filterReservationsForSchedule(sourceReservations, spaces, criteria),
    [sourceReservations, spaces, criteria]
  );

  const allRows = useMemo(
    () => buildFilteredScheduleRows(filteredReservations, criteria.includePersonalData).map(row => ({
      ...row,
      comentarios: commentOverrides.get(row.id) ?? row.comentarios
    })),
    [filteredReservations, criteria.includePersonalData, commentOverrides]
  );
  const rows = useMemo(() => allRows.filter(row => !excludedIds.has(row.id)), [allRows, excludedIds]);
  const excludedRows = useMemo(() => allRows.filter(row => excludedIds.has(row.id)), [allRows, excludedIds]);
  const isRangePending = isLoadingLive || settledRange !== rangeKey;
  const canExport = rangeValidation.valid && !isRangePending && rows.length > 0 && !isExportingPdf;
  const updateComment = (id: string, value: string | null) => {
    if (isRangePending || isExportingPdf) return;
    setCommentOverrides(previous => {
      const next = new Map(previous);
      if (value === null) next.delete(id);
      else next.set(id, value.slice(0, 4000));
      return next;
    });
    setExportFeedback(null);
  };
  const pageCount = Math.max(1, Math.ceil(rows.length / PREVIEW_ROW_LIMIT));
  const currentPage = Math.min(previewPage, pageCount - 1);

  useEffect(() => { setPreviewPage(0); setExportFeedback(null); }, [criteria]);

  const restoreRow = (id: string) => {
    if (isExportingPdf) return;
    setExcludedIds(previous => { const next = new Set(previous); next.delete(id); return next; });
    setLastExcludedId(previous => previous === id ? null : previous);
    setExportFeedback(null);
  };
  const excludeRow = (id: string) => {
    if (isExportingPdf) return;
    setExcludedIds(previous => new Set(previous).add(id));
    setLastExcludedId(id);
    setExportFeedback(null);
  };

  const summary = useMemo(() => summarizeFilteredSchedule(rows), [rows]);
  const previewRows = useMemo(() => rows.slice(currentPage * PREVIEW_ROW_LIMIT, (currentPage + 1) * PREVIEW_ROW_LIMIT), [rows, currentPage]);

  const toggleSpace = (spaceName: string) => {
    setSelectedSpaces((prev) =>
      prev.includes(spaceName) ? prev.filter((item) => item !== spaceName) : [...prev, spaceName]
    );
  };

  const toggleWeekday = (weekday: number) => {
    setSelectedWeekdays((prev) =>
      prev.includes(weekday) ? prev.filter((item) => item !== weekday) : [...prev, weekday]
    );
  };

  const applyDatePreset = (preset: 'today' | 'week' | 'next7' | 'month' | 'nextMonth' | 'next30') => {
    const base = getChileLocalDateString();
    if (preset === 'today') {
      setStartDate(base);
      setEndDate(base);
    } else if (preset === 'week') {
      const week = getWeekBoundsFromIso(base);
      setStartDate(week.start);
      setEndDate(week.end);
    } else if (preset === 'next7') {
      setStartDate(base);
      setEndDate(addChileCalendarDays(base, 6));
    } else if (preset === 'month') {
      const month = getMonthBoundsFromIso(base);
      setStartDate(month.start);
      setEndDate(month.end);
    } else if (preset === 'nextMonth') {
      const nextMonth = getNextMonthBoundsFromIso(base);
      setStartDate(nextMonth.start);
      setEndDate(nextMonth.end);
    } else {
      setStartDate(base);
      setEndDate(addChileCalendarDays(base, 29));
    }
  };

  const recordAuditExportIfNeeded = (formatLabel: string) => {
    if (!criteria.includePersonalData) return;
    void recordAuditEntry({
      action: 'DATA_EXPORTED',
      description: `Planilla filtrada (${formatLabel}) de ${rows.length} actividades (${startDate} a ${endDate}) con datos personales`,
      reservaId: 'filtered_schedule_export',
      user: currentUser ?? getStoredAuthUser(),
    }).catch(() => {});
  };

  const handleDownloadCsv = () => {
    if (!canExport) return;
    const csv = generateFilteredScheduleCsv(rows, criteria, ';');
    const filename = buildFilteredScheduleFilename(criteria, 'csv');
    downloadTextFile(csv, filename, 'text/csv;charset=utf-8;');
    recordAuditExportIfNeeded('CSV');
    setExportFeedback(`CSV descargado (${rows.length} registros): ${filename}`);
    showToast.success(`Planilla CSV descargada (${rows.length} actividades).`);
  };

  const handleDownloadExcel = () => {
    if (!canExport) return;
    const generatedAtChile = new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' });
    const xml = generateFilteredScheduleExcelXml(rows, criteria, {
      generatedAtChile,
      generatedBy: currentUser?.name || currentUser?.username
    });
    const filename = buildFilteredScheduleFilename(criteria, 'xls');
    downloadTextFile(xml, filename, 'application/vnd.ms-excel;charset=utf-8;');
    recordAuditExportIfNeeded('Excel');
    setExportFeedback(`Planilla Excel descargada (${rows.length} registros): ${filename}`);
    showToast.success(`Planilla Excel descargada (${rows.length} actividades).`);
  };

  const handleExportPdf = async (mode: 'download' | 'print') => {
    if (!canExport) return;
    setIsExportingPdf(true);
    setExportFeedback(null);
    try {
      const generatedAtChile = new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' });
      await exportFilteredSchedulePdf(rows, criteria, {
        mode,
        generatedAtChile,
        generatedBy: currentUser?.name || currentUser?.username
      });
      recordAuditExportIfNeeded(mode === 'print' ? 'PDF Impresión' : 'PDF');
      setExportFeedback(
        mode === 'print'
          ? `PDF generado para impresión (${rows.length} actividades).`
          : `PDF descargado (${rows.length} actividades).`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al generar el PDF.';
      showToast.error(msg);
      setExportFeedback(`No se pudo generar el PDF: ${msg}`);
    } finally {
      setIsExportingPdf(false);
    }
  };

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      id="filtered-schedule-modal"
      maxWidth="5xl"
      icon={<FileSpreadsheet className="h-5 w-5 text-blue-700" />}
      title="Generador de Planillas Filtradas"
      subtitle="1. Filtra · 2. Revisa y quita actividades · 3. Exporta tu planilla"
      footer={
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs text-slate-600">
            {exportFeedback ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {exportFeedback}
              </span>
            ) : (
              <span>
                3. Exportar · {isRangePending ? 'Actualizando reservas…' : rows.length + ' actividades seleccionadas'}
              </span>
            )}
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              Cerrar
            </button>
            <button
              type="button"
              onClick={handleDownloadCsv}
              disabled={!canExport}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download className="h-4 w-4 text-slate-600" />
              CSV
            </button>
            <button
              type="button"
              onClick={handleDownloadExcel}
              disabled={!canExport}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <FileSpreadsheet className="h-4 w-4" />
              Excel (.xls)
            </button>
            <button
              type="button"
              onClick={() => void handleExportPdf('download')}
              disabled={!canExport}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isExportingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
              PDF
            </button>
            <button
              type="button"
              onClick={() => void handleExportPdf('print')}
              disabled={!canExport}
              className="col-span-2 inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 sm:col-span-1"
            >
              <Printer className="h-4 w-4" />
              Imprimir
            </button>
          </div>
        </div>
      }
    >
      <fieldset disabled={isExportingPdf} aria-label="Configurar y revisar la planilla" className="min-w-0 space-y-5 border-0 p-0">
        {/* Live status banner */}
        <div className="flex flex-col gap-2 rounded-xl border border-blue-200 bg-blue-50/70 p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5 text-xs text-slate-700">
            {isLoadingLive ? (
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-blue-700" />
            ) : (
              <Calendar className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
            )}
            <div>
              <p className="font-semibold text-slate-900">
                {isLoadingLive
                  ? 'Consultando reservas en vivo para el rango seleccionado...'
                  : liveReservations !== null
                    ? `Conectado a datos en vivo (${liveReservations.length} reservas en el rango)`
                    : 'Usando reservas en memoria local'}
              </p>
              <p className="text-slate-600">
                {lastSyncedAt
                  ? `Última sincronización (hora de Chile): ${lastSyncedAt}`
                  : 'Selecciona un rango de fechas para sincronizar con el servidor publicado.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadRangeData(true)}
            disabled={isLoadingLive || !rangeValidation.valid}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 self-start rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 sm:self-center"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoadingLive ? 'animate-spin' : ''}`} />
            Actualizar en vivo
          </button>
        </div>

        {liveError && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <span>{liveError}</span>
          </div>
        )}

        <section aria-label="Filtros de la planilla" className="space-y-3">
        <h3 className="text-sm font-bold text-slate-900">1. Filtrar actividades</h3>
        {/* Filters grid */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Date Range */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Calendar className="h-4 w-4 text-blue-700" />
                Rango de fechas
              </h3>
              {rangeValidation.valid && (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                  {rangeValidation.days} {rangeValidation.days === 1 ? 'día' : 'días'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { key: 'today', label: 'Hoy' },
                { key: 'week', label: 'Esta semana' },
                { key: 'next7', label: 'Próximos 7 días' },
                { key: 'month', label: 'Este mes' },
                { key: 'nextMonth', label: 'Mes siguiente' },
                { key: 'next30', label: 'Próximos 30 días' }
              ].map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() =>
                    applyDatePreset(preset.key as 'today' | 'week' | 'next7' | 'month' | 'nextMonth' | 'next30')
                  }
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="filtered-schedule-start" className="mb-1 block text-xs font-semibold text-slate-700">
                  Desde
                </label>
                <CalendarDateInput
                  id="filtered-schedule-start"
                  aria-label="Fecha desde"
                  value={startDate}
                  onValueChange={(iso) => {
                    if (iso) setStartDate(iso);
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="filtered-schedule-end" className="mb-1 block text-xs font-semibold text-slate-700">
                  Hasta
                </label>
                <CalendarDateInput
                  id="filtered-schedule-end"
                  aria-label="Fecha hasta"
                  value={endDate}
                  onValueChange={(iso) => {
                    if (iso) setEndDate(iso);
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            {!rangeValidation.valid && rangeValidation.error && (
              <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-rose-700">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {rangeValidation.error}
              </p>
            )}
          </section>

          {/* Weekdays & Output options */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Filter className="h-4 w-4 text-blue-700" />
                Días de la semana
              </h3>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedWeekdays([...ALL_WEEKDAY_VALUES])}
                  className="rounded-md border border-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Todos
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedWeekdays([...BUSINESS_WEEKDAY_VALUES])}
                  className="rounded-md border border-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Lun–Vie
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedWeekdays([...WEEKEND_WEEKDAY_VALUES])}
                  className="rounded-md border border-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Fin de semana
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {WEEKDAY_OPTIONS.map((opt) => {
                const active = selectedWeekdays.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleWeekday(opt.value)}
                    className={`min-h-9 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? 'border-blue-700 bg-blue-700 text-white'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {opt.short}
                  </button>
                );
              })}
            </div>
            {selectedWeekdays.length === 0 && (
              <p className="text-xs text-slate-500">
                Sin días marcados: se incluirán todos los días de la semana.
              </p>
            )}

            <div className="border-t border-slate-100 pt-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-slate-700">Agrupar / ordenar:</span>
                <div className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5">
                  <button
                    type="button"
                    onClick={() => setGroupBy('date')}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                      groupBy === 'date' ? 'bg-white text-blue-800 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Por fecha
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupBy('space')}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                      groupBy === 'space' ? 'bg-white text-blue-800 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Por espacio
                  </button>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeInactive}
                  onChange={(e) => setIncludeInactive(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Incluir canceladas / rechazadas
              </label>
            </div>
          </section>
        </div>

        {/* Spaces multi-select */}
        <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              Espacios ({selectedSpaces.length === 0 ? 'Todos los habilitados' : `${selectedSpaces.length} seleccionados`})
            </h3>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedSpaces([])}
                className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Todos ({enabledSpaces.length})
              </button>
              {selectedSpaces.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedSpaces([])}
                  className="rounded-md px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                >
                  Limpiar selección
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {enabledSpaces.map((space) => {
              const active = selectedSpaces.includes(space.name);
              return (
                <button
                  key={space.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleSpace(space.name)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-blue-700 bg-blue-700 text-white'
                      : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {space.name}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-500">
            Las reservas de espacios combinados (ej. SALA 2 / SALA 3) se incluyen automáticamente al filtrar cualquiera de sus salas.
          </p>
        </section>

        </section>
        {/* Privacy option for Coordinators / Admins */}
        {canIncludePii && (
          <details className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
            <summary className="cursor-pointer font-semibold">Opciones de datos personales</summary>
            <label className="inline-flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={includePersonalData}
                onChange={(e) => setIncludePersonalData(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <ShieldCheck className="h-4 w-4 text-blue-700" />
              Incluir datos personales de contacto (RUT, teléfono, email y domicilio)
            </label>
            <p className="pl-6 text-[11px] text-slate-500">
              Por privacidad por defecto están excluidos. Si los incluyes, la exportación quedará registrada en la auditoría del sistema.
            </p>
          </details>
        )}

        <section aria-label="Revisión de actividades" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">2. Revisar actividades</h3>
          <p role="status" className="text-xs text-slate-600">Encontradas: {allRows.length} · A exportar: {rows.length} · Excluidas: {excludedRows.length}</p>
        </div>
        <p className="text-xs text-slate-600">Quitar actividades solo afecta esta planilla; las reservas guardadas se conservan.</p>
        {lastExcludedId && excludedRows.some(row => row.id === lastExcludedId) && (
          <div className="flex items-center gap-3 text-xs text-blue-800" role="status">
            Actividad quitada de la planilla.
            <button type="button" onClick={() => restoreRow(lastExcludedId)} className="font-semibold underline">Deshacer</button>
          </div>
        )}
        {/* KPI summary */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">A exportar</p>
            <p className="mt-0.5 text-xl font-bold text-slate-900">{summary.totalRows}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Espacios con uso</p>
            <p className="mt-0.5 text-xl font-bold text-slate-900">{summary.uniqueSpaces}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Fechas cubiertas</p>
            <p className="mt-0.5 text-xl font-bold text-slate-900">{summary.uniqueDates}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">En feriados</p>
            <p className="mt-0.5 text-xl font-bold text-amber-800">{summary.holidayCount}</p>
          </div>
        </div>

        {/* Live table preview */}
        <p id="filtered-schedule-comments-help" className="text-xs text-slate-600">
          Los cambios en comentarios solo se aplican a esta planilla. Se descartan al cerrar el generador.
        </p>
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
              Vista previa de la planilla
            </h3>
            <span className="text-xs text-slate-600">{rows.length} actividades incluidas en el archivo</span>
          </div>

          {rows.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              {!rangeValidation.valid
                ? 'Corrige el rango de fechas para previsualizar la planilla.'
                : isRangePending
                  ? 'Cargando actividades desde el servidor...'
                  : allRows.length > 0
                    ? 'Quitaste todas las actividades de esta planilla. Puedes restaurarlas abajo.'
                    : 'No hay actividades que coincidan con los filtros seleccionados.'}
            </div>
          ) : (
            <div className="max-h-72 overflow-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="sticky top-0 bg-slate-100 text-slate-700">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Fecha</th>
                    <th className="px-3 py-2 font-semibold">Día</th>
                    <th className="px-3 py-2 font-semibold">Horario</th>
                    <th className="px-3 py-2 font-semibold">Espacio</th>
                    <th className="px-3 py-2 font-semibold">Actividad</th>
                    <th className="px-3 py-2 font-semibold">Responsable</th>
                    <th className="px-3 py-2 font-semibold">Estado</th>
                    <th className="px-3 py-2 font-semibold">Comentarios</th>
                    <th className="px-3 py-2 font-semibold">Selección</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {previewRows.map((row) => (
                    <tr key={row.id} className={row.feriado ? 'bg-amber-50/60' : 'hover:bg-slate-50'}>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-slate-900">
                        {row.fechaFormateada}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-slate-700">
                        {row.diaSemana}
                        {row.feriado && (
                          <span className="ml-1.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                            Feriado
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-700">{row.horario}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-semibold text-slate-900">{row.espacio}</td>
                      <td className="px-3 py-2 text-slate-800 max-w-xs truncate" title={row.actividad}>
                        {row.actividad}
                      </td>
                      <td className="px-3 py-2 text-slate-700">{row.responsable || '-'}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-slate-600">{row.estado}</td>
                      <td className="min-w-64 px-3 py-2">
                        <textarea
                          aria-label={'Comentarios: ' + row.actividad + ', ' + row.fechaFormateada + ', ' + row.horario + ', ' + row.espacio}
                          aria-describedby="filtered-schedule-comments-help"
                          value={row.comentarios}
                          onChange={event => updateComment(row.id, event.target.value)}
                          maxLength={4000}
                          rows={3}
                          disabled={isRangePending || isExportingPdf}
                          placeholder="Agregar comentario para esta planilla"
                          className="w-full resize-y rounded-lg border border-slate-300 p-2 text-xs text-slate-800 disabled:opacity-50"
                        />
                        {commentOverrides.has(row.id) && (
                          <button type="button" disabled={isRangePending || isExportingPdf}
                            onClick={() => updateComment(row.id, null)}
                            aria-label={'Restablecer comentario guardado: ' + row.actividad + ', ' + row.fechaFormateada + ', ' + row.horario + ', ' + row.espacio}
                            className="min-h-9 rounded-lg px-2 text-blue-700 hover:bg-blue-50 disabled:opacity-50">
                            Restablecer comentario guardado
                          </button>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <button type="button" disabled={isRangePending || isExportingPdf} onClick={() => excludeRow(row.id)}
                          aria-label={'Quitar de esta planilla: ' + row.actividad + ', ' + row.fechaFormateada + ', ' + row.horario + ', ' + row.espacio}
                          className="min-h-9 rounded-lg px-2 text-blue-700 hover:bg-blue-50 disabled:opacity-50">Quitar de esta planilla</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pageCount > 1 && (
            <nav aria-label="Páginas de actividades" className="flex items-center justify-end gap-3 border-t border-slate-200 px-4 py-2 text-xs">
              <button type="button" disabled={currentPage === 0} onClick={() => setPreviewPage(currentPage - 1)} className="min-h-9 rounded border px-3 disabled:opacity-40">Anterior</button>
              <span>Página {currentPage + 1} de {pageCount}</span>
              <button type="button" disabled={currentPage === pageCount - 1} onClick={() => setPreviewPage(currentPage + 1)} className="min-h-9 rounded border px-3 disabled:opacity-40">Siguiente</button>
            </nav>
          )}
        </section>
        {excludedRows.length > 0 && (
          <details className="rounded-xl border border-slate-200 p-3">
            <summary className="cursor-pointer text-sm font-semibold text-slate-700">Excluidas de esta planilla ({excludedRows.length})</summary>
            <button type="button" onClick={() => { if (isExportingPdf) return; setExcludedIds(new Set()); setLastExcludedId(null); setExportFeedback(null); }} className="my-2 min-h-9 rounded border px-3 text-xs font-semibold text-blue-700">Restaurar todas</button>
            <ul className="max-h-48 divide-y divide-slate-100 overflow-auto">
              {excludedRows.map(row => (
                <li key={row.id} className="flex items-center justify-between gap-3 py-2 text-xs">
                  <span>{row.fechaFormateada} · {row.horario} · {row.espacio} · {row.actividad}</span>
                  <button type="button" onClick={() => restoreRow(row.id)} aria-label={'Restaurar: ' + row.actividad + ', ' + row.fechaFormateada + ', ' + row.horario + ', ' + row.espacio} className="min-h-9 px-2 font-semibold text-blue-700">Restaurar</button>
                </li>
              ))}
            </ul>
          </details>
        )}
        </section>
      </fieldset>
    </BaseModal>
  );
};
