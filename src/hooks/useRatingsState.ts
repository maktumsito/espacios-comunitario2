import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { Reservation, SpaceRating } from '../types';
import {
  subscribeToRatings,
  saveSpaceRating,
  deleteSpaceRating,
  getLocalRatingsCache,
  checkAutomaticMondayEmail,
  isRatingAllowedForReservation,
  hasMoreRatings as checkHasMoreRatings,
  loadMoreRatings as fetchMoreRatings,
} from '../services/ratingService';
import { showToast } from '../services/toastNotificationService';
import { getOptimisticOverlayRevision, optimisticOverlay } from '../services/optimisticOverlay';

export interface UseRatingsStateReturn {
  ratings: SpaceRating[];
  setRatings: React.Dispatch<React.SetStateAction<SpaceRating[]>>;
  hasMoreRatings: boolean;
  loadMoreRatings: () => Promise<SpaceRating[]>;
  handleSaveRating: (rating: SpaceRating, targetReservation?: Reservation | null) => Promise<void>;
  handleDeleteRating: (ratingId: string) => Promise<void>;
  checkRatingAllowed: (reservation: Reservation) => { allowed: boolean; reason?: string };
}

export function useRatingsState(reservations: Reservation[], {
  enabled = true, automaticEmailEnabled = true,
}: { enabled?: boolean; automaticEmailEnabled?: boolean } = {}): UseRatingsStateReturn {
  const [confirmedRatings, setConfirmedRatings] = useState<SpaceRating[]>(() => getLocalRatingsCache());
  const overlayRevision = useSyncExternalStore(
    optimisticOverlay.subscribe,
    () => getOptimisticOverlayRevision(),
  );
  const ratings = useMemo(
    () => (enabled ? optimisticOverlay.projectRatings(confirmedRatings) : confirmedRatings),
    [enabled, confirmedRatings, overlayRevision],
  );
  const lastMondayCheckRatingsRef = useRef<SpaceRating[] | null>(null);
  const ratingOpSeq = useRef(0);

  const [hasMore, setHasMore] = useState(false);

  // Subscribe to Space Ratings from Firestore & Local Storage
  useEffect(() => {
    if (!enabled) return;
    const unsubRatings = subscribeToRatings(
      (data) => {
        setConfirmedRatings(data);
        setHasMore(checkHasMoreRatings());
      },
      (error) => {
        console.warn('Ratings sync notice:', error);
      }
    );

    return () => {
      if (typeof unsubRatings === 'function') {
        unsubRatings();
      }
    };
  }, [enabled]);

  const loadMoreRatings = useCallback(async () => {
    const page = await fetchMoreRatings();
    setConfirmedRatings(getLocalRatingsCache());
    setHasMore(checkHasMoreRatings());
    return page;
  }, []);

  // Automated Monday Email Check for Birthday Loans (only on Mondays and when ratings change)
  useEffect(() => {
    if (!enabled || !automaticEmailEnabled) return;
    if (new Date().getDay() !== 1) return;
    if (ratings.length === 0 && reservations.length === 0) return;
    if (lastMondayCheckRatingsRef.current === ratings) return;
    lastMondayCheckRatingsRef.current = ratings;

    checkAutomaticMondayEmail(ratings, reservations, (report) => {
        console.log(
          `[Envío Automático Lunes] Reporte generado para ${report.recipients.join(', ')} con ${report.ratingsCount} calificaciones de cumpleaños.`
        );
        showToast.info('Reporte de Cumpleaños Disponible', {
          description: `Se detectaron ${report.ratingsCount} evaluaciones de cumpleaños listas para informar a coordinación.`,
          duration: 10000,
          action: {
            label: 'Abrir Correo',
            onClick: () => {
              try {
                const mailtoAnchor = document.createElement('a');
                mailtoAnchor.href = report.mailtoUrl;
                mailtoAnchor.target = '_blank';
                mailtoAnchor.rel = 'noopener noreferrer';
                document.body.appendChild(mailtoAnchor);
                mailtoAnchor.click();
                document.body.removeChild(mailtoAnchor);
              } catch (err) {
                console.warn('[Envío Automático Lunes] Error al abrir cliente de correo:', err);
              }
            }
          }
        });
      });
  }, [ratings, reservations, enabled, automaticEmailEnabled]);

  const handleSaveRating = useCallback(async (rating: SpaceRating, targetReservation?: Reservation | null) => {
    const target = targetReservation || reservations.find((r) => r.id === rating.reservationId);
    if (target) {
      const eligibility = isRatingAllowedForReservation(target);
      if (!eligibility.allowed) {
        throw new Error(eligibility.reason || 'La actividad no puede evaluarse todavía.');
      }
    }
    const opId = `rating:save:${rating.id || rating.reservationId}:${++ratingOpSeq.current}`;
    const handle = optimisticOverlay.applyRatingPatch(opId, [rating], []);
    try {
      const saved = await saveSpaceRating(rating, targetReservation || undefined);
      setConfirmedRatings((prev) => {
        const exists = prev.some((row) => row.id === saved.id || row.reservationId === saved.reservationId);
        const next = exists
          ? prev.map((row) => (row.id === saved.id || row.reservationId === saved.reservationId ? saved : row))
          : [saved, ...prev];
        return next.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      });
      handle.commit();
    } catch (err) {
      handle.rollback();
      throw err;
    }
  }, [reservations]);

  const handleDeleteRating = useCallback(async (ratingId: string) => {
    const opId = `rating:delete:${ratingId}:${++ratingOpSeq.current}`;
    const handle = optimisticOverlay.applyRatingPatch(opId, [], [ratingId]);
    try {
      await deleteSpaceRating(ratingId);
      setConfirmedRatings((prev) => prev.filter((r) => r.id !== ratingId));
      handle.commit();
    } catch (err) {
      handle.rollback();
      throw err;
    }
  }, []);

  const checkRatingAllowed = useCallback((reservation: Reservation) => {
    return isRatingAllowedForReservation(reservation);
  }, []);

  return {
    ratings,
    setRatings: setConfirmedRatings,
    hasMoreRatings: hasMore,
    loadMoreRatings,
    handleSaveRating,
    handleDeleteRating,
    checkRatingAllowed
  };
}
