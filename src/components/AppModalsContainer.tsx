import type { ScopedDeleteProps } from './RecurringDeleteScopeModal';
import React, { Suspense } from 'react';
import { Reservation, SpaceInfo, SpaceRating, ViewMode, ActivityTypeItem, LoanType, SpaceBlock, EquipmentItem } from '../types';
import { AuthUser, isCoordinatorOrAdmin } from '../services/authService';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { ModalLoadingFallback } from './common/LoadingSkeleton';
import { HalfDayOverrideKeyModal } from './HalfDayOverrideKeyModal';
import type { PendingHalfDayGate } from '../hooks/useReservationModals';

// Lazy-loaded auxiliary modals
const SpaceRatingModal = lazyWithRetry(
  () => import('./SpaceRatingModal').then((m) => ({ default: m.SpaceRatingModal })),
  'SpaceRatingModal'
);
const DeleteConfirmationModal = lazyWithRetry(
  () => import('./DeleteConfirmationModal').then((m) => ({ default: m.DeleteConfirmationModal })),
  'DeleteConfirmationModal'
);
const PendingDeletionsModal = lazyWithRetry(
  () => import('./PendingDeletionsModal').then((m) => ({ default: m.PendingDeletionsModal })),
  'PendingDeletionsModal'
);
const ImportExportModal = lazyWithRetry(
  () => import('./ImportExportModal').then((m) => ({ default: m.ImportExportModal })),
  'ImportExportModal'
);
const AuditLogModal = lazyWithRetry(
  () => import('./AuditLogModal').then((m) => ({ default: m.AuditLogModal })),
  'AuditLogModal'
);
const ConflictReportModal = lazyWithRetry(
  () => import('./ConflictReportModal').then((m) => ({ default: m.ConflictReportModal })),
  'ConflictReportModal'
);
const PrintScheduleModal = lazyWithRetry(
  () => import('./PrintScheduleModal').then((m) => ({ default: m.PrintScheduleModal })),
  'PrintScheduleModal'
);
const FilteredScheduleModal = lazyWithRetry(
  () => import('./FilteredScheduleModal').then((m) => ({ default: m.FilteredScheduleModal })),
  'FilteredScheduleModal'
);
const NotificationCenterModal = lazyWithRetry(
  () => import('./NotificationCenterModal').then((m) => ({ default: m.NotificationCenterModal })),
  'NotificationCenterModal'
);
const PasswordPromptModal = lazyWithRetry(
  () => import('./PasswordPromptModal').then((m) => ({ default: m.PasswordPromptModal })),
  'PasswordPromptModal'
);
const ChangePasswordModal = lazyWithRetry(
  () => import('./ChangePasswordModal').then((m) => ({ default: m.ChangePasswordModal })),
  'ChangePasswordModal'
);
const GmailDispatchModal = lazyWithRetry(
  () => import('./GmailDispatchModal').then((m) => ({ default: m.GmailDispatchModal })),
  'GmailDispatchModal'
);

export interface AppModalsContainerProps {
  currentUser: AuthUser | null;
  reservations: Reservation[];
  spaces: SpaceInfo[];
  spaceBlocks?: SpaceBlock[];
  equipment?: EquipmentItem[];
  activityTypes: ActivityTypeItem[];
  loanTypes: LoanType[];

  // Space Rating
  isRatingModalOpen: boolean;
  ratingTargetReservation: Reservation | null;
  editingRating: SpaceRating | null;
  onCloseRatingModal: () => void;
  onSaveRating: (rating: SpaceRating) => Promise<void>;

  // Delete modal
  isDeleteModalOpen: boolean;
  deleteTargetReservation: Reservation | null;
  onCloseDeleteModal: () => void;
  onConfirmDeleteSingle: (id: string) => void;
  onConfirmDeleteSeries: (seriesId: string) => void;
  onConfirmDeleteScope?: ScopedDeleteProps['onConfirm'];
  onClearParticipants?: (reservation: Reservation) => void;
  onSubmitDeleteRequest?: (
    reservation: Reservation,
    motivo?: string,
    isSeries?: boolean,
    seriesId?: string
  ) => void;
  onAuthorizeDelete?: (reservation: Reservation) => void;
  onRejectDeleteRequest?: (reservation: Reservation) => void;

