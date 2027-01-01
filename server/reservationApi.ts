import { applyIndependentReservationGroup } from "../src/services/migrations/groupIndependentReservations";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { ReservationCommentsSchema } from "../src/schemas/reservationSchema";
import type { DocumentReference, Firestore } from "firebase-admin/firestore";
import { randomUUID, createHash } from "node:crypto";
import type { AppSessions } from "./appSession";
import { redactAutomationText } from "./automationAudit";
import { extractClientIp, type SecurityAuditLogger } from "./securityAudit";
import {
  accountId,
  ApiFailure,
  apiError,
  requireManager,
  reservationPermission,
} from "./dataApi";
import {
  writeReservations,
  ReservationWriteError,
  hasReservationMaterialChange,
  hasReservationOccupancyChange,
  type WriteOptions,
} from "../src/services/reservationWriter";
import type { Reservation, AuditChangeLogEntry, SpaceInfo } from "../src/types";
import {
  buildAuditRestorePlan,
  auditStateRows,
} from "../src/utils/auditRestore";
import { splitBackupPayload } from "../src/utils/backupChunks";
import {
  findMaintenanceBlockConflicts,
  isReservationActiveForAvailability,
  findReservationConflicts,
  normalizeSpace,
  timeToMinutes,
} from "../src/utils/conflictDetector";
import {
  isChileanHoliday,
  isReservationBlockedByHalfDay,
  normalizeManualHalfDays,
  type ManualHalfDayConfig,
} from "../src/utils/holidayUtils";
import { prepareEquipmentAllocation } from './equipmentAllocation';
import {
  downloadCommitmentLetterAsDataUrl,
  isAttachmentStorageEnabled,
  offloadCommitmentLetter,
} from './attachmentStorage';
import { adjustCakeStock, cakeOperationNeedsAtomic, prepareCakeAllocation, readCakeStock } from './reservationCakes';
import { registerDistributionPlanningApi, validateDistributionDate } from './distributionPlanning';
import { SPACES_LIST } from '../src/data/spacesData';
import { checkLoanScheduleLimit, REGULAR_LOAN_START_MINUTES, REGULAR_LOAN_END_MINUTES } from '../src/utils/validationUtils';
import { getDisabledSpaceNames } from '../src/utils/spaceAvailability';
import { getConstituentSpaces } from '../src/utils/conflictDetector';
import {
  findDailyBirthdayLimitViolations,
  formatBirthdayLimitMessage,
  isBirthdayActivityType,
} from '../src/utils/birthdayLimit';

const reservationIdSchema = z.string().min(1).max(128).regex(/^[^/]+$/);
const reservationCommitBody = z.object({
  reservations: z.array(z.looseObject({
    id: reservationIdSchema,
    solicitaExcepcionCalendario: z.boolean().optional(),
    comentarios: ReservationCommentsSchema.optional(),
  })).max(10_000),
  options: z.looseObject({
    deletedIds: z.array(reservationIdSchema).max(10_000).optional(),
  }).nullish(),
});

const clean = (value: any): any => JSON.parse(JSON.stringify(value));
const hash = (value: any) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export type CommitWriteOptions = WriteOptions & {
  actorType?: 'user' | 'system';
  automationRuleId?: string;
};

function parseAuditActorType(value: unknown): 'user' | 'system' {
  if (value === undefined) return 'user';
  if (value === 'user' || value === 'system') return value;
  throw new ApiFailure(400, "Tipo de actor de auditoría no válido.");
}

function parseAutomationRuleId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value.trim())) {
    throw new ApiFailure(400, "Identificador de regla de automatización no válido.");
  }
  return value.trim();
}
export async function readAudit(
  db: Firestore,
  id: string,
): Promise<AuditChangeLogEntry> {
  const snapshot = await db.doc(`audit_logs/${id}`).get();
  if (!snapshot.exists)
    throw new ApiFailure(404, "No se encontró el registro.");
  const entry: any = { ...snapshot.data(), id };
  if (entry.operationParts) {
    const before: Reservation[] = [],
      after: Reservation[] = [];
    const allPartIds: string[] = [];
    const partGroups = entry.operationParts.map((key: any) => {
      const keys: string[] = key.keys || [key];
      allPartIds.push(...keys);
      return keys;
    });
    const partRefs = allPartIds.map((partId) => db.doc(`audit_logs/${id}/partes/${partId}`));
    const partSnaps = partRefs.length
      ? (typeof db.getAll === "function" ? await db.getAll(...partRefs) : await Promise.all(partRefs.map((ref) => ref.get())))
      : [];
    const snapById = new Map(allPartIds.map((partId, idx) => [partId, partSnaps[idx]]));
    for (const keys of partGroups) {
      let payload = "";
      for (const partId of keys) {
        const part = snapById.get(partId);
        if (!part?.exists || typeof part.get("payload") !== "string")
          throw new ApiFailure(
            409,
            "El respaldo de auditoría está incompleto.",
          );
        payload += part.get("payload");
      }
      const data = JSON.parse(payload);
      before.push(...data.previousState);
      after.push(...data.newState);
    }
    entry.previousState = before;
    entry.newState = after;
  } else if (entry.snapshotParts) {
    const partRefs = Array.from({ length: entry.snapshotParts }, (_, i) => db.doc(`audit_logs/${id}/partes/${i}`));
    const partSnaps = partRefs.length
      ? (typeof db.getAll === "function" ? await db.getAll(...partRefs) : await Promise.all(partRefs.map((ref) => ref.get())))
      : [];
    let serialized = "";
    for (let i = 0; i < entry.snapshotParts; i++) {
      const part = partSnaps[i];
      if (!part?.exists || part.get("index") !== i)
        throw new ApiFailure(409, "El respaldo está incompleto.");
      serialized += part.get("payload");
    }
    Object.assign(entry, JSON.parse(serialized));
  }
  return entry;
}

