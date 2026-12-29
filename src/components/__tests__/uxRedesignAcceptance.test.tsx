// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmptyState } from '../common/EmptyState';
import { AgendaToolbar } from '../AgendaToolbar';
import { DailyTimelineColumn } from '../daily/DailyTimelineColumn';
import { DailyUsageView } from '../DailyUsageView';
import { AdminRecurringView } from '../AdminRecurringView';
import { MobileAgendaView } from '../MobileAgendaView';
import { ReservationStep1Activity } from '../ReservationStep1Activity';
import { ApplicantContactSection } from '../ApplicantContactSection';
import { ReservationVisualsProvider } from '../../contexts/ReservationVisualsContext';
import { SPACES_LIST } from '../../data/spacesData';
import type { Reservation, SpaceInfo } from '../../types';
import type { AuthUser } from '../../services/authService';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const baseSpaces: SpaceInfo[] = SPACES_LIST.filter((s) =>
  ['AUDITORIO', 'SALA 2', 'SALA 3'].includes(s.name),
);

const editorUser: AuthUser = {
  username: 'admin1',
  name: 'Ana Admin',
  role: 'Administrador',
  initials: 'AA',
  avatarColor: '#1d4ed8',
  canCreateReservations: true,
  canEditReservations: true,
  canDeleteReservations: true,
};

function mockTimelineViewport() {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.offsetHeight;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.offsetWidth;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 100,
    bottom: 900,
    left: 0,
    right: 1000,
    width: 1000,
    height: 800,
    x: 0,
    y: 100,
    toJSON() {},
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
}

function dispatchDrag(
  element: Element,
  type: string,
  clientY: number,
  transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' },
) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  fireEvent(element, event);
  return transfer;
}

