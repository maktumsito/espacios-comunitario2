import type { Express, Request, Response } from "express";
import type { DocumentSnapshot, Firestore } from "firebase-admin/firestore";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { z } from "zod";
import type { AppSessions } from "./appSession";
import { hashPassword, publicProfile, verifyPassword } from "./passwords";
import { defaultNewUserPermissions, isReservationPermissionAdmin, reservationPermission, reservationPermissionKeys, RESERVATION_PERMISSION_ADMIN_USERNAME } from '../src/utils/userPermissions';
export { reservationPermission } from '../src/utils/userPermissions';
import {
  claimScheduledBackup,
  finishScheduledBackup,
} from "../src/services/backupScheduleCoordinator";
import { SlidingWindowRateLimiter } from "./rateLimiter";
import { extractClientIp, type SecurityAuditLogger } from "./securityAudit";

const gzipAsync = promisify(gzip);

async function sendDataContent(req: Request, res: Response, content: Buffer, precompressed?: Buffer) {
  res.vary('Accept-Encoding');
  const encoding = content.length <= 2048 && req.acceptsEncodings('identity')
    ? 'identity'
    : req.acceptsEncodings('gzip', 'identity');
  if (!encoding) return res.status(406).end();
  if (encoding === 'gzip') {
    const body = precompressed ?? await gzipAsync(content);
    return res.set('Content-Encoding', 'gzip').end(body);
  }
  return res.end(content);
}

export class ApiFailure extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}
export const manager = (user: any) =>
  ["administrador", "coordinador"].includes(
    (user.role || "").trim().toLowerCase(),
  );
export function validateUserPermissions(actor: any, input: any, existing?: any) {
  const defaults = defaultNewUserPermissions(input.role);
  for (const key of reservationPermissionKeys) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean')
      throw new ApiFailure(400, 'Los permisos de reservas deben ser valores booleanos.');
    const expected = existing ? reservationPermission(existing, key) : defaults[key];
    if (!isReservationPermissionAdmin(actor) && input[key] !== undefined && input[key] !== expected)
      throw new ApiFailure(403, 'Solo Cristian Shute puede asignar o modificar permisos de reservas.');
  }
}
export const accountId = (name: string) =>
  encodeURIComponent(name.trim().toLowerCase()).replace(/\./g, "_");
const configs = [
  "espacios",
  "tipos_prestamo",
  "tipos_actividad",
  "equipamiento",
  "backup_schedule_config",
  "gmail_dispatch_config",
  "gmail_dispatch_logs",
];
const collections = new Set([
  "reservas",
  "schedule_slots",
  "usuarios_sistema",
  "configuracion_sistema",
  "calificaciones_espacios",
  "bloqueos_espacios",
  "audit_logs",
  "fcm_tokens",
  "fcm_notificaciones",
  "copias_seguridad",
  "_connection_test",
]);
export function requireManager(user: any) {
  if (!manager(user))
    throw new ApiFailure(
      403,
      "Esta operación requiere un Administrador o Coordinador.",
    );
}
export function validatePath(path: unknown): string[] {
  if (typeof path !== "string" || path.length > 600)
    throw new ApiFailure(400, "Referencia no válida.");
  const p = path.split("/");
  if (
    p.some((s) => !s || s === "." || s === ".." || s.length > 128) ||
    !collections.has(p[0])
  )
    throw new ApiFailure(403, "Referencia no autorizada.");
  if (
    p.length > 2 &&
    !(
      p.length <= 4 &&
      ["audit_logs", "copias_seguridad"].includes(p[0]) &&
      p[2] === "partes"
    )
  )
    throw new ApiFailure(403, "Referencia no autorizada.");
  return p;
}
function readAccess(user: any, path: string[]) {
  if (["audit_logs", "copias_seguridad", "fcm_tokens"].includes(path[0]))
    requireManager(user);
  if (
    path[0] === "configuracion_sistema" &&
    path[1] &&
    !configs.includes(path[1])
  )
    throw new ApiFailure(403, "Configuración privada.");
}
function reference(db: Firestore, body: any, user: any): any {
  const p = validatePath(body.path);
  readAccess(user, p);
  if (body.kind === "document") {
    if (p.length % 2 !== 0) throw new ApiFailure(400, "Documento no válido.");
    return db.doc(body.path);
  }
  if (body.kind !== "query" || p.length % 2 !== 1)
    throw new ApiFailure(400, "Consulta no válida.");
  let query: any = db.collection(body.path);
  if (p[0] === "configuracion_sistema")
    query = query.where("__name__", "in", configs);
  if (
    !Array.isArray(body.constraints || []) ||
    (body.constraints || []).length > 12
  )
    throw new ApiFailure(400, "Consulta demasiado compleja.");
  for (const c of body.constraints || []) {
    if (c.type === "where") {
      if (
        typeof c.field !== "string" ||
        !/^(__name__|[a-zA-Z][\w.]*)$/.test(c.field) ||
        ![
          "==",
          "!=",
          "<",
          "<=",
          ">",
          ">=",
          "in",
          "not-in",
          "array-contains",
          "array-contains-any",
        ].includes(c.op)
      )
        throw new ApiFailure(400, "Filtro no válido.");
      query = query.where(c.field, c.op, c.value);
    } else if (c.type === "orderBy") {
      if (
        typeof c.field !== "string" ||
        !/^(__name__|[a-zA-Z][\w.]*)$/.test(c.field) ||
        !["asc", "desc"].includes(c.direction)
      )
        throw new ApiFailure(400, "Orden no válido.");
      query = query.orderBy(c.field, c.direction);
    } else if (c.type === "limit") {
      if (!Number.isInteger(c.count) || c.count < 1 || c.count > 10000)
        throw new ApiFailure(400, "Límite no válido.");
      query = query.limit(c.count);
    } else if (c.type === "startAfter") {
      if (
        !Array.isArray(c.values) ||
        c.values.length < 1 ||
        c.values.length > 6 ||
        c.values.some(
          (v: unknown) =>
            !(
              (typeof v === "string" && v.length <= 512) ||
              (typeof v === "number" && Number.isFinite(v)) ||
              typeof v === "boolean"
            ),
        )
      ) {
        throw new ApiFailure(400, "Cursor de paginación no válido.");
      }
      if (typeof query.startAfter !== "function") {
        throw new ApiFailure(400, "Paginación por cursor no disponible en esta consulta.");
      }
      query = query.startAfter(...c.values);
    } else throw new ApiFailure(400, "Restricción no soportada.");
  }
  return query;
}
/** Signed letters are stored as base64; list views only need their metadata. */
const LIGHT_ATTACHMENT_LIMIT = 512;
export function lightReservationData(data: any) {
  const attachment = data?.cartaCompromisoAdjunta;
  if (attachment && typeof attachment.dataUrl === "string" && attachment.dataUrl.length > LIGHT_ATTACHMENT_LIMIT)
    return { ...data, cartaCompromisoAdjunta: { ...attachment, dataUrl: "" } };
  return data;
}
function sanitizeData(path: string, data: any, light = false) {
  if (path.startsWith("usuarios_sistema")) return publicProfile(data);
  return light ? lightReservationData(data) : data;
}
function records(snapshot: any, path: string, light = false) {
  const sanitize = (data: any) => sanitizeData(path, data, light);
  return typeof snapshot.exists === "boolean"
    ? [
        {
          id: snapshot.id,
          data: snapshot.exists ? sanitize(snapshot.data()) : null,
        },
      ]
    : snapshot.docs.map((d: any) => ({ id: d.id, data: sanitize(d.data()) }));
}
async function hydrateExternalReservationAttachments(db: Firestore, docs: any[]) {
  const targets = docs.filter(
    (entry) =>
      entry?.id &&
      entry?.data?.cartaCompromisoAdjunta?.storedExternally === true &&
      !entry.data.cartaCompromisoAdjunta.dataUrl,
  );
  if (!targets.length) return docs;
  const attachmentById = new Map<string, string>();
  for (let i = 0; i < targets.length; i += 100) {
    const slice = targets.slice(i, i + 100);
    const refs = slice.map((entry) => db.doc(`reservas/${entry.id}/adjuntos/carta_compromiso`));
    const snaps = typeof db.getAll === "function"
      ? await db.getAll(...refs)
      : await Promise.all(refs.map((r) => r.get()));
    slice.forEach((entry, idx) => {
      const snap = snaps[idx];
      const dataUrl = snap?.exists ? snap.data()?.dataUrl : undefined;
      if (typeof dataUrl === "string" && dataUrl) {
        attachmentById.set(entry.id, dataUrl);
      }
    });
  }
  if (!attachmentById.size) return docs;
  return docs.map((entry) => {
    const dataUrl = attachmentById.get(entry?.id);
    if (!dataUrl || !entry?.data?.cartaCompromisoAdjunta) return entry;
    return {
      ...entry,
      data: {
        ...entry.data,
        cartaCompromisoAdjunta: {
          ...entry.data.cartaCompromisoAdjunta,
          dataUrl,
        },
      },
    };
  });
}
function projectUserDocsForCaller(docs: any[], path: string, user: any) {
  if (!path.startsWith("usuarios_sistema") || manager(user)) return docs;
  const selfUsername = String(user?.username || "").trim().toLowerCase();
  return docs.map((entry: any) => {
    if (!entry?.data) return entry;
    const uname = String(entry.data.username || "").trim().toLowerCase();
    if (uname === selfUsername) return entry;
    const { username, name, role, initials, avatarColor } = entry.data;
    return {
      ...entry,
      data: { username, name, role, initials, avatarColor, passwordHash: "" },
    };
  });
}
export function apiError(res: Response, error: any) {
  if (res.headersSent) return res.end();
  res.status(error instanceof ApiFailure ? error.status : 503).json({
    success: false,
    ...(error instanceof ApiFailure ? { code: error.code, retryAfterMs: error.retryAfterMs } : {}),
    error:
      error instanceof ApiFailure
        ? error.message
        : "No se pudo completar la operación. Conserva tus datos y vuelve a intentar.",
  });
}
const wrap =
  (fn: (req: Request, res: Response) => Promise<any>) =>
  (req: Request, res: Response) => {
    void fn(req, res).catch((error) => apiError(res, error));
  };

