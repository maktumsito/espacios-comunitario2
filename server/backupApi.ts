import type { Express } from "express";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import { isDeepStrictEqual } from "node:util";
import type { AppSessions } from "./appSession";
import {
  accountId,
  apiError,
  ApiFailure,
  manager,
  requireManager,
  sendDataContent,
  validateUserPermissions,
  type HotViewReader,
} from "./dataApi";
import { publicProfile } from "./passwords";
import type { UserAccount } from "../src/services/authService";
import { validateBackupRecord } from "../src/utils/backupIntegrity";
import { isReservationPermissionAdmin, RESERVATION_PERMISSION_ADMIN_USERNAME } from '../src/utils/userPermissions';
import { extractClientIp, type SecurityAuditLogger } from "./securityAudit";

/** Catalog/profile restoration is atomic and preserves credentials, private
 * configuration and append-only audit history. Large restores fail before the
 * reservation phase rather than silently declaring partial success. */
async function prepareEntities(
  db: Firestore,
  tx: Transaction,
  record: any,
  actor: any,
) {
  const d = record.data;
  const names = [
    "usuarios_sistema",
    "calificaciones_espacios",
    ...(d.bloqueos ? ["bloqueos_espacios"] : []),
  ];
  const snapshots = await Promise.all(
    names.map((n) => tx.get(db.collection(n))),
  );
  const accounts = new Map(snapshots[0].docs.map((s) => [s.id, s.data()]));
  if (
    new Set(d.usuarios.map((u: any) => accountId(u.username || ""))).size !==
    d.usuarios.length
  )
    throw new ApiFailure(400, "Perfiles repetidos en el respaldo.");
  for (const u of d.usuarios) {
    const existing = accounts.get(accountId(u.username || ""));
    if (!existing)
      throw new ApiFailure(
        409,
        "El respaldo contiene perfiles que requieren alta y contraseña individual antes de restaurarlos.",
      );
    validateUserPermissions(actor, u, existing);
    if (existing.username === RESERVATION_PERMISSION_ADMIN_USERNAME && !isReservationPermissionAdmin(actor) && u.role !== existing.role)
      throw new ApiFailure(403, 'El respaldo intenta modificar la cuenta de administración de permisos.');
    if (
      existing.isMasterAdmin !== u.isMasterAdmin &&
      actor.isMasterAdmin !== true
    )
      throw new ApiFailure(
        403,
        "El respaldo intenta modificar permisos maestros.",
      );
    if (
      ![
        "Administrador",
        "Coordinador",
        "Recepción",
        "Gestión",
        "Auxiliar",
        "Técnico",
      ].includes(u.role)
    )
      throw new ApiFailure(400, "Rol de perfil no válido.");
  }
  for (const [id, u] of accounts)
    if (
      (u.isMasterAdmin || u.username === RESERVATION_PERMISSION_ADMIN_USERNAME) &&
      !d.usuarios.some((p: any) => accountId(p.username) === id)
    )
      throw new ApiFailure(
        409,
        "El respaldo omite un administrador maestro protegido.",
      );
  if (!d.usuarios.some(manager))
    throw new ApiFailure(409, "Debe conservarse un administrador.");
  const candidateWrites: [string, any][] = [
    ["configuracion_sistema/espacios", { data: d.espacios }],
    ["configuracion_sistema/tipos_prestamo", { data: d.tiposPrestamo }],
    ["configuracion_sistema/tipos_actividad", { data: d.tiposActividad }],
    ["configuracion_sistema/equipamiento", { items: d.equipamiento }],
  ];
  const allowedBackupUserFields = [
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
    "createdAt",
  ] as const;
  for (const u of d.usuarios) {
    const existing = accounts.get(accountId(u.username))!;
    const profile = Object.fromEntries(
      allowedBackupUserFields
        .filter((k) => u[k] !== undefined)
        .map((k) => [k, u[k]]),
    );
    candidateWrites.push([
      `usuarios_sistema/${accountId(u.username)}`,
      {
        ...existing,
        ...profile,
        username: existing.username,
        ...Object.fromEntries(['canCreateReservations', 'canEditReservations', 'canDeleteReservations']
          .filter(key => existing[key] !== undefined && profile[key] === undefined)
          .map(key => [key, existing[key]])),
        passwordHash: existing.passwordHash,
        sessionVersion: existing.sessionVersion || 0,
      },
    ]);
  }
  const safeDocId = (id: unknown) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
  for (const rating of d.calificaciones) {
    if (!rating || typeof rating !== 'object' || Array.isArray(rating) || !safeDocId(rating.id)) {
      throw new ApiFailure(400, "Identificador de calificación inválido en respaldo.");
    }
    candidateWrites.push([`calificaciones_espacios/${rating.id}`, rating]);
  }
  for (const block of d.bloqueos || []) {
    if (!block || typeof block !== 'object' || Array.isArray(block) || !safeDocId(block.id)) {
      throw new ApiFailure(400, "Identificador de bloqueo inválido en respaldo.");
    }
    candidateWrites.push([`bloqueos_espacios/${block.id}`, block]);
  }
  const targetPaths = new Set(candidateWrites.map((w) => w[0]));
  const existingByPath = new Map<string, any>();
  for (const snap of snapshots) {
    for (const docSnap of snap.docs) {
      existingByPath.set(docSnap.ref.path, docSnap.data());
    }
  }
  const writes = candidateWrites.filter(
    ([path, data]) => !existingByPath.has(path) || !isDeepStrictEqual(existingByPath.get(path), data),
  );
  const deletes = snapshots.flatMap((s) =>
    s.docs.filter((doc) => !targetPaths.has(doc.ref.path)).map((doc) => doc.ref),
  );
  if (writes.length + deletes.length > 440)
    throw new ApiFailure(
      413,
      "Los catálogos y perfiles exceden el alcance de una restauración atómica. No se inició la restauración.",
    );
  if (
    writes.some((w) => Buffer.byteLength(JSON.stringify(w[1])) > 900000) ||
    Buffer.byteLength(JSON.stringify(writes)) > 8000000
  )
    throw new ApiFailure(
      413,
      "Los catálogos exceden el tamaño transaccional seguro.",
    );
  return { writes, deletes };
}
export interface BackupApiOptions {
  getHotViewDocs?: HotViewReader;
  readConfirmedAccounts?: () => UserAccount[] | null;
}

