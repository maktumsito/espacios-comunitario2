import {
  onSnapshot, queryEqual, refEqual,
  type Query, type DocumentReference, type DocumentData,
  type QuerySnapshot, type DocumentSnapshot, type FirestoreError, type Unsubscribe,
} from './gateway';
import { recordFirestoreRead } from '../utils/firestoreTracker';

type Reference = Query<DocumentData> | DocumentReference<DocumentData>;
type Snapshot = QuerySnapshot<DocumentData> | DocumentSnapshot<DocumentData>;
interface Subscriber { next: (snapshot: any) => void; error?: (error: FirestoreError) => void }
interface Entry {
  ref: Reference;
  subscribers: Set<Subscriber>;
  unsubscribe: Unsubscribe;
  last?: Snapshot;
  failure?: FirestoreError;
  timer?: ReturnType<typeof setTimeout>;
  confirmed: boolean;
  documentFingerprint?: string;
}
const entries = new Set<Entry>();

function sameReference(left: Reference, right: Reference): boolean {
  if (left.type === 'document' && right.type === 'document') return refEqual(left, right);
  if (left.type !== 'document' && right.type !== 'document') return queryEqual(left, right);
  return false;
}

/** One SDK listener per reference, including brief React remounts. Cache events are not billed reads. */
export function sharedOnSnapshot<T extends DocumentData>(ref: Query<T>, next: (snapshot: QuerySnapshot<T>) => void, error?: (error: FirestoreError) => void): Unsubscribe;
export function sharedOnSnapshot<T extends DocumentData>(ref: DocumentReference<T>, next: (snapshot: DocumentSnapshot<T>) => void, error?: (error: FirestoreError) => void): Unsubscribe;
export function sharedOnSnapshot(ref: Reference, next: (snapshot: any) => void, error?: (error: FirestoreError) => void): Unsubscribe {
  let entry = [...entries].find(item => sameReference(item.ref, ref));
  // A terminal SDK error can be retried explicitly after the last consumer leaves.
  if (entry?.failure && !entry.subscribers.size) {
    clearTimeout(entry.timer);
    entry.unsubscribe();
    entries.delete(entry);
    entry = undefined;
  }
  const subscriber = { next, error };
  if (entry) {
    clearTimeout(entry.timer);
    entry.subscribers.add(subscriber);
    if (entry.failure) error?.(entry.failure);
    else if (entry.last) next(entry.last);
  } else {
    entry = { ref, subscribers: new Set([subscriber]), unsubscribe: () => {}, confirmed: false };
    entries.add(entry);
    const current = entry;
    try {
      // The SDK accepts both document references and queries through this overload at runtime.
      current.unsubscribe = onSnapshot(ref as Query<DocumentData>, { includeMetadataChanges: true }, (snapshot: Snapshot) => {
        current.failure = undefined;
        const isConfirmedServer = !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites;
        if (isConfirmedServer) {
          const first = !current.confirmed;
          let count: number;
          if ('docs' in snapshot) {
            count = first ? Math.max(1, snapshot.size) : snapshot.docChanges().length;
          } else {
            const fingerprint = JSON.stringify(snapshot.data());
            count = first || fingerprint !== current.documentFingerprint ? 1 : 0;
            current.documentFingerprint = fingerprint;
          }
          recordFirestoreRead(ref.type === 'document' ? ref.parent.path : 'consultas_en_vivo', count);
          current.confirmed = true;
        } else if (current.confirmed && snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites && current.last) {
          // Avoid fanning out duplicate cache-only metadata callbacks once a confirmed server snapshot is active.
          return;
        }
        current.last = snapshot;
        for (const listener of [...current.subscribers]) listener.next(snapshot);
      }, failure => {
        current.failure = failure;
        for (const listener of [...current.subscribers]) listener.error?.(failure);
      });
    } catch (failure) {
      entries.delete(current);
      throw failure;
    }
  }
  const current = entry;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    current.subscribers.delete(subscriber);
    if (!current.subscribers.size) {
      if (current.failure) {
        clearTimeout(current.timer);
        current.unsubscribe();
        entries.delete(current);
      } else {
        current.timer = setTimeout(() => {
          current.unsubscribe();
          entries.delete(current);
        }, 1000);
      }
    }
  };
}
