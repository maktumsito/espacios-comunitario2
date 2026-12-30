// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useReservationModals } from '../../hooks/useReservationModals';
import { HalfDayOverrideKeyModal } from '../HalfDayOverrideKeyModal';
import { ReservationModal } from '../ReservationModal';
import { DailyUsageView } from '../DailyUsageView';
import { setManualHalfDays } from '../../utils/holidayUtils';
import type { SpaceInfo } from '../../types';

const TEST_SPACES: SpaceInfo[] = [
  {
    id: 'space-auditorio',
    name: 'AUDITORIO',
    capacity: 100,
    category: 'Eventos',
    iconName: 'Building2',
    color: '#2563eb',
    description: 'Auditorio principal',
    activo: true,
  },
];

function HalfDayGateHarness({
  targetDate,
  targetStart,
  targetEnd,
  mountFullReservationForm = false,
}: {
  targetDate: string;
  targetStart: string;
  targetEnd: string;
  mountFullReservationForm?: boolean;
}) {
  const {
    isReservationModalOpen,
    pendingHalfDayGate,
    closeHalfDayGate,
    confirmHalfDayGate,
    prefillDate,
    prefillSpace,
    prefillStartTime,
    prefillEndTime,
    prefillHolidayOverrideKey,
    openCreateModal,
    closeReservationModal,
  } = useReservationModals();

  return (
    <div>
      <button
        type="button"
        onClick={() =>
          openCreateModal({
            date: targetDate,
            space: 'AUDITORIO',
            startTime: targetStart,
            endTime: targetEnd,
          })
        }
      >
        Intentar reservar horario
      </button>

      {pendingHalfDayGate && (
        <HalfDayOverrideKeyModal
          isOpen={Boolean(pendingHalfDayGate)}
          halfDay={pendingHalfDayGate.halfDay}
          dateStr={pendingHalfDayGate.context.date || ''}
          spaceName={pendingHalfDayGate.context.space}
          startTime={pendingHalfDayGate.context.startTime}
          endTime={pendingHalfDayGate.context.endTime}
          onClose={closeHalfDayGate}
          onAuthorized={confirmHalfDayGate}
        />
      )}

      {isReservationModalOpen &&
        (mountFullReservationForm ? (
          <ReservationModal
            isOpen={isReservationModalOpen}
            onClose={closeReservationModal}
            onSave={vi.fn()}
            allReservations={[]}
            availableSpaces={TEST_SPACES}
            initialDate={prefillDate}
            initialSpace={prefillSpace}
            initialStartTime={prefillStartTime}
            initialEndTime={prefillEndTime}
            initialHolidayOverrideKey={prefillHolidayOverrideKey}
          />
        ) : (
          <div data-testid="reservation-form-loaded">
            <span data-testid="form-date">{prefillDate}</span>
            <span data-testid="form-space">{prefillSpace}</span>
            <span data-testid="form-time">
              {prefillStartTime}-{prefillEndTime}
            </span>
            <span data-testid="form-key">{prefillHolidayOverrideKey}</span>
          </div>
        ))}
    </div>
  );
}

