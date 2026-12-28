import { sharedOnSnapshot as onSnapshot } from '../firebase/sharedSnapshot';
import { collection, doc, documentId, deleteDoc, getDoc, getDocs, setDoc, where, usesDataApi, Unsubscribe, query, orderBy, limit, startAfter } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { SpaceRating, Reservation } from '../types';
import { addChileCalendarDays, formatDateDDMMYYYY, formatDateYYYYMMDD, getChileDateTimeParts } from '../utils/dateUtils';
import { getAuthSessionToken, getStoredAuthUser } from './authService';
import { getLocalCache } from './reservationService';

// ==========================================
// CONSTANTS & CONFIGURATION
// ==========================================

const COLLECTION_NAME = 'calificaciones_espacios';
const LOCAL_STORAGE_KEY = 'espacios_calificaciones_cache_v1';
const AUTO_EMAIL_LOG_KEY = 'espacios_monday_email_sent_log_v1';
const PENDING_RATINGS_QUEUE_KEY = 'pending_ratings_sync_v1';

export const RECIPIENT_EMAILS: readonly string[] = Object.freeze([
  'cristianshute@gmail.com'
]);

const BIRTHDAY_KEYWORDS_REGEX = /(cumple|cumplea[nñ]os?|bday|fiesta infantil)/i;

// Offline retry queue helpers
export function getPendingRatingsQueue(): SpaceRating[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PENDING_RATINGS_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function enqueuePendingRating(rating: SpaceRating): void {
  if (typeof window === 'undefined') return;
  try {
    const queue = getPendingRatingsQueue().filter(r => r.id !== rating.id);
    queue.push(rating);
    localStorage.setItem(PENDING_RATINGS_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {
    console.warn('Error enqueuing rating for retry:', e);
  }
}

export function dequeuePendingRating(ratingId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const queue = getPendingRatingsQueue().filter(r => r.id !== ratingId);
    localStorage.setItem(PENDING_RATINGS_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // ignore
  }
}

let syncInFlightPromise: Promise<void> | null = null;

export async function syncPendingRatingsQueue(): Promise<void> {
  if (typeof window === 'undefined' || !navigator.onLine) return;
  if (syncInFlightPromise) return syncInFlightPromise;

  syncInFlightPromise = (async () => {
    try {
      const queue = getPendingRatingsQueue();
      if (queue.length === 0) return;

      const remaining: SpaceRating[] = [];

      for (const rating of queue) {
        try {
          await saveSpaceRating(rating);
        } catch (err) {
          console.warn(`Retry sync failed for rating ${rating.id}:`, err);
          remaining.push(rating);
        }
      }

      try {
        localStorage.setItem(PENDING_RATINGS_QUEUE_KEY, JSON.stringify(remaining));
      } catch {
        // ignore
      }
    } finally {
      syncInFlightPromise = null;
    }
  })();

  return syncInFlightPromise;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    syncPendingRatingsQueue().catch(() => { });
  });
}

// ==========================================
// INTERFACES & DOMAIN TYPES
// ==========================================

export interface RatingEligibilityResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface ResponsibleHistoryAlert {
  readonly hasHistory: boolean;
  readonly totalLoans: number;
  readonly averageRating: number;
  readonly hasCriticalIncidents: boolean;
  readonly incidents: readonly SpaceRating[];
  readonly warningMessage?: string;
}

export interface WeekendRatingsResult {
  readonly startDate: string;
  readonly endDate: string;
  readonly weekendRatings: readonly SpaceRating[];
}

export interface MondayEmailReport {
  readonly subject: string;
  readonly body: string;
  readonly mailtoUrl: string;
  readonly weekendCount: number;
  readonly birthdayCount: number;
  readonly incidentsCount: number;
}

export interface AutoTriggerPayload {
  readonly subject: string;
  readonly body: string;
  readonly count: number;
  readonly ratingsCount: number;
  readonly dateRange: string;
  readonly mailtoUrl: string;
  readonly recipients: readonly string[];
}

// ==========================================
// PURE DATE & DOMAIN UTILITIES
// ==========================================

/**
 * Checks if a given YYYY-MM-DD date string represents a weekend day (Saturday or Sunday).
 */
export function isWeekend(dateStr: string): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false;
  const parts = dateStr.split('-');
  if (parts.length !== 3) return false;

  const [year, month, day] = parts.map(Number);
  if (isNaN(year) || isNaN(month) || isNaN(day)) return false;

  const d = new Date(year, month - 1, day);
  const dayOfWeek = d.getDay();
  return dayOfWeek === 0 || dayOfWeek === 6; // 0 = Sunday, 6 = Saturday
}

