import type { AuditChangeLogEntry } from "../types";
import {
  usesDataApi,
  reservationRequest,
  doc,
  getDoc,
  DataApiError,
  runTransaction,
  type DocumentSnapshot,
  type Firestore,
} from "../firebase/gateway";
import type { Reservation } from "../types";
import {
  getConstituentSpaces,
  getTimeIntervalsForReservation,
  isReservationActiveForAvailability,
  isDateExemptFromConflicts,
  isTimeOverlapping,
  findReservationConflicts,
} from "../utils/conflictDetector";
import {
  isChileanHoliday,
  verifyHolidayOverrideKey,
} from "../utils/holidayUtils";
import { validateReservationWithZod } from "../schemas/reservationSchema";
import { normalizeReservationInput } from "../utils/dataNormalization";
import {
  canReplaceOccurrence,
  isValidReplacementSlot,
  sameReplacementSlot,
} from "../utils/reservationReplacement";
import {
  readPendingOperations,
  updateOperationJournal,
  type PendingOperation,
  type AuditRestoreContext,
} from "./reservationOperationJournal";
export {
  getPendingOperations,
  readPendingOperations,
} from "./reservationOperationJournal";
export type { PendingOperation } from "./reservationOperationJournal";

let lastAuditReceipt: AuditChangeLogEntry | null = null;
export const getLastReservationAuditEntry = () => lastAuditReceipt;
export interface WriteResult {
  operationId: string;
  confirmedIds: string[];
  deletedIds: string[];
  pendingIds: string[];
  reservations: Reservation[];
}
export interface WriteOptions {
  /** Transient only: sent to the trusted API and never copied into the retry journal. */
  holidayAuthorizationKeys?: Record<string, string>;
  activateSpaceIds?: string[];
  distributionDate?: string;
  requireAtomic?: boolean;
  allowAtomicCreatesWithDeletes?: boolean;
  expectedVersions?: Record<string, number>;
  intent?: "create" | "update";
  actor?: string;
  operationId?: string;
  deletedIds?: string[];
  allowConflictOverride?: boolean;
  allowBirthdayLimitOverride?: boolean;
  onProgress?: (result: WriteResult) => void;
  auditRestore?: AuditRestoreContext;
  serverHooks?: {
    /** Authorization already checked by the API for this exact row and date. */
    authorizedHolidayDates?: ReadonlyMap<string, string>;
    before: (
      tx: any,
      chunk: string[],
      current: Map<string, Reservation>,
      saved: Reservation[],
    ) => Promise<(() => void) | Reservation[]>;
  };
}
export class ReservationWriteError extends Error {
  constructor(
    message: string,
    public result: WriteResult,
    public cause?: unknown,
    public discardPending = false,
  ) {
    super(message);
  }
}
export class ReservationVersionError extends Error {
  constructor(public current: Reservation) {
    super(
      "La reserva cambió por otro usuario. Recarga la versión actual antes de guardar; tus datos se conservaron.",
    );
  }
}
/** Deterministic validation before the first transaction: safe to discard the
 * retry payload, unlike a transport failure after an uncertain acknowledgement. */
class ReservationInputError extends Error {
  readonly status = 400;
}
class ReplacementValidationError extends Error { }
export type SlotBooking = {
  id: string;
  startMin: number;
  endMin: number;
  horaInicio: string;
  horaFin: string;
  responsable: string;
  estado: string;
  exempt: boolean;
};
export type ScheduleSlot = {
  fecha: string;
  espacio: string;
  bookings: SlotBooking[];
};
// Booking order and Firestore's map key order have no availability meaning.
// Compare only the stored index payload, excluding its update timestamp.
function slotContent(slot: ScheduleSlot): string {
  const bookings = slot.bookings.map(booking => Object.fromEntries(
    Object.entries(booking).sort(([a], [b]) => a.localeCompare(b)),
  ));
  return JSON.stringify([slot.fecha, slot.espacio,
  bookings.map(booking => JSON.stringify(booking)).sort()]);
}

const IGNORED_RESERVATION_COMPARISON_KEYS = new Set([
  "updatedAt",
  "createdAt",
  "fechaEdicion",
  "editadoPor",
  "createdBy",
  "version",
  "lastOperationId",
]);

function canonicalizeForComparison(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForComparison);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonicalizeForComparison(v)]),
    );
  }
  return value;
}

const OPTIONAL_EMPTY_STRING_KEYS = new Set([
  "telefonoContacto",
  "emailContacto",
  "tipoPrestamo",
  "unidadMunicipal",
  "comentarios",
  "rut",
  "domicilio",
  "claveAutorizacion",
  "claveAutorizacionFeriado",
  "autorizadoPor",
  "diasSemana",
  "tipoRecurrencia",
  "motivoReemplazo",
  "googleEventId",
  "informeSemanal",
  "actoAutorizaUso",
  "normativaUsoAplicable",
  "fundamentoGratuidad",
  "delegacionFacultades",
]);

const OPTIONAL_BOOLEAN_KEYS = new Set([
  "terminaDiaSiguiente",
  "requiereCartaCompromiso",
  "descargarCartaAlCrear",
  "cartaCompromisoDescargada",
  "horarioExtendidoAutorizado",
]);

