// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { ReservationModal } from '../ReservationModal';
import { SpaceAvailabilityModal } from '../SpaceAvailabilityModal';
import { DailyUsageView } from '../DailyUsageView';
import { AdminView } from '../AdminView';
import { ReservationVisualsProvider } from '../../contexts/ReservationVisualsContext';
import { useReservationCrud, type UseReservationCrudProps } from '../../hooks/useReservationCrud';
import { useAdminConfig } from '../../hooks/useAdminConfig';
import { useSpaceBlocks } from '../../hooks/useSpaceBlocks';
import { useRatingsState } from '../../hooks/useRatingsState';
import { useReservationsState } from '../../hooks/useReservationsState';
import { getActiveDraftSummary } from '../../hooks/useReservationAutosave';
import { optimisticOverlay } from '../../services/optimisticOverlay';
import { clearSwrCache, readSwrCache, writeSwrCache } from '../../utils/clientCacheRegistry';
import { ReservationVersionError, ReservationWriteError } from '../../services/reservationService';
import { onSnapshot as browserOnSnapshot, collection as browserCollection } from '../../firebase/gateway.browser';
import type { DistributionSnapshot, Reservation, SpaceBlock, SpaceInfo, SpaceRating } from '../../types';
import type { AuthUser } from '../../services/authService';
import { DEFAULT_LOAN_TYPES } from '../../services/adminConfigService';

const mocks = vi.hoisted(() => ({
  loadDistributionSnapshot: vi.fn(),
  saveReservation: vi.fn(),
  saveReservationsBatch: vi.fn(),
  commitReservationChanges: vi.fn(),
  subscribeToReservations: vi.fn(),
  subscribeToReservationsByDateRange: vi.fn(),
  queryReservationsBySeries: vi.fn(),
  fetchReservationById: vi.fn(),
  saveSpaceItem: vi.fn(),
  reorderSpaces: vi.fn(),
  subscribeToAdminConfig: vi.fn(),
  saveSpaceBlock: vi.fn(),
  deleteSpaceBlock: vi.fn(),
  subscribeToSpaceBlocks: vi.fn(),
  saveSpaceRating: vi.fn(),
  deleteSpaceRating: vi.fn(),
  subscribeToRatings: vi.fn(),
}));

vi.mock('../../services/distributionService', async (original) => ({
  ...(await original<typeof import('../../services/distributionService')>()),
  loadDistributionSnapshot: mocks.loadDistributionSnapshot,
}));

vi.mock('../../services/reservationService', async (original) => ({
  ...(await original<typeof import('../../services/reservationService')>()),
  saveReservation: mocks.saveReservation,
  saveReservationsBatch: mocks.saveReservationsBatch,
  commitReservationChanges: mocks.commitReservationChanges,
  subscribeToReservations: mocks.subscribeToReservations,
  subscribeToReservationsByDateRange: mocks.subscribeToReservationsByDateRange,
  queryReservationsBySeries: mocks.queryReservationsBySeries,
  fetchReservationById: mocks.fetchReservationById,
}));

vi.mock('../../services/adminConfigService', async (original) => ({
  ...(await original<typeof import('../../services/adminConfigService')>()),
  saveSpaceItem: mocks.saveSpaceItem,
  reorderSpaces: mocks.reorderSpaces,
  subscribeToAdminConfig: mocks.subscribeToAdminConfig,
}));

vi.mock('../../services/spaceBlockService', async (original) => ({
  ...(await original<typeof import('../../services/spaceBlockService')>()),
  saveSpaceBlock: mocks.saveSpaceBlock,
  deleteSpaceBlock: mocks.deleteSpaceBlock,
  subscribeToSpaceBlocks: mocks.subscribeToSpaceBlocks,
}));

vi.mock('../../services/ratingService', async (original) => ({
  ...(await original<typeof import('../../services/ratingService')>()),
  saveSpaceRating: mocks.saveSpaceRating,
  deleteSpaceRating: mocks.deleteSpaceRating,
  subscribeToRatings: mocks.subscribeToRatings,
}));

