import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type {
  AuditChangeLogEntry,
  EquipmentItem,
  Reservation,
  SpaceBlock,
  SpaceInfo,
} from '../../../src/types';
import type { AuthUser } from '../../../src/services/authService';
import { validateReservationBusinessRules } from '../../../src/utils/businessRulesEngine';
import { isReservationPermissionAdmin, reservationPermission } from '../../../src/utils/userPermissions';
import {
  CAKE_CAPACITY,
  isCakeDate,
  isMunicipalActivity,
} from '../../../src/utils/reservationCakes';
import { buildAuditRestorePlan } from '../../../src/utils/auditRestore';
import { getChileLocalDateString } from '../../../src/utils/dateUtils';
import { hashPassword, verifyPassword } from '../../../server/passwords';
import { SlidingWindowRateLimiter } from '../../../server/rateLimiter';
import { SecurityAuditLogger } from '../../../server/securityAudit';
import { isPurgeableScheduleSlot } from '../../../server/scheduleSlotCleanup';
import { buildAutomationAuditEntry } from '../../../server/automationAudit';
import type { E2ERunContext } from './e2eSuite';
import {
  SYNTHETIC_SPACES,
  SYNTHETIC_USERS,
  cloneSyntheticEquipment,
} from './syntheticFixtures';

const WORKSPACE_ROOT = path.resolve('.');

export function createE2ERunContext(): E2ERunContext {
  const tempDirs: string[] = [];
  const cleanups: Array<() => void> = [];

  return {
    createTempDir(prefix = 'calendario-e2e-') {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
      tempDirs.push(dir);
      return dir;
    },
    readWorkspaceFile(relPath: string) {
      return fs.readFileSync(path.resolve(WORKSPACE_ROOT, relPath), 'utf8');
    },
    workspaceFileExists(relPath: string) {
      return fs.existsSync(path.resolve(WORKSPACE_ROOT, relPath));
    },
    registerCleanup(fn: () => void) {
      cleanups.push(fn);
    },
    cleanup() {
      while (cleanups.length > 0) {
        const fn = cleanups.pop();
        try {
          fn?.();
        } catch {
          // ignore cleanup failures
        }
      }
      while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
          try {
            fs.rmSync(dir, { recursive: true, force: true });
          } catch {
            // ignore temp cleanup errors
          }
        }
      }
    },
  };
}

export interface OpportunityMatrixRow {
  modulo: string;
  proceso: string;
  frecuencia: string;
  tiempoManual: string;
  complejidad: string;
  riesgo: string;
  automatizacionPropuesta: string;
  nivelAutomatizacion: string;
  tiempoOptimizado: string;
  ahorroEstimado: string;
  ahorroComprobado: string;
  intervencionHumana: string;
  estado: string;
}

export const EXPECTED_MATRIX_COLUMNS = [
  'Módulo',
  'Proceso',
  'Frecuencia',
  'Tiempo manual',
  'Complejidad',
  'Riesgo',
  'Automatización propuesta',
  'Nivel de automatización',
  'Tiempo optimizado',
  'Ahorro estimado',
  'Ahorro comprobado',
  'Intervención humana',
  'Estado',
] as const;

export function parseMarkdownOpportunityMatrix(markdown: string): {
  headers: string[];
  rows: OpportunityMatrixRow[];
} {
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('|')) continue;
    const rawHeaders = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (
      rawHeaders.length === 13 &&
      rawHeaders[0].toLowerCase().includes('módulo') &&
      rawHeaders[12].toLowerCase().includes('estado')
    ) {
      const separator = lines[i + 1]?.trim() || '';
      if (!separator.startsWith('|') || !separator.includes('---')) continue;
      const rows: OpportunityMatrixRow[] = [];
      for (let j = i + 2; j < lines.length; j++) {
        const rowLine = lines[j].trim();
        if (!rowLine.startsWith('|')) break;
        const cells = rowLine
          .split('|')
          .slice(1, -1)
          .map((c) => c.trim());
        if (cells.length !== 13) continue;
        rows.push({
          modulo: cells[0],
          proceso: cells[1],
          frecuencia: cells[2],
          tiempoManual: cells[3],
          complejidad: cells[4],
          riesgo: cells[5],
          automatizacionPropuesta: cells[6],
          nivelAutomatizacion: cells[7],
          tiempoOptimizado: cells[8],
          ahorroEstimado: cells[9],
          ahorroComprobado: cells[10],
          intervencionHumana: cells[11],
          estado: cells[12],
        });
      }
      return { headers: rawHeaders, rows };
    }
  }
  return { headers: [], rows: [] };
}

