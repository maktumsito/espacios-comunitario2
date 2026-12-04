import type { AuthUser } from '../services/authService';
import {
  AUTOMATION_RULES_CATALOG,
  getRulesForTrigger,
  type AutomationRuleDefinition,
} from './automationRuleRegistry';
import {
  canManageAutomationControl,
  createDefaultAutomationControlState,
  formatSantiagoControlTimestamp,
  isAutomationExecutionAllowed,
  type AutomationControlState,
} from './automationControl';
import { redactRequestPersonalData } from './requestAiPrivacy';
import { reservationPermission } from './userPermissions';

export type AutomationDomainEventType =
  | 'reservation.created'
  | 'reservation.updated'
  | 'reservation.cancelled'
  | 'reservation.reactivated'
  | 'reservation.deleted'
  | 'reservation.deletion_requested'
  | 'reservation.state_changed'
  | 'reservation.attendance_recorded'
  | 'reservation.completed'
  | 'reservation.replaced'
  | 'participant.updated'
  | 'capacity.changed'
  | 'space.released'
  | 'space.block_saved'
  | 'resource.assigned'
  | 'resource.released'
  | 'conflict.detected'
  | 'data.corrected'
  | 'schedule.date_reached'
  | 'batch.chunk_completed';

export const MAX_AUTOMATION_DEPTH = 5;
export const DEFAULT_MAX_IDEMPOTENCY_ENTRIES = 2000;

export interface AutomationEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  type: AutomationDomainEventType;
  entityId: string;
  entityType: string;
  timestampSantiago: string;
  actorId: string;
  actorType: 'user' | 'system';
  correlationId: string;
  depth: number;
  visitedRuleIds: string[];
  idempotencyKey?: string;
  payload: TPayload;
}

export interface AutomationTraceEntry {
  eventId: string;
  eventType: AutomationDomainEventType;
  entityId: string;
  ruleId: string;
  ruleName: string;
  actorId: string;
  actorType: 'user' | 'system';
  correlationId: string;
  depth: number;
  timestampSantiago: string;
  status: 'executed' | 'skipped' | 'blocked' | 'error';
  reason?: string;
  auditAction?: string;
}

export interface AutomationDispatchOptions {
  controlState?: AutomationControlState;
  getControlState?: () => AutomationControlState;
  actor?: Partial<AuthUser> | null;
  humanConfirmed?: boolean;
  maxDepth?: number;
  lockKey?: string;
}

export interface AutomationDispatchResult {
  executed: string[];
  skipped: Array<{ ruleId: string; reason: string }>;
  blocked: Array<{ ruleId: string; reason: string }>;
  errors: Array<{ ruleId: string; error: string }>;
  traceEntries: AutomationTraceEntry[];
  deduplicated: boolean;
}

export interface AutomationHandlerContext {
  rule: AutomationRuleDefinition;
  controlState: AutomationControlState;
  actor?: Partial<AuthUser> | null;
  humanConfirmed?: boolean;
  emitChildEvent: (
    childInput: {
      type: AutomationDomainEventType;
      entityId?: string;
      entityType?: string;
      eventId?: string;
      idempotencyKey?: string;
      actorId?: string;
      payload?: Record<string, unknown>;
    },
    childOptions?: Omit<AutomationDispatchOptions, 'actor'>
  ) => Promise<AutomationDispatchResult>;
}

export type AutomationRuleHandler = (
  event: AutomationEvent,
  context: AutomationHandlerContext
) => Promise<unknown> | unknown;

export interface AutomationEventBusOptions {
  catalog?: readonly AutomationRuleDefinition[];
  maxIdempotencyEntries?: number;
  defaultControlState?: AutomationControlState;
  getControlState?: () => AutomationControlState;
}

interface DispatchLockContext {
  chainId: string;
  heldLockKeys: Set<string>;
  activeIdempotencyKeys: Set<string>;
  deferredTasks: Array<() => Promise<void>>;
}