vi.mock('../../services/equipmentService', async (original) => ({
  ...(await original<typeof import('../../services/equipmentService')>()),
  subscribeToEquipment: () => () => {},
}));

vi.mock('../../services/authService', async (original) => ({
  ...(await original<typeof import('../../services/authService')>()),
  subscribeToUsers: () => () => {},
}));

vi.mock('../../services/auditLogService', () => ({
  recordAuditEntry: vi.fn().mockResolvedValue(undefined),
  computeReservationDiff: () => [],
}));

vi.mock('../../hooks/useTimelineViewport', () => ({
  useTimelineViewport: () => ({ start: 0, end: 2000 }),
  intersectsViewport: (top: number, height: number, start: number, end: number) =>
    top < end && top + height > start,
}));

vi.mock('../../services/notificationService', () => ({
  notifyTopamiento: vi.fn(),
  notifyImportantActivity: vi.fn(),
  notifyReplacementActivity: vi.fn(),
}));

const adminUser: AuthUser = {
  username: 'admin-qa',
  name: 'Admin QA',
  role: 'Administrador',
  initials: 'AQ',
  avatarColor: 'blue',
  canCreateReservations: true,
  canEditReservations: true,
  canDeleteReservations: true,
};

const roomA: SpaceInfo = {
  id: 'SALA 2',
  name: 'SALA 2',
  category: 'General',
  iconName: 'Layers',
  color: '#0284c7',
  description: 'Sala 2',
  activo: true,
};

const roomInactive: SpaceInfo = {
  id: 'SALA QA',
  name: 'SALA QA',
  category: 'General',
  iconName: 'Layers',
  color: '#059669',
  description: 'Sala QA',
  activo: false,
};

const baseReservation: Reservation = {
  id: 'res-acc-1',
  fecha: '2027-10-15',
  horaInicio: '10:00',
  horaFin: '11:00',
  espacio: 'SALA 2',
  responsable: 'Vecino Prueba',
  descripcion: 'Taller comunitario inicial',
  tipoActividad: 'TALLER CCD',
  actividadRecurrente: 'No',
  estado: 'activa',
  version: 1,
};

beforeEach(() => {
  optimisticOverlay.clearAll();
  clearSwrCache();
  localStorage.clear();
  vi.clearAllMocks();
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  mocks.subscribeToReservations.mockImplementation(() => () => {});
  mocks.subscribeToReservationsByDateRange.mockImplementation(() => () => {});
  mocks.subscribeToAdminConfig.mockImplementation(() => () => {});
  mocks.subscribeToSpaceBlocks.mockImplementation(() => () => {});
  mocks.subscribeToRatings.mockImplementation(() => () => {});
  mocks.queryReservationsBySeries.mockResolvedValue([]);
});

