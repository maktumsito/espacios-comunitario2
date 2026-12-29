import { getAttendanceStatus } from '../utils/reservationAttendance';
import { formatDisplayTitle } from '../utils/reservationVisuals';
import { RoomSetupPreview } from './RoomSetupPreview';
import { SETUP_LABELS } from '../utils/roomDistribution';
import React from 'react';
import { Reservation, SpaceRating, CommitmentLetterAttachment, isSingleDayMultiSpaceReservation } from '../types';
import { getSpaceColor } from '../data/spacesData';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import { isWeekend, isBirthdayReservation, isEligibleForRating, isRatingAllowedForReservation } from '../services/ratingService';
import {
  X,
  Clock,
  User,
  Users,
  Calendar,
  Flame,
  Edit2,
  Trash2,
  Star,
  Cake,
  AlertTriangle,
  FileSignature,
  Copy,
  Lock,
  XCircle,
  Check,
  Ban,
  CheckCircle2,
  CalendarPlus,
  Download,
  Share2,
  GitMerge
} from 'lucide-react';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import {
  buildGoogleCalendarUrl,
  buildReservationReceiptText,
  downloadReservationIcs
} from '../utils/reservationReceipt';
import { showToast } from '../services/toastNotificationService';
import { getPhoneContactActions } from '../utils/phoneUtils';
import { buildReplacementWhatsAppHref } from './ReplacementReminderModal';
import { CommitmentLetterCard } from './CommitmentLetterCard';
import { isCommitmentLetterEligible } from '../utils/commitmentLetterPdf';
import { checkLoanScheduleLimit } from '../utils/validationUtils';
import {
  AuthUser,
  isAuxiliar,
  userCanCreateReservations,
  userCanDeleteReservations,
  userCanEditReservations
} from '../services/authService';
import { useReservationVisuals } from '../contexts/ReservationVisualsContext';
import { ConfirmationModal } from './common/ConfirmationModal';
import { BaseModal } from './common/BaseModal';
import { InteractiveSpaceImage } from './common/InteractiveSpaceImage';
import { canReplaceOccurrence } from '../utils/reservationReplacement';
import { normalizeLifecycleState } from '../utils/businessRulesEngine';

const CommitmentLetterModal = lazyWithRetry(
  () => import('./CommitmentLetterModal').then((m) => ({ default: m.CommitmentLetterModal })),
  'CommitmentLetterModal'
);

const MergeReservationsModal = lazyWithRetry(
  () => import('./MergeReservationsModal').then((m) => ({ default: m.MergeReservationsModal })),
  'MergeReservationsModal'
);

const prefetchCommitmentLetterModal = () => {
  void import('./CommitmentLetterModal').catch(() => {});
};

const prefetchMergeReservationsModal = () => {
  void import('./MergeReservationsModal').catch(() => {});
};

const DetailSubmodalFallback = () => (
  <div
    role="status"
    aria-live="polite"
    className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
  >
    <div className="rounded-xl bg-white px-4 py-3 text-xs font-semibold text-slate-800 shadow-xl border border-slate-200 flex items-center gap-2">
      <span className="w-3.5 h-3.5 border-2 border-blue-700 border-t-transparent rounded-full animate-spin motion-reduce:animate-none" aria-hidden="true" />
      <span>Cargando ventana…</span>
    </div>
  </div>
);


interface ReservationDetailModalProps {
  onSetReplacementActive?: (selected: Reservation, active: boolean) => Promise<void>;
  onReplace?: (reservation: Reservation) => void;
  onViewRelated?: (id: string) => void | Promise<void>;
  reservation: Reservation | null;
  isOpen: boolean;
  onClose: () => void;
  onEdit: (reserva: Reservation) => void;
  onDuplicate?: (reserva: Reservation) => void;
  onDelete?: (id: string, isSeries?: boolean, seriesId?: string) => void | Promise<void>;
  onRequestDelete?: (reserva: Reservation) => void;
  onUpdateReservation?: (updated: Reservation) => void | boolean | Promise<void | boolean>;
  onMergeReservations?: (targetReservationId: string, sourceReservationIds: string[]) => Promise<boolean | void> | boolean | void;
  existingRating?: SpaceRating | null;
  onOpenRatingModal?: (reserva: Reservation, rating?: SpaceRating) => void;
  allReservations?: Reservation[];
  currentUser?: AuthUser | null;
  onAuthorizeDelete?: (reservation: Reservation) => void;
  onRejectDeleteRequest?: (reservation: Reservation) => void;
}