/**
 * Rule: Exclude Municipal Activities and any loan mentioning 'CAM'
 * (e.g. Centro de Atención Municipal, actividades municipales) from birthday evaluations.
 */
export function isCamOrMunicipalActivity(r: Reservation): boolean {
  if (!r) return false;
  const desc = r.descripcion || '';
  const resp = r.responsable || '';
  const act = r.tipoActividad || '';
  const prest = r.tipoPrestamo || '';
  const comentarios = r.comentarios || '';

  // Exclude Municipal activities
  if (
    act.toUpperCase().includes('MUNICIPAL') ||
    prest.toUpperCase().includes('MUNICIPAL') ||
    desc.toUpperCase().includes('ACTIVIDAD MUNICIPAL') ||
    desc.toUpperCase().includes('ACTIVIDADES MUNICIPALES')
  ) {
    return true;
  }

  // Exclude CAM (case-insensitive word boundary or standalone acronym)
  const camRegex = /\bCAM\b/i;
  if (
    camRegex.test(desc) ||
    camRegex.test(resp) ||
    camRegex.test(act) ||
    camRegex.test(prest) ||
    camRegex.test(comentarios)
  ) {
    return true;
  }

  return false;
}

/**
 * Determines whether a reservation matches Birthday Loan criteria using optimized regex matching.
 * Excludes municipal activities and CAM loans.
 */
export function isBirthdayReservation(r: Reservation): boolean {
  if (!r) return false;
  if (isCamOrMunicipalActivity(r)) return false;

  const combinedText = `${r.descripcion || ''} ${r.tipoActividad || ''} ${r.tipoPrestamo || ''} ${r.comentarios || ''}`;
  return BIRTHDAY_KEYWORDS_REGEX.test(combinedText);
}

/**
 * Single source of truth: Only Birthday Loans are eligible for rating.
 * Excludes CAM loans and Municipal activities per business rules.
 */
export function isEligibleForRating(r: Reservation): boolean {
  if (isCamOrMunicipalActivity(r)) return false;
  return isBirthdayReservation(r);
}

/**
 * Returns the Sunday of the current week (YYYY-MM-DD) for a reference date.
 */
export function getCurrentWeekendEndStr(referenceDate: Date = new Date()): string {
  const { dateStr, dayOfWeek } = getChileDateTimeParts(referenceDate);
  const diffToSunday = dayOfWeek === 0 ? 0 : 7 - dayOfWeek;
  return addChileCalendarDays(dateStr, diffToSunday);
}

/**
 * Validates whether a reservation can be rated at this moment.
 * Strictly prevents rating future events or events that have not concluded yet
 * using America/Santiago timezone.
 */