function inventoryName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 120) throw new ApiFailure(400, 'Escribe un nombre de hasta 120 caracteres.');
  return name;
}

function inventoryId(name: string): string {
  return createHash('sha256').update(name.normalize('NFC').toLocaleLowerCase('es')).digest('hex');
}

function registerInventoryApi(app: Express, db: Firestore, sessions: AppSessions) {
  const locations = () => db.collection('inventario_lugares');
  const managerRoute = (path: string, handler: (req: Request, res: Response) => Promise<unknown>) =>
    app.post(`/api/inventario/${path}`, sessions.requireAuth, wrap(async (req, res) => {
      requireManager((req as any).user);
      res.set('Cache-Control', 'no-store');
      await handler(req, res);
    }));

  function location(id: unknown) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new ApiFailure(400, 'Lugar no válido.');
    return locations().doc(id);
  }

  function activeLocation(snapshot: DocumentSnapshot, generation: unknown): string {
    if (!snapshot.exists || snapshot.get('archivedAt')) throw new ApiFailure(404, 'El lugar ya no está en el inventario.');
    const current = snapshot.get('generation') ?? '';
    if (current !== generation) throw new ApiFailure(409, 'El lugar cambió. Vuelve a abrir Inventario.');
    return current;
  }

  managerRoute('lugares', async (_req, res) => {
    const snapshot = await locations().orderBy('name').get();
    res.json({ success: true, locations: snapshot.docs.filter(doc => !doc.get('archivedAt')).map(doc => ({
      id: doc.id, name: doc.get('name'), generation: doc.get('generation') ?? '',
    })) });
  });

  managerRoute('crear-lugar', async (req, res) => {
    const name = inventoryName(req.body?.name);
    const ref = locations().doc(inventoryId(name));
    const place = await db.runTransaction(async tx => {
      const existing = await tx.get(ref);
      if (existing.exists && !existing.get('archivedAt')) {
        return { name: existing.get('name'), generation: existing.get('generation') ?? '' };
      }
      // A recreated name starts empty. The previous articles remain in their original collection.
      const data = { name, generation: existing.exists ? randomUUID() : '' };
      tx.set(ref, data);
      return data;
    });
    res.json({ success: true, location: { id: ref.id, ...place } });
  });

  managerRoute('eliminar-lugar', async (req, res) => {
    const { locationId, generation } = req.body || {};
    const ref = location(locationId);
    await db.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists || (snapshot.get('archivedAt') && (snapshot.get('generation') ?? '') === generation)) return;
      activeLocation(snapshot, generation);
      tx.update(ref, { archivedAt: new Date().toISOString() });
    });
    res.json({ success: true });
  });

  managerRoute('articulos', async (req, res) => {
    const ref = location(req.body?.locationId);
    const generation = activeLocation(await ref.get(), req.body?.generation ?? '');
    const snapshot = await ref.collection(generation ? `articulos_${generation}` : 'articulos').orderBy('name').get();
    res.json({ success: true, items: snapshot.docs.map(doc => ({
      id: doc.id, name: doc.get('name'), quantity: doc.get('quantity'),
      minimumQuantity: doc.get('minimumQuantity') ?? null,
    })) });
  });

  managerRoute('guardar-articulo', async (req, res) => {
    const { locationId, generation = '', quantity, previousQuantity, minimumQuantity, previousMinimumQuantity } = req.body || {};
    const name = inventoryName(req.body?.name);
    const validQuantity = (value: unknown): value is number =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    if (!validQuantity(quantity) || (previousQuantity !== null && !validQuantity(previousQuantity))) {
      throw new ApiFailure(400, 'La cantidad debe ser un número entero mayor o igual a cero.');
    }
    const changesMinimum = minimumQuantity !== undefined;
    if (changesMinimum && (
      (minimumQuantity !== null && !validQuantity(minimumQuantity))
      || (previousMinimumQuantity !== null && !validQuantity(previousMinimumQuantity))
    )) {
      throw new ApiFailure(400, 'El mínimo de alerta debe ser un número entero mayor o igual a cero.');
    }
    const place = location(locationId);
    const item = await db.runTransaction(async tx => {
      const currentGeneration = activeLocation(await tx.get(place), generation);
      const ref = place.collection(currentGeneration ? `articulos_${currentGeneration}` : 'articulos').doc(inventoryId(name));
      const existing = await tx.get(ref);
      const current = existing.exists ? existing.get('quantity') : null;
      const currentMinimum = existing.get('minimumQuantity') ?? null;
      const nextMinimum = changesMinimum ? minimumQuantity : currentMinimum;
      const item = { id: ref.id, name: existing.exists ? existing.get('name') : name, quantity, minimumQuantity: nextMinimum };
      if (current === quantity && currentMinimum === nextMinimum) return item;
      if (current !== previousQuantity || (changesMinimum && currentMinimum !== previousMinimumQuantity)) {
        throw new ApiFailure(409, 'El artículo ya existe o cambió. Actualiza el listado antes de editar.');
      }
      tx.set(ref, { name: item.name, quantity, minimumQuantity: nextMinimum });
      return item;
    });
    res.json({ success: true, item });
  });
}