function normalizeRoleToken(role: string): string {
  return role
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Error desconocido');
  const maskedSecrets = raw
    .replace(/AIza[0-9A-Za-z_-]{8,}/g, '[REDACTED_API_KEY]')
    .replace(/(Bearer|Basic|Digest)\s+\S+/gi, '$1 [REDACTED_TOKEN]')
    .replace(/ya29\.[0-9A-Za-z_-]+/g, '[REDACTED_OAUTH_TOKEN]')
    .replace(/scrypt\$[^\s]+/g, '[REDACTED_HASH]')
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[REDACTED_JWT]')
    .replace(
      /\b(password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
      '$1=[REDACTED]'
    );
  return redactRequestPersonalData(maskedSecrets).slice(0, 300);
}

function cloneDispatchResult(
  result: AutomationDispatchResult,
  deduplicated: boolean
): AutomationDispatchResult {
  return {
    executed: [...result.executed],
    skipped: result.skipped.map((item) => ({ ...item })),
    blocked: result.blocked.map((item) => ({ ...item })),
    errors: result.errors.map((item) => ({ ...item })),
    traceEntries: result.traceEntries.map((entry) => ({ ...entry })),
    deduplicated,
  };
}

function evaluateRulePermission(
  rule: AutomationRuleDefinition,
  event: AutomationEvent,
  options: AutomationDispatchOptions
): { allowed: boolean; reason?: string } {
  if (rule.permisos.requireHumanConfirmation === true && options.humanConfirmed !== true) {
    return { allowed: false, reason: 'HUMAN_CONFIRMATION_REQUIRED' };
  }

  const hasExplicitNullActor =
    Object.prototype.hasOwnProperty.call(options, 'actor') && options.actor === null;
  const actor = options.actor;

  if (actor) {
    if (rule.permisos.requireManager && !canManageAutomationControl(actor)) {
      return { allowed: false, reason: 'INSUFFICIENT_ROLE' };
    }
    if (rule.permisos.permissionKey && !reservationPermission(actor, rule.permisos.permissionKey)) {
      return { allowed: false, reason: 'MISSING_PERMISSION' };
    }
    if (rule.permisos.requiredRoles.length > 0) {
      const normalizedActorRole = normalizeRoleToken(actor.role || '');
      const allowedRoles = rule.permisos.requiredRoles.map(normalizeRoleToken);
      if (!normalizedActorRole || !allowedRoles.includes(normalizedActorRole)) {
        return { allowed: false, reason: 'INSUFFICIENT_ROLE' };
      }
    }
    return { allowed: true };
  }

  if (hasExplicitNullActor || event.actorType === 'user') {
    if (
      rule.permisos.requireManager ||
      rule.permisos.permissionKey ||
      rule.permisos.requiredRoles.length > 0
    ) {
      return { allowed: false, reason: 'ACTOR_REQUIRED' };
    }
    return { allowed: true };
  }

  // actorType === 'system'
  if (rule.permisos.requireManager) {
    return { allowed: false, reason: 'MANAGER_ACTOR_REQUIRED' };
  }
  if (rule.permisos.permissionKey) {
    return { allowed: false, reason: 'ACTOR_REQUIRED' };
  }
  if (rule.permisos.requiredRoles.length > 0) {
    const allowedRoles = rule.permisos.requiredRoles.map(normalizeRoleToken);
    if (!allowedRoles.includes('sistema')) {
      return { allowed: false, reason: 'INSUFFICIENT_ROLE' };
    }
  }
  return { allowed: true };
}

export function createAutomationEvent<TPayload = Record<string, unknown>>(input: {
  eventId?: string;
  type: AutomationDomainEventType;
  entityId: string;
  entityType: string;
  timestampSantiago?: string;
  actorId: string;
  actorType: 'user' | 'system';
  correlationId?: string;
  depth?: number;
  visitedRuleIds?: string[];
  idempotencyKey?: string;
  payload?: TPayload;
}): AutomationEvent<TPayload> {
  const correlationId = input.correlationId || `corr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return {
    eventId: input.eventId || `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: input.type,
    entityId: input.entityId,
    entityType: input.entityType,
    timestampSantiago: input.timestampSantiago || formatSantiagoControlTimestamp(),
    actorId: input.actorId,
    actorType: input.actorType,
    correlationId,
    depth: input.depth === undefined ? 0 : input.depth,
    visitedRuleIds: Array.isArray(input.visitedRuleIds) ? [...input.visitedRuleIds] : [],
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    payload: (input.payload ?? {}) as TPayload,
  };
}