export function reservationContent(
  r: Reservation,
  cleanFn: (r: Reservation) => Record<string, any> = (item) =>
    JSON.parse(JSON.stringify(item)),
): string {
  const canonicalSeriesId = (r.serieRecurrente || r.recurrenteId || "").trim() || undefined;
  const equip = (r.equipamientoSolicitado || [])
    .map((item) => ({
      equipmentId: (item.equipmentId || "").trim(),
      equipmentName: (item.equipmentName || "").trim(),
      quantity: Number(item.quantity),
      ...(item.notes?.trim() ? { notes: item.notes.trim() } : {}),
    }))
    .filter((item) => item.quantity > 0)
    .sort((a, b) => (a.equipmentId || a.equipmentName).localeCompare(b.equipmentId || b.equipmentName));
  const rawEstado = (r.estado || "activa").trim();
  const normalized: Reservation = {
    ...r,
    id: r.id?.trim(),
    fecha: r.fecha?.trim().split("T")[0],
    horaInicio: r.horaInicio?.trim(),
    horaFin: r.horaFin?.trim(),
    espacio: r.espacio ? getConstituentSpaces(r.espacio).join(" / ") : r.espacio,
    equipamientoSolicitado: equip.length ? equip : undefined,
    responsable: r.responsable?.trim(),
    descripcion: r.descripcion?.trim(),
    tipoActividad: r.tipoActividad?.trim(),
    actividadRecurrente: (r.actividadRecurrente || "No").trim(),
    importante: (r.importante || "No").trim(),
    realizada: (r.realizada || "No").trim(),
    estado: rawEstado === "confirmada" ? "activa" : rawEstado,
    serieRecurrente: canonicalSeriesId,
    recurrenteId: canonicalSeriesId,
    terminaDiaSiguiente: Boolean(r.terminaDiaSiguiente),
  };
  const cleaned = cleanFn(normalized);
  const filtered: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(cleaned)) {
    if (IGNORED_RESERVATION_COMPARISON_KEYS.has(key) || val === undefined || val === null)
      continue;
    if (OPTIONAL_EMPTY_STRING_KEYS.has(key)) {
      const str = typeof val === "string" ? val.trim() : String(val);
      if (!str) continue;
      filtered[key] = str;
      continue;
    }
    if (OPTIONAL_BOOLEAN_KEYS.has(key)) {
      if (!val) continue;
      filtered[key] = true;
      continue;
    }
    if (key === "equipamientoSolicitado" && Array.isArray(val) && val.length === 0) {
      continue;
    }
    if (key === "cartaCompromisoAdjunta" && val && typeof val === "object" && !Array.isArray(val)) {
      const { storedExternally: _ignored, ...rest } = val as Record<string, unknown>;
      filtered[key] = rest;
      continue;
    }
    filtered[key] = val;
  }
  return JSON.stringify(canonicalizeForComparison(filtered));
}

/** Heavy signed letters (> 16 KB base64) are stored in a subcollection doc so list reads stay small. */
export const EXTERNAL_ATTACHMENT_THRESHOLD = 16_384;

/** Resolve lightweight attachment metadata against the transaction's current row. */
export function resolveReservationAttachment(next: Reservation, existing?: Reservation) {
  const attachment = next.cartaCompromisoAdjunta;
  if (!attachment || attachment.dataUrl) return attachment;
  const stored = existing?.cartaCompromisoAdjunta;
  const hasStoredPayload = Boolean(stored?.dataUrl || stored?.storedExternally);
  if (!hasStoredPayload || stored?.name !== attachment.name || stored?.uploadedAt !== attachment.uploadedAt
    || (existing?.version || 0) !== (next.version || 0)) {
    throw new ReservationInputError('La carta adjunta cambió o no está disponible. Consulta la reserva y vuelve a adjuntar el archivo.');
  }
  if (stored?.storedExternally && !stored.dataUrl) {
    return { ...attachment, dataUrl: '', storedExternally: true };
  }
  return { ...attachment, dataUrl: stored!.dataUrl };
}

export function hasReservationMaterialChange(
  existing: Reservation | undefined,
  next: Reservation,
  cleanFn?: (r: Reservation) => Record<string, any>,
): boolean {
  if (!existing) return true;
  return (
    reservationContent(existing, cleanFn) !== reservationContent(next, cleanFn)
  );
}

export function hasReservationOccupancyChange(
  existing: Reservation | undefined,
  next: Reservation,
): boolean {
  if (!existing) return true;
  const wasActive = isReservationActiveForAvailability(existing, new Set());
  const isActive = isReservationActiveForAvailability(next, new Set());
  if (wasActive !== isActive) return true;
  if (!wasActive && !isActive) return false;
  return (
    existing.fecha?.trim().split("T")[0] !== next.fecha?.trim().split("T")[0] ||
    existing.horaInicio?.trim() !== next.horaInicio?.trim() ||
    existing.horaFin?.trim() !== next.horaFin?.trim() ||
    Boolean(existing.terminaDiaSiguiente) !== Boolean(next.terminaDiaSiguiente) ||
    getConstituentSpaces(existing.espacio).sort().join("|") !==
    getConstituentSpaces(next.espacio).sort().join("|")
  );
}
export function reservationSlots(r: Reservation): Map<string, ScheduleSlot> {
  const slots = new Map<string, ScheduleSlot>();
  if (!isReservationActiveForAvailability(r, new Set())) return slots;
  for (const interval of getTimeIntervalsForReservation(r)) {
    for (const space of new Set(getConstituentSpaces(r.espacio))) {
      const key = `${interval.date}_${encodeURIComponent(space)}`;
      slots.set(key, {
        fecha: interval.date,
        espacio: space,
        bookings: [
          {
            id: r.id,
            startMin: interval.startMin,
            endMin: interval.endMin,
            horaInicio: r.horaInicio,
            horaFin: r.horaFin,
            responsable: r.responsable,
            estado: r.estado || "activa",
            exempt: isDateExemptFromConflicts(r.fecha),
          },
        ],
      });
    }
  }
  return slots;
}
export function prepareReservation(r: Reservation): Reservation {
  return prepareWriteRow(r);
}

