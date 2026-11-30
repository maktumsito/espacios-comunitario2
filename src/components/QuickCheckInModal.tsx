import { getAttendanceStatus } from '../utils/reservationAttendance';
import React, { useEffect, useRef, useState } from 'react';
import { Calendar, CheckCircle2, Clock, Save } from 'lucide-react';
import { BaseModal } from './common/BaseModal';
import type { Reservation, CheckInRecord } from '../types';
import { canRecordAttendance } from '../utils/businessRulesEngine';
import type { AuthUser } from '../services/authService';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import { formatDisplayTitle } from '../utils/reservationVisuals';

interface QuickCheckInModalProps {
  isOpen: boolean;
  onClose: () => void;
  reservation: Reservation | null;
  currentUser?: AuthUser | null;
  onSaveCheckIn: (updatedReservation: Reservation) => Promise<boolean | void> | boolean | void;
}

const FORM_ID = 'quick-check-in-form';
const MAX_PARTICIPANTS = 10_000;
const STATUS_OPTIONS = [
  { value: 'Sí', label: 'Realizada', id: 'si' },
  { value: 'No', label: 'No asistió', id: 'no' },
  { value: 'Pendiente', label: 'Pendiente', id: 'pendiente' },
] as const;
const COMMON_OBSERVATIONS = [
  'Espacio entregado limpio y ordenado',
  'Actividad finalizó puntualmente',
  'No se presentó la organización',
  'Asistencia menor a la declarada',
  'Asistencia mayor a la declarada',
  'Equipamiento devuelto conforme',
];