  // Pending deletions
  isPendingDeletionsModalOpen: boolean;
  pendingReservations: Reservation[];
  onClosePendingDeletionsModal: () => void;
  onSelectPendingReservation: (res: Reservation) => void;

  // Import / Export
  isImportExportModalOpen: boolean;
  filteredExportReservations?: readonly Reservation[];
  onCloseImportExportModal: () => void;
  onImportReservations: (imported: Reservation[]) => Promise<void>;
  onSyncAllToFirebase: () => Promise<any>;
  onRestoreFromBackup: (restored: Reservation[]) => void;

  // Audit Logs
  isAuditLogOpen: boolean;
  auditLogs: any[];
  hasMoreAuditLogs: boolean;
  onLoadMoreAuditLogs: () => Promise<any[]>;
  onCloseAuditLog: () => void;
  onReservationsChanged: () => Promise<void>;

  // Conflict Report
  conflictReportData: {
    isOpen: boolean;
    conflicts: any[];
    savedCount: number;
  };
  onCloseConflictReport: () => void;

  // Print Modal
  isGlobalPrintModalOpen: boolean;
  globalPrintInitialDate?: string;
  onClosePrintModal: () => void;

  // Filtered Schedule Modal
  isFilteredScheduleModalOpen: boolean;
  onCloseFilteredScheduleModal: () => void;

  // Notification Center
  isNotificationCenterOpen: boolean;
  onCloseNotificationCenter: () => void;
  onNavigateToView: (view: ViewMode) => void;
  onSelectReservationFromNotification: (resId: string) => void;

  // Password Prompt
  isPasswordPromptOpen: boolean;
  authActionDescription: string;
  onClosePasswordPrompt: () => void;
  onAuthSuccess: (user: AuthUser) => void;

  // Half-Day CCD Key Gate
  pendingHalfDayGate: PendingHalfDayGate | null;
  onCloseHalfDayGate: () => void;
  onConfirmHalfDayGate: () => void;

  // Change Password
  isChangePasswordOpen: boolean;
  passwordTargetUser: AuthUser | null;
  onCloseChangePassword: () => void;
  onPasswordChanged?: (updatedUser?: AuthUser) => void;

  // Gmail Dispatch
  isGmailDispatchModalOpen: boolean;
  gmailDispatchInitialDate?: string;
  gmailDispatchFilterMode?: 'solo_prestamos' | 'prestamos_y_seleccionadas' | 'actividades_seleccionadas' | 'todas';
  gmailDispatchReservationId?: string;
  onCloseGmailDispatch: () => void;
}