/** Shared native listeners and short conditional responses: no permanent HTTP
 * connection, no read/poll of the reservation collection for each browser tick. */
function stripVolatileTimestamps(val: any): any {
  if (!val || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(stripVolatileTimestamps);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "updatedAt") continue;
    out[k] = stripVolatileTimestamps(v);
  }
  return out;
}

const backupClaimConfigSchema = z.object({
  enabled: z.boolean().optional(),
  intervalDays: z.number().int().min(1).max(365).optional(),
  lastBackupDate: z.string().max(32).optional(),
  lastBackupTimestamp: z.number().nonnegative().optional(),
  lastBackupId: z.string().max(180).optional(),
  autoDownloadJson: z.boolean().optional(),
  notificarEnCampana: z.boolean().optional(),
}).strip();

const backupFinishSchema = z.object({
  claim: z.object({
    config: backupClaimConfigSchema.optional(),
    owner: z.string().max(128).optional(),
    busy: z.boolean(),
  }).strip(),
  backup: z.object({
    id: z.string().regex(/^[\w-]{1,180}$/),
    fecha: z.string().max(32),
    timestamp: z.string().max(64),
  }).strip().optional(),
}).strip();

const fcmNotificationWriteSchema = z.object({
  id: z.string().regex(/^[\w-]{1,180}$/).optional(),
  type: z.enum(['important', 'conflict', 'holiday', 'system', 'replacement']),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(1000),
  reservationId: z.string().max(180).optional(),
  spaceName: z.string().max(150).optional(),
  targetDate: z.string().max(32).optional(),
  view: z.string().max(64).optional(),
  createdAt: z.string().max(64),
  createdBy: z.string().max(150).optional(),
  originDeviceId: z.string().max(128).optional(),
}).strip();

const fcmTokenWriteSchema = z.object({
  id: z.string().max(180).optional(),
  token: z.string().min(1).max(500),
  deviceId: z.string().min(1).max(128),
  platform: z.enum(['Android', 'iOS', 'Desktop', 'Mobile']).optional(),
  browser: z.string().max(64).optional(),
  userAgent: z.string().max(500).optional(),
  username: z.string().max(150).optional(),
  registeredAt: z.string().max(64).optional(),
  lastActive: z.string().max(64).optional(),
  notifyImportant: z.boolean().optional(),
  notifyTopamiento: z.boolean().optional(),
}).strip();