export const QuickCheckInModal: React.FC<QuickCheckInModalProps> = ({
  isOpen,
  onClose,
  reservation,
  currentUser,
  onSaveCheckIn,
}) => {
  const [status, setStatus] = useState<CheckInRecord['estado']>('Pendiente');
  const [participants, setParticipants] = useState('');
  const [notes, setNotes] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [countError, setCountError] = useState(false);
  const [saveError, setSaveError] = useState('');
  const saving = useRef(false);
  const countInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!reservation || !isOpen) return;
    const record = reservation.checkInRegistro;
    setStatus(getAttendanceStatus(reservation));
    const initialParticipants = record?.participantesReales ?? reservation.cantidadParticipantes;
    setParticipants(initialParticipants == null ? '' : String(initialParticipants));
    setNotes(record?.notas || '');
    setSaveError('');
    setCountError(false);
  }, [reservation, isOpen]);

  if (!isOpen || !reservation) return null;

  const closeWhenIdle = () => {
    if (!saving.current) onClose();
  };
  const adjustParticipants = (delta: number) => {
    setParticipants(previous => String(Math.max(0, Math.min(MAX_PARTICIPANTS, (parseInt(previous, 10) || 0) + delta))));
    setCountError(false);
  };
  const addNote = (preset: string) => {
    setNotes(previous => {
      const existing = previous.trim();
      return existing ? existing + (/[.!?]$/.test(existing) ? ' ' : '. ') + preset : preset;
    });
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving.current) return;
    setSaveError('');
    const attendanceCheck = canRecordAttendance(reservation);
    if (!attendanceCheck.allowed) {
      setSaveError(attendanceCheck.reason || 'No se puede registrar asistencia en esta reserva.');
      return;
    }
    const actual = Number(participants);
    if (status === 'Sí' && (!participants.trim() || !Number.isInteger(actual) || actual < 0 || actual > MAX_PARTICIPANTS)) {
      setCountError(true);
      countInput.current?.focus();
      return;
    }

    saving.current = true;
    setIsSaving(true);
    try {
      const record: CheckInRecord = {
        registradoPor: currentUser?.name || currentUser?.username || 'Personal operativo',
        fechaHora: new Date().toISOString(),
        estado: status,
        ...(status === 'Pendiente' ? {} : { participantesReales: status === 'No' ? 0 : actual }),
        ...(notes.trim() ? { notas: notes.trim() } : {}),
      };
      const result = await onSaveCheckIn({ ...reservation, realizada: status, checkInRegistro: record });
      if (result === false) {
        setSaveError('No se pudo confirmar la asistencia. Tus datos siguen en el formulario. Vuelve a intentar.');
        return;
      }
      onClose();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'No se pudo guardar la asistencia. Vuelve a intentar.');
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  const prior = reservation.checkInRegistro;
  const forecast = reservation.cantidadParticipantes;
  const displayTitle = formatDisplayTitle(reservation.descripcion || reservation.tipoActividad);

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={closeWhenIdle}
      closeOnBackdrop={false}
      showCloseButton={!isSaving}
      maxWidth="lg"
      id="quick-check-in-modal"
      title="Registrar asistencia"
      icon={<CheckCircle2 aria-hidden="true" className="h-5 w-5 text-emerald-700" />}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={closeWhenIdle} disabled={isSaving}
            className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Cancelar
          </button>
          <button type="submit" form={FORM_ID} id="btn-save-checkin" disabled={isSaving}
            className="flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
            <Save aria-hidden="true" className="h-4 w-4" />
            {isSaving ? 'Guardando…' : 'Guardar asistencia'}
          </button>
        </div>
      }
    >
      <form id={FORM_ID} onSubmit={handleSubmit} noValidate className="space-y-4 text-sm" aria-busy={isSaving}>
        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <h3 className="break-words font-semibold text-slate-900">{displayTitle}</h3>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700">
            <span>{formatDisplayTitle(reservation.espacio)}</span>
            <span className="inline-flex items-center gap-1"><Calendar aria-hidden="true" className="h-4 w-4" />{formatDateDDMMYYYY(reservation.fecha)}</span>
            <span className="inline-flex items-center gap-1"><Clock aria-hidden="true" className="h-4 w-4" />{reservation.horaInicio} – {reservation.horaFin}</span>
          </p>
          {reservation.responsable && <p className="break-words text-slate-600">{formatDisplayTitle(reservation.responsable)}</p>}
        </div>

        <fieldset disabled={isSaving} className="space-y-4">
          <div>
            <p id="checkin-status-label" className="mb-2 font-semibold text-slate-900">Estado de la actividad</p>
            <div role="group" aria-labelledby="checkin-status-label" className="grid grid-cols-3 gap-2">
              {STATUS_OPTIONS.map(({ value, label, id }) => (
                <button key={value} id={'checkin-status-' + id} type="button"
                  aria-pressed={status === value}
                  onClick={() => { setStatus(value); setCountError(false); }}
                  className={`min-h-11 rounded-lg border px-1 py-2 text-sm font-semibold transition-colors ${status === value
                    ? 'border-blue-700 bg-blue-700 text-white'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {status === 'Sí' && (
            <div className="space-y-2">
              <label htmlFor="checkin-participants" className="block font-semibold">Asistentes reales</label>
              {forecast != null && <p id="checkin-forecast" className="text-slate-600">Participantes previstos: {forecast}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <input id="checkin-participants" ref={countInput} type="number" inputMode="numeric" min={0} max={MAX_PARTICIPANTS} step={1}
                  value={participants} onChange={event => { setParticipants(event.target.value); setCountError(false); }}
                  aria-invalid={countError} aria-describedby={[forecast != null && 'checkin-forecast', countError && 'checkin-count-error'].filter(Boolean).join(' ') || undefined}
                  className="min-h-11 w-24 rounded-lg border border-slate-400 px-2 text-base text-slate-900" />
                {[-5, -1, 1, 5].map(delta => (
                  <button key={delta} type="button" onClick={() => adjustParticipants(delta)}
                    aria-label={delta > 0 ? 'Sumar ' + delta : 'Restar ' + Math.abs(delta)}
                    className="min-h-11 min-w-11 rounded-lg border border-slate-300 px-2 font-semibold hover:bg-slate-50">
                    {delta > 0 ? '+' + delta : delta}
                  </button>
                ))}
              </div>
              {countError && <p id="checkin-count-error" role="alert" className="text-rose-800">Ingresa un número entero entre 0 y 10.000.</p>}
            </div>
          )}
          {status === 'No' && <p className="text-slate-700">Se registrarán 0 asistentes.</p>}

          <div className="space-y-2">
            <label htmlFor="checkin-notes" className="block font-semibold">Observaciones <span className="font-normal text-slate-600">(opcional)</span></label>
            <textarea id="checkin-notes" rows={3} value={notes} onChange={event => setNotes(event.target.value)}
              className="w-full rounded-lg border border-slate-400 px-3 py-2 text-base text-slate-900" />
            <details className="rounded-lg border border-slate-200 px-3">
              <summary className="min-h-11 cursor-pointer content-center py-2 font-semibold text-blue-800">Sugerencias de observaciones</summary>
              <div className="flex flex-wrap gap-2 pb-3">
                {COMMON_OBSERVATIONS.map(preset => (
                  <button key={preset} type="button" disabled={notes.includes(preset)} onClick={() => addNote(preset)}
                    className="min-h-11 rounded-lg bg-slate-100 px-3 text-left text-sm text-slate-800 hover:bg-blue-50 disabled:opacity-50">
                    + {preset}
                  </button>
                ))}
              </div>
            </details>
          </div>
        </fieldset>

        {prior && (
          <details className="break-words rounded-lg border border-slate-200 bg-slate-50 px-3 text-slate-700">
            <summary className="min-h-11 cursor-pointer content-center py-2 font-semibold">Ver último registro</summary>
            <div className="space-y-1 pb-3">
              <p>{prior.registradoPor} · {new Date(prior.fechaHora).toLocaleString('es-CL', { timeZone: 'America/Santiago' })}</p>
              <p>{STATUS_OPTIONS.find(option => option.value === prior.estado)?.label}
                {prior.participantesReales != null && (' · ' + prior.participantesReales + ' asistentes')}
              </p>
              {prior.notas && <p>{prior.notas}</p>}
            </div>
          </details>
        )}
        {isSaving && <p role="status" className="text-slate-700">Confirmando asistencia…</p>}
        {saveError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-950">{saveError}</p>}
      </form>
    </BaseModal>
  );
};
