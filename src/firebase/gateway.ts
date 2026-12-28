import { SESSION_REJECTED_EVENT } from '../services/browserSession';
import { optimisticOverlay } from '../services/optimisticOverlay';
import * as sdk from "firebase/firestore";
import { DataViewPoller } from './dataViewPoller';
import { readBrowserSessionToken } from '../services/browserSession';
import { OperationType, handleFirestoreError, isPermissionDeniedError } from './firestoreError';
export * from "firebase/firestore";
export { OperationType, handleFirestoreError } from './firestoreError';

let serverAuthEnabled = false;
let googleEmergencyRedirect = false;
export const usesDataApi = () => serverAuthEnabled && typeof window !== 'undefined';
export const usesGoogleEmergencyRedirect = () => googleEmergencyRedirect;

export async function loadDataApiMode(): Promise<void> {
  try {
    const response = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    if (response.ok) {
      const health = await response.json();
      serverAuthEnabled = health.serverAuthEnabled === true;
      googleEmergencyRedirect = serverAuthEnabled && health.googleEmergencyRedirect === true;
    }
  } catch {
    // Keep the Firebase client path available if the server mode cannot be confirmed.
  }
}
const isBrowserRuntime = () =>
  typeof window !== "undefined" &&
  !(typeof process !== "undefined" && process.env.VITEST);
function refPath(ref: any): string | null {
  if (!ref) return null;
  if (typeof ref.path === 'string' && ref.path) return ref.path;
  if (ref._query?.path?.segments?.length) return ref._query.path.segments.join('/');
  const desc = refs.get(ref);
  return desc?.path || null;
}
function rethrowFirestoreError(err: unknown, op: OperationType, ref: any): never {
  if (isBrowserRuntime() && isPermissionDeniedError(err)) {
    handleFirestoreError(err, op, refPath(ref));
  }
  throw err;
}
export const sessionToken = readBrowserSessionToken;
export class DataApiError extends Error {
  constructor(
    message: string,
    public status = 500,
    public code = "unavailable",
    public retryAfterMs = 0,
  ) {
    super(message);
  }
}
function responseFailure(response: Response, result: any) {
  const retryHeader = response.headers.get('Retry-After');
  const seconds = retryHeader === null ? Number(result.retryAfterMs) / 1000 : Number(retryHeader);
  return new DataApiError(result.error || 'No se pudo completar la operación.', response.status,
    result.code, Number.isFinite(seconds) ? Math.min(3_600_000, Math.max(0, seconds * 1000)) : 0);
}
const DATA_REQUEST_TIMEOUT_MS = 30_000;

