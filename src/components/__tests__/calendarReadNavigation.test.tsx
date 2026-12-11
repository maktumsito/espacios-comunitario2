// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { CalendarView } from '../CalendarView';
import { MobileAgendaView } from '../MobileAgendaView';
import type { Reservation, SpaceBlock, SpaceInfo } from '../../types';
import * as holidayUtils from '../../utils/holidayUtils';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('offers exact free intervals using unfiltered reservations and hides them before confirmation', () => {
  const room: SpaceInfo = { id: 'AUDITORIO', name: 'AUDITORIO', category: 'General', iconName: 'Layers', color: '#0284c7', description: '' };
  const occupied: Reservation = { id: 'occupied', fecha: '2026-10-06', horaInicio: '10:00', horaFin: '11:00', espacio: room.name, descripcion: 'Oculta por filtro', responsable: 'Equipo', tipoActividad: 'Taller', actividadRecurrente: 'No' };
  const reserve = vi.fn();
  const props = { reservations: [], allReservations: [occupied], spaces: [room], selectedDate: new Date(2026, 9, 6), onSelectReservation: vi.fn(), onNewReservationForDate: reserve };
  const { rerender } = render(<CalendarView {...props} />);
  const afternoon = screen.getByRole('button', { name: /AUDITORIO · 11:00–.* · Reservar/i });
  fireEvent.click(afternoon);
  expect(reserve).toHaveBeenCalledWith('2026-10-06', room.name, '11:00', expect.any(String));
  expect(screen.queryByRole('button', { name: /AUDITORIO · 10:00–/i })).toBeNull();
  rerender(<CalendarView {...props} agendaReadState="updating" />);
  expect(screen.queryByRole('button', { name: /AUDITORIO · .* · Reservar/i })).toBeNull();
});
it('reports month navigation to the subscription owner and preserves historical loading for editors', () => {
  const onMonth = vi.fn(), onHistory = vi.fn().mockResolvedValue([]);
  render(<CalendarView reservations={[]} selectedDate={new Date(2025, 9, 7)}
    onVisibleMonthChange={onMonth} onLoadHistoricalMonth={onHistory}
    onSelectReservation={vi.fn()} onNewReservationForDate={vi.fn()} />);
  expect(onHistory).toHaveBeenCalledWith(2025, 10);
  fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }));
  expect(onMonth.mock.calls.at(-1)?.[0].getMonth()).toBe(10);
  expect(onHistory).toHaveBeenCalledWith(2025, 11);
  fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }));
  expect(onMonth.mock.calls.at(-1)?.[0].getMonth()).toBe(9);
  fireEvent.click(screen.getByRole('button', { name: 'Ir a la fecha de hoy' }));
  expect(onMonth.mock.calls.at(-1)?.[0].getFullYear()).toBe(new Date().getFullYear());
});


it('shares the selected day with other agenda presentations without navigating away', () => {
  const selected = vi.fn(), navigate = vi.fn();
  render(<CalendarView reservations={[]} selectedDate={new Date(2026, 9, 17)}
    onSelectedDateChange={selected} onNavigateToDay={navigate}
    onSelectReservation={vi.fn()} onNewReservationForDate={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /^Día 19 octubre 2026:/ }));
  expect(selected.mock.calls[0][0]).toEqual(new Date(2026, 9, 19));
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Día 19 octubre 2026: 0 actividades' }).getAttribute('aria-pressed')).toBe('true');
});