afterEach(() => {
  optimisticOverlay.clearAll();
  clearSwrCache();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Navigation fluency black-box acceptance (SPEC.md & ORIGINAL_REQUEST.md)', () => {
  it('mounts ReservationModal immediately during series hydration, preserves in-progress edits, and unblocks series save once hydrated', () => {
    const recurringLead: Reservation = {
      ...baseReservation,
      id: 'series-lead-1',
      fecha: '2027-10-15',
      actividadRecurrente: 'Sí',
      tipoRecurrencia: 'semanal',
      serieRecurrente: 'serie-qa-1',
      diasSemana: 'viernes',
      fechaInicioRecurrencia: '2027-10-15',
      fechaFinRecurrencia: '2027-10-29',
    };
    const hydratedSibling: Reservation = {
      ...recurringLead,
      id: 'series-sibling-2',
      fecha: '2027-10-22',
    };

    const onSave = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      <ReservationModal
        isOpen
        onClose={vi.fn()}
        onSave={onSave}
        editingReservation={recurringLead}
        allReservations={[recurringLead]}
        availableSpaces={[roomA]}
        currentUser={adminUser}
        isSeriesHydrating
      />
    );

    expect(document.getElementById('reservation-modal-form')).toBeTruthy();
    const hydrationNotice = screen.getByText(/Cargando sesiones de la serie…/);
    expect(hydrationNotice.closest('[role="status"]')).toBeTruthy();

    const submitBtn = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Confirmar y guardar reserva de espacio',
    });
    expect(submitBtn.disabled).toBe(true);

    const descInput = document.getElementById('input-reserva-descripcion') as HTMLInputElement;
    fireEvent.change(descInput, { target: { value: 'Taller editado mientras hidrata' } });
    expect(descInput.value).toBe('Taller editado mientras hidrata');

    // Switching scope to single occurrence enables immediate save even while full series hydrates
    fireEvent.click(screen.getByRole('button', { name: /Solo esta fecha/i }));
    expect(submitBtn.disabled).toBe(false);

    // Switch back to series scope, then finish hydration with sibling loaded
    fireEvent.click(screen.getByRole('button', { name: /Toda la serie pendiente/i }));
    expect(submitBtn.disabled).toBe(true);

    rerender(
      <ReservationModal
        isOpen
        onClose={vi.fn()}
        onSave={onSave}
        editingReservation={recurringLead}
        allReservations={[recurringLead, hydratedSibling]}
        availableSpaces={[roomA]}
        currentUser={adminUser}
        isSeriesHydrating={false}
      />
    );

    expect(screen.queryByText(/Cargando sesiones de la serie…/)).toBeNull();
    expect((document.getElementById('input-reserva-descripcion') as HTMLInputElement).value).toBe(
      'Taller editado mientras hidrata'
    );
    expect(screen.queryByText(/cambió mientras editabas/i)).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Confirmar y guardar reserva de espacio' }).disabled
    ).toBe(false);
  });

  it('renders SpaceAvailabilityModal preliminary local preview before server confirmation and upgrades cleanly on confirm', async () => {
    const targetDate = '2027-11-20';
    localStorage.setItem('espacios_comunitarios_spaces_v2', JSON.stringify([roomA]));
    localStorage.setItem(
      'reservas_comunitarias_cache_v6',
      JSON.stringify([
        {
          ...baseReservation,
          id: 'cached-occ-1',
          fecha: targetDate,
          horaInicio: '10:00',
          horaFin: '12:00',
          espacio: 'SALA 2',
        },
      ])
    );

    let resolveSnapshot!: (snapshot: DistributionSnapshot) => void;
    mocks.loadDistributionSnapshot.mockImplementationOnce(
      () => new Promise<DistributionSnapshot>((resolve) => { resolveSnapshot = resolve; })
    );

    render(<SpaceAvailabilityModal initialDate={targetDate} onClose={vi.fn()} onReserve={vi.fn()} />);

    expect(screen.getByRole('status').textContent).toMatch(/Vista preliminar con datos locales/);
    expect(screen.getByText('08:30 - 10:00')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Reservar/ })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Imprimir' }).disabled).toBe(true);

    await act(async () => {
      resolveSnapshot({
        fecha: targetDate,
        loadedAt: '2027-11-20T12:00:00Z',
        spaces: [roomA],
        reservations: [],
        blocks: [],
        equipment: [],
      });
    });

    expect(screen.queryByText(/Vista preliminar con datos locales/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reservar SALA 2 de 08:30–22:00' })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Imprimir' }).disabled).toBe(false);
  });

  it('keeps DailyUsageView cached agenda visible while revalidating and guards unconfirmed free-slot booking', () => {
    const onNewSlot = vi.fn();
    const dayDate = new Date(2027, 9, 15, 12, 0, 0);

    const { rerender } = render(
      <ReservationVisualsProvider activityTypes={[]} reservations={[baseReservation]}>
        <DailyUsageView
          reservations={[baseReservation]}
          spaces={[roomA]}
          selectedDate={dayDate}
          onSelectReservation={vi.fn()}
          onNewReservationWithSlot={onNewSlot}
          agendaReadState="updating"
          isRevalidating
        />
      </ReservationVisualsProvider>
    );

    expect(screen.getByText('Taller Comunitario Inicial')).toBeTruthy();
    const statusBanner = screen.getByRole('status');
    expect(statusBanner.textContent).toMatch(/Actualizando disponibilidad de la agenda/);
    expect(statusBanner.textContent).toMatch(/horarios libres se habilitarán al confirmar/);

    fireEvent.click(screen.getByRole('button', { name: /Reservar SALA 2 a las 14:00/i }));
    expect(onNewSlot).not.toHaveBeenCalled();

    rerender(
      <ReservationVisualsProvider activityTypes={[]} reservations={[baseReservation]}>
        <DailyUsageView
          reservations={[baseReservation]}
          spaces={[roomA]}
          selectedDate={dayDate}
          onSelectReservation={vi.fn()}
          onNewReservationWithSlot={onNewSlot}
          agendaReadState="confirmed"
          isRevalidating={false}
        />
      </ReservationVisualsProvider>
    );

    expect(screen.queryByText(/Actualizando disponibilidad de la agenda/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Reservar SALA 2 a las 14:00/i }));
    expect(onNewSlot).toHaveBeenCalledWith('SALA 2', '2027-10-15', '14:00', '15:00');
  });

  it('rolls back optimistic single reservation creates, moves, and updates on 403/409/500 while preserving draft context', async () => {
    const confirmedRow: Reservation = { ...baseReservation, id: 'res-confirmed-1', version: 2 };
    let nextSnapshot!: (data: Reservation[], fromFirestore: boolean, revalidating?: boolean) => void;
    mocks.subscribeToReservations.mockImplementation((onData) => {
      nextSnapshot = onData;
      onData([confirmedRow], true, false);
      return () => {};
    });

    const toastCalls: Array<{ message: string; type?: string }> = [];
    const setIsModalOpen = vi.fn();
    const setEditingReservation = vi.fn();

    const { result } = renderHook(() => {
      const state = useReservationsState({ enabled: true, allowMaintenance: false });
      const crudProps: UseReservationCrudProps = {
        reservations: state.reservations,
        currentUser: adminUser,
        selectedReservation: null,
        setReservations: state.setReservations,
        triggerSyncToast: (message, type) => toastCalls.push({ message, type }),
        setIsReservationModalOpen: setIsModalOpen,
        setEditingReservation,
        setSelectedReservation: vi.fn(),
        setIsDetailModalOpen: vi.fn(),
        setIsDeleteModalOpen: vi.fn(),
        setDeleteTargetReservation: vi.fn(),
        setConflictReportData: vi.fn(),
        setIsDuplicating: vi.fn(),
        setPrefillDate: vi.fn(),
        setPrefillSpace: vi.fn(),
        setPrefillStartTime: vi.fn(),
        setPrefillEndTime: vi.fn(),
        requireAuth: (action) => action(),
      };
      return { state, crud: useReservationCrud(crudProps), nextSnapshot };
    });

    expect(result.current.state.reservations.map((r) => r.id)).toEqual(['res-confirmed-1']);

    // 1) Optimistic single create -> immediate modal close + projection -> 403 rollback + draft preserved
    const newCandidate: Reservation = {
      ...baseReservation,
      id: 'res-opt-create',
      horaInicio: '14:00',
      horaFin: '15:00',
      descripcion: 'Borrador optimista recuperable',
      version: 0,
    };
    let rejectCreate!: (err: Error) => void;
    mocks.saveReservation.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectCreate = reject; })
    );

    let createPromise!: Promise<boolean>;
    act(() => {
      createPromise = result.current.crud.handleCreateOrUpdate(newCandidate, false);
    });

    expect(setIsModalOpen).toHaveBeenCalledWith(false);
    expect(result.current.state.reservations.some((r) => r.id === 'res-opt-create')).toBe(true);

    // Background poll tick must not wipe the in-flight optimistic projection
    act(() => {
      nextSnapshot([confirmedRow], true, false);
    });
    expect(result.current.state.reservations.some((r) => r.id === 'res-opt-create')).toBe(true);

    const err403 = Object.assign(new Error('Permiso denegado (403)'), { status: 403 });
    await act(async () => {
      rejectCreate(err403);
      expect(await createPromise).toBe(false);
    });

    expect(result.current.state.reservations.map((r) => r.id)).toEqual(['res-confirmed-1']);
    expect(toastCalls.at(-1)?.type).toBe('error');
    const savedSummary = getActiveDraftSummary();
    expect(savedSummary).not.toBeNull();
    expect(savedSummary?.draft.formData.descripcion).toBe('Borrador optimista recuperable');

    // 2) Optimistic single move -> 409 ReservationVersionError rollback
    const serverCurrent: Reservation = { ...confirmedRow, version: 5, descripcion: 'Actualizada en servidor' };
    let rejectMove!: (err: Error) => void;
    mocks.commitReservationChanges.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectMove = reject; })
    );

    const movedTarget: Reservation = { ...confirmedRow, horaInicio: '16:00', horaFin: '17:00' };
    let movePromise!: Promise<boolean>;
    act(() => {
      movePromise = result.current.crud.handleMoveReservation(confirmedRow, movedTarget, 'single');
    });

    expect(result.current.state.reservations[0].horaInicio).toBe('16:00');

    const versionConflict = new ReservationWriteError(
      'Conflicto de versión (409)',
      { operationId: 'op-409', reservations: [], deletedIds: [], confirmedIds: [], pendingIds: [] },
      new ReservationVersionError(serverCurrent)
    );
    await act(async () => {
      rejectMove(versionConflict);
      expect(await movePromise).toBe(false);
    });

    expect(result.current.state.reservations[0].horaInicio).toBe('10:00');
    expect(toastCalls.at(-1)?.type).toBe('error');

    // 3) Optimistic cancel toggle -> 500 rollback
    let rejectUpdate!: (err: Error) => void;
    mocks.saveReservation.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectUpdate = reject; })
    );

    let updatePromise!: Promise<boolean>;
    act(() => {
      updatePromise = result.current.crud.handleUpdateReservation({ ...confirmedRow, estado: 'cancelada' });
    });

    expect(result.current.state.reservations[0].estado).toBe('cancelada');

    await act(async () => {
      rejectUpdate(Object.assign(new Error('Error interno 500'), { status: 500 }));
      expect(await updatePromise).toBe(false);
    });

    expect(result.current.state.reservations[0].estado).toBe('activa');
    expect(toastCalls.at(-1)).toMatchObject({ type: 'error', message: 'Error interno 500' });
  });

  it('optimistically toggles space activation in AdminView and rolls back with role="alert" on 403 failure without writing unconfirmed cache', async () => {
    mocks.subscribeToAdminConfig.mockImplementation((cb) => {
      cb({ spaces: [roomInactive], loanTypes: DEFAULT_LOAN_TYPES, activityTypes: [] });
      return () => {};
    });

    let rejectSave!: (err: Error) => void;
    mocks.saveSpaceItem.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectSave = reject; })
    );

    function AdminHarness() {
      const [toasts, setToasts] = useState<string[]>([]);
      const config = useAdminConfig(adminUser, (msg) => setToasts((prev) => [...prev, msg]), {
        equipmentEnabled: false,
      });
      return (
        <>
          <AdminView
            spaces={config.spaces}
            loanTypes={config.loanTypes}
            activityTypes={config.activityTypes}
            currentUser={adminUser}
            onSaveSpace={config.handleSaveSpace}
            onDeleteSpace={config.handleDeleteSpace}
            onSaveLoanType={config.handleSaveLoanType}
            onDeleteLoanType={config.handleDeleteLoanType}
            onSaveActivityType={config.handleSaveActivityType}
            onDeleteActivityType={config.handleDeleteActivityType}
            onResetDefaults={config.handleResetDefaults}
          />
          {toasts.map((t, i) => (
            <div key={i} data-testid="toast">{t}</div>
          ))}
        </>
      );
    }

    render(<AdminHarness />);

    const activateBtn = screen.getByRole('button', { name: /^Activar SALA QA$/ });
    fireEvent.click(activateBtn);

    // Immediate optimistic flip while request is in flight
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Desactivar SALA QA$/ })).toBeTruthy();
    });
    expect(localStorage.getItem('espacios_comunitarios_spaces_v2')).toBeNull();

    // 403 server rejection -> immediate rollback + accessible role="alert"
    await act(async () => {
      rejectSave(Object.assign(new Error('Cambio de prueba denegado'), { status: 403 }));
    });

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(/Cambio de prueba denegado/);
    });
    expect(screen.getByRole('button', { name: /^Activar SALA QA$/ })).toBeTruthy();
    expect(localStorage.getItem('espacios_comunitarios_spaces_v2')).toBeNull();
  });

  it('rolls back optimistic space block and rating mutations on 409/500 errors and propagates rejections', async () => {
    const initialBlock: SpaceBlock = {
      id: 'blk-init',
      espacio: 'SALA 2',
      fechaInicio: '2027-10-15',
      fechaFin: '2027-10-15',
      todoElDia: false,
      horaInicio: '09:00',
      horaFin: '10:00',
      motivo: 'Mantención',
      descripcion: 'Base',
      activo: true,
      createdAt: '2027-10-01T00:00:00Z',
    };
    mocks.subscribeToSpaceBlocks.mockImplementation((onData) => {
      onData([initialBlock], true);
      return () => {};
    });

    const blockToasts: Array<{ msg: string; type?: string }> = [];
    const { result: blockHook } = renderHook(() =>
      useSpaceBlocks({
        enabled: true,
        triggerSyncToast: (msg, type) => blockToasts.push({ msg, type }),
      })
    );
    expect(blockHook.current.spaceBlocks.map((b) => b.id)).toEqual(['blk-init']);

    let rejectBlockSave!: (err: Error) => void;
    mocks.saveSpaceBlock.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectBlockSave = reject; })
    );
    const newBlock: SpaceBlock = {
      ...initialBlock,
      id: 'blk-new',
      horaInicio: '13:00',
      horaFin: '14:00',
      motivo: 'Aseo',
    };

    let saveBlockPromise!: Promise<SpaceBlock>;
    act(() => {
      saveBlockPromise = blockHook.current.handleSaveBlock(newBlock);
    });
    expect(blockHook.current.spaceBlocks.map((b) => b.id)).toEqual(['blk-new', 'blk-init']);

    await act(async () => {
      rejectBlockSave(Object.assign(new Error('Error 500 guardando bloqueo'), { status: 500 }));
      await expect(saveBlockPromise).rejects.toThrow('Error 500 guardando bloqueo');
    });
    expect(blockHook.current.spaceBlocks.map((b) => b.id)).toEqual(['blk-init']);
    expect(blockToasts.at(-1)).toMatchObject({ type: 'error', msg: 'Error 500 guardando bloqueo' });

    // Rating optimistic save + rollback on 409
    const pastReservation: Reservation = {
      ...baseReservation,
      id: 'res-past-rate',
      tipoActividad: 'CUMPLEAÑOS',
      fecha: '2020-05-10',
      horaInicio: '10:00',
      horaFin: '11:00',
    };
    mocks.subscribeToRatings.mockImplementation((onData) => {
      onData([]);
      return () => {};
    });
    const { result: ratingHook } = renderHook(() =>
      useRatingsState([pastReservation], { enabled: true, automaticEmailEnabled: false })
    );
    expect(ratingHook.current.ratings).toEqual([]);

    let rejectRatingSave!: (err: Error) => void;
    mocks.saveSpaceRating.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectRatingSave = reject; })
    );
    const candidateRating: SpaceRating = {
      id: 'rat-1',
      reservationId: pastReservation.id,
      espacio: 'SALA 2',
      fecha: pastReservation.fecha,
      tipoActividad: pastReservation.tipoActividad,
      responsable: pastReservation.responsable,
      esCumpleanos: false,
      auxiliarName: 'Admin QA',
      puntajeGeneral: 5,
      limpieza: 5,
      puntualidad: 5,
      cuidadoInstalaciones: 5,
      comportamiento: 5,
      huboDanos: false,
      dejoBasura: false,
      excedioHorario: false,
      observaciones: 'Excelente',
      createdAt: '2020-05-10T12:00:00Z',
    };

    let saveRatingPromise!: Promise<void>;
    act(() => {
      saveRatingPromise = ratingHook.current.handleSaveRating(candidateRating, pastReservation);
    });
    expect(ratingHook.current.ratings.map((r) => r.id)).toEqual(['rat-1']);

    await act(async () => {
      rejectRatingSave(Object.assign(new Error('Conflicto de evaluación 409'), { status: 409 }));
      await expect(saveRatingPromise).rejects.toThrow('Conflicto de evaluación 409');
    });
    expect(ratingHook.current.ratings).toEqual([]);
  });

  it('clears clientCacheRegistry and optimisticOverlay on auth-session-changed and keeps localStorage cache unconfirmed', () => {
    // Seed localStorage caches before mounting hooks
    localStorage.setItem('reservas_comunitarias_cache_v6', JSON.stringify([baseReservation]));
    localStorage.setItem(
      'ccd_bloqueos_espacios_cache_v1',
      JSON.stringify([
        {
          id: 'blk-cached',
          espacio: 'SALA 2',
          fechaInicio: '2027-10-15',
          fechaFin: '2027-10-15',
          todoElDia: true,
          motivo: 'Mantención',
          descripcion: '',
          activo: true,
          createdAt: '2027-10-01T00:00:00Z',
        },
      ])
    );

    let emitReservations!: (data: Reservation[], isFromFirestore: boolean, revalidating?: boolean) => void;
    mocks.subscribeToReservationsByDateRange.mockImplementation((_s, _e, onData) => {
      emitReservations = onData;
      onData([baseReservation], false, true);
      return () => {};
    });
    let emitBlocks!: (blocks: SpaceBlock[], serverConfirmed: boolean) => void;
    mocks.subscribeToSpaceBlocks.mockImplementation((onData) => {
      emitBlocks = onData;
      onData(JSON.parse(localStorage.getItem('ccd_bloqueos_espacios_cache_v1') || '[]'), false);
      return () => {};
    });

    const { result: resHook } = renderHook(() =>
      useReservationsState({
        enabled: true,
        dateRange: { startDate: '2027-10-01', endDate: '2027-10-31' },
        allowMaintenance: false,
      })
    );
    const { result: blkHook } = renderHook(() => useSpaceBlocks({ enabled: true }));

    // Cached records render immediately, while readiness stays strictly false until server confirms
    expect(resHook.current.reservations).toHaveLength(1);
    expect(resHook.current.isReadScopeReady).toBe(false);
    expect(blkHook.current.spaceBlocks).toHaveLength(1);
    expect(blkHook.current.isBlocksReadReady).toBe(false);

    // Server confirmation flips readiness to true
    act(() => {
      emitReservations([baseReservation], true, false);
      emitBlocks(blkHook.current.spaceBlocks, true);
    });
    expect(resHook.current.isReadScopeReady).toBe(true);
    expect(blkHook.current.isBlocksReadReady).toBe(true);

    // Initialize browser gateway poller listener + populate SWR cache + optimistic overlay
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ success: true, results: [{ version: '1', docs: [] }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );
    localStorage.setItem('espacios_auth_token_v2', 'qa.token');
    const unsubBrowser = browserOnSnapshot(browserCollection({ type: 'firestore' } as any, 'reservas') as any, () => {});

    writeSwrCache('planning-snapshot:2027-10-15:2027-10-15', [{ date: '2027-10-15', rooms: [] }]);
    writeSwrCache('admin-inventory', [{ id: 'inv-1' }]);
    optimisticOverlay.applyReservationPatch({
      opId: 'session-leak-check',
      upserts: [{ ...baseReservation, id: 'opt-pending-leak' }],
      deletedIds: [],
    });

    expect(readSwrCache('planning-snapshot:2027-10-15:2027-10-15')).not.toBeNull();
    expect(readSwrCache('admin-inventory')).not.toBeNull();
    expect(optimisticOverlay.isPendingReservation('opt-pending-leak')).toBe(true);

    act(() => {
      window.dispatchEvent(new Event('auth-session-changed'));
    });

    expect(readSwrCache('planning-snapshot:2027-10-15:2027-10-15')).toBeNull();
    expect(readSwrCache('admin-inventory')).toBeNull();
    expect(optimisticOverlay.isPendingReservation('opt-pending-leak')).toBe(false);

    unsubBrowser();
  });
});
