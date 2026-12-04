// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReservationDetailModal } from '../ReservationDetailModal';
import { MobileAgendaView } from '../MobileAgendaView';
import type { Reservation } from '../../types';

afterEach(cleanup);
beforeEach(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
const reservation: Reservation = {
  id: 'history', fecha: '2026-12-04', espacio: 'SALA 2', horaInicio: '10:00', horaFin: '11:00',
  responsable: 'Vecino', descripcion: 'Taller', tipoActividad: 'Taller', actividadRecurrente: 'No',
  estado: 'activa', realizada: 'Sí', cantidadParticipantes: 20,
  checkInRegistro: { estado: 'Sí', participantesReales: 15, registradoPor: 'Administración', fechaHora: '2026-12-04T11:00:00Z', notas: 'Registro histórico' },
};
const user = { username: 'admin', name: 'Admin', role: 'Administrador' as const, initials: 'AD', avatarColor: 'blue', canEditReservations: true };

it('keeps historical attendance in detail as read-only information', () => {
  render(<ReservationDetailModal isOpen reservation={reservation} currentUser={user} onClose={vi.fn()} onEdit={vi.fn()} />);
  expect(screen.getByText('15 asistentes registrados')).toBeTruthy();
  expect(screen.getByText('Administración')).toBeTruthy();
  expect(screen.getByText('Realizada (Asistió)')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /asistencia|asistió|realizada|check-in/i })).toBeNull();
});

it('shows attendance on mobile without a quick editing action', () => {
  render(<MobileAgendaView reservations={[reservation]} spaces={[]} selectedDate={new Date(2026, 11, 4)}
    currentUser={user} onDateChange={vi.fn()} onSelectReservation={vi.fn()} onEditReservation={vi.fn()} />);
  expect(screen.getByText('Asistencia: Realizada')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /asistencia|asistió|realizada|check-in/i })).toBeNull();
});