export function isRatingAllowedForReservation(
  r: Reservation,
  referenceDate: Date = new Date()
): RatingEligibilityResult {
  if (!isEligibleForRating(r)) {
    return {
      allowed: false,
      reason: 'Esta actividad no corresponde a un préstamo de cumpleaños evaluable.'
    };
  }
  if (['cancelada', 'rechazada', 'eliminada'].includes(String(r.estado || '').trim().toLowerCase()) || (r as any).eliminada === true) {
    return {
      allowed: false,
      reason: 'No es posible calificar una reserva cancelada, rechazada o eliminada.'
    };
  }

    const cleanDate = (r.fecha || '').split('T')[0].trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      const endDateStr = r.terminaDiaSiguiente ? addChileCalendarDays(cleanDate, 1) : cleanDate;
      const rawEnd = String(r.horaFin || '23:59').trim();
      const [rawH = '23', rawM = '59'] = rawEnd.split(':');
      const eventEndTime = `${rawH.padStart(2, '0')}:${rawM.padStart(2, '0')}`;
      const chileNow = getChileDateTimeParts(referenceDate);

        if (endDateStr > chileNow.dateStr || (endDateStr === chileNow.dateStr && eventEndTime > chileNow.timeStr)) {
          return {
            allowed: false,
            reason: `Bloqueo de seguridad: No es posible calificar un evento futuro o en desarrollo. La actividad finaliza a las ${r.horaFin || '23:59'} del ${formatDateDDMMYYYY(r.fecha)}. La evaluación se habilitará automáticamente una vez concluido el evento.`
          };
        }
      }

      return { allowed: true };
    }

    // ==========================================
    // STORAGE & SYNCHRONIZATION SERVICE
    // ==========================================

    /**
     * Retrieves cached ratings from localStorage safely with error containment.
     */
    export function getLocalRatingsCache(): SpaceRating[] {
      try {
        if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
          return [];
        }
        const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        console.warn('Unable to parse ratings from local cache:', e);
        return [];
      }
    }

    /**
     * Updates local cache storage.
     */
    export function setLocalRatingsCache(ratings: readonly SpaceRating[]): void {
      try {
        if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
          return;
        }
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(ratings));
      } catch (e) {
        console.warn('Unable to persist ratings to local cache:', e);
      }
    }

    const RATINGS_PAGE_SIZE = 100;
    let ratingsPageCursor: { createdAt: string; id: string } | null = null;
    let ratingsHasMore = false;
    let ratingsPageLoading: Promise<SpaceRating[]> | null = null;
    let loadedOlderRatings: SpaceRating[] = [];

    function mergeRatingsLists(...sources: readonly (readonly SpaceRating[])[]): SpaceRating[] {
      const byId = new Map<string, SpaceRating>();
      for (const source of sources) {
        for (const row of source) {
          if (row?.id) byId.set(row.id, row);
        }
      }
      return [...byId.values()].sort((a, b) => {
        const cmp = (b.createdAt || '').localeCompare(a.createdAt || '');
        return cmp !== 0 ? cmp : (b.id || '').localeCompare(a.id || '');
      });
    }

    export function hasMoreRatings(): boolean {
      return ratingsHasMore;
    }

    export async function loadMoreRatings(): Promise<SpaceRating[]> {
      if (!ratingsHasMore || !ratingsPageCursor) return [];
      if (ratingsPageLoading) return ratingsPageLoading;
      ratingsPageLoading = (async () => {
        const db = getDb();
        const snapshot = await getDocs(
          query(
            collection(db, COLLECTION_NAME),
            orderBy('createdAt', 'desc'),
            orderBy(documentId(), 'desc'),
            startAfter(ratingsPageCursor.createdAt, ratingsPageCursor.id),
            limit(RATINGS_PAGE_SIZE),
          ),
        );
        ratingsHasMore = snapshot.size === RATINGS_PAGE_SIZE;
        if (snapshot.docs.length) {
          const lastDoc = snapshot.docs[snapshot.docs.length - 1];
          const lastData = lastDoc.data() as SpaceRating;
          ratingsPageCursor = { createdAt: String(lastData?.createdAt || ''), id: lastDoc.id };
        }
        const page: SpaceRating[] = snapshot.docs.map((docSnap) => ({
          ...(docSnap.data() as SpaceRating),
          id: docSnap.id,
        }));
        loadedOlderRatings = mergeRatingsLists(loadedOlderRatings, page);
        const merged = mergeRatingsLists(getLocalRatingsCache(), page);
        setLocalRatingsCache(merged);
        return page;
      })();
      try {
        return await ratingsPageLoading;
      } finally {
        ratingsPageLoading = null;
      }
    }

    /**
     * Subscribes to Firestore collection updates while instantly emitting local cache (Stale-While-Revalidate).
     */
    export function subscribeToRatings(
      onData: (ratings: SpaceRating[], isFromFirestore?: boolean) => void,
      onError: (error: unknown) => void
    ): Unsubscribe {
      ratingsHasMore = false;
      ratingsPageCursor = null;
      loadedOlderRatings = [];
      // Step 1: Emit local cache immediately for instantaneous UI render
      const initial = getLocalRatingsCache();
      onData(initial, false);

      try {
        const db = getDb();
        const ratingsQuery = query(
          collection(db, COLLECTION_NAME),
          orderBy('createdAt', 'desc'),
          orderBy(documentId(), 'desc'),
          limit(RATINGS_PAGE_SIZE)
        );

        return onSnapshot(
          ratingsQuery,
          (snapshot) => {
            if (!snapshot.empty) {
              const snapshotDocs = snapshot.docs || [];
              if (!loadedOlderRatings.length) {
                ratingsHasMore = snapshot.size === RATINGS_PAGE_SIZE;
                const lastDoc = snapshotDocs[snapshotDocs.length - 1];
                ratingsPageCursor = lastDoc
                  ? { createdAt: String((lastDoc.data() as SpaceRating)?.createdAt || ''), id: lastDoc.id }
                  : null;
              }
              const list: SpaceRating[] = snapshotDocs.map((docSnap) => ({
                ...(docSnap.data() as SpaceRating),
                id: docSnap.id
              }));

              const merged = loadedOlderRatings.length
                ? mergeRatingsLists(loadedOlderRatings, list)
                : mergeRatingsLists(list);

              setLocalRatingsCache(merged);
              onData(merged, true);
            } else {
              if (snapshot.metadata.fromCache) return onData(getLocalRatingsCache(), false);
              ratingsHasMore = false;
              ratingsPageCursor = null;
              loadedOlderRatings = [];
              setLocalRatingsCache([]);
              onData([], true);
            }
          },
          (error) => {
            console.warn('Firestore ratings subscription notice:', error?.message || error);
            onError(error);
          }
        );
      } catch (err) {
        console.warn('Firestore unavailable, operating in local-first mode:', err);
        onError(err);
        return () => { };
      }
    }

    /**
     * Persists a rating immutably in local cache and Firestore.
     * Performs strict client and server-side validation against future event rating.
     */
    export async function saveSpaceRating(rating: SpaceRating, reservation?: Reservation): Promise<SpaceRating> {
      const target = reservation || getLocalCache().find(row => row.id === rating.reservationId);
      if (target) {
        const eligibility = isRatingAllowedForReservation(target);
        if (!eligibility.allowed) throw new Error(eligibility.reason || 'La actividad no puede evaluarse todavía.');
      }

      if (!usesDataApi()) {
        const db = getDb();
        const reservationId = String(rating.reservationId || target?.id || '').trim();
        if (!/^[\w-]{1,128}$/.test(reservationId)) {
          throw new Error('Identificador de reserva inválido para emitir una evaluación.');
        }
        const resSnap = await getDoc(doc(db, 'reservas', reservationId));
        const authoritative = resSnap.exists() ? ({ ...resSnap.data(), id: resSnap.id } as Reservation) : target;
        if (!authoritative) {
          throw new Error(`La reserva "${reservationId}" no fue encontrada en Firestore.`);
        }
        const status = String((authoritative as any).estado || 'activa').trim().toLowerCase();
        if (['cancelada', 'rechazada', 'eliminada'].includes(status) || (authoritative as any).eliminada === true) {
          throw new Error('No es posible evaluar una reserva cancelada, rechazada o eliminada.');
        }
        const eligibility = isRatingAllowedForReservation(authoritative);
        if (!eligibility.allowed) {
          throw new Error(eligibility.reason || 'No es posible calificar un evento antes de su hora de término.');
        }

        const existingSnap = await getDocs(
          query(collection(db, COLLECTION_NAME), where('reservationId', '==', reservationId), limit(1))
        );
        const canonicalId = !existingSnap.empty
          ? existingSnap.docs[0].id
          : (/^[\w-]{1,128}$/.test(String(rating.id || '').trim())
              ? String(rating.id).trim()
              : `calif_${crypto.randomUUID().slice(0, 12)}`);
        const existingCreatedAt = !existingSnap.empty ? (existingSnap.docs[0].data() as any)?.createdAt : undefined;
        const actor = getStoredAuthUser()?.name || getStoredAuthUser()?.username || rating.auxiliarName || 'Administrador';
        const nowIso = new Date().toISOString();
        const saved: SpaceRating = {
          ...rating,
          id: canonicalId,
          reservationId,
          fecha: authoritative.fecha || rating.fecha,
          espacio: authoritative.espacio || rating.espacio,
          tipoActividad: authoritative.tipoActividad || rating.tipoActividad,
          responsable: authoritative.responsable || rating.responsable,
          auxiliarName: rating.auxiliarName || actor,
          createdBy: actor,
          createdAt: existingCreatedAt || rating.createdAt || nowIso,
        };
        await setDoc(doc(db, COLLECTION_NAME, canonicalId), {
          ...saved,
          reservaId: reservationId,
          puntaje: saved.puntajeGeneral,
          evaluadoPor: actor,
          updatedAt: nowIso,
        }, { merge: true });

        const current = getLocalRatingsCache();
        const exists = current.some(row => row.id === saved.id || row.reservationId === saved.reservationId);
        setLocalRatingsCache(exists
          ? current.map(row => row.id === saved.id || row.reservationId === saved.reservationId ? saved : row)
          : [saved, ...current]);
        dequeuePendingRating(rating.id);
        return saved;
      }

      // Legacy server API path
      const token = getAuthSessionToken();
      const response = await fetch('/api/ratings/validate-and-save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ rating, reservation: target }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || `Validación rechazada por el servidor (HTTP ${response.status}).`);
      }
      const confirmed = await response.json();
      if (!confirmed.success || !confirmed.rating?.id || confirmed.rating.reservationId !== rating.reservationId) {
        throw new Error('El servidor no confirmó la evaluación guardada. Intenta nuevamente.');
      }
      const saved = confirmed.rating as SpaceRating;
      const current = getLocalRatingsCache();
      const exists = current.some(row => row.id === saved.id || row.reservationId === saved.reservationId);
      setLocalRatingsCache(exists
        ? current.map(row => row.id === saved.id || row.reservationId === saved.reservationId ? saved : row)
        : [saved, ...current]);
      dequeuePendingRating(rating.id);
      return saved;
    }

    /**
     * Removes a rating from cache and Firestore.
     */
    export async function deleteSpaceRating(ratingId: string): Promise<void> {
      const current = getLocalRatingsCache();
      const filtered = current.filter((r) => r.id !== ratingId);
      try {
        const db = getDb();
        const docRef = doc(db, COLLECTION_NAME, ratingId);
        await deleteDoc(docRef);
        setLocalRatingsCache(filtered);
        dequeuePendingRating(ratingId);
      } catch (err) {
        throw err;
      }
    }

    // ==========================================
    // BUSINESS INTELLIGENCE & HISTORY ALERTS
    // ==========================================

    /**
     * Searches applicant loan history and flags prior incidents in $O(N)$ single-pass time.
     */
    export function getResponsibleHistoryAlert(
      responsable: string,
      telefono: string | undefined,
      ratings: readonly SpaceRating[]
    ): ResponsibleHistoryAlert {
      const normalizeExactName = (val?: string) =>
        (val || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
      const cleanResp = normalizeExactName(responsable);
      const cleanPhoneRaw = (telefono || '').replace(/\D/g, '');
      const cleanPhone = cleanPhoneRaw.length >= 8 ? cleanPhoneRaw.slice(-8) : '';

      if (!cleanResp && !cleanPhone) {
        return {
          hasHistory: false,
          totalLoans: 0,
          averageRating: 0,
          hasCriticalIncidents: false,
          incidents: []
        };
      }

      const isLongName = cleanResp.length > 3;
      const isLongPhone = cleanPhone.length >= 8;

      const matched: SpaceRating[] = [];
      const incidents: SpaceRating[] = [];
      let scoreSum = 0;
      let ratedCount = 0;

      for (const r of ratings) {
        const rResp = normalizeExactName(r.responsable);
        const rPhoneRaw = (r.telefonoContacto || '').replace(/\D/g, '');
        const rPhone = rPhoneRaw.length >= 8 ? rPhoneRaw.slice(-8) : '';

        // Exact normalized name or exact 8-digit subscriber phone match avoids cross-contaminating people with similar names
        const matchName = isLongName && rResp === cleanResp;
        const matchPhone = isLongPhone && rPhone === cleanPhone;

        if (matchName || matchPhone) {
          matched.push(r);
          const score = Number(r.puntajeGeneral);
          if (typeof score === 'number' && !isNaN(score) && score > 0) {
            scoreSum += score;
            ratedCount++;
          }

          if (r.huboDanos || r.dejoBasura || (typeof score === 'number' && score > 0 && score <= 2)) {
            incidents.push(r);
          }
        }
      }

      if (matched.length === 0) {
        return {
          hasHistory: false,
          totalLoans: 0,
          averageRating: 0,
          hasCriticalIncidents: false,
          incidents: []
        };
      }

      const avg = ratedCount > 0 ? scoreSum / ratedCount : 0;
      let warningMessage: string;

      if (incidents.length > 0) {
        warningMessage = `⚠️ ANTECEDENTES PREVIOS: Este solicitante tiene ${incidents.length} evaluación(es) con incidentes previos (daños, basura o bajo puntaje de ${avg.toFixed(1)}/5).`;
      } else if (avg >= 4) {
        warningMessage = `⭐ EXCELENTE HISTORIAL: Este solicitante cuenta con ${matched.length} préstamo(s) previos evaluados con promedio ${avg.toFixed(1)}/5.`;
      } else {
        warningMessage = `ℹ️ HISTORIAL: Cuenta con ${matched.length} préstamo(s) calificado(s) anteriormente con promedio ${avg.toFixed(1)}/5.`;
      }

      return {
        hasHistory: true,
        totalLoans: matched.length,
        averageRating: avg,
        hasCriticalIncidents: incidents.length > 0,
        incidents,
        warningMessage
      };
    }

    /**
     * Returns birthday ratings from the most recent weekend (Saturday & Sunday).
     */
    export function getPastWeekendRatings(
      ratings: readonly SpaceRating[],
      referenceDate: Date = new Date()
    ): WeekendRatingsResult {
      const d = new Date(referenceDate);
      const day = d.getDay(); // 0 = Sunday, 1 = Monday, 6 = Saturday

      let diffToSat: number;
      if (day === 1) diffToSat = -2; // Monday -> past Sat
      else if (day === 0) diffToSat = -1; // Sunday -> past Sat
      else if (day === 6) diffToSat = 0; // Saturday -> today
      else diffToSat = -(day + 1); // Tue-Fri -> previous weekend

      const sat = new Date(d);
      sat.setDate(d.getDate() + diffToSat);

      const sun = new Date(sat);
      sun.setDate(sat.getDate() + 1);

      const satStr = formatDateYYYYMMDD(sat);
      const sunStr = formatDateYYYYMMDD(sun);

      const weekendRatings = ratings.filter(
        (r) => (r.fecha === satStr || r.fecha === sunStr) && r.esCumpleanos
      );

      return {
        startDate: satStr,
        endDate: sunStr,
        weekendRatings
      };
    }

    /**
     * Formats and compiles the weekly executive email report.
     */
    export function generateMondayEmailReport(
      ratings: readonly SpaceRating[],
      _reservations: readonly Reservation[],
      referenceDate: Date = new Date()
    ): MondayEmailReport {
      const { startDate, endDate, weekendRatings } = getPastWeekendRatings(ratings, referenceDate);
      const birthdayRatings = weekendRatings.filter((r) => r.esCumpleanos);
      const incidents = birthdayRatings.filter(
        (r) => r.huboDanos || r.dejoBasura || r.puntajeGeneral <= 2
      );

      const subject = `Resumen Semanal de Evaluaciones - Préstamos Cumpleaños (${formatDateDDMMYYYY(startDate)} al ${formatDateDDMMYYYY(endDate)})`;

      const avgSatisfaction =
        birthdayRatings.length > 0
          ? `${(birthdayRatings.reduce((sum, r) => sum + r.puntajeGeneral, 0) / birthdayRatings.length).toFixed(1)} / 5.0`
          : 'Sin evaluaciones registradas';

      const bodySections: string[] = [
        `Estimados Cristian Shute y Pato Flores,\n`,
        `Adjuntamos el informe consolidado automático de evaluaciones sobre las actividades de PRÉSTAMOS DE CUMPLEAÑOS realizadas este fin de semana (${formatDateDDMMYYYY(startDate)} al ${formatDateDDMMYYYY(endDate)}).\n`,
        `========================================================`,
        `🎂 RESUMEN EJECUTIVO: PRÉSTAMOS DE CUMPLEAÑOS`,
        `========================================================`,
        `• Total préstamos de cumpleaños evaluados: ${birthdayRatings.length}`,
        `• Evaluaciones con incidentes o daños reportados: ${incidents.length}`,
        `• Promedio general de satisfacción: ${avgSatisfaction}\n`
      ];

      if (birthdayRatings.length === 0) {
        bodySections.push(
          `No se registraron evaluaciones de cumpleaños para el fin de semana indicado.\n`
        );
      } else {
        bodySections.push(
          `========================================================`,
          `📋 DETALLE DE EVALUACIONES DE CUMPLEAÑOS`,
          `========================================================\n`
        );

        birthdayRatings.forEach((r, idx) => {
          const details: string[] = [
            `${idx + 1}. [🎂 CUMPLEAÑOS] ${r.espacio.toUpperCase()} - ${formatDateDDMMYYYY(r.fecha)}`,
            `   • Actividad / Evento: ${r.tipoActividad}`,
            `   • Solicitante / Responsable: ${r.responsable} ${r.telefonoContacto ? `(Tel: ${r.telefonoContacto})` : ''}`,
            `   • Evaluado por: ${r.auxiliarName}`,
            `   • Calificación General: ${r.puntajeGeneral} / 5 ⭐`,
            `     - Limpieza y Entrega del Espacio: ${r.limpieza}/5`,
            `     - Puntualidad en el Horario: ${r.puntualidad}/5`,
            `     - Cuidado de Instalaciones y Mobiliario: ${r.cuidadoInstalaciones}/5`,
            `     - Comportamiento y Normas de Convivencia: ${r.comportamiento}/5`
          ];

          if (r.huboDanos) {
            details.push(`   ⚠️ DAÑOS REPORTADOS: ${r.detalleDanos || 'Sin detalle especificado'}`);
          }
          if (r.dejoBasura) {
            details.push(`   ⚠️ OBSERVACIÓN DE LIMPIEZA: Dejó basura acumulada o suciedad fuera de lugar.`);
          }
          if (r.excedioHorario) {
            details.push(`   ⚠️ TIEMPO: Se excedió en el horario de salida (${r.minutosExceso || 15} minutos).`);
          }
          if (r.observaciones) {
            details.push(`   • Observaciones de la Evaluación: "${r.observaciones}"`);
          }

          bodySections.push(details.join('\n') + '\n');
        });
      }

      bodySections.push(
        `========================================================`,
        `Sistema de Gestión y Control de Espacios Comunitarios`,
        `Corporación Municipal / Municipalidad de Las Condes`,
        `Destinatarios: ${RECIPIENT_EMAILS.join(', ')}\n`
      );

      const body = bodySections.join('\n');
      const mailtoUrl = `mailto:${RECIPIENT_EMAILS.join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

      return {
        subject,
        body,
        mailtoUrl,
        weekendCount: birthdayRatings.length,
        birthdayCount: birthdayRatings.length,
        incidentsCount: incidents.length
      };
    }

    /**
     * Automates the dispatch trigger for the Monday morning report.
     */
    export function checkAutomaticMondayEmail(
      ratings: readonly SpaceRating[],
      reservations: readonly Reservation[],
      onAutoTrigger?: (payload: AutoTriggerPayload) => void
    ): boolean {
      try {
        if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
          return false;
        }
        const today = new Date();
        const { dayOfWeek, dateStr: todayStr } = getChileDateTimeParts(today);
        const isMonday = dayOfWeek === 1;
        const lastSentDate = localStorage.getItem(AUTO_EMAIL_LOG_KEY);

        if (isMonday && lastSentDate !== todayStr) {
          const report = generateMondayEmailReport(ratings, reservations, today);

          if (report.weekendCount > 0 || report.birthdayCount > 0) {
            localStorage.setItem(AUTO_EMAIL_LOG_KEY, todayStr);
            if (onAutoTrigger) {
              onAutoTrigger({
                subject: report.subject,
                body: report.body,
                count: report.birthdayCount,
                ratingsCount: report.birthdayCount,
                dateRange: todayStr,
                mailtoUrl: report.mailtoUrl,
                recipients: RECIPIENT_EMAILS
              });
            }
            return true;
          }
        }
      } catch (err) {
        console.warn('Auto Monday email dispatch check error:', err);
      }
      return false;
    }
