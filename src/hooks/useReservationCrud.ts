import { selectReservationsToDelete } from '../utils/reservationDeletion';
import {
  ACTIVE_CONTEXT_KEY,
  getDraftStorageKey,
  getStoredDraft,
  removeStoredDraft,
  type AutosavedReservationDraft
} from './useReservationAutosave';
import type { DeleteScope } from '../types';
import { useCallback, useRef, useState } from 'react';
import { addWeeks, format, parseISO } from 'date-fns';
import { Reservation, BatchUpdateInfo, isSingleDayMultiSpaceReservation, SpaceBlock, SpaceInfo, EquipmentItem } from '../types';
import { normalizeSpaceName, SPACES_LIST } from '../data/spacesData';
import {
  canRecordAttendance,
  canRequestDeletion,
  validateReservationBusinessRules
} from '../utils/businessRulesEngine';
import { humanizeSystemError, sanitizeDraftForLocalStorage } from '../utils/humanErrorPrevention';
import { buildReplacementBatch, preserveReplacementExceptions, setReplacementActive } from '../utils/reservationReplacement';
import { buildMergedReservation } from '../utils/mergeReservations';
import { applyChangedSeriesFields, scopedScheduleSlots } from '../utils/recurringSchedule';
import { calculateEquipmentAvailability, getStoredEquipment } from '../services/equipmentService';
import { buildReservationMoveBatch, getSeriesEditStartDate, type RecurringMoveScope } from '../utils/recurringEdits';
import { getChileLocalDateString } from '../utils/dateUtils';
import { generateSecureId, normalizeReservationInput } from '../utils/dataNormalization';
import { checkLoanScheduleLimit } from '../utils/validationUtils';
import {
  saveReservation,
  commitReservationChanges,
  fetchReservationById,
  queryReservationsBySeries,
  queryReservationsForDayDeletion,
  getLocalCache,
  ReservationWriteError,
  ReservationVersionError,
  saveReservationsBatch,
  deleteReservationById,
  deleteSeriesByRecurrenteId,
  seedAllToFirestore,
  deleteAllHolidayReservations,
  deleteHalfDayAfternoonReservations,
  getDeletedIds,
  hasReservationMaterialChange,
  hasReservationOccupancyChange,
  compareReservationsByDate
} from '../services/reservationService';
import type { ManualHalfDayConfig } from '../utils/holidayUtils';
import { optimisticOverlay } from '../services/optimisticOverlay';
import { recordAuditEntry, computeReservationDiff } from '../services/auditLogService';
import { notifyTopamiento, notifyImportantActivity, notifyReplacementActivity } from '../services/notificationService';
import {
  checkSingleConflict,
  detectBatchConflicts,
  formatConflictMessage,
  DetectedConflictDetail,
  isReservationActiveForAvailability
} from '../utils/conflictDetector';
import { getTimeIntervalsForReservation } from '../utils/conflictDetector';
import { findMaintenanceBlockConflicts, formatBlockConflictMessage } from '../utils/conflictDetector';
import {
  AuthUser,
  isCoordinatorOrAdmin,
  userCanCreateReservations,
  userCanEditReservations,
  userCanDeleteReservations
} from '../services/authService';

const inMemoryPreservedDrafts = new Map<string, AutosavedReservationDraft>();

export interface UseReservationCrudProps {
  spaceBlocks?: readonly SpaceBlock[];
  spaces?: readonly SpaceInfo[];
  equipmentList?: readonly EquipmentItem[];
  reservations: Reservation[];
  setReservations: React.Dispatch<React.SetStateAction<Reservation[]>>;
  currentUser: AuthUser | null;
  triggerSyncToast: (message: string, type?: 'success' | 'info' | 'error' | 'warning') => void;
  setIsReservationModalOpen: (open: boolean) => void;
  setEditingReservation: (res: Reservation | null) => void;
  setSelectedReservation: (res: Reservation | null) => void;
  setIsDetailModalOpen: (open: boolean) => void;
  setIsDeleteModalOpen: (open: boolean) => void;
  setDeleteTargetReservation: (res: Reservation | null) => void;
  setConflictReportData: React.Dispatch<React.SetStateAction<{
    isOpen: boolean;
    savedCount: number;
    conflicts: DetectedConflictDetail[];
  }>>;
  setIsDuplicating: (duplicating: boolean) => void;
  setPrefillDate: (val: string) => void;
  setPrefillSpace: (val: string) => void;
  setPrefillStartTime: (val: string) => void;
  setPrefillEndTime: (val: string) => void;
  selectedReservation: Reservation | null;
  requireAuth: (action: () => void, description?: string) => void;
  setIsFirebaseSyncing?: React.Dispatch<React.SetStateAction<boolean>>;
  setIsFirebaseConnected?: React.Dispatch<React.SetStateAction<boolean>>;
  setLastSyncTime?: React.Dispatch<React.SetStateAction<number | null>>;
}

export interface UseReservationCrudReturn {
  handleMoveReservation: (
    original: Reservation,
    target: Reservation,
    scope: RecurringMoveScope,
    options?: { suppressSuccessToast?: boolean }
  ) => Promise<boolean>;
  handleCreateOrUpdate: (
    reserva: Reservation,
    generateSeries?: boolean,
    seriesDates?: (string | { fecha: string; horaInicio?: string; horaFin?: string; espacio?: string; terminaDiaSiguiente?: boolean; cantidadTortas?: number })[],
    updateWholeSeries?: boolean,
    batchUpdateInfo?: BatchUpdateInfo,
    allowConflictOverride?: boolean,
    allowBirthdayLimitOverride?: boolean
  ) => Promise<boolean>;
  handleDelete: (id: string, isSeries?: boolean, seriesId?: string, selection?: Reservation[]) => Promise<void>;
  handleDeleteDay: (fecha: string, selection: readonly Reservation[]) => Promise<void>;
  handleConfirmDeleteSingle: (id: string) => Promise<void>;
  handleConfirmDeleteSeries: (seriesId: string) => Promise<void>;
  handleConfirmDeleteScope: (reservation: Reservation, scope: DeleteScope, selection: Reservation[], motivo?: string) => Promise<void>;
  handleRequestDelete: (reserva: Reservation) => void;
  handleSubmitDeleteRequest: (
    reservation: Reservation,
    motivo?: string,
    isSeries?: boolean,
    seriesId?: string,
    scope?: DeleteScope,
    reviewedSelection?: Reservation[]
  ) => Promise<void>;
  handleAuthorizeDelete: (reservation: Reservation) => Promise<void>;
  handleRejectDeleteRequest: (reservation: Reservation) => Promise<void>;
  handleClearParticipants: (reserva: Reservation) => Promise<void>;
  handleQuickToggleRealizada: (reserva: Reservation) => Promise<Reservation | null>;
  handleSyncAllToFirebase: () => Promise<any>;
  handleImportReservations: (importedList: Reservation[]) => Promise<void>;
  handleDeleteAllHolidays: () => Promise<{ deletedCount: number }>;
  handleDeleteHalfDayAfternoonReservations: (
    extraManual?: readonly ManualHalfDayConfig[]
  ) => Promise<{ deletedCount: number; deletedReservations: Reservation[] }>;
  handleDuplicateReservation: (sourceReserva: Reservation) => void;
  handleMergeReservations: (targetReservationId: string, sourceReservationIds: string[]) => Promise<boolean>;
  handleUpdateReservation: (updated: Reservation) => Promise<boolean>;
  handleSetReplacementActive: (selected: Reservation, active: boolean) => Promise<void>;
  crudErrorAlert: string | null;
  clearCrudErrorAlert: () => void;
}