export interface InMemoryUserRecord extends AuthUser {
  passwordHash: string;
  sessionVersion: number;
}

export interface InMemorySession {
  token: string;
  jti: string;
  username: string;
  sessionVersion: number;
}

export interface InMemoryBackup {
  id: string;
  protected: boolean;
  createdBy: string;
  payload: string;
}

export interface InMemoryCakeOutboxItem {
  id: string;
  reservaId: string;
  cantidadTortas: number;
  fecha: string;
}

export interface InMemoryScheduleSlot {
  id: string;
  fecha: string;
  bookings: Array<{ id: string; startMin: number; endMin: number }>;
}

export interface InMemoryCommitResult {
  status: number;
  success: boolean;
  error?: string;
  code?: string;
  saved?: Reservation[];
  auditEntry?: AuditChangeLogEntry;
  auditPartsCount?: number;
  cakeAvailable?: number;
}

// The audit endpoint also records exports, which are not restorable reservation changes.
export type ExportAuditEntry = Omit<AuditChangeLogEntry, 'action'> & { action: 'DATA_EXPORTED' };

export class InMemoryServerHarness {
  readonly reservations = new Map<string, Reservation>();
  readonly scheduleSlots = new Map<string, InMemoryScheduleSlot>();
  readonly spaceBlocks = new Map<string, SpaceBlock>();
  readonly spaces: SpaceInfo[] = SYNTHETIC_SPACES.map((s) => ({ ...s }));
  readonly equipment: EquipmentItem[] = cloneSyntheticEquipment();
  readonly auditLogs: (AuditChangeLogEntry | ExportAuditEntry)[] = [];
  readonly auditParts = new Map<string, string[]>();
  readonly securityAuditLogger = new SecurityAuditLogger(null);
  readonly rateLimiter = new SlidingWindowRateLimiter(200);
  readonly users = new Map<string, InMemoryUserRecord>();
  readonly sessions = new Map<string, InMemorySession>();
  readonly revokedJtis = new Set<string>();
  readonly idempotencyOps = new Map<string, { payloadHash: string; result: InMemoryCommitResult }>();
  readonly backups = new Map<string, InMemoryBackup>();
  readonly cakeMailOutbox: InMemoryCakeOutboxItem[] = [];
  readonly activeViewsByUser = new Map<string, Set<string>>();

  cakeStock: { capacity: number; available: number } = {
    capacity: CAKE_CAPACITY,
    available: CAKE_CAPACITY,
  };

  async seedDefaultUsers(): Promise<void> {
    const entries = Object.values(SYNTHETIC_USERS);
    const defaultHash = await hashPassword('ClaveSinteticaSegura#2026');
    for (const u of entries) {
      this.users.set(u.username.toLowerCase(), {
        ...u,
        passwordHash: defaultHash,
        sessionVersion: 1,
      });
    }
  }

