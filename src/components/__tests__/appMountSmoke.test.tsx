// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../../App';
import { ErrorBoundary } from '../ErrorBoundary';
import * as authService from '../../services/authService';
import * as browserSession from '../../services/browserSession';
import * as reservationService from '../../services/reservationService';
import * as useReservationsStateModule from '../../hooks/useReservationsState';
import * as useSpaceBlocksModule from '../../hooks/useSpaceBlocks';
import * as useAdminConfigModule from '../../hooks/useAdminConfig';
import * as useRatingsStateModule from '../../hooks/useRatingsState';
import * as useReservationAlertsModule from '../../hooks/useReservationAlerts';
import * as useReservationCrudModule from '../../hooks/useReservationCrud';
import * as useReservationAutosaveModule from '../../hooks/useReservationAutosave';
import { getChileLocalDateString } from '../../utils/dateUtils';
import type { Reservation, SpaceInfo } from '../../types';

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });

  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('mounts App inside ErrorBoundary without TDZ or runtime errors', async () => {
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );

  expect(screen.queryByText('Ocurrió un problema al cargar esta sección.')).toBeNull();
  expect(screen.queryByText(/Cannot access '.*' before initialization/i)).toBeNull();
  expect(screen.getByText('Gestión de Espacios')).toBeTruthy();
  expect(screen.getByText('Acceso Autenticado')).toBeTruthy();

  const boundaryErrors = consoleErrorSpy.mock.calls.filter((args) =>
    args.some((arg) => String(arg).includes('Uncaught React Error in ErrorBoundary')),
  );
  expect(boundaryErrors).toHaveLength(0);

  consoleErrorSpy.mockRestore();
});