export function useReservationCrud({
  spaceBlocks = [],
  spaces = SPACES_LIST,
  equipmentList,
  reservations,
  setReservations,
  currentUser,
  triggerSyncToast,
  setIsReservationModalOpen,
  setEditingReservation,
  setSelectedReservation,
  setIsDetailModalOpen,
  setIsDeleteModalOpen,
  setDeleteTargetReservation,
  setConflictReportData,
  setIsDuplicating,
  setPrefillDate,
  setPrefillSpace,
  setPrefillStartTime,
  setPrefillEndTime,
  selectedReservation,
  requireAuth,
  setIsFirebaseSyncing,
  setIsFirebaseConnected,
  setLastSyncTime
}: UseReservationCrudProps): UseReservationCrudReturn {

  const [crudErrorAlert, setCrudErrorAlert] = useState<string | null>(null);
  const clearCrudErrorAlert = useCallback(() => setCrudErrorAlert(null), []);
  const inFlightSubmissions = useRef(new Set<string>());
  const optimisticOpSeq = useRef(0);
  const deleteSelection = useRef<Reservation[]>([]);
  const dayDeleteInFlight = useRef(false);
  const safeAudit: typeof recordAuditEntry = async (...args) => {
    try { return await recordAuditEntry(...args); }
    catch (error) {
      console.error('Auditoría pendiente de sincronización:', error);
      triggerSyncToast('Los datos se guardaron. No se pudo completar la auditoría.', 'warning');
      return undefined as any;
    }
  };

  const applyConfirmed = (result: Awaited<ReturnType<typeof commitReservationChanges>>) => {
    setReservations(prev => {
      const map = new Map(prev.map(r => [r.id, r]));
      result.deletedIds.forEach(id => map.delete(id));
      result.reservations.forEach(r => map.set(r.id, r));
      return [...map.values()].sort(compareReservationsByDate);
    });
    if (selectedReservation) {
      const updatedSelected = result.reservations.find(r => r.id === selectedReservation.id);
      if (updatedSelected) {
        setSelectedReservation(updatedSelected);
      }
    }
  };

  const getCatalogSpaces = (): readonly SpaceInfo[] =>
    spaces && spaces.length > 0 ? spaces : SPACES_LIST;
  const getCatalogEquipment = (): readonly EquipmentItem[] =>
    equipmentList && equipmentList.length > 0 ? equipmentList : getStoredEquipment();

  const handleRequestDelete = useCallback((reserva: Reservation) => {
    if (reserva.estado === 'eliminada') {
      triggerSyncToast('Esta reserva ya fue eliminada.', 'warning');
      return;
    }
    const series = reserva.serieRecurrente || reserva.recurrenteId;
    const targets = series ? reservations.filter(r => r.serieRecurrente === series || r.recurrenteId === series) : [];
    deleteSelection.current = structuredClone([...targets.filter(r => r.id !== reserva.id), reserva]);
    setDeleteTargetReservation(reserva);
    setIsDeleteModalOpen(true);
  }, [reservations, setDeleteTargetReservation, setIsDeleteModalOpen, triggerSyncToast]);

  const handleDelete = useCallback(async (id: string, isSeries?: boolean, seriesId?: string, selection?: Reservation[]) => {
    if (!userCanDeleteReservations(currentUser)) {
      const target = reservations.find((r) => r.id === id || (seriesId && (r.serieRecurrente === seriesId || r.recurrenteId === seriesId)));
      if (target) {
        handleRequestDelete(target);
        return;
      }
      triggerSyncToast('Permiso denegado: No tienes autorización para eliminar reservas directamente (gestión controlada por Cristian Shute).', 'error');
      return;
    }

    const selected = selection || reservations.map(r => selectedReservation?.id === r.id ? selectedReservation : r);
    let remoteSeriesRows: Reservation[] = [];
    if (isSeries && seriesId) {
      remoteSeriesRows = await queryReservationsBySeries(seriesId);
    }
    const mergedPool = [...new Map([...getLocalCache(), ...selected, ...remoteSeriesRows].map(r => [r.id, r])).values()];
    const targets = isSeries && seriesId
      ? mergedPool.filter(r => (r.serieRecurrente === seriesId || r.recurrenteId === seriesId) && r.estado !== 'eliminada')
      : mergedPool.filter(r => r.id === id);
    const deleteIds = targets.length ? targets.map(r => r.id) : [id];
    const expectedVersions = targets.length
      ? Object.fromEntries(targets.map(r => [r.id, r.version || 0]))
      : { [id]: mergedPool.find(r => r.id === id)?.version || 0 };
    const useOptimisticSingleDelete = !isSeries;
    const prevSelected = selectedReservation;
    const wasDetailOpen = Boolean(prevSelected && deleteIds.includes(prevSelected.id));
    const handle = useOptimisticSingleDelete
      ? optimisticOverlay.applyReservationPatch({
          opId: `res:delete:${id}:${++optimisticOpSeq.current}`,
          upserts: [],
          deletedIds: deleteIds,
        })
      : null;
    if (useOptimisticSingleDelete) {
      setCrudErrorAlert(null);
      setIsReservationModalOpen(false);
      setEditingReservation(null);
      if (wasDetailOpen) {
        setIsDetailModalOpen(false);
        setSelectedReservation(null);
      }
    }
    try {
      const confirmed = await commitReservationChanges([], { deletedIds: deleteIds, expectedVersions });
      applyConfirmed(confirmed);
      handle?.commit();
      deleteIds.forEach(delId => removeStoredDraft(getDraftStorageKey({ id: delId } as Reservation, false)));
      setIsReservationModalOpen(false);
      setEditingReservation(null);
      if (selectedReservation && deleteIds.includes(selectedReservation.id)) { setIsDetailModalOpen(false); setSelectedReservation(null); }
      triggerSyncToast('Eliminación confirmada.', 'success');
      void safeAudit({ action: isSeries ? 'DELETE_SERIES' : 'DELETE', description: `Eliminadas ${deleteIds.length} reservas`, reservaId: seriesId || id, user: currentUser, previousState: isSeries ? targets : targets[0] });
    } catch (err: any) {
      handle?.rollback();
      if (useOptimisticSingleDelete && wasDetailOpen && prevSelected) {
        setSelectedReservation(prevSelected);
        setIsDetailModalOpen(true);
      }
      const errMsg = humanizeSystemError(err, { operation: 'eliminar la reserva', dataPreserved: false });
      setCrudErrorAlert(errMsg);
      triggerSyncToast(errMsg, 'error');
      throw err;
    }
  }, [currentUser, reservations, selectedReservation, setReservations, setIsDetailModalOpen, setSelectedReservation, setIsReservationModalOpen, setEditingReservation, triggerSyncToast, handleRequestDelete]);

  const handleDeleteDay = useCallback(async (fecha: string, selection: readonly Reservation[]) => {
    if (!userCanDeleteReservations(currentUser)) {
      throw new Error('No tienes permiso para eliminar reservas.');
    }
    if (dayDeleteInFlight.current) throw new Error('La eliminación del día ya está en curso.');
    if (!selection.length || selection.some(row => row.fecha !== fecha) ||
      new Set(selection.map(row => row.id)).size !== selection.length) {
      throw new Error('Consulta nuevamente las reservas del día antes de eliminarlas.');
    }
    dayDeleteInFlight.current = true;
    // Keep the reviewed versions: a refreshed calendar must never silently expand deletion.
    const targets = structuredClone([...selection]);
    let confirmedIds: string[] = [];
    const applyDeletion = (result: Awaited<ReturnType<typeof commitReservationChanges>>) => {
      confirmedIds = [...new Set([...confirmedIds, ...result.deletedIds])];
      applyConfirmed(result);
      if (selectedReservation && result.deletedIds.includes(selectedReservation.id)) {
        setIsDetailModalOpen(false);
        setSelectedReservation(null);
      }
    };
    try {
      const current = await queryReservationsForDayDeletion(fecha);
      const reviewed = new Map(targets.map(row => [row.id, row.version || 0]));
      const currentById = new Map(current.map(row => [row.id, row]));
      if (targets.some(row => !currentById.has(row.id) ||
        reviewed.get(row.id) !== (currentById.get(row.id)!.version || 0))) {
        throw new Error('Las reservas seleccionadas cambiaron. Consulta nuevamente y confirma la selección actualizada.');
      }
      applyDeletion(await commitReservationChanges([], {
        deletedIds: targets.map(row => row.id),
        expectedVersions: Object.fromEntries(reviewed),
        onProgress: applyDeletion,
      }));
      triggerSyncToast(`Eliminadas ${confirmedIds.length} reservas del ${fecha.split('-').reverse().join('/')}.`, 'success');
    } catch (error) {
      if (error instanceof ReservationWriteError) applyDeletion(error.result);
      const message = error instanceof Error ? error.message : 'No se pudieron eliminar las reservas del día.';
      throw new Error(confirmedIds.length
        ? `Se eliminaron ${confirmedIds.length} reservas. ${message} Consulta nuevamente las reservas restantes o reanuda la operación pendiente.`
        : message);
    } finally {
      if (confirmedIds.length) {
        confirmedIds.forEach(delId => removeStoredDraft(getDraftStorageKey({ id: delId } as Reservation, false)));
        void safeAudit({
          action: 'DELETE', description: `Eliminación masiva del día ${fecha}: ${confirmedIds.length} reservas`,
          reservaId: `DAY_${fecha}`, reservaFecha: fecha, user: currentUser, previousState: targets.filter(row => confirmedIds.includes(row.id))
        });
      }
      dayDeleteInFlight.current = false;
    }
  }, [currentUser, selectedReservation, setReservations, setIsDetailModalOpen, setSelectedReservation, triggerSyncToast]);

  const handleConfirmDeleteSingle = useCallback(async (id: string) => {
    await handleDelete(id, false, undefined, deleteSelection.current);
  }, [handleDelete]);

  const handleConfirmDeleteSeries = useCallback(async (seriesId: string) => {
    await handleDelete('', true, seriesId, deleteSelection.current);
  }, [handleDelete]);

  const handleSubmitDeleteRequest = useCallback(async (
    reservation: Reservation,
    motivo?: string,
    isSeries?: boolean,
    seriesId?: string,
    scope?: DeleteScope,
    reviewedSelection?: Reservation[]
  ) => {
    const deleteReqCheck = canRequestDeletion(reservation, currentUser);
    if (!deleteReqCheck.allowed) {
      triggerSyncToast(deleteReqCheck.reason || 'No se puede enviar la solicitud de eliminación.', 'error');
      throw new Error(deleteReqCheck.reason || 'No se puede enviar la solicitud de eliminación.');
    }
    try {
      const solicitudInfo = {
        solicitadoPor: currentUser?.username || 'usuario',
        solicitadoPorNombre: currentUser?.name || currentUser?.username || 'Personal',
        solicitadoPorRol: currentUser?.role || 'Personal',
        fechaSolicitud: new Date().toISOString(),
        motivo: motivo?.trim() || undefined,
        esSerie: Boolean(isSeries),
        ...(scope ? {
          alcance: scope,
          ...(scope === 'future' ? { fechaDesde: reservation.fecha } : {}),
          ...(seriesId ? { serieId: seriesId } : {}),
          seleccion: (reviewedSelection || [reservation]).map(row => ({ id: row.id, version: (row.version || 0) + (row.id === reservation.id ? 1 : 0) }))
        } : {})
      };

      if (scope) {
        const result = await saveReservation({ ...reservation, solicitudEliminacion: solicitudInfo });
        applyConfirmed(result);
        void safeAudit({
          action: 'REQUEST_DELETE', description: `Solicitud ${scope}: ${reviewedSelection?.length || 1} reservas`,
          reservaId: reservation.id, user: currentUser, previousState: reservation, newState: result.reservations, newStateIsConfirmed: true
        });
        triggerSyncToast('Solicitud de eliminación enviada para autorización.', 'info');
        return;
      }

      if (isSeries && seriesId) {
        const remoteSeries = await queryReservationsBySeries(seriesId);
        const toUpdate = [...new Map([...getLocalCache(), ...reservations, ...remoteSeries].map(r => [r.id, r])).values()].filter(
          (r) => (r.serieRecurrente === seriesId || r.recurrenteId === seriesId) && r.estado !== 'eliminada'
        );
        const requestedRows = reviewedSelection || (toUpdate.length ? toUpdate : [reservation]);
        const anchorRow = requestedRows.find(r => r.id === reservation.id) || reservation;
        const scopedRequest = {
          ...solicitudInfo,
          alcance: 'series' as const,
          serieId: seriesId,
          seleccion: requestedRows.map(row => ({
            id: row.id,
            version: (row.version || 0) + (row.id === anchorRow.id ? 1 : 0)
          }))
        };
        const confirmedWrite = await saveReservation({
          ...anchorRow,
          solicitudEliminacion: scopedRequest
        });
        applyConfirmed(confirmedWrite);

        void safeAudit({
          action: 'REQUEST_DELETE',
          description: `Solicitud de eliminación de serie enviada por ${currentUser?.name || currentUser?.username} (${requestedRows.length} reservas) - En espera de autorización. Motivo: ${motivo || 'No especificado'}`,
          reservaId: seriesId,
          user: currentUser,
          reservaTitle: reservation.tipoActividad,
          reservaFecha: reservation.fecha,
          reservaEspacio: reservation.espacio,
          reservaHorario: `${reservation.horaInicio} - ${reservation.horaFin}`,
          reservaResponsable: reservation.responsable,
          previousState: anchorRow,
          newState: confirmedWrite.reservations,
          newStateIsConfirmed: true
        });
      } else {
        const updatedReservation: Reservation = {
          ...reservation,
          solicitudEliminacion: solicitudInfo
        };

        const confirmedWrite = await saveReservation(updatedReservation);
        applyConfirmed(confirmedWrite);

        void safeAudit({
          action: 'REQUEST_DELETE',
          description: `Solicitud de eliminación enviada por ${currentUser?.name || currentUser?.username} para reserva '${reservation.tipoActividad}' (${reservation.fecha}, ${reservation.espacio}) - En espera de autorización. Motivo: ${motivo || 'No especificado'}`,
          reservaId: reservation.id,
          user: currentUser,
          reservaTitle: reservation.tipoActividad,
          reservaFecha: reservation.fecha,
          reservaEspacio: reservation.espacio,
          reservaHorario: `${reservation.horaInicio} - ${reservation.horaFin}`,
          reservaResponsable: reservation.responsable,
          previousState: reservation,
          newState: confirmedWrite.reservations,
          newStateIsConfirmed: true
        });
      }

      triggerSyncToast(
        `Solicitud enviada correctamente. La reserva quedó 'En Espera de Autorización'. Un Administrador revisará la eliminación.`,
        'info'
      );
    } catch (err) {
      console.error('Error submitting delete request:', err);
      triggerSyncToast(humanizeSystemError(err, { operation: 'enviar la solicitud de eliminación' }), 'error');
      throw err;
    }
  }, [currentUser, reservations, setReservations, triggerSyncToast]);

  const scopedDeleteInFlight = useRef(false);
  const handleConfirmDeleteScope = useCallback(async (
    reservation: Reservation, scope: DeleteScope, selection: Reservation[], motivo?: string
  ) => {
    if (scopedDeleteInFlight.current) throw new Error('La eliminación ya está en curso.');
    if (!selection.length || new Set(selection.map(row => row.id)).size !== selection.length ||
      selectReservationsToDelete(reservation, scope, selection).length !== selection.length) {
      throw new Error('Actualiza la selección antes de confirmar.');
    }
    scopedDeleteInFlight.current = true;
    try {
      const seriesId = reservation.serieRecurrente || reservation.recurrenteId;
      const current = await queryReservationsBySeries(seriesId || '');
      const currentById = new Map(current.map(row => [row.id, row]));
      if (selection.some(row => !currentById.has(row.id) || (currentById.get(row.id)!.version || 0) !== (row.version || 0))) {
        throw new Error('Las reservas cambiaron. Pulsa Actualizar y revisa la selección.');
      }
      if (!userCanDeleteReservations(currentUser)) {
        await handleSubmitDeleteRequest(reservation, motivo, scope !== 'single', seriesId, scope, selection);
        return;
      }
      const applyDeletion = (result: Awaited<ReturnType<typeof commitReservationChanges>>) => applyConfirmed(result);
      try {
        applyDeletion(await commitReservationChanges([], {
          deletedIds: selection.map(row => row.id),
          expectedVersions: Object.fromEntries(selection.map(row => [row.id, row.version || 0])),
          onProgress: applyDeletion
        }));
      } catch (err) {
        if (err instanceof ReservationWriteError) applyDeletion(err.result);
        throw err;
      }
      selection.forEach(row => removeStoredDraft(getDraftStorageKey({ id: row.id } as Reservation, false)));
      setIsReservationModalOpen(false);
      setEditingReservation(null);
      if (selectedReservation && selection.some(row => row.id === selectedReservation.id)) {
        setIsDetailModalOpen(false);
        setSelectedReservation(null);
      }
      triggerSyncToast(`Eliminadas ${selection.length} reservas.`, 'success');
      void safeAudit({
        action: scope === 'single' ? 'DELETE' : 'DELETE_SERIES',
        description: `Eliminación ${scope} desde ${reservation.fecha}: ${selection.length} reservas`,
        reservaId: seriesId || reservation.id, user: currentUser, previousState: selection
      });
    } finally {
      scopedDeleteInFlight.current = false;
    }
  }, [currentUser, handleSubmitDeleteRequest, selectedReservation, setIsDetailModalOpen, setSelectedReservation, triggerSyncToast]);

  const handleAuthorizeDelete = useCallback(async (reservation: Reservation) => {
    if (!userCanDeleteReservations(currentUser)) {
      triggerSyncToast('Permiso denegado: No tienes autorización para eliminar o autorizar eliminaciones de reservas (gestión controlada por Cristian Shute).', 'error');
      return;
    }

    const request = reservation.solicitudEliminacion;
    if (request?.alcance && request.seleccion) {
      const seriesId = request.serieId || reservation.serieRecurrente || reservation.recurrenteId;
      const current = await queryReservationsBySeries(seriesId || '');
      const reviewed = request.seleccion;
      const reviewedById = new Map(reviewed.map(item => [item.id, item.version]));
      const targets = current.filter(row => reviewedById.has(row.id));
      if (!reviewed.length || targets.length !== reviewed.length ||
        targets.some(row => reviewedById.get(row.id) !== (row.version || 0)) ||
        current.find(row => row.id === reservation.id)?.solicitudEliminacion?.fechaSolicitud !== request.fechaSolicitud) {
        throw new Error('Las reservas de la solicitud cambiaron. Rechaza la solicitud y revisa una nueva selección.');
      }
      try {
        applyConfirmed(await commitReservationChanges([], {
          deletedIds: targets.map(row => row.id),
          expectedVersions: Object.fromEntries(reviewed.map(item => [item.id, item.version])),
          onProgress: applyConfirmed
        }));
      } catch (err) {
        if (err instanceof ReservationWriteError) applyConfirmed(err.result);
        throw err;
      }
      targets.forEach(row => removeStoredDraft(getDraftStorageKey({ id: row.id } as Reservation, false)));
      void safeAudit({
        action: 'AUTHORIZE_DELETE', description: `Autorizada eliminación ${request.alcance}: ${targets.length} reservas`,
        reservaId: reservation.id, user: currentUser, previousState: targets
      });
      if (selectedReservation && targets.some(row => row.id === selectedReservation.id)) {
        setIsDetailModalOpen(false);
        setSelectedReservation(null);
      }
      triggerSyncToast(`Eliminadas ${targets.length} reservas autorizadas.`, 'success');
      return;
    }

    try {
      const isSeries = !reservation.solicitudEliminacion?.alcance && reservation.solicitudEliminacion?.esSerie;
      const seriesId = reservation.recurrenteId || reservation.serieRecurrente;

      if (isSeries && seriesId) {
        const remoteSeries = await queryReservationsBySeries(seriesId);
        const toDelete = [...new Map([...getLocalCache(), ...reservations, ...remoteSeries].map(r => [r.id, r])).values()].filter(
          (r) => (r.serieRecurrente === seriesId || r.recurrenteId === seriesId) && r.estado !== 'eliminada'
        );

        await deleteSeriesByRecurrenteId(seriesId, toDelete.map(r => r.id), Object.fromEntries(toDelete.map(r => [r.id, r.id === reservation.id ? reservation.version || 0 : r.version || 0])));
        toDelete.forEach(row => removeStoredDraft(getDraftStorageKey({ id: row.id } as Reservation, false)));
        void safeAudit({
          action: 'AUTHORIZE_DELETE',
          description: `Autorizada eliminación de serie recurrente (${toDelete.length} reservas) solicitada por ${reservation.solicitudEliminacion?.solicitadoPorNombre || 'Personal'}`,
          reservaId: seriesId,
          user: currentUser,
          reservaTitle: reservation.tipoActividad,
          reservaFecha: reservation.fecha,
          reservaEspacio: reservation.espacio,
          reservaHorario: `${reservation.horaInicio} - ${reservation.horaFin}`,
          reservaResponsable: reservation.responsable,
          previousState: toDelete
        });

        setReservations((prev) =>
          prev.filter((r) => r.serieRecurrente !== seriesId && r.recurrenteId !== seriesId)
        );
        triggerSyncToast(`Eliminadas ${toDelete.length} reservas autorizadas.`, 'success');

      } else {
        await deleteReservationById(reservation.id, reservation.version || 0);
        removeStoredDraft(getDraftStorageKey({ id: reservation.id } as Reservation, false));
        void safeAudit({
          action: 'AUTHORIZE_DELETE',
          description: `Autorizada y confirmada eliminación definitiva de reserva '${reservation.tipoActividad}' (${reservation.fecha}, ${reservation.espacio}) solicitada por ${reservation.solicitudEliminacion?.solicitadoPorNombre || 'Personal'}`,
          reservaId: reservation.id,
          user: currentUser,
          reservaTitle: reservation.tipoActividad,
          reservaFecha: reservation.fecha,
          reservaEspacio: reservation.espacio,
          reservaHorario: `${reservation.horaInicio} - ${reservation.horaFin}`,
          reservaResponsable: reservation.responsable,
          previousState: reservation
        });

        setReservations((prev) => prev.filter((r) => r.id !== reservation.id));
        triggerSyncToast('Eliminación autorizada y confirmada.', 'success');
      }

      if (selectedReservation?.id === reservation.id) {
        setIsDetailModalOpen(false);
        setSelectedReservation(null);
      }
    } catch (err) {
      console.error('Error authorizing delete:', err);
      triggerSyncToast(humanizeSystemError(err, { operation: 'autorizar la eliminación', dataPreserved: false }), 'error');
      throw err;
    }
  }, [currentUser, reservations, selectedReservation, setReservations, setIsDetailModalOpen, setSelectedReservation, triggerSyncToast]);

  const handleRejectDeleteRequest = useCallback(async (reservation: Reservation) => {
    const isRequester = currentUser?.username === reservation.solicitudEliminacion?.solicitadoPor;
    if (!userCanDeleteReservations(currentUser) && !isRequester) {
      triggerSyncToast('Permiso denegado: Solo usuarios autorizados o el solicitante pueden descartar esta solicitud.', 'error');
      return;
    }

    try {
      const isSeries = !reservation.solicitudEliminacion?.alcance && reservation.solicitudEliminacion?.esSerie;
      const seriesId = reservation.recurrenteId || reservation.serieRecurrente;

      if (isSeries && seriesId) {
        const remoteSeries = await queryReservationsBySeries(seriesId);
        const toUpdate = [...new Map([...getLocalCache(), ...reservations, ...remoteSeries].map(r => [r.id, r])).values()].filter(
          (r) => (r.serieRecurrente === seriesId || r.recurrenteId === seriesId) && r.estado !== 'eliminada'
        );
        const updatedList = toUpdate.map((r) => {
          const copy = { ...r };
          delete copy.solicitudEliminacion;
          return copy;
        });

        const confirmedWrite = await saveReservationsBatch(updatedList);
        applyConfirmed(confirmedWrite);

        void safeAudit({
          action: 'REJECT_DELETE_REQUEST',
          description: `Solicitud de eliminación de serie descartada/rechazada por ${currentUser?.name || currentUser?.username}. Las reservas se mantienen activas.`,
          reservaId: seriesId,
          user: currentUser,
          reservaTitle: reservation.tipoActividad,
          reservaFecha: reservation.fecha,
          reservaEspacio: reservation.espacio,
          reservaHorario: `${reservation.horaInicio} - ${reservation.horaFin}`,
          reservaResponsable: reservation.responsable,
          previousState: toUpdate,
          newState: confirmedWrite.reservations,
          newStateIsConfirmed: true
        });
      } else {
        const copy: Reservation = { ...reservation };
        delete copy.solicitudEliminacion;

        const confirmedWrite = await saveReservation(copy);
        applyConfirmed(confirmedWrite);

        void safeAudit({
          action: 'REJECT_DELETE_REQUEST',
          description: `Solicitud de eliminación rechazada/descartada por ${currentUser?.name || currentUser?.username} para '${reservation.tipoActividad}'. La reserva permanece activa.`,
          reservaId: reservation.id,
          user: currentUser,
          reservaTitle: reservation.tipoActividad,
          reservaFecha: reservation.fecha,
          reservaEspacio: reservation.espacio,
          reservaHorario: `${reservation.horaInicio} - ${reservation.horaFin}`,
          reservaResponsable: reservation.responsable,
          previousState: reservation,
          newState: confirmedWrite.reservations,
          newStateIsConfirmed: true
        });
      }

      if (selectedReservation?.id === reservation.id) {
        const copy = { ...selectedReservation };
        delete copy.solicitudEliminacion;
        setSelectedReservation(copy);
      }
      triggerSyncToast('Solicitud de eliminación rechazada. La reserva permanece activa.', 'info');
    } catch (err) {
      console.error('Error rejecting delete request:', err);
      triggerSyncToast(humanizeSystemError(err, { operation: 'rechazar la solicitud de eliminación' }), 'error');
      throw err;
    }
  }, [currentUser, reservations, selectedReservation, setReservations, setSelectedReservation, triggerSyncToast]);

  const handleClearParticipants = useCallback(async (reserva: Reservation) => {
    if (!userCanEditReservations(currentUser)) {
      triggerSyncToast('Permiso denegado: No tienes autorización para modificar reservas (gestión controlada por Cristian Shute).', 'error');
      return;
    }
    const previousSnapshot = reserva;
    const optimisticUpdated: Reservation = {
      ...reserva,
      cantidadParticipantes: 0
    };

    const handle = optimisticOverlay.applyReservationPatch({
      opId: `res:clearPart:${reserva.id}:${++optimisticOpSeq.current}`,
      upserts: [optimisticUpdated],
      deletedIds: [],
    });
    if (selectedReservation?.id === reserva.id) {
      setSelectedReservation(optimisticUpdated);
    }

    try {
      const confirmedWrite = await saveReservation(optimisticUpdated);
      applyConfirmed(confirmedWrite);
      handle.commit();
      triggerSyncToast('Aforo restablecido a 0', 'success');
      void safeAudit({
        action: 'CLEAR_PARTICIPANTS',
        description: `Limpiado aforo/participantes en reserva '${reserva.tipoActividad}' (anterior: ${reserva.cantidadParticipantes || 0})`,
        reservaId: reserva.id,
        user: currentUser,
        reservaTitle: reserva.tipoActividad,
        reservaFecha: reserva.fecha,
        reservaEspacio: reserva.espacio,
        reservaHorario: `${reserva.horaInicio} - ${reserva.horaFin}`,
        reservaResponsable: reserva.responsable,
        previousState: reserva,
        newState: confirmedWrite.reservations,
        newStateIsConfirmed: true
      });
    } catch (err: any) {
      handle.rollback();
      if (selectedReservation?.id === reserva.id) {
        setSelectedReservation(previousSnapshot);
      }
      triggerSyncToast(err?.message || 'No se pudo guardar el cambio.', 'error');
    }
  }, [currentUser, selectedReservation, setReservations, setSelectedReservation, triggerSyncToast]);

  const handleQuickToggleRealizada = useCallback(async (reserva: Reservation): Promise<Reservation | null> => {
    if (!userCanEditReservations(currentUser)) {
      triggerSyncToast('Permiso denegado: No tienes autorización para modificar reservas (gestión controlada por Cristian Shute).', 'error');
      return null;
    }
    const attendanceCheck = canRecordAttendance(reserva);
    if (!attendanceCheck.allowed) {
      triggerSyncToast(attendanceCheck.reason || 'No se puede registrar asistencia en esta reserva.', 'error');
      return null;
    }
    const previousSnapshot = reserva;
    const nextVal = reserva.realizada === 'Sí' ? 'No' : 'Sí';
    const optimisticUpdated: Reservation = {
      ...reserva,
      realizada: nextVal
    };

    const handle = optimisticOverlay.applyReservationPatch({
      opId: `res:toggleRealizada:${reserva.id}:${++optimisticOpSeq.current}`,
      upserts: [optimisticUpdated],
      deletedIds: [],
    });
    if (selectedReservation?.id === reserva.id) {
      setSelectedReservation(optimisticUpdated);
    }

    try {
      const confirmedWrite = await saveReservation(optimisticUpdated);
      applyConfirmed(confirmedWrite);
      handle.commit();
      triggerSyncToast(`Marcada como ${nextVal === 'Sí' ? 'Realizada' : 'Pendiente'}`, 'success');
      void safeAudit({
        action: 'TOGGLE_REALIZADA',
        description: `Cambiado estado 'Realizada' a '${nextVal}' en '${reserva.tipoActividad}' (${reserva.espacio})`,
        reservaId: reserva.id,
        user: currentUser,
        reservaTitle: reserva.tipoActividad,
        reservaFecha: reserva.fecha,
        reservaEspacio: reserva.espacio,
        reservaHorario: `${reserva.horaInicio} - ${reserva.horaFin}`,
        reservaResponsable: reserva.responsable,
        previousState: reserva,
        newState: confirmedWrite.reservations,
        newStateIsConfirmed: true
      });
      return confirmedWrite.reservations[0] || null;
    } catch (err: any) {
      handle.rollback();
      if (selectedReservation?.id === reserva.id) {
        setSelectedReservation(previousSnapshot);
      }
      triggerSyncToast(err?.message || 'No se pudo guardar el cambio.', 'error');
      return null;
    }
  }, [currentUser, selectedReservation, setReservations, setSelectedReservation, triggerSyncToast]);

  const handleSyncAllToFirebase = useCallback(async () => {
    if (setIsFirebaseSyncing) setIsFirebaseSyncing(true);
    try {
      const res = await seedAllToFirestore(reservations);
      if (setIsFirebaseConnected) setIsFirebaseConnected(true);
      if (setLastSyncTime) setLastSyncTime(Date.now());
      return res;
    } finally {
      if (setIsFirebaseSyncing) setIsFirebaseSyncing(false);
    }
  }, [reservations, setIsFirebaseSyncing, setIsFirebaseConnected, setLastSyncTime]);

  const handleImportReservations = useCallback(async (importedList: Reservation[]) => {
    const allKnown = [...new Map([...getLocalCache(), ...reservations].map(r => [r.id, r])).values()];
    const existing = new Map(allKnown.map(r => [r.id, r]));
    const deduplicated = [...new Map(importedList.map(r => [r.id, { ...r, version: existing.get(r.id)?.version || 0 }])).values()];
    const imported = deduplicated.filter(r => hasReservationMaterialChange(existing.get(r.id), r));
    if (!imported.length) return;
    if (imported.some(r => existing.has(r.id)) && !userCanEditReservations(currentUser)) throw new Error('No tienes permiso para editar las reservas importadas.');
    if (imported.some(r => !existing.has(r.id)) && !userCanCreateReservations(currentUser)) throw new Error('No tienes permiso para crear las reservas importadas.');
    const occupancyChanged = imported.filter(r => hasReservationOccupancyChange(existing.get(r.id), r));
    const occupancyUnchanged = imported.filter(r => !occupancyChanged.includes(r));
    if (occupancyChanged.length > 0) {
      const conflicts = detectBatchConflicts(occupancyChanged, [...allKnown, ...occupancyUnchanged], new Set(imported.map(r => r.id)));
      if (conflicts.length) throw new Error(formatConflictMessage(conflicts[0]));
      const blocks = findMaintenanceBlockConflicts(occupancyChanged.filter(r => isReservationActiveForAvailability(r)), spaceBlocks);
      if (blocks.length) throw new Error(formatBlockConflictMessage(blocks[0]));
    }
    const importRules = validateReservationBusinessRules({
      candidates: imported,
      existingReservations: allKnown,
      spaces: getCatalogSpaces(),
      spaceBlocks,
      equipmentCatalog: getCatalogEquipment(),
      user: currentUser,
      mode: 'import',
      previousById: existing,
      allowHolidayOverride: true,
      allowExtensionOverride: true,
      excludeReservationIds: imported.map(r => r.id)
    });
    if (!importRules.valid) {
      throw new Error(importRules.errors[0]?.message || 'La importación incumple reglas de negocio.');
    }
    const confirmedWrite = await saveReservationsBatch(imported);
    applyConfirmed(confirmedWrite);
    void safeAudit({
      action: 'BULK_IMPORT',
      description: `Importadas / Sincronizadas ${imported.length} reservas`,
      reservaId: 'BULK_IMPORT',
      user: currentUser,
      previousState: imported.filter(r => existing.has(r.id)).map(r => existing.get(r.id)!),
      newState: confirmedWrite.reservations,
      newStateIsConfirmed: true
    });
  }, [reservations, spaceBlocks, currentUser, setReservations]);

  const handleDeleteAllHolidays = useCallback(async () => {
    const res = await deleteAllHolidayReservations();
    if (res.deletedCount > 0) {
      void safeAudit({
        action: 'DELETE_ALL_HOLIDAYS',
        description: `Eliminadas automáticamente ${res.deletedCount} reservas en días feriados de Chile`,
        reservaId: 'HOLIDAYS_PURGE',
        user: currentUser,
        previousState: res.deletedReservations
      });
    }
    setReservations(res.remainingReservations);
    return { deletedCount: res.deletedCount };
  }, [reservations, currentUser, setReservations]);

  const handleDeleteHalfDayAfternoonReservations = useCallback(
    async (extraManual?: readonly ManualHalfDayConfig[]) => {
      const res = await deleteHalfDayAfternoonReservations(reservations, extraManual);
      if (res.deletedCount > 0) {
        void safeAudit({
          action: 'DELETE_HALF_DAY_RESERVATIONS',
          description: `Eliminadas automáticamente ${res.deletedCount} reserva(s) con inicio desde las 13:30 en días de media jornada`,
          reservaId: 'HALF_DAYS_PURGE',
          user: currentUser,
          previousState: res.deletedReservations
        });
        setReservations(res.remainingReservations);
      }
      return { deletedCount: res.deletedCount, deletedReservations: res.deletedReservations };
    },
    [reservations, currentUser, setReservations]
  );

  const handleDuplicateReservation = useCallback((sourceReserva: Reservation) => {
    requireAuth(() => {
      if (!userCanCreateReservations(currentUser)) {
        triggerSyncToast('Permiso denegado: No tienes autorización para duplicar o registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
        return;
      }
      const newId = generateSecureId('RSV');
      const duplicate: Reservation = {
        ...sourceReserva,
        id: newId,
        version: 0,
        descripcion: sourceReserva.descripcion
          ? (sourceReserva.descripcion.includes('(Copia)') ? sourceReserva.descripcion : `${sourceReserva.descripcion} (Copia)`)
          : `${sourceReserva.tipoActividad || 'Reserva'} (Copia)`,
        realizada: 'No',
        actividadRecurrente: 'No',
        serieRecurrente: undefined,
        recurrenteId: undefined,
        indiceEnSerie: undefined,
        totalEnSerie: undefined,
        equipamientoSolicitado: sourceReserva.equipamientoSolicitado
          ? JSON.parse(JSON.stringify(sourceReserva.equipamientoSolicitado))
          : []
      };
      setEditingReservation(duplicate);
      setIsDuplicating(true);
      setPrefillDate(duplicate.fecha || format(new Date(), 'yyyy-MM-dd'));
      setPrefillSpace(duplicate.espacio);
      setPrefillStartTime(duplicate.horaInicio || '08:30');
      setPrefillEndTime(duplicate.horaFin || '09:30');
      setIsReservationModalOpen(true);
    }, 'duplicar esta reserva');
  }, [currentUser, requireAuth, triggerSyncToast, setEditingReservation, setIsDuplicating, setPrefillDate, setPrefillSpace, setPrefillStartTime, setPrefillEndTime, setIsReservationModalOpen]);

  const handleCreateOrUpdate = useCallback(async (
    reserva: Reservation,
    generateSeries?: boolean,
    seriesDates?: (string | { fecha: string; horaInicio?: string; horaFin?: string; espacio?: string; terminaDiaSiguiente?: boolean; cantidadTortas?: number })[],
    updateWholeSeries?: boolean,
    batchUpdateInfo?: BatchUpdateInfo,
    allowConflictOverride?: boolean,
    allowBirthdayLimitOverride?: boolean
  ): Promise<boolean> => {
    const submissionKey = JSON.stringify({
      id: reserva.id || '',
      fecha: reserva.fecha,
      horaInicio: reserva.horaInicio,
      horaFin: reserva.horaFin,
      espacio: reserva.espacio,
      descripcion: reserva.descripcion,
      tipoActividad: reserva.tipoActividad,
      responsable: reserva.responsable,
      estado: reserva.estado || 'activa',
      generateSeries: Boolean(generateSeries),
      seriesCount: seriesDates?.length || 0,
      updateWholeSeries: Boolean(updateWholeSeries),
      batchScope: batchUpdateInfo?.scope || '',
      batchCount: batchUpdateInfo?.updatedReservations?.length || 0,
      replacementId: batchUpdateInfo?.replacementOriginal?.id || '',
      allowConflictOverride: Boolean(allowConflictOverride),
      allowBirthdayLimitOverride: Boolean(allowBirthdayLimitOverride),
    });
    if (inFlightSubmissions.current.has(submissionKey)) return false;
    inFlightSubmissions.current.add(submissionKey);
    setCrudErrorAlert(null);
    let activeOptimisticHandle: ReturnType<typeof optimisticOverlay.applyReservationPatch> | null = null;
    let draftContextToRestore: { storageKey: string; draft: AutosavedReservationDraft } | null = null;
    try {
      const today = getChileLocalDateString();
      const seriesIdForExceptions = reserva.serieRecurrente || reserva.recurrenteId;
      if ((allowConflictOverride || allowBirthdayLimitOverride) && !isCoordinatorOrAdmin(currentUser)) {
        triggerSyncToast('Permiso denegado: Solo Administradores o Coordinadores pueden autorizar excepciones de topamiento o límite diario.', 'error');
        return false;
      }
      const editScope = batchUpdateInfo?.scope || (updateWholeSeries ? 'series' : 'single');
      const sourceDate = reservations.find(r => r.id === (batchUpdateInfo?.sourceReservationId || reserva.id))?.fecha || reserva.fecha;
      const editCutoff = getSeriesEditStartDate(editScope, sourceDate, today);
      const exceptionHistory = !batchUpdateInfo?.replacementOriginal && seriesIdForExceptions &&
        (updateWholeSeries || batchUpdateInfo && batchUpdateInfo.scope !== 'single')
        ? await queryReservationsBySeries(seriesIdForExceptions, editCutoff) : reservations;
      const protectedIds = new Set([...reservations, ...exceptionHistory].filter(r =>
        seriesIdForExceptions && (r.serieRecurrente || r.recurrenteId) === seriesIdForExceptions && r.fecha < editCutoff).map(r => r.id));
      if (batchUpdateInfo?.replacementOriginal) {
        if (!userCanEditReservations(currentUser) || !userCanCreateReservations(currentUser)) throw new Error('No tienes permiso para reemplazar esta sesión.');
        const original = batchUpdateInfo.replacementOriginal;
        const replacement = batchUpdateInfo.updatedReservations.find(r => r.reemplazaReservaId === original.id);
        if (!replacement) throw new Error('Falta la actividad excepcional.');
        batchUpdateInfo = buildReplacementBatch(original, replacement, replacement.id, replacement.motivoReemplazo || '', replacement.diasAvisoReemplazo);
        allowConflictOverride = false;
        for (const interval of getTimeIntervalsForReservation(replacement)) {
          const availability = calculateEquipmentAvailability(interval.date, interval.startMin, interval.endMin,
            reservations.filter(r => isReservationActiveForAvailability(r)), getStoredEquipment(), [original.id]);
          for (const requested of replacement.equipamientoSolicitado || []) {
            const item = availability.find(a => a.item.id === requested.equipmentId);
            if (!item || requested.quantity < 0 || requested.quantity > item.availableQuantity) throw new Error(`Equipamiento no disponible: ${requested.equipmentName || requested.equipmentId}.`);
          }
        }
      }
      // -------------------------------------------------------------
      // CASE 0: TARGETED BATCH UPDATE (PRECISE SCOPE: single, future, series, dateRange, selected)
      // -------------------------------------------------------------
      if (batchUpdateInfo) {
        if (!userCanEditReservations(currentUser)) {
          triggerSyncToast('Permiso denegado: No tienes autorización para modificar reservas existentes (gestión controlada por Cristian Shute).', 'error');
          return false;
        }

        const { scope, updatedReservations, affectedIds } = batchUpdateInfo;
        if (!batchUpdateInfo.replacementOriginal && scope !== 'single') {
          const exceptionIds = new Set(exceptionHistory.filter(r => r.reemplazadaPorReservaId).map(r => r.id));
          batchUpdateInfo = { ...batchUpdateInfo, deletedIds: batchUpdateInfo.deletedIds?.filter(id => !exceptionIds.has(id) && !protectedIds.has(id)) };
        }
        const deletedSet = getDeletedIds();
        const activeUpdated = (batchUpdateInfo.replacementOriginal || scope === 'single' ? updatedReservations : preserveReplacementExceptions(updatedReservations, exceptionHistory)).filter(
          (r) => !deletedSet.has(r.id) && r.estado !== 'eliminada' &&
            (scope === 'single' || !seriesIdForExceptions || r.fecha >= editCutoff && !protectedIds.has(r.id))
        );
        if (activeUpdated.length === 0) {
          triggerSyncToast('No se encontraron reservas activas para actualizar.', 'warning');
          return false;
        }

        const existingById = new Map([...reservations, ...exceptionHistory].map(r => [r.id, r]));
        const existingIds = new Set(existingById.keys());
        if (activeUpdated.some(r => !existingIds.has(r.id)) && !userCanCreateReservations(currentUser)) throw new Error('No tienes permiso para agregar nuevas ocurrencias.');
        if (batchUpdateInfo.deletedIds?.length && !userCanDeleteReservations(currentUser)) throw new Error('No tienes permiso para eliminar ocurrencias.');
        const cleanAffectedIds = affectedIds.filter((id) => !deletedSet.has(id) && (scope === 'single' || !protectedIds.has(id)));
        const cleanReservations = [...existingById.values()].filter(
          (r) => !deletedSet.has(r.id) && isReservationActiveForAvailability(r, deletedSet)
        );

        const seriesIdToExclude = undefined;
        const occupancyChangedUpdated = activeUpdated.filter(r => hasReservationOccupancyChange(existingById.get(r.id), r));
        const occupancyUnchangedUpdated = activeUpdated.filter(r => !occupancyChangedUpdated.includes(r));

        // Validate conflicts excluding affected reservations and current series
        const conflictsFound = occupancyChangedUpdated.length > 0
          ? detectBatchConflicts(
            occupancyChangedUpdated,
            [...cleanReservations, ...occupancyUnchangedUpdated],
            new Set([...cleanAffectedIds, ...(batchUpdateInfo.deletedIds || [])]),
            seriesIdToExclude
          )
          : [];

        if (conflictsFound.length > 0 && !allowConflictOverride) {
          const firstConflict = conflictsFound[0];
          const conflictMsg = formatConflictMessage(firstConflict);
          triggerSyncToast(`Operación bloqueada por conflicto de disponibilidad:\n\n${conflictMsg}\n\nNo se realizaron modificaciones.`, 'error');
          return false;
        }
        const blocks = findMaintenanceBlockConflicts(occupancyChangedUpdated.filter(r => isReservationActiveForAvailability(r)), spaceBlocks);
        if (blocks.length) throw new Error(formatBlockConflictMessage(blocks[0]));
        const batchRuleCheck = validateReservationBusinessRules({
          candidates: activeUpdated,
          existingReservations: cleanReservations,
          spaces: getCatalogSpaces(),
          spaceBlocks,
          equipmentCatalog: getCatalogEquipment(),
          user: currentUser,
          mode: 'edit',
          previousById: existingById,
          allowConflictOverride,
          allowBirthdayLimitOverride,
          allowHolidayOverride: Boolean(batchUpdateInfo.replacementOriginal || (reserva.feriadoAutorizado && isCoordinatorOrAdmin(currentUser))),
          excludeReservationIds: [...cleanAffectedIds, ...(batchUpdateInfo.deletedIds || [])]
        });
        if (!batchRuleCheck.valid) {
          throw new Error(batchRuleCheck.errors[0]?.message || 'La operación incumple una regla de negocio.');
        }
        const changedIds = new Set([...cleanAffectedIds, ...(batchUpdateInfo.deletedIds || [])]);
        const afterChanges = [...cleanReservations.filter(r => !changedIds.has(r.id)), ...activeUpdated.filter(r => isReservationActiveForAvailability(r))];
        for (const row of activeUpdated.filter(r => isReservationActiveForAvailability(r))) {
          const requestedIds = new Set<string>();
          for (const request of row.equipamientoSolicitado || []) {
            if (requestedIds.has(request.equipmentId)) throw new Error('El equipamiento solicitado contiene un elemento duplicado.');
            requestedIds.add(request.equipmentId);
          }
          for (const interval of getTimeIntervalsForReservation(row)) {
            const availability = calculateEquipmentAvailability(interval.date, interval.startMin, interval.endMin, afterChanges, getStoredEquipment(), row.id);
            for (const request of row.equipamientoSolicitado || []) {
              const item = availability.find(a => a.item.id === request.equipmentId);
              const quantity = Number(request.quantity);
              if (!item || !Number.isInteger(quantity) || quantity < 0 || quantity > item.availableQuantity) throw new Error(`Equipamiento no disponible el ${row.fecha}: ${request.equipmentName}.`);
            }
          }
        }

        const materialUpdated = batchUpdateInfo.replacementOriginal
          ? activeUpdated
          : activeUpdated.filter(r => hasReservationMaterialChange(existingById.get(r.id), r));
        if (materialUpdated.length === 0 && !(batchUpdateInfo.deletedIds?.length)) {
          setIsReservationModalOpen(false);
          setEditingReservation(null);
          triggerSyncToast('✓ Sin cambios pendientes por guardar', 'info');
          return true;
        }

        const scopeNames: Record<string, string> = {
          single: 'Solo esta fecha',
          future: 'Esta y las siguientes',
          series: 'Toda la serie',
          dateRange: 'Rango de fechas',
          selected: 'Fechas seleccionadas'
        };
        const firstRes = materialUpdated[0] || activeUpdated[0];
        const recurringEdit = Boolean(seriesIdForExceptions && !batchUpdateInfo.replacementOriginal);
        const deletionGuards = Object.fromEntries((batchUpdateInfo.deletedIds || []).map(id => { const row = existingById.get(id); if (!row) throw new Error('Recarga la reserva que quieres eliminar.'); return [id, row.version || 0]; }));
        const relevantVersionIds = new Set([...materialUpdated.map(r => r.id), ...(batchUpdateInfo.deletedIds || []), ...(batchUpdateInfo.sourceReservationId ? [batchUpdateInfo.sourceReservationId] : [])]);
        const scopedExpectedVersions = batchUpdateInfo.expectedVersions
          ? Object.fromEntries(Object.entries(batchUpdateInfo.expectedVersions).filter(([id]) => relevantVersionIds.has(id)))
          : undefined;
        const writeOptions = {
          ...(Object.keys(deletionGuards).length ? { expectedVersions: { ...deletionGuards, ...(scopedExpectedVersions || {}) } } : {}), deletedIds: batchUpdateInfo.deletedIds, allowConflictOverride, allowBirthdayLimitOverride,
          ...(recurringEdit ? {
            requireAtomic: true, ...(scopedExpectedVersions ? { expectedVersions: { ...deletionGuards, ...scopedExpectedVersions } } : {}),
            ...(!(batchUpdateInfo.addedIds || []).length && materialUpdated.every(r => existingIds.has(r.id)) ? { intent: 'update' as const } : {})
          } : {})
        };
        const confirmedWrite = await commitReservationChanges(materialUpdated, writeOptions);
        void safeAudit({
          action: 'UPDATE',
          description: batchUpdateInfo.description || `Modificadas ${materialUpdated.length} reservas (${scopeNames[scope] || scope}) para '${firstRes.tipoActividad}' de ${firstRes.responsable}`,
          reservaId: firstRes.id,
          user: currentUser,
          reservaTitle: firstRes.tipoActividad,
          reservaFecha: firstRes.fecha,
          reservaEspacio: firstRes.espacio,
          reservaHorario: `${firstRes.horaInicio} - ${firstRes.horaFin}`,
          reservaResponsable: firstRes.responsable,
          newState: confirmedWrite.reservations,
          newStateIsConfirmed: true,
          previousState: [...new Map([...reservations, ...exceptionHistory, ...(batchUpdateInfo.replacementOriginal ? [batchUpdateInfo.replacementOriginal] : [])].map(r => [r.id, r])).values()]
            .filter(r => materialUpdated.some(next => next.id === r.id) || batchUpdateInfo!.deletedIds?.includes(r.id))
        });
        applyConfirmed(confirmedWrite);

        // Close only after the write confirms all requested changes.
        setIsReservationModalOpen(false);
        setEditingReservation(null);
        triggerSyncToast(batchUpdateInfo.replacementOriginal ? '✓ Reemplazo confirmado. Las demás fechas continúan normalmente.' : `✓ ${materialUpdated.length || (batchUpdateInfo.deletedIds?.length ?? 0)} reservas actualizadas y confirmadas`, 'success');





        if (conflictsFound.length > 0) {
          setConflictReportData({
            isOpen: true,
            savedCount: updatedReservations.length,
            conflicts: conflictsFound
          });
          try { notifyTopamiento(conflictsFound); } catch (error) { console.warn('Reserva confirmada; notificación pendiente:', error); }
        }

        if (batchUpdateInfo.replacementOriginal) {
          const confirmedReplacement = confirmedWrite.reservations.find(r => r.reemplazaReservaId === batchUpdateInfo!.replacementOriginal!.id);
          if (confirmedReplacement) {
            try { notifyReplacementActivity(confirmedReplacement, batchUpdateInfo.replacementOriginal, 'scheduled'); } catch (error) { console.warn('Reserva confirmada; notificación de reemplazo pendiente:', error); }
          }
        }
        if (firstRes.importante === 'Sí') {
          try { notifyImportantActivity(firstRes, 'updated'); } catch (error) { console.warn('Reserva confirmada; notificación pendiente:', error); }
        }

        return true;
      }

      // Normalize incoming series dates / multi-space segments into explicit independent slots
      const explicitSlots: Array<{ fecha: string; horaInicio: string; horaFin: string; espacio: string; terminaDiaSiguiente?: boolean; cantidadTortas?: number }> = (seriesDates || []).map((item) => {
        if (typeof item === 'string') {
          return {
            fecha: item,
            horaInicio: reserva.horaInicio || '10:00',
            horaFin: reserva.horaFin || '11:00',
            espacio: reserva.espacio || 'GIMNASIO',
            terminaDiaSiguiente: Boolean(reserva.terminaDiaSiguiente)
          };
        }
        return {
          fecha: item.fecha,
          cantidadTortas: item.cantidadTortas,
          horaInicio: item.horaInicio || reserva.horaInicio || '10:00',
          horaFin: item.horaFin || reserva.horaFin || '11:00',
          espacio: item.espacio || reserva.espacio || 'GIMNASIO',
          terminaDiaSiguiente: item.terminaDiaSiguiente !== undefined ? Boolean(item.terminaDiaSiguiente) : Boolean(reserva.terminaDiaSiguiente)
        };
      });

      // -------------------------------------------------------------
      // CASE 1: UPDATE ENTIRE EXISTING SERIES
      // -------------------------------------------------------------
      if (updateWholeSeries && !isSingleDayMultiSpaceReservation(reserva) && (reserva.serieRecurrente || reserva.recurrenteId || reserva.actividadRecurrente === 'Sí')) {
        if (!userCanEditReservations(currentUser)) {
          triggerSyncToast('Permiso denegado: No tienes autorización para modificar reservas existentes (gestión controlada por Cristian Shute).', 'error');
          return false;
        }
        const seriesId = reserva.serieRecurrente || reserva.recurrenteId;
        const deletedSet = getDeletedIds();

        // Find all active reservations in the series (strictly exclude deleted items)
        const seriesMatches = [...new Map([...reservations, ...exceptionHistory].map(r => [r.id, r])).values()].filter(
          (r) =>
            r.fecha >= editCutoff &&
            !exceptionHistory.some(e => e.id === r.id && e.reemplazadaPorReservaId) &&
            !deletedSet.has(r.id) &&
            r.estado !== 'eliminada' &&
            (r as any).eliminada !== true &&
            isReservationActiveForAvailability(r) &&
            (Boolean(seriesId && (r.serieRecurrente === seriesId || r.recurrenteId === seriesId)) ||
              r.id === reserva.id)
        );

        if (seriesMatches.length > 0) {
          const finalSeriesId = seriesId || seriesMatches[0].serieRecurrente || seriesMatches[0].recurrenteId || `SER_${reserva.id}`.slice(0, 128);
          let updatedSeriesList: Reservation[] = [];
          const idsToDelete: string[] = [];

          if (explicitSlots.length > 0) {
            // Re-sync with explicit slots (supports multiple segments per day, e.g. 2 spaces/times on Monday & Wednesday)
            const history = [...new Map([...reservations, ...exceptionHistory].map(r => [r.id, r])).values()];
            const originalSource = history.find(r => r.id === reserva.id) || reserva;
            const safeSlots = scopedScheduleSlots(explicitSlots, { scope: 'series', source: originalSource, history, today });
            const totalCount = safeSlots.length;
            const existingByDate = new Map<string, Reservation[]>();
            seriesMatches.forEach((m) => {
              const list = existingByDate.get(m.fecha) || [];
              list.push(m);
              existingByDate.set(m.fecha, list);
            });

            const usedExistingIds = new Set<string>();

            updatedSeriesList = safeSlots.map((item, i) => {
              const matchesForDate = existingByDate.get(item.fecha) || [];

              // Best effort match: 1) Same space & time, 2) Same space, 3) Any unused for this date, 4) Any unused in series
              let availableMatch = item.sourceId ? matchesForDate.find(m => m.id === item.sourceId) : undefined;
              if (!availableMatch) availableMatch = matchesForDate.find(
                (m) => !usedExistingIds.has(m.id) && m.espacio === item.espacio && m.horaInicio === item.horaInicio
              );
              if (!availableMatch) {
                availableMatch = matchesForDate.find(
                  (m) => !usedExistingIds.has(m.id) && m.espacio === item.espacio
                );
              }
              if (!availableMatch) {
                availableMatch = matchesForDate.find((m) => !usedExistingIds.has(m.id));
              }
              if (!availableMatch) {
                availableMatch = seriesMatches.find((m) => !usedExistingIds.has(m.id));
              }

              const clonedEquip = reserva.equipamientoSolicitado
                ? JSON.parse(JSON.stringify(reserva.equipamientoSolicitado))
                : [];

              if (availableMatch) {
                usedExistingIds.add(availableMatch.id);
                return {
                  ...applyChangedSeriesFields(availableMatch, reserva, originalSource),
                  id: availableMatch.id,
                  version: availableMatch.version || 0,
                  fecha: item.fecha,
                  horaInicio: item.horaInicio,
                  horaFin: item.horaFin,
                  espacio: item.espacio,
                  actividadRecurrente: 'Sí',
                  serieRecurrente: finalSeriesId,
                  recurrenteId: finalSeriesId,
                  indiceEnSerie: availableMatch.indiceEnSerie || i + 1,
                  totalEnSerie: totalCount,
                  fechaFinRecurrencia: reserva.fechaFinRecurrencia
                };
              } else {
                return {
                  ...reserva,
                  id: `RSV_${reserva.id}_${i + 1}`,
                  googleEventId: undefined, cartaCompromisoAdjunta: undefined, cartaCompromisoDescargada: false,
                  reemplazaReservaId: undefined, reemplazadaPorReservaId: undefined, motivoReemplazo: undefined,
                  version: 0,
                  fecha: item.fecha,
                  horaInicio: item.horaInicio,
                  horaFin: item.horaFin,
                  espacio: item.espacio,
                  actividadRecurrente: 'Sí',
                  serieRecurrente: finalSeriesId,
                  recurrenteId: finalSeriesId,
                  indiceEnSerie: i + 1,
                  totalEnSerie: totalCount,
                  equipamientoSolicitado: clonedEquip
                };
              }
            });

            // Mark unneeded existing series items for deletion (e.g. series was shortened)
            seriesMatches.forEach((m) => {
              if (!usedExistingIds.has(m.id)) {
                if (!isSingleDayMultiSpaceReservation(m)) {
                  idsToDelete.push(m.id);
                }
              }
            });
          } else {
            // General series metadata update while strictly preserving each session's individual date, time, and space
            updatedSeriesList = seriesMatches.map((item, idx) => ({
              ...item,
              descripcion: reserva.descripcion,
              tipoActividad: reserva.tipoActividad,
              responsable: reserva.responsable,
              telefonoContacto: reserva.telefonoContacto,
              emailContacto: reserva.emailContacto,
              tipoPrestamo: reserva.tipoPrestamo,
              unidadMunicipal: reserva.unidadMunicipal,
              importante: reserva.importante,
              comentarios: reserva.comentarios,
              rut: reserva.rut,
              domicilio: reserva.domicilio,
              cantidadParticipantes: reserva.cantidadParticipantes,
              equipamientoSolicitado: reserva.equipamientoSolicitado
                ? JSON.parse(JSON.stringify(reserva.equipamientoSolicitado))
                : [],
              requiereCartaCompromiso: reserva.requiereCartaCompromiso,
              cartaCompromisoDescargada: reserva.cartaCompromisoDescargada,
              cartaCompromisoAdjunta: reserva.cartaCompromisoAdjunta,
              actividadRecurrente: 'Sí',
              serieRecurrente: finalSeriesId,
              recurrenteId: finalSeriesId,
              indiceEnSerie: item.indiceEnSerie || idx + 1,
              totalEnSerie: seriesMatches.length
            }));
          }

          const deletedSet = getDeletedIds();
          const cleanReservations = reservations.filter(
            (r) => !deletedSet.has(r.id) && isReservationActiveForAvailability(r, deletedSet)
          );
          const seriesMatchById = new Map(seriesMatches.map((m) => [m.id, m]));
          const occupancyChangedSeriesList = updatedSeriesList.filter((r) =>
            hasReservationOccupancyChange(seriesMatchById.get(r.id), r)
          );
          const occupancyUnchangedSeriesList = updatedSeriesList.filter(
            (r) => !occupancyChangedSeriesList.includes(r)
          );

          // Detect any batch conflicts independently for every segment whose schedule changed
          const conflictsFound = occupancyChangedSeriesList.length > 0
            ? detectBatchConflicts(
              occupancyChangedSeriesList,
              [...cleanReservations, ...occupancyUnchangedSeriesList],
              new Set(seriesMatches.map((m) => m.id))
            )
            : [];

          if (conflictsFound.length > 0 && !allowConflictOverride) {
            const firstConflict = conflictsFound[0];
            const conflictMsg = formatConflictMessage(firstConflict);
            triggerSyncToast(`Operación bloqueada por conflicto de disponibilidad:\n\n${conflictMsg}\n\nNo se realizaron modificaciones en la serie.`, 'error');
            return false;
          }

          const blocks = findMaintenanceBlockConflicts(occupancyChangedSeriesList, spaceBlocks);
          if (blocks.length) throw new Error(formatBlockConflictMessage(blocks[0]));
          const seriesEditRuleCheck = validateReservationBusinessRules({
            candidates: updatedSeriesList,
            existingReservations: cleanReservations,
            spaces: getCatalogSpaces(),
            spaceBlocks,
            equipmentCatalog: getCatalogEquipment(),
            user: currentUser,
            mode: 'edit',
            previousById: seriesMatchById,
            allowConflictOverride,
            allowBirthdayLimitOverride,
            excludeReservationIds: seriesMatches.map((m) => m.id)
          });
          if (!seriesEditRuleCheck.valid) {
            throw new Error(seriesEditRuleCheck.errors[0]?.message || 'La serie incumple una regla de negocio.');
          }
          const materialSeriesList = updatedSeriesList.filter((r) =>
            hasReservationMaterialChange(seriesMatchById.get(r.id), r)
          );
          if (materialSeriesList.length === 0 && idsToDelete.length === 0) {
            setIsReservationModalOpen(false);
            setEditingReservation(null);
            triggerSyncToast('✓ Sin cambios pendientes por guardar', 'info');
            return true;
          }
          const relevantSeriesVersionIds = new Set([...materialSeriesList.map(r => r.id), ...idsToDelete, reserva.id]);
          const confirmedWrite = await commitReservationChanges(materialSeriesList, {
            deletedIds: idsToDelete, allowConflictOverride, allowBirthdayLimitOverride,
            requireAtomic: true, expectedVersions: Object.fromEntries([...seriesMatches, reserva].filter(r => relevantSeriesVersionIds.has(r.id)).map(r => [r.id, r.version || 0]))
          });
          void safeAudit({
            action: 'UPDATE',
            description: `Actualizada serie recurrente de ${materialSeriesList.length} reservas para '${reserva.tipoActividad || 'Actividad'}' (${reserva.responsable})`,
            reservaId: finalSeriesId,
            user: currentUser,
            reservaTitle: reserva.tipoActividad,
            reservaFecha: reserva.fecha,
            reservaEspacio: reserva.espacio,
            reservaHorario: `${reserva.horaInicio} - ${reserva.horaFin}`,
            reservaResponsable: reserva.responsable,
            previousState: seriesMatches.filter(r => materialSeriesList.some(next => next.id === r.id) || idsToDelete.includes(r.id)),
            newState: confirmedWrite.reservations,
            newStateIsConfirmed: true
          });
          applyConfirmed(confirmedWrite);

          // Close only after the write confirms all requested changes.
          setIsReservationModalOpen(false);
          setEditingReservation(null);
          triggerSyncToast(`✓ Serie actualizada y confirmada (${materialSeriesList.length || idsToDelete.length} sesiones)`, 'success');



          if (conflictsFound.length > 0) {
            setConflictReportData({
              isOpen: true,
              savedCount: updatedSeriesList.length,
              conflicts: conflictsFound
            });
            try { notifyTopamiento(conflictsFound); } catch (error) { console.warn('Reserva confirmada; notificación pendiente:', error); }
          }

          if (reserva.importante === 'Sí') {
            try { notifyImportantActivity(reserva, 'updated'); } catch (error) { console.warn('Reserva confirmada; notificación pendiente:', error); }
          }

          return true;
        }
      }

      // -------------------------------------------------------------
      // CASE 2: CREATE NEW SERIES OR MULTI-SEGMENT RESERVATIONS
      // -------------------------------------------------------------
      if (updateWholeSeries && seriesIdForExceptions) {
        triggerSyncToast('No hay sesiones pendientes para actualizar. Las sesiones pasadas se conservan.', 'warning');
        return false;
      }
      const isMultiSlot = explicitSlots.length > 0;
      const isSeriesCreation = generateSeries || isMultiSlot || (reserva.actividadRecurrente === 'Sí' && explicitSlots.length > 1);

      if (isSeriesCreation) {
        if (!userCanCreateReservations(currentUser)) {
          triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
          return false;
        }

        const isMultiSpaceSingleDay = (reserva.tipoRecurrencia === 'doble_espacio') ||
          (explicitSlots.length === 2 && explicitSlots[0].fecha === explicitSlots[1].fecha && reserva.actividadRecurrente !== 'Sí');

        const seriesId = isMultiSpaceSingleDay
          ? (reserva.serieRecurrente || reserva.recurrenteId || `DBL_${reserva.id}`.slice(0, 128))
          : (reserva.serieRecurrente || reserva.recurrenteId || `SER_${reserva.id}`.slice(0, 128));

        let itemsToGenerate: typeof explicitSlots = [];
        if (explicitSlots.length > 0) {
          itemsToGenerate = explicitSlots;
        } else {
          const totalWeeks = reserva.totalEnSerie || 12;
          const baseDate = parseISO(reserva.fecha);
          for (let i = 0; i < totalWeeks; i++) {
            itemsToGenerate.push({
              fecha: format(addWeeks(baseDate, i), 'yyyy-MM-dd'),
              horaInicio: reserva.horaInicio || '10:00',
              horaFin: reserva.horaFin || '11:00',
              espacio: reserva.espacio || 'GIMNASIO',
              terminaDiaSiguiente: Boolean(reserva.terminaDiaSiguiente)
            });
          }
        }

        const totalCount = itemsToGenerate.length;
        const usedIds = new Set<string>();
        const nowIso = new Date().toISOString();

        const seriesList: Reservation[] = itemsToGenerate.map((item, i) => {
          const clonedEquip = reserva.equipamientoSolicitado
            ? JSON.parse(JSON.stringify(reserva.equipamientoSolicitado))
            : [];

          const uniqueId = i === 0 ? reserva.id : `${generateSecureId('RSV')}_${i + 1}`;
          usedIds.add(uniqueId);

          return normalizeReservationInput({
            ...reserva,
            version: 0,
            id: uniqueId,
            fecha: item.fecha.trim().split('T')[0],
            cantidadTortas: item.cantidadTortas,
            horaInicio: item.horaInicio.trim(),
            horaFin: item.horaFin.trim(),
            terminaDiaSiguiente: item.terminaDiaSiguiente !== undefined ? Boolean(item.terminaDiaSiguiente) : Boolean(reserva.terminaDiaSiguiente),
            espacio: normalizeSpaceName(item.espacio || reserva.espacio || 'GIMNASIO'),
            responsable: (reserva.responsable || '').trim(),
            tipoActividad: (reserva.tipoActividad || '').trim(),
            descripcion: (reserva.descripcion || '').trim(),
            estado: 'activa',
            realizada: 'No',
            actividadRecurrente: isMultiSpaceSingleDay ? 'No' : (totalCount > 1 || reserva.actividadRecurrente === 'Sí' ? 'Sí' : 'No'),
            serieRecurrente: seriesId,
            recurrenteId: seriesId,
            indiceEnSerie: i + 1,
            totalEnSerie: totalCount,
            tipoRecurrencia: isMultiSpaceSingleDay ? 'doble_espacio' : reserva.tipoRecurrencia,
            equipamientoSolicitado: clonedEquip,
            createdBy: reserva.createdBy || currentUser?.username || currentUser?.name || 'sistema',
            createdAt: reserva.createdAt || nowIso,
            updatedAt: nowIso
          });
        });

        const deletedSet = getDeletedIds();
        const cleanReservations = reservations.filter(
          (r) => !deletedSet.has(r.id) && isReservationActiveForAvailability(r, deletedSet)
        );

        // Detect any conflicts independently for every candidate segment against database
        const conflictsFound = detectBatchConflicts(seriesList, cleanReservations);

        if (conflictsFound.length > 0 && !allowConflictOverride) {
          const firstConflict = conflictsFound[0];
          const conflictMsg = formatConflictMessage(firstConflict);
          triggerSyncToast(`Creación bloqueada por conflicto de disponibilidad:\n\n${conflictMsg}\n\nNo se crearon las reservas.`, 'error');
          return false;
        }
        const seriesBlocks = findMaintenanceBlockConflicts(seriesList, spaceBlocks);
        if (seriesBlocks.length > 0) {
          throw new Error(formatBlockConflictMessage(seriesBlocks[0]));
        }
        const createSeriesRules = validateReservationBusinessRules({
          candidates: seriesList,
          existingReservations: cleanReservations,
          spaces: getCatalogSpaces(),
          spaceBlocks,
          equipmentCatalog: getCatalogEquipment(),
          user: currentUser,
          mode: 'create',
          allowConflictOverride,
          allowBirthdayLimitOverride
        });
        if (!createSeriesRules.valid) {
          throw new Error(createSeriesRules.errors[0]?.message || 'La creación de serie incumple una regla de negocio.');
        }

        const confirmedWrite = await saveReservationsBatch(seriesList, { allowConflictOverride, allowBirthdayLimitOverride, intent: 'create' });
        void safeAudit({
          action: 'CREATE',
          description: `Creada serie recurrente de ${seriesList.length} reservas para '${reserva.tipoActividad || 'Actividad'}' (${reserva.espacio})`,
          reservaId: seriesId || seriesList[0]?.id || 'SERIES',
          user: currentUser,
          reservaTitle: reserva.tipoActividad,
          reservaFecha: reserva.fecha,
          reservaEspacio: reserva.espacio,
          reservaHorario: `${reserva.horaInicio} - ${reserva.horaFin}`,
          reservaResponsable: reserva.responsable,
          newState: confirmedWrite.reservations,
          newStateIsConfirmed: true
        });
        applyConfirmed(confirmedWrite);

        // Close only after the write confirms all requested changes.
        setIsReservationModalOpen(false);
        setEditingReservation(null);
        triggerSyncToast(`✓ Serie de ${seriesList.length} reservas creada y confirmada`, 'success');



        // If conflicts were found across any dates/spaces, notify without truncating
        if (conflictsFound.length > 0) {
          setConflictReportData({
            isOpen: true,
            savedCount: seriesList.length,
            conflicts: conflictsFound
          });
          try { notifyTopamiento(conflictsFound); } catch (error) { console.warn('Reserva confirmada; notificación pendiente:', error); }
        }

        if (reserva.importante === 'Sí') {
          try { notifyImportantActivity(reserva, 'created'); } catch (error) { console.warn('Reserva confirmada; notificación pendiente:', error); }
        }

        return true;
      } else {
        // -------------------------------------------------------------
        // CASE 3: SINGLE STANDALONE RESERVATION
        // -------------------------------------------------------------
        const nowIso = new Date().toISOString();
        const baseReserva = isSingleDayMultiSpaceReservation(reserva)
          ? {
            ...reserva,
            actividadRecurrente: 'No' as const,
            serieRecurrente: undefined,
            recurrenteId: undefined
          }
          : reserva;

        const cleanReserva: Reservation = normalizeReservationInput({
          ...baseReserva,
          id: baseReserva.id || generateSecureId('RSV'),
          fecha: baseReserva.fecha.trim().split('T')[0],
          horaInicio: baseReserva.horaInicio.trim(),
          horaFin: baseReserva.horaFin.trim(),
          espacio: normalizeSpaceName(baseReserva.espacio || 'GIMNASIO'),
          responsable: (baseReserva.responsable || '').trim(),
          tipoActividad: (baseReserva.tipoActividad || '').trim(),
          descripcion: (baseReserva.descripcion || '').trim(),
          estado: baseReserva.estado || 'activa',
          realizada: baseReserva.realizada || 'No',
          createdBy: baseReserva.createdBy || currentUser?.username || currentUser?.name || 'sistema',
          createdAt: baseReserva.createdAt || nowIso,
          updatedAt: nowIso
        });

        const existingRes = reservations.find((r) => r.id === cleanReserva.id);
        const isEditing = !!existingRes;
        if (isEditing && !userCanEditReservations(currentUser)) {
          triggerSyncToast('Permiso denegado: No tienes autorización para modificar reservas existentes (gestión controlada por Cristian Shute).', 'error');
          return false;
        }
        if (!isEditing && !userCanCreateReservations(currentUser)) {
          triggerSyncToast('Permiso denegado: No tienes autorización para registrar nuevas reservas (gestión controlada por Cristian Shute).', 'error');
          return false;
        }
        if (isEditing && existingRes && !hasReservationMaterialChange(existingRes, cleanReserva)) {
          setIsReservationModalOpen(false);
          setEditingReservation(null);
          triggerSyncToast('✓ Sin cambios pendientes por guardar', 'info');
          return true;
        }
        const deletedSet = getDeletedIds();
        const cleanReservations = reservations.filter(
          (r) => !deletedSet.has(r.id) && isReservationActiveForAvailability(r, deletedSet)
        );
        const occupancyChanged = !isEditing || hasReservationOccupancyChange(existingRes, cleanReserva);
        const conflictsFound = occupancyChanged
          ? detectBatchConflicts([cleanReserva], cleanReservations, new Set([cleanReserva.id]))
          : [];

        if (conflictsFound.length > 0 && !allowConflictOverride) {
          const firstConflict = conflictsFound[0];
          const conflictMsg = formatConflictMessage(firstConflict);
          triggerSyncToast(`Operación bloqueada por conflicto de disponibilidad:\n\n${conflictMsg}\n\nNo se guardó la reserva.`, 'error');
          return false;
        }
        if (occupancyChanged) {
          const singleBlocks = findMaintenanceBlockConflicts([cleanReserva], spaceBlocks);
          if (singleBlocks.length > 0) {
            throw new Error(formatBlockConflictMessage(singleBlocks[0]));
          }
        }
        const singleRuleCheck = validateReservationBusinessRules({
          candidates: [cleanReserva],
          existingReservations: cleanReservations,
          spaces: getCatalogSpaces(),
          spaceBlocks,
          equipmentCatalog: getCatalogEquipment(),
          user: currentUser,
          mode: isEditing ? 'edit' : 'create',
          previousById: existingRes ? new Map([[existingRes.id, existingRes]]) : undefined,
          allowConflictOverride,
          allowBirthdayLimitOverride,
          excludeReservationIds: [cleanReserva.id]
        });
        if (!singleRuleCheck.valid) {
          throw new Error(singleRuleCheck.errors[0]?.message || 'La reserva incumple una regla de negocio.');
        }

        const useOptimisticSingle = !allowConflictOverride && !allowBirthdayLimitOverride;
        if (useOptimisticSingle) {
          const draftStorageKey = getDraftStorageKey(isEditing ? existingRes : null, false);
          const existingStored = getStoredDraft(draftStorageKey);
          const summaryLabel = (cleanReserva.tipoActividad ? `${cleanReserva.tipoActividad}: ` : '') +
            (cleanReserva.responsable?.trim() || cleanReserva.descripcion?.trim() || 'Reserva sin título');
          const preservedDraft: AutosavedReservationDraft = existingStored
            ? { ...existingStored, savedAt: Date.now(), formData: cleanReserva, summaryLabel }
            : {
                version: 1,
                savedAt: Date.now(),
                contextKey: draftStorageKey,
                isEditing,
                isDuplicating: false,
                targetId: isEditing ? cleanReserva.id : undefined,
                summaryLabel,
                formData: cleanReserva,
                bookingMode: 'single',
                specificDates: [cleanReserva.fecha],
                selectedDays: [],
                recurrenceStartDate: cleanReserva.fecha,
                recurrenceEndDate: cleanReserva.fecha,
                useCustomSchedulesPerDate: false,
                dateSchedules: {},
                useCustomSchedulesPerDay: false,
                daySchedules: {},
                enableSingleSecondSpace: false,
                singleSecondSpace: '',
                singleSecondStartTime: '10:00',
                singleSecondEndTime: '11:00',
              };
          inMemoryPreservedDrafts.set(draftStorageKey, preservedDraft);
          draftContextToRestore = { storageKey: draftStorageKey, draft: preservedDraft };
          activeOptimisticHandle = optimisticOverlay.applyReservationPatch({
            opId: `res:upsert:${cleanReserva.id}:${++optimisticOpSeq.current}`,
            upserts: [cleanReserva],
            deletedIds: [],
          });
          setIsReservationModalOpen(false);
          setEditingReservation(null);
        }

        const confirmedWrite = await saveReservation(cleanReserva, { allowConflictOverride, allowBirthdayLimitOverride, ...(isEditing ? {} : { intent: 'create' as const }) });
        if (isEditing && existingRes) {
          const diffs = computeReservationDiff(existingRes, cleanReserva);
          void safeAudit({
            action: 'UPDATE',
            description: `Modificada reserva '${cleanReserva.tipoActividad || 'Actividad'}' de ${cleanReserva.responsable || 'Responsable'} (${diffs.length} cambios)`,
            reservaId: cleanReserva.id,
            user: currentUser,
            reservaTitle: cleanReserva.tipoActividad,
            reservaFecha: cleanReserva.fecha,
            reservaEspacio: cleanReserva.espacio,
            reservaHorario: `${cleanReserva.horaInicio} - ${cleanReserva.horaFin}`,
            reservaResponsable: cleanReserva.responsable,
            previousState: existingRes,
            newState: confirmedWrite.reservations,
            newStateIsConfirmed: true,
            diffs
          });
        } else {
          void safeAudit({
            action: 'CREATE',
            description: `Creada reserva '${cleanReserva.tipoActividad || 'Actividad'}' para ${cleanReserva.responsable || 'Responsable'} (${cleanReserva.espacio})`,
            reservaId: cleanReserva.id,
            user: currentUser,
            reservaTitle: cleanReserva.tipoActividad,
            reservaFecha: cleanReserva.fecha,
            reservaEspacio: cleanReserva.espacio,
            reservaHorario: `${cleanReserva.horaInicio} - ${cleanReserva.horaFin}`,
            reservaResponsable: cleanReserva.responsable,
            newState: confirmedWrite.reservations,
            newStateIsConfirmed: true
          });
        }
        applyConfirmed(confirmedWrite);
        activeOptimisticHandle?.commit();
        activeOptimisticHandle = null;
        if (draftContextToRestore) {
          inMemoryPreservedDrafts.delete(draftContextToRestore.storageKey);
          removeStoredDraft(draftContextToRestore.storageKey);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('reservation-draft-updated'));
          }
          draftContextToRestore = null;
        }

        if (!useOptimisticSingle) {
          setIsReservationModalOpen(false);
          setEditingReservation(null);
        }
        triggerSyncToast(isEditing ? '✓ Reserva actualizada y confirmada' : '✓ Reserva guardada y confirmada', 'success');



        if (conflictsFound.length > 0) {
          setConflictReportData({
            isOpen: true,
            savedCount: 1,
            conflicts: conflictsFound
          });
          try { notifyTopamiento(conflictsFound); } catch (error) { console.warn('Reserva confirmada; notificación pendiente:', error); }
        }

        if (cleanReserva.importante === 'Sí') {
          try { notifyImportantActivity(cleanReserva, isEditing ? 'updated' : 'created'); } catch (error) { console.warn('Reserva confirmada; notificación pendiente:', error); }
        }

        return true;
      }
    } catch (err: any) {
      const hadOptimisticRollback = Boolean(activeOptimisticHandle);
      activeOptimisticHandle?.rollback();
      if (draftContextToRestore && typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
        try {
          const sanitized = sanitizeDraftForLocalStorage(draftContextToRestore.draft);
          localStorage.setItem(draftContextToRestore.storageKey, JSON.stringify(sanitized));
          localStorage.setItem(ACTIVE_CONTEXT_KEY, draftContextToRestore.storageKey);
          window.dispatchEvent(new Event('reservation-draft-updated'));
        } catch {
          // Keep in-memory preserved draft even if storage is unavailable
        }
      }
      console.error('Error saving reservation:', err);
      if (err instanceof ReservationWriteError && err.cause instanceof ReservationVersionError && err.cause.current) {
        const current = err.cause.current;
        window.dispatchEvent(new CustomEvent('reservation-version-conflict', { detail: current }));
        setReservations(prev => prev.map(r => r.id === current.id ? current : r).sort(compareReservationsByDate));
      }
      if (err instanceof ReservationWriteError && err.result.confirmedIds.length) {
        const confirmed = new Map(getLocalCache().map(r => [r.id, r]));
        const ids = new Set(err.result.confirmedIds);
        setReservations(prev => { const map = new Map(prev.map(r => [r.id, r])); ids.forEach(id => { if (confirmed.has(id)) map.set(id, confirmed.get(id)!); else map.delete(id); }); return [...map.values()].sort(compareReservationsByDate); });
        const partialMsg = `Guardado parcial: se confirmaron ${err.result.confirmedIds.length} reserva(s), pero el resto falló (${humanizeSystemError(err, { operation: 'guardar el lote completo' })}).`;
        if (hadOptimisticRollback) setCrudErrorAlert(partialMsg);
        triggerSyncToast(partialMsg, 'warning');
        return false;
      }
      const errMsg = humanizeSystemError(err, { operation: 'guardar la reserva' });
      if (hadOptimisticRollback) setCrudErrorAlert(errMsg);
      triggerSyncToast(errMsg, 'error');
      return false;
    } finally { inFlightSubmissions.current.delete(submissionKey); }
  }, [reservations, currentUser, spaceBlocks, triggerSyncToast, setReservations, setIsReservationModalOpen, setEditingReservation, setConflictReportData]);

  const handleMoveReservation = useCallback(async (
    original: Reservation,
    target: Reservation,
    scope: RecurringMoveScope,
    options?: { suppressSuccessToast?: boolean }
  ): Promise<boolean> => {
    const moveKey = `move:${scope}:${original.id}:${target.fecha}:${target.horaInicio}:${target.horaFin}:${target.espacio}:${Boolean(target.terminaDiaSiguiente)}`;
    if (inFlightSubmissions.current.has(moveKey)) return false;
    if (!userCanEditReservations(currentUser)) {
      triggerSyncToast('No tienes permiso para mover reservas.', 'error'); return false;
    }
    inFlightSubmissions.current.add(moveKey);
    setCrudErrorAlert(null);
    let moveOptimisticHandle: ReturnType<typeof optimisticOverlay.applyReservationPatch> | null = null;
    try {
      const today = getChileLocalDateString();
      const startDate = getSeriesEditStartDate(scope, original.fecha, today);
      const liveRows = scope === 'single' ? reservations : await queryReservationsBySeries(original.serieRecurrente || original.recurrenteId || '', startDate);
      const liveOriginal = liveRows.find(r => r.id === original.id);
      if (liveOriginal && !isReservationActiveForAvailability(liveOriginal)) throw new Error('La sesión ya no está activa. Recarga la agenda.');
      if ((!liveOriginal && original.fecha >= startDate) || liveOriginal && (liveOriginal.version || 0) !== (original.version || 0)) {
        throw new Error('La reserva cambió por otro usuario. Recarga la agenda antes de moverla.');
      }
      const batch = buildReservationMoveBatch(original, target, scope, liveRows, today);
      const history = [...new Map([...reservations, ...liveRows].map(r => [r.id, r])).values()];
      const requestedCount = batch.updatedReservations.length;
      // Recheck after each omission: its original slot remains occupied and can
      // prevent another session from moving (including across midnight).
      while (batch.updatedReservations.length) {
        const blocks = findMaintenanceBlockConflicts(batch.updatedReservations, spaceBlocks);
        const conflicts = detectBatchConflicts(batch.updatedReservations, history, new Set(batch.affectedIds));
        if (scope === 'single') {
          if (blocks.length) throw new Error(formatBlockConflictMessage(blocks[0]));
          if (conflicts.length) throw new Error(formatConflictMessage(conflicts[0]));
        }
        const unavailableIds = new Set([...blocks, ...conflicts].map(c => c.reserva.id));
        if (!unavailableIds.size) break;
        batch.updatedReservations = batch.updatedReservations.filter(r => !unavailableIds.has(r.id));
        batch.affectedIds = batch.updatedReservations.map(r => r.id);
      }
      if (!batch.updatedReservations.length) {
        triggerSyncToast('No hay sesiones disponibles para mover. Todas se conservaron sin cambios.', 'warning');
        return false;
      }
      const skippedCount = requestedCount - batch.updatedReservations.length;
      batch.description = batch.description!.replace(`Movidas ${requestedCount} reservas`, `Movidas ${batch.updatedReservations.length} reservas`);
      if (skippedCount) batch.description += ` Omitidas ${skippedCount} sesiones sin disponibilidad; se conservan sin cambios.`;
      const afterMove = [...history.filter(r => !batch.affectedIds.includes(r.id) && isReservationActiveForAvailability(r)), ...batch.updatedReservations];
      for (const row of batch.updatedReservations) {
        if (checkLoanScheduleLimit(row.horaInicio, row.horaFin, Boolean(row.terminaDiaSiguiente)).requiresAuthorization && !row.horarioExtendidoAutorizado) {
          throw new Error(`El horario del ${row.fecha} requiere autorización. Ajusta esa sesión desde el formulario.`);
        }
        for (const interval of getTimeIntervalsForReservation(row)) {
          const availability = calculateEquipmentAvailability(interval.date, interval.startMin, interval.endMin, afterMove, getStoredEquipment(), [row.id]);
          for (const request of row.equipamientoSolicitado || []) {
            const item = availability.find(a => a.item.id === request.equipmentId);
            if (!item || request.quantity > item.availableQuantity) throw new Error(`Equipamiento no disponible el ${row.fecha}: ${request.equipmentName}.`);
          }
        }
      }
      if (scope === 'single') {
        moveOptimisticHandle = optimisticOverlay.applyReservationPatch({
          opId: `res:move:${original.id}:${++optimisticOpSeq.current}`,
          upserts: batch.updatedReservations,
          deletedIds: [],
        });
      }
      const result = await commitReservationChanges(batch.updatedReservations, { requireAtomic: true, allowConflictOverride: false, intent: 'update' });
      applyConfirmed(result);
      moveOptimisticHandle?.commit();
      moveOptimisticHandle = null;
      void safeAudit({
        action: 'UPDATE', description: batch.description!, reservaId: original.id, user: currentUser,
        reservaTitle: original.tipoActividad, reservaFecha: original.fecha, reservaEspacio: target.espacio,
        previousState: history.filter(r => batch.affectedIds.includes(r.id)), newState: result.reservations, newStateIsConfirmed: true
      });
      if (!options?.suppressSuccessToast) {
        triggerSyncToast(`✓ Movimiento confirmado (${result.reservations.length} reservas).${skippedCount ? ` Sesiones omitidas por falta de disponibilidad: ${skippedCount}. Se conservaron sin cambios.` : ''}`, skippedCount ? 'warning' : 'success');
      }
      return true;
    } catch (err: any) {
      const hadOptimisticRollback = Boolean(moveOptimisticHandle);
      moveOptimisticHandle?.rollback();
      const errMsg = humanizeSystemError(err, { operation: 'mover la actividad' });
      if (hadOptimisticRollback) setCrudErrorAlert(errMsg);
      triggerSyncToast(errMsg, 'error');
      return false;
    } finally { inFlightSubmissions.current.delete(moveKey); }
  }, [reservations, currentUser, spaceBlocks, triggerSyncToast, setReservations]);

  const handleMergeReservations = useCallback(async (
    targetReservationId: string,
    sourceReservationIds: string[]
  ): Promise<boolean> => {
    const sourceIds = [...new Set(sourceReservationIds)];
    if (!targetReservationId || !sourceIds.length || sourceIds.some(id => !id || id === targetReservationId)) {
      triggerSyncToast('Debes seleccionar al menos una reserva distinta de la principal para unificarlas.', 'error');
      return false;
    }

    if (!userCanEditReservations(currentUser) || !userCanDeleteReservations(currentUser)) {
      triggerSyncToast('Permiso denegado: No tienes autorización para unificar o fusionar reservas (gestión controlada por Cristian Shute).', 'error');
      return false;
    }

    const target = reservations.find((r) => r.id === targetReservationId);
    const sources = sourceIds.map(id => reservations.find(r => r.id === id));

    if (!target || sources.some(r => !r)) {
      triggerSyncToast('No se encontró una de las reservas seleccionadas para la unificación.', 'error');
      return false;
    }

    const selectedSources = sources as Reservation[];
    const deletedSet = getDeletedIds();
    if ([target, ...selectedSources].some(r => r.fecha !== target.fecha || !isReservationActiveForAvailability(r, deletedSet))) {
      triggerSyncToast('Todas las reservas seleccionadas deben estar activas y programadas el mismo día.', 'error');
      return false;
    }
    const mergedReserva: Reservation = {
      ...buildMergedReservation(target, selectedSources),
      editadoPor: currentUser?.name || currentUser?.username || 'Usuario',
      fechaEdicion: format(new Date(), 'dd/MM/yyyy HH:mm:ss'),
      version: target.version || 0,
      updatedAt: new Date().toISOString()
    };

    // Check other activities, excluding every reservation included in the merge.
    const cleanReservations = reservations.filter(
      (r) => !deletedSet.has(r.id) && isReservationActiveForAvailability(r, deletedSet)
    );
    const mergedIds = new Set([target.id, ...sourceIds]);
    const conflicts = detectBatchConflicts([mergedReserva], cleanReservations, mergedIds);
    if (conflicts.length > 0) {
      const firstConflict = conflicts[0];
      const conflictMsg = formatConflictMessage(firstConflict);
      triggerSyncToast(`No se pueden juntar las reservas debido a un conflicto con otra actividad:\n\n${conflictMsg}`, 'error');
      return false;
    }
    const mergeBlocks = findMaintenanceBlockConflicts([mergedReserva], spaceBlocks);
    if (mergeBlocks.length > 0) {
      triggerSyncToast(formatBlockConflictMessage(mergeBlocks[0]), 'error');
      return false;
    }
    if ((mergedReserva.equipamientoSolicitado || []).length > 0) {
      const afterMerge = [...cleanReservations.filter(r => !mergedIds.has(r.id)), mergedReserva];
      for (const interval of getTimeIntervalsForReservation(mergedReserva)) {
        const availability = calculateEquipmentAvailability(interval.date, interval.startMin, interval.endMin, afterMerge, getStoredEquipment(), mergedReserva.id);
        for (const request of mergedReserva.equipamientoSolicitado || []) {
          const item = availability.find(a => a.item.id === request.equipmentId);
          if (item && (request.quantity < 0 || request.quantity > item.availableQuantity)) {
            triggerSyncToast(`Equipamiento no disponible el ${mergedReserva.fecha}: ${request.equipmentName || request.equipmentId}.`, 'error');
            return false;
          }
        }
      }
    }

    try {
      const confirmedWrite = await commitReservationChanges([mergedReserva], {
        deletedIds: sourceIds,
        requireAtomic: true,
        expectedVersions: Object.fromEntries([target, ...selectedSources].map(r => [r.id, r.version || 0]))
      });
      applyConfirmed(confirmedWrite);
      triggerSyncToast(`${selectedSources.length + 1} reservas unificadas y confirmadas.`, 'success');
      void safeAudit({
        action: 'UPDATE',
        description: `${selectedSources.length + 1} reservas unificadas: '${target.tipoActividad}' (${target.horaInicio}-${target.horaFin}) se unió con ${selectedSources.map(r => `'${r.tipoActividad}' (${r.horaInicio}-${r.horaFin} en ${r.espacio})`).join(', ')}. Horario resultante: ${mergedReserva.horaInicio}-${mergedReserva.horaFin} en ${mergedReserva.espacio}`,
        reservaId: mergedReserva.id,
        user: currentUser,
        reservaTitle: mergedReserva.tipoActividad,
        reservaFecha: mergedReserva.fecha,
        reservaEspacio: mergedReserva.espacio,
        reservaHorario: `${mergedReserva.horaInicio} - ${mergedReserva.horaFin}`,
        reservaResponsable: mergedReserva.responsable,
        previousState: [target, ...selectedSources],
        newState: confirmedWrite.reservations,
        newStateIsConfirmed: true
      });
    } catch (err: any) { triggerSyncToast(humanizeSystemError(err, { operation: 'unificar las reservas' }), 'error'); return false; }

    return true;
  }, [reservations, spaceBlocks, currentUser, triggerSyncToast, setReservations]);

  const handleUpdateReservation = useCallback(async (updated: Reservation): Promise<boolean> => {
    if (!userCanEditReservations(currentUser)) {
      triggerSyncToast('Permiso denegado: No tienes autorización para modificar reservas (gestión controlada por Cristian Shute).', 'error');
      return false;
    }
    const previous = reservations.find((r) => r.id === updated.id) || (selectedReservation?.id === updated.id ? selectedReservation : undefined);
    const isReactivating = previous?.estado === 'cancelada' && (updated.estado || 'activa') === 'activa';
    if (isReactivating) {
      const slotConflicts = checkSingleConflict(updated, reservations, [updated.id]);
      if (slotConflicts.length > 0) {
        triggerSyncToast(
          `No se puede reactivar: horario ocupado por "${slotConflicts[0].tipoActividad}" (${slotConflicts[0].horaInicio}–${slotConflicts[0].horaFin}).`,
          'error',
        );
        return false;
      }
      const blockConflicts = findMaintenanceBlockConflicts([updated], spaceBlocks);
      if (blockConflicts.length > 0) {
        triggerSyncToast(formatBlockConflictMessage(blockConflicts[0]), 'error');
        return false;
      }
    }
    const updateKey = `update:${updated.id}:${updated.estado || 'activa'}:${updated.version ?? 0}`;
    if (inFlightSubmissions.current.has(updateKey)) return false;
    inFlightSubmissions.current.add(updateKey);
    setCrudErrorAlert(null);
    const handle = optimisticOverlay.applyReservationPatch({
      opId: `res:update:${updated.id}:${++optimisticOpSeq.current}`,
      upserts: [updated],
      deletedIds: [],
    });
    if (selectedReservation?.id === updated.id) {
      setSelectedReservation(updated);
    }
    try {
      const result = await saveReservation(updated);
      const confirmed = result.reservations[0];
      applyConfirmed(result);
      handle.commit();
      if (confirmed && previous?.estado !== confirmed.estado) {
        triggerSyncToast(
          confirmed.estado === 'cancelada'
            ? 'Reserva cancelada y horario liberado.'
            : 'Reserva reactivada correctamente.',
          'success',
        );
      }
      return true;
    } catch (error: any) {
      handle.rollback();
      if (selectedReservation?.id === updated.id && previous) {
        setSelectedReservation(previous);
      }
      const errMsg = error?.message || 'No se pudo actualizar la reserva.';
      setCrudErrorAlert(errMsg);
      triggerSyncToast(errMsg, 'error');
      return false;
    } finally {
      inFlightSubmissions.current.delete(updateKey);
    }
  }, [currentUser, reservations, selectedReservation, spaceBlocks, triggerSyncToast, setReservations, setSelectedReservation]);

  const handleSetReplacementActive = useCallback(async (selected: Reservation, active: boolean): Promise<void> => {
    if (!userCanEditReservations(currentUser)) return;
    const linkedId = selected.reemplazaReservaId || selected.reemplazadaPorReservaId;
    if (!linkedId) return;
    const ids = [selected.id, linkedId];
    const replaceKey = `replacement:${ids.slice().sort().join(':')}:${active ? '1' : '0'}`;
    if (inFlightSubmissions.current.has(replaceKey)) return;
    inFlightSubmissions.current.add(replaceKey);
    setCrudErrorAlert(null);
    let handle: ReturnType<typeof optimisticOverlay.applyReservationPatch> | null = null;
    const previousSelected = selectedReservation;
    const updatePair = (rows: (Reservation | null)[]) => {
      const byId = new Map(rows.filter((r): r is Reservation => !!r).map(r => [r.id, r]));
      setReservations(prev => [...prev.filter(r => !ids.includes(r.id)), ...byId.values()].sort(compareReservationsByDate));
      if (previousSelected && ids.includes(previousSelected.id)) {
        setSelectedReservation(byId.get(previousSelected.id) || null);
      }
    };
    try {
      const related = reservations.find(r => r.id === linkedId) || await fetchReservationById(linkedId);
      const pair = setReplacementActive(selected, related, active);
      const target = active ? pair[1] : pair[0];
      if (checkSingleConflict(target, reservations, ids).length) {
        throw new Error(`Horario ocupado en ${target.espacio}, ${target.fecha}, de ${target.horaInicio} a ${target.horaFin}.`);
      }
      handle = optimisticOverlay.applyReservationPatch({
        opId: `res:replacement:${selected.id}:${++optimisticOpSeq.current}`,
        upserts: pair,
        deletedIds: [],
      });
      if (previousSelected && ids.includes(previousSelected.id)) {
        const nextSel = pair.find(r => r.id === previousSelected.id);
        if (nextSel) setSelectedReservation(nextSel);
      }
      const result = await saveReservationsBatch(pair, {
        intent: 'update', requireAtomic: true,
        expectedVersions: Object.fromEntries(pair.map(r => [r.id, r.version ?? 0])),
      });
      updatePair(result.reservations);
      handle.commit();
      handle = null;
      triggerSyncToast(active ? 'Reemplazo reactivado.' : 'Reserva original reactivada.', 'success');
    } catch (error) {
      const hadOptimisticRollback = Boolean(handle);
      handle?.rollback();
      if (previousSelected && ids.includes(previousSelected.id)) {
        setSelectedReservation(previousSelected);
      }
      const errMsg = error instanceof Error ? error.message : 'No se pudo cambiar el reemplazo.';
      if (hadOptimisticRollback) setCrudErrorAlert(errMsg);
      triggerSyncToast(errMsg, 'error');
      try {
        updatePair(await Promise.all(ids.map(fetchReservationById)));
      } catch {
        // A failed refresh must preserve the last known agenda.
      }
    } finally {
      inFlightSubmissions.current.delete(replaceKey);
    }
  }, [currentUser, reservations, selectedReservation, triggerSyncToast, setReservations, setSelectedReservation]);

  return {
    handleMoveReservation,
    handleCreateOrUpdate,
    handleDelete,
    handleDeleteDay,
    handleConfirmDeleteSingle,
    handleConfirmDeleteSeries,
    handleConfirmDeleteScope,
    handleRequestDelete,
    handleSubmitDeleteRequest,
    handleAuthorizeDelete,
    handleRejectDeleteRequest,
    handleClearParticipants,
    handleQuickToggleRealizada,
    handleSyncAllToFirebase,
    handleImportReservations,
    handleDeleteAllHolidays,
    handleDeleteHalfDayAfternoonReservations,
    handleDuplicateReservation,
    handleMergeReservations,
    handleUpdateReservation,
    handleSetReplacementActive,
    crudErrorAlert,
    clearCrudErrorAlert
  };
}