export class AutomationEventBus {
  private readonly catalog: readonly AutomationRuleDefinition[];
  private readonly maxIdempotencyEntries: number;
  private readonly defaultControlState: AutomationControlState;
  private readonly getControlStateFn?: () => AutomationControlState;
  private readonly handlers = new Map<string, AutomationRuleHandler>();
  private readonly idempotencyCache = new Map<string, AutomationDispatchResult>();
  private readonly inFlightIdempotency = new Map<string, Promise<AutomationDispatchResult>>();
  private readonly entityLocks = new Map<string, Promise<void>>();
  private readonly lockWaitQueue = new Map<string, string[]>();
  private readonly chainWaitTargets = new Map<string, Set<string>>();
  private chainCounter = 0;

  constructor(options: AutomationEventBusOptions = {}) {
    this.catalog = options.catalog || AUTOMATION_RULES_CATALOG;
    this.maxIdempotencyEntries =
      typeof options.maxIdempotencyEntries === 'number' && options.maxIdempotencyEntries > 0
        ? Math.floor(options.maxIdempotencyEntries)
        : DEFAULT_MAX_IDEMPOTENCY_ENTRIES;
    this.defaultControlState =
      options.defaultControlState || createDefaultAutomationControlState();
    this.getControlStateFn = options.getControlState;
  }

  registerHandler(ruleId: string, handler: AutomationRuleHandler): () => void {
    this.handlers.set(ruleId, handler);
    return () => {
      if (this.handlers.get(ruleId) === handler) this.handlers.delete(ruleId);
    };
  }

  unregisterHandler(ruleId: string): boolean {
    return this.handlers.delete(ruleId);
  }

  clearIdempotencyCache(): void {
    this.idempotencyCache.clear();
  }

  getIdempotencyCacheSize(): number {
    return this.idempotencyCache.size;
  }

  private createRootLockContext(): DispatchLockContext {
    this.chainCounter += 1;
    return {
      chainId: `chain_${this.chainCounter}`,
      heldLockKeys: new Set<string>(),
      activeIdempotencyKeys: new Set<string>(),
      deferredTasks: [],
    };
  }

  private async drainDeferredTasks(lockCtx: DispatchLockContext): Promise<void> {
    while (lockCtx.deferredTasks.length > 0) {
      const nextTask = lockCtx.deferredTasks.shift();
      if (nextTask) {
        await nextTask();
      }
    }
  }

  async dispatch(
    event: AutomationEvent,
    options: AutomationDispatchOptions = {}
  ): Promise<AutomationDispatchResult> {
    const lockCtx = this.createRootLockContext();
    try {
      return await this.dispatchInternal(event, options, lockCtx);
    } finally {
      await this.drainDeferredTasks(lockCtx);
    }
  }

  private resolveIdempotencyKey(event: AutomationEvent): string {
    if (typeof event.idempotencyKey === 'string' && event.idempotencyKey.trim()) {
      return event.idempotencyKey.trim();
    }
    return `${event.type}:${event.entityId}:${event.correlationId}`;
  }

  private shouldCacheResult(result: AutomationDispatchResult): boolean {
    return result.errors.length === 0 && !(result.executed.length === 0 && result.blocked.length > 0);
  }