  async login(
    username: string,
    password: string,
    ip = '198.51.100.10',
    nowMs = Date.now()
  ): Promise<{ status: number; token?: string; user?: AuthUser; error?: string; retryAfterSeconds?: number }> {
    const key = `${ip}:${username.toLowerCase()}`;
    const limit = this.rateLimiter.check(key, 5, 60_000, nowMs);
    if (!limit.allowed) {
      await this.securityAuditLogger.log({
        eventType: 'AUTH_LOGIN_LOCKOUT',
        actor: username,
        outcome: 'blocked',
        ip,
      });
      return {
        status: 429,
        error: 'Demasiados intentos.',
        retryAfterSeconds: limit.retryAfterSeconds,
      };
    }

    const record = this.users.get(username.toLowerCase());
    if (!record || !(await verifyPassword(password, record.passwordHash))) {
      await this.securityAuditLogger.log({
        eventType: 'AUTH_LOGIN_FAILURE',
        actor: username,
        outcome: 'failure',
        ip,
        details: { password },
      });
      return { status: 401, error: 'Credenciales inválidas.' };
    }

    const jti = randomUUID();
    const token = `e2e.${Buffer.from(JSON.stringify({ u: record.username, jti, sv: record.sessionVersion })).toString('base64url')}`;
    this.sessions.set(token, {
      token,
      jti,
      username: record.username,
      sessionVersion: record.sessionVersion,
    });
    const { passwordHash: _ph, sessionVersion: _sv, ...publicUser } = record;
    return { status: 200, token, user: publicUser };
  }

  authenticate(token?: string): { status: number; user?: InMemoryUserRecord; session?: InMemorySession; error?: string } {
    if (!token) return { status: 401, error: 'Token requerido.' };
    const session = this.sessions.get(token);
    if (!session || this.revokedJtis.has(session.jti)) {
      return { status: 401, error: 'Sesión revocada o expirada.' };
    }
    const user = this.users.get(session.username.toLowerCase());
    if (!user || user.sessionVersion !== session.sessionVersion) {
      return { status: 401, error: 'Sesión invalidada por cambio de privilegios.' };
    }
    return { status: 200, user, session };
  }

  logout(token: string): { status: number } {
    const auth = this.authenticate(token);
    if (auth.status !== 200 || !auth.session) return { status: 401 };
    this.revokedJtis.add(auth.session.jti);
    this.sessions.delete(token);
    return { status: 200 };
  }

  async changeUserPassword(
    token: string,
    targetUsername: string,
    newPassword: string
  ): Promise<{ status: number; error?: string }> {
    const auth = this.authenticate(token);
    if (auth.status !== 200 || !auth.user) return { status: 401, error: auth.error };
    const target = this.users.get(targetUsername.toLowerCase());
    if (!target) return { status: 404, error: 'Usuario no encontrado.' };
    if (target.username.toLowerCase() === 'cristian shute' && !isReservationPermissionAdmin(auth.user)) {
      await this.securityAuditLogger.log({
        eventType: 'ACCESS_DENIED',
        actor: auth.user.username,
        outcome: 'denied',
        details: { reason: 'PRIVILEGE_ESCALATION_BLOCKED', targetUsername },
      });
      return { status: 403, error: 'Solo Cristian Shute puede modificar la contraseña de su cuenta protegida.' };
    }
    const isManager = auth.user.role === 'Administrador' || auth.user.role === 'Coordinador';
    if (!isManager && auth.user.username.toLowerCase() !== target.username.toLowerCase()) {
      return { status: 403, error: 'Sin permiso para cambiar esta contraseña.' };
    }
    target.passwordHash = await hashPassword(newPassword);
    target.sessionVersion += 1;
    return { status: 200 };
  }

  saveUserPermissionsOrRole(
    token: string,
    targetUsername: string,
    patch: Partial<Pick<AuthUser, 'role' | 'canCreateReservations' | 'canEditReservations' | 'canDeleteReservations'>>
  ): { status: number; error?: string; user?: InMemoryUserRecord } {
    const auth = this.authenticate(token);
    if (auth.status !== 200 || !auth.user) return { status: 401, error: auth.error };
    const isManager = auth.user.role === 'Administrador' || auth.user.role === 'Coordinador';
    if (!isManager) return { status: 403, error: 'Requiere rol Administrador o Coordinador.' };
    const target = this.users.get(targetUsername.toLowerCase());
    if (!target) return { status: 404, error: 'Usuario no encontrado.' };

    const touchesReservationPerm =
      patch.canCreateReservations !== undefined ||
      patch.canEditReservations !== undefined ||
      patch.canDeleteReservations !== undefined;
    if (touchesReservationPerm && !isReservationPermissionAdmin(auth.user)) {
      return { status: 403, error: 'Solo Cristian Shute puede modificar permisos de reservas.' };
    }
    if (patch.role !== undefined && patch.role !== target.role) {
      target.role = patch.role;
      target.sessionVersion += 1;
    }
    if (patch.canCreateReservations !== undefined) target.canCreateReservations = patch.canCreateReservations;
    if (patch.canEditReservations !== undefined) target.canEditReservations = patch.canEditReservations;
    if (patch.canDeleteReservations !== undefined) target.canDeleteReservations = patch.canDeleteReservations;
    return { status: 200, user: target };
  }