it('mounts secondary views, DailyUsageView, ImportExportModal, and recurring ReservationModal without blocking gates when cached data exists', async () => {
  const adminUser: authService.AuthUser = {
    username: 'admin',
    name: 'Admin QA',
    role: 'Administrador',
    initials: 'AQ',
    avatarColor: 'bg-blue-700',
    isMasterAdmin: true,
    canCreateReservations: true,
    canEditReservations: true,
    canDeleteReservations: true,
  };
  const space: SpaceInfo = {
    id: 'AUDITORIO',
    name: 'AUDITORIO',
    category: 'General',
    iconName: 'Layers',
    color: '#0284c7',
    description: '',
    activo: true,
  };
  const todayIso = getChileLocalDateString();
  const recurringReservation: Reservation = {
    id: 'rsv-rec-1',
    fecha: todayIso,
    horaInicio: '10:00',
    horaFin: '11:00',
    espacio: 'AUDITORIO',
    descripcion: 'Taller Recurrente M2',
    responsable: 'Equipo QA',
    tipoActividad: 'TALLER CCD',
    actividadRecurrente: 'Sí',
    serieRecurrente: 'SERIE-M2',
    estado: 'activa',
  };

  authService.saveAuthUser(adminUser, 3600_000, {
    token: 'payload.signature',
    expiresAt: Date.now() + 3600_000,
  });
  vi.spyOn(authService, 'getStoredAuthUser').mockReturnValue(adminUser);
  vi.spyOn(authService, 'getAuthSessionToken').mockReturnValue('payload.signature');
  vi.spyOn(authService, 'getSessionRemainingMs').mockReturnValue(3600_000);
  vi.spyOn(browserSession, 'isSupportedBrowserSessionToken').mockReturnValue(true);
  vi.spyOn(useReservationsStateModule, 'useReservationsState').mockReturnValue({
    reservations: [recurringReservation],
    setReservations: vi.fn(),
    isFirebaseConnected: true,
    setIsFirebaseConnected: vi.fn(),
    isFirebaseSyncing: true,
    setIsFirebaseSyncing: vi.fn(),
    lastSyncTime: Date.now(),
    setLastSyncTime: vi.fn(),
    isInitialLoading: false,
    isHistoricalLoading: false,
    syncStatusToast: null,
    setSyncStatusToast: vi.fn(),
    triggerSyncToast: vi.fn(),
    loadHistoricalMonth: vi.fn().mockResolvedValue([]),
    loadHistoricalRange: vi.fn().mockResolvedValue([]),
    isReadScopeReady: false,
    readError: false,
    readErrorMessage: null,
    readErrorCode: null,
    isRetryingRead: false,
    retryRead: vi.fn(),
  });
  vi.spyOn(useSpaceBlocksModule, 'useSpaceBlocks').mockReturnValue({
    spaceBlocks: [],
    setSpaceBlocks: vi.fn(),
    isBlocksReadReady: false,
    blocksReadError: false,
    retryBlocksRead: vi.fn(),
    handleSaveBlock: vi.fn(),
    handleSaveBlocksBatch: vi.fn(),
    handleDeleteBlock: vi.fn(),
  } as any);
  vi.spyOn(useAdminConfigModule, 'useAdminConfig').mockReturnValue({
    spaces: [space],
    loanTypes: [],
    activityTypes: [],
    equipment: [],
    userAccounts: [],
    setUserAccounts: vi.fn(),
    handleSaveSpace: vi.fn(),
    handleDeleteSpace: vi.fn(),
    handleReorderSpaces: vi.fn(),
    handleSaveLoanType: vi.fn(),
    handleDeleteLoanType: vi.fn(),
    handleSaveActivityType: vi.fn(),
    handleDeleteActivityType: vi.fn(),
    handleSaveEquipment: vi.fn(),
    handleDeleteEquipment: vi.fn(),
    handleResetEquipment: vi.fn(),
    handleResetDefaults: vi.fn(),
    handleSaveUser: vi.fn(),
    handleDeleteUser: vi.fn(),
    handleResetUsers: vi.fn(),
  } as any);
  vi.spyOn(useRatingsStateModule, 'useRatingsState').mockReturnValue({
    ratings: [],
    setRatings: vi.fn(),
    handleSaveRating: vi.fn(),
    handleDeleteRating: vi.fn(),
    checkRatingAllowed: vi.fn(() => ({ allowed: true })),
  } as any);
  vi.spyOn(useReservationAlertsModule, 'useReservationAlerts').mockReturnValue({
    today: '2026-10-10',
    importantReservations: [],
    replacementReservations: [],
    pendingReservations: [],
    pendingReservationsReady: true,
  });
  vi.spyOn(reservationService, 'queryReservationsBySeries').mockImplementation(() => new Promise(() => {}));

  render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );

  // Switch to secondary view (Espacios) while generalDataPending is true -> no blank <main>
  const spacesTab = document.getElementById('nav-header-tab-spaces') as HTMLElement;
  fireEvent.click(spacesTab);
  expect(spacesTab.getAttribute('aria-current')).toBe('page');
  await waitFor(() => {
    expect(screen.getByText('AUDITORIO')).toBeTruthy();
  });

  // Open ImportExportModal while generalDataPending is true -> mounts immediately
  fireEvent.click(screen.getByLabelText('Menú de herramientas del sistema'));
  fireEvent.click(screen.getByRole('button', { name: 'Importar, exportar y respaldos' }));
  await waitFor(() => {
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  fireEvent.keyDown(window, { key: 'Escape' });
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Switch back to Agenda -> Día while agendaReadState !== 'confirmed' -> DailyUsageView stays mounted
  fireEvent.click(document.getElementById('nav-header-tab-agenda') as HTMLElement);
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Día' })).toBeTruthy();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Día' }));
  await waitFor(() => {
    expect(screen.getByText('AUDITORIO')).toBeTruthy();
  });

  // Clicking free-slot / new reservation in DailyUsageView while unconfirmed is guarded
  const timelineFreeSlot = document.querySelector('[data-calendar-start]');
  if (timelineFreeSlot) {
    fireEvent.click(timelineFreeSlot);
    expect(document.getElementById('reservation-modal-form')).toBeNull();
  }

  // Open a recurring reservation for editing while series query never resolves -> ReservationModal mounts immediately
  fireEvent.click(screen.getByRole('button', { name: 'Mes' }));
  await waitFor(() => {
    expect(screen.getByText(/Taller Recurrente M2/i)).toBeTruthy();
  });
  fireEvent.click(screen.getByText(/Taller Recurrente M2/i));
  await waitFor(() => {
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  fireEvent.click(screen.getByRole('button', { name: /Editar/i }));
  await waitFor(() => {
    expect(document.getElementById('reservation-modal-form')).toBeTruthy();
  });
});

