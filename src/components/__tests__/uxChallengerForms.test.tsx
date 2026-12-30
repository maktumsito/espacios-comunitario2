// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ReservationModal } from '../ReservationModal';
import { ReservationDetailModal } from '../ReservationDetailModal';
import { QuickRequestCreatorModal } from '../QuickRequestCreatorModal';
import { SpaceAvailabilityModal } from '../SpaceAvailabilityModal';
import { RatingsDashboardView } from '../RatingsDashboardView';
import { ApplicantDirectoryView } from '../ApplicantDirectoryView';
import { SpaceDashboard } from '../SpaceDashboard';
import { ConflictsView } from '../ConflictsView';
import { AnalyticsView } from '../AnalyticsView';
import { AdminView } from '../AdminView';
import { clearSwrCache } from '../../utils/clientCacheRegistry';
import type { Reservation, SpaceInfo } from '../../types';
import { SPACES_LIST, ACTIVITY_TYPES } from '../../data/spacesData';
import { DEFAULT_LOAN_TYPES } from '../../services/adminConfigService';

const loadSnapshot = vi.hoisted(() => vi.fn());
vi.mock('../../services/distributionService', () => ({ loadDistributionSnapshot: loadSnapshot }));

beforeEach(() => {
  localStorage.clear();
  clearSwrCache();
  loadSnapshot.mockReset();
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const adminUser = {
  username: 'admin',
  name: 'Admin Test',
  role: 'Administrador',
  initials: 'AT',
  avatarColor: 'bg-blue-600',
  canCreateReservations: true,
  canEditReservations: true,
  canDeleteReservations: true,
};

function openReservationModal(overrides: Partial<ComponentProps<typeof ReservationModal>> = {}) {
  const props: ComponentProps<typeof ReservationModal> = {
    isOpen: true,
    onClose: vi.fn(),
    onSave: vi.fn().mockResolvedValue(true),
    allReservations: [],
    initialDate: '2026-10-14',
    initialSpace: 'SALA 2',
    initialStartTime: '10:00',
    initialEndTime: '11:00',
    initialResponsable: 'Vecino de prueba',
    currentUser: adminUser,
    ...overrides,
  };
  const view = render(<ReservationModal {...props} />);
  return {
    ...view,
    rerenderModal: (next: Partial<ComponentProps<typeof ReservationModal>>) =>
      view.rerender(<ReservationModal {...props} {...next} />),
  };
}

describe('M4 Forms & Modals regression checks', () => {
  it('ensures aria-describedby error IDs exist in DOM whenever aria-invalid is true on Step 1 & Step 3', () => {
    openReservationModal({
      initialRut: '12.345.678-0',
      initialPhone: 'abc',
      initialEmail: 'bad-email',
    });

    const desc = document.getElementById('input-reserva-descripcion')!;
    expect(desc.getAttribute('aria-invalid')).toBe('false');
    fireEvent.blur(desc);
    expect(desc.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(desc.getAttribute('aria-describedby')!)).toBeTruthy();

    fireEvent.change(desc, { target: { value: 'Actividad válida' } });
    fireEvent.click(document.getElementById('wizard-step-tab-3')!);

    for (const id of ['input-reserva-rut', 'input-reserva-telefono', 'input-reserva-email']) {
      const el = document.getElementById(id)!;
      expect(el.getAttribute('aria-invalid')).toBe('true');
      const describedBy = el.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)).toBeTruthy();
    }

    const resp = document.getElementById('input-reserva-responsable')!;
    fireEvent.change(resp, { target: { value: '' } });
    fireEvent.blur(resp);
    expect(resp.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(resp.getAttribute('aria-describedby')!)).toBeTruthy();
  });

  it('resets touched error state when switching editingReservation ID or duplicating', () => {
    const resA: Reservation = {
      id: 'res-A', fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00',
      espacio: 'SALA 2', responsable: 'Persona A', descripcion: '', tipoActividad: 'TALLER CCD',
      actividadRecurrente: 'No', version: 1,
    };
    const resB: Reservation = { ...resA, id: 'res-B', responsable: 'Persona B' };

    const { rerenderModal } = openReservationModal({
      editingReservation: resA,
      allReservations: [resA, resB],
    });

    fireEvent.blur(document.getElementById('input-reserva-descripcion')!);
    expect(document.getElementById('activity-name-error')).toBeTruthy();

    rerenderModal({ editingReservation: resB, allReservations: [resA, resB] });
    expect(document.getElementById('activity-name-error')).toBeNull();

    fireEvent.blur(document.getElementById('input-reserva-descripcion')!);
    expect(document.getElementById('activity-name-error')).toBeTruthy();

    fireEvent.click(document.getElementById('btn-modal-duplicate-reservation')!);
    expect(document.getElementById('activity-name-error')).toBeNull();
  });

  it('keeps a single role="alert" on Step 1 blur + advance, focuses holiday/additional-space fields in Step 2, and scrolls full-form sections cleanly', () => {
    const { unmount } = openReservationModal({ initialDate: '2026-09-18' });
    const desc = document.getElementById('input-reserva-descripcion')!;
    fireEvent.blur(desc);
    fireEvent.click(document.getElementById('wizard-step-tab-2')!);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').id).toBe('activity-name-error');
    expect(document.getElementById('modal-form-feedback-banner')?.getAttribute('role')).toBe('status');

    fireEvent.change(desc, { target: { value: 'Actividad Feriado' } });
    fireEvent.click(document.getElementById('wizard-step-tab-2')!);
    fireEvent.click(document.getElementById('wizard-step-tab-3')!);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Autorizar excepción' }));
    unmount();

    openReservationModal();
    fireEvent.change(screen.getByLabelText(/Nombre de la Actividad/), { target: { value: 'Multi espacio' } });
    fireEvent.click(document.getElementById('wizard-step-tab-2')!);
    fireEvent.click(screen.getByRole('button', { name: /Agregar otro espacio/i }));
    const secondEnd = screen.getByLabelText('Término del espacio 2') as HTMLInputElement;
    fireEvent.change(secondEnd, { target: { value: '09:00' } });
    fireEvent.click(document.getElementById('wizard-step-tab-3')!);
    expect(document.activeElement).toBe(secondEnd);

    fireEvent.click(document.getElementById('toggle-wizard-mode-btn')!);
    const nav = document.getElementById('full-form-section-nav')!;
    expect(document.getElementById('wizard-step-section-1')?.className).toContain('scroll-mt-14');
    expect(document.getElementById('wizard-step-section-2')?.className).toContain('scroll-mt-14');
    expect(document.getElementById('reservation-step-3-container')?.className).toContain('scroll-mt-14');
    expect(document.getElementById('reservation-step-5-container')?.className).toContain('scroll-mt-14');
    fireEvent.click(within(nav).getByRole('button', { name: '5. Revisión' }));
    expect(document.getElementById('reservation-step-5-container')).toBeTruthy();
  });

  it('keeps ReservationDetailModal recurring-delete Escape safe via secondaryAction and enforces isBusy guards', async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined);
    let resolveUpdate!: (ok: boolean) => void;
    const onUpdateReservation = vi.fn(() => new Promise<boolean>(r => { resolveUpdate = r; }));
    const onClose = vi.fn();
    const recurringRes: Reservation = {
      id: 'rec-1', fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00',
      espacio: 'SALA 2', responsable: 'Ana', descripcion: 'Yoga',
      tipoActividad: 'TALLER CCD', actividadRecurrente: 'Sí', serieRecurrente: 'SER-1',
    };

    render(
      <ReservationDetailModal
        isOpen
        reservation={recurringRes}
        onClose={onClose}
        onEdit={vi.fn()}
        onDelete={onDelete}
        onUpdateReservation={onUpdateReservation}
        currentUser={adminUser}
      />
    );

    fireEvent.click(document.getElementById('btn-detail-delete')!);
    const alertDialog = screen.getByRole('alertdialog');
    expect(within(alertDialog).getByRole('button', { name: 'Eliminar solo esta fecha' })).toBeTruthy();

    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();

    // Trigger pending update and verify sibling actions and Escape are blocked while isBusy
    fireEvent.click(document.getElementById('btn-detail-toggle-important')!);
    expect((document.getElementById('btn-detail-edit') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('btn-detail-delete') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { resolveUpdate(true); });
    expect((document.getElementById('btn-detail-edit') as HTMLButtonElement).disabled).toBe(false);
  });

  it('blocks Escape and form controls while ReservationModal is submitting', async () => {
    let resolveSave!: (ok: boolean) => void;
    const onSave = vi.fn(() => new Promise<boolean>(r => { resolveSave = r; }));
    const onClose = vi.fn();

    openReservationModal({ onSave, onClose });
    fireEvent.change(document.getElementById('input-reserva-descripcion')!, { target: { value: 'Taller' } });
    fireEvent.click(document.getElementById('wizard-step-tab-5')!);

    await act(async () => {
      fireEvent.click(document.getElementById('btn-submit-reservation')!);
    });

    expect((document.getElementById('btn-submit-reservation') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { resolveSave(true); });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('disables #btn-open-in-full-form and blocks Escape while QuickRequestCreatorModal is saving', async () => {
    let resolveSave!: (ok: boolean) => void;
    const onCreateDirectly = vi.fn(() => new Promise<boolean>(r => { resolveSave = r; }));
    const onClose = vi.fn();

    render(
      <QuickRequestCreatorModal
        isOpen
        onClose={onClose}
        availableSpaces={SPACES_LIST}
        availableActivityTypes={[]}
        availableLoanTypes={DEFAULT_LOAN_TYPES}
        allReservations={[]}
        onCreateDirectly={onCreateDirectly}
        onOpenInFullForm={vi.fn()}
      />
    );

    fireEvent.click(document.getElementById('btn-auto-create-reservation')!);
    expect(screen.getByRole('alert').textContent).toContain('Escribe o pega los datos');

    fireEvent.change(document.getElementById('quick-request-textarea')!, {
      target: { value: 'María González solicita Sala 2 el 20-11-2099 de 10:00 a 11:00 para Taller de Yoga' },
    });
    await act(async () => {
      fireEvent.click(document.getElementById('btn-auto-create-reservation')!);
    });
    await act(async () => {
      fireEvent.click(document.getElementById('btn-auto-create-reservation')!);
    });

    expect((document.getElementById('btn-auto-create-reservation') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('btn-open-in-full-form') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { resolveSave(true); });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('handles SpaceAvailabilityModal empty spaces, error state, single Limpiar filtros on multi-day filter empties, and Escape', async () => {
    const date = '2099-11-10';
    loadSnapshot
      .mockRejectedValueOnce(new Error('Fallo de red'))
      .mockResolvedValueOnce({ fecha: date, spaces: [], reservations: [], blocks: [] })
      .mockResolvedValueOnce({
        fecha: date,
        spaces: [{ id: '2', name: 'SALA 2', category: 'Salas', capacity: 20, description: '', iconName: '', color: '' } as SpaceInfo],
        reservations: [],
        blocks: [],
      });

    const onClose = vi.fn();
    render(<SpaceAvailabilityModal initialDate={date} onClose={onClose} />);

    expect(await screen.findByRole('alert')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Consultar disponibilidad' }));
    expect(await screen.findByText('No hay espacios activos')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '11/11/2099' } });
    fireEvent.click(screen.getByRole('button', { name: 'Consultar disponibilidad' }));
    await screen.findByRole('region', { name: 'Miércoles, 11-11-2099' });

    fireEvent.change(screen.getByLabelText('Filtrar por aforo mínimo'), { target: { value: '60' } });
    expect(screen.getAllByRole('button', { name: 'Limpiar filtros' })).toHaveLength(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('M5 Secondary Views & Admin regression checks', () => {
  it('keeps single role="status" and avoids duplicate Limpiar filtros in RatingsDashboardView & ApplicantDirectoryView', () => {
    const { unmount } = render(
      <RatingsDashboardView ratings={[]} reservations={[]} onOpenRatingModal={vi.fn()} onDeleteRating={vi.fn()} />
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.queryAllByRole('button', { name: 'Limpiar filtros' })).toHaveLength(0);
    unmount();

    render(<ApplicantDirectoryView reservations={[]} ratings={[]} />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.queryAllByRole('button', { name: 'Limpiar filtros' })).toHaveLength(0);
  });

  it('toggles [draggable="true"] in AdminView and preserves .rounded-2xl and semantic buttons across M5 views', () => {
    const onSelectReservation = vi.fn();
    const dayRes: Reservation = {
      id: 'space-day-res', fecha: '2099-11-10', horaInicio: '10:00', horaFin: '11:00',
      espacio: SPACES_LIST[0].name, responsable: 'Ana', descripcion: 'Clase',
      tipoActividad: 'TALLER CCD', actividadRecurrente: 'No',
    };
    const { container: spaceC } = render(
      <SpaceDashboard reservations={[dayRes]} spaces={SPACES_LIST} onSelectSpace={vi.fn()} onNewReservationForSpace={vi.fn()} onSelectReservation={onSelectReservation} />
    );
    expect(spaceC.querySelectorAll('.rounded-2xl').length).toBeGreaterThan(0);

    const { container: confC } = render(
      <ConflictsView reservations={[]} spaces={SPACES_LIST} onSelectReservation={vi.fn()} />
    );
    expect(confC.querySelectorAll('.rounded-2xl').length).toBeGreaterThan(0);

    const { container: analC } = render(
      <AnalyticsView reservations={[]} spaces={SPACES_LIST} activityTypes={[]} />
    );
    expect(analC.querySelectorAll('.rounded-2xl').length).toBeGreaterThan(0);

    const { container: adminC } = render(
      <AdminView
        spaces={SPACES_LIST}
        loanTypes={DEFAULT_LOAN_TYPES}
        activityTypes={ACTIVITY_TYPES.map((name, i) => ({ id: String(i), name, category: 'General', color: '#2563eb', description: '' }))}
        currentUser={adminUser}
        onSaveSpace={vi.fn()}
        onDeleteSpace={vi.fn()}
        onSaveLoanType={vi.fn()}
        onDeleteLoanType={vi.fn()}
        onSaveActivityType={vi.fn()}
        onDeleteActivityType={vi.fn()}
        onResetDefaults={vi.fn()}
      />
    );
    expect(adminC.querySelectorAll('.rounded-2xl').length).toBeGreaterThan(0);
    expect(adminC.querySelectorAll('[draggable="true"]').length).toBe(0);

    fireEvent.click(document.getElementById('btn-admin-toggle-reorder-spaces')!);
    expect(adminC.querySelectorAll('[draggable="true"]').length).toBe(SPACES_LIST.length);
  });
});