function prepareWriteRow(r: Reservation, authorizedHolidayDate?: string): Reservation {
  const preNormalized = normalizeReservationInput(r);
  const normalized = {
    ...preNormalized,
    id: preNormalized.id?.trim(),
    fecha: preNormalized.fecha?.trim().split("T")[0],
    horaInicio: preNormalized.horaInicio?.trim(),
    horaFin: preNormalized.horaFin?.trim(),
    espacio: getConstituentSpaces(preNormalized.espacio).join(" / "),
    ...(preNormalized.equipamientoSolicitado
      ? { equipamientoSolicitado: preNormalized.equipamientoSolicitado.map(item => ({ ...item, quantity: Number(item.quantity) })) }
      : {}),
    responsable: preNormalized.responsable?.trim(),
    descripcion: preNormalized.descripcion?.trim(),
    tipoActividad: preNormalized.tipoActividad?.trim(),
    terminaDiaSiguiente: Boolean(preNormalized.terminaDiaSiguiente),
  };
  const check = validateReservationWithZod(normalized);
  if (!check.success) throw new Error(check.firstError);
  if (
    !r.restoredStateVersion &&
    isReservationActiveForAvailability(normalized, new Set()) &&
    isChileanHoliday(normalized.fecha) &&
    authorizedHolidayDate !== normalized.fecha &&
    !verifyHolidayOverrideKey(
      normalized.claveAutorizacionFeriado || normalized.claveAutorizacion || "",
    )
  ) {
    throw new Error(
      `La fecha ${normalized.fecha} es feriado y requiere autorización CCD.`,
    );
  }
  // Never persist plaintext authorization keys into Firestore documents
  // Keep a non-secret authorization marker; the API independently verifies the transient key.
  if (isChileanHoliday(normalized.fecha) && isReservationActiveForAvailability(normalized, new Set()))
    (normalized as any).feriadoAutorizado = true;
  delete normalized.claveAutorizacionFeriado;
  delete normalized.claveAutorizacion;
  return normalized;
}

function allSlotKeys(r?: Reservation, legacy = false): string[] {
  if (!r) return [];
  // Include the legacy compound key when removing stale entries.
  return [
    ...reservationSlots(legacy ? { ...r, estado: "activa" } : r).keys(),
    ...(legacy ? [`${r.fecha}_${encodeURIComponent(r.espacio)}`] : []),
  ];
}

