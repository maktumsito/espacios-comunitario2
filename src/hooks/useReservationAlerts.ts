import { useEffect, useMemo, useState } from 'react';
import { getDb } from '../firebase/config';
import { collection, documentId, orderBy, query, where, type DocumentData, type Query } from '../firebase/gateway';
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
}

/** Keep alerts independent of the agenda window used for navigation. */
export function useReservationAlerts(
  reservations: Reservation[], { username, scoped, canReviewDeletions }: ReservationAlertOptions,
) {
  const [today, setToday] = useState(getChileLocalDateString);
  useEffect(() => {
    if (!username) return;
    const refresh = () => setToday(getChileLocalDateString());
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

  const collectionRef = useMemo(() =>
    scoped && username ? collection(getDb(), 'reservas') : null,
  [scoped, username]);
  const importantQueries = useMemo(() => collectionRef
    ? [query(collectionRef, where('fecha', '==', today), where('importante', '==', 'Sí'))] : NO_QUERIES,
  [collectionRef, today]);
  const replacementQueries = useMemo(() => {
    if (!collectionRef) return NO_QUERIES;
    const end = new Date(`${today}T12:00:00Z`);
    end.setUTCDate(end.getUTCDate() + MAX_REPLACEMENT_REMINDER_DAYS);
    return [query(collectionRef,
      where('fecha', '>=', today), where('fecha', '<=', end.toISOString().slice(0, 10)),
      where('reemplazaReservaId', '>', ''), orderBy('fecha'), orderBy('reemplazaReservaId'))];
  }, [collectionRef, today]);
  const pendingQueries = useMemo(() => collectionRef && canReviewDeletions
    ? [query(collectionRef, where('solicitudEliminacion.fechaSolicitud', '>', ''))] : NO_QUERIES,
  [collectionRef, canReviewDeletions]);

  const importantRows = useConfirmedRows(importantQueries);
  const replacementRows = useConfirmedRows(replacementQueries);
  const pendingRows = useConfirmedRows(pendingQueries);

  const originalIdsKey = useMemo(() => {
    if (!replacementRows?.length) return '';
    const knownIds = new Set(replacementRows.map(row => row.id));
    const outsideIds = getDueReplacementReminders(replacementRows, today)
      .map(row => row.reemplazaReservaId)
      .filter((id): id is string => Boolean(id && !id.includes('/') && !knownIds.has(id)));
    return outsideIds.length ? JSON.stringify([...new Set(outsideIds)].sort()) : '';
  }, [replacementRows, today]);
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
    // Wait until originals are checked before treating their absence as confirmed.
    return replacementRows && originalRows ? [...replacementRows, ...originalRows] : NO_RESERVATIONS;
  }, [scoped, reservations, replacementRows, originalRows]);
  const pendingReservations = useMemo(() => {
    const rows = scoped ? pendingRows : reservations;
    return canReviewDeletions && rows ? rows.filter(row => Boolean(row.solicitudEliminacion)) : NO_RESERVATIONS;
  }, [scoped, canReviewDeletions, pendingRows, reservations]);

  return {
    today,
    importantReservations: scoped ? importantRows ?? NO_RESERVATIONS : reservations,
    replacementReservations,
    pendingReservations,
    pendingReservationsReady: !scoped || !canReviewDeletions || pendingRows !== null,
  };
}
