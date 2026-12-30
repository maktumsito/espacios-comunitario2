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
  canApprove = false,
}: {
  targetDate: string;
  targetStart: string;
  targetEnd: string;
  mountFullReservationForm?: boolean;
  canApprove?: boolean;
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
    prefillHolidayApprovalRequested,
    openCreateModal,
    closeReservationModal,
  } = useReservationModals(canApprove);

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
          canApprove={canApprove}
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
            initialHolidayApprovalRequested={prefillHolidayApprovalRequested}
          />
        ) : (
          <div data-testid="reservation-form-loaded">
            <span data-testid="form-date">{prefillDate}</span>
            <span data-testid="form-space">{prefillSpace}</span>
            <span data-testid="form-time">
              {prefillStartTime}-{prefillEndTime}
            </span>
            <span data-testid="form-key">{String(prefillHolidayApprovalRequested)}</span>
          </div>
        ))}
    </div>
  );
}

describe('Half-day over-cutoff pre-form approval gate', () => {
  beforeEach(() => {
    setManualHalfDays([]);
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    setManualHalfDays([]);
  });

  it('keeps the reservation form closed for a user without approval permissions', () => {
    render(<HalfDayGateHarness targetDate="2026-12-24" targetStart="14:00" targetEnd="15:00" />);
    fireEvent.click(screen.getByRole('button', { name: 'Intentar reservar horario' }));
    expect(screen.getByText(/solicita a un administrador/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Autorizar y abrir formulario' })).toBeNull();
    expect(screen.queryByTestId('reservation-form-loaded')).toBeNull();
  });

  it('opens the requested time for a manager and carries explicit approval', () => {
    render(<HalfDayGateHarness canApprove targetDate="2026-12-24" targetStart="14:00" targetEnd="15:00" />);
    fireEvent.click(screen.getByRole('button', { name: 'Intentar reservar horario' }));
    fireEvent.click(screen.getByRole('button', { name: 'Autorizar y abrir formulario' }));
    expect(screen.getByTestId('form-time').textContent).toBe('14:00-15:00');
    expect(screen.getByTestId('form-key').textContent).toBe('true');
  });

  it('opens a time before the cutoff without requesting approval', () => {
    render(<HalfDayGateHarness targetDate="2026-12-24" targetStart="10:00" targetEnd="11:00" />);
    fireEvent.click(screen.getByRole('button', { name: 'Intentar reservar horario' }));
    expect(screen.getByTestId('form-key').textContent).toBe('false');
  });

  it('labels blocked afternoon slots in DailyUsageView as requiring approval', () => {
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
      name: /Horario bloqueado por media jornada en AUDITORIO a las 14:00 \(requiere autorización\)/i,
    });

    expect(morningSlot).toBeTruthy();
    expect(afternoonSlot).toBeTruthy();

    fireEvent.click(afternoonSlot);
    expect(onSlotClick).toHaveBeenCalledWith('AUDITORIO', '2026-12-24', '14:00', '15:00');
  });
});