it('reuses the loaded month when selection changes and includes both edges of a maintenance block', () => {
  const holidayLookup = vi.spyOn(holidayUtils, 'getChileanHolidayInfo');
  const onHistory = vi.fn().mockResolvedValue([]);
  const reservations: Reservation[] = [];
  const onSelectReservation = vi.fn();
  const onNewReservationForDate = vi.fn();
  const block: SpaceBlock = {
    id: 'maintenance',
    espacio: 'AUDITORIO',
    fechaInicio: '2025-09-30',
    fechaFin: '2025-11-01',
    todoElDia: true,
    motivo: 'Mantención',
    descripcion: '',
    activo: true,
    createdAt: '2025-09-01T00:00:00Z',
  };
  const blockTitle = 'Bloqueado por Mantención: AUDITORIO (Todo el día)';

  function ControlledCalendar({ blocks }: { blocks: SpaceBlock[] }) {
    const [date, setDate] = useState(() => new Date(2025, 9, 10));
    return <CalendarView reservations={reservations} selectedDate={date} spaceBlocks={blocks}
      onSelectedDateChange={setDate} onVisibleMonthChange={setDate} onLoadHistoricalMonth={onHistory}
      onSelectReservation={onSelectReservation} onNewReservationForDate={onNewReservationForDate} />;
  }

  const { rerender } = render(<ControlledCalendar blocks={[block]} />);
  expect(holidayLookup).toHaveBeenCalledWith('2025-10-05');
  holidayLookup.mockClear();

  fireEvent.click(screen.getByRole('button', { name: /^Día 11 octubre 2025:/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Día 13 octubre 2025:/ }));

  expect(holidayLookup).not.toHaveBeenCalledWith('2025-10-05');
  expect(onHistory).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: /^Día 10 octubre 2025:/ }).getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByRole('button', { name: /^Día 13 octubre 2025:/ }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText(/Programación del lunes, 13 de octubre 2025/i)).toBeTruthy();

  const blockedDates = screen.getAllByTitle(blockTitle).map(element =>
    element.closest('[role="gridcell"]')?.getAttribute('data-calendar-date')
  );
  expect(blockedDates).toHaveLength(33);
  expect(blockedDates[0]).toBe('2025-09-30');
  expect(blockedDates.at(-1)).toBe('2025-11-01');

  rerender(<ControlledCalendar blocks={[{ ...block, activo: false }]} />);
  expect(screen.queryAllByTitle(blockTitle)).toHaveLength(0);

  fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }));
  expect(screen.getByRole('button', { name: /^Día 13 noviembre 2025:/ }).getAttribute('aria-pressed')).toBe('true');
  expect(onHistory).toHaveBeenLastCalledWith(2025, 11);
});

it('keeps MobileAgendaView cached agenda visible during revalidation while guarding unconfirmed free-slot booking', () => {
  const room: SpaceInfo = { id: 'AUDITORIO', name: 'AUDITORIO', category: 'General', iconName: 'Layers', color: '#0284c7', description: '' };
  const cachedRes: Reservation = {
    id: 'cached-1',
    fecha: '2026-10-06',
    horaInicio: '10:00',
    horaFin: '11:00',
    espacio: room.name,
    descripcion: 'Taller en caché',
    responsable: 'Equipo',
    tipoActividad: 'Taller',
    actividadRecurrente: 'No',
    estado: 'activa',
  };
  const onNewMobile = vi.fn();
  const { rerender: rerenderMobile } = render(
    <MobileAgendaView
      reservations={[cachedRes]}
      spaces={[room]}
      selectedDate={new Date(2026, 9, 6)}
      onDateChange={vi.fn()}
      onSelectReservation={vi.fn()}
      onEditReservation={vi.fn()}
      onNewReservationForDate={onNewMobile}
      currentUser={{ username: 'admin', name: 'Admin', role: 'Administrador', initials: 'A', avatarColor: 'blue', canCreateReservations: true, canEditReservations: true }}
      agendaReadState="updating"
      isRevalidating
    />
  );

  expect(screen.getByText(/Taller en Caché/i)).toBeTruthy();
  expect(screen.getByRole('status').textContent).toMatch(/Actualizando reservas/i);
  fireEvent.click(screen.getByRole('tab', { name: /Salas libres/i }));
  expect(screen.getByText(/Confirmando disponibilidad en vivo/i)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /11:00–/ })).toBeNull();

  rerenderMobile(
    <MobileAgendaView
      reservations={[cachedRes]}
      spaces={[room]}
      selectedDate={new Date(2026, 9, 6)}
      onDateChange={vi.fn()}
      onSelectReservation={vi.fn()}
      onEditReservation={vi.fn()}
      onNewReservationForDate={onNewMobile}
      currentUser={{ username: 'admin', name: 'Admin', role: 'Administrador', initials: 'A', avatarColor: 'blue', canCreateReservations: true, canEditReservations: true }}
      agendaReadState="confirmed"
      isRevalidating={false}
    />
  );

  const freeSlotBtn = screen.getByRole('button', { name: /11:00–/ });
  fireEvent.click(freeSlotBtn);
  expect(onNewMobile).toHaveBeenCalledWith('2026-10-06', room.name, '11:00', expect.any(String));
});