it('renders a dismissible role="alert" banner for crudErrorAlert and updates activeDraft on reservation-draft-updated', async () => {
  const adminUser: authService.AuthUser = {
    username: 'admin',
    name: 'Admin QA',
    role: 'Administrador',
    initials: 'AQ',
    avatarColor: 'bg-blue-700',
    isMasterAdmin: true,
    canCreateReservations: true,
    canEditReservations: true,
    canDeleteReservations: true,
  };
  authService.saveAuthUser(adminUser, 3600_000, {
    token: 'payload.signature',
    expiresAt: Date.now() + 3600_000,
  });
  vi.spyOn(authService, 'getStoredAuthUser').mockReturnValue(adminUser);
  vi.spyOn(authService, 'getAuthSessionToken').mockReturnValue('payload.signature');
  vi.spyOn(authService, 'getSessionRemainingMs').mockReturnValue(3600_000);
  vi.spyOn(browserSession, 'isSupportedBrowserSessionToken').mockReturnValue(true);
  vi.spyOn(useReservationsStateModule, 'useReservationsState').mockReturnValue({
    reservations: [],
    setReservations: vi.fn(),
    isFirebaseConnected: true,
    setIsFirebaseConnected: vi.fn(),
    isFirebaseSyncing: false,
    setIsFirebaseSyncing: vi.fn(),
    lastSyncTime: Date.now(),
    setLastSyncTime: vi.fn(),
    isInitialLoading: false,
    isHistoricalLoading: false,
    syncStatusToast: null,
    setSyncStatusToast: vi.fn(),
    triggerSyncToast: vi.fn(),
    loadHistoricalMonth: vi.fn().mockResolvedValue([]),
    loadHistoricalRange: vi.fn().mockResolvedValue([]),
    isReadScopeReady: true,
    readError: false,
    readErrorMessage: null,
    readErrorCode: null,
    isRetryingRead: false,
    retryRead: vi.fn(),
  });
  vi.spyOn(useSpaceBlocksModule, 'useSpaceBlocks').mockReturnValue({
    spaceBlocks: [],
    setSpaceBlocks: vi.fn(),
    isBlocksReadReady: true,
    blocksReadError: false,
    retryBlocksRead: vi.fn(),
    handleSaveBlock: vi.fn(),
    handleSaveBlocksBatch: vi.fn(),
    handleDeleteBlock: vi.fn(),
  } as any);
  vi.spyOn(useAdminConfigModule, 'useAdminConfig').mockReturnValue({
    spaces: [],
    loanTypes: [],
    activityTypes: [],
    equipment: [],
    userAccounts: [],
    setUserAccounts: vi.fn(),
    handleSaveSpace: vi.fn(),
    handleDeleteSpace: vi.fn(),
    handleReorderSpaces: vi.fn(),
    handleSaveLoanType: vi.fn(),
    handleDeleteLoanType: vi.fn(),
    handleSaveActivityType: vi.fn(),
    handleDeleteActivityType: vi.fn(),
    handleSaveEquipment: vi.fn(),
    handleDeleteEquipment: vi.fn(),
    handleResetEquipment: vi.fn(),
    handleResetDefaults: vi.fn(),
    handleSaveUser: vi.fn(),
    handleDeleteUser: vi.fn(),
    handleResetUsers: vi.fn(),
  } as any);
  vi.spyOn(useRatingsStateModule, 'useRatingsState').mockReturnValue({
    ratings: [],
    setRatings: vi.fn(),
    handleSaveRating: vi.fn(),
    handleDeleteRating: vi.fn(),
    checkRatingAllowed: vi.fn(() => ({ allowed: true })),
  } as any);
  vi.spyOn(useReservationAlertsModule, 'useReservationAlerts').mockReturnValue({
    today: getChileLocalDateString(),
    importantReservations: [],
    replacementReservations: [],
    pendingReservations: [],
    pendingReservationsReady: true,
  });

  const clearCrudErrorAlert = vi.fn();
  const realCrud = useReservationCrudModule.useReservationCrud;
  let mockedError: string | null = 'No se pudo confirmar la reserva en el servidor.';
  vi.spyOn(useReservationCrudModule, 'useReservationCrud').mockImplementation((props) => {
    const res = realCrud(props);
    return {
      ...res,
      crudErrorAlert: mockedError,
      clearCrudErrorAlert,
    };
  });

  let draftSummary: useReservationAutosaveModule.ActiveDraftSummary | null = null;
  vi.spyOn(useReservationAutosaveModule, 'getActiveDraftSummary').mockImplementation(() => draftSummary);

  const { rerender } = render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );

  const alertBanner = screen.getByRole('alert');
  expect(alertBanner.textContent).toContain('No se pudo confirmar la reserva en el servidor.');
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar alerta de error' }));
  expect(clearCrudErrorAlert).toHaveBeenCalledOnce();

  mockedError = null;
  rerender(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
  expect(document.getElementById('crud-error-alert-banner')).toBeNull();

  // Rollback restores draft and dispatches reservation-draft-updated
  draftSummary = {
    key: 'ccd_reservation_draft_create',
    savedAt: Date.now(),
    timeAgo: 'hace un momento',
    summaryLabel: 'Taller Rollback',
    isEditing: false,
    draft: {
      version: 1,
      savedAt: Date.now(),
      contextKey: 'ccd_reservation_draft_create',
      isEditing: false,
      isDuplicating: false,
      summaryLabel: 'Taller Rollback',
      formData: { descripcion: 'Taller Rollback' },
      bookingMode: 'single',
      specificDates: [],
      selectedDays: [],
      recurrenceStartDate: '',
      recurrenceEndDate: '',
      useCustomSchedulesPerDate: false,
      dateSchedules: {},
      useCustomSchedulesPerDay: false,
      daySchedules: {},
      enableSingleSecondSpace: false,
      singleSecondSpace: '',
      singleSecondStartTime: '',
      singleSecondEndTime: '',
    },
  };
  act(() => {
    window.dispatchEvent(new Event('reservation-draft-updated'));
  });
  await waitFor(() => {
    expect(document.getElementById('app-active-draft-banner')).toBeTruthy();
    expect(screen.getByText(/Taller Rollback/)).toBeTruthy();
  });

  // Commit clears draft and dispatches reservation-draft-updated
  draftSummary = null;
  act(() => {
    window.dispatchEvent(new Event('reservation-draft-updated'));
  });
  await waitFor(() => {
    expect(document.getElementById('app-active-draft-banner')).toBeNull();
  });
});
