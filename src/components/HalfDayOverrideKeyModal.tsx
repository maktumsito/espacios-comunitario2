import { Clock } from 'lucide-react';
import { BaseModal } from './common/BaseModal';
import { Button } from './ui/button';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import type { ChileanHalfDay } from '../utils/holidayUtils';

interface HalfDayOverrideKeyModalProps {
  isOpen: boolean;
  halfDay: ChileanHalfDay | null;
  dateStr: string;
  spaceName?: string;
  startTime?: string;
  endTime?: string;
  canApprove: boolean;
  onClose: () => void;
  onAuthorized: () => void;
}

export function HalfDayOverrideKeyModal({
  isOpen, halfDay, dateStr, spaceName, startTime, endTime, canApprove, onClose, onAuthorized,
}: HalfDayOverrideKeyModalProps) {
  if (!isOpen || !halfDay) return null;
  return (
    <BaseModal isOpen={isOpen} onClose={onClose} title="Horario bloqueado por media jornada" maxWidth="md" layer="nested">
      <div className="space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-950">
          <p className="flex items-center gap-2">
            <Clock className="size-4 shrink-0" aria-hidden="true" />
            {halfDay.name} · cierre desde las {halfDay.cutoffTime}
          </p>
          <p className="mt-2">
            {[dateStr && formatDateDDMMYYYY(dateStr), spaceName, startTime && endTime && `${startTime}–${endTime}`]
              .filter(Boolean).join(' · ')}
          </p>
        </div>
        <p className="text-sm">
          {canApprove
            ? 'Confirma la excepción para este horario. El servidor comprobará tus permisos al guardar.'
            : 'Solicita a un administrador o coordinador que registre la excepción, o selecciona un horario anterior al cierre.'}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>Volver</Button>
          {canApprove && <Button type="button" onClick={onAuthorized}>Autorizar y abrir formulario</Button>}
        </div>
      </div>
    </BaseModal>
  );
}