  protectOrDeleteBackup(
    token: string,
    backupId: string,
    action: 'protect' | 'delete'
  ): { status: number; error?: string } {
    const auth = this.authenticate(token);
    if (auth.status !== 200 || !auth.user) return { status: 401, error: auth.error };
    if (!isReservationPermissionAdmin(auth.user)) {
      return { status: 403, error: 'Solo Cristian Shute puede proteger o eliminar respaldos.' };
    }
    const backup = this.backups.get(backupId);
    if (!backup) return { status: 404, error: 'Respaldo no encontrado.' };
    if (action === 'protect') {
      backup.protected = true;
      return { status: 200 };
    }
    if (backup.protected) {
      return { status: 409, error: 'No se puede eliminar un respaldo protegido.' };
    }
    this.backups.delete(backupId);
    return { status: 200 };
  }

  listenBatch(
    token: string,
    queries: readonly { viewKey?: string; collection: string }[]
  ): { status: number; error?: string; queryCount?: number } {
    const auth = this.authenticate(token);
    if (auth.status !== 200 || !auth.user) return { status: 401, error: auth.error };
    if (!Array.isArray(queries) || queries.length === 0 || queries.length > 50) {
      return { status: 400, error: 'listen-batch admite entre 1 y 50 consultas.' };
    }
    const userViews = this.activeViewsByUser.get(auth.user.username) || new Set<string>();
    for (const q of queries) {
      if (q.viewKey) {
        userViews.add(q.viewKey);
      }
    }
    if (userViews.size > 25) {
      return { status: 429, error: 'Límite máximo de 25 vistas activas por usuario excedido.' };
    }
    this.activeViewsByUser.set(auth.user.username, userViews);
    return { status: 200, queryCount: queries.length };
  }

  adjustCakeStock(token: string, delta: number): { status: number; available?: number; error?: string } {
    const auth = this.authenticate(token);
    if (auth.status !== 200 || !auth.user) return { status: 401, error: auth.error };
    const isManager = auth.user.role === 'Administrador' || auth.user.role === 'Coordinador';
    if (!isManager) return { status: 403, error: 'Requiere rol Administrador o Coordinador.' };
    const next = this.cakeStock.available + delta;
    if (next < 0 || next > this.cakeStock.capacity) {
      return { status: 409, error: 'Stock de tortas fuera de rango.' };
    }
    this.cakeStock.available = next;
    return { status: 200, available: next };
  }