describe('UX/UI redesign black-box acceptance suite', () => {
  describe('EmptyState', () => {
    it.each([
      ['neutral', 'status', 'bg-white'],
      ['filtered', 'status', 'bg-amber-50'],
      ['error', 'alert', 'bg-rose-50'],
      ['success', 'status', 'bg-emerald-50/70'],
    ] as const)('renders %s variant with accessible role=%s and min-h-11 action buttons', (variant, expectedRole, expectedBg) => {
      const primaryClick = vi.fn();
      const secondaryClick = vi.fn();

      render(
        <EmptyState
          id={`empty-${variant}`}
          variant={variant}
          title={`Título ${variant}`}
          description={`Descripción ${variant}`}
          action={{ label: 'Acción principal', onClick: primaryClick }}
          secondaryAction={{ label: 'Acción secundaria', onClick: secondaryClick }}
        />,
      );

      const region = screen.getByRole(expectedRole);
      expect(region.className).toContain(expectedBg);
      expect(screen.getByText(`Título ${variant}`)).toBeTruthy();

      const primaryBtn = screen.getByRole('button', { name: 'Acción principal' });
      const secondaryBtn = screen.getByRole('button', { name: 'Acción secundaria' });
      expect(primaryBtn.className).toContain('min-h-11');
      expect(secondaryBtn.className).toContain('min-h-11');

      fireEvent.click(primaryBtn);
      fireEvent.click(secondaryBtn);
      expect(primaryClick).toHaveBeenCalledOnce();
      expect(secondaryClick).toHaveBeenCalledOnce();
    });
  });

  describe('AgendaToolbar unified search, strict date validation, and historical loading', () => {
    it('supports unified search with clear button, ignores mid-typing empty date, emits valid Date, and renders historical loading once', () => {
      const onSearchChange = vi.fn();
      const onDateChange = vi.fn();

      const { rerender } = render(
        <AgendaToolbar
          view="timeline"
          onViewChange={vi.fn()}
          summary="5 actividades"
          filtersOpen={false}
          hasActiveFilters={false}
          onToggleFilters={vi.fn()}
          selectedDate={new Date(2026, 9, 18)}
          onDateChange={onDateChange}
          searchValue="yoga"
          onSearchChange={onSearchChange}
          onPrevPeriod={vi.fn()}
          onNextPeriod={vi.fn()}
          onGoToday={vi.fn()}
          isHistoricalLoading
        />,
      );

      const searchInput = document.getElementById('agenda-toolbar-search') as HTMLInputElement;
      expect(searchInput).toBeTruthy();
      expect(searchInput.value).toBe('yoga');

      fireEvent.change(searchInput, { target: { value: 'danza' } });
      expect(onSearchChange).toHaveBeenCalledWith('danza');

      fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
      expect(onSearchChange).toHaveBeenCalledWith('');

      expect(screen.getAllByText('Sincronizando mes histórico...')).toHaveLength(1);

      const dateInput = screen.getByRole('textbox', { name: 'Seleccionar fecha' }) as HTMLInputElement;
      // Mid-typing empty/incomplete value must not emit Invalid Date
      fireEvent.change(dateInput, { target: { value: '' } });
      expect(onDateChange).not.toHaveBeenCalled();

      fireEvent.change(dateInput, { target: { value: '25/10/2026' } });
      expect(onDateChange).toHaveBeenCalledOnce();
      const emittedDate = onDateChange.mock.calls[0][0] as Date;
      expect(emittedDate).toBeInstanceOf(Date);
      expect(Number.isNaN(emittedDate.getTime())).toBe(false);
      expect(emittedDate.getFullYear()).toBe(2026);
      expect(emittedDate.getMonth()).toBe(9);
      expect(emittedDate.getDate()).toBe(25);

      // Completed invalid date shows role="alert" without emitting Invalid Date
      fireEvent.change(dateInput, { target: { value: '31/13/2026' } });
      fireEvent.blur(dateInput);
      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
      expect(onDateChange).toHaveBeenCalledOnce();

      rerender(
        <AgendaToolbar
          view="timeline"
          onViewChange={vi.fn()}
          summary="5 actividades"
          filtersOpen={false}
          hasActiveFilters={false}
          onToggleFilters={vi.fn()}
          selectedDate={new Date(2026, 9, 18)}
          onDateChange={onDateChange}
          searchValue=""
          onSearchChange={onSearchChange}
          isHistoricalLoading={false}
        />,
      );
      expect(screen.queryByText('Sincronizando mes histórico...')).toBeNull();
    });
  });

  describe('DailyTimelineColumn non-nested sibling actions and keyboard Tab flow', () => {
    const sampleRes: Reservation = {
      id: 'col-res-1',
      fecha: '2026-10-18',
      horaInicio: '09:00',
      horaFin: '10:30',
      espacio: 'AUDITORIO',
      responsable: 'Carolina Pérez',
      tipoActividad: 'Taller',
      descripcion: 'Taller de Coro',
      actividadRecurrente: 'No',
    };

    const columnBaseProps = {
      space: baseSpaces[0],
      columnWidth: 180,
      dateStr: '2026-10-18',
      hourSlots: [8, 9, 10, 11, 12],
      totalHours: 4,
      hourHeight: 56,
      startMinutes: 8 * 60,
      totalMinutes: 4 * 60,
      endHour: 12,
      spaceBookings: [sampleRes],
      layoutMap: new Map([[sampleRes.id, { colIndex: 0, totalCols: 1 }]]),
      geometry: new Map([[sampleRes.id, { top: 58, height: 80, valid: true }]]),
      intervalsById: new Map([[sampleRes.id, { s: 9 * 60, e: 10 * 60 + 30, isOvernight: false, isSecondDay: false }]]),
      spaceBlocks: [],
      viewportStart: 0,
      viewportEnd: 500,
      dragTargetInfo: null,
      draggedReservationId: null,
      focusedReservationId: null,
      movingReservationId: null,
      conflictIdsToday: new Set<string>(),
      canDragReservation: true,
      pendingFocusRef: { current: null },
      onSetFocusedReservationId: vi.fn(),
      onScrollToTop: vi.fn(),
      onFirstSlotShiftTab: vi.fn(),
      onColumnDragOver: vi.fn(),
      onColumnDragLeave: vi.fn(),
      onColumnDrop: vi.fn(),
      onNewReservationWithSlot: vi.fn(),
      onSelectReservation: vi.fn(),
      onReservationDragStart: vi.fn(),
      onReservationDragEnd: vi.fn(),
      onShowHover: vi.fn(),
      onHideHover: vi.fn(),
      getReservationTypeVisual: () => ({ accent: '#1d4ed8', background: '#eff6ff', border: '#bfdbfe' }),
    };

    it('renders non-nested sibling Editar / Ver detalle buttons alongside [data-card-primary-trigger] without role=button on container and without Tab-trapping inner buttons', () => {
      const onSelectReservation = vi.fn();
      const onEditReservation = vi.fn();
      const secondRes: Reservation = { ...sampleRes, id: 'col-res-2', horaInicio: '10:30', horaFin: '11:30', descripcion: 'Coro Infantil' };

      const { container, rerender } = render(
        <DailyTimelineColumn
          {...columnBaseProps}
          spaceBookings={[sampleRes, secondRes]}
          layoutMap={new Map([
            [sampleRes.id, { colIndex: 0, totalCols: 1 }],
            [secondRes.id, { colIndex: 0, totalCols: 1 }],
          ])}
          geometry={new Map([
            [sampleRes.id, { top: 58, height: 80, valid: true }],
            [secondRes.id, { top: 140, height: 52, valid: true }],
          ])}
          intervalsById={new Map([
            [sampleRes.id, { s: 9 * 60, e: 10 * 60 + 30, isOvernight: false, isSecondDay: false }],
            [secondRes.id, { s: 10 * 60 + 30, e: 11 * 60 + 30, isOvernight: false, isSecondDay: false }],
          ])}
          onSelectReservation={onSelectReservation}
          onEditReservation={onEditReservation}
        />,
      );

      const card = container.querySelector('[data-reservation-id="col-res-1"]') as HTMLElement;
      expect(card).toBeTruthy();
      expect(card.getAttribute('role')).toBeNull();

      const primaryTrigger = card.querySelector('[data-card-primary-trigger]') as HTMLButtonElement;
      const editBtn = screen.getByRole('button', { name: /Editar reserva Taller De Coro/i });
      expect(primaryTrigger).toBeTruthy();
      expect(editBtn).toBeTruthy();
      // Non-nested sibling buttons: neither contains the other
      expect(primaryTrigger.contains(editBtn)).toBe(false);
      expect(editBtn.contains(primaryTrigger)).toBe(false);

      fireEvent.click(editBtn);
      expect(onEditReservation).toHaveBeenCalledWith(sampleRes);
      expect(onSelectReservation).not.toHaveBeenCalled();

      // Pressing Tab on primaryTrigger must NOT preventDefault / jump away from sibling Edit button
      primaryTrigger.focus();
      const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      primaryTrigger.dispatchEvent(tabEvent);
      expect(tabEvent.defaultPrevented).toBe(false);

      // Read-only mode renders Ver detalle sibling button instead of Editar
      rerender(
        <DailyTimelineColumn
          {...columnBaseProps}
          onSelectReservation={onSelectReservation}
          onEditReservation={undefined}
        />,
      );
      expect(screen.queryByRole('button', { name: /Editar reserva/i })).toBeNull();
      const viewBtn = screen.getByRole('button', { name: /Ver detalle de Taller De Coro/i });
      expect(viewBtn).toBeTruthy();
      fireEvent.click(viewBtn);
      expect(onSelectReservation).toHaveBeenCalledWith(sampleRes);
    });
  });

  describe('DailyUsageView Undo & unified toolbar suppression', () => {
    beforeEach(mockTimelineViewport);

    const date = '2026-10-18';
    const y = (minutes: number) => 100 + ((minutes + 10) * 56) / 60;

    it('offers Deshacer for single non-recurring moves and reverts with fresh live version, while skipping Deshacer for recurring series moves', async () => {
      const singleRes: Reservation = {
        id: 'undo-single',
        fecha: date,
        espacio: 'AUDITORIO',
        horaInicio: '08:00',
        horaFin: '08:30',
        responsable: 'Prueba',
        tipoActividad: 'Taller',
        descripcion: 'Evento Único',
        actividadRecurrente: 'No',
        version: 2,
      };
      const recurringRes: Reservation = {
        ...singleRes,
        id: 'undo-series',
        descripcion: 'Serie Semanal',
        actividadRecurrente: 'Sí',
        serieRecurrente: 'serie-1',
      };

      const onUpdate = vi.fn().mockResolvedValue(true);
      const { container, rerender } = render(
        <DailyUsageView
          reservations={[singleRes]}
          allReservations={[singleRes]}
          spaces={baseSpaces}
          conflictReservationIds={new Set()}
          initialDate={new Date(2026, 9, 18)}
          onSelectReservation={vi.fn()}
          onNewReservationWithSlot={vi.fn()}
          onUpdateReservation={onUpdate}
        />,
      );

      const card = container.querySelector('[data-reservation-id="undo-single"]')!;
      const sala3Col = container.querySelector('[data-drop-space="SALA 3"]')!;
      const transfer = dispatchDrag(card, 'dragstart', y(0));
      dispatchDrag(sala3Col, 'drop', y(120), transfer);

      await waitFor(() => expect(onUpdate).toHaveBeenCalledOnce());
      const movedPayload = onUpdate.mock.calls[0][0] as Reservation;
      expect(movedPayload).toMatchObject({ id: 'undo-single', espacio: 'SALA 3', horaInicio: '10:00', horaFin: '10:30' });

      const undoBtn = await screen.findByRole('button', { name: 'Deshacer' });
      // Simulate backend/store incrementing version to 3 before user clicks Deshacer
      const freshMovedRes: Reservation = { ...movedPayload, version: 3 };
      rerender(
        <DailyUsageView
          reservations={[freshMovedRes]}
          allReservations={[freshMovedRes]}
          spaces={baseSpaces}
          conflictReservationIds={new Set()}
          initialDate={new Date(2026, 9, 18)}
          onSelectReservation={vi.fn()}
          onNewReservationWithSlot={vi.fn()}
          onUpdateReservation={onUpdate}
        />,
      );

      await act(async () => {
        fireEvent.click(undoBtn);
      });

      await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(2));
      expect(onUpdate.mock.calls[1][0]).toMatchObject({
        id: 'undo-single',
        espacio: 'AUDITORIO',
        horaInicio: '08:00',
        horaFin: '08:30',
        version: 3,
      });

      // Recurring series move must NOT offer Undo
      onUpdate.mockClear();
      rerender(
        <DailyUsageView
          reservations={[recurringRes]}
          allReservations={[recurringRes]}
          spaces={baseSpaces}
          conflictReservationIds={new Set()}
          initialDate={new Date(2026, 9, 18)}
          onSelectReservation={vi.fn()}
          onNewReservationWithSlot={vi.fn()}
          onUpdateReservation={onUpdate}
        />,
      );

      const seriesCard = container.querySelector('[data-reservation-id="undo-series"]')!;
      const transferSeries = dispatchDrag(seriesCard, 'dragstart', y(0));
      dispatchDrag(container.querySelector('[data-drop-space="SALA 2"]')!, 'drop', y(60), transferSeries);

      await waitFor(() => expect(onUpdate).toHaveBeenCalledOnce());
      expect(screen.queryByRole('button', { name: 'Deshacer' })).toBeNull();
    });

    it('blocks Deshacer without overwriting when a concurrent edit incremented the live version', async () => {
      const singleRes: Reservation = {
        id: 'undo-stale',
        fecha: date,
        espacio: 'AUDITORIO',
        horaInicio: '08:00',
        horaFin: '08:30',
        responsable: 'Prueba',
        tipoActividad: 'Taller',
        descripcion: 'Evento Concurrente',
        actividadRecurrente: 'No',
        version: 2,
      };

      const onUpdate = vi.fn().mockResolvedValue(true);
      const { container, rerender } = render(
        <DailyUsageView
          reservations={[singleRes]}
          allReservations={[singleRes]}
          spaces={baseSpaces}
          conflictReservationIds={new Set()}
          initialDate={new Date(2026, 9, 18)}
          onSelectReservation={vi.fn()}
          onNewReservationWithSlot={vi.fn()}
          onUpdateReservation={onUpdate}
        />,
      );

      const card = container.querySelector('[data-reservation-id="undo-stale"]')!;
      const sala3Col = container.querySelector('[data-drop-space="SALA 3"]')!;
      const transfer = dispatchDrag(card, 'dragstart', y(0));
      dispatchDrag(sala3Col, 'drop', y(120), transfer);

      await waitFor(() => expect(onUpdate).toHaveBeenCalledOnce());
      const movedPayload = onUpdate.mock.calls[0][0] as Reservation;
      const undoBtn = await screen.findByRole('button', { name: 'Deshacer' });

      // Simulate another edit changing the live version beyond expectedVersion (2 + 1 = 3 -> 4)
      const concurrentlyEdited: Reservation = {
        ...movedPayload,
        descripcion: 'Editado concurrentemente',
        version: 4,
      };
      rerender(
        <DailyUsageView
          reservations={[concurrentlyEdited]}
          allReservations={[concurrentlyEdited]}
          spaces={baseSpaces}
          conflictReservationIds={new Set()}
          initialDate={new Date(2026, 9, 18)}
          onSelectReservation={vi.fn()}
          onNewReservationWithSlot={vi.fn()}
          onUpdateReservation={onUpdate}
        />,
      );

      await act(async () => {
        fireEvent.click(undoBtn);
      });

      expect(onUpdate).toHaveBeenCalledOnce();
      expect(await screen.findByText('No se pudo deshacer: la reserva fue modificada nuevamente.')).toBeTruthy();
    });

    it('suppresses duplicate date/search controls when showDateControls=false and showSearchInput=false while preserving parent-filtered rows', () => {
      const parentFilteredRes: Reservation = {
        id: 'fuse-match-1',
        fecha: date,
        espacio: 'AUDITORIO',
        horaInicio: '09:00',
        horaFin: '10:00',
        responsable: 'Matías',
        tipoActividad: 'Taller',
        descripcion: 'Zumba Vecinal',
        actividadRecurrente: 'No',
      };

      render(
        <DailyUsageView
          reservations={[parentFilteredRes]}
          spaces={baseSpaces}
          conflictReservationIds={new Set()}
          selectedDate={new Date(2026, 9, 18)}
          globalFilters={{
            search: 'sumba', // typo-tolerant query matched by Fuse.js in parent, not substring
            espacio: '',
            tipoActividad: '',
            fechaDesde: '',
            fechaHasta: '',
            soloRecurrentes: false,
            soloImportantes: false,
            soloConTopamiento: false,
          }}
          showDateControls={false}
          showSearchInput={false}
          onSelectReservation={vi.fn()}
          onNewReservationWithSlot={vi.fn()}
        />,
      );

      expect(document.getElementById('btn-schedule-prev')).toBeNull();
      expect(document.getElementById('input-goto-date')).toBeNull();
      expect(document.getElementById('btn-schedule-today')).toBeNull();
      expect(document.getElementById('input-daily-search')).toBeNull();
      // Parent-filtered Fuse.js result remains visible despite substring mismatch
      expect(screen.getByText('Zumba Vecinal')).toBeTruthy();
    });
  });

  describe('MobileAgendaView always-visible actions & external filter EmptyState', () => {
    beforeEach(() => {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    });

    const mobileRes: Reservation = {
      id: 'mob-1',
      fecha: '2026-10-18',
      horaInicio: '10:00',
      horaFin: '11:00',
      espacio: 'SALA 2',
      responsable: 'Vecina',
      tipoActividad: 'CHARLA',
      descripcion: 'Charla de Huertos',
      actividadRecurrente: 'No',
      realizada: 'Sí',
    };

    it('renders always-visible Ver detalle and Editar buttons while preserving accent stripe and Asistencia label', () => {
      const onSelect = vi.fn();
      const onEdit = vi.fn();

      const { container } = render(
        <ReservationVisualsProvider
          activityTypes={[{ id: 't1', name: 'CHARLA', color: '#123456', category: 'General' }]}
          reservations={[mobileRes]}
        >
          <MobileAgendaView
            reservations={[mobileRes]}
            spaces={baseSpaces}
            selectedDate={new Date(2026, 9, 18)}
            currentUser={editorUser}
            onDateChange={vi.fn()}
            onSelectReservation={onSelect}
            onEditReservation={onEdit}
          />
        </ReservationVisualsProvider>,
      );

      const card = container.querySelector('#mobile-reservation-card-mob-1') as HTMLElement;
      expect(card).toBeTruthy();
      expect((card.firstElementChild as HTMLElement).style.backgroundColor).toBe('rgb(18, 52, 86)');
      expect(screen.getByText('Asistencia: Realizada')).toBeTruthy();

      const viewBtn = screen.getByRole('button', { name: 'Ver detalle' });
      const editBtn = screen.getByRole('button', { name: /Editar Charla De Huertos/i });
      expect(viewBtn).toBeTruthy();
      expect(editBtn).toBeTruthy();
      expect(editBtn.textContent).toContain('Editar');

      fireEvent.click(viewBtn);
      expect(onSelect).toHaveBeenCalledWith(mobileRes);
      fireEvent.click(editBtn);
      expect(onEdit).toHaveBeenCalledWith(mobileRes);
    });

    it('shows filtered EmptyState and invokes onClearExternalFilters when hasExternalFilters=true yields 0 matches', () => {
      const onClearExternal = vi.fn();

      render(
        <MobileAgendaView
          reservations={[]}
          spaces={baseSpaces}
          selectedDate={new Date(2026, 9, 18)}
          currentUser={editorUser}
          showHeaderDateControls={false}
          showSearchInput={false}
          hasExternalFilters
          onClearExternalFilters={onClearExternal}
          onDateChange={vi.fn()}
          onSelectReservation={vi.fn()}
          onEditReservation={vi.fn()}
        />,
      );

      const status = screen.getByRole('status');
      expect(status.className).toContain('bg-amber-50');
      expect(screen.getByText('No se encontraron resultados con los filtros actuales.')).toBeTruthy();

      const resetBtn = document.getElementById('btn-mobile-reset-filters')!;
      expect(resetBtn).toBeTruthy();
      fireEvent.click(resetBtn);
      expect(onClearExternal).toHaveBeenCalledOnce();
    });
  });

  describe('ReservationStep1Activity and ApplicantContactSection inline onBlur validation', () => {
    it('shows #activity-name-error and #responsable-error when blurred empty', () => {
      render(
        <ReservationVisualsProvider activityTypes={[]} reservations={[]}>
          <ReservationStep1Activity
            isWizardMode
            formData={{ tipoActividad: 'TALLER CCD', descripcion: '' }}
            setFormData={vi.fn()}
            descriptionValidation={{ isValid: false, error: 'Por favor ingresa el nombre de la actividad.' }}
            effectiveActivityNames={['TALLER CCD']}
          />
          <ApplicantContactSection
            formData={{ responsable: '' }}
            setFormData={vi.fn()}
            handleResponsableChange={vi.fn()}
            uniqueResponsablesList={[]}
            hasAutoFilledContact={false}
            phoneValidation={{ isValid: true }}
            rutValidation={{ isValid: true }}
            emailValidation={{ isValid: true }}
            primarySpaceCapacityWarning={{ hasWarning: false, recommendedCapacity: 30, requestedCount: 10 }}
            responsibleHistoryAlert={{ hasHistory: false, hasCriticalIncidents: false, averageRating: 0, totalLoans: 0, warningMessage: '', incidents: [] }}
            descargarCartaAlCrear={false}
            setDescargarCartaAlCrear={vi.fn()}
            setShowCommitmentLetterModal={vi.fn()}
          />
        </ReservationVisualsProvider>,
      );

      expect(document.getElementById('activity-name-error')).toBeNull();
      expect(document.getElementById('responsable-error')).toBeNull();

      fireEvent.blur(document.getElementById('input-reserva-descripcion')!);
      fireEvent.blur(document.getElementById('input-reserva-responsable')!);

      const activityErr = document.getElementById('activity-name-error');
      const respErr = document.getElementById('responsable-error');
      expect(activityErr).toBeTruthy();
      expect(activityErr!.getAttribute('role')).toBe('alert');
      expect(respErr).toBeTruthy();
      expect(respErr!.textContent).toContain('Ingresa el nombre del responsable');
    });
  });

  describe('AdminRecurringView delete ConfirmationModal Escape and cancel safety', () => {
    it('closes on Escape and Cancelar without deleting, and invokes onDeleteReservation only on confirm', async () => {
      const onDelete = vi.fn().mockResolvedValue(undefined);
      const seriesReservations: Reservation[] = [
        {
          id: 'rec-s1',
          fecha: '2099-10-14',
          horaInicio: '10:00',
          horaFin: '11:00',
          espacio: 'SALA 2',
          responsable: 'Carolina',
          tipoActividad: 'TALLER CCD',
          descripcion: 'Taller Semanal',
          actividadRecurrente: 'Sí',
          serieRecurrente: 'serie-rec-1',
        },
        {
          id: 'rec-s2',
          fecha: '2099-10-21',
          horaInicio: '10:00',
          horaFin: '11:00',
          espacio: 'SALA 2',
          responsable: 'Carolina',
          tipoActividad: 'TALLER CCD',
          descripcion: 'Taller Semanal',
          actividadRecurrente: 'Sí',
          serieRecurrente: 'serie-rec-1',
        },
      ];

      render(
        <AdminRecurringView
          reservations={seriesReservations}
          spaces={baseSpaces}
          activityTypes={[]}
          onDeleteReservation={onDelete}
        />,
      );

      const deleteSeriesBtn = screen.getByRole('button', { name: 'Eliminar todas las sesiones de la serie' });

      // 1. Escape cancels safely
      fireEvent.click(deleteSeriesBtn);
      expect(screen.getByRole('alertdialog')).toBeTruthy();
      await act(async () => {
        fireEvent.keyDown(window, { key: 'Escape' });
      });
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(onDelete).not.toHaveBeenCalled();

      // 2. Cancelar button cancels safely
      fireEvent.click(deleteSeriesBtn);
      expect(screen.getByRole('alertdialog')).toBeTruthy();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
      });
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(onDelete).not.toHaveBeenCalled();

      // 3. Explicit confirm executes deletion
      fireEvent.click(deleteSeriesBtn);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Eliminar serie' }));
      });
      await waitFor(() => expect(onDelete).toHaveBeenCalledWith('rec-s1', 'serie-rec-1'));
    });
  });

  describe('src/index.css WCAG AA tokens, focus-visible selectors, and reduced-motion rules', () => {
    it('defines WCAG AA tokens, focus-visible rules for inputs/textareas/[role="button"], and reduced-motion clamps', () => {
      const cssPath = path.resolve(process.cwd(), 'src/index.css');
      const css = fs.readFileSync(cssPath, 'utf8');

      expect(css).toContain('--border-control:');
      expect(css).toContain('--brand-primary:');
      expect(css).toContain('--focus-ring:');

      expect(css).toMatch(/input:focus-visible/);
      expect(css).toMatch(/textarea:focus-visible/);
      expect(css).toMatch(/\[role="button"\]:focus-visible/);

      const reducedMotionIdx = css.indexOf('@media (prefers-reduced-motion: reduce)');
      expect(reducedMotionIdx).toBeGreaterThan(-1);
      const reducedMotionBlock = css.slice(reducedMotionIdx);
      expect(reducedMotionBlock).toContain('.animate-pulse');
      expect(reducedMotionBlock).toContain('.animate-ping');
      expect(reducedMotionBlock).toContain('animation: none !important');
    });
  });
});