describe('Half-day over-cutoff pre-form CCD key gate', () => {
  beforeEach(() => {
    setManualHalfDays([]);
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    setManualHalfDays([]);
  });

  it('asks for the CCD key first and keeps the form closed until the valid key is entered', () => {
    render(
      <HalfDayGateHarness
        targetDate="2026-12-24"
        targetStart="14:00"
        targetEnd="15:00"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Intentar reservar horario' }));

    // Reservation form must NOT be loaded yet
    expect(screen.queryByTestId('reservation-form-loaded')).toBeNull();
    expect(screen.getByText('Horario bloqueado por media jornada')).toBeTruthy();

    const keyInput = screen.getByLabelText(/Clave de autorización especial/i);
    const submitBtn = screen.getByRole('button', { name: /Verificar y abrir formulario/i });

    // Empty submission shows alert and keeps form unloaded
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert').textContent).toMatch(/Ingresa la clave especial CCD/i);
    expect(screen.queryByTestId('reservation-form-loaded')).toBeNull();

    // Incorrect key shows error alert and keeps form unloaded
    fireEvent.change(keyInput, { target: { value: 'INCORRECTA' } });
    fireEvent.click(submitBtn);
    expect(screen.getByRole('alert').textContent).toMatch(/Clave incorrecta/i);
    expect(screen.queryByTestId('reservation-form-loaded')).toBeNull();

    // Valid key closes the gate and loads the form with the pre-verified key
    fireEvent.change(keyInput, { target: { value: 'ccd' } });
    fireEvent.click(submitBtn);

    expect(screen.queryByText('Horario bloqueado por media jornada')).toBeNull();
    expect(screen.getByTestId('reservation-form-loaded')).toBeTruthy();
    expect(screen.getByTestId('form-date').textContent).toBe('2026-12-24');
    expect(screen.getByTestId('form-space').textContent).toBe('AUDITORIO');
    expect(screen.getByTestId('form-time').textContent).toBe('14:00-15:00');
    expect(screen.getByTestId('form-key').textContent).toBe('ccd');
  });

  it('does not load the reservation form when the user cancels the key prompt', () => {
    render(
      <HalfDayGateHarness
        targetDate="2026-12-24"
        targetStart="13:00"
        targetEnd="14:00"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Intentar reservar horario' }));
    expect(screen.getByText('Horario bloqueado por media jornada')).toBeTruthy();
    expect(screen.queryByTestId('reservation-form-loaded')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByText('Horario bloqueado por media jornada')).toBeNull();
    expect(screen.queryByTestId('reservation-form-loaded')).toBeNull();
  });

  it('opens the form directly for morning slots ending at or before 13:30 on a half-day', () => {
    render(
      <HalfDayGateHarness
        targetDate="2026-12-24"
        targetStart="09:00"
        targetEnd="13:30"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Intentar reservar horario' }));

    expect(screen.queryByText('Horario bloqueado por media jornada')).toBeNull();
    expect(screen.getByTestId('reservation-form-loaded')).toBeTruthy();
    expect(screen.getByTestId('form-time').textContent).toBe('09:00-13:30');
    expect(screen.getByTestId('form-key').textContent).toBe('');
  });

  it('enforces the pre-form key gate for manually configured half-days too', () => {
    setManualHalfDays([
      { id: 'm-1', date: '2026-06-12', name: 'Jornada Administrativa Interna' },
    ]);

    render(
      <HalfDayGateHarness
        targetDate="2026-06-12"
        targetStart="15:00"
        targetEnd="16:00"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Intentar reservar horario' }));
    expect(screen.getByText('Horario bloqueado por media jornada')).toBeTruthy();
    expect(screen.getByText(/Jornada Administrativa Interna/i)).toBeTruthy();
    expect(screen.queryByTestId('reservation-form-loaded')).toBeNull();
  });

  it('hydrates ReservationModal with the validated CCD key so Step 2 shows Autorizado (CCD) immediately', () => {
    render(
      <HalfDayGateHarness
        targetDate="2026-12-24"
        targetStart="14:00"
        targetEnd="15:00"
        mountFullReservationForm
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Intentar reservar horario' }));
    fireEvent.change(screen.getByLabelText(/Clave de autorización especial/i), {
      target: { value: 'CCD' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Verificar y abrir formulario/i }));

    // ReservationModal should now be mounted; expand full form view to inspect Step 2
    fireEvent.click(screen.getByRole('button', { name: 'Ver formulario completo' }));

    expect(screen.getByText('Autorizado (CCD)')).toBeTruthy();
    const step2KeyInput = document.getElementById('input-reserva-clave-ccd') as HTMLInputElement | null;
    expect(step2KeyInput).not.toBeNull();
    expect(step2KeyInput?.value).toBe('CCD');
  });

  it('labels blocked afternoon slots in DailyUsageView as requiring clave CCD', () => {
    const onSlotClick = vi.fn();
    render(
      <DailyUsageView
        reservations={[]}
        spaces={TEST_SPACES}
        selectedDate={new Date(2026, 11, 24)}
        conflictReservationIds={new Set()}
        onSelectReservation={vi.fn()}
        onNewReservationWithSlot={onSlotClick}
      />
    );

    const morningSlot = screen.getByRole('button', { name: 'Reservar AUDITORIO a las 10:00' });
    const afternoonSlot = screen.getByRole('button', {
      name: /Horario bloqueado por media jornada en AUDITORIO a las 14:00 \(requiere clave CCD\)/i,
    });

    expect(morningSlot).toBeTruthy();
    expect(afternoonSlot).toBeTruthy();

    fireEvent.click(afternoonSlot);
    expect(onSlotClick).toHaveBeenCalledWith('AUDITORIO', '2026-12-24', '14:00', '15:00');
  });
});
