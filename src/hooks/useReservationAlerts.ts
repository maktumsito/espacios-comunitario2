import { useEffect, useMemo, useState } from 'react';
import { getDb } from '../firebase/config';
import { collection, documentId, limit, orderBy, query, where, type DocumentData, type Query } from '../firebase/gateway';
import { sharedOnSnapshot } from '../firebase/sharedSnapshot';
import { isReservationExplicitlyDeleted, normalizeReservationFromFirestore } from '../services/reservationService';
import type { Reservation } from '../types';
import { getChileLocalDateString } from '../utils/dateUtils';
import { getDueReplacementReminders, MAX_REPLACEMENT_REMINDER_DAYS } from '../utils/replacementReminders';

const NO_QUERIES: readonly Query<DocumentData>[] = [];
const NO_RESERVATIONS: Reservation[] = [];
const NO_LOCAL_TOMBSTONES = new Set<string>();

function useConfirmedRows(queries: readonly Query<DocumentData>[]): Reservation[] | null {
  const [result, setResult] = useState<{ queries: typeof queries; rows: Reservation[] } | null>(null);
  useEffect(() => {
    if (!queries.length) return;
    let active = true;
    const rowsByQuery = new Map<Query<DocumentData>, Reservation[]>();
    const unsubscribe = queries.map(ref => sharedOnSnapshot(ref, snapshot => {
      if (!active || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      const rows = snapshot.docs.flatMap(doc => {
        const raw = doc.data();
        return isReservationExplicitlyDeleted(raw, NO_LOCAL_TOMBSTONES)
          ? [] : [normalizeReservationFromFirestore(doc.id, raw)];
      });
      rowsByQuery.set(ref, rows);
      if (rowsByQuery.size === queries.length) {
        setResult({ queries, rows: [...rowsByQuery.values()].flat() });
      }
    }));
    return () => {
      active = false;
      unsubscribe.forEach(stop => stop());
    };
  }, [queries]);
  return !queries.length ? NO_RESERVATIONS : result?.queries === queries ? result.rows : null;
}

interface ReservationAlertOptions {
  username?: string;
  scoped: boolean;
  canReviewDeletions: boolean;
  coveredRange?: { start: string; end: string | null } | null;
}

/** Keep alerts independent of the agenda window, reusing the active window when it already covers today/replacements. */
export function useReservationAlerts(
  reservations: Reservation[], { username, scoped, canReviewDeletions, coveredRange }: ReservationAlertOptions,
) {
  const [today, setToday] = useState(getChileLocalDateString);
  useEffect(() => {
    if (!username) return;
    const refresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setToday(getChileLocalDateString());
    };
    refresh();
    const interval = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [username]);

  const replacementEnd = useMemo(() => {
    const end = new Date(`${today}T12:00:00Z`);
    end.setUTCDate(end.getUTCDate() + MAX_REPLACEMENT_REMINDER_DAYS);
    return end.toISOString().slice(0, 10);
  }, [today]);

  const coversToday = Boolean(
    coveredRange && coveredRange.start <= today && (coveredRange.end === null || coveredRange.end >= today),
  );
  const coversReplacementWindow = Boolean(
    coveredRange && coveredRange.start <= today && (coveredRange.end === null || coveredRange.end >= replacementEnd),
  );

  const collectionRef = useMemo(() =>
    scoped && username ? collection(getDb(), 'reservas') : null,
  [scoped, username]);
  const importantQueries = useMemo(() => collectionRef && !coversToday
    ? [query(collectionRef, where('fecha', '==', today), where('importante', '==', 'Sí'), limit(200))] : NO_QUERIES,
  [collectionRef, today, coversToday]);
  const replacementQueries = useMemo(() => {
    if (!collectionRef || coversReplacementWindow) return NO_QUERIES;
    return [query(collectionRef,
      where('fecha', '>=', today), where('fecha', '<=', replacementEnd),
      where('reemplazaReservaId', '>', ''), orderBy('fecha'), orderBy('reemplazaReservaId'), limit(200))];
  }, [collectionRef, today, replacementEnd, coversReplacementWindow]);
  const pendingQueries = useMemo(() => collectionRef && canReviewDeletions
    ? [query(collectionRef, where('solicitudEliminacion.fechaSolicitud', '>', ''), limit(200))] : NO_QUERIES,
  [collectionRef, canReviewDeletions]);

  const importantRows = useConfirmedRows(importantQueries);
  const fetchedReplacementRows = useConfirmedRows(replacementQueries);
  const pendingRows = useConfirmedRows(pendingQueries);

  const replacementRows = useMemo(() => {
    if (!scoped || coversReplacementWindow) {
      return reservations.filter(row => row.fecha >= today && row.fecha <= replacementEnd && Boolean(row.reemplazaReservaId));
    }
    return fetchedReplacementRows;
  }, [scoped, coversReplacementWindow, reservations, today, replacementEnd, fetchedReplacementRows]);

  const originalIdsKey = useMemo(() => {
    if (!replacementRows?.length) return '';
    const knownIds = new Set(replacementRows.map(row => row.id));
    for (const row of reservations) knownIds.add(row.id);
    const outsideIds = getDueReplacementReminders(replacementRows, today)
      .map(row => row.reemplazaReservaId)
      .filter((id): id is string => Boolean(id && !id.includes('/') && !knownIds.has(id)));
    return outsideIds.length ? JSON.stringify([...new Set(outsideIds)].sort()) : '';
  }, [replacementRows, reservations, today]);
  const originalQueries = useMemo(() => {
    if (!collectionRef || !originalIdsKey) return NO_QUERIES;
    const ids: string[] = JSON.parse(originalIdsKey);
    const queries: Query<DocumentData>[] = [];
    for (let i = 0; i < ids.length; i += 30) {
      queries.push(query(collectionRef, where(documentId(), 'in', ids.slice(i, i + 30))));
    }
    return queries;
  }, [collectionRef, originalIdsKey]);
  const originalRows = useConfirmedRows(originalQueries);

  const replacementReservations = useMemo(() => {
    if (!scoped) return reservations;
    if (coversReplacementWindow) {
      return originalRows ? [...reservations, ...originalRows] : NO_RESERVATIONS;
    }
    // Wait until originals are checked before treating their absence as confirmed.
    return replacementRows && originalRows ? [...replacementRows, ...originalRows] : NO_RESERVATIONS;
  }, [scoped, coversReplacementWindow, reservations, replacementRows, originalRows]);
  const pendingReservations = useMemo(() => {
    const rows = scoped ? pendingRows : reservations;
    return canReviewDeletions && rows ? rows.filter(row => Boolean(row.solicitudEliminacion)) : NO_RESERVATIONS;
  }, [scoped, canReviewDeletions, pendingRows, reservations]);

  return {
    today,
    importantReservations: scoped && !coversToday ? importantRows ?? NO_RESERVATIONS : reservations,
    replacementReservations,
    pendingReservations,
    pendingReservationsReady: !scoped || !canReviewDeletions || pendingRows !== null,
  };
}