// Connected reservations are kept together, so a swap never leaves overlapping
// confirmed bookings while the rest of a large operation is still pending.
export function planWriteChunks(
  items: Reservation[],
  previous: Map<string, Reservation>,
  deletedIds: string[],
  overhead = 0,
): string[][] {
  const incoming = new Map(items.map((r) => [r.id, r]));
  const ids = [...new Set([...incoming.keys(), ...deletedIds])];
  const parent = new Map(ids.map((id) => [id, id]));
  const root = (id: string): string => {
    let p = parent.get(id)!;
    while (p !== parent.get(p)) p = parent.get(p)!;
    parent.set(id, p);
    return p;
  };
  const slotOwner = new Map<string, string>();
  const keysById = new Map<string, Set<string>>();
  for (const id of ids) {
    const prevRow = previous.get(id);
    const nextRow = incoming.get(id);
    const equipKeys = (row?: Reservation) =>
      row?.fecha && Array.isArray(row.equipamientoSolicitado)
        ? row.equipamientoSolicitado
          .filter(item => Number(item.quantity) > 0)
          .map(item => `equip_${row.fecha}_${item.equipmentId}`)
        : [];
    const attachmentKey =
      (nextRow?.cartaCompromisoAdjunta?.dataUrl?.length || 0) > EXTERNAL_ATTACHMENT_THRESHOLD ||
      prevRow?.cartaCompromisoAdjunta?.storedExternally
        ? [`attachment_${id}`]
        : [];
    const keys = new Set([
      ...allSlotKeys(prevRow, true),
      ...allSlotKeys(nextRow),
      ...equipKeys(prevRow),
      ...equipKeys(nextRow),
      ...attachmentKey,
    ]);
    keysById.set(id, keys);
    for (const key of keys) {
      if (key.startsWith('equip_') || key.startsWith('attachment_')) continue;
      const owner = slotOwner.get(key);
      if (owner) parent.set(root(id), root(owner));
      else slotOwner.set(key, id);
    }
  }
  for (const r of items) {
    for (const linked of [r.reemplazaReservaId, r.reemplazadaPorReservaId]) {
      if (linked && parent.has(linked)) parent.set(root(r.id), root(linked));
    }
  }
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const key = root(id);
    groups.set(key, [...(groups.get(key) || []), id]);
  }
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let slotKeys = new Set<string>();
  let chunkBytes = 0;
  for (const group of groups.values()) {
    const keys = new Set(group.flatMap((id) => [...keysById.get(id)!]));
    const bytes = group.reduce(
      (total, id) =>
        total +
        new TextEncoder().encode(JSON.stringify(incoming.get(id) || {}))
          .byteLength,
      0,
    );
    if (group.length + keys.size > 450 - overhead)
      throw new Error(
        "Este grupo comparte espacios y excede el límite de guardado atómico. Divide la operación antes de guardar.",
      );
    if (bytes > 8_000_000)
      throw new Error(
        "Los adjuntos de este grupo exceden el tamaño de una transacción. Reduce los adjuntos antes de guardar.",
      );
    const combined = new Set([...slotKeys, ...keys]);
    if (
      chunk.length + group.length + combined.size > 450 - overhead ||
      chunkBytes + bytes > 2_000_000
    ) {
      chunks.push(chunk);
      chunk = [];
      slotKeys = new Set();
      chunkBytes = 0;
    }
    chunkBytes += bytes;
    chunk.push(...group);
    keys.forEach((k) => slotKeys.add(k));
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

export async function writeReservations(
  db: Firestore,
  input: readonly Reservation[],
  clean: (r: Reservation) => object,
  options: WriteOptions = {},
): Promise<WriteResult> {
  if (options.auditRestore && !options.requireAtomic)
    throw new ReservationInputError("La restauración requiere una transacción atómica.");
  if (options.activateSpaceIds?.length && !usesDataApi() && !options.serverHooks)
    throw new ReservationInputError('La activación de espacios debe confirmarse mediante el servidor.');
  const items = input.map((r) => {
    try {
      return prepareWriteRow(r, options.serverHooks?.authorizedHolidayDates?.get(r.id));
    } catch (error: any) {
      throw new ReservationInputError(
        `Reserva ${r.id} (${r.fecha}): ${error?.message || "Datos inválidos"}`,
      );
    }
  });
  for (const r of items)
    if (new TextEncoder().encode(JSON.stringify(clean(r))).byteLength > 900_000)
      throw new ReservationInputError(
        `El adjunto de la reserva ${r.id} es demasiado grande para guardar.`,
      );
  if (new Set(items.map((r) => r.id)).size !== items.length)
    throw new ReservationInputError("La operación contiene IDs de reserva duplicados.");
  const deletedIds = [...new Set(options.deletedIds || [])].filter(
    (id) => !items.some((r) => r.id === id),
  );
  const fingerprint = (rows: readonly Reservation[]) =>
    JSON.stringify(rows.map(({ createdAt, updatedAt, ...r }) => r));
  const journalUpdate = options.serverHooks
    ? async () => { }
    : updateOperationJournal;
  const pendingOperations = options.serverHooks
    ? []
    : await readPendingOperations();
  const pending =
    !options.operationId &&
    pendingOperations.find(
      (o) =>
        o.actor === options.actor &&
        fingerprint(o.reservations) === fingerprint(items) &&
        JSON.stringify(o.deletedIds) === JSON.stringify(deletedIds),
    );
  const operationId =
    options.operationId || (pending && pending.id) || crypto.randomUUID();
  const ids = [...items.map((r) => r.id), ...deletedIds];
  const result: WriteResult = {
    operationId,
    confirmedIds: [],
    deletedIds: [],
    pendingIds: [...ids],
    reservations: [],
  };
  if (!ids.length) return result;
  if (
    !options.allowConflictOverride &&
    findReservationConflicts(items, [], { allowCandidateSelfConflicts: false })
      .length
  )
    throw new ReservationInputError("Conflicto entre las reservas de la operación.");
  const previous = new Map<string, Reservation>();
  if (usesDataApi()) {
    const operation: PendingOperation = {
      id: operationId,
      actor: options.actor,
      reservations: items,
      deletedIds,
      confirmedIds: [],
      allowConflictOverride: !!options.allowConflictOverride,
      allowBirthdayLimitOverride: !!options.allowBirthdayLimitOverride,
      intent: options.intent,
      requireAtomic: options.requireAtomic,
      expectedVersions: options.expectedVersions,
      auditRestore: options.auditRestore,
      distributionDate: options.distributionDate,
      activateSpaceIds: options.activateSpaceIds,
    };
    const original =
      pendingOperations.find((o) => o.id === operationId) || operation;
    await journalUpdate(original);
    try {
      const response = await reservationRequest(
        {
          reservations: original.reservations,
          options: {
            operationId,
            deletedIds: original.deletedIds,
            expectedVersions: original.expectedVersions,
            intent: original.intent,
            allowConflictOverride: original.allowConflictOverride,
            allowBirthdayLimitOverride: original.allowBirthdayLimitOverride,
            requireAtomic: original.requireAtomic,
            restoreLogId: original.auditRestore?.logId,
            distributionDate: original.distributionDate,
            activateSpaceIds: original.activateSpaceIds,
            holidayAuthorizationKeys: Object.fromEntries(input.flatMap(row => {
              const key = row.claveAutorizacionFeriado || row.claveAutorizacion;
              return key ? [[row.id, key]] : [];
            })),
          },
        },
        async (progress) => {
          Object.assign(result, progress);
          original.confirmedIds = [
            ...new Set([...original.confirmedIds, ...progress.confirmedIds]),
          ];
          await journalUpdate(original, progress.pendingIds.length === 0);
          options.onProgress?.(progress);
        },
      );
      const confirmed = response.result as WriteResult;
      lastAuditReceipt = response.auditEntry || null;
      original.confirmedIds = [
        ...new Set([...original.confirmedIds, ...confirmed.confirmedIds]),
      ];
      await journalUpdate(original, confirmed.pendingIds.length === 0 ||
        (response.discardPending === true && original.confirmedIds.length === 0));
      options.onProgress?.(confirmed);
      if (response.error)
        throw new ReservationWriteError(response.error, confirmed, undefined, response.discardPending === true);
      return confirmed;
    } catch (error) {
      if (error instanceof ReservationWriteError) throw error;
      if (error instanceof DataApiError && !original.confirmedIds.length && [400, 401, 403, 404, 409, 413].includes(error.status)) {
        await journalUpdate(original, true);
        throw new ReservationWriteError(error.message, result, error, true);
      }
      throw new ReservationWriteError((error as Error).message, result, error);
    }
  }
  // Bounded preflight reads; the transaction rechecks every document revision.
  if (options.intent === "create") {
    if (deletedIds.length || items.some((r) => r.version))
      throw new Error("La creación solo puede incluir reservas nuevas.");
  } else if (ids.length > 35) {
    for (let i = 0; i < ids.length; i += 20) {
      const snapshots = await Promise.all(
        ids.slice(i, i + 20).map((id) => getDoc(doc(db, "reservas", id))),
      );
      snapshots.forEach((s) => {
        if (s.exists()) previous.set(s.id, { ...s.data(), id: s.id } as Reservation);
      });
    }
  }
  let chunks: string[][];
  try {
    const sizedItems = items.map(row => previous.has(row.id)
      ? { ...row, cartaCompromisoAdjunta: resolveReservationAttachment(row, previous.get(row.id)) } : row);
    chunks = planWriteChunks(sizedItems, previous, deletedIds, options.serverHooks ? 32 : options.auditRestore ? 2 : 0);
  } catch (error) { throw new ReservationInputError((error as Error).message); }
  if (options.requireAtomic && chunks.length > 1)
    throw new ReservationInputError(
      "La serie excede el límite de un movimiento atómico. Usa un alcance más pequeño. No se modificó ninguna reserva.",
    );
  const tracked = pendingOperations.find((o) => o.id === operationId);
  const operation: PendingOperation = {
    id: operationId,
    actor: options.actor,
    reservations: tracked?.reservations || items,
    deletedIds: tracked?.deletedIds || deletedIds,
    confirmedIds: tracked?.confirmedIds || [],
    allowConflictOverride: Boolean(options.allowConflictOverride),
    allowBirthdayLimitOverride: Boolean(options.allowBirthdayLimitOverride),
    intent: options.intent,
    ...(options.requireAtomic ? { requireAtomic: true } : {}),
    ...(options.expectedVersions
      ? { expectedVersions: options.expectedVersions }
      : {}),
    ...(options.auditRestore ? { auditRestore: options.auditRestore } : {}),
    ...(options.distributionDate ? { distributionDate: options.distributionDate } : {}),
    ...(options.activateSpaceIds?.length ? { activateSpaceIds: options.activateSpaceIds } : {}),
  };
  await journalUpdate(operation);
  const byId = new Map(items.map((r) => [r.id, r]));
  try {
    for (const chunk of chunks) {
      let guardsSlotWrite = false;
      const commitChunk = () => runTransaction(db, async (tx) => {
        guardsSlotWrite = false;
        // Share reads only inside this transaction attempt. Every retry gets a
        // fresh map, and unrelated server requests retain strong read semantics.
        const reservationReads = new Map<string, Promise<DocumentSnapshot>>();
        const readReservation = (id: string) => {
          if (!reservationReads.has(id)) reservationReads.set(id, tx.get(doc(db, 'reservas', id)));
          return reservationReads.get(id)!;
        };
        const restoration = options.auditRestore;
        const auditRef = restoration
          ? doc(db, "audit_logs", restoration.logId)
          : undefined;
        if (auditRef) {
          const audit = await tx.get(auditRef);
          if (!audit.exists())
            throw new Error(
              "No se encontró el respaldo del cambio en el servidor.",
            );
          if (audit.data().isReverted) {
            if (audit.data().restoreOperationId !== operationId)
              throw new Error("Este cambio ya fue restaurado en otra sesión.");
            const acknowledged = await Promise.all(
              chunk.map(readReservation),
            );
            return acknowledged
              .filter((s) => s.exists())
              .map((s) => ({ ...s.data(), id: s.id }) as Reservation);
          }
        }
        const guards = Object.entries(options.expectedVersions || {}).filter(
          ([id]) => !operation.confirmedIds.includes(id),
        );
        const [snapshots, guardSnapshots] = await Promise.all([
          Promise.all(chunk.map(readReservation)),
          Promise.all(
            guards
              .filter(([id]) => !chunk.includes(id))
              .map(([id]) => readReservation(id)),
          ),
        ]);
        const current = new Map<string, Reservation>();
        snapshots.forEach((s) => {
          if (s.exists()) current.set(s.id, { ...s.data(), id: s.id } as Reservation);
        });
        const guarded = new Map(current);
        guardSnapshots.forEach((s) => {
          if (s.exists())
            guarded.set(s.id, { ...s.data(), id: s.id } as Reservation);
        });
        const survivingIds = chunk.filter((id) => byId.has(id));
        const isUnchangedExisting = (id: string) => {
          const existing = current.get(id);
          const next = byId.get(id);
          return Boolean(
            existing &&
            next &&
            !options.auditRestore &&
            existing.restoredStateVersion === undefined &&
            (existing.version || 0) === (next.version || 0) &&
            !hasReservationMaterialChange(existing, next, clean),
          );
        };
        const acknowledgedChunk =
          survivingIds.length > 0 &&
          survivingIds.some(
            (id) => (current.get(id) as any)?.lastOperationId === operationId,
          ) &&
          survivingIds.every(
            (id) =>
              (current.get(id) as any)?.lastOperationId === operationId ||
              isUnchangedExisting(id),
          );
        for (const [id, version] of guards) {
          const row = guarded.get(id);
          if ((row as any)?.lastOperationId === operationId) continue;
          if (!row && version === -1) continue;
          if (
            !row &&
            chunk.includes(id) &&
            deletedIds.includes(id) &&
            acknowledgedChunk
          )
            continue;
          if (!row)
            throw new Error(
              "La reserva fue eliminada por otro usuario. No se volverá a crear.",
            );
          if ((row.version || 0) !== version)
            throw new ReservationVersionError(row);
        }
        const linkedIds = [
          ...new Set(
            [...current.values(), ...byId.values()]
              .flatMap((r) => [
                r.reemplazadaPorReservaId,
                ...(restoration ? [r.reemplazaReservaId] : []),
              ])
              .filter((id): id is string => Boolean(id && !chunk.includes(id))),
          ),
        ];
        const linkedSnapshots = await Promise.all(
          linkedIds.map(readReservation),
        );
        const linkedCurrent = new Map<string, Reservation>();
        linkedSnapshots.forEach((s) => {
          if (s.exists()) linkedCurrent.set(s.id, s.data() as Reservation);
        });
        // A newly linked replacement and its cancellation must be confirmed together.
        for (const id of chunk) {
          const next = byId.get(id);
          const existing = current.get(id);
          if (!next || (existing as any)?.lastOperationId === operationId)
            continue;
          const undoReplacement = Boolean(
            restoration &&
            existing?.reemplazadaPorReservaId &&
            deletedIds.includes(existing.reemplazadaPorReservaId) &&
            !next.reemplazadaPorReservaId &&
            current.get(existing.reemplazadaPorReservaId)
              ?.reemplazaReservaId === id,
          );
          const linkedSource = next.reemplazaReservaId
            ? byId.get(next.reemplazaReservaId) ||
            current.get(next.reemplazaReservaId) ||
            linkedCurrent.get(next.reemplazaReservaId)
            : undefined;
          const linkedReplacement = next.reemplazadaPorReservaId
            ? byId.get(next.reemplazadaPorReservaId) ||
            current.get(next.reemplazadaPorReservaId) ||
            linkedCurrent.get(next.reemplazadaPorReservaId)
            : undefined;
          const recoverReplacement = Boolean(
            restoration &&
            !existing &&
            linkedSource?.estado === "cancelada" &&
            linkedSource.reemplazadaPorReservaId === id &&
            isValidReplacementSlot(linkedSource, next) &&
            next.motivoReemplazo?.trim() &&
            linkedSource.motivoReemplazo === next.motivoReemplazo,
          );
          const recoverSource = Boolean(
            restoration &&
            !existing &&
            next.estado === "cancelada" &&
            linkedReplacement?.reemplazaReservaId === id &&
            isValidReplacementSlot(next, linkedReplacement) &&
            next.motivoReemplazo?.trim() &&
            linkedReplacement.motivoReemplazo === next.motivoReemplazo,
          );
          if (
            !undoReplacement &&
            ((existing?.reemplazadaPorReservaId &&
              next.reemplazadaPorReservaId !==
              existing.reemplazadaPorReservaId) ||
              (existing?.reemplazaReservaId &&
                next.reemplazaReservaId !== existing.reemplazaReservaId))
          ) {
            throw new ReplacementValidationError(
              "No se puede quitar el vínculo de un reemplazo existente.",
            );
          }
          if (next.reemplazaReservaId && !existing && !recoverReplacement) {
            const original = current.get(next.reemplazaReservaId);
            const suspended = byId.get(next.reemplazaReservaId);
            if (
              !original ||
              !canReplaceOccurrence(original) ||
              !suspended ||
              suspended.estado !== "cancelada" ||
              suspended.reemplazadaPorReservaId !== next.id ||
              !isValidReplacementSlot(original, next) ||
              !sameReplacementSlot(original, suspended) ||
              !next.motivoReemplazo?.trim() ||
              next.motivoReemplazo !== suspended.motivoReemplazo ||
              next.actividadRecurrente !== "No" ||
              next.serieRecurrente ||
              next.recurrenteId ||
              next.estado !== "activa" ||
              options.allowConflictOverride
            ) {
              throw new ReplacementValidationError(
                "El reemplazo requiere una sesión activa y el guardado conjunto sin solapamientos.",
              );
            }
          }
          if (
            next.reemplazadaPorReservaId &&
            !existing?.reemplazadaPorReservaId &&
            !recoverSource
          ) {
            const replacement = byId.get(next.reemplazadaPorReservaId);
            if (
              !existing ||
              !replacement ||
              current.has(replacement.id) ||
              replacement.reemplazaReservaId !== next.id
            ) {
              throw new ReplacementValidationError(
                "La suspensión debe guardarse junto con una actividad excepcional nueva.",
              );
            }
          }
          if (
            !undoReplacement &&
            existing?.reemplazadaPorReservaId &&
            isReservationActiveForAvailability(next, new Set())
          ) {
            const linkedId = existing.reemplazadaPorReservaId;
            const replacement =
              byId.get(linkedId) ||
              current.get(linkedId) ||
              linkedCurrent.get(linkedId);
            if (
              replacement &&
              findReservationConflicts([next], [replacement]).length
            ) {
              throw new ReplacementValidationError(
                "No se puede reactivar: el horario sigue ocupado por el reemplazo.",
              );
            }
          }
        }
        const needsSlotSync = (id: string) => {
          const existing = current.get(id);
          const next = byId.get(id);
          if (!existing || !next) return true;
          if (options.auditRestore || (existing as any).lastOperationId === operationId)
            return true;
          if (isUnchangedExisting(id)) return false;
          if (hasReservationOccupancyChange(existing, next)) return true;
          if (getConstituentSpaces(existing.espacio).length > 1) return true;
          return (
            (existing.responsable || "").trim() !== (next.responsable || "").trim() ||
            (existing.estado || "activa") !== (next.estado || "activa")
          );
        };
        const keys = new Set(
          chunk.filter(needsSlotSync).flatMap((id) => [
            ...allSlotKeys(current.get(id), true),
            ...allSlotKeys(byId.get(id)),
          ]),
        );
        if (
          chunk.length + keys.size >
          450 - (options.serverHooks ? 32 : options.auditRestore ? 2 : 0)
        )
          throw new Error(
            "Los datos cambiaron y la operación excede el límite atómico. Reintenta con un grupo más pequeño.",
          );
        const slotSnapshots = await Promise.all(
          [...keys].map((key) => tx.get(doc(db, "schedule_slots", key))),
        );
        const slots = new Map<string, ScheduleSlot>();
        const originalSlots = new Map<string, ScheduleSlot>();
        const slotVersions = new Map<string, unknown>();
        const affected = new Set(chunk);
        slotSnapshots.forEach((s) => {
          const data = s.data();
          if (s.exists()) originalSlots.set(s.id, data as ScheduleSlot);
          if ((s as any).__native?.updateTime) slotVersions.set(s.id, (s as any).__native.updateTime);
          slots.set(s.id, {
            fecha: data?.fecha || s.id.slice(0, 10),
            espacio: data?.espacio || decodeURIComponent(s.id.slice(11)),
            bookings: (data?.bookings || []).filter(
              (b: SlotBooking) =>
                !affected.has(b.id) &&
                isReservationActiveForAvailability(b as any, new Set()),
            ),
          });
        });
        const saved: Reservation[] = [];
        const unchangedIds = new Set<string>();
        for (const id of chunk) {
          const next = byId.get(id);
          const existing = current.get(id);
          if (!next) {
            const expected =
              options.expectedVersions?.[id] ??
              previous.get(id)?.version ??
              existing?.version ??
              0;
            if (existing && (existing.version || 0) !== expected)
              throw new ReservationVersionError(existing);
            continue;
          }
          // The operation marker makes retry safe even if acknowledgement was lost.
          if ((existing as any)?.lastOperationId === operationId) {
            saved.push(existing!);
            continue;
          }
          if (options.intent === "create" && existing)
            throw new ReservationVersionError(existing);
          if (
            (options.intent === "update" ||
              (options.requireAtomic &&
                !options.allowAtomicCreatesWithDeletes &&
                deletedIds.length > 0 &&
                !options.auditRestore)) &&
            !existing
          )
            throw new Error(
              "La reserva fue eliminada por otro usuario. No se volverá a crear.",
            );
          if (!existing && (next.version || 0) > 0)
            throw new Error(
              "La reserva fue eliminada por otro usuario. No se volverá a crear.",
            );
          if ((existing?.version || 0) !== (next.version || 0))
            throw new ReservationVersionError(existing!);
          const attachment = resolveReservationAttachment(next, existing);
          const unchanged = isUnchangedExisting(id);
          if (unchanged) unchangedIds.add(id);
          const confirmed = unchanged
            ? { ...existing! }
            : {
              ...next,
              cartaCompromisoAdjunta: attachment,
              version: (existing?.version || 0) + 1,
              restoredStateVersion: options.auditRestore
                ? next.restoredStateVersion
                : undefined,
              createdAt:
                existing?.createdAt || next.createdAt || new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
          const checkSlotConflict =
            !options.allowConflictOverride &&
            hasReservationOccupancyChange(existing, confirmed);
          for (const [key, candidate] of reservationSlots(confirmed)) {
            const slot = slots.get(key);
            if (!slot) continue;
            for (const booking of candidate.bookings) {
              if (
                checkSlotConflict &&
                !booking.exempt &&
                slot.bookings.some(
                  (b) =>
                    !b.exempt &&
                    isTimeOverlapping(
                      booking.startMin,
                      booking.endMin,
                      b.startMin,
                      b.endMin,
                    ),
                )
              ) {
                throw new Error(
                  `Conflicto de disponibilidad en ${candidate.espacio}, ${candidate.fecha}. Otro usuario ya reservó este horario.`,
                );
              }
              slot.bookings.push(booking);
            }
          }
          saved.push(confirmed);
        }
        // Retry of a committed chunk must not remove its already confirmed slots.
        for (const r of saved)
          if ((r as any).lastOperationId === operationId) {
            for (const [key, candidate] of reservationSlots(r))
              slots.get(key)?.bookings.push(...candidate.bookings);
          }
        const hook = await options.serverHooks?.before(
          tx,
          chunk,
          current,
          saved,
        );
        if (Array.isArray(hook)) return hook;
        for (const [key, slot] of slots) {
          const original = originalSlots.get(key);
          // Missing legacy/compound slots need no empty placeholder. Existing
          // empty slots stay in place so normal saves do not add delete charges.
          if ((!original && !slot.bookings.length) ||
            (original && Array.isArray(original.bookings) && slotContent(original) === slotContent(slot))) continue;
          if (
            new TextEncoder().encode(JSON.stringify(slot)).byteLength > 900_000
          )
            throw new Error(
              `El índice de ${slot.espacio} en ${slot.fecha} excede el tamaño seguro. Reduce las reservas simultáneas.`,
            );
          const slotData = {
            ...slot,
            updatedAt: new Date().toISOString(),
          };
          // Exigir la ausencia o la versión leída del índice evita sobrescribir otro cliente.
          const nativeTransaction = (tx as any).__native;
          if (!original && nativeTransaction) {
            guardsSlotWrite = true;
            nativeTransaction.create(doc(db, "schedule_slots", key), slotData);
          } else if (nativeTransaction && slotVersions.has(key)) {
            guardsSlotWrite = true;
            nativeTransaction.update(doc(db, "schedule_slots", key), slotData, { lastUpdateTime: slotVersions.get(key) });
          } else {
            tx.set(doc(db, "schedule_slots", key), slotData);
          }
        }
        for (const id of chunk) {
          if (unchangedIds.has(id)) continue;
          const r = saved.find((r) => r.id === id);
          const existing = current.get(id);
          const hadExternalAttachment = Boolean(existing?.cartaCompromisoAdjunta?.storedExternally);
          if (r && (r as any).lastOperationId !== operationId) {
            const attachment = r.cartaCompromisoAdjunta;
            const shouldExternalize = Boolean(
              attachment &&
                typeof attachment.dataUrl === "string" &&
                attachment.dataUrl.length > EXTERNAL_ATTACHMENT_THRESHOLD,
            );
            let docPayload = clean(r) as Record<string, any>;
            if (shouldExternalize && attachment) {
              tx.set(doc(db, "reservas", id, "adjuntos", "carta_compromiso"), {
                name: attachment.name,
                type: attachment.type,
                size: attachment.size,
                dataUrl: attachment.dataUrl,
                uploadedAt: attachment.uploadedAt,
                ...(attachment.uploadedBy ? { uploadedBy: attachment.uploadedBy } : {}),
                ...(attachment.notes ? { notes: attachment.notes } : {}),
                updatedAt: new Date().toISOString(),
              });
              docPayload = {
                ...docPayload,
                cartaCompromisoAdjunta: {
                  ...docPayload.cartaCompromisoAdjunta,
                  dataUrl: "",
                  storedExternally: true,
                },
              };
            } else if (hadExternalAttachment && !attachment?.storedExternally) {
              tx.delete(doc(db, "reservas", id, "adjuntos", "carta_compromiso"));
            }
            tx.set(doc(db, "reservas", id), {
              ...docPayload,
              lastOperationId: operationId,
            });
          } else if (!r && current.has(id)) {
            if (hadExternalAttachment) {
              tx.delete(doc(db, "reservas", id, "adjuntos", "carta_compromiso"));
            }
            tx.delete(doc(db, "reservas", id));
          }
        }
        if (typeof hook === "function") hook();
        if (auditRef && restoration) {
          tx.update(auditRef, {
            isReverted: true,
            revertedAt: restoration.timestamp,
            revertedBy: restoration.actor,
            restoreOperationId: operationId,
          });
          tx.set(doc(db, "audit_logs", restoration.log.id), restoration.log);
        }
        return saved;
      });
      let committed: Reservation[];
      for (let attempt = 0; ; attempt++) {
        try {
          committed = await commitChunk();
          break;
        } catch (error: any) {
          // Índice creado, eliminado o modificado: releer y validar toda la transacción.
          if (!guardsSlotWrite || ![5, 6, 9].includes(error?.code) || attempt >= 4) throw error;
        }
      }
      result.reservations.push(...committed);
      result.confirmedIds.push(...chunk);
      result.deletedIds.push(...chunk.filter((id) => !byId.has(id)));
      result.pendingIds = ids.filter((id) => !result.confirmedIds.includes(id));
      operation.confirmedIds = [
        ...new Set([...operation.confirmedIds, ...result.confirmedIds]),
      ];
      try {
        await journalUpdate(operation, result.pendingIds.length === 0);
      } catch (error) {
        console.warn(
          "No se pudo actualizar el registro de recuperación; el reintento sigue siendo idempotente.",
          error,
        );
      }
      try {
        options.onProgress?.({ ...result });
      } catch (error) {
        if (result.pendingIds.length) throw error;
        console.warn(
          "Guardado completamente confirmado; actualización local pendiente:",
          error,
        );
      }
    }
    return result;
  } catch (cause: any) {
    // A definitive rejection cannot be repaired by replaying the same payload.
    // Keep partial commits and uncertain network outcomes available for recovery.
    const discardPending = !operation.confirmedIds.length &&
      (cause instanceof ReplacementValidationError ||
        cause instanceof ReservationVersionError ||
        [400, 401, 403, 404, 409, 413].includes(cause?.status) ||
        /conflicto|límite|ya fue restaurado|bloqueo de mantenimiento|equipamiento insuficiente|cantidad inválida|ya no existe en el inventario/i.test(cause?.message || ""));
    if (discardPending) {
      try {
        await journalUpdate(operation, true);
      } catch (error) {
        console.warn(
          "Se conservó el registro pendiente tras rechazar el guardado.",
          error,
        );
      }
    }
    throw new ReservationWriteError(
      `${cause?.message || "Error de conexión"}. Confirmadas: ${result.confirmedIds.length}; pendientes: ${result.pendingIds.length}. ${discardPending ? 'Revisa los datos antes de volver a guardar.' : 'Puedes reanudar sin duplicar reservas.'}`,
      result,
      cause,
      discardPending,
    );
  }
}