export function registerDataApi(
  app: Express,
  db: Firestore,
  sessions: AppSessions,
  securityAudit?: SecurityAuditLogger,
) {
  registerInventoryApi(app, db, sessions);
  const readLimiter = new SlidingWindowRateLimiter(5000);
  const VIEW_IDLE_TTL_MS = 300000;
  const HTTP_VIEW_WAIT_MS = 22_000;
  const VIEW_INIT_TIMEOUT_MS = 60_000;
  type ActiveViewEntry = {
    path: string;
    kind: string;
    light: boolean;
    dateRange: { start: string; end: string | null; limit?: number } | null;
    readySettled: boolean;
    docs: any[];
    docsByteSize: number;
    version: string;
    history: { baseVersion: string; version: string; upserts: any[]; removedIds: string[]; bytes: number }[];
    historyBytes: number;
    cachedListenBuffer?: { version: string; content: Buffer; gzip?: Promise<Buffer> };
    lastUse: number;
    owners: Set<string>;
    stop: () => void;
    ready: Promise<void>;
    failReady?: (error: any) => void;
  };
  const views = new Map<string, ActiveViewEntry>();
  const parseReservasLightDateRange = (constraints: unknown): { start: string; end: string | null; limit?: number } | null => {
    if (!constraints) return { start: '', end: null };
    if (!Array.isArray(constraints)) return null;
    const range: { start: string | null; end: string | null; limit?: number } = { start: null, end: null };
    for (const raw of constraints) {
      const c = raw as { type?: string; field?: string; op?: string; direction?: string; value?: unknown; count?: unknown } | undefined;
      if (!c) return null;
      if (c.type === 'orderBy') {
        if (c.field !== 'fecha' || (c.direction && c.direction !== 'asc')) return null;
        continue;
      }
      if (c.type === 'limit' && typeof c.count === 'number' && Number.isInteger(c.count) && c.count > 0) {
        range.limit = range.limit === undefined ? c.count : Math.min(range.limit, c.count);
        continue;
      }
      if (c.type === 'where' && c.field === 'fecha') {
        if (typeof c.value !== 'string' || !c.value) return null;
        if (c.op === '>=') {
          range.start = range.start === null || c.value > range.start ? c.value : range.start;
          continue;
        }
        if (c.op === '<=') {
          range.end = range.end === null || c.value < range.end ? c.value : range.end;
          continue;
        }
      }
      return null;
    }
    if (range.start !== null && range.end !== null && range.end < range.start) return null;
    return { start: range.start ?? '', end: range.end, ...(range.limit !== undefined ? { limit: range.limit } : {}) };
  };
  const disposeView = (key: string, view: { stop: () => void; failReady?: (error: any) => void }, reason?: any) => {
    if (views.get(key) !== view) return;
    views.delete(key);
    try { view.stop(); } catch {}
    if (reason) view.failReady?.(reason);
  };
  const expireViews = setInterval(() => {
    for (const [key, view] of views)
      if (Date.now() - view.lastUse > VIEW_IDLE_TTL_MS) {
        disposeView(key, view, new ApiFailure(503, "La vista expiró antes de recibir datos."));
      }
  }, 60000);
  expireViews.unref();
  app.post(
    "/api/data/read",
    sessions.requireAuth,
    wrap(async (req, res) => {
      const user = (req as any).user;
      const readLimit = readLimiter.check(`read:${user.username}`, 120, 60_000);
      if (!readLimit.allowed) {
        res.set('Retry-After', String(readLimit.retryAfterSeconds));
        throw new ApiFailure(429, "Demasiadas lecturas en poco tiempo. Espera un momento.");
      }
      const ref = reference(db, req.body, user);
      const snapshot = await ref.get();
      const isLightReservas =
        req.body?.light === true &&
        req.body?.path === "reservas" &&
        req.body?.kind === "query";
      let docs = records(snapshot, req.body.path, isLightReservas);
      if (
        !isLightReservas &&
        typeof req.body?.path === "string" &&
        (req.body.path === "reservas" || req.body.path.startsWith("reservas/"))
      ) {
        docs = await hydrateExternalReservationAttachments(db, docs);
      }
      docs = projectUserDocsForCaller(docs, req.body.path, user);
      const content = Buffer.from(
        JSON.stringify({ success: true, docs }),
      );
      res.set({
        "Cache-Control": "no-store",
        "Content-Type": "application/json",
      });
      await sendDataContent(req, res, content);
    }),
  );
  const readView = async (body: any, user: any) => {
      // Revalidate access even when the native snapshot is already shared.
      const ref = reference(db, body, user),
        isLightReservas = body.light === true && body.path === "reservas" && body.kind === "query",
        key = JSON.stringify({
          path: body.path,
          kind: body.kind,
          constraints: body.constraints || [],
          light: isLightReservas,
        });
      for (const [id, v] of views)
        if (Date.now() - v.lastUse > VIEW_IDLE_TTL_MS) {
          disposeView(id, v, new ApiFailure(503, "La vista expiró antes de recibir datos."));
        }
      let view = views.get(key);
      const username = String(user?.username || "");
      const targetRange = isLightReservas ? parseReservasLightDateRange(body.constraints) : null;
      if (!view && isLightReservas && targetRange) {
        let supersetView: ActiveViewEntry | undefined;
        for (const candidate of views.values()) {
          if (
            candidate.path === "reservas" &&
            candidate.kind === "query" &&
            candidate.light &&
            candidate.readySettled &&
            candidate.version &&
            candidate.dateRange &&
            (candidate.dateRange.limit === undefined || candidate.docs.length < candidate.dateRange.limit) &&
            candidate.dateRange.start <= targetRange.start &&
            (candidate.dateRange.end === null ||
              (targetRange.end !== null && candidate.dateRange.end >= targetRange.end))
          ) {
            if (body.version === `${candidate.version}:slice`) {
              supersetView = candidate;
              break;
            }
            if (!supersetView || candidate.lastUse > supersetView.lastUse) {
              supersetView = candidate;
            }
          }
        }
        if (supersetView) {
          supersetView.owners.add(username);
          supersetView.lastUse = Date.now();
          const sliceVersion = `${supersetView.version}:slice`;
          if (body.version === sliceVersion) {
            return { view: supersetView, isSlice: true, message: { version: sliceVersion, unchanged: true } };
          }
          const sortedSlice = supersetView.docs
            .filter((doc: any) => {
              const fecha = doc?.data?.fecha;
              return (
                typeof fecha === "string" &&
                fecha >= targetRange.start &&
                (targetRange.end === null || fecha <= targetRange.end)
              );
            })
            .slice()
            .sort((a: any, b: any) => {
              const fa = a?.data?.fecha || "";
              const fb = b?.data?.fecha || "";
              if (fa !== fb) return fa < fb ? -1 : 1;
              return 0;
            });
          const slicedDocs = targetRange.limit !== undefined ? sortedSlice.slice(0, targetRange.limit) : sortedSlice;
          return {
            view: supersetView,
            isSlice: true,
            message: {
              version: sliceVersion,
              docs: projectUserDocsForCaller(slicedDocs, body.path, user),
            },
          };
        }
      }
      if (!view) {
        let userViewCount = 0;
        for (const existing of views.values()) {
          if (existing.owners.has(username)) userViewCount++;
        }
        if (userViewCount >= 25 || views.size >= 100)
          throw new ApiFailure(
            429,
            "Hay demasiadas consultas activas. Cierra vistas y vuelve a intentar.",
          );
        let ready!: () => void, fail!: (error: any) => void;
        let settled = false;
        const epoch = randomUUID();
        let sequence = 0;
        view = {
          path: body.path,
          kind: body.kind,
          light: isLightReservas,
          dateRange: targetRange,
          readySettled: false,
          docs: [],
          docsByteSize: 2,
          history: [],
          historyBytes: 2,
          version: "",
          lastUse: Date.now(),
          owners: new Set([username]),
          stop: () => {},
          ready: new Promise<void>((r, j) => {
            ready = () => {
              if (settled) return;
              settled = true;
              r();
            };
            fail = (err: any) => {
              if (settled) return;
              settled = true;
              j(err);
            };
          }),
          failReady: (err: any) => fail(err),
        };
        // A warming view may outlive its HTTP waiter. Handle later rejection.
        void view.ready.catch(() => {});
        const current = view;
        const readyTimer = setTimeout(() => {
          if (!settled) {
            disposeView(
              key,
              current,
              new ApiFailure(
                503,
                "El servidor de base de datos no respondió a tiempo. Intenta nuevamente en unos segundos.",
              ),
            );
          }
        }, VIEW_INIT_TIMEOUT_MS);
        readyTimer.unref?.();
        views.set(key, current);
        const unsubscribe = ref.onSnapshot(
          (snapshot: any) => {
            clearTimeout(readyTimer);
            const nextDocs = records(snapshot, body.path, body.light === true && body.path === "reservas" && body.kind === "query");
            const previous = new Map(current.docs.map(doc => [doc.id, doc]));
            const changes = typeof snapshot.docChanges === 'function' ? snapshot.docChanges() : null;
            const changedIds = changes ? new Set(changes.map((change: any) => change.doc.id)) : null;
            const upserts: any[] = [];
            current.docs = nextDocs.map((doc: any) => {
              const old = previous.get(doc.id);
              if (old && (changedIds ? !changedIds.has(doc.id) : isDeepStrictEqual(old.data, doc.data))) return old;
              upserts.push(doc);
              return doc;
            });
            const ids = new Set(current.docs.map(doc => doc.id));
            const baseVersion = current.version;
            current.version = `${epoch}:${++sequence}`;
            current.docsByteSize = Buffer.byteLength(JSON.stringify(current.docs));
            current.cachedListenBuffer = undefined;
            if (baseVersion && body.light === true) {
              const removedIds = [...previous.keys()].filter(id => !ids.has(id));
              const entryBytes = Buffer.byteLength(JSON.stringify({ baseVersion, version: current.version, upserts, removedIds }));
              current.history.push({ baseVersion, version: current.version, upserts, removedIds, bytes: entryBytes });
              current.historyBytes += entryBytes;
              // Bound history by both revisions and bytes without re-stringifying the entire history array.
              while (current.history.length > 32 || (current.history.length > 0 && current.historyBytes > 4_000_000)) {
                const dropped = current.history.shift();
                if (dropped) current.historyBytes = Math.max(2, current.historyBytes - dropped.bytes);
              }
            }
            current.readySettled = true;
            ready();
          },
          (error: any) => {
            clearTimeout(readyTimer);
            disposeView(key, current, error);
          },
        );
        current.stop = () => { clearTimeout(readyTimer); unsubscribe(); };
      } else {
        view.owners.add(username);
      }
      view.lastUse = Date.now();
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([view.ready, new Promise<never>((_, reject) => {
          waitTimer = setTimeout(() => reject(new ApiFailure(503,
            "Actualizando reservas. El servidor está preparando los datos.", "view-warming", 4000)), HTTP_VIEW_WAIT_MS);
        })]);
      } finally { clearTimeout(waitTimer); }
      if (body.delta === true && body.light === true && body.version !== view.version) {
        const index = view.history.findIndex(change => change.baseVersion === body.version);
        if (index >= 0) {
          const upserts = new Map<string, any>();
          const removed = new Set<string>();
          for (const change of view.history.slice(index)) {
            for (const id of change.removedIds) { upserts.delete(id); removed.add(id); }
            for (const doc of change.upserts) { removed.delete(doc.id); upserts.set(doc.id, doc); }
          }
          const delta = { baseVersion: body.version, upserts: projectUserDocsForCaller([...upserts.values()], body.path, user), removedIds: [...removed],
            orderedIds: view.docs.map(doc => doc.id) };
          if (Buffer.byteLength(JSON.stringify(delta)) < view.docsByteSize)
            return { view, isSlice: false, message: { version: view.version, delta } };
        }
      }
      const message =
        body.version === view.version
          ? { version: view.version, unchanged: true }
          : {
              version: view.version,
              docs: projectUserDocsForCaller(view.docs, body.path, user),
            };
      return { view, isSlice: false, message };
  };
  app.post(
    "/api/data/listen",
    sessions.requireAuth,
    wrap(async (req, res) => {
      const { view, message, isSlice } = await readView(req.body, (req as any).user);
      let content: Buffer;
      let precompressed: Buffer | undefined;
      if ('docs' in message && !isSlice) {
        const isUserCollection = String(req.body?.path || '').startsWith('usuarios_sistema');
        if (isUserCollection) {
          content = Buffer.from(JSON.stringify(message) + "\n");
        } else {
          if (!view.cachedListenBuffer || view.cachedListenBuffer.version !== view.version) {
            const buf = Buffer.from(JSON.stringify(message) + "\n");
            view.cachedListenBuffer = {
              version: view.version,
              content: buf,
              gzip: buf.length > 2048 ? gzipAsync(buf) : undefined,
            };
          }
          content = view.cachedListenBuffer.content;
          if (view.cachedListenBuffer.gzip && req.acceptsEncodings('gzip', 'identity') === 'gzip') {
            precompressed = await view.cachedListenBuffer.gzip;
          }
        }
      } else {
        content = Buffer.from(JSON.stringify(message) + "\n");
      }
      res.set({
        "Cache-Control": "no-store",
        "Content-Type": "application/x-ndjson",
      });
      await sendDataContent(req, res, content, precompressed);
    }),
  );
  app.post('/api/data/listen-batch', sessions.requireAuth, wrap(async (req, res) => {
    const queries = req.body.queries;
    if (!Array.isArray(queries) || !queries.length || queries.length > 50 || queries.some(query => !query || typeof query !== 'object')) {
      throw new ApiFailure(400, 'Lote de consultas no válido.');
    }
    const results = await Promise.all(queries.map(async query => {
      try {
        const { message } = await readView(query, (req as any).user);
        return message;
      }
      catch (error: any) {
        const rawMsg = String(error?.message || '');
        const nativeCode = String(error?.code || '').toLowerCase().replace(/_/g, '-');
        const nativeCodes: Record<string, string> = { '8': 'resource-exhausted', 'resource-exhausted': 'resource-exhausted',
          '4': 'deadline-exceeded', 'deadline-exceeded': 'deadline-exceeded', '7': 'auth-backend-permission-denied',
          'permission-denied': 'auth-backend-permission-denied' };
        const isCredError = /Could not load the default credentials|Unable to detect a Project Id|credential/i.test(rawMsg);
        return {
          error: error instanceof ApiFailure
            ? error.message
            : isCredError
              ? 'No se pudo conectar con Firestore desde el servidor (credenciales o red no disponibles).'
              : 'No se pudo sincronizar esta vista. Conserva tus datos y vuelve a intentar.',
          status: error instanceof ApiFailure ? error.status : 503,
          code: error instanceof ApiFailure
            ? (error.code || ({ 401: 'unauthenticated', 403: 'permission-denied', 429: 'resource-exhausted' } as Record<number, string>)[error.status] || 'unavailable')
            : (isCredError ? 'credentials-missing' : nativeCodes[nativeCode] || 'backend-unavailable'),
          retryAfterMs: error instanceof ApiFailure ? (error.retryAfterMs ?? (error.status === 429 ? 60_000 : 15_000)) : 15_000,
        };
      }
    }));
    const content = Buffer.from(JSON.stringify({ success: true, results }));
    res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
    await sendDataContent(req, res, content);
  }));
  app.post(
    "/api/data/write",
    sessions.requireAuth,
    wrap(async (req, res) => {
      const user = (req as any).user,
        writes = req.body.writes;
      if (!Array.isArray(writes) || !writes.length || writes.length > 450)
        throw new ApiFailure(400, "Lote no válido.");
      if (writes.some(w => typeof w.path === 'string' && w.path.startsWith('copias_seguridad/'))) {
        requireManager(user);
        for (const write of writes) {
          const path = validatePath(write.path);
          if (path[0] !== 'copias_seguridad' || ![2, 4].includes(path.length) || write.type !== 'set' || write.options?.merge ||
            !write.data || typeof write.data !== 'object' || Array.isArray(write.data) ||
            ['protected', 'protectedAt', 'protectedBy'].some(key => write.data[key] !== undefined))
            throw new ApiFailure(403, 'Las copias son inmutables. Usa las herramientas de conservación de respaldos.');
          if (path.length === 2 && (typeof write.data.checksum !== 'string' || !write.data.checksum || typeof write.data.timestamp !== 'string'))
            throw new ApiFailure(400, 'El respaldo debe incluir checksum y fecha válidos.');
          if (Buffer.byteLength(JSON.stringify(write.data)) > 900000) throw new ApiFailure(400, 'Parte de respaldo demasiado grande.');
        }
        await db.runTransaction(async tx => {
          const paths = [...new Set(writes.flatMap(w => [w.path, w.path.split('/').slice(0, 2).join('/')]))] as string[];
          const snapshots = await Promise.all(paths.map(path => tx.get(db.doc(path))));
          const existing = new Map(paths.map((path, index) => [path, snapshots[index]]));
          const additions = writes.filter(write => {
            const target = existing.get(write.path)!;
            if (target.exists) {
              if (isDeepStrictEqual(target.data(), write.data)) return false;
              throw new ApiFailure(409, 'La copia ya existe y no puede sobrescribirse.');
            }
            if (write.path.split('/').length === 4 && existing.get(write.path.split('/').slice(0, 2).join('/'))!.exists)
              throw new ApiFailure(409, 'No pueden añadirse partes a una copia publicada.');
            return true;
          });
          additions.forEach(write => tx.create(db.doc(write.path), write.data));
        });
        res.json({ success: true });
        return;
      }
      const batch = db.batch();
      let batchOps = 0;
      let fcmTokenWrites = 0;
      const configDocsTouched = new Set<string>();
      const validatedWrites = writes.map((w) => {
        const p = validatePath(w.path);
        if (!["set", "update", "delete"].includes(w.type) || p.length % 2 !== 0)
          throw new ApiFailure(400, "Escritura no válida.");
        if (
          [
            "reservas",
            "schedule_slots",
            "usuarios_sistema",
            "audit_logs",
            "security_audit_logs",
            "_connection_test",
          ].includes(p[0])
        )
          throw new ApiFailure(
            403,
            "Utiliza la operación autorizada específica.",
          );
        if (p[0] === "calificaciones_espacios") {
          if (w.type !== "delete") {
            throw new ApiFailure(
              403,
              "Las calificaciones deben registrarse mediante la validación autorizada del servidor.",
            );
          }
          if (!reservationPermission(user, "canDeleteReservations") && !manager(user)) {
            throw new ApiFailure(403, "No tienes permiso para eliminar calificaciones.");
          }
        }
        if (p[0] === "fcm_tokens") {
          fcmTokenWrites++;
          if (fcmTokenWrites > 5) {
            throw new ApiFailure(400, "Máximo 5 registros de dispositivo por lote.");
          }
        }
        if (p[0] === "fcm_notificaciones" && w.type === "delete") {
          requireManager(user);
        }
        return { w, p };
      });
      const prefetchPaths = [...new Set(
        validatedWrites
          .filter(({ p }) => ["configuracion_sistema", "bloqueos_espacios", "fcm_tokens"].includes(p[0]))
          .map(({ w }) => w.path as string),
      )];
      const prefetchedDocs = new Map<string, any>();
      if (prefetchPaths.length > 0) {
        const refs = prefetchPaths.map((path) => db.doc(path));
        const snaps = typeof db.getAll === "function"
          ? await db.getAll(...refs)
          : await Promise.all(refs.map((ref) => ref.get()));
        prefetchPaths.forEach((path, idx) => prefetchedDocs.set(path, snaps[idx]));
      }
      for (const { w, p } of validatedWrites) {
        let existingTokenDoc: any = null;
        if (
          [
            "configuracion_sistema",
            "copias_seguridad",
            "bloqueos_espacios",
          ].includes(p[0])
        ) {
          requireManager(user);
          if (p[0] === "configuracion_sistema" && !configs.includes(p[1]))
            throw new ApiFailure(403, "Configuración privada.");
          if (p[0] === "configuracion_sistema" || p[0] === "bloqueos_espacios") {
            existingTokenDoc = prefetchedDocs.get(w.path) ?? null;
          }
        } else if (p[0] === "fcm_tokens") {
          existingTokenDoc = prefetchedDocs.get(w.path) ?? null;
          if (existingTokenDoc?.exists && existingTokenDoc.get("owner") !== user.username)
            requireManager(user);
        } else if (
          p[0] !== "calificaciones_espacios" &&
          !reservationPermission(user, "canCreateReservations") &&
          !reservationPermission(user, "canEditReservations")
        )
          throw new ApiFailure(403, "Tu cuenta tiene acceso de lectura.");
        if (p[0] === "configuracion_sistema" && !configs.includes(p[1]))
          throw new ApiFailure(403, "Configuración privada.");
        if (
          w.type !== "delete" &&
          (!w.data ||
            Array.isArray(w.data) ||
            typeof w.data !== "object" ||
            Buffer.byteLength(JSON.stringify(w.data)) > 900000)
        )
          throw new ApiFailure(400, "Documento no válido o demasiado grande.");
        let data = w.data;
        if (p[0] === "fcm_tokens" && w.type !== "delete") {
          const parsedToken = fcmTokenWriteSchema.safeParse(w.data);
          if (!parsedToken.success) throw new ApiFailure(400, "Registro de dispositivo no válido.");
          data = { ...parsedToken.data, owner: user.username };
        } else if (p[0] === "fcm_notificaciones" && w.type !== "delete") {
          const parsedNotif = fcmNotificationWriteSchema.safeParse(w.data);
          if (!parsedNotif.success) throw new ApiFailure(400, "Notificación no válida.");
          data = { ...parsedNotif.data, createdBy: user.username };
        }
        if (p[0] === "configuracion_sistema") {
          configDocsTouched.add(p[1]);
        }
        const ref = db.doc(w.path);
        if (existingTokenDoc) {
          if (w.type === "delete" && !existingTokenDoc.exists) continue;
          if (w.type !== "delete" && existingTokenDoc.exists) {
            const mergedCandidate =
              w.type === "update" || w.options?.merge
                ? { ...existingTokenDoc.data(), ...data }
                : data;
            const stripTs = p[0] === "configuracion_sistema" || p[0] === "bloqueos_espacios";
            const lhs = stripTs ? stripVolatileTimestamps(existingTokenDoc.data()) : existingTokenDoc.data();
            const rhs = stripTs ? stripVolatileTimestamps(mergedCandidate) : mergedCandidate;
            if (isDeepStrictEqual(lhs, rhs)) continue;
          }
        }
        if (w.type === "delete") batch.delete(ref);
        else if (w.type === "update") batch.update(ref, data);
        else batch.set(ref, data, w.options?.merge ? { merge: true } : {});
        batchOps++;
      }
      if (batchOps > 0) await batch.commit();
      if (configDocsTouched.size > 0) {
        void securityAudit?.log({
          eventType: 'CONFIG_UPDATED',
          actor: user.username,
          actorRole: user.role,
          target: [...configDocsTouched].join(','),
          outcome: 'success',
          ip: extractClientIp(req),
          correlationId: (req as any).correlationId,
        });
      }
      res.json({ success: true });
    }),
  );
  app.post(
    "/api/users/save",
    sessions.requireAuth,
    wrap(async (req, res) => {
      const actor = (req as any).user;
      requireManager(actor);
      const input = req.body.user || {};
      const username = String(input.username || "")
          .trim()
          .toLowerCase(),
        oldName = String(req.body.originalUsername || username)
          .trim()
          .toLowerCase();
      if ([username, oldName].includes(RESERVATION_PERMISSION_ADMIN_USERNAME) && !isReservationPermissionAdmin(actor))
        throw new ApiFailure(403, 'Solo Cristian Shute puede modificar su cuenta de administración de permisos.');
      if (
        !username ||
        username.length > 150 ||
        typeof input.name !== "string" ||
        !input.name.trim() ||
        input.name.length > 200 ||
        ![
          "Administrador",
          "Coordinador",
          "Recepción",
          "Gestión",
          "Auxiliar",
          "Técnico",
        ].includes(input.role)
      )
        throw new ApiFailure(400, "Perfil no válido.");
      const password = req.body.password;
      if (password !== undefined && typeof password !== 'string')
        throw new ApiFailure(400, 'Contraseña no válida.');
      if (input.email !== undefined && (typeof input.email !== 'string' || input.email.length > 200 || (input.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim()))))
        throw new ApiFailure(400, 'Correo electrónico de perfil no válido.');
      if (input.phone !== undefined && (typeof input.phone !== 'string' || input.phone.length > 40))
        throw new ApiFailure(400, 'Teléfono de perfil no válido.');
      if (input.initials !== undefined && (typeof input.initials !== 'string' || input.initials.length > 8))
        throw new ApiFailure(400, 'Iniciales de perfil no válidas.');
      if (input.avatarColor !== undefined && (typeof input.avatarColor !== 'string' || input.avatarColor.length > 50 || !/^[a-z0-9-]+$/i.test(input.avatarColor)))
        throw new ApiFailure(400, 'Color de avatar no válido.');
      if (input.isCustom !== undefined && typeof input.isCustom !== 'boolean')
        throw new ApiFailure(400, 'Marca de perfil personalizado no válida.');
      const cleanPassword = password?.trim();
      if (cleanPassword && (cleanPassword.length < 8 || cleanPassword.length > 256))
        throw new ApiFailure(400, 'La contraseña debe tener entre 8 y 256 caracteres.');
      const newHash = cleanPassword ? await hashPassword(cleanPassword) : undefined;
      let permissionOrRoleChanged = false;
      let isNewAccount = false;
      const users = await db.runTransaction(async (tx) => {
        const oldRef = db.doc(`usuarios_sistema/${accountId(oldName)}`),
          newRef = db.doc(`usuarios_sistema/${accountId(username)}`);
        const all = await tx.get(db.collection("usuarios_sistema"));
        const old = all.docs.find(d => d.id === oldRef.id);
        isNewAccount = !old;
        if (old && old.get('username')?.trim().toLowerCase() !== oldName)
          throw new ApiFailure(409, 'El identificador coincide con otra cuenta existente. Usa un identificador diferente.');
        validateUserPermissions(actor, input, old?.data());
        if (input.isMasterAdmin !== undefined && typeof input.isMasterAdmin !== 'boolean')
          throw new ApiFailure(400, 'El permiso maestro debe ser un valor booleano.');
        if (oldName !== username && all.docs.some((d) => d.id === newRef.id))
          throw new ApiFailure(409, "El identificador ya está en uso.");
        if (!old && !newHash)
          throw new ApiFailure(
            400,
            "Asigna una contraseña de al menos ocho caracteres.",
          );
        if (
          (input.isMasterAdmin || old?.get("isMasterAdmin")) &&
          actor.isMasterAdmin !== true
        )
          throw new ApiFailure(
            403,
            "El perfil maestro requiere un administrador maestro.",
          );
        if (
          old &&
          manager(old.data()) &&
          !manager(input) &&
          all.docs.filter((d) => manager(d.data())).length <= 1
        )
          throw new ApiFailure(409, "Debe conservarse un administrador.");
        const allowed = [
          "name",
          "role",
          "initials",
          "avatarColor",
          "email",
          "phone",
          "isCustom",
          "isMasterAdmin",
          "canCreateReservations",
          "canEditReservations",
          "canDeleteReservations",
        ];
        const profile = Object.fromEntries(
          allowed
            .filter((k) => input[k] !== undefined)
            .map((k) => [k, input[k]]),
        );
        if (!isReservationPermissionAdmin(actor)) {
          for (const key of reservationPermissionKeys) delete profile[key];
        }
        const roleOrPrivilegeChanged = Boolean(
          old && (
            old.get('role') !== input.role ||
            Boolean(old.get('isMasterAdmin')) !== Boolean(profile.isMasterAdmin ?? old.get('isMasterAdmin')) ||
            reservationPermissionKeys.some(k => profile[k] !== undefined && reservationPermission(old.data(), k) !== profile[k])
          )
        );
        permissionOrRoleChanged = roleOrPrivilegeChanged;
        const updated = {
          ...(!old ? defaultNewUserPermissions(input.role) : {}),
          ...old?.data(),
          ...profile,
          username,
          passwordHash: newHash || old?.get("passwordHash"),
          createdAt: old?.get("createdAt") || new Date().toISOString(),
          sessionVersion:
            (old?.get("sessionVersion") || 0) +
            (newHash || oldName !== username || roleOrPrivilegeChanged ? 1 : 0),
        };
        if (!old || !isDeepStrictEqual(old.data(), updated)) tx.set(newRef, updated);
        if (old && oldName !== username) tx.delete(oldRef);
        return [...all.docs.filter(d => d.id !== oldRef.id && d.id !== newRef.id)
          .map(d => publicProfile(d.data())), publicProfile(updated)];
      });
      sessions.invalidateAccount(username);
      sessions.invalidateAccount(oldName);
      void securityAudit?.log({
        eventType: isNewAccount ? 'USER_CREATED' : permissionOrRoleChanged ? 'PERMISSIONS_CHANGED' : 'USER_UPDATED',
        actor: actor.username,
        actorRole: actor.role,
        target: username,
        outcome: 'success',
        ip: extractClientIp(req),
        correlationId: (req as any).correlationId,
        details: { role: input.role, renamedFrom: oldName !== username ? oldName : undefined, passwordChanged: Boolean(newHash) },
      });
      res.json({
        success: true,
        users,
      });
    }),
  );
  app.post(
    "/api/users/delete",
    sessions.requireAuth,
    wrap(async (req, res) => {
      const actor = (req as any).user;
      requireManager(actor);
      const username = String(req.body.username || "")
        .trim()
        .toLowerCase();
      const users = await db.runTransaction(async (tx) => {
        const all = await tx.get(db.collection("usuarios_sistema")),
          target = all.docs.find((d) => d.id === accountId(username));
        if (!target) return all.docs.map(d => publicProfile(d.data()));
        if (target.get("isMasterAdmin") || username === RESERVATION_PERMISSION_ADMIN_USERNAME)
          throw new ApiFailure(403, "El perfil maestro está protegido.");
        if (
          manager(target.data()) &&
          all.docs.filter((d) => manager(d.data())).length <= 1
        )
          throw new ApiFailure(409, "Debe conservarse un administrador.");
        tx.delete(target.ref);
        return all.docs.filter(d => d.id !== target.id).map(d => publicProfile(d.data()));
      });
      sessions.invalidateAccount(username);
      void securityAudit?.log({
        eventType: 'USER_DELETED',
        actor: actor.username,
        actorRole: actor.role,
        target: username,
        outcome: 'success',
        ip: extractClientIp(req),
        correlationId: (req as any).correlationId,
      });
      res.json({
        success: true,
        users,
      });
    }),
  );
  app.post(
    "/api/users/password",
    sessions.requireAuth,
    wrap(async (req, res) => {
      const actor = (req as any).user,
        token = req.get('authorization') || req.get('x-auth-session') || '',
        username = String(req.body.username || "")
          .trim()
          .toLowerCase(),
        override = req.body.override === true && actor.isMasterAdmin === true;
      if (username !== actor.username && !override)
        throw new ApiFailure(403, "Solo puedes cambiar tu propia contraseña.");
      if (username === RESERVATION_PERMISSION_ADMIN_USERNAME && !isReservationPermissionAdmin(actor))
        throw new ApiFailure(403, "Solo Cristian Shute puede modificar la contraseña de su cuenta protegida.");
      const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword.trim() : '';
      const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword.trim() : '';
      if (newPassword.length < 8 || newPassword.length > 256)
        throw new ApiFailure(400, 'La contraseña debe tener entre 8 y 256 caracteres.');
      const next = await hashPassword(newPassword);
      await db.runTransaction(async (tx) => {
        const ref = db.doc(`usuarios_sistema/${accountId(username)}`);
        const actorRef = db.doc(`usuarios_sistema/${accountId(actor.username)}`);
        const [old, actorSnap] = await Promise.all([
          tx.get(ref),
          override && username !== actor.username ? tx.get(actorRef) : Promise.resolve(null as any),
        ]);
        if (override && username !== actor.username) {
          const freshActor = actorSnap?.exists ? actorSnap.data() : null;
          if (!sessions.acceptsAccount(token, freshActor as any) || freshActor?.isMasterAdmin !== true)
            throw new ApiFailure(403, "Tu sesión o privilegios maestros cambiaron.");
        }
        if (!old.exists) throw new ApiFailure(404, "No se encontró la cuenta.");
        if (
          !override &&
          !(await verifyPassword(
            currentPassword,
            old.get("passwordHash"),
          ))
        )
          throw new ApiFailure(403, "La contraseña actual no es válida.");
        tx.update(ref, {
          passwordHash: next,
          sessionVersion: (old.get("sessionVersion") || 0) + 1,
        });
      });
      sessions.invalidateAccount(username);
      void securityAudit?.log({
        eventType: override && username !== actor.username ? 'PASSWORD_MASTER_RESET' : 'PASSWORD_CHANGED',
        actor: actor.username,
        actorRole: actor.role,
        target: username,
        outcome: 'success',
        ip: extractClientIp(req),
        correlationId: (req as any).correlationId,
      });
      res.json({
        success: true,
        message:
          "Contraseña actualizada. Inicia sesión con tu nueva contraseña.",
      });
    }),
  );
  app.post(
    "/api/backups/claim",
    sessions.requireAuth,
    wrap(async (req, res) => {
      requireManager((req as any).user);
      const parsed = backupClaimConfigSchema.safeParse(req.body?.config || {});
      if (!parsed.success) throw new ApiFailure(400, "Configuración de respaldo no válida.");
      res.json({
        success: true,
        claim: await claimScheduledBackup(db as any, parsed.data as any),
      });
    }),
  );
  app.post(
    "/api/backups/finish",
    sessions.requireAuth,
    wrap(async (req, res) => {
      requireManager((req as any).user);
      const parsed = backupFinishSchema.safeParse(req.body || {});
      if (!parsed.success) throw new ApiFailure(400, "Confirmación de respaldo no válida.");
      await finishScheduledBackup(db as any, parsed.data.claim as any, parsed.data.backup as any);
      res.json({ success: true });
    }),
  );
  app.post(
    "/api/security/audit-logs",
    sessions.requireAuth,
    wrap(async (req, res) => {
      requireManager((req as any).user);
      const rawLimit = req.body?.limit;
      const pageSize =
        rawLimit === undefined
          ? 200
          : Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 200
            ? rawLimit
            : (() => {
                throw new ApiFailure(400, "Límite de registros de seguridad no válido.");
              })();
      const rawCursor = req.body?.cursor;
      let cursor: { timestamp: string; id: string } | null = null;
      if (rawCursor !== undefined && rawCursor !== null) {
        if (
          typeof rawCursor !== "object" ||
          typeof rawCursor.timestamp !== "string" ||
          !rawCursor.timestamp ||
          rawCursor.timestamp.length > 64 ||
          typeof rawCursor.id !== "string" ||
          !/^[\w-]{1,180}$/.test(rawCursor.id)
        ) {
          throw new ApiFailure(400, "Cursor de registros de seguridad no válido.");
        }
        cursor = { timestamp: rawCursor.timestamp, id: rawCursor.id };
      }
      let q: any = db
        .collection("security_audit_logs")
        .orderBy("timestamp", "desc");
      if (typeof q.orderBy === "function") {
        q = q.orderBy("__name__", "desc");
      }
      if (cursor && typeof q.startAfter === "function") {
        q = q.startAfter(cursor.timestamp, cursor.id);
      }
      const snapshot = await q.limit(pageSize + 1).get();
      const hasMore = snapshot.docs.length > pageSize;
      const pageDocs = hasMore ? snapshot.docs.slice(0, pageSize) : snapshot.docs;
      const lastDoc = pageDocs.at(-1);
      const nextCursor =
        hasMore && lastDoc
          ? { timestamp: String(lastDoc.data()?.timestamp || ""), id: lastDoc.id }
          : null;
      res.set("Cache-Control", "no-store").json({
        success: true,
        logs: pageDocs.map((d: any) => ({ ...d.data(), id: d.id })),
        hasMore,
        nextCursor,
      });
    }),
  );
  return () => {
    clearInterval(expireViews);
    for (const view of views.values()) view.stop();
    views.clear();
  };
}