export const AppModalsContainer: React.FC<AppModalsContainerProps> = React.memo(({
  currentUser,
  reservations,
  spaces,
  spaceBlocks,
  equipment,
  activityTypes,
  loanTypes,

  isRatingModalOpen,
  ratingTargetReservation,
  editingRating,
  onCloseRatingModal,
  onSaveRating,

  isDeleteModalOpen,
  deleteTargetReservation,
  onCloseDeleteModal,
  onConfirmDeleteSingle,
  onConfirmDeleteSeries,
  onConfirmDeleteScope,
  onClearParticipants,
  onSubmitDeleteRequest,
  onAuthorizeDelete,
  onRejectDeleteRequest,

  isPendingDeletionsModalOpen,
  pendingReservations,
  onClosePendingDeletionsModal,
  onSelectPendingReservation,

  isImportExportModalOpen,
  filteredExportReservations,
  onCloseImportExportModal,
  onImportReservations,
  onSyncAllToFirebase,
  onRestoreFromBackup,

  isAuditLogOpen,
  auditLogs,
  hasMoreAuditLogs,
  onLoadMoreAuditLogs,
  onCloseAuditLog,
  onReservationsChanged,

  conflictReportData,
  onCloseConflictReport,

  isGlobalPrintModalOpen,
  globalPrintInitialDate,
  onClosePrintModal,

  isFilteredScheduleModalOpen,
  onCloseFilteredScheduleModal,

  isNotificationCenterOpen,
  onCloseNotificationCenter,
  onNavigateToView,
  onSelectReservationFromNotification,

  isPasswordPromptOpen,
  authActionDescription,
  onClosePasswordPrompt,
  onAuthSuccess,

  pendingHalfDayGate,
  onCloseHalfDayGate,
  onConfirmHalfDayGate,

  isChangePasswordOpen,
  passwordTargetUser,
  onCloseChangePassword,
  onPasswordChanged,

  isGmailDispatchModalOpen,
  gmailDispatchInitialDate,
  gmailDispatchFilterMode,
  gmailDispatchReservationId,
  onCloseGmailDispatch
}) => {
  return (
    <>
      {/* Modal de Calificación de Espacios */}
      {isRatingModalOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseRatingModal} />}>
          <SpaceRatingModal
            isOpen={isRatingModalOpen}
            reservation={ratingTargetReservation}
            existingRating={editingRating}
            currentUserName={currentUser?.name}
            onClose={onCloseRatingModal}
            onSaveRating={onSaveRating}
          />
        </Suspense>
      )}

      {/* Modal de Confirmación de Eliminación */}
      {isDeleteModalOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseDeleteModal} />}>
          <DeleteConfirmationModal
            isOpen={isDeleteModalOpen}
            reservation={deleteTargetReservation}
            onClose={onCloseDeleteModal}
            onConfirmDeleteSingle={onConfirmDeleteSingle}
            onConfirmDeleteSeries={onConfirmDeleteSeries}
            onConfirmDeleteScope={onConfirmDeleteScope}
            onClearParticipants={onClearParticipants}
            currentUser={currentUser}
            onSubmitDeleteRequest={onSubmitDeleteRequest}
            onAuthorizeDelete={onAuthorizeDelete}
            onRejectDeleteRequest={onRejectDeleteRequest}
          />
        </Suspense>
      )}

      {/* Modal de Solicitudes de Eliminación en Espera */}
      {isPendingDeletionsModalOpen && isCoordinatorOrAdmin(currentUser) && (
        <Suspense fallback={<ModalLoadingFallback onClose={onClosePendingDeletionsModal} />}>
          <PendingDeletionsModal
            isOpen={isPendingDeletionsModalOpen && isCoordinatorOrAdmin(currentUser)}
            onClose={onClosePendingDeletionsModal}
            pendingReservations={pendingReservations}
            onAuthorizeDelete={onAuthorizeDelete || (() => {})}
            onRejectDeleteRequest={onRejectDeleteRequest || (() => {})}
            onSelectReservation={onSelectPendingReservation}
          />
        </Suspense>
      )}

      {/* Modal de Importar / Exportar / Respaldo */}
      {isImportExportModalOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseImportExportModal} />}>
          <ImportExportModal
            isOpen={isImportExportModalOpen}
            spaces={spaces}
            spaceBlocks={spaceBlocks}
            activityTypes={activityTypes}
            loanTypes={loanTypes}
            equipment={equipment}
            onClose={onCloseImportExportModal}
            reservations={reservations}
            filteredReservations={filteredExportReservations}
            currentUser={currentUser}
            onImportReservations={onImportReservations}
            onSyncAllToFirebase={onSyncAllToFirebase}
            onRestoreFromBackup={onRestoreFromBackup}
          />
        </Suspense>
      )}

      {/* Registro de Auditoría & Control de Restauración */}
      {isAuditLogOpen && isCoordinatorOrAdmin(currentUser) && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseAuditLog} />}>
          <AuditLogModal
            isOpen={isAuditLogOpen && isCoordinatorOrAdmin(currentUser)}
            onClose={onCloseAuditLog}
            logs={auditLogs}
            hasMoreAuditLogs={hasMoreAuditLogs}
            onLoadMoreAuditLogs={onLoadMoreAuditLogs}
            currentUser={currentUser}
            allReservations={reservations}
            onReservationsChanged={onReservationsChanged}
          />
        </Suspense>
      )}

      {/* Reporte de Conflictos / Topamientos */}
      {conflictReportData.isOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseConflictReport} />}>
          <ConflictReportModal
            isOpen={conflictReportData.isOpen}
            onClose={onCloseConflictReport}
            conflicts={conflictReportData.conflicts}
            savedCount={conflictReportData.savedCount}
          />
        </Suspense>
      )}

      {/* Modal de Impresión / PDF */}
      {isGlobalPrintModalOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onClosePrintModal} />}>
          <PrintScheduleModal
            isOpen={isGlobalPrintModalOpen}
            onClose={onClosePrintModal}
            reservations={reservations}
            spaces={spaces}
            initialDate={globalPrintInitialDate}
          />
        </Suspense>
      )}

      {/* Generador de Planillas Filtradas (CSV / Excel / PDF) */}
      {isFilteredScheduleModalOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseFilteredScheduleModal} />}>
          <FilteredScheduleModal
            isOpen={isFilteredScheduleModalOpen}
            onClose={onCloseFilteredScheduleModal}
            reservations={reservations}
            spaces={spaces}
            currentUser={currentUser}
          />
        </Suspense>
      )}

      {/* Centro de Notificaciones */}
      {isNotificationCenterOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseNotificationCenter} />}>
          <NotificationCenterModal
            isOpen={isNotificationCenterOpen}
            onClose={onCloseNotificationCenter}
            onNavigateToView={onNavigateToView}
            onSelectReservation={onSelectReservationFromNotification}
          />
        </Suspense>
      )}

      {/* Modal de Contraseña / Desbloqueo de Edición */}
      {isPasswordPromptOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onClosePasswordPrompt} />}>
          <PasswordPromptModal
            isOpen={isPasswordPromptOpen}
            onClose={onClosePasswordPrompt}
            onSuccess={onAuthSuccess}
            actionDescription={authActionDescription}
          />
        </Suspense>
      )}

      {/* Modal de Clave Especial CCD para Horarios Bloqueados en Media Jornada */}
      {pendingHalfDayGate && (
        <HalfDayOverrideKeyModal
          isOpen={Boolean(pendingHalfDayGate)}
          halfDay={pendingHalfDayGate.halfDay}
          dateStr={pendingHalfDayGate.context.date || ''}
          spaceName={pendingHalfDayGate.context.space}
          startTime={pendingHalfDayGate.context.startTime}
          endTime={pendingHalfDayGate.context.endTime}
          onClose={onCloseHalfDayGate}
          canApprove={isCoordinatorOrAdmin(currentUser)}
          onAuthorized={onConfirmHalfDayGate}
        />
      )}

      {/* Modal de Cambio de Contraseña */}
      {isChangePasswordOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseChangePassword} />}>
          <ChangePasswordModal
            isOpen={isChangePasswordOpen}
            onClose={onCloseChangePassword}
            targetUser={passwordTargetUser}
            currentUser={currentUser}
            onPasswordChanged={onPasswordChanged}
          />
        </Suspense>
      )}

      {/* Modal de Despacho de Correo Gmail */}
      {isGmailDispatchModalOpen && (
        <Suspense fallback={<ModalLoadingFallback onClose={onCloseGmailDispatch} />}>
          <GmailDispatchModal
            isOpen={isGmailDispatchModalOpen}
            onClose={onCloseGmailDispatch}
            reservations={reservations}
            availableSpaces={spaces}
            availableActivityTypes={activityTypes}
            availableLoanTypes={loanTypes}
            initialDate={gmailDispatchInitialDate}
            initialFilterMode={gmailDispatchFilterMode}
            initialReservationId={gmailDispatchReservationId}
            currentUser={currentUser}
          />
        </Suspense>
      )}
    </>
  );
});