export const ReservationDetailModal: React.FC<ReservationDetailModalProps> = ({
  onSetReplacementActive,
  onReplace,
  onViewRelated,
  reservation,
  isOpen,
  onClose,
  onEdit,
  onDuplicate,
  onDelete,
  onRequestDelete,
  onUpdateReservation,
  onMergeReservations,
  existingRating,
  onOpenRatingModal,
  allReservations = [],
  currentUser,
  onAuthorizeDelete,
  onRejectDeleteRequest
}) => {
  const { getReservationTypeVisual } = useReservationVisuals();
  const [showCommitmentLetter, setShowCommitmentLetter] = React.useState(false);
  const [showMergeModal, setShowMergeModal] = React.useState(false);

  const [savingReplacement, setSavingReplacement] = React.useState(false);
  const savingReplacementRef = React.useRef(false);
  const [pendingEstado, setPendingEstado] = React.useState<'activa' | 'cancelada' | null>(null);
  const [pendingReplacementActive, setPendingReplacementActive] = React.useState<boolean | null>(null);
  const [pendingImportant, setPendingImportant] = React.useState<'Sí' | 'No' | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const activeReservationIdRef = React.useRef<string | null>(reservation?.id ?? null);
  activeReservationIdRef.current = isOpen ? (reservation?.id ?? null) : null;

  React.useEffect(() => {
    setPendingEstado(null);
    setPendingReplacementActive(null);
    setPendingImportant(null);
    setActionError(null);
    setShowCommitmentLetter(false);
    setShowMergeModal(false);
  }, [isOpen, reservation?.id]);

  // Accessible non-blocking confirmation dialog state (D4)
  const [confirmModal, setConfirmModal] = React.useState<{
    isOpen: boolean;
    title: string;
    message: React.ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    variant?: 'danger' | 'warning' | 'info' | 'primary';
    onConfirm: () => void | Promise<void>;
    onCancel?: () => void | Promise<void>;
    secondaryAction?: {
      label: string;
      onClick: () => void | Promise<void>;
      className?: string;
    };
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {}
  });

  const openConfirm = (cfg: {
    title: string;
    message: React.ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    variant?: 'danger' | 'warning' | 'info' | 'primary';
    onConfirm: () => void | Promise<void>;
    onCancel?: () => void | Promise<void>;
    secondaryAction?: {
      label: string;
      onClick: () => void | Promise<void>;
      className?: string;
    };
  }) => {
    setConfirmModal({
      ...cfg,
      isOpen: true
    });
  };

  const closeConfirm = () => {
    setConfirmModal(prev => ({ ...prev, isOpen: false }));
  };

  if (!isOpen || !reservation) return null;

  const attendance = reservation ? getAttendanceStatus(reservation) : null;
  const canModify = userCanEditReservations(currentUser);
  const canDelete = userCanDeleteReservations(currentUser);
  const canCreate = userCanCreateReservations(currentUser);
  const hideSensitiveContact = isAuxiliar(currentUser);
  const typeVisual = getReservationTypeVisual(reservation);
  const effectiveEstado = pendingEstado ?? reservation.estado;
  const effectiveImportant = pendingImportant ?? reservation.importante;
  const isBusy = pendingEstado !== null || pendingImportant !== null || savingReplacement;
  const linkedId = reservation.reemplazaReservaId || reservation.reemplazadaPorReservaId;
  const related = linkedId ? allReservations.find(r => r.id === linkedId) : undefined;
  const replacement = reservation.reemplazaReservaId ? reservation : related;
  const replacementActive = replacement ? replacement.estado !== 'cancelada' : effectiveEstado === 'cancelada';
  const effectiveReplacementActive = pendingReplacementActive !== null ? pendingReplacementActive : replacementActive;
  const original = reservation.reemplazaReservaId ? related : reservation;
  const toggleReplacement = async () => {
    if (!onSetReplacementActive || savingReplacementRef.current) return;
    const targetId = reservation.id;
    const nextActive = !replacementActive;
    savingReplacementRef.current = true;
    setSavingReplacement(true);
    setPendingReplacementActive(nextActive);
    setActionError(null);
    try {
      const result = await onSetReplacementActive(reservation, nextActive);
      if ((result as unknown) === false && activeReservationIdRef.current === targetId) {
        setPendingReplacementActive(null);
        setActionError('No se pudo actualizar el estado del reemplazo.');
      }
    } catch (err: any) {
      if (activeReservationIdRef.current === targetId) {
        setPendingReplacementActive(null);
        setActionError(err?.message || 'No se pudo actualizar el estado del reemplazo.');
      }
    } finally {
      savingReplacementRef.current = false;
      setSavingReplacement(false);
      setPendingReplacementActive(null);
    }
  };

  const spaceColor = getSpaceColor(reservation.espacio);
  const isWeekendRes = isWeekend(reservation.fecha);
  const isBday = isBirthdayReservation(reservation);

  const handleUpdateAttachment = (attachment: CommitmentLetterAttachment | null) => {
    if (!reservation) return;
    const updated: Reservation = {
      ...reservation,
      cartaCompromisoAdjunta: attachment || undefined,
      requiereCartaCompromiso: true
    };
    if (onUpdateReservation) {
      onUpdateReservation(updated);
    }
  };

  const handleToggleCancel = () => {
    if (!reservation || pendingEstado !== null) return;
    const isCurrentlyCancelled = effectiveEstado === 'cancelada';
    const nextEstado: 'activa' | 'cancelada' = isCurrentlyCancelled ? 'activa' : 'cancelada';
    const activityLabel = formatDisplayTitle(reservation.descripcion || reservation.tipoActividad);
    const scheduleSummary = `${activityLabel} (${formatDisplayTitle(reservation.espacio)}, ${formatDateDDMMYYYY(reservation.fecha)}, ${reservation.horaInicio}–${reservation.horaFin})`;
    const runToggle = async () => {
      const targetId = reservation.id;
      closeConfirm();
      setActionError(null);
      setPendingEstado(nextEstado);
      try {
        const result = await onUpdateReservation?.({
          ...reservation,
          estado: nextEstado
        });
        if (result === false) {
          if (activeReservationIdRef.current === targetId) {
            setPendingEstado(null);
            setActionError(
              isCurrentlyCancelled
                ? 'No se pudo reactivar la reserva. Se restauró el estado cancelado.'
                : 'No se pudo cancelar la reserva. Se restauró el estado activo.'
            );
          }
          return;
        }
        if (activeReservationIdRef.current === targetId) {
          setPendingEstado(null);
          onClose();
        }
      } catch (err: any) {
        if (activeReservationIdRef.current === targetId) {
          setPendingEstado(null);
          setActionError(
            err?.message ||
              (isCurrentlyCancelled
                ? 'No se pudo reactivar la reserva. Se restauró el estado cancelado.'
                : 'No se pudo cancelar la reserva. Se restauró el estado activo.')
          );
        }
      }
    };

    if (isCurrentlyCancelled) {
      openConfirm({
        title: '¿Reactivar esta reserva?',
        message: `La actividad ${scheduleSummary} volverá a figurar como confirmada y ocupará su horario en la agenda.`,
        confirmLabel: 'Reactivar reserva',
        variant: 'primary',
        onConfirm: runToggle
      });
    } else {
      const attendanceNotice = reservation.realizada === 'Sí'
        ? '\n\nAtención: Esta actividad ya registra asistencia confirmada. Al cancelarla dejará de contabilizarse en los indicadores activos.'
        : '';
      openConfirm({
        title: '¿Cancelar esta reserva?',
        message: `La actividad ${scheduleSummary} se marcará como cancelada en el historial y su horario quedará liberado de inmediato para nuevas reservas.${attendanceNotice}`,
        confirmLabel: 'Cancelar esta reserva',
        variant: 'warning',
        onConfirm: runToggle
      });
    }
  };

  const handleToggleImportant = async () => {
    if (!reservation || !onUpdateReservation || pendingImportant !== null) return;
    const targetId = reservation.id;
    const nextImportant: 'Sí' | 'No' = effectiveImportant === 'Sí' ? 'No' : 'Sí';
    setActionError(null);
    setPendingImportant(nextImportant);
    try {
      const result = await onUpdateReservation({
        ...reservation,
        importante: nextImportant
      });
      if (result === false && activeReservationIdRef.current === targetId) {
        setPendingImportant(null);
        setActionError('No se pudo actualizar el estado de importancia.');
        return;
      }
      if (activeReservationIdRef.current === targetId) {
        setPendingImportant(null);
      }
    } catch (err: any) {
      if (activeReservationIdRef.current === targetId) {
        setPendingImportant(null);
        setActionError(err?.message || 'No se pudo actualizar el estado de importancia.');
      }
    }
  };

  return (
    <>
      <BaseModal
        isOpen={isOpen}
        onClose={() => { if (!isBusy) onClose(); }}
        closeOnBackdrop={!isBusy}
        maxWidth="lg"
        id="reservation-detail-modal"
        customHeader={
          <header className="px-5 py-4 border-b border-slate-200 bg-slate-50/80 flex items-start justify-between gap-3 w-full shrink-0">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="w-3 h-3 rounded-full shadow-xs"
                  style={{ backgroundColor: spaceColor }}
                />
                <span className="text-xs font-bold text-slate-600 normal-case tracking-wider">
                  {formatDisplayTitle(reservation.espacio)}
                </span>
                <span
                  className="inline-flex items-center gap-1.5 text-[10.5px] font-bold px-2 py-0.5 rounded-full border text-slate-900"
                  style={{ backgroundColor: typeVisual.background, borderColor: typeVisual.border }}
                >
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: typeVisual.accent }} />
                  <span>{typeVisual.label}</span>
                </span>
                {normalizeLifecycleState(effectiveEstado) === 'activa' && (
                  <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                    {pendingEstado === 'activa' ? '⏳ Reactivando…' : '✓ Confirmada'}
                  </span>
                )}
                {normalizeLifecycleState(effectiveEstado) === 'cancelada' && (
                  <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                    {pendingEstado === 'cancelada' ? '⏳ Cancelando…' : 'Cancelada'}
                  </span>
                )}
                {normalizeLifecycleState(effectiveEstado) === 'rechazada' && (
                  <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200">
                    Rechazada
                  </span>
                )}
                {normalizeLifecycleState(effectiveEstado) === 'eliminada' && (
                  <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-300">
                    Eliminada
                  </span>
                )}
                {effectiveImportant === 'Sí' && (
                  <span className="flex items-center space-x-0.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                    <Flame className="w-3 h-3 text-amber-500" />
                    <span>Importante</span>
                  </span>
                )}
                {isBday && (
                  <span className="flex items-center space-x-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                    <Cake className="w-3 h-3 text-amber-700" />
                    <span>Cumpleaños</span>
                  </span>
                )}
                {isWeekendRes && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200">
                    Fin de Semana
                  </span>
                )}
                {effectiveEstado === 'cancelada' && (reservation.reemplazadaPorReservaId && effectiveReplacementActive ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300">
                    Suspendida por reemplazo
                  </span>
                ) : pendingEstado !== 'cancelada' ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300">
                    🚫 Cancelada
                  </span>
                ) : null)}
              </div>
              <h3 className="text-base font-bold text-slate-900">
                {formatDisplayTitle(reservation.descripcion || reservation.tipoActividad)}
              </h3>
              {(reservation.reemplazaReservaId || reservation.reemplazadaPorReservaId) && (
                <div className="mt-2 text-xs text-indigo-800 space-y-1">
                  <p>
                    {effectiveReplacementActive ? 'Reemplazo activo para esta fecha.' : original?.estado === 'cancelada' ? 'La reserva original y el reemplazo están cancelados.' : original ? 'La reserva original está activa para esta fecha.' : 'Reemplazo desactivado para esta fecha.'}
                    {savingReplacement && <span className="ml-1.5 text-[11px] font-bold text-indigo-600">(Guardando cambio…)</span>}
                  </p>
                  <p>Motivo: {reservation.motivoReemplazo}</p>
                  {(() => {
                    const relatedRes = related;
                    if (!relatedRes) return null;
                    const isReplacement = Boolean(reservation.reemplazaReservaId);
                    const replacementRecord = isReplacement ? reservation : relatedRes;
                    const originalRecord = isReplacement ? relatedRes : reservation;
                    const otherWaHref = buildReplacementWhatsAppHref(
                      relatedRes.telefonoContacto,
                      isReplacement ? 'original' : 'replacement',
                      replacementRecord,
                      originalRecord
                    );
                    return (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-indigo-900">
                        <span>
                          <strong>{isReplacement ? 'Reserva original:' : 'Reemplazo:'}</strong>{' '}
                          {formatDisplayTitle(relatedRes.descripcion || relatedRes.tipoActividad)} ({formatDisplayTitle(relatedRes.responsable)})
                        </span>
                        {otherWaHref && (
                          <a href={otherWaHref} target="_blank" rel="noopener noreferrer" className="min-h-11 inline-flex items-center px-3 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs transition motion-reduce:transition-none">
                            WhatsApp involucrado
                          </a>
                        )}
                      </div>
                    );
                  })()}
                  {onViewRelated && <button type="button" className="min-h-11 inline-flex items-center underline font-semibold cursor-pointer"
                    onClick={() => void onViewRelated(reservation.reemplazaReservaId || reservation.reemplazadaPorReservaId!)}>
                    {reservation.reemplazaReservaId ? 'Ver actividad original' : 'Ver reemplazo'}
                  </button>}
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={isBusy}
              aria-label="Cerrar detalles de la reserva"
              onClick={() => { if (!isBusy) onClose(); }}
              className="min-h-[44px] min-w-[44px] p-2 rounded-xl bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 border border-slate-300 transition motion-reduce:transition-none cursor-pointer flex items-center justify-center shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </header>
        }
        bodyClassName="p-5 sm:p-6 space-y-5 overflow-y-auto max-h-[calc(90vh-100px)]"
      >
        {/* Compact panoramic space photo banner */}
        <InteractiveSpaceImage
          spaceName={reservation.espacio}
          color={spaceColor}
          eager
          sheen
          scrim="bottom"
          className="h-24 w-full rounded-xl border border-slate-200/80 shadow-xs"
        >
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-bold text-white truncate drop-shadow-sm">
                {formatDisplayTitle(reservation.espacio)}
              </p>
              <p className="text-xs text-slate-200 font-mono tabular-nums drop-shadow-sm">
                {formatDateDDMMYYYY(reservation.fecha)} · {reservation.horaInicio}–{reservation.horaFin}
              </p>
            </div>
            <span
              className="h-2.5 w-2.5 rounded-full shrink-0 ring-2 ring-white/80"
              style={{ backgroundColor: spaceColor }}
              aria-hidden="true"
            />
          </div>
        </InteractiveSpaceImage>

        {actionError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Cerrar mensaje de error"
              className="min-h-11 min-w-11 flex items-center justify-center text-rose-800 hover:text-rose-950 hover:bg-rose-100 p-1 rounded-lg cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Solicitud de Eliminación en Espera de Autorización Banner */}
        {reservation.solicitudEliminacion && (
          <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 text-amber-950 space-y-2 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start space-x-2.5">
                <div className="p-2 bg-amber-200 rounded-xl text-amber-800 shrink-0 mt-0.5">
                  <Clock className="w-5 h-5 text-amber-800" />
                </div>
                <div>
                  <div className="font-bold text-xs text-amber-950 flex items-center gap-1.5">
                    <span>Solicitud de Eliminación en Espera de Autorización</span>
                    <span className="text-[10px] bg-amber-200 text-amber-900 font-bold px-1.5 py-0.5 rounded-md">
                      Pendiente
                    </span>
                    {reservation.solicitudEliminacion.esSerie && (
                      <span className="text-[10px] bg-purple-100 text-purple-800 font-bold px-1.5 py-0.5 rounded-md border border-purple-200">
                        Serie Recurrente
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-amber-900 mt-0.5 leading-snug">
                    Solicitado por <strong>{reservation.solicitudEliminacion.solicitadoPorNombre || reservation.solicitudEliminacion.solicitadoPor}</strong>
                    {reservation.solicitudEliminacion.solicitadoPorRol ? ` (${reservation.solicitudEliminacion.solicitadoPorRol})` : ''}
                    {reservation.solicitudEliminacion.fechaSolicitud
                      ? ` el ${new Date(reservation.solicitudEliminacion.fechaSolicitud).toLocaleDateString('es-CL', {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })}`
                      : ''}.
                  </p>
                  {reservation.solicitudEliminacion.motivo ? (
                    <p className="text-[11px] text-amber-950 italic mt-1.5 bg-white/70 p-2 rounded-lg border border-amber-200">
                      "{reservation.solicitudEliminacion.motivo}"
                    </p>
                  ) : (
                    <p className="text-[10px] text-amber-700 italic mt-0.5">
                      Sin motivo adicional especificado.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {canModify ? (
              <div className="flex items-center gap-2 pt-2 border-t border-amber-200/80 justify-end">
                <button
                  type="button"
                  onClick={() => {
                    openConfirm({
                      title: '¿Rechazar solicitud de eliminación?',
                      message: 'La reserva permanecerá activa en el calendario y se descartará el pedido de baja.',
                      confirmLabel: 'Rechazar Solicitud',
                      variant: 'warning',
                      onConfirm: () => {
                        onRejectDeleteRequest?.(reservation);
                        closeConfirm();
                      }
                    });
                  }}
                  className="min-h-11 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-800 border border-[var(--border-control)] text-xs font-bold transition motion-reduce:transition-none flex items-center gap-1.5 cursor-pointer shadow-2xs"
                >
                  <XCircle className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                  <span>Rechazar Solicitud</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openConfirm({
                      title: '¿Autorizar y Eliminar definitivamente?',
                      message: 'Esta acción eliminará la reserva de la base de datos de manera definitiva.',
                      confirmLabel: 'Autorizar y Eliminar',
                      variant: 'danger',
                      onConfirm: () => {
                        onAuthorizeDelete?.(reservation);
                        closeConfirm();
                      }
                    });
                  }}
                  className="min-h-11 px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold transition motion-reduce:transition-none flex items-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5 text-white" aria-hidden="true" />
                  <span>Autorizar y Eliminar</span>
                </button>
              </div>
            ) : (
              (currentUser?.username === reservation.solicitudEliminacion.solicitadoPor) && (
                <div className="flex justify-end pt-1 border-t border-amber-200">
                  <button
                    type="button"
                    onClick={() => {
                      openConfirm({
                        title: '¿Cancelar tu solicitud de eliminación?',
                        message: 'Se anulará el pedido de baja y la reserva continuará activa con normalidad.',
                        confirmLabel: 'Sí, anular solicitud',
                        variant: 'primary',
                        onConfirm: () => {
                          onRejectDeleteRequest?.(reservation);
                          closeConfirm();
                        }
                      });
                    }}
                    className="min-h-11 inline-flex items-center text-xs font-semibold text-amber-900 hover:text-amber-950 underline cursor-pointer"
                  >
                    Cancelar mi solicitud
                  </button>
                </div>
              )
            )}
          </div>
        )}

        {/* Info Cards Grid */}
        {reservation.montaje && <section className="rounded-xl border border-slate-200 p-4 space-y-3">
          <h4 className="text-sm font-semibold text-slate-900">Montaje: {SETUP_LABELS[reservation.montaje.tipo]}</h4>
          <RoomSetupPreview tipo={reservation.montaje.tipo} />
          <p className="text-xs text-slate-600 whitespace-pre-wrap">{reservation.montaje.instrucciones}</p>
        </section>}
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[10px] text-slate-600 uppercase font-semibold flex items-center space-x-1">
              <Calendar className="w-3 h-3 text-blue-700" aria-hidden="true" />
              <span>Fecha</span>
            </div>
            <div className="font-bold text-slate-900 font-mono">{formatDateDDMMYYYY(reservation.fecha)}</div>
            {isSingleDayMultiSpaceReservation(reservation) ? (
              <div className="text-[10px] text-indigo-800 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-200 inline-block font-semibold">
                🏢 Multi-Espacio ({reservation.indiceEnSerie === 1 ? '1° Espacio' : '2° Espacio'})
              </div>
            ) : reservation.actividadRecurrente === 'Sí' ? (
              <div className="text-[10px] text-purple-800 bg-purple-50 px-1.5 py-0.5 rounded border border-purple-200 inline-block font-semibold">
                🔄 Recurrente ({reservation.indiceEnSerie || 1}/{reservation.totalEnSerie || '—'})
              </div>
            ) : null}
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[10px] text-slate-600 uppercase font-semibold flex items-center space-x-1">
              <Clock className="w-3 h-3 text-blue-700" aria-hidden="true" />
              <span>Horario</span>
            </div>
            <div className="font-bold text-slate-900 font-mono">{reservation.horaInicio} - {reservation.horaFin}</div>
            <div className="text-[10px] text-slate-600 font-medium">{formatDisplayTitle(reservation.tipoActividad)}</div>
            {reservation.unidadMunicipal && (
              <div className="text-[10.5px] text-slate-700">
                Dirección / depto.: <strong className="text-slate-900">{reservation.unidadMunicipal}</strong>
              </div>
            )}
            {(reservation.horarioExtendidoAutorizado ||
              checkLoanScheduleLimit(reservation.horaInicio, reservation.horaFin, Boolean(reservation.terminaDiaSiguiente)).isOutsideRegularHours) && (
              <div className="mt-1.5 p-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[10.5px] text-amber-950 space-y-0.5">
                <div className="font-bold flex items-center space-x-1">
                  <span>🌙</span>
                  <span>Horario Extendido Autorizado</span>
                </div>
                <div className="text-[9.5px] text-amber-900">
                  {reservation.terminaDiaSiguiente
                    ? 'Cruza medianoche (+1 día)'
                    : checkLoanScheduleLimit(reservation.horaInicio, reservation.horaFin).reason || 'Fuera de rango regular 08:30-22:00'}
                </div>
                {reservation.autorizadoPor && (
                  <div className="text-[9px] text-amber-800 font-medium">
                    Autorizado por: {reservation.autorizadoPor}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[10px] text-slate-600 uppercase font-semibold flex items-center space-x-1">
              <User className="w-3 h-3 text-blue-700" aria-hidden="true" />
              <span>Responsable</span>
            </div>
            <div className="font-bold text-slate-900 truncate">{formatDisplayTitle(reservation.responsable)}</div>
            {reservation.telefonoContacto && (() => {
              const phoneAction = getPhoneContactActions(reservation.telefonoContacto);
              if (!phoneAction) {
                return <div className="text-[11px] text-slate-700 font-medium">📞 {reservation.telefonoContacto}</div>;
              }
              return (
                <div className="flex items-center space-x-1.5 pt-0.5">
                  <a
                    href={phoneAction.telHref}
                    title="Llamar directamente por teléfono"
                    className="text-[11px] text-blue-700 hover:text-blue-900 font-semibold hover:underline flex items-center space-x-1"
                  >
                    <span>📞</span>
                    <span>{reservation.telefonoContacto}</span>
                  </a>
                  <a
                    href={phoneAction.waHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Enviar mensaje por WhatsApp"
                    className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300"
                  >
                    WhatsApp
                  </a>
                </div>
              );
            })()}
            {!hideSensitiveContact && reservation.emailContacto && (
              <div className="text-[11px] text-slate-700 truncate">✉️ {reservation.emailContacto}</div>
            )}
            {!hideSensitiveContact && reservation.rut && (
              <div className="text-[10px] text-slate-600 font-mono">RUT: {reservation.rut}</div>
            )}
            {!hideSensitiveContact && reservation.domicilio && (
              <div className="text-[10px] text-slate-600 truncate">🏠 {reservation.domicilio}</div>
            )}
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
            <div className="text-[10px] text-slate-600 uppercase font-semibold flex items-center justify-between">
              <span className="flex items-center space-x-1">
                <Users className="w-3 h-3 text-blue-700" aria-hidden="true" />
                <span>Participantes & Asistencia</span>
              </span>
            </div>
            <div className="font-bold text-slate-900">{reservation.cantidadParticipantes ?? 0} personas previstas</div>
            {reservation.checkInRegistro?.participantesReales != null && (
              <p className="text-sm text-slate-700">{reservation.checkInRegistro.participantesReales} asistentes registrados</p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className="text-[11px] text-slate-600 font-medium">Estado:</span>
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-md inline-flex items-center gap-1 bg-slate-100 text-slate-800">
                {attendance === 'Sí' ? (
                  <>
                    <CheckCircle2 className="w-3 h-3 text-emerald-700" aria-hidden="true" />
                    <span>Realizada (Asistió)</span>
                  </>
                ) : attendance === 'No' ? (
                  <>
                    <XCircle className="w-3 h-3 text-rose-700" aria-hidden="true" />
                    <span>No asistió</span>
                  </>
                ) : (
                  <>
                    <Clock className="w-3 h-3 text-slate-600" aria-hidden="true" />
                    <span>Pendiente de ejecución</span>
                  </>
                )}
              </span>
            </div>
            {reservation.checkInRegistro && (
              <div className="mt-1 pt-1 border-t border-slate-200/60 text-[10px] text-slate-600">
                <span>Asistencia registrada por </span>
                <strong className="text-slate-800">{reservation.checkInRegistro.registradoPor}</strong>
                {reservation.checkInRegistro.notas && (
                  <span className="italic block text-slate-700 mt-0.5">"{reservation.checkInRegistro.notas}"</span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Section: Rating info (Strictly for Birthday Loans - Préstamo Cumpleaños) */}
        {isEligibleForRating(reservation) && (
          <div className={`p-4 rounded-2xl border transition space-y-2.5 ${
            existingRating
              ? existingRating.huboDanos || existingRating.puntajeGeneral <= 2
                ? 'bg-rose-50/80 border-rose-200 text-rose-950'
                : 'bg-amber-50/70 border-amber-200 text-amber-950'
              : 'bg-amber-50/60 border-amber-200 text-amber-950'
          }`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Cake className={`w-4 h-4 text-amber-600`} />
                <span className="text-xs font-bold uppercase tracking-wider text-amber-900">
                  {existingRating ? 'Evaluación de Cumpleaños' : 'Calificación de Cumpleaños'}
                </span>
              </div>

              {existingRating && (
                <span className="text-xs font-black font-mono px-2 py-0.5 rounded-lg bg-white/80 border border-slate-200 shadow-2xs">
                  {existingRating.puntajeGeneral} / 5 ⭐
                </span>
              )}
            </div>

            {existingRating ? (
              <div className="text-xs space-y-1.5">
                <div className="flex flex-wrap gap-2 text-[11px] text-slate-700">
                  <span>Limpieza: <strong>{existingRating.limpieza}/5</strong></span>
                  <span>•</span>
                  <span>Puntualidad: <strong>{existingRating.puntualidad}/5</strong></span>
                  <span>•</span>
                  <span>Cuidado: <strong>{existingRating.cuidadoInstalaciones}/5</strong></span>
                </div>

                {(existingRating.huboDanos || existingRating.dejoBasura) && (
                  <div className="text-[11px] font-bold text-rose-700 flex items-center space-x-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>
                      {existingRating.huboDanos ? `Reporte de daños: ${existingRating.detalleDanos || 'Sí'}` : 'Dejó basura acumulada'}
                    </span>
                  </div>
                )}

                {existingRating.observaciones && (
                  <p className="text-[11px] italic text-slate-600 bg-white/60 p-2 rounded-lg border border-slate-100">
                    "{existingRating.observaciones}"
                  </p>
                )}

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[10px] text-slate-600">Evaluado por: {existingRating.auxiliarName}</span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenRatingModal && onOpenRatingModal(reservation, existingRating);
                    }}
                    className="min-h-11 inline-flex items-center text-xs text-amber-900 hover:text-amber-950 font-bold underline cursor-pointer"
                  >
                    Editar calificación
                  </button>
                </div>
              </div>
            ) : (
              (() => {
                const check = isRatingAllowedForReservation(reservation);
                if (!check.allowed) {
                  return (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900/90 bg-amber-100/50 p-2.5 rounded-xl border border-amber-200/80">
                      <span className="font-medium">
                        ⏳ {check.reason || `No es posible calificar por adelantado. Se habilitará al término de la actividad (${formatDateDDMMYYYY(reservation.fecha)} a las ${reservation.horaFin}).`}
                      </span>
                      <span className="text-[10px] font-bold px-2 py-0.5 bg-amber-200/80 text-amber-950 rounded-lg shrink-0 self-start sm:self-auto">
                        No disponible aún
                      </span>
                    </div>
                  );
                }

                return (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-amber-900">
                      Evento de cumpleaños pendiente de evaluar.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenRatingModal && onOpenRatingModal(reservation);
                      }}
                      className="min-h-11 px-3.5 py-2 bg-amber-400 hover:bg-amber-300 border border-amber-500 text-slate-950 rounded-xl text-xs font-black transition motion-reduce:transition-none shadow-xs flex items-center space-x-1.5 cursor-pointer"
                    >
                      <Star className="w-3.5 h-3.5 fill-slate-950 text-slate-950" aria-hidden="true" />
                      <span>Calificar Cumpleaños</span>
                    </button>
                  </div>
                );
              })()
            )}
          </div>
        )}

        {/* Tipo de Préstamo if present */}
        {reservation.tipoPrestamo && (
          <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-0.5">
            <div className="text-[10px] font-bold text-slate-500 uppercase">Modalidad de Préstamo:</div>
            <p className="text-slate-800 font-semibold">{formatDisplayTitle(reservation.tipoPrestamo)}</p>
          </div>
        )}

        {reservation.unidadMunicipal && (
          <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-0.5">
            <div className="text-[10px] font-bold text-slate-500 uppercase">Dirección o departamento</div>
            <p className="text-slate-800 font-semibold">{reservation.unidadMunicipal}</p>
          </div>
        )}

        {/* Equipamiento y Recursos Solicitados */}
        {Boolean(reservation.cantidadTortas) && (
          <p className="text-sm"><strong>Tortas:</strong> {reservation.cantidadTortas}</p>
        )}
        {reservation.equipamientoSolicitado && reservation.equipamientoSolicitado.length > 0 && (
          <div className="p-3.5 bg-indigo-50/70 rounded-2xl border border-indigo-200/80 text-xs space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold text-indigo-900 uppercase tracking-wide">
              <span className="flex items-center space-x-1.5">
                <span>📦</span>
                <span>Equipamiento y Recursos Asignados ({reservation.equipamientoSolicitado.reduce((acc, curr) => acc + curr.quantity, 0)})</span>
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              {reservation.equipamientoSolicitado.map((eq, i) => (
                <div
                  key={i}
                  className="p-2 bg-white rounded-xl border border-indigo-100 flex items-start justify-between gap-2 shadow-2xs"
                >
                  <div className="min-w-0">
                    <span className="font-bold text-slate-900 block truncate text-xs">
                      {eq.equipmentName}
                    </span>
                    {eq.notes && (
                      <span className="text-[10px] text-slate-500 italic block truncate">
                        "{eq.notes}"
                      </span>
                    )}
                  </div>
                  <span className="px-2 py-0.5 rounded-lg bg-indigo-100 text-indigo-800 font-extrabold text-xs font-mono shrink-0">
                    x{eq.quantity}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Extra Notes */}
        {reservation.comentarios && (
          <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-1">
            <div className="text-[10px] font-bold text-slate-500 uppercase">Comentarios & Equipamiento:</div>
            <p className="text-slate-800">{reservation.comentarios}</p>
          </div>
        )}

        {/* Carta de Compromiso Oficial Section (Activa para Préstamo, Cumpleaños, si fue activada, o con documento adjunto) */}
        {(isCommitmentLetterEligible(reservation.tipoActividad, reservation.tipoPrestamo) || reservation.requiereCartaCompromiso || reservation.cartaCompromisoAdjunta) && (
          <CommitmentLetterCard
            reservation={reservation}
            allReservations={allReservations}
            onUpdateAttachment={handleUpdateAttachment}
          />
        )}

        {/* Footer Actions: Grouped by purpose (Gestión, Comprobantes, Cancelación) */}
        <div className="space-y-3 pt-3 border-t border-slate-200">
          {/* Group 1: Documentos y compartir */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-600 mr-1">Documentos y difusión</span>
            <button
              id="btn-detail-download-ics"
              type="button"
              onClick={() => {
                downloadReservationIcs(reservation);
                showToast.success('Invitación de calendario (.ics) descargada.');
              }}
              className="min-h-11 flex items-center space-x-1.5 text-xs text-sky-900 bg-sky-50 hover:bg-sky-100 border border-sky-300 font-bold px-3 py-2 rounded-xl transition motion-reduce:transition-none shadow-xs cursor-pointer"
              title="Descargar archivo .ics compatible con Google Calendar, Outlook y Apple Calendar"
            >
              <Download className="w-3.5 h-3.5 text-sky-700" aria-hidden="true" />
              <span>Calendario .ics</span>
            </button>

            <a
              id="btn-detail-google-calendar"
              href={buildGoogleCalendarUrl(reservation)}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-11 flex items-center space-x-1.5 text-xs text-blue-900 bg-blue-50 hover:bg-blue-100 border border-blue-300 font-bold px-3 py-2 rounded-xl transition motion-reduce:transition-none shadow-xs cursor-pointer"
              title="Abrir evento prellenado en Google Calendar"
            >
              <CalendarPlus className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
              <span>Google Calendar</span>
            </a>

            <button
              id="btn-detail-copy-receipt"
              type="button"
              onClick={() => {
                const text = buildReservationReceiptText(reservation);
                const fallbackCopy = () => {
                  try {
                    const ta = document.createElement('textarea');
                    ta.value = text;
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    const ok = document.execCommand('copy');
                    ta.remove();
                    if (ok) {
                      showToast.success('Comprobante copiado para enviar por WhatsApp o correo.');
                    } else {
                      showToast.info('No se pudo acceder al portapapeles en este navegador.');
                    }
                  } catch {
                    showToast.info('No se pudo acceder al portapapeles en este navegador.');
                  }
                };
                if (navigator.clipboard?.writeText) {
                  navigator.clipboard.writeText(text)
                    .then(() => showToast.success('Comprobante copiado para enviar por WhatsApp o correo.'))
                    .catch(fallbackCopy);
                } else {
                  fallbackCopy();
                }
              }}
              className="min-h-11 flex items-center space-x-1.5 text-xs text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 font-bold px-3 py-2 rounded-xl transition motion-reduce:transition-none shadow-xs cursor-pointer"
              title="Copiar comprobante de reserva listo para WhatsApp o correo"
            >
              <Share2 className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
              <span>Comprobante</span>
            </button>

            {(isCommitmentLetterEligible(reservation.tipoActividad, reservation.tipoPrestamo) || reservation.requiereCartaCompromiso || reservation.cartaCompromisoAdjunta) && (
              <button
                id="btn-detail-carta-compromiso"
                type="button"
                aria-label="Generar e imprimir Carta de Compromiso oficial"
                onMouseEnter={prefetchCommitmentLetterModal}
                onFocus={prefetchCommitmentLetterModal}
                onClick={() => setShowCommitmentLetter(true)}
                className="min-h-11 flex items-center space-x-1.5 text-xs text-amber-950 bg-amber-400 hover:bg-amber-300 border border-amber-500 font-black px-3 py-2 rounded-xl transition motion-reduce:transition-none shadow-xs cursor-pointer"
                title="Generar e imprimir Carta de Compromiso oficial"
              >
                <FileSignature className="w-4 h-4 text-slate-950" aria-hidden="true" />
                <span>Carta Compromiso</span>
              </button>
            )}
          </div>

          {/* Group 2: Gestión y acciones críticas */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              {canDelete ? (
                <button
                  id="btn-detail-delete"
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    if (isBusy) return;
                    if (onRequestDelete) {
                      onClose();
                      onRequestDelete(reservation);
                      return;
                    }
                    if (onDelete) {
                      if (reservation.actividadRecurrente === 'Sí' && (reservation.recurrenteId || reservation.serieRecurrente)) {
                        openConfirm({
                          title: 'Eliminar actividad recurrente',
                          message: (
                            <div className="space-y-2 text-xs text-slate-600">
                              <p>Actividad: <strong>{formatDisplayTitle(reservation.descripcion || reservation.tipoActividad)}</strong> ({formatDisplayTitle(reservation.espacio)}, {reservation.horaInicio}–{reservation.horaFin}).</p>
                              <p className="font-semibold text-slate-800">
                                ¿Deseas eliminar únicamente la fecha {formatDateDDMMYYYY(reservation.fecha)} o toda la serie?
                              </p>
                            </div>
                          ),
                          confirmLabel: 'Eliminar toda la serie',
                          cancelLabel: 'Cancelar',
                          variant: 'danger',
                          secondaryAction: {
                            label: 'Eliminar solo esta fecha',
                            className: 'bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-400 font-semibold',
                            onClick: async () => {
                              await onDelete(reservation.id, false);
                              closeConfirm();
                              onClose();
                            }
                          },
                          onConfirm: async () => {
                            await onDelete(reservation.id, true, reservation.recurrenteId || reservation.serieRecurrente);
                            closeConfirm();
                            onClose();
                          },
                          onCancel: closeConfirm
                        });
                        return;
                      }
                      openConfirm({
                        title: '¿Eliminar esta reserva?',
                        message: `Se eliminará "${formatDisplayTitle(reservation.descripcion || reservation.tipoActividad)}" en ${formatDisplayTitle(reservation.espacio)} el ${formatDateDDMMYYYY(reservation.fecha)} (${reservation.horaInicio}–${reservation.horaFin}).`,
                        confirmLabel: 'Eliminar reserva',
                        variant: 'danger',
                        onConfirm: async () => {
                          await onDelete(reservation.id, false);
                          closeConfirm();
                          onClose();
                        }
                      });
                    }
                  }}
                  className="min-h-11 flex items-center space-x-1.5 text-xs text-rose-800 hover:text-rose-950 bg-rose-50 hover:bg-rose-100 border border-rose-300 font-bold px-3 py-2 rounded-xl transition motion-reduce:transition-none shadow-xs cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  aria-label="Eliminar esta reserva"
                >
                  <Trash2 className="w-4 h-4 text-rose-700" aria-hidden="true" />
                  <span>Eliminar</span>
                </button>
              ) : !reservation.solicitudEliminacion ? (
                <button
                  id="btn-detail-request-delete"
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    if (isBusy) return;
                    onClose();
                    onRequestDelete?.(reservation);
                  }}
                  className="min-h-11 flex items-center space-x-1.5 text-xs text-amber-900 hover:text-amber-950 bg-amber-50 hover:bg-amber-100 border border-amber-300 font-bold px-3 py-2 rounded-xl transition motion-reduce:transition-none shadow-xs cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  aria-label="Solicitar eliminación de esta reserva"
                  title="Solicitar eliminación (quedará en espera de autorización por un Administrador o Coordinador)"
                >
                  <Clock className="w-4 h-4 text-amber-700" aria-hidden="true" />
                  <span>Solicitar eliminación</span>
                </button>
              ) : (
                <span className="min-h-11 flex items-center space-x-1.5 text-xs text-amber-900 bg-amber-100/80 border border-amber-300 font-bold px-3 py-1.5 rounded-xl">
                  <Clock className="w-3.5 h-3.5 text-amber-800" aria-hidden="true" />
                  <span>En espera de autorización</span>
                </span>
              )}

              {canModify && !linkedId && onUpdateReservation && (
                <button
                  id="btn-detail-toggle-cancel"
                  type="button"
                  disabled={isBusy}
                  onClick={handleToggleCancel}
                  className={`min-h-11 flex items-center space-x-1.5 px-3 py-2 rounded-xl text-xs font-bold shadow-xs transition motion-reduce:transition-none cursor-pointer border disabled:opacity-60 disabled:cursor-not-allowed ${
                    effectiveEstado === 'cancelada'
                      ? 'text-emerald-900 hover:text-emerald-950 bg-emerald-50 hover:bg-emerald-100 border-emerald-300'
                      : 'text-amber-900 hover:text-amber-950 bg-amber-50 hover:bg-amber-100 border-amber-300'
                  }`}
                  title={effectiveEstado === 'cancelada' ? 'Reactivar reserva en la agenda' : 'Marcar como cancelada y liberar el horario'}
                >
                  <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {pendingEstado === 'cancelada'
                      ? 'Cancelando…'
                      : pendingEstado === 'activa'
                      ? 'Reactivando…'
                      : effectiveEstado === 'cancelada'
                      ? 'Reactivar'
                      : 'Cancelar reserva'}
                  </span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {onReplace && canCreate && canModify && canReplaceOccurrence(reservation) && (
                <button id="btn-detail-replace-occurrence" type="button" disabled={isBusy} onClick={() => { if (!isBusy) onReplace(reservation); }}
                  className="min-h-11 px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-300 text-indigo-800 text-xs font-bold transition motion-reduce:transition-none cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed">
                  Reemplazar solo este día
                </button>
              )}

              {canModify && onMergeReservations && (
                <button
                  id="btn-detail-merge-duplicates"
                  type="button"
                  disabled={isBusy}
                  onMouseEnter={prefetchMergeReservationsModal}
                  onFocus={prefetchMergeReservationsModal}
                  onClick={() => { if (!isBusy) setShowMergeModal(true); }}
                  className="min-h-11 flex items-center space-x-1.5 text-xs text-violet-900 bg-violet-50 hover:bg-violet-100 border border-violet-300 font-bold px-3 py-2 rounded-xl transition motion-reduce:transition-none shadow-xs cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  title="Fusionar reservas duplicadas o contiguas en este registro"
                >
                  <GitMerge className="w-3.5 h-3.5 text-violet-700" aria-hidden="true" />
                  <span>Fusionar</span>
                </button>
              )}

              {canModify && onUpdateReservation && (
                <button
                  id="btn-detail-toggle-important"
                  type="button"
                  disabled={isBusy}
                  aria-label={effectiveImportant === 'Sí' ? 'Desmarcar reserva importante' : 'Marcar reserva como importante'}
                  aria-pressed={effectiveImportant === 'Sí'}
                  onClick={() => { void handleToggleImportant(); }}
                  className={`min-h-11 flex items-center space-x-1.5 text-xs border font-bold px-3 py-2 rounded-xl transition motion-reduce:transition-none shadow-xs cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                    effectiveImportant === 'Sí'
                      ? 'text-amber-950 bg-amber-100 hover:bg-amber-200 border-amber-400'
                      : 'text-slate-800 bg-white hover:bg-amber-50 border-[var(--border-control)]'
                  }`}
                  title={effectiveImportant === 'Sí' ? 'Desmarcar reserva importante' : 'Marcar reserva como importante'}
                >
                  <Flame className="w-4 h-4 text-amber-700" aria-hidden="true" />
                  <span>
                    {pendingImportant !== null
                      ? 'Guardando…'
                      : effectiveImportant === 'Sí'
                      ? 'Desmarcar Importante'
                      : 'Marcar Importante'}
                  </span>
                </button>
              )}

              {onDuplicate && canCreate && (
                <button
                  id="btn-detail-duplicate"
                  type="button"
                  disabled={isBusy}
                  aria-label="Duplicar esta reserva en una nueva fecha u horario"
                  onClick={() => {
                    if (isBusy) return;
                    onClose();
                    onDuplicate(reservation);
                  }}
                  className="min-h-11 flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 hover:text-indigo-950 border border-indigo-300 text-xs font-bold shadow-xs transition motion-reduce:transition-none cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  title="Duplicar esta reserva (copia todos los datos a una nueva reserva)"
                >
                  <Copy className="w-4 h-4 text-indigo-700" aria-hidden="true" />
                  <span>Duplicar</span>
                </button>
              )}

              {canModify ? (
                <>
                  {linkedId && onSetReplacementActive && (
                    <button type="button" onClick={toggleReplacement} disabled={isBusy}
                      className="min-h-11 rounded-xl border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-3 py-2 text-xs font-bold text-indigo-900 transition motion-reduce:transition-none disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer">
                      {savingReplacement ? 'Guardando…' : replacementActive ? 'Desactivar reemplazo' : 'Reactivar reemplazo'}
                    </button>
                  )}
                  <button
                    id="btn-detail-edit"
                    type="button"
                    disabled={isBusy}
                    aria-label="Editar datos de esta reserva"
                    onClick={() => {
                      if (isBusy) return;
                      onClose();
                      onEdit(reservation);
                    }}
                    className="min-h-11 flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold shadow-xs transition motion-reduce:transition-none cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <Edit2 className="w-4 h-4" aria-hidden="true" />
                    <span>Editar reserva</span>
                  </button>
                </>
              ) : (
                <div
                  title="Solicita apoyo a Coordinación o Administración para modificar esta reserva."
                  className="min-h-11 flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-slate-100 border border-slate-300 text-slate-700 text-xs font-medium cursor-not-allowed"
                >
                  <Lock className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                  <span>Solo lectura según tu perfil</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </BaseModal>

      {/* Commitment Letter Modal (Lazy Loaded) */}
      {showCommitmentLetter && (
        <React.Suspense fallback={<DetailSubmodalFallback />}>
          <CommitmentLetterModal
            isOpen={showCommitmentLetter}
            onClose={() => setShowCommitmentLetter(false)}
            reservationData={reservation}
            allReservations={allReservations}
            onUpdateReservationData={
              canModify && onUpdateReservation
                ? (updatedPartial) => onUpdateReservation({ ...reservation, ...updatedPartial })
                : undefined
            }
          />
        </React.Suspense>
      )}

      {/* Merge Duplicate Reservations Modal (Lazy Loaded) */}
      {showMergeModal && onMergeReservations && (
        <React.Suspense fallback={<DetailSubmodalFallback />}>
          <MergeReservationsModal
            isOpen={showMergeModal}
            onClose={() => setShowMergeModal(false)}
            targetReservation={reservation}
            allReservations={allReservations}
            onConfirmMerge={async (targetId, sourceIds) => {
              const ok = await onMergeReservations(targetId, sourceIds);
              if (ok !== false) {
                setShowMergeModal(false);
                onClose();
              }
              return ok;
            }}
          />
        </React.Suspense>
      )}

      {/* Accessible Confirmation Modal (D4) */}
      <ConfirmationModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        confirmLabel={confirmModal.confirmLabel}
        cancelLabel={confirmModal.cancelLabel}
        variant={confirmModal.variant}
        secondaryAction={confirmModal.secondaryAction}
        onConfirm={confirmModal.onConfirm}
        onCancel={() => {
          if (confirmModal.onCancel) {
            return confirmModal.onCancel();
          } else {
            closeConfirm();
          }
        }}
      />
    </>
  );
};
