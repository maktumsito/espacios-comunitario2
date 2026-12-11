// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DailyUsageView } from '../DailyUsageView';
import { ReservationDetailModal } from '../ReservationDetailModal';
import { ReservationVisualsProvider, useReservationVisuals } from '../../contexts/ReservationVisualsContext';
import { SPACES_LIST } from '../../data/spacesData';
import { buildReservationDateIndex } from '../../utils/reservationIndex';
import type { Reservation } from '../../types';

vi.mock('../../hooks/useTimelineViewport', () => ({
  useTimelineViewport: () => ({ start: 0, end: 2000 }),
  intersectsViewport: (top: number, height: number, start: number, end: number) => top < end && top + height > start,
}));

afterEach(cleanup);

const spaces = ['SALA 2', 'SALA 3'].map((name) => SPACES_LIST.find((s) => s.name === name)!);

const sampleReservations: Reservation[] = [
  {
    id: 'r-day1',
    fecha: '2026-10-15',
    espacio: 'SALA 2',
    horaInicio: '10:00',
    horaFin: '12:00',
    responsable: 'Equipo A',
    tipoActividad: 'Taller',
    descripcion: 'Actividad Día 1',
    actividadRecurrente: 'No',
  },
  {
    id: 'r-overnight',
    fecha: '2026-10-15',
    espacio: 'SALA 3',
    horaInicio: '22:00',
    horaFin: '02:00',
    terminaDiaSiguiente: true,
    responsable: 'Equipo Nocturno',
    tipoActividad: 'Evento',
    descripcion: 'Actividad Nocturna',
    actividadRecurrente: 'No',
  },
  {
    id: 'r-day2',
    fecha: '2026-10-16',
    espacio: 'SALA 2 / SALA 3',
    horaInicio: '14:00',
    horaFin: '16:00',
    responsable: 'Equipo B',
    tipoActividad: 'Taller',
    descripcion: 'Actividad Día 2',
    actividadRecurrente: 'No',
  },
];

it('navigates across days smoothly, preserves scrollTop between days, and recenters on Hoy', () => {
  const onDateChange = vi.fn();
  const dateIndex = buildReservationDateIndex(sampleReservations);

  const { container } = render(
    <DailyUsageView
      reservations={sampleReservations}
      reservationDateIndex={dateIndex}
      spaces={spaces}
      initialDate={new Date(2026, 9, 15, 12, 0, 0)}
      onDateChange={onDateChange}
      conflictReservationIds={new Set()}
      onSelectReservation={vi.fn()}
      onNewReservationWithSlot={vi.fn()}
    />
  );

  expect(container.querySelectorAll('[data-reservation-id="r-day1"]')).toHaveLength(1);

  const scrollContainer = container.querySelector('.overflow-x-auto.overflow-y-auto') as HTMLDivElement;
  expect(scrollContainer).toBeTruthy();

  // Simulate user scrolling to a custom vertical position
  scrollContainer.scrollTop = 420;

  // Navigate to next day
  fireEvent.click(screen.getByRole('button', { name: 'Ir al día siguiente' }));
  expect(onDateChange).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[data-calendar-surface="daily"]')?.getAttribute('data-calendar-date')).toBe('2026-10-16');
  expect(scrollContainer.scrollTop).toBe(420);

  // Day 2 should render compound booking in both constituent rooms + overnight continuation
  expect(container.querySelectorAll('[data-reservation-id="r-day2"]')).toHaveLength(2);
  expect(container.querySelectorAll('[data-reservation-id="r-overnight"]')).toHaveLength(1);

  // Navigate back to previous day
  fireEvent.click(screen.getByRole('button', { name: 'Ir al día anterior' }));
  expect(container.querySelector('[data-calendar-surface="daily"]')?.getAttribute('data-calendar-date')).toBe('2026-10-15');
  expect(scrollContainer.scrollTop).toBe(420);

  // Clicking "Hoy" triggers recentering when applicable
  fireEvent.click(screen.getByRole('button', { name: 'Ir a la fecha de hoy' }));
  expect(onDateChange).toHaveBeenCalledTimes(3);
});