/** Each reservation/slot commit also commits its authoritative audit snapshot.
 * The manifest doubles as a durable operation receipt across server restarts. */
export async function commitTrusted(
  db: Firestore,
  sessions: AppSessions,
  token: string,
  actor: any,
  rows: Reservation[],
  options: CommitWriteOptions,
) {
  const actorType = parseAuditActorType(options.actorType);
  const automationRuleId = parseAutomationRuleId(options.automationRuleId);
  const operationId = options.operationId!;
  if (!Array.isArray(options.activateSpaceIds || []) || (options.activateSpaceIds || []).some(id => typeof id !== 'string' || !id || id.length > 200))
    throw new ApiFailure(400, 'La selección de espacios a activar no es válida.');
  const activationIds = [...new Set(options.activateSpaceIds || [])];
  if (activationIds.length && (!options.distributionDate || !options.requireAtomic || activationIds.length > 12))
    throw new ApiFailure(400, 'La activación requiere una distribución confirmada y atómica.');
  if (options.distributionDate) {
    if (!options.requireAtomic || options.allowConflictOverride || options.deletedIds?.length || !rows.length || rows.length > 12 ||
      rows.some(r => r.fecha !== options.distributionDate || !Number.isInteger(options.expectedVersions?.[r.id])))
      throw new ApiFailure(400, 'La distribución requiere de 1 a 12 actividades de la jornada, versiones y guardado atómico sin forzar conflictos.');
  }
  if (!/^[\w-]{1,180}$/.test(operationId))
    throw new ApiFailure(400, "Identificador de operación no válido.");
  if (options.allowConflictOverride || options.allowBirthdayLimitOverride || options.auditRestore)
    requireManager(actor);
  const auditRef = db.doc(`audit_logs/AUDIT_OP_${operationId}`);
  const fingerprint = hash({
    rows,
    deletedIds: options.deletedIds || [],
    expectedVersions: options.expectedVersions || {},
    intent: options.intent,
    override: !!options.allowConflictOverride,
    ...(options.allowBirthdayLimitOverride ? { birthdayOverride: true } : {}),
    restore: options.auditRestore?.logId,
    ...(options.distributionDate ? { distributionDate: options.distributionDate } : {}),
    ...(activationIds.length ? { activateSpaceIds: activationIds } : {}),
    ...(actorType === 'system' ? { actorType } : {}),
    ...(automationRuleId ? { automationRuleId } : {}),
  });
  const receipt = await auditRef.get(),
    old = receipt.data();
  if (options.distributionDate && !old) validateDistributionDate(options.distributionDate);
  let confirmedAudit = old;
  if (
    old &&
    (old.operationActor !== actor.username || old.fingerprint !== fingerprint)
  )
    throw new ApiFailure(
      409,
      "El identificador ya pertenece a otra operación.",
    );
  const acknowledged = new Set<string>(old?.confirmedIds || []);
  const remaining = rows.filter((r) => !acknowledged.has(r.id)),
    deletions = (options.deletedIds || []).filter(
      (id) => !acknowledged.has(id),
    );
  for (const id of deletions)
    if (!Number.isInteger(options.expectedVersions?.[id]))
      throw new ApiFailure(
        409,
        "Elimina utilizando la versión seleccionada, después de recargar la reserva.",
      );
  let manualHalfDays: ManualHalfDayConfig[] = [];
  if (remaining.length > 0) {
    try {
      const halfDayDoc = await db.doc("configuracion_sistema/horarios_funcionamiento").get();
      if (halfDayDoc?.exists) {
        const rawData = typeof halfDayDoc.get === "function" ? halfDayDoc.get("data") : halfDayDoc.data()?.data;
        if (Array.isArray(rawData)) {
          manualHalfDays = normalizeManualHalfDays(rawData);
        }
      }
    } catch {
      // Fall back to official Chilean half-days if config document is unavailable
    }
  }
  const authorizedHolidayDates = new Map<string, string>();
  const approvalRequests = new Set(remaining.filter(row => row.solicitaExcepcionCalendario === true).map(row => row.id));
  const trustedRows = await Promise.all(remaining.map(async (r) => {
    const activeForAvailability = isReservationActiveForAvailability(r, new Set());
    const requiresHolidayAuthorization = isChileanHoliday(r.fecha) && activeForAvailability;
    const halfDayBlock = activeForAvailability
      ? isReservationBlockedByHalfDay(r, manualHalfDays)
      : null;
    const requiresHalfDayAuthorization = Boolean(halfDayBlock);
    if (requiresHolidayAuthorization || requiresHalfDayAuthorization)
      authorizedHolidayDates.set(r.id, r.fecha);
    const trusted = {
      ...r,
      ...(requiresHolidayAuthorization ? { feriadoAutorizado: true } : {}),
      ...(requiresHalfDayAuthorization ? { mediaJornadaAutorizada: true } : {}),
      createdBy: r.createdBy,
      editadoPor: actor.name || actor.username,
    } as any;
    delete trusted.claveAutorizacion;
    delete trusted.claveAutorizacionFeriado;
    delete trusted.solicitaExcepcionCalendario;
    if (!requiresHolidayAuthorization) delete trusted.feriadoAutorizado;
    if (!requiresHalfDayAuthorization) delete trusted.mediaJornadaAutorizada;
    if (
      isAttachmentStorageEnabled() &&
      trusted.cartaCompromisoAdjunta?.dataUrl &&
      !trusted.cartaCompromisoAdjunta.storagePath
    ) {
      trusted.cartaCompromisoAdjunta = await offloadCommitmentLetter(
        trusted.id,
        trusted.cartaCompromisoAdjunta,
      );
    }
    return trusted;
  }));
  const atomic = Boolean(options.requireAtomic || trustedRows.length + deletions.length <= 1 ||
    await cakeOperationNeedsAtomic(db, trustedRows, deletions));
  const result = await writeReservations(db as any, trustedRows, clean, {
    ...options,
    requireAtomic: atomic,
    allowAtomicCreatesWithDeletes: atomic && !options.requireAtomic,
    expectedVersions: Object.fromEntries(
      Object.entries(options.expectedVersions || {}).filter(
        ([id]) => !acknowledged.has(id),
      ),
    ),
    deletedIds: deletions,
    actor: actor.username,
    serverHooks: {
      authorizedHolidayDates,
      manualHalfDays,
      before: async (tx, chunk, current, saved) => {
        const [account, manifest] = await Promise.all([
          tx.get(db.doc(`usuarios_sistema/${accountId(actor.username)}`)),
          tx.get(auditRef),
        ]);
        const fresh = account.exists() ? account.data() : null;
        if (!sessions.acceptsAccount(token, fresh as any))
          throw new ApiFailure(
            401,
            "La cuenta o su contraseña cambió. Inicia sesión nuevamente.",
          );
        const metadata = manifest.data();
        if (
          metadata &&
          (metadata.operationActor !== actor.username ||
            metadata.fingerprint !== fingerprint)
        )
          throw new ApiFailure(409, "El identificador ya está en uso.");
        const known = new Set<string>(metadata?.confirmedIds || []);
        if (chunk.every((id) => known.has(id))) {
          confirmedAudit = metadata;
          return chunk.flatMap((id) =>
            current.has(id) ? [current.get(id)!] : [],
          );
        }
        if (chunk.some((id) => known.has(id)))
          throw new ApiFailure(
            409,
            "Otra sesión confirmó parte de la operación. Reanuda el guardado.",
          );
        for (const id of chunk) {
          const key = deletions.includes(id)
            ? "canDeleteReservations"
            : current.has(id)
              ? "canEditReservations"
              : "canCreateReservations";
          if (!reservationPermission(fresh, key))
            throw new ApiFailure(
              403,
              "Tu cuenta no tiene permiso para esta operación.",
            );
        }
        if (options.allowConflictOverride || options.allowBirthdayLimitOverride || options.auditRestore)
          requireManager(fresh);
        const active = saved.filter((r) =>
          isReservationActiveForAvailability(r, new Set()),
        );
        for (const row of active) {
          if (options.auditRestore) continue;
          const prior = current.get(row.id);
          const sameSlot = !hasReservationOccupancyChange(prior, row);
          const requested = approvalRequests.has(row.id);
          if (row.feriadoAutorizado && !(sameSlot && prior?.feriadoAutorizado === true)) {
            if (!requested) throw new ApiFailure(403, 'El feriado requiere autorización de un Administrador o Coordinador.');
            requireManager(fresh);
          }
          if (row.mediaJornadaAutorizada && !(sameSlot && prior?.mediaJornadaAutorizada === true)) {
            if (!requested) throw new ApiFailure(403, 'La media jornada requiere autorización de un Administrador o Coordinador.');
            requireManager(fresh);
          }
        }
        const birthdayCandidates = active.filter((r) => {
          const orig = current.get(r.id);
          return (
            isBirthdayActivityType(r.tipoActividad) &&
            (!orig ||
              !isReservationActiveForAvailability(orig, new Set()) ||
              !isBirthdayActivityType(orig.tipoActividad) ||
              orig.fecha !== r.fecha)
          );
        });
        const birthdayGuards: Array<{ ref: DocumentReference; revision: number }> = [];
        if (birthdayCandidates.length > 0) {
          const dates = [...new Set(birthdayCandidates.map((r) => r.fecha))].sort();
          // All transaction reads run in parallel before any write; sequential
          // await inside this loop multiplied round-trips for recurring series.
          const refs = dates.map((date) => db.doc(`birthday_day_guards/${date}`));
          const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
          snapshots.forEach((snapshot, index) => {
            birthdayGuards.push({
              ref: refs[index],
              revision: Number(snapshot.get('revision') || 0) + 1,
            });
          });
        }
        if (birthdayCandidates.length > 0 && !options.allowBirthdayLimitOverride) {
          const birthdayDates = [...new Set(birthdayCandidates.map((r) => r.fecha))];
          const affectedDates = new Set(birthdayDates);
          const resultingBirthdays = active.filter((r) =>
            affectedDates.has(r.fecha) && isBirthdayActivityType(r.tipoActividad),
          );
          const existingBirthdayRows: Reservation[] = [];
          for (let i = 0; i < birthdayDates.length; i += 30) {
            const slice = birthdayDates.slice(i, i + 30);
            const snap = await tx.get(db.collection('reservas').where('fecha', 'in', slice));
            snap.docs.forEach((docSnap: any) => {
              existingBirthdayRows.push({ ...docSnap.data(), id: docSnap.id } as Reservation);
            });
          }
          const birthdayViolations = findDailyBirthdayLimitViolations(
            resultingBirthdays,
            existingBirthdayRows,
            { excludeReservationIds: new Set([...chunk, ...deletions]) },
          );
          if (birthdayViolations.length > 0) {
            throw new ApiFailure(409, formatBirthdayLimitMessage(birthdayViolations));
          }
        }
        const activeChangedOccupancy = active.filter((r) =>
          hasReservationOccupancyChange(current.get(r.id), r),
        );
        const needsSpaceConfig = Boolean(
          activationIds.length ||
            options.distributionDate ||
            activeChangedOccupancy.length,
        );
        const spaceConfig = needsSpaceConfig ? await tx.get(db.doc('configuracion_sistema/espacios')) : undefined;
        const configuredSpaces = Array.isArray(spaceConfig?.data()?.data) ? spaceConfig!.data()!.data : SPACES_LIST;
        const activationSet = new Set(activationIds);
        const selectedSpaces: SpaceInfo[] = configuredSpaces.filter((space: SpaceInfo) => activationSet.has(space.id));
        if (activationIds.length) {
          requireManager(fresh);
          if (selectedSpaces.length !== activationIds.length || selectedSpaces.some(space => !active.some(row =>
            getConstituentSpaces(row.espacio).includes(normalizeSpace(space.name)) || normalizeSpace(row.espacio) === normalizeSpace(space.name))))
            throw new ApiFailure(409, 'Los espacios a activar cambiaron o no forman parte del plan. Recalcula la distribución.');
        }
        const activatedSpaces = selectedSpaces.filter(space => space.activo === false);
        const disabledSpaces = getDisabledSpaceNames(configuredSpaces.filter((space: SpaceInfo) => !activationSet.has(space.id)));
        for (const row of activeChangedOccupancy) {
          if (disabledSpaces.has(normalizeSpace(row.espacio)) || getConstituentSpaces(row.espacio).some(name => disabledSpaces.has(name)))
            throw new ApiFailure(409, 'El espacio está desactivado. Elige un espacio activo para reservar o cambiar el horario.');
        }
        for (const row of activeChangedOccupancy) {
          if (!row.horarioExtendidoAutorizado &&
              checkLoanScheduleLimit(row.horaInicio, row.horaFin, row.terminaDiaSiguiente).requiresAuthorization) {
            throw new ApiFailure(403, "El horario extendido requiere autorización de un Administrador o Coordinador.");
          }
        }
        if (
          active.some((r) => {
            const orig = current.get(r.id);
            const changedSlot = hasReservationOccupancyChange(orig, r);
            return (
              (r.feriadoAutorizado && (changedSlot || !orig?.feriadoAutorizado)) ||
              (r.mediaJornadaAutorizada && (changedSlot || !orig?.mediaJornadaAutorizada)) ||
              (r.horarioExtendidoAutorizado &&
                (changedSlot || !orig?.horarioExtendidoAutorizado))
            );
          })
        )
          requireManager(fresh);
        if (
          activeChangedOccupancy.length && !options.allowConflictOverride &&
          findMaintenanceBlockConflicts(
            activeChangedOccupancy,
            // Long blocks starting before the reservation must still match.
            // A single range field avoids the extra index-range read category.
            (await tx.get(db.collection("bloqueos_espacios")
              .where("activo", "==", true)
              .where("fechaFin", ">=", activeChangedOccupancy.reduce((date, r) => r.fecha < date ? r.fecha : date, activeChangedOccupancy[0].fecha)),
            )).docs.map((d: any) => ({ ...d.data(), id: d.id })),
          ).length
        )
          throw new ApiFailure(
            409,
            "El espacio tiene un bloqueo de mantenimiento. No se guardó este grupo.",
          );
        if (options.distributionDate) {
          const spaces = configuredSpaces;
          for (const row of active) {
            const space = spaces.find((s: any) => normalizeSpace(s.name) === normalizeSpace(row.espacio));
            if (!space || !Number.isInteger(row.cantidadParticipantes) || row.cantidadParticipantes! < 1 ||
              space.capacity !== undefined && row.cantidadParticipantes! > space.capacity)
              throw new ApiFailure(409, 'La sala o su capacidad cambió. Recalcula la distribución.');
            if (row.terminaDiaSiguiente || timeToMinutes(row.horaInicio) < REGULAR_LOAN_START_MINUTES || timeToMinutes(row.horaFin) > REGULAR_LOAN_END_MINUTES)
              throw new ApiFailure(400, 'La distribución debe quedar entre 08:30 y 22:00 de la misma jornada.');
            const original = current.get(row.id);
            if (original && original.fecha !== row.fecha) throw new ApiFailure(409, 'La reserva cambió de jornada. Recalcula la distribución.');
            if (original && ['serieRecurrente', 'recurrenteId', 'indiceEnSerie', 'totalEnSerie', 'tipoRecurrencia', 'fechaInicioRecurrencia', 'fechaFinRecurrencia', 'diasSemana'].some(key => (original as any)[key] !== (row as any)[key]))
              throw new ApiFailure(400, 'La distribución solo puede modificar las ocurrencias seleccionadas, conservando la serie.');
          }
          const previousDay = new Date(Date.parse(`${options.distributionDate}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
          const agenda = await tx.get(db.collection('reservas').where('fecha', '>=', previousDay).where('fecha', '<=', options.distributionDate));
          if (findReservationConflicts(active, agenda.docs.map((doc: any) => ({ ...doc.data(), id: doc.id })), { excludeReservationIds: new Set(chunk), allowCandidateSelfConflicts: false }).length)
            throw new ApiFailure(409, 'Conflicto en la agenda actual. Recalcula la distribución.');
        }
        const commitEquipment = await prepareEquipmentAllocation(db, tx.__native || tx, current, saved, chunk);
        saved.forEach((r) => {
          r.createdBy =
            current.get(r.id)?.createdBy || actor.name || actor.username;
        });
        const commitCakes = await prepareCakeAllocation(db, tx.__native || tx, current, saved, chunk, operationId, atomic, Boolean(options.auditRestore), fresh.name || actor.username);
        const changedSaved = saved.filter((r) => {
          const orig = current.get(r.id);
          return (
            !orig ||
            Boolean(options.auditRestore) ||
            orig.restoredStateVersion !== undefined ||
            hasReservationMaterialChange(orig, r, clean)
          );
        });
        const auditSaved =
          changedSaved.length || deletions.length ? changedSaved : saved;
        const auditChangedIds = new Set([
          ...auditSaved.map((r) => r.id),
          ...deletions.filter((id) => chunk.includes(id)),
        ]);
        const payload = JSON.stringify({
          previousState: chunk.flatMap((id) =>
            auditChangedIds.has(id) && current.has(id) ? [current.get(id)] : [],
          ),
          newState: auditSaved,
        });
        // A small, single-transaction operation needs only the manifest write.
        // Keep large/multi-chunk snapshots in parts so audit listeners stay light.
        const inlineSnapshot = !metadata &&
          chunk.length === trustedRows.length + deletions.length && Buffer.byteLength(payload) <= 16_000;
        const pieces = inlineSnapshot ? [] : splitBackupPayload(payload, 700000);
        // Operation pieces are JSON fragments; readAudit joins each committed chunk.
        // Keep one JSON object per piece by using a separate array of rows when large.

        if (
          Buffer.byteLength(payload) +
            Buffer.byteLength(JSON.stringify(saved)) >
          8000000
        )
          throw new ApiFailure(
            413,
            "La operación excede el tamaño transaccional seguro.",
          );
        const key = hash(chunk).slice(0, 24),
          confirmedIds = [...known, ...chunk];
        const description =
          metadata?.description ||
          (options.distributionDate ? `Distribución de salas y montaje para ${options.distributionDate}${activatedSpaces.length ? `; activados: ${activatedSpaces.map(space => space.name).join(', ')}` : ''}` : '') ||
          (options.auditRestore
            ? "Restauración confirmada"
            : deletions.length
              ? "Eliminación confirmada"
              : saved.some((r) => r.reemplazaReservaId && !current.has(r.id))
                ? "Reemplazada solo una sesión con una actividad excepcional"
                : saved.some(
                      (r) =>
                        current.has(r.id) &&
                        ["fecha", "horaInicio", "horaFin"].some(
                          (k) =>
                            (r as any)[k] !== (current.get(r.id) as any)[k],
                        ),
                    )
                  ? "Movidas reservas con verificación de versiones y disponibilidad"
                  : options.intent === "create"
                    ? "Creación confirmada"
                    : "Guardado confirmado (incluye recuperación)");
        const primaryRow =
          auditSaved[0] ||
          saved[0] ||
          (deletions[0] ? current.get(deletions[0]) : undefined);
        const entry = {
          id: auditRef.id,
          timestamp: metadata?.timestamp || new Date().toISOString(),
          user: actor.name || actor.username,
          userRole: fresh.role,
          actorType,
          ...(automationRuleId ? { automationRuleId } : {}),
          action:
            deletions.length && !rows.length
              ? "DELETE_BATCH"
              : metadata?.action === "UPDATE" || current.size
                ? "UPDATE"
                : rows.length > 1
                  ? "BULK_IMPORT"
                  : "CREATE",
          description,
          reservaId: rows[0]?.id || deletions[0] || operationId,
          ...(primaryRow
            ? {
                reservaTitle: primaryRow.tipoActividad || primaryRow.descripcion,
                reservaFecha: primaryRow.fecha,
                reservaEspacio: primaryRow.espacio,
                reservaHorario: `${primaryRow.horaInicio} - ${primaryRow.horaFin}`,
                reservaResponsable: primaryRow.responsable,
              }
            : {}),
          affectedCount: confirmedIds.length,
          isReverted: false,
          snapshotVersion: 2,
          operationActor: actor.username,
          fingerprint,
          confirmedIds,
          ...(activatedSpaces.length ? { activatedSpaces: activatedSpaces.map(({ id, name }) => ({ id, name })) } : {}),
          ...(inlineSnapshot ? JSON.parse(payload) : {
            operationParts: [
              ...(metadata?.operationParts || []),
              { keys: pieces.map((_, i) => `${key}_${i}`) },
            ],
          }),
        };
        if (Buffer.byteLength(JSON.stringify(entry)) > 900000)
          throw new ApiFailure(
            413,
            "La operación contiene demasiados registros. Divide la importación.",
          );
        return () => {
          for (const { ref, revision } of birthdayGuards) tx.set(ref, { revision });
          commitEquipment();
          commitCakes?.();
          if (activatedSpaces.length) tx.set(db.doc('configuracion_sistema/espacios'), {
            data: configuredSpaces.map((space: SpaceInfo) => activationSet.has(space.id) ? { ...space, activo: true } : space),
            updatedAt: new Date().toISOString(),
          }, { merge: true });
          pieces.forEach((payload, i) =>
            tx.set(db.doc(`audit_logs/${auditRef.id}/partes/${key}_${i}`), {
              payload,
            }),
          );
          tx.set(auditRef, clean(entry));
          confirmedAudit = clean(entry);
        };
      },
    },
  }).catch(error => {
    if (error instanceof ReservationWriteError && acknowledged.size) {
      error.discardPending = false;
      error.result.confirmedIds = [...new Set([...acknowledged, ...error.result.confirmedIds])];
    }
    throw error;
  });
  const acknowledgedRows = rows.filter((r) => acknowledged.has(r.id));
  const previousRows = acknowledgedRows.length > 0
    ? await (async () => {
        const refs = acknowledgedRows.map((r) => db.doc(`reservas/${r.id}`));
        return typeof db.getAll === "function"
          ? db.getAll(...refs)
          : Promise.all(refs.map((ref) => ref.get()));
      })()
    : [];
  result.reservations.push(
    ...previousRows
      .filter((s) => s.exists)
      .map((s) => ({ ...s.data(), id: s.id }) as Reservation),
  );
  result.confirmedIds = [...acknowledged, ...result.confirmedIds];
  result.deletedIds = [
    ...(options.deletedIds || []).filter((id) => acknowledged.has(id)),
    ...result.deletedIds,
  ];
  // The manifest is already confirmed by the transaction (or durable receipt).
  // Returning it avoids a second post-commit read for the API response.
  return { ...result, auditEntry: auditSummary(confirmedAudit) };
}

export function registerReservationApi(
  app: Express,
  db: Firestore,
  sessions: AppSessions,
  securityAudit?: SecurityAuditLogger,
) {
  registerDistributionPlanningApi(app, db, sessions);
  app.post(
    "/api/reservations/attachment/download",
    sessions.requireAuth,
    async (req, res) => {
      try {
        const reservationId = req.body?.reservationId;
        if (typeof reservationId !== "string" || !/^[\w-]{1,128}$/.test(reservationId)) {
          throw new ApiFailure(400, "Identificador de reserva no válido.");
        }
        const snap = await db.doc(`reservas/${reservationId}`).get();
        if (!snap.exists) {
          throw new ApiFailure(404, "No se encontró la reserva.");
        }
        const attachment = snap.get("cartaCompromisoAdjunta");
        if (!attachment || typeof attachment !== "object") {
          throw new ApiFailure(404, "La reserva no tiene carta de compromiso adjunta.");
        }
        if (typeof attachment.storagePath === "string" && attachment.storagePath) {
          const dataUrl = await downloadCommitmentLetterAsDataUrl(
            attachment.storagePath,
            attachment.type || "application/pdf",
          );
          res.set("Cache-Control", "no-store").json({
            success: true,
            attachment: { ...attachment, dataUrl },
          });
          return;
        }
        if (typeof attachment.dataUrl === "string" && attachment.dataUrl) {
          res.set("Cache-Control", "no-store").json({
            success: true,
            attachment,
          });
          return;
        }
        throw new ApiFailure(404, "El archivo adjunto no está disponible.");
      } catch (error) {
        apiError(res, error);
      }
    },
  );
  app.post(
    "/api/reservations/group",
    sessions.requireAuth,
    async (req, res) => {
      try {
        const actor = req.user;
        requireManager(actor);
        const group = req.body.group;
        if (
          !group ||
          !/^SER_[\w-]{1,150}$/.test(group.seriesId) ||
          !Array.isArray(group.reservations) ||
          group.reservations.length === 0 ||
          group.reservations.length > 500 ||
          group.reservations.some(
            (r: any) => typeof r?.id !== "string" || !/^[\w-]{1,128}$/.test(r.id),
          )
        )
          throw new ApiFailure(400, "Grupo no válido.");
        const changed = await applyIndependentReservationGroup(
          db as any,
          group,
          actor.name || actor.username,
          async (tx) => {
            const snapshot = await tx.get(
                db.doc(`usuarios_sistema/${accountId(actor.username)}`),
              ),
              user = snapshot.data();
            if (!sessions.acceptsAccount(req.get("authorization") || "", user))
              throw new ApiFailure(401, "La sesión cambió.");
            if (!reservationPermission(user, "canEditReservations"))
              throw new ApiFailure(403, "No tienes permiso para editar.");
            requireManager(user);
          },
        );
        res.json({ success: true, changed });
      } catch (error) {
        apiError(res, error);
      }
    },
  );
  app.post('/api/reservations/cake-stock', sessions.requireAuth, async (_req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json(await readCakeStock(db));
    } catch (error) {
      apiError(res, error);
    }
  });
  app.post('/api/reservations/cake-stock/adjust', sessions.requireAuth, async (req, res) => {
    try {
      const actor = req.user;
      requireManager(actor);
      const { delta, operationId, reason } = req.body || {};
      if (!Number.isSafeInteger(delta) || delta === 0 || typeof operationId !== 'string' ||
          !/^[\w-]{1,100}$/.test(operationId) || typeof reason !== 'string' || reason.trim().length > 300)
        throw new ApiFailure(400, 'Indica una cantidad entera y escribe un motivo de hasta 300 caracteres si corresponde.');
      const stock = await adjustCakeStock(db, operationId, { delta, reason: reason.trim(), actor: actor.name || actor.username }, async tx => {
        const account = (await tx.get(db.doc(`usuarios_sistema/${accountId(actor.username)}`))).data();
        if (!sessions.acceptsAccount(req.get('authorization') || '', account as any))
          throw new ApiFailure(401, 'La sesión cambió. Vuelve a iniciar sesión.');
        requireManager(account);
      });
      res.set('Cache-Control', 'no-store').json(stock);
    } catch (error) {
      apiError(res, error);
    }
  });
  app.post(
    "/api/reservations/commit",
    sessions.requireAuth,
    async (req: Request, res: Response) => {
      const streaming = req.get("accept") === "application/x-ndjson";
      const reply = (body: any) =>
        streaming ? res.end(JSON.stringify(body) + "\n") : res.json(body);
      try {
        const parsed = reservationCommitBody.safeParse(req.body);
        if (!parsed.success) {
          const field = parsed.error.issues[0]?.path.join('.');
          const message = parsed.error.issues[0]?.message;
          throw new ApiFailure(400, field ? `Revisa ${field}. ${message}` : "Operación no válida.");
        }
        const { reservations: rows } = parsed.data;
        // Existing options still pass through their operation-specific validation below.
        const input = req.body.options || {};
        const actor = req.user;
        const token = req.get("authorization") || "";
        let options: CommitWriteOptions = {
          operationId: input.operationId,
          deletedIds: input.deletedIds,
          expectedVersions: input.expectedVersions,
          intent: input.intent,
          requireAtomic: !!input.requireAtomic,
          allowConflictOverride: !!input.allowConflictOverride,
          allowBirthdayLimitOverride: !!input.allowBirthdayLimitOverride,
          distributionDate: input.distributionDate,
          activateSpaceIds: input.activateSpaceIds,
          actorType: parseAuditActorType(input.actorType),
          automationRuleId: parseAutomationRuleId(input.automationRuleId),
        };
        let targets = rows as unknown as Reservation[];
        if (input.restoreLogId) {
          requireManager(actor);
          if (!/^[\w-]{1,180}$/.test(input.restoreLogId))
            throw new ApiFailure(400, "Registro no válido.");
          const entry = await readAudit(db, input.restoreLogId);
          if (entry.isReverted) {
            reply({
              success: true,
              result: {
                operationId: `RESTORE_${entry.id}`,
                confirmedIds: [],
                deletedIds: [],
                pendingIds: [],
                reservations: [],
              },
            });
            return;
          }
          const current = new Map<string, Reservation>();
          const uniqueIds = [
            ...new Set(
              [
                ...auditStateRows(entry.previousState),
                ...auditStateRows(entry.newState),
              ].map((r) => r.id),
            ),
          ];
          if (uniqueIds.length > 0) {
            const refs = uniqueIds.map((id) => db.doc(`reservas/${id}`));
            const snaps = typeof db.getAll === "function"
              ? await db.getAll(...refs)
              : await Promise.all(refs.map((ref) => ref.get()));
            uniqueIds.forEach((id, idx) => {
              const s = snaps[idx];
              if (s?.exists) current.set(id, { ...s.data(), id } as Reservation);
            });
          }
          const plan = buildAuditRestorePlan(entry, current),
            timestamp = new Date().toISOString();
          targets = plan.reservations;
          options = {
            operationId: `RESTORE_${entry.id}`,
            requireAtomic: true,
            expectedVersions: plan.expectedVersions,
            deletedIds: plan.deletedIds,
            auditRestore: {
              logId: entry.id,
              timestamp,
              actor: actor.name,
              log: {
                id: `AUDIT_RESTORE_${entry.id}`,
                timestamp,
                user: actor.name,
                userRole: actor.role,
                actorType: 'user',
                action: "RESTORE",
                description: "Restauración transaccional",
                reservaId: entry.reservaId,
                affectedCount: plan.affectedCount,
                isReverted: false,
              },
            },
          };
        }
        if (streaming) {
          res.set({
            "Content-Type": "application/x-ndjson",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
          });
          res.flushHeaders();
        }
        options.onProgress = (progress) => {
          if (res.destroyed && progress.pendingIds.length)
            throw new Error("La conexión se cerró. Reanuda el guardado.");
          if (streaming && !res.destroyed)
            res.write(JSON.stringify({ progress }) + "\n");
        };
        const { auditEntry, ...result } = await commitTrusted(
          db,
          sessions,
          token,
          actor,
          targets,
          options,
        );
        if ((options.deletedIds?.length || 0) >= 20) {
          void securityAudit?.log({
            eventType: 'MASS_DELETION',
            actor: actor.username,
            actorRole: actor.role,
            target: options.operationId,
            outcome: 'success',
            ip: extractClientIp(req),
            correlationId: req.correlationId,
            details: { deletedCount: result.deletedIds?.length || options.deletedIds?.length },
          });
        }
        reply({
          success: true,
          result,
          auditEntry,
        });
      } catch (error) {
        if (error instanceof ReservationWriteError) {
          reply({ success: true, error: error.message, result: error.result, discardPending: error.discardPending });
        } else if (streaming && res.headersSent)
          reply({ success: false, error: (error as Error).message, status: (error as any).status || 500 });
        else apiError(res, error);
      }
    },
  );
  app.post("/api/audit/record", sessions.requireAuth, async (req, res) => {
    try {
      const actor = req.user;
      requireManager(actor);
      if (req.body.previousState !== undefined || req.body.newState !== undefined)
        throw new ApiFailure(
          400,
          "Los snapshots se generan al confirmar las reservas.",
        );
      const action = req.body.action;
      if (
        ![
          "BACKUP_CREATED",
          "BACKUP_RESTORED",
          "SYSTEM_SYNC",
          "DATA_EXPORTED",
          "AUTOMATION_EXECUTION",
          "AUTOMATION_CONTROL",
        ].includes(action)
      )
        throw new ApiFailure(400, "Acción no válida.");
      const actorType = parseAuditActorType(req.body.actorType);
      const automationRuleId = parseAutomationRuleId(req.body.automationRuleId);
      const safeDescription = redactAutomationText(String(req.body.description || "")).slice(0, 500);
      const safeReservaId = String(req.body.reservaId || automationRuleId || "").trim().slice(0, 180);
      const id = `AUDIT_META_${randomUUID()}`,
        entry = {
          id,
          timestamp: new Date().toISOString(),
          action,
          user: actor.name || actor.username,
          userRole: actor.role,
          actorType,
          ...(automationRuleId ? { automationRuleId } : {}),
          description: safeDescription,
          reservaId: safeReservaId,
          isReverted: false,
        };
      await db.doc(`audit_logs/${id}`).set(entry);
      if (action === "DATA_EXPORTED") {
        void securityAudit?.log({
          eventType: 'DATA_EXPORTED',
          actor: actor.username,
          actorRole: actor.role,
          target: entry.reservaId || 'csv_export',
          outcome: 'success',
          ip: extractClientIp(req),
          correlationId: req.correlationId,
          details: { description: entry.description },
        });
      }
      res.json({ success: true, entry });
    } catch (error) {
      apiError(res, error);
    }
  });
}

function auditSummary(data: any) {
  if (!data) return null;
  const { fingerprint, operationActor, confirmedIds, ...entry } = data;
  return entry;
}
