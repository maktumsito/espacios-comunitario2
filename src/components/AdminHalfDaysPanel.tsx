import React, { useMemo, useState } from 'react';
import {
  Calendar,
  Clock,
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { ManualHalfDayEntry, Reservation } from '../types';
import {
  HALF_DAY_CUTOFF_TIME,
  HALF_DAY_LEGAL_REFERENCE,
  getChileanHolidayInfo,
  getOfficialChileanHalfDays,
  isReservationHalfDayCleanupTarget,
} from '../utils/holidayUtils';
import { formatDateDDMMYYYY, parseDateToNoon } from '../utils/dateUtils';
import { generateSecureId } from '../utils/dataNormalization';
import { ConfirmationModal } from './common/ConfirmationModal';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';

interface AdminHalfDaysPanelProps {
  manualHalfDays: ManualHalfDayEntry[];
  reservations: Reservation[];
  canManage: boolean;
  currentUserName?: string;
  onSaveManualHalfDay?: (entry: ManualHalfDayEntry) => Promise<void>;
  onDeleteManualHalfDay?: (idOrDate: string) => Promise<void>;
  onRunHalfDayCleanup?: () => Promise<{ deletedCount: number }>;
}

const formatWeekdayLabel = (isoDate: string): string => {
  try {
    return format(parseDateToNoon(isoDate), 'EEEE', { locale: es });
  } catch {
    return '';
  }
};

export const AdminHalfDaysPanel: React.FC<AdminHalfDaysPanelProps> = ({
  manualHalfDays,
  reservations,
  canManage,
  currentUserName,
  onSaveManualHalfDay,
  onDeleteManualHalfDay,
  onRunHalfDayCleanup,
}) => {
  const currentYear = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [dateInput, setDateInput] = useState<string>('');
  const [nameInput, setNameInput] = useState<string>('');
  const [formError, setFormError] = useState<string>('');
  const [feedbackMessage, setFeedbackMessage] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isCleaning, setIsCleaning] = useState<boolean>(false);
  const [entryToDelete, setEntryToDelete] = useState<ManualHalfDayEntry | null>(null);

  const yearOptions = useMemo(
    () => [currentYear - 1, currentYear, currentYear + 1, currentYear + 2],
    [currentYear],
  );

  const officialHalfDays = useMemo(
    () => getOfficialChileanHalfDays(selectedYear),
    [selectedYear],
  );

  const sep17FullHoliday = useMemo(
    () => getChileanHolidayInfo(`${selectedYear}-09-17`),
    [selectedYear],
  );

  const sortedManualHalfDays = useMemo(
    () => [...manualHalfDays].sort((a, b) => a.date.localeCompare(b.date)),
    [manualHalfDays],
  );

  const pendingCleanupReservations = useMemo(
    () => reservations.filter((r) => isReservationHalfDayCleanupTarget(r, manualHalfDays)),
    [reservations, manualHalfDays],
  );

  const candidateDateStatus = useMemo(() => {
    const trimmedDate = dateInput.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) return null;

    const holiday = getChileanHolidayInfo(trimmedDate);
    if (holiday) {
      return {
        kind: 'holiday' as const,
        message: `El ${formatDateDDMMYYYY(trimmedDate)} ya es feriado nacional (${holiday.name}). Los feriados bloquean la jornada completa.`,
      };
    }

    const year = Number(trimmedDate.slice(0, 4));
    const officialMatch = getOfficialChileanHalfDays(year).find((d) => d.date === trimmedDate);
    if (officialMatch) {
      return {
        kind: 'official' as const,
        message: `El ${formatDateDDMMYYYY(trimmedDate)} ya está incluido como media jornada oficial (${officialMatch.name}).`,
      };
    }

    const existingManual = manualHalfDays.find((entry) => entry.date === trimmedDate);
    const previewManualList: ManualHalfDayEntry[] = [
      ...manualHalfDays.filter((entry) => entry.date !== trimmedDate),
      {
        id: existingManual?.id || `preview_${trimmedDate}`,
        date: trimmedDate,
        name: nameInput.trim() || 'Media Jornada Especial',
      },
    ];
    const impactedCount = reservations.filter(
      (r) => r.fecha === trimmedDate && isReservationHalfDayCleanupTarget(r, previewManualList),
    ).length;

    return {
      kind: existingManual ? ('update' as const) : ('valid' as const),
      impactedCount,
      existingManual,
    };
  }, [dateInput, nameInput, manualHalfDays, reservations]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFeedbackMessage('');

    if (!onSaveManualHalfDay) return;

    const trimmedDate = dateInput.trim();
    const trimmedName = nameInput.trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
      setFormError('Selecciona una fecha válida (AAAA-MM-DD).');
      return;
    }

    if (!trimmedName || trimmedName.length < 3) {
      setFormError('Ingresa un motivo o descripción de al menos 3 caracteres.');
      return;
    }

    if (candidateDateStatus?.kind === 'holiday' || candidateDateStatus?.kind === 'official') {
      setFormError(candidateDateStatus.message);
      return;
    }

    setIsSaving(true);
    try {
      const existing = manualHalfDays.find((item) => item.date === trimmedDate);
      const entry: ManualHalfDayEntry = {
        id: existing?.id || generateSecureId('halfday'),
        date: trimmedDate,
        name: trimmedName,
        createdAt: existing?.createdAt || new Date().toISOString(),
        createdBy: existing?.createdBy || currentUserName || 'Administrador',
      };
      await onSaveManualHalfDay(entry);
      setDateInput('');
      setNameInput('');
      setFeedbackMessage(
        existing
          ? `Media jornada del ${formatDateDDMMYYYY(trimmedDate)} actualizada.`
          : `Media jornada agregada para el ${formatDateDDMMYYYY(trimmedDate)}. El horario desde las ${HALF_DAY_CUTOFF_TIME} quedó bloqueado.`,
      );
    } catch (err: any) {
      setFormError(err?.message || 'No se pudo guardar la fecha de media jornada.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!entryToDelete || !onDeleteManualHalfDay) return;
    setFormError('');
    setFeedbackMessage('');
    setIsSaving(true);
    try {
      await onDeleteManualHalfDay(entryToDelete.id || entryToDelete.date);
      setFeedbackMessage(`Se eliminó la media jornada manual del ${formatDateDDMMYYYY(entryToDelete.date)}.`);
      setEntryToDelete(null);
    } catch (err: any) {
      setFormError(err?.message || 'No se pudo eliminar la media jornada manual.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleManualCleanupClick = async () => {
    if (!onRunHalfDayCleanup) return;
    setIsCleaning(true);
    setFormError('');
    setFeedbackMessage('');
    try {
      const result = await onRunHalfDayCleanup();
      setFeedbackMessage(
        result.deletedCount > 0
          ? `Limpieza completada: se eliminaron ${result.deletedCount} reserva(s) con inicio desde las ${HALF_DAY_CUTOFF_TIME} (respaldadas en auditoría).`
          : `No se encontraron reservas pendientes desde las ${HALF_DAY_CUTOFF_TIME} en fechas de media jornada.`,
      );
    } catch (err: any) {
      setFormError(err?.message || 'No se pudo ejecutar la limpieza automática.');
    } finally {
      setIsCleaning(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Policy Summary */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span>Medias Jornadas · Organismos Públicos de Chile</span>
            </h2>
            <p className="text-xs text-slate-600 max-w-3xl">
              En los días de media jornada el horario queda bloqueado desde las{' '}
              <span className="font-mono tabular-nums font-semibold text-slate-900">{HALF_DAY_CUTOFF_TIME}</span>.
              Las reservas ya existentes que comiencen a partir de las{' '}
              <span className="font-mono tabular-nums font-semibold text-slate-900">{HALF_DAY_CUTOFF_TIME}</span> se
              eliminan automáticamente con respaldo en auditoría, y solo se permiten excepciones con clave especial{' '}
              <span className="font-mono font-semibold text-slate-900">CCD</span>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
              <span>Corte: <strong className="font-mono tabular-nums">{HALF_DAY_CUTOFF_TIME}</strong> · Excepción: <strong className="font-mono">CCD</strong></span>
            </span>
            {canManage && onRunHalfDayCleanup && pendingCleanupReservations.length > 0 && (
              <button
                type="button"
                disabled={isCleaning}
                onClick={handleManualCleanupClick}
                className="min-h-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isCleaning ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Limpiar {pendingCleanupReservations.length} pendiente(s)</span>
              </button>
            )}
          </div>
        </div>

        {/* Live Cleanup Status Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            {pendingCleanupReservations.length === 0 ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>
                  Agenda al día · <strong className="font-mono tabular-nums">0</strong> reservas sin autorización con inicio desde las{' '}
                  <span className="font-mono tabular-nums">{HALF_DAY_CUTOFF_TIME}</span>.
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                <span>
                  Se detectaron <strong className="font-mono tabular-nums">{pendingCleanupReservations.length}</strong> reserva(s) con inicio desde las{' '}
                  <span className="font-mono tabular-nums">{HALF_DAY_CUTOFF_TIME}</span> en fechas de media jornada.
                </span>
              </>
            )}
          </div>
          <span className="text-[11px] text-slate-500">
            {HALF_DAY_LEGAL_REFERENCE}
          </span>
        </div>
      </div>

      {formError && (
        <div role="alert" className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
          <span>{formError}</span>
        </div>
      )}

      {feedbackMessage && (
        <div role="status" className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
          <span>{feedbackMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* 1. OFFICIAL STATUTORY HALF-DAYS */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Fechas Oficiales de Chile
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Aplicadas automáticamente todos los años para organismos públicos.
              </p>
            </div>
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <span className="sr-only">Seleccionar año</span>
              <select
                aria-label="Año de medias jornadas oficiales"
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="min-h-9 px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono tabular-nums font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
            {officialHalfDays.map((day) => (
              <div
                key={day.date}
                className="px-3.5 py-3 flex items-center justify-between gap-3 bg-white"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono tabular-nums text-xs font-bold text-slate-900">
                      {formatDateDDMMYYYY(day.date)}
                    </span>
                    <span className="text-xs text-slate-500 capitalize">
                      {formatWeekdayLabel(day.date)}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-slate-700 mt-0.5 truncate">
                    {day.name}
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 shrink-0">
                  Bloqueado {day.cutoffTime}+
                </span>
              </div>
            ))}
          </div>

          {sep17FullHoliday && (
            <p className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
              Nota {selectedYear}: El <strong>17/09/{selectedYear}</strong> corresponde a feriado nacional completo ({sep17FullHoliday.name}), por lo que prevalece el bloqueo de jornada completa.
            </p>
          )}
        </section>

        {/* 2. MANUAL HALF-DAYS MANAGEMENT */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Fechas Manuales Adicionales ({sortedManualHalfDays.length})
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Agrega otras fechas de media jornada (por ejemplo, jornadas internas o disposiciones municipales) con bloqueo automático desde las {HALF_DAY_CUTOFF_TIME}.
            </p>
          </div>

          {canManage && onSaveManualHalfDay && (
            <form onSubmit={handleSubmit} className="space-y-3 p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="manual-half-day-date" className="block text-xs font-semibold text-slate-700 mb-1">
                    Fecha *
                  </label>
                  <input
                    id="manual-half-day-date"
                    type="date"
                    required
                    min="2020-01-01"
                    max="2035-12-31"
                    value={dateInput}
                    onChange={(e) => {
                      setDateInput(e.target.value);
                      setFormError('');
                    }}
                    className="min-h-11 w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono tabular-nums font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="manual-half-day-name" className="block text-xs font-semibold text-slate-700 mb-1">
                    Motivo / Descripción *
                  </label>
                  <input
                    id="manual-half-day-name"
                    type="text"
                    required
                    maxLength={100}
                    placeholder="Ej: Jornada interna o víspera municipal"
                    value={nameInput}
                    onChange={(e) => {
                      setNameInput(e.target.value);
                      setFormError('');
                    }}
                    className="min-h-11 w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              {candidateDateStatus && (candidateDateStatus.kind === 'holiday' || candidateDateStatus.kind === 'official') && (
                <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{candidateDateStatus.message}</span>
                </p>
              )}

              {candidateDateStatus && (candidateDateStatus.kind === 'valid' || candidateDateStatus.kind === 'update') && (
                <div className="text-xs text-slate-700 bg-white border border-slate-200 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
                  <span>
                    {candidateDateStatus.impactedCount > 0 ? (
                      <>
                        Al guardar, se eliminarán automáticamente{' '}
                        <strong className="font-mono tabular-nums text-amber-900">{candidateDateStatus.impactedCount}</strong>{' '}
                        reserva(s) con inicio desde las <span className="font-mono tabular-nums font-semibold">{HALF_DAY_CUTOFF_TIME}</span>.
                      </>
                    ) : (
                      <>Sin reservas afectadas con inicio desde las <span className="font-mono tabular-nums font-semibold">{HALF_DAY_CUTOFF_TIME}</span> en esta fecha.</>
                    )}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                  Horario bloqueado: {HALF_DAY_CUTOFF_TIME} – 23:59
                </span>
                <button
                  type="submit"
                  disabled={
                    isSaving ||
                    candidateDateStatus?.kind === 'holiday' ||
                    candidateDateStatus?.kind === 'official'
                  }
                  className="min-h-10 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold transition disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {candidateDateStatus?.kind === 'update' ? 'Actualizar fecha' : 'Agregar media jornada'}
                  </span>
                </button>
              </div>
            </form>
          )}

          {sortedManualHalfDays.length === 0 ? (
            <div className="border border-dashed border-slate-200 rounded-xl p-6 text-center space-y-1">
              <Calendar className="w-5 h-5 text-slate-400 mx-auto" aria-hidden="true" />
              <p className="text-xs font-semibold text-slate-700">No hay fechas manuales registradas</p>
              <p className="text-[11px] text-slate-500">
                Actualmente rigen las fechas oficiales de organismos públicos de Chile.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {sortedManualHalfDays.map((entry) => (
                <div
                  key={entry.id || entry.date}
                  className="px-3.5 py-3 flex items-center justify-between gap-3 bg-white"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono tabular-nums text-xs font-bold text-slate-900">
                        {formatDateDDMMYYYY(entry.date)}
                      </span>
                      <span className="text-xs text-slate-500 capitalize">
                        {formatWeekdayLabel(entry.date)}
                      </span>
                    </div>
                    <p className="text-xs font-medium text-slate-700 mt-0.5 truncate">
                      {entry.name}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs font-mono tabular-nums font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-2 py-1">
                      {HALF_DAY_CUTOFF_TIME}+
                    </span>
                    {canManage && onDeleteManualHalfDay && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => setEntryToDelete(entry)}
                        aria-label={`Eliminar media jornada del ${formatDateDDMMYYYY(entry.date)}`}
                        title="Eliminar media jornada manual"
                        className="min-w-9 min-h-9 inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:text-rose-700 hover:border-rose-200 hover:bg-rose-50 transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {entryToDelete && (
        <ConfirmationModal
          isOpen={Boolean(entryToDelete)}
          title="¿Eliminar media jornada manual?"
          message={`El ${formatDateDDMMYYYY(entryToDelete.date)} (${entryToDelete.name}) volverá a operar en horario normal y se levantará el bloqueo desde las ${HALF_DAY_CUTOFF_TIME}.`}
          variant="warning"
          confirmLabel="Eliminar fecha"
          onConfirm={handleConfirmDelete}
          onCancel={() => setEntryToDelete(null)}
        />
      )}
    </div>
  );
};