export async function dataRequest(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<any> {
  const sentToken = sessionToken();
  if (!sentToken)
    throw new DataApiError(
      "Inicia sesión para acceder a los datos.",
      401,
      "unauthenticated",
    );
  const timeoutController = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => timeoutController.abort();
  if (signal) {
    if (signal.aborted) timeoutController.abort();
    else signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timeoutId = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, DATA_REQUEST_TIMEOUT_MS);

  let response: Response;
  let rawText = "";
  let result: any = {};
  let parsedFromJsonMethod = false;
  try {
    response = await fetch(path, {
      method: "POST",
      signal: timeoutController.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sentToken}`,
      },
      body: JSON.stringify(body),
    });
    if (typeof response.text === "function") {
      rawText = await response.text();
    } else if (typeof response.json === "function") {
      result = await response.json();
      parsedFromJsonMethod = true;
    }
  } catch (err: any) {
    if (timedOut) {
      throw new DataApiError(
        "El servidor tardó demasiado en responder. Vuelve a intentar en unos segundos.",
        504,
        "deadline-exceeded",
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onExternalAbort);
  }
  if (response.status === 401 &&
      sentToken === sessionToken() && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SESSION_REJECTED_EVENT));
  }
  if (!parsedFromJsonMethod && rawText) {
    try {
      result = JSON.parse(rawText);
    } catch {
      throw new DataApiError(
        response.status >= 500
          ? "El servidor está temporalmente no disponible. Intenta nuevamente en unos segundos."
          : "Respuesta inesperada del servidor.",
        response.status || 502,
        "invalid-response",
      );
    }
  }
  if (!response.ok || result.success === false)
    throw responseFailure(response, result);
  if (!["/api/data/read", "/api/data/listen", "/api/data/listen-batch", "/api/maintenance/status", "/api/reservations/planning-snapshot", "/api/reservations/cake-stock"].includes(path))
    announceDataChange();
  return result;
}
export function announceDataChange(options?: { local?: boolean }) {
  if (typeof window === "undefined") return;
  if (options?.local !== false) {
    window.dispatchEvent(new Event("data-changed"));
  }
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("espacios-data-v1");
    channel.postMessage("changed");
    channel.close();
  }
}
export async function reservationRequest(
  body: unknown,
  onProgress: (result: any) => Promise<void>,
): Promise<any> {
  const controller = new AbortController();
  const response = await fetch("/api/reservations/commit", {
    method: "POST",
    signal: controller.signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson",
      Authorization: `Bearer ${sessionToken()}`,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json();
    throw responseFailure(response, result);
  }
  const reader = response.body!.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    final: any;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const packet = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (packet.progress) await onProgress(packet.progress);
        else final = packet;
      }
    }
    if (!final || final.success === false)
      throw new DataApiError(
        final?.error ||
          "Se perdió la confirmación del servidor. Reanuda el guardado.",
        final?.status || 500,
      );
    announceDataChange({ local: false });
    return final;
  } finally {
    await reader.cancel().catch(() => {});
    controller.abort();
  }
}
export interface DataReference {
  path: string;
  kind: "document" | "query";
  constraints?: any[];
}
const refs = new WeakMap<object, DataReference>(),
  parts = new WeakMap<object, any>();
const native = (value: any) =>
  typeof value?.collection === "function" ||
  (typeof value?.get === "function" && !value?.firestore?.app);
const describe = (ref: any): DataReference =>
  (ref && typeof ref === "object" && refs.get(ref)) || {
    path: ref?.path || "",
    kind:
      ref?.type === "document" || (typeof ref?.path === "string" && ref.path.split("/").length % 2 === 0)
        ? "document"
        : "query",
  };
export const collection = ((parent: any, ...paths: string[]) => {
  const ref = native(parent)
    ? parent.collection(paths.join("/"))
    : sdk.collection(parent, ...(paths as [string, ...string[]]));
  if (ref && typeof ref === "object")
    refs.set(ref, { path: ref.path, kind: "query", constraints: [] });
  return ref;
}) as typeof sdk.collection;
export const doc = ((parent: any, ...paths: string[]) => {
  const ref = native(parent)
    ? parent.doc(paths.join("/"))
    : sdk.doc(parent, ...(paths as [string, ...string[]]));
  if (ref && typeof ref === "object")
    refs.set(ref, { path: ref.path, kind: "document" });
  return ref;
}) as typeof sdk.doc;
function constraint(make: any, description: (args: any[]) => any) {
  return (...args: any[]) => {
    const result = make(...args);
    if (result && typeof result === "object")
      parts.set(result, description(args));
    return result;
  };
}
export const where = constraint(
  (...args: any[]) => (sdk.where as any)(...args),
  ([field, op, value]) => ({
    type: "where",
    field: typeof field === "string" ? field : "__name__",
    op,
    value,
  }),
) as typeof sdk.where;
export const orderBy = constraint(
  (...args: any[]) => (sdk.orderBy as any)(...args),
  ([field, direction = "asc"]) => ({
    type: "orderBy",
    field: typeof field === "string" ? field : "__name__",
    direction,
  }),
) as typeof sdk.orderBy;
export const limit = constraint(
  (...args: any[]) => (sdk.limit as any)(...args),
  ([count]) => ({ type: "limit", count }),
) as typeof sdk.limit;
export const startAfter = constraint(
  (...args: any[]) => (sdk.startAfter as any)(...args),
  (values) => ({ type: "startAfter", values }),
) as typeof sdk.startAfter;
export const query = ((ref: any, ...constraints: any[]) => {
  const description = {
    ...describe(ref),
    kind: "query" as const,
    constraints: [
      ...(describe(ref).constraints || []),
      ...constraints.map((c) => parts.get(c)).filter(Boolean),
    ],
  };
  if (!native(ref) && !usesDataApi()) {
    const q = sdk.query(ref, ...constraints);
    if (q && typeof q === "object") {
      refs.set(q, description);
    }
    return q;
  }
  let result = ref;
  if (!native(ref)) result = sdk.query(ref, ...constraints);
  else
    for (const c of constraints.map((c) => parts.get(c))) {
      if (!c) throw new Error("Restricción no soportada.");
      if (c.type === "where") result = result.where(c.field, c.op, c.value);
      if (c.type === "orderBy") result = result.orderBy(c.field, c.direction);
      if (c.type === "limit") result = result.limit(c.count);
      if (c.type === "startAfter")
        result = result.startAfter(
          ...c.values.map((s: any) => s?.__native || s),
        );
    }
  refs.set(result, description);
  return result;
}) as typeof sdk.query;
export const refEqual = ((a: any, b: any) =>
  native(a) || native(b)
    ? a.isEqual(b)
    : sdk.refEqual(a, b)) as typeof sdk.refEqual;
export const queryEqual = ((a: any, b: any) =>
  native(a) || native(b)
    ? a.isEqual(b)
    : sdk.queryEqual(a, b)) as typeof sdk.queryEqual;
function wrap(snapshot: any): any {
  if (typeof snapshot.exists === "boolean")
    return {
      __native: snapshot,
      id: snapshot.id,
      ref: snapshot.ref,
      exists: () => snapshot.exists,
      data: () => snapshot.data(),
      get: (field: string) => snapshot.get(field),
      metadata: { fromCache: false, hasPendingWrites: false },
    };
  const docs = snapshot.docs.map(wrap);
  return {
    __native: snapshot,
    docs,
    size: docs.length,
    empty: !docs.length,
    metadata: { fromCache: false, hasPendingWrites: false },
    forEach: (fn: any) => docs.forEach(fn),
    docChanges: () =>
      snapshot.docChanges().map((c: any) => ({ ...c, doc: wrap(c.doc) })),
  };
}
const cache = new Map<string, any>();
let cacheToken = "";
function key(ref: any) {
  const token = sessionToken();
  if (cacheToken !== token) {
    cache.clear();
    cacheToken = token;
  }
  return JSON.stringify(describe(ref));
}
function clientSnapshot(
  ref: any,
  records: any[],
  changes: any[] = [],
  fromCache = false,
): any {
  const d = describe(ref),
    parent =
      d.kind === "document" ? d.path.split("/").slice(0, -1).join("/") : d.path;
  const docs = records.map((r) => ({
    id: r.id,
    ref: sdk.doc(ref.firestore, `${parent}/${r.id}`),
    exists: () => r.data !== null,
    data: () => (r.data === null ? undefined : r.data),
    get: (f: string) => r.data?.[f],
    metadata: { fromCache, hasPendingWrites: false },
  }));
  if (d.kind === "document")
    return (
      docs[0] || {
        id: d.path.split("/").at(-1),
        ref,
        exists: () => false,
        data: () => undefined,
        metadata: { fromCache, hasPendingWrites: false },
      }
    );
  return {
    docs,
    size: docs.length,
    empty: !docs.length,
    metadata: { fromCache, hasPendingWrites: false },
    forEach: (fn: any) => docs.forEach(fn),
    docChanges: () =>
      changes.length
        ? changes.map((c) => ({
            ...c,
            doc: docs.find((x: any) => x.id === c.id) || {
              id: c.id,
              data: () => c.data,
              ref: sdk.doc(ref.firestore, `${d.path}/${c.id}`),
            },
          }))
        : docs.map((doc: any, i: number) => ({
            type: "added",
            doc,
            oldIndex: -1,
            newIndex: i,
          })),
  };
}
async function read(ref: any) {
  const result = await dataRequest("/api/data/read", describe(ref));
  cache.set(key(ref), result.docs);
  return clientSnapshot(ref, result.docs);
}
export const getDoc = ((ref: any) =>
  usesDataApi()
    ? read(ref)
    : native(ref)
      ? ref.get().then(wrap)
      : sdk.getDoc(ref).catch((err) => rethrowFirestoreError(err, OperationType.GET, ref))) as typeof sdk.getDoc;
export const getDocFromServer = ((ref: any) =>
  usesDataApi()
    ? read(ref)
    : native(ref)
      ? ref.get().then(wrap)
      : sdk.getDocFromServer(ref).catch((err) => rethrowFirestoreError(err, OperationType.GET, ref))) as typeof sdk.getDocFromServer;
export const getDocs = ((ref: any) =>
  usesDataApi()
    ? read(ref)
    : native(ref)
      ? ref.get().then(wrap)
      : sdk.getDocs(ref).catch((err) => rethrowFirestoreError(err, OperationType.LIST, ref))) as typeof sdk.getDocs;
export const getDocsFromServer = ((ref: any) =>
  usesDataApi()
    ? read(ref)
    : native(ref)
      ? ref.get().then(wrap)
      : sdk.getDocsFromServer(ref).catch((err) => rethrowFirestoreError(err, OperationType.LIST, ref))) as typeof sdk.getDocsFromServer;
export const getDocsFromCache = ((ref: any) =>
  usesDataApi()
    ? Promise.resolve(clientSnapshot(ref, cache.get(key(ref)) || [], [], true))
    : sdk.getDocsFromCache(ref)) as typeof sdk.getDocsFromCache;
export const setDoc = ((ref: any, data: any, options?: any) =>
  usesDataApi()
    ? dataRequest("/api/data/write", {
        writes: [{ path: ref.path, data, options, type: "set" }],
      }).then(() => undefined)
    : native(ref)
      ? ref.set(data, options || {})
      : sdk.setDoc(ref, data, options || {}).catch((err) => rethrowFirestoreError(err, OperationType.WRITE, ref))) as typeof sdk.setDoc;
export const updateDoc = ((ref: any, data: any) =>
  usesDataApi()
    ? dataRequest("/api/data/write", {
        writes: [{ path: ref.path, data, type: "update" }],
      }).then(() => undefined)
    : native(ref)
      ? ref.update(data)
      : sdk.updateDoc(ref, data).catch((err) => rethrowFirestoreError(err, OperationType.UPDATE, ref))) as typeof sdk.updateDoc;
export const deleteDoc = ((ref: any) =>
  usesDataApi()
    ? dataRequest("/api/data/write", {
        writes: [{ path: ref.path, type: "delete" }],
      }).then(() => undefined)
    : native(ref)
      ? ref.delete()
      : sdk.deleteDoc(ref).catch((err) => rethrowFirestoreError(err, OperationType.DELETE, ref))) as typeof sdk.deleteDoc;
export const writeBatch = ((db: any) => {
  if (!usesDataApi()) {
    if (native(db)) return db.batch();
    const realBatch = sdk.writeBatch(db);
    const touchedPaths: string[] = [];
    const wrapped = {
      set: (ref: any, data: any, options?: any) => {
        const p = refPath(ref);
        if (p) touchedPaths.push(p);
        realBatch.set(ref, data, options || {});
        return wrapped;
      },
      update: (ref: any, data: any) => {
        const p = refPath(ref);
        if (p) touchedPaths.push(p);
        realBatch.update(ref, data);
        return wrapped;
      },
      delete: (ref: any) => {
        const p = refPath(ref);
        if (p) touchedPaths.push(p);
        realBatch.delete(ref);
        return wrapped;
      },
      commit: () =>
        realBatch.commit().catch((err) => {
          if (isBrowserRuntime() && isPermissionDeniedError(err)) {
            handleFirestoreError(err, OperationType.WRITE, touchedPaths[0] || null);
          }
          throw err;
        }),
    };
    return wrapped;
  }
  const writes: any[] = [];
  const batch = {
    set: (ref: any, data: any, options?: any) => {
      writes.push({ path: ref.path, data, options, type: "set" });
      return batch;
    },
    update: (ref: any, data: any) => {
      writes.push({ path: ref.path, data, type: "update" });
      return batch;
    },
    delete: (ref: any) => {
      writes.push({ path: ref.path, type: "delete" });
      return batch;
    },
    commit: () =>
      dataRequest("/api/data/write", { writes }).then(() => undefined),
  };
  return batch;
}) as typeof sdk.writeBatch;
export const runTransaction = ((db: any, update: any, options?: any) => {
  if (usesDataApi())
    throw new Error(
      "La transacción debe ejecutarse mediante la operación autorizada del servidor.",
    );
  if (!native(db)) {
    return sdk.runTransaction(db, update, options).catch((err) => {
      if (isBrowserRuntime() && isPermissionDeniedError(err)) {
        handleFirestoreError(err, OperationType.WRITE, null);
      }
      throw err;
    });
  }
  return db.runTransaction(
    (tx: any) =>
      update({
        get: (ref: any) => tx.get(ref).then(wrap),
        set: (ref: any, data: any, opts?: any) => tx.set(ref, data, opts || {}),
        delete: (ref: any) => tx.delete(ref),
        update: (ref: any, data: any) => tx.update(ref, data),
        __native: tx,
      }),
    options,
  );
}) as typeof sdk.runTransaction;
export const onSnapshot = ((ref: any, ...args: any[]) => {
  const next = typeof args[0] === "function" ? args[0] : args[1],
    error = typeof args[0] === "function" ? args[1] : args[2];
  if (!usesDataApi()) {
    if (native(ref)) {
      return ref.onSnapshot((s: any) => next(wrap(s)), error);
    }
    const wrappedError = (err: any) => {
      if (isBrowserRuntime() && isPermissionDeniedError(err)) {
        try {
          handleFirestoreError(
            err,
            ref?.type === 'document' ? OperationType.GET : OperationType.LIST,
            refPath(ref),
          );
        } catch (structured) {
          error?.(structured);
          return;
        }
      }
      error?.(err);
    };
    if (typeof args[0] === 'function') {
      return (sdk.onSnapshot as any)(ref, next, wrappedError);
    }
    return (sdk.onSnapshot as any)(ref, args[0], next, wrappedError);
  }
  let records: any[] = [];
  return getDataViewPoller().subscribe({ ...describe(ref), light: ref.type !== "document" && describe(ref).path === "reservas", delta: true }, message => {
          if (message.docs) {
            const previous = records;
            records = message.docs;
            const currentIds = new Set(records.map((r) => r.id));
            const previousById = new Map(
              previous.map((r, i) => [r.id, { ...r, index: i }]),
            );
            const changes = previous
              .filter((r) => !currentIds.has(r.id))
              .map((r) => ({
                type: "removed",
                id: r.id,
                data: r.data,
                oldIndex: previousById.get(r.id)!.index,
                newIndex: -1,
              }));
            records.forEach((r, i) => {
              const old = previousById.get(r.id);
              if (
                !old ||
                old.index !== i ||
                (old.data !== r.data && JSON.stringify(old.data) !== JSON.stringify(r.data))
              )
                changes.push({
                  type: old ? "modified" : "added",
                  id: r.id,
                  data: r.data,
                  oldIndex: old?.index ?? -1,
                  newIndex: i,
                });
            });
            cache.set(key(ref), [...records]);
            next(clientSnapshot(ref, records, changes));
          }
  }, failure => error?.(failure));
}) as typeof sdk.onSnapshot;

let dataViewPoller: DataViewPoller | undefined;
export function retryDataViews(path = 'reservas') {
  return dataViewPoller?.forceRetry(path) ?? false;
}
function getDataViewPoller() {
  if (dataViewPoller) return dataViewPoller;
  const poller = new DataViewPoller((queries, signal) => dataRequest('/api/data/listen-batch', { queries }, signal),
    sessionToken, () => document.visibilityState === 'visible');
  dataViewPoller = poller;
  const channel =
    typeof BroadcastChannel !== "undefined"
      ? new BroadcastChannel("espacios-data-v1")
      : undefined;
  const changed = (e: Event) => {
    if (e instanceof StorageEvent && e.key !== "espacios_auth_token_v2") return;
    cache.clear();
    optimisticOverlay.clearAll();
    poller.refresh(true);
  };
  const focus = () => {
    if (document.visibilityState === "visible") poller.refresh();
  };
  const online = () => {
    if (document.visibilityState === "visible") poller.forceRetry();
  };
  const reservationProgress = (e: Event) => {
    const detail = (e as CustomEvent)?.detail;
    if (detail) poller.applyReservationProgress(detail);
  };
  const mutation = () => poller.refresh(false, true);
  channel?.addEventListener("message", mutation);
  window.addEventListener("auth-session-changed", changed);
  window.addEventListener("storage", changed);
  window.addEventListener("data-changed", mutation);
  window.addEventListener("reservation-write-progress", reservationProgress);
  window.addEventListener("focus", focus);
  window.addEventListener("online", online);
  document.addEventListener("visibilitychange", focus);
  return poller;
}
