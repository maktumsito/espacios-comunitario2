import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Clock, Eye, EyeOff, KeyRound, Lock, X } from 'lucide-react';
import { BaseModal } from './common/BaseModal';
import { Button } from './ui/button';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import { verifyHolidayOverrideKey, type ChileanHalfDay } from '../utils/holidayUtils';

export interface HalfDayOverrideKeyModalProps {
  isOpen: boolean;
  halfDay: ChileanHalfDay | null;
  dateStr: string;
  spaceName?: string;
  startTime?: string;
  endTime?: string;
  onClose: () => void;
  onAuthorized: (validatedKey: string) => void;
}

export const HalfDayOverrideKeyModal: React.FC<HalfDayOverrideKeyModalProps> = ({
  isOpen,
  halfDay,
  dateStr,
  spaceName,
  startTime,
  endTime,
  onClose,
  onAuthorized,
}) => {
  const [inputKey, setInputKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setInputKey('');
      setShowKey(false);
      setErrorMessage(null);
      return;
    }
    setInputKey('');
    setShowKey(false);
    setErrorMessage(null);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, dateStr, startTime, endTime, spaceName]);

  if (!isOpen || !halfDay) return null;

  const formattedDate = dateStr ? formatDateDDMMYYYY(dateStr) : '';
  const scheduleLabel = startTime && endTime ? `${startTime} – ${endTime}` : startTime || '';

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleaned = inputKey.trim();
    if (!cleaned) {
      setErrorMessage('Ingresa la clave especial CCD para habilitar el formulario en este horario.');
      inputRef.current?.focus();
      return;
    }
    if (!verifyHolidayOverrideKey(cleaned)) {
      setErrorMessage('Clave incorrecta. Verifica la clave especial CCD e inténtalo nuevamente.');
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }
    setErrorMessage(null);
    onAuthorized(cleaned);
  };

  const headerElement = (
    <div className="bg-gradient-to-r from-amber-900 via-amber-800 to-slate-900 p-5 text-white flex items-center justify-between shrink-0">
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-10 h-10 rounded-xl bg-amber-500/25 border border-amber-300/35 flex items-center justify-center text-amber-100 shrink-0">
          <Lock className="w-5 h-5" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h3 className="font-bold text-base text-white leading-snug">
            Horario bloqueado por media jornada
          </h3>
          <p className="text-xs text-amber-100/90 truncate">
            {halfDay.name} · cierre desde las{' '}
            <span className="font-mono tabular-nums font-bold">{halfDay.cutoffTime}</span>
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="min-h-[44px] min-w-[44px] p-2 rounded-lg text-amber-100/80 hover:text-white hover:bg-white/10 transition cursor-pointer flex items-center justify-center shrink-0"
        aria-label="Cerrar autorización de media jornada"
      >
        <X className="w-5 h-5" />
      </button>
    </div>
  );

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="md"
      layer="nested"
      customHeader={headerElement}
      containerClassName="overflow-hidden text-slate-800"
      bodyClassName="p-6 sm:p-7"
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="rounded-xl border border-amber-200 bg-amber-50/90 p-3.5 text-xs text-amber-950 space-y-2">
          <div className="flex items-start gap-2.5">
            <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">
              Este horario excede el cierre de media jornada (
              <strong className="font-mono tabular-nums">{halfDay.cutoffTime}</strong>). Ingresa
              primero la clave especial <strong>CCD</strong>; si es válida, se abrirá el formulario
              de reserva ya autorizado.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 border-t border-amber-200/80 text-[11px] font-medium text-amber-900">
            {formattedDate && (
              <span>
                Fecha: <strong className="font-mono tabular-nums">{formattedDate}</strong>
              </span>
            )}
            {scheduleLabel && (
              <span>
                Horario: <strong className="font-mono tabular-nums">{scheduleLabel}</strong>
              </span>
            )}
            {spaceName && (
              <span>
                Espacio: <strong>{spaceName}</strong>
              </span>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="input-halfday-gate-key"
            className="flex items-center gap-1.5 text-xs font-semibold text-slate-700"
          >
            <KeyRound className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
            <span>Clave de autorización especial (CCD)</span>
          </label>
          <div className="relative">
            <input
              ref={inputRef}
              id="input-halfday-gate-key"
              type={showKey ? 'text' : 'password'}
              value={inputKey}
              onChange={(event) => {
                setInputKey(event.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              placeholder="Ingresa la clave CCD"
              autoComplete="off"
              aria-invalid={Boolean(errorMessage)}
              aria-describedby={errorMessage ? 'halfday-gate-error' : undefined}
              className={`w-full min-h-11 rounded-xl border bg-white pl-3.5 pr-11 py-2 text-sm font-mono font-bold tracking-wider text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-400 focus:outline-none focus:ring-2 transition ${
                errorMessage
                  ? 'border-rose-400 focus:ring-rose-500/30 focus:border-rose-500'
                  : 'border-[var(--border-control)] focus:ring-amber-500/30 focus:border-amber-600'
              }`}
            />
            <button
              type="button"
              onClick={() => setShowKey((prev) => !prev)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-9 min-w-9 p-2 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition cursor-pointer flex items-center justify-center"
              aria-label={showKey ? 'Ocultar clave' : 'Mostrar clave'}
              tabIndex={-1}
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {errorMessage && (
          <div
            id="halfday-gate-error"
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs font-medium text-rose-800"
          >
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose} className="w-full sm:w-auto">
            Cancelar
          </Button>
          <Button
            type="submit"
            className="w-full sm:w-auto bg-amber-700 hover:bg-amber-800 text-white"
          >
            <KeyRound className="w-4 h-4" aria-hidden="true" />
            <span>Verificar y abrir formulario</span>
          </Button>
        </div>
      </form>
    </BaseModal>
  );
};
