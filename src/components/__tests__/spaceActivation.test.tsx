// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CalendarView } from '../CalendarView';
import { MobileAgendaView } from '../MobileAgendaView';
import { DailyUsageView } from '../DailyUsageView';
import { GlobalCommandPalette } from '../GlobalCommandPalette';
import { AnalyticsView } from '../AnalyticsView';
import { PrintScheduleModal } from '../PrintScheduleModal';
import { SpaceDashboard } from '../SpaceDashboard';
import { findAlternativeFreeSpaces } from '../../utils/conflictRecommender';
import type { Reservation, SpaceInfo } from '../../types';

vi.mock('../D3AnalyticsCharts', async importOriginal => ({
  ...await importOriginal<typeof import('../D3AnalyticsCharts')>(),
  D3SpaceBarChart: () => null,
  D3ActivityDonutChart: () => null,
}));

afterEach(cleanup);
beforeEach(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
const row: Reservation = { id: 'hidden-space-reservation', fecha: '2026-10-15', horaInicio: '10:00', horaFin: '11:00', espacio: 'SALA 2', descripcion: 'Taller de sala desactivada', responsable: 'Equipo comunitario', tipoActividad: 'TALLER CCD', actividadRecurrente: 'No' };
const room: SpaceInfo = { id: 'SALA 2', name: 'SALA 2', category: 'General', iconName: 'Layers', color: '#0284c7', description: '' };
const customActiveRoom: SpaceInfo = { id: 'AUDIO_VIDEO', name: 'SALA AUDIO / VIDEO', category: 'Especiales', iconName: 'Layers', color: '#7c3aed', description: '', activo: true };
const inactiveRoom: SpaceInfo = { id: 'BOX_1', name: 'BOX 1', category: 'Especiales', iconName: 'Layers', color: '#dc2626', description: '', activo: false };

it('hides inactive-space events in the monthly calendar and restores them without changing reservations', () => {
  const props = { reservations: [row], selectedDate: new Date(2026, 9, 15), onSelectReservation: vi.fn(), onNewReservationForDate: vi.fn() };
  const { rerender } = render(<CalendarView {...props} spaces={[{ ...room, activo: false }]} />);
  expect(screen.queryByRole('button', { name: /Actividad: Taller De Sala Desactivada/ })).toBeNull();
  rerender(<CalendarView {...props} spaces={[room]} />);
  expect(screen.getByRole('button', { name: /Actividad: Taller De Sala Desactivada/ })).toBeTruthy();
  expect(row.espacio).toBe('SALA 2');
});
it('hides inactive-space events and options in the mobile agenda', () => {
  const props = { reservations: [row], selectedDate: new Date(2026, 9, 15), onDateChange: vi.fn(), onSelectReservation: vi.fn(), onEditReservation: vi.fn() };
  const { rerender } = render(<MobileAgendaView {...props} spaces={[{ ...room, activo: false }]} />);
  expect(screen.queryByText('Taller De Sala Desactivada')).toBeNull();
  expect(screen.queryByRole('option', { name: /Sala 2/i })).toBeNull();
  rerender(<MobileAgendaView {...props} spaces={[room]} />);
  expect(screen.getByText('Taller De Sala Desactivada')).toBeTruthy();
});
it('shows all activated spaces immediately in DailyUsageView, including standalone rooms with "/" in their name', () => {
  const { container, rerender } = render(
    <DailyUsageView
      reservations={[]}
      spaces={[room, inactiveRoom, customActiveRoom]}
      selectedDate={new Date(2026, 9, 15)}
      conflictReservationIds={new Set()}
      onSelectReservation={vi.fn()}
      onNewReservationWithSlot={vi.fn()}
    />
  );
  const headers = () => Array.from(container.querySelectorAll('[title$="(orden fijo)"]')).map(el => el.textContent);
  expect(headers()).toEqual(['SALA 2', 'SALA AUDIO / VIDEO']);
  rerender(
    <DailyUsageView
      reservations={[]}
      spaces={[room, { ...inactiveRoom, activo: true }, customActiveRoom]}
      selectedDate={new Date(2026, 9, 15)}
      conflictReservationIds={new Set()}
      onSelectReservation={vi.fn()}
      onNewReservationWithSlot={vi.fn()}
    />
  );
  expect(headers()).toEqual(['SALA 2', 'BOX 1', 'SALA AUDIO / VIDEO']);
});
it('excludes deactivated spaces from conflict recommendations and includes custom active spaces', () => {
  const recs = findAlternativeFreeSpaces(
    '2026-10-15', 600, 660, 'SALA 2', [], 10, undefined,
    { customSpacesList: [room, inactiveRoom, customActiveRoom] }
  );
  expect(recs.map(r => r.espacio)).toEqual(['SALA AUDIO / VIDEO']);
});
it('excludes deactivated spaces from GlobalCommandPalette search results', () => {
  render(
    <GlobalCommandPalette
      isOpen
      onClose={vi.fn()}
      reservations={[]}
      spaces={[room, inactiveRoom, customActiveRoom]}
      onSelectReservation={vi.fn()}
      onNavigateToView={vi.fn()}
      onNewReservation={vi.fn()}
    />
  );
  fireEvent.change(screen.getByLabelText('Buscar reservas y comandos'), { target: { value: 'BOX 1' } });
  expect(screen.queryByText('Box 1')).toBeNull();
});
it('hides unused deactivated spaces in AnalyticsView while preserving deactivated spaces with historical bookings', () => {
  render(
    <AnalyticsView
      reservations={[{ ...row, espacio: 'SALA 2' }]}
      spaces={[{ ...room, activo: false }, inactiveRoom, customActiveRoom]}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Lista y tabla' }));
  const listCard = screen.getByRole('heading', { name: 'Uso y Demanda por Espacio' }).closest('.rounded-2xl') as HTMLElement;
  expect(within(listCard).getByText('SALA 2')).toBeTruthy();
  expect(within(listCard).getByText('SALA AUDIO / VIDEO')).toBeTruthy();
  expect(within(listCard).queryByText('BOX 1')).toBeNull();
});
it('shows hourly values as a table and lets the user open an active room in the agenda', () => {
  const openAgenda = vi.fn();
  const openFilters = vi.fn();
  render(<AnalyticsView
    reservations={[{ ...row, espacio: room.name, horaInicio: '10:00', horaFin: '11:00' }]}
    spaces={[room, inactiveRoom]}
    hasActiveFilters
    onOpenFilters={openFilters}
    onOpenSpaceAgenda={openAgenda}
  />);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar filtros del informe' }));
  expect(openFilters).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Lista y tabla' }));
  const table = screen.getByRole('table', { name: 'Cantidad de reservas por hora' });
  expect(within(table).getByRole('row', { name: '10:00 1' })).toBeTruthy();
  expect(within(table).getByRole('row', { name: '11:00 0' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Ver reservas de ' + room.name + ' en la agenda' }));
  expect(openAgenda).toHaveBeenCalledExactlyOnceWith(room.name);
});

it('excludes deactivated spaces from PrintScheduleModal even when showing all spaces', () => {
  render(
    <PrintScheduleModal
      isOpen
      onClose={vi.fn()}
      reservations={[]}
      spaces={[room, inactiveRoom, customActiveRoom]}
      initialDate="2026-10-15"
    />
  );
  fireEvent.click(screen.getByLabelText(/Solo espacios con reservas/i));
  const report = document.getElementById('printable-schedule-report')!;
  expect(within(report).getByText(/Sala 2/i)).toBeTruthy();
  expect(within(report).getByText(/Sala Audio \/ Video/i)).toBeTruthy();
  expect(within(report).queryByText(/Box 1/i)).toBeNull();
});

it('counts historical reservations per room in O(N) in SpaceDashboard including shared spaces', () => {
  render(
    <SpaceDashboard
      reservations={[
        { ...row, id: 'r1', espacio: 'SALA 2' },
        { ...row, id: 'r2', espacio: 'SALA 2 / SALA AUDIO / VIDEO' },
      ]}
      spaces={[room, customActiveRoom]}
      onSelectSpace={vi.fn()}
      onNewReservationForSpace={vi.fn()}
      onSelectReservation={vi.fn()}
    />
  );
  expect(screen.getAllByText('Histórico: 2')).toHaveLength(1);
  expect(screen.getAllByText('Histórico: 1')).toHaveLength(1);
});

it('matches applicants lazily in GlobalCommandPalette only when query length >= 2', () => {
  const onFilterByApplicant = vi.fn();
  render(
    <GlobalCommandPalette
      isOpen
      onClose={vi.fn()}
      reservations={[{ ...row, responsable: 'Camila Valdés' }]}
      spaces={[room]}
      onSelectReservation={vi.fn()}
      onNavigateToView={vi.fn()}
      onNewReservation={vi.fn()}
      onFilterByApplicant={onFilterByApplicant}
    />
  );
  const input = screen.getByLabelText('Buscar reservas y comandos');
  expect(screen.queryByText('Vecinos y Solicitantes')).toBeNull();
  fireEvent.change(input, { target: { value: 'C' } });
  expect(screen.queryByText('Vecinos y Solicitantes')).toBeNull();
  fireEvent.change(input, { target: { value: 'Camila' } });
  expect(screen.getByText('Vecinos y Solicitantes')).toBeTruthy();
  fireEvent.click(screen.getByText('Camila Valdés'));
  expect(onFilterByApplicant).toHaveBeenCalledWith('Camila Valdés');
});