  commitReservations(
    token: string,
    params: {
      operationId?: string;
      reservations: Reservation[];
      mode?: 'create' | 'edit' | 'import' | 'move';
      expectedVersions?: Record<string, number>;
      allowConflictOverride?: boolean;
      allowBirthdayLimitOverride?: boolean;
      allowHolidayOverride?: boolean;
      allowExtensionOverride?: boolean;
      allowDeletedRestore?: boolean;
      action?: AuditChangeLogEntry['action'];
      description?: string;
      actorType?: 'user' | 'system';
      automationRuleId?: string;
      activateSpaceIds?: string[];
    }
  ): InMemoryCommitResult {
    const auth = this.authenticate(token);
    if (auth.status !== 200 || !auth.user) {
      return { status: 401, success: false, error: auth.error };
    }

    const opId = params.operationId ? `AUDIT_OP_${params.operationId}` : undefined;
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ reservations: params.reservations, mode: params.mode, action: params.action }))
      .digest('hex');

    if (opId && this.idempotencyOps.has(opId)) {
      const existingOp = this.idempotencyOps.get(opId)!;
      if (existingOp.payloadHash !== payloadHash) {
        return { status: 409, success: false, error: 'El identificador ya pertenece a otra operación.' };
      }
      return existingOp.result;
    }

    if (params.reservations.length > 450) {
      return { status: 413, success: false, error: 'Límite atómico de 450 escrituras excedido.' };
    }

    // Role & granular permission check
    const mode = params.mode || 'create';
    if (mode === 'create' && !reservationPermission(auth.user, 'canCreateReservations')) {
      return { status: 403, success: false, error: 'Sin permiso canCreateReservations.' };
    }
    if ((mode === 'edit' || mode === 'move') && !reservationPermission(auth.user, 'canEditReservations')) {
      return { status: 403, success: false, error: 'Sin permiso canEditReservations.' };
    }

    // Version check
    if (params.expectedVersions) {
      for (const [id, expected] of Object.entries(params.expectedVersions)) {
        const live = this.reservations.get(id);
        const liveVer = live ? live.version || 0 : -1;
        if (liveVer !== expected) {
          return {
            status: 409,
            success: false,
            code: 'VERSION_CONFLICT',
            error: 'La reserva cambió por otro usuario.',
          };
        }
      }
    }

    // Space activation if requested (Manager only)
    const spacesSnapshot = this.spaces.map((s) => ({ ...s }));
    if (params.activateSpaceIds && params.activateSpaceIds.length > 0) {
      const isManager = auth.user.role === 'Administrador' || auth.user.role === 'Coordinador';
      if (!isManager) {
        return { status: 403, success: false, error: 'Solo Administrador o Coordinador puede activar salas.' };
      }
      for (const spaceId of params.activateSpaceIds) {
        const found = spacesSnapshot.find((s) => s.id === spaceId || s.name === spaceId);
        if (found) found.activo = true;
      }
    }

    // Business rules engine check
    const brResult = validateReservationBusinessRules({
      candidates: params.reservations,
      existingReservations: [...this.reservations.values()],
      spaces: spacesSnapshot,
      spaceBlocks: [...this.spaceBlocks.values()],
      equipmentCatalog: this.equipment,
      user: auth.user,
      mode,
      allowConflictOverride: params.allowConflictOverride,
      allowBirthdayLimitOverride: params.allowBirthdayLimitOverride,
      allowHolidayOverride: params.allowHolidayOverride,
      allowExtensionOverride: params.allowExtensionOverride,
      allowDeletedRestore: params.allowDeletedRestore,
    });

    if (!brResult.valid) {
      const firstErr = brResult.errors[0];
      const isAuthErr = firstErr.code.includes('MANAGER_REQUIRED') || firstErr.code.includes('PERMISSION_DENIED');
      const isConflict = firstErr.code.includes('CONFLICT') || firstErr.code.includes('LIMIT') || firstErr.code.includes('STOCK') || firstErr.code === 'SPACE_DISABLED';
      return {
        status: isAuthErr ? 403 : isConflict ? 409 : 400,
        success: false,
        code: firstErr.code,
        error: firstErr.message,
      };
    }

    // Cake validation
    let cakeDelta = 0;
    const seriesDateKeys = new Set<string>();
    for (const cand of params.reservations) {
      const prev = this.reservations.get(cand.id);
      const prevCakes = prev && prev.estado === 'activa' ? Number(prev.cantidadTortas || 0) : 0;
      const nextCakes = cand.estado === 'activa' ? Number(cand.cantidadTortas || 0) : 0;
      if (nextCakes > 0) {
        if (!isMunicipalActivity(cand.tipoActividad)) {
          return { status: 400, success: false, error: 'Las tortas solo aplican a ACTIVIDAD MUNICIPAL.' };
        }
        if (!isCakeDate(cand.fecha)) {
          return { status: 400, success: false, error: 'Fecha fuera de la temporada vigente de tortas.' };
        }
        const seriesKey = cand.serieRecurrente || cand.recurrenteId;
        if (seriesKey) {
          const composite = `${seriesKey}|${cand.fecha}`;
          if (seriesDateKeys.has(composite)) {
            return { status: 409, success: false, error: 'Máximo 1 asignación de tortas por fecha en la serie.' };
          }
          seriesDateKeys.add(composite);
        }
      }
      cakeDelta += nextCakes - prevCakes;
    }

    if (cakeDelta > this.cakeStock.available) {
      return { status: 409, success: false, error: 'Stock insuficiente de tortas municipales.' };
    }

    // Commit state atomically
    if (params.activateSpaceIds && params.activateSpaceIds.length > 0) {
      for (const spaceId of params.activateSpaceIds) {
        const found = this.spaces.find((s) => s.id === spaceId || s.name === spaceId);
        if (found) found.activo = true;
      }
    }

    const previousRows: Reservation[] = [];
    const savedRows: Reservation[] = [];
    for (const cand of params.reservations) {
      const prev = this.reservations.get(cand.id);
      if (prev) previousRows.push({ ...prev });
      const nextVersion = prev ? (prev.version || 0) + 1 : 1;
      const nextRow: Reservation = { ...cand, version: nextVersion };
      this.reservations.set(cand.id, nextRow);
      savedRows.push(nextRow);

      // Update schedule_slots
      const slotId = `${nextRow.fecha}_${encodeURIComponent(nextRow.espacio)}`;
      const existingSlot = this.scheduleSlots.get(slotId) || {
        id: slotId,
        fecha: nextRow.fecha,
        bookings: [],
      };
      existingSlot.bookings = existingSlot.bookings.filter((b) => b.id !== nextRow.id);
      if ((nextRow.estado || 'activa').toLowerCase() === 'activa') {
        const [sh, sm] = nextRow.horaInicio.split(':').map(Number);
        const [eh, em] = nextRow.horaFin.split(':').map(Number);
        existingSlot.bookings.push({ id: nextRow.id, startMin: sh * 60 + sm, endMin: eh * 60 + em });
      }
      this.scheduleSlots.set(slotId, existingSlot);

      const prevCakes = prev && prev.estado === 'activa' ? Number(prev.cantidadTortas || 0) : 0;
      const nextCakes = nextRow.estado === 'activa' ? Number(nextRow.cantidadTortas || 0) : 0;
      if (nextCakes > prevCakes) {
        this.cakeMailOutbox.push({
          id: `cake_mail_${nextRow.id}_${nextVersion}`,
          reservaId: nextRow.id,
          cantidadTortas: nextCakes,
          fecha: nextRow.fecha,
        });
      }
    }
    this.cakeStock.available = Math.min(this.cakeStock.capacity, this.cakeStock.available - cakeDelta);

    // Inline <= 16KB vs chunked > 16KB audit manifest
    const snapshotJson = JSON.stringify({ previousRows, savedRows });
    const byteLen = Buffer.byteLength(snapshotJson, 'utf8');
    const auditId = opId || `AUDIT_${randomUUID()}`;
    let auditPartsCount = 0;

    const baseAudit = buildAutomationAuditEntry({
      user: auth.user.name,
      userRole: auth.user.role,
      actorType: params.actorType || 'user',
      automationRuleId: params.automationRuleId,
      action: params.action || (mode === 'create' ? 'CREATE' : 'UPDATE'),
      description: params.description || `Operación ${mode} sobre ${savedRows.length} reserva(s).`,
      reservaId: savedRows[0]?.id || 'BATCH',
      affectedCount: savedRows.length,
    });

    const auditEntry: AuditChangeLogEntry = {
      ...baseAudit,
      id: auditId,
      snapshotVersion: 2,
      ...(byteLen <= 16_000
        ? {
            previousState: previousRows.length <= 1 ? previousRows[0] : previousRows,
            newState: savedRows.length <= 1 ? savedRows[0] : savedRows,
          }
        : {
            snapshotParts: Math.ceil(byteLen / 12_000),
          }),
    };

    if (byteLen > 16_000) {
      const chunks: string[] = [];
      for (let i = 0; i < snapshotJson.length; i += 12_000) {
        chunks.push(snapshotJson.slice(i, i + 12_000));
      }
      this.auditParts.set(auditId, chunks);
      auditPartsCount = chunks.length;
    }

    this.auditLogs.push(auditEntry);

    const finalRes: InMemoryCommitResult = {
      status: 200,
      success: true,
      saved: savedRows,
      auditEntry,
      auditPartsCount,
      cakeAvailable: this.cakeStock.available,
    };
    if (opId) {
      this.idempotencyOps.set(opId, { payloadHash, result: finalRes });
    }
    return finalRes;
  }

  restoreFromAudit(token: string, auditId: string): InMemoryCommitResult {
    const auth = this.authenticate(token);
    if (auth.status !== 200 || !auth.user) return { status: 401, success: false, error: auth.error };
    const isManager = auth.user.role === 'Administrador' || auth.user.role === 'Coordinador';
    if (!isManager) return { status: 403, success: false, error: 'Requiere rol Administrador o Coordinador.' };

    const entry = this.auditLogs.find((a) => a.id === auditId);
    if (!entry) return { status: 404, success: false, error: 'Registro de auditoría no encontrado.' };
    if (entry.action === 'DATA_EXPORTED') {
      return { status: 400, success: false, error: 'Una exportación no se puede revertir.' };
    }

    let hydratedEntry = entry;
    if (entry.snapshotParts && this.auditParts.has(entry.id)) {
      const joined = this.auditParts.get(entry.id)!.join('');
      const parsed = JSON.parse(joined) as { previousRows: Reservation[]; savedRows: Reservation[] };
      hydratedEntry = {
        ...entry,
        previousState: parsed.previousRows,
        newState: parsed.savedRows,
      };
    }

    const plan = buildAuditRestorePlan(hydratedEntry, this.reservations);
    for (const id of plan.deletedIds) {
      this.reservations.delete(id);
    }
    for (const row of plan.reservations) {
      const live = this.reservations.get(row.id);
      const nextVersion = (live?.version || 0) + 1;
      const restored: Reservation = { ...row, version: nextVersion };
      this.reservations.set(row.id, restored);
      const slotId = `${restored.fecha}_${encodeURIComponent(restored.espacio)}`;
      const slot = this.scheduleSlots.get(slotId) || { id: slotId, fecha: restored.fecha, bookings: [] };
      slot.bookings = slot.bookings.filter((b) => b.id !== restored.id);
      if ((restored.estado || 'activa').toLowerCase() === 'activa') {
        const [sh, sm] = restored.horaInicio.split(':').map(Number);
        const [eh, em] = restored.horaFin.split(':').map(Number);
        slot.bookings.push({ id: restored.id, startMin: sh * 60 + sm, endMin: eh * 60 + em });
      }
      this.scheduleSlots.set(slotId, slot);
    }
    entry.isReverted = true;
    entry.revertedBy = auth.user.name;
    return { status: 200, success: true, saved: plan.reservations };
  }

  purgeEmptyExpiredSlotsSantiago(daysOld: number, now = new Date()): { purgedCount: number; cutoffDateStr: string } {
    if (!Number.isInteger(daysOld) || daysOld < 1 || daysOld > 365) {
      throw new Error('El plazo de limpieza debe estar entre 1 y 365 días.');
    }
    const cutoffDate = new Date(now.getTime() - daysOld * 86_400_000);
    const cutoffDateStr = getChileLocalDateString(cutoffDate);
    let purgedCount = 0;
    for (const [id, slot] of [...this.scheduleSlots.entries()]) {
      if (isPurgeableScheduleSlot(id, slot, cutoffDateStr)) {
        this.scheduleSlots.delete(id);
        purgedCount++;
      }
    }
    return { purgedCount, cutoffDateStr };
  }
}

export async function withDisabledGeminiEnv<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    return await fn();
  } finally {
    if (prev !== undefined) {
      process.env.GEMINI_API_KEY = prev;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
  }
}