const BACKUP_CONFIG_DOC_IDS = [
  "espacios",
  "tipos_prestamo",
  "tipos_actividad",
  "equipamiento",
] as const;

export function registerBackupApi(
  app: Express,
  db: Firestore,
  sessions: AppSessions,
  securityAudit?: SecurityAuditLogger,
  options?: BackupApiOptions,
) {
  app.post(
    "/api/backups/snapshot",
    sessions.requireAuth,
    async (req, res) => {
      try {
        const actor = (req as any).user;
        requireManager(actor);
        const reusedViews: string[] = [];
        const getHot = options?.getHotViewDocs;

        const loadCollection = async (name: string): Promise<{ id: string; data: any }[]> => {
          const hot = getHot?.(name, "query", []);
          if (hot) {
            reusedViews.push(name);
            return hot.map((d: any) => ({ id: d.id, data: d.data }));
          }
          const snap = await db.collection(name).get();
          return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
        };

        const loadUsers = async (): Promise<any[]> => {
          const confirmed = options?.readConfirmedAccounts?.() ?? null;
          if (confirmed) {
            reusedViews.push("usuarios_sistema");
            return confirmed.map((u) => publicProfile(u));
          }
          const snap = await db.collection("usuarios_sistema").get();
          return snap.docs.map((d) => publicProfile(d.data() as UserAccount));
        };

        const loadConfigDocs = async (): Promise<{ id: string; data: any }[]> => {
          const constraints = [{ type: "where", field: "__name__", op: "in", value: [...BACKUP_CONFIG_DOC_IDS] }];
          const hot = getHot?.("configuracion_sistema", "query", constraints);
          if (hot) {
            reusedViews.push("configuracion_sistema");
            return hot.map((d: any) => ({ id: d.id, data: d.data }));
          }
          const refs = BACKUP_CONFIG_DOC_IDS.map((id) => db.doc(`configuracion_sistema/${id}`));
          const snaps = typeof db.getAll === "function"
            ? await db.getAll(...refs)
            : await Promise.all(refs.map((ref) => ref.get()));
          return snaps
            .filter((s: any) => s?.exists)
            .map((s: any) => ({ id: s.id, data: s.data() }));
        };

        const [reservaDocs, califDocs, bloqueoDocs, usuarios, configDocs] = await Promise.all([
          loadCollection("reservas"),
          loadCollection("calificaciones_espacios"),
          loadCollection("bloqueos_espacios"),
          loadUsers(),
          loadConfigDocs(),
        ]);

        const configById = new Map(configDocs.map((d) => [d.id, d.data]));
        const payload = {
          success: true,
          reusedViews,
          snapshot: {
            reservas: reservaDocs.map((d) => ({ ...d.data, id: d.id })),
            calificaciones: califDocs.map((d) => ({ ...d.data, id: d.id })),
            usuarios,
            bloqueos: bloqueoDocs.map((d) => ({ ...d.data, id: d.id })),
            espacios: Array.isArray(configById.get("espacios")?.data) ? configById.get("espacios").data : [],
            tiposPrestamo: Array.isArray(configById.get("tipos_prestamo")?.data) ? configById.get("tipos_prestamo").data : [],
            tiposActividad: Array.isArray(configById.get("tipos_actividad")?.data) ? configById.get("tipos_actividad").data : [],
            equipamiento: Array.isArray(configById.get("equipamiento")?.items) ? configById.get("equipamiento").items : [],
          },
        };
        const content = Buffer.from(JSON.stringify(payload));
        res.set({
          "Cache-Control": "no-store",
          "Content-Type": "application/json",
        });
        await sendDataContent(req, res, content);
      } catch (error) {
        apiError(res, error);
      }
    },
  );
  for (const stage of ["validate", "entities"])
    app.post(
      `/api/backups/${stage}`,
      sessions.requireAuth,
      async (req, res) => {
        try {
          const actor = (req as any).user;
          requireManager(actor);
          const record = req.body.record;
          await validateBackupRecord(record);
          await db.runTransaction(async (tx) => {
            const account = (
              await tx.get(
                db.doc(`usuarios_sistema/${accountId(actor.username)}`),
              )
            ).data();
            if (
              !sessions.acceptsAccount(
                req.get("authorization") || "",
                account as any,
              )
            )
              throw new ApiFailure(401, "La sesión cambió.");
            requireManager(account);
            const { writes, deletes } = await prepareEntities(
              db,
              tx,
              record,
              account,
            );
            if (stage === "entities") {
              deletes.forEach((ref) => tx.delete(ref));
              writes.forEach(([path, data]) => tx.set(db.doc(path), data));
            }
          });
          void securityAudit?.log({
            eventType: stage === 'entities' ? 'BACKUP_RESTORED' : 'BACKUP_RESTORE_VALIDATED',
            actor: actor.username,
            actorRole: actor.role,
            target: String(record?.id || 'manual_backup').slice(0, 128),
            outcome: 'success',
            ip: extractClientIp(req),
            correlationId: (req as any).correlationId,
            details: { totalReservas: record?.totalReservas },
          });
          res.json({ success: true });
        } catch (error) {
          apiError(
            res,
            error instanceof ApiFailure
              ? error
              : new ApiFailure(400, (error as Error).message),
          );
        }
      },
    );
}