  private rememberIdempotencyResult(key: string, result: AutomationDispatchResult): void {
    if (this.idempotencyCache.size >= this.maxIdempotencyEntries) {
      const oldestKey = this.idempotencyCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.idempotencyCache.delete(oldestKey);
      }
    }
    this.idempotencyCache.set(key, cloneDispatchResult(result, false));
  }

  private wouldCauseDeadlock(waiterChainId: string, targetLockKey: string): boolean {
    const initial = this.lockWaitQueue.get(targetLockKey);
    if (!initial || initial.length === 0) {
      return false;
    }

    const queue = [...initial];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const candidateChainId = queue.shift()!;
      if (candidateChainId === waiterChainId) {
        return true;
      }
      if (visited.has(candidateChainId)) {
        continue;
      }
      visited.add(candidateChainId);

      const waitingLocks = this.chainWaitTargets.get(candidateChainId);
      if (!waitingLocks) {
        continue;
      }
      for (const lk of waitingLocks) {
        const waiters = this.lockWaitQueue.get(lk);
        if (!waiters) continue;
        for (const qChain of waiters) {
          if (!visited.has(qChain)) {
            queue.push(qChain);
          }
        }
      }
    }
    return false;
  }

  private async runWithEntityLock<T>(
    lockKey: string,
    lockCtx: DispatchLockContext,
    fn: () => Promise<T>
  ): Promise<T> {
    // Re-entrant execution on the same lockKey within a parent rule cascade must not deadlock.
    if (lockCtx.heldLockKeys.has(lockKey)) {
      return fn();
    }

    const queue = this.lockWaitQueue.get(lockKey) || [];
    queue.push(lockCtx.chainId);
    this.lockWaitQueue.set(lockKey, queue);

    let waitingSet = this.chainWaitTargets.get(lockCtx.chainId);
    if (!waitingSet) {
      waitingSet = new Set<string>();
      this.chainWaitTargets.set(lockCtx.chainId, waitingSet);
    }
    waitingSet.add(lockKey);

    const previous = this.entityLocks.get(lockKey) || Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const tail = previous.then(() => current, () => current);
    this.entityLocks.set(lockKey, tail);

    try {
      await previous;
    } finally {
      waitingSet.delete(lockKey);
      if (waitingSet.size === 0) {
        this.chainWaitTargets.delete(lockCtx.chainId);
      }
    }

    lockCtx.heldLockKeys.add(lockKey);
    try {
      return await fn();
    } finally {
      lockCtx.heldLockKeys.delete(lockKey);
      const currentQueue = this.lockWaitQueue.get(lockKey);
      if (currentQueue) {
        const idx = currentQueue.indexOf(lockCtx.chainId);
        if (idx !== -1) {
          currentQueue.splice(idx, 1);
        }
        if (currentQueue.length === 0) {
          this.lockWaitQueue.delete(lockKey);
        }
      }
      releaseCurrent();
      if (this.entityLocks.get(lockKey) === tail) {
        this.entityLocks.delete(lockKey);
      }
    }
  }

  private async dispatchInternal(
    event: AutomationEvent,
    options: AutomationDispatchOptions,
    lockCtx: DispatchLockContext
  ): Promise<AutomationDispatchResult> {
    const timestampSantiago = event.timestampSantiago || formatSantiagoControlTimestamp();
    if (typeof event.depth !== 'number' || !Number.isInteger(event.depth) || event.depth < 0) {
      return {
        executed: [],
        skipped: [],
        blocked: [{ ruleId: '*', reason: 'INVALID_DEPTH' }],
        errors: [],
        traceEntries: [
          {
            eventId: event.eventId,
            eventType: event.type,
            entityId: event.entityId,
            ruleId: '*',
            ruleName: 'Guardia de profundidad válida',
            actorId: event.actorId,
            actorType: event.actorType,
            correlationId: event.correlationId,
            depth: typeof event.depth === 'number' && Number.isFinite(event.depth) ? event.depth : -1,
            timestampSantiago,
            status: 'blocked',
            reason: 'INVALID_DEPTH',
          },
        ],
        deduplicated: false,
      };
    }

    const maxDepth =
      typeof options.maxDepth === 'number' && Number.isFinite(options.maxDepth)
        ? Math.min(MAX_AUTOMATION_DEPTH, Math.max(0, Math.floor(options.maxDepth)))
        : MAX_AUTOMATION_DEPTH;

    if (event.depth > maxDepth) {
      return {
        executed: [],
        skipped: [],
        blocked: [{ ruleId: '*', reason: 'MAX_DEPTH_EXCEEDED' }],
        errors: [],
        traceEntries: [
          {
            eventId: event.eventId,
            eventType: event.type,
            entityId: event.entityId,
            ruleId: '*',
            ruleName: 'Guardia de profundidad máxima',
            actorId: event.actorId,
            actorType: event.actorType,
            correlationId: event.correlationId,
            depth: event.depth,
            timestampSantiago,
            status: 'blocked',
            reason: 'MAX_DEPTH_EXCEEDED',
          },
        ],
        deduplicated: false,
      };
    }

    const idempotencyKey = this.resolveIdempotencyKey(event);
    const cachedBeforeLock = this.idempotencyCache.get(idempotencyKey);
    if (cachedBeforeLock) {
      return cloneDispatchResult(cachedBeforeLock, true);
    }

    if (!lockCtx.activeIdempotencyKeys.has(idempotencyKey)) {
      const existingInFlight = this.inFlightIdempotency.get(idempotencyKey);
      if (existingInFlight) {
        const inFlightResult = await existingInFlight;
        if (this.shouldCacheResult(inFlightResult)) {
          return cloneDispatchResult(inFlightResult, true);
        }
        const refreshedCache = this.idempotencyCache.get(idempotencyKey);
        if (refreshedCache) {
          return cloneDispatchResult(refreshedCache, true);
        }
      }
    }

    const lockKey = options.lockKey || `${event.entityType}:${event.entityId}`;
    if (!lockCtx.heldLockKeys.has(lockKey) && this.wouldCauseDeadlock(lockCtx.chainId, lockKey)) {
      lockCtx.deferredTasks.push(async () => {
        const deferredCtx = this.createRootLockContext();
        try {
          await this.dispatchInternal(event, options, deferredCtx);
        } finally {
          await this.drainDeferredTasks(deferredCtx);
        }
      });
      return {
        executed: [],
        skipped: [{ ruleId: '*', reason: 'CROSS_ENTITY_DEFERRED' }],
        blocked: [],
        errors: [],
        traceEntries: [
          {
            eventId: event.eventId,
            eventType: event.type,
            entityId: event.entityId,
            ruleId: '*',
            ruleName: 'Planificación diferida anti-interbloqueo',
            actorId: event.actorId,
            actorType: event.actorType,
            correlationId: event.correlationId,
            depth: event.depth,
            timestampSantiago,
            status: 'skipped',
            reason: 'CROSS_ENTITY_DEFERRED',
          },
        ],
        deduplicated: false,
      };
    }

    const executeLocked = async (): Promise<AutomationDispatchResult> => {
      const nextActiveKeys = new Set(lockCtx.activeIdempotencyKeys);
      nextActiveKeys.add(idempotencyKey);
      const innerLockCtx: DispatchLockContext = {
        chainId: lockCtx.chainId,
        heldLockKeys: new Set(lockCtx.heldLockKeys),
        activeIdempotencyKeys: nextActiveKeys,
        deferredTasks: lockCtx.deferredTasks,
      };

      return this.runWithEntityLock(lockKey, innerLockCtx, async () => {
        const cachedInLock = this.idempotencyCache.get(idempotencyKey);
        if (cachedInLock) {
          return cloneDispatchResult(cachedInLock, true);
        }

        const resolveCurrentControlState = (): AutomationControlState =>
          options.getControlState?.() ??
          this.getControlStateFn?.() ??
          options.controlState ??
          this.defaultControlState;

        const matchingRules = getRulesForTrigger(event.type, this.catalog);

        const result: AutomationDispatchResult = {
          executed: [],
          skipped: [],
          blocked: [],
          errors: [],
          traceEntries: [],
          deduplicated: false,
        };

        for (const rule of matchingRules) {
          if (event.visitedRuleIds.includes(rule.id)) {
            result.skipped.push({ ruleId: rule.id, reason: 'CYCLE_DETECTED' });
            result.traceEntries.push({
              eventId: event.eventId,
              eventType: event.type,
              entityId: event.entityId,
              ruleId: rule.id,
              ruleName: rule.nombre,
              actorId: event.actorId,
              actorType: event.actorType,
              correlationId: event.correlationId,
              depth: event.depth,
              timestampSantiago,
              status: 'skipped',
              reason: 'CYCLE_DETECTED',
              auditAction: rule.trazabilidad.auditAction,
            });
            continue;
          }

          const currentControlState = resolveCurrentControlState();
          const allowance = isAutomationExecutionAllowed(rule, currentControlState);
          if (!allowance.allowed) {
            const reason = allowance.reason || 'RULE_DISABLED';
            result.blocked.push({ ruleId: rule.id, reason });
            result.traceEntries.push({
              eventId: event.eventId,
              eventType: event.type,
              entityId: event.entityId,
              ruleId: rule.id,
              ruleName: rule.nombre,
              actorId: event.actorId,
              actorType: event.actorType,
              correlationId: event.correlationId,
              depth: event.depth,
              timestampSantiago,
              status: 'blocked',
              reason,
              auditAction: rule.trazabilidad.auditAction,
            });
            continue;
          }

          const permissionCheck = evaluateRulePermission(rule, event, options);
          if (!permissionCheck.allowed) {
            const reason = permissionCheck.reason || 'INSUFFICIENT_ROLE';
            result.blocked.push({ ruleId: rule.id, reason });
            result.traceEntries.push({
              eventId: event.eventId,
              eventType: event.type,
              entityId: event.entityId,
              ruleId: rule.id,
              ruleName: rule.nombre,
              actorId: event.actorId,
              actorType: event.actorType,
              correlationId: event.correlationId,
              depth: event.depth,
              timestampSantiago,
              status: 'blocked',
              reason,
              auditAction: rule.trazabilidad.auditAction,
            });
            continue;
          }

          let childEmissionSeq = 0;
          const handlerContext: AutomationHandlerContext = {
            rule,
            controlState: currentControlState,
            actor: options.actor,
            humanConfirmed: options.humanConfirmed,
            emitChildEvent: async (childInput, childOptions = {}) => {
              childEmissionSeq += 1;
              const targetEntityId = childInput.entityId ?? event.entityId;
              const explicitKey =
                typeof childInput.idempotencyKey === 'string' && childInput.idempotencyKey.trim()
                  ? childInput.idempotencyKey.trim()
                  : undefined;
              const fallbackChildKey = `cascade:${event.correlationId}:${event.eventId}:${rule.id}:${event.depth + 1}:${childEmissionSeq}:${childInput.type}:${targetEntityId}`;

              const childEvent = createAutomationEvent({
                eventId: childInput.eventId,
                type: childInput.type,
                entityId: targetEntityId,
                entityType: childInput.entityType ?? event.entityType,
                timestampSantiago: formatSantiagoControlTimestamp(),
                actorId: childInput.actorId || `rule:${rule.id}`,
                actorType: 'system',
                correlationId: event.correlationId,
                depth: event.depth + 1,
                visitedRuleIds: [...event.visitedRuleIds, rule.id],
                idempotencyKey: explicitKey ?? fallbackChildKey,
                payload: childInput.payload ?? {},
              });

              const {
                actor: _omittedActor,
                humanConfirmed: _omittedHumanConfirmed,
                lockKey: _omittedLockKey,
                ...propagatedOptions
              } = options;

              return this.dispatchInternal(
                childEvent,
                {
                  ...propagatedOptions,
                  ...childOptions,
                  controlState: childOptions.controlState || resolveCurrentControlState(),
                  getControlState: childOptions.getControlState || options.getControlState,
                },
                innerLockCtx
              );
            },
          };

          if (typeof rule.conditionFn === 'function') {
            let conditionMatched = false;
            try {
              conditionMatched = Boolean(rule.conditionFn(event, handlerContext));
            } catch (err) {
              const sanitizedError = sanitizeErrorMessage(err);
              result.errors.push({ ruleId: rule.id, error: sanitizedError });
              result.traceEntries.push({
                eventId: event.eventId,
                eventType: event.type,
                entityId: event.entityId,
                ruleId: rule.id,
                ruleName: rule.nombre,
                actorId: event.actorId,
                actorType: event.actorType,
                correlationId: event.correlationId,
                depth: event.depth,
                timestampSantiago,
                status: 'error',
                reason: sanitizedError,
                auditAction: rule.trazabilidad.auditAction,
              });
              continue;
            }

            if (!conditionMatched) {
              result.skipped.push({ ruleId: rule.id, reason: 'CONDITION_NOT_MET' });
              result.traceEntries.push({
                eventId: event.eventId,
                eventType: event.type,
                entityId: event.entityId,
                ruleId: rule.id,
                ruleName: rule.nombre,
                actorId: event.actorId,
                actorType: event.actorType,
                correlationId: event.correlationId,
                depth: event.depth,
                timestampSantiago,
                status: 'skipped',
                reason: 'CONDITION_NOT_MET',
                auditAction: rule.trazabilidad.auditAction,
              });
              continue;
            }
          }

          const handler = this.handlers.get(rule.id) || rule.actionFn;
          if (typeof handler !== 'function') {
            result.skipped.push({ ruleId: rule.id, reason: 'NO_HANDLER_REGISTERED' });
            result.traceEntries.push({
              eventId: event.eventId,
              eventType: event.type,
              entityId: event.entityId,
              ruleId: rule.id,
              ruleName: rule.nombre,
              actorId: event.actorId,
              actorType: event.actorType,
              correlationId: event.correlationId,
              depth: event.depth,
              timestampSantiago,
              status: 'skipped',
              reason: 'NO_HANDLER_REGISTERED',
              auditAction: rule.trazabilidad.auditAction,
            });
            continue;
          }

          try {
            await handler(event, handlerContext);
            result.executed.push(rule.id);
            result.traceEntries.push({
              eventId: event.eventId,
              eventType: event.type,
              entityId: event.entityId,
              ruleId: rule.id,
              ruleName: rule.nombre,
              actorId: event.actorId,
              actorType: event.actorType,
              correlationId: event.correlationId,
              depth: event.depth,
              timestampSantiago,
              status: 'executed',
              auditAction: rule.trazabilidad.auditAction,
            });
          } catch (err) {
            const sanitizedError = sanitizeErrorMessage(err);
            result.errors.push({ ruleId: rule.id, error: sanitizedError });
            result.traceEntries.push({
              eventId: event.eventId,
              eventType: event.type,
              entityId: event.entityId,
              ruleId: rule.id,
              ruleName: rule.nombre,
              actorId: event.actorId,
              actorType: event.actorType,
              correlationId: event.correlationId,
              depth: event.depth,
              timestampSantiago,
              status: 'error',
              reason: sanitizedError,
              auditAction: rule.trazabilidad.auditAction,
            });
          }
        }

        if (this.shouldCacheResult(result)) {
          this.rememberIdempotencyResult(idempotencyKey, result);
        }
        return result;
      });
    };

    const registerInFlight =
      !lockCtx.activeIdempotencyKeys.has(idempotencyKey) &&
      !this.inFlightIdempotency.has(idempotencyKey);
    const executionPromise = executeLocked();
    if (registerInFlight) {
      this.inFlightIdempotency.set(idempotencyKey, executionPromise);
    }
    try {
      return await executionPromise;
    } finally {
      if (registerInFlight && this.inFlightIdempotency.get(idempotencyKey) === executionPromise) {
        this.inFlightIdempotency.delete(idempotencyKey);
      }
    }
  }
}

export function createAutomationEventBus(
  options: AutomationEventBusOptions = {}
): AutomationEventBus {
  return new AutomationEventBus(options);
}