it('shows immediate pending visual feedback on ReservationDetailModal cancel/replacement toggles and rolls back cleanly on failure', async () => {
  let rejectCancel!: (err: Error) => void;
  const onUpdateReservation = vi.fn(
    () => new Promise<boolean>((_resolve, reject) => { rejectCancel = reject; })
  );
  let rejectReplace!: (err: Error) => void;
  const onSetReplacementActive = vi.fn(
    () => new Promise<void>((_resolve, reject) => { rejectReplace = reject; })
  );

  const user = {
    username: 'admin',
    name: 'Admin',
    role: 'Administrador' as const,
    initials: 'A',
    avatarColor: 'blue',
    canCreateReservations: true,
    canEditReservations: true,
  };
  const activeRes: Reservation = {
    id: 'detail-res-1',
    fecha: '2026-10-15',
    horaInicio: '10:00',
    horaFin: '11:00',
    espacio: 'SALA 2',
    responsable: 'Vecino Demo',
    tipoActividad: 'Taller',
    descripcion: 'Taller Demo',
    actividadRecurrente: 'No',
    estado: 'activa',
  };

  const onClose = vi.fn();
  const { rerender } = render(
    <ReservationDetailModal
      isOpen
      reservation={activeRes}
      onClose={onClose}
      onEdit={vi.fn()}
      onUpdateReservation={onUpdateReservation}
      currentUser={user}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: /Cancelar reserva/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar esta reserva' }));

  expect(screen.getAllByText(/Cancelando…/i).length).toBeGreaterThanOrEqual(1);
  rejectCancel(new Error('Fallo de red'));

  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toMatch(/Fallo de red/);
  });
  expect(screen.getByRole('button', { name: /Cancelar reserva/i })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();

  const linkedOriginal: Reservation = {
    ...activeRes,
    id: 'orig-1',
    estado: 'cancelada',
    reemplazadaPorReservaId: 'rep-1',
    motivoReemplazo: 'Feria',
  };
  const linkedReplacement: Reservation = {
    ...activeRes,
    id: 'rep-1',
    estado: 'activa',
    reemplazaReservaId: 'orig-1',
    motivoReemplazo: 'Feria',
  };

  rerender(
    <ReservationDetailModal
      isOpen
      reservation={linkedOriginal}
      allReservations={[linkedOriginal, linkedReplacement]}
      onClose={onClose}
      onEdit={vi.fn()}
      onSetReplacementActive={onSetReplacementActive}
      currentUser={user}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: 'Desactivar reemplazo' }));
  expect(screen.getByText('Guardando…')).toBeTruthy();
  expect(screen.getByText(/\(Guardando cambio…\)/)).toBeTruthy();

  rejectReplace(new Error('Sin permisos'));
  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toMatch(/Sin permisos/);
  });
  expect(screen.getByRole('button', { name: 'Desactivar reemplazo' })).toBeTruthy();
});

it('fast-paths ReservationVisualsProvider extraTypesKey when reservations reference is reused', () => {
  const seenRegistries: unknown[] = [];
  function Probe() {
    seenRegistries.push(useReservationVisuals());
    return null;
  }
  const emptyActivityTypes: never[] = [];
  const sharedReservations: readonly Reservation[] = sampleReservations;
  const { rerender } = render(
    <ReservationVisualsProvider activityTypes={emptyActivityTypes} reservations={sharedReservations}>
      <Probe />
    </ReservationVisualsProvider>
  );
  rerender(
    <ReservationVisualsProvider activityTypes={emptyActivityTypes} reservations={sharedReservations}>
      <Probe />
    </ReservationVisualsProvider>
  );
  expect(seenRegistries).toHaveLength(2);
  expect(seenRegistries[0]).toBe(seenRegistries[1]);
});

it('keeps DailyUsageView cached agenda visible during revalidation while guarding unconfirmed slot creation', () => {
  const onNewSlot = vi.fn();
  const { rerender } = render(
    <DailyUsageView
      reservations={sampleReservations}
      spaces={spaces}
      selectedDate={new Date(2026, 9, 15, 12, 0, 0)}
      onSelectReservation={vi.fn()}
      onNewReservationWithSlot={onNewSlot}
      agendaReadState="updating"
      isRevalidating
    />
  );

  expect(screen.getByText('Actividad Día 1')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toMatch(/Actualizando disponibilidad/i);
  fireEvent.click(screen.getByRole('button', { name: /Reservar SALA 2 a las 14:00/i }));
  expect(onNewSlot).not.toHaveBeenCalled();

  rerender(
    <DailyUsageView
      reservations={sampleReservations}
      spaces={spaces}
      selectedDate={new Date(2026, 9, 15, 12, 0, 0)}
      onSelectReservation={vi.fn()}
      onNewReservationWithSlot={onNewSlot}
      agendaReadState="confirmed"
      isRevalidating={false}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: /Reservar SALA 2 a las 14:00/i }));
  expect(onNewSlot).toHaveBeenCalledWith('SALA 2', '2026-10-15', '14:00', '15:00');
});
