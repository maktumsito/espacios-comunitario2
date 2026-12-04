import { describe, expect, it } from 'vitest';
import {
  createDefaultAutomationControlState,
  setGlobalKillSwitch,
  setRuleControlStatus,
} from '../automationControl';
import {
  createAutomationEvent,
  createAutomationEventBus,
  MAX_AUTOMATION_DEPTH,
} from '../automationEventBus';
import { AUTOMATION_RULES_CATALOG, type AutomationRuleDefinition } from '../automationRuleRegistry';

const MANAGER = { username: 'coord', name: 'Coordinador Demo', role: 'Coordinador' };
const AUXILIAR = { username: 'aux', name: 'Auxiliar Demo', role: 'Auxiliar' };
const RECEPCION = {
  username: 'recep',
  name: 'Recepcion Demo',
  role: 'Recepción',
  canCreateReservations: true,
  canEditReservations: false,
  canDeleteReservations: false,
};

function makeRule(overrides: Partial<AutomationRuleDefinition>): AutomationRuleDefinition {
  return {
    ...AUTOMATION_RULES_CATALOG[0],
    dependencias: [],
    ...overrides,
  };
}

describe('automationEventBus', () => {
  it('unsubscribes the registered handler without removing a newer replacement', async () => {
    const rule = makeRule({ id: 'AUTO-CLEANUP', desencadenante: 'reservation.created', permisos: { requiredRoles: ['Sistema'] } });
    const bus = createAutomationEventBus({ catalog: [rule] });
    let firstCalls = 0;
    let replacementCalls = 0;
    const unsubscribeFirst = bus.registerHandler(rule.id, () => { firstCalls++; });
    const unsubscribeReplacement = bus.registerHandler(rule.id, () => { replacementCalls++; });
    const event = (id: string) => createAutomationEvent({ type: 'reservation.created', entityId: id, entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: id });
    unsubscribeFirst();
    await bus.dispatch(event('cleanup-before'));
    expect(firstCalls).toBe(0);
    expect(replacementCalls).toBe(1);
    unsubscribeReplacement();
    unsubscribeReplacement();
    await bus.dispatch(event('cleanup-after'));
    expect(replacementCalls).toBe(1);
  });

  it('enforces idempotency deduplication and bounded idempotency cache size', async () => {
    let executions = 0;
    const rule = makeRule({
      id: 'AUTO-TEST-IDEMP',
      desencadenante: 'reservation.created',
      prioridad: 10,
      permisos: { requiredRoles: ['Sistema'], requireManager: false, requireHumanConfirmation: false },
    });

    const bus = createAutomationEventBus({ catalog: [rule], maxIdempotencyEntries: 2 });
    bus.registerHandler(rule.id, () => {
      executions += 1;
    });

    const event = createAutomationEvent({
      type: 'reservation.created',
      entityId: 'res-1',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'idem-1',
    });

    const first = await bus.dispatch(event);
    const second = await bus.dispatch(event);

    expect(first.deduplicated).toBe(false);
    expect(first.executed).toEqual(['AUTO-TEST-IDEMP']);
    expect(second.deduplicated).toBe(true);
    expect(second.executed).toEqual(['AUTO-TEST-IDEMP']);
    expect(executions).toBe(1);

    await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.created',
        entityId: 'res-2',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        idempotencyKey: 'idem-2',
      })
    );
    await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.created',
        entityId: 'res-3',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        idempotencyKey: 'idem-3',
      })
    );
    expect(bus.getIdempotencyCacheSize()).toBe(2);
  });

  it('serializes concurrent events for the same entity without race overlap', async () => {
    const timeline: string[] = [];
    const rule = makeRule({
      id: 'AUTO-TEST-LOCK',
      desencadenante: 'reservation.updated',
      permisos: { requiredRoles: ['Sistema'] },
    });
    const bus = createAutomationEventBus({ catalog: [rule] });
    bus.registerHandler(rule.id, async (event) => {
      const tag = String(event.payload.tag);
      timeline.push(`start:${tag}`);
      await new Promise((resolve) => setTimeout(resolve, tag === 'first' ? 25 : 5));
      timeline.push(`end:${tag}`);
    });

    await Promise.all([
      bus.dispatch(
        createAutomationEvent({
          type: 'reservation.updated',
          entityId: 'same-entity',
          entityType: 'reservation',
          actorId: 'system',
          actorType: 'system',
          idempotencyKey: 'lock-1',
          payload: { tag: 'first' },
        })
      ),
      bus.dispatch(
        createAutomationEvent({
          type: 'reservation.updated',
          entityId: 'same-entity',
          entityType: 'reservation',
          actorId: 'system',
          actorType: 'system',
          idempotencyKey: 'lock-2',
          payload: { tag: 'second' },
        })
      ),
    ]);

    expect(timeline).toEqual(['start:first', 'end:first', 'start:second', 'end:second']);
  });

  it('prevents circular cascades via visitedRuleIds and enforces MAX_AUTOMATION_DEPTH', async () => {
    const ruleA = makeRule({
      id: 'AUTO-LOOP-A',
      desencadenante: 'reservation.cancelled',
      permisos: { requiredRoles: ['Sistema'] },
    });
    const ruleB = makeRule({
      id: 'AUTO-LOOP-B',
      desencadenante: 'space.released',
      permisos: { requiredRoles: ['Sistema'] },
    });

    const bus = createAutomationEventBus({ catalog: [ruleA, ruleB] });
    const childResultFromB: { current: Awaited<ReturnType<typeof bus.dispatch>> | null } = { current: null };

    bus.registerHandler('AUTO-LOOP-A', async (_evt, ctx) => {
      await ctx.emitChildEvent({ type: 'space.released', idempotencyKey: 'loop-step-b' });
    });
    bus.registerHandler('AUTO-LOOP-B', async (_evt, ctx) => {
      childResultFromB.current = await ctx.emitChildEvent({
        type: 'reservation.cancelled',
        idempotencyKey: 'loop-step-back-to-a',
      });
    });

    const rootResult = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.cancelled',
        entityId: 'res-loop',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        idempotencyKey: 'loop-root',
      })
    );

    expect(rootResult.executed).toEqual(['AUTO-LOOP-A']);
    expect(childResultFromB.current?.skipped).toContainEqual({
      ruleId: 'AUTO-LOOP-A',
      reason: 'CYCLE_DETECTED',
    });

    const deepResult = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.cancelled',
        entityId: 'res-deep',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        depth: MAX_AUTOMATION_DEPTH + 1,
      })
    );
    expect(deepResult.blocked).toEqual([{ ruleId: '*', reason: 'MAX_DEPTH_EXCEEDED' }]);
  });

  it('enforces kill-switch, paused rules, RBAC permissions, human confirmation, and isolated error recovery', async () => {
    const managerRule = makeRule({
      id: 'AUTO-RBAC-MGR',
      desencadenante: 'reservation.deletion_requested',
      prioridad: 10,
      permisos: {
        requiredRoles: ['Administrador', 'Coordinador'],
        requireManager: true,
        requireHumanConfirmation: true,
      },
    });
    const failingRule = makeRule({
      id: 'AUTO-FAIL-SAFE',
      desencadenante: 'reservation.created',
      prioridad: 10,
      permisos: { requiredRoles: ['Recepción', 'Coordinador'] },
    });
    const healthyRule = makeRule({
      id: 'AUTO-HEALTHY',
      desencadenante: 'reservation.created',
      prioridad: 20,
      permisos: { requiredRoles: ['Recepción', 'Coordinador'], permissionKey: 'canCreateReservations' },
    });

    const bus = createAutomationEventBus({ catalog: [managerRule, failingRule, healthyRule] });
    bus.registerHandler('AUTO-RBAC-MGR', () => 'approved');
    bus.registerHandler('AUTO-FAIL-SAFE', () => {
      throw new Error('Fallo AIzaSyTestSecretKey123456 contacto maria@ejemplo.cl RUT 12.345.678-9');
    });
    bus.registerHandler('AUTO-HEALTHY', () => 'ok');

    // Error isolation & secret/PII redaction
    const errorIsolation = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.created',
        entityId: 'res-err',
        entityType: 'reservation',
        actorId: RECEPCION.username,
        actorType: 'user',
        idempotencyKey: 'err-iso-1',
      }),
      { actor: RECEPCION }
    );
    expect(errorIsolation.executed).toEqual(['AUTO-HEALTHY']);
    expect(errorIsolation.errors).toHaveLength(1);
    expect(errorIsolation.errors[0].ruleId).toBe('AUTO-FAIL-SAFE');
    expect(errorIsolation.errors[0].error).not.toContain('AIzaSyTestSecretKey123456');
    expect(errorIsolation.errors[0].error).not.toContain('maria@ejemplo.cl');
    expect(errorIsolation.errors[0].error).not.toContain('12.345.678-9');

    // RBAC & human confirmation checks
    const blockedNoConfirm = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.deletion_requested',
        entityId: 'res-del',
        entityType: 'reservation',
        actorId: MANAGER.username,
        actorType: 'user',
        idempotencyKey: 'mgr-no-confirm',
      }),
      { actor: MANAGER, humanConfirmed: false }
    );
    expect(blockedNoConfirm.blocked).toEqual([
      { ruleId: 'AUTO-RBAC-MGR', reason: 'HUMAN_CONFIRMATION_REQUIRED' },
    ]);

    const blockedAux = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.deletion_requested',
        entityId: 'res-del',
        entityType: 'reservation',
        actorId: AUXILIAR.username,
        actorType: 'user',
        idempotencyKey: 'aux-blocked',
      }),
      { actor: AUXILIAR, humanConfirmed: true }
    );
    expect(blockedAux.blocked).toEqual([
      { ruleId: 'AUTO-RBAC-MGR', reason: 'INSUFFICIENT_ROLE' },
    ]);

    // Kill-switch & pause checks
    let control = createDefaultAutomationControlState();
    control = setRuleControlStatus(control, MANAGER, 'AUTO-HEALTHY', 'pausada', 'Pausa prueba');
    const pausedRes = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.created',
        entityId: 'res-paused',
        entityType: 'reservation',
        actorId: RECEPCION.username,
        actorType: 'user',
        idempotencyKey: 'paused-1',
      }),
      { actor: RECEPCION, controlState: control }
    );
    expect(pausedRes.blocked).toContainEqual({ ruleId: 'AUTO-HEALTHY', reason: 'RULE_PAUSED' });

    control = setGlobalKillSwitch(control, MANAGER, true, 'Emergencia');
    const killedRes = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.deletion_requested',
        entityId: 'res-kill',
        entityType: 'reservation',
        actorId: MANAGER.username,
        actorType: 'user',
        idempotencyKey: 'kill-1',
      }),
      { actor: MANAGER, humanConfirmed: true, controlState: control }
    );
    expect(killedRes.blocked).toEqual([
      { ruleId: 'AUTO-RBAC-MGR', reason: 'GLOBAL_KILL_SWITCH' },
    ]);
  });

  it('blocks system actor from non-Sistema or permissionKey rules while allowing Auxiliar -> Sistema child cascades without escalation', async () => {
    const autoRes02 = AUTOMATION_RULES_CATALOG.find((r) => r.id === 'AUTO-RES-02')!;
    const autoRec01 = AUTOMATION_RULES_CATALOG.find((r) => r.id === 'AUTO-REC-01')!;
    const autoEsp02 = AUTOMATION_RULES_CATALOG.find((r) => r.id === 'AUTO-ESP-02')!;
    const auxRoot = makeRule({
      id: 'AUTO-AUX-ROOT',
      desencadenante: 'reservation.cancelled',
      prioridad: 5,
      permisos: { requiredRoles: ['Auxiliar', 'Coordinador'], requireManager: false },
    });
    const sysBlockedMgr = makeRule({
      id: 'AUTO-SYS-MGR-BLOCK',
      desencadenante: 'space.released',
      prioridad: 10,
      permisos: { requiredRoles: ['Sistema', 'Coordinador'], requireManager: true },
    });
    const sysBlockedPerm = makeRule({
      id: 'AUTO-SYS-PERM-BLOCK',
      desencadenante: 'space.released',
      prioridad: 15,
      permisos: { requiredRoles: ['Sistema', 'Recepción'], permissionKey: 'canCreateReservations' },
    });

    const bus = createAutomationEventBus({
      catalog: [autoRes02, autoRec01, autoEsp02, auxRoot, sysBlockedMgr, sysBlockedPerm],
    });
    const ran: string[] = [];
    const childResult: { current: Awaited<ReturnType<typeof bus.dispatch>> | null } = { current: null };

    bus.registerHandler('AUTO-RES-02', () => { ran.push('AUTO-RES-02'); });
    bus.registerHandler('AUTO-REC-01', () => { ran.push('AUTO-REC-01'); });
    bus.registerHandler('AUTO-ESP-02', () => { ran.push('AUTO-ESP-02'); });
    bus.registerHandler('AUTO-SYS-MGR-BLOCK', () => { ran.push('AUTO-SYS-MGR-BLOCK'); });
    bus.registerHandler('AUTO-SYS-PERM-BLOCK', () => { ran.push('AUTO-SYS-PERM-BLOCK'); });
    bus.registerHandler('AUTO-AUX-ROOT', async (_evt, ctx) => {
      ran.push('AUTO-AUX-ROOT');
      childResult.current = await ctx.emitChildEvent({ type: 'space.released' });
    });

    const sysOnRes02 = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.created',
        entityId: 'r-sys-1',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        idempotencyKey: 'sys-res-02',
      })
    );
    expect(sysOnRes02.executed).toEqual([]);
    expect(sysOnRes02.blocked).toEqual([{ ruleId: 'AUTO-RES-02', reason: 'ACTOR_REQUIRED' }]);

    const sysOnRec01 = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.replaced',
        entityId: 'r-sys-2',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        idempotencyKey: 'sys-rec-01',
      }),
      { humanConfirmed: true }
    );
    expect(sysOnRec01.executed).toEqual([]);
    expect(sysOnRec01.blocked).toEqual([{ ruleId: 'AUTO-REC-01', reason: 'ACTOR_REQUIRED' }]);

    const auxCascade = await bus.dispatch(
      createAutomationEvent({
        type: 'reservation.cancelled',
        entityId: 'r-aux-1',
        entityType: 'reservation',
        actorId: AUXILIAR.username,
        actorType: 'user',
        idempotencyKey: 'aux-cascade-1',
      }),
      { actor: AUXILIAR }
    );
    expect(auxCascade.executed).toEqual(['AUTO-AUX-ROOT']);
    expect(childResult.current?.executed).toEqual(['AUTO-ESP-02']);
    expect(childResult.current?.blocked).toEqual([
      { ruleId: 'AUTO-SYS-MGR-BLOCK', reason: 'MANAGER_ACTOR_REQUIRED' },
      { ruleId: 'AUTO-SYS-PERM-BLOCK', reason: 'ACTOR_REQUIRED' },
    ]);
    expect(ran).toEqual(['AUTO-AUX-ROOT', 'AUTO-ESP-02']);
  });

  it('prevents cross-entity AB-BA deadlocks, cascade default idempotency collisions, and negative/non-integer depth bypasses', async () => {
    // 1. Cross-entity AB-BA deadlock freedom
    const ruleA = makeRule({
      id: 'AUTO-AB-A',
      desencadenante: 'reservation.created',
      permisos: { requiredRoles: ['Sistema'] },
    });
    const ruleB = makeRule({
      id: 'AUTO-AB-B',
      desencadenante: 'reservation.updated',
      permisos: { requiredRoles: ['Sistema'] },
    });
    const ruleChild = makeRule({
      id: 'AUTO-AB-CHILD',
      desencadenante: 'space.released',
      permisos: { requiredRoles: ['Sistema'] },
    });
    const deadlockBus = createAutomationEventBus({ catalog: [ruleA, ruleB, ruleChild] });
    const childTargets: string[] = [];
    deadlockBus.registerHandler('AUTO-AB-A', async (_evt, ctx) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      await ctx.emitChildEvent({ type: 'space.released', entityId: 'ent-B' });
    });
    deadlockBus.registerHandler('AUTO-AB-B', async (_evt, ctx) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      await ctx.emitChildEvent({ type: 'space.released', entityId: 'ent-A' });
    });
    deadlockBus.registerHandler('AUTO-AB-CHILD', (evt) => {
      childTargets.push(evt.entityId);
    });

    const raceResult = await Promise.race([
      Promise.all([
        deadlockBus.dispatch(
          createAutomationEvent({
            type: 'reservation.created',
            entityId: 'ent-A',
            entityType: 'reservation',
            actorId: 'system',
            actorType: 'system',
            idempotencyKey: 'abba-a',
          })
        ),
        deadlockBus.dispatch(
          createAutomationEvent({
            type: 'reservation.updated',
            entityId: 'ent-B',
            entityType: 'reservation',
            actorId: 'system',
            actorType: 'system',
            idempotencyKey: 'abba-b',
          })
        ),
      ]),
      new Promise<'TIMEOUT'>((resolve) => setTimeout(() => resolve('TIMEOUT'), 600)),
    ]);
    expect(raceResult).not.toBe('TIMEOUT');
    expect(childTargets.sort()).toEqual(['ent-A', 'ent-B']);

    // 2. Cascade default idempotency disambiguation
    const col1 = makeRule({
      id: 'AUTO-COL-1',
      desencadenante: 'reservation.created',
      prioridad: 10,
      permisos: { requiredRoles: ['Sistema'] },
    });
    const col2 = makeRule({
      id: 'AUTO-COL-2',
      desencadenante: 'reservation.created',
      prioridad: 20,
      permisos: { requiredRoles: ['Sistema'] },
    });
    const colChild = makeRule({
      id: 'AUTO-COL-CHILD',
      desencadenante: 'space.released',
      permisos: { requiredRoles: ['Sistema'] },
    });
    const colBus = createAutomationEventBus({ catalog: [col1, col2, colChild] });
    const colPayloads: string[] = [];
    colBus.registerHandler('AUTO-COL-1', async (_evt, ctx) => {
      await ctx.emitChildEvent({ type: 'space.released', payload: { from: 'R1' } });
    });
    colBus.registerHandler('AUTO-COL-2', async (_evt, ctx) => {
      await ctx.emitChildEvent({ type: 'space.released', payload: { from: 'R2' } });
    });
    colBus.registerHandler('AUTO-COL-CHILD', (evt) => {
      colPayloads.push(String(evt.payload.from));
    });

    await colBus.dispatch(
      createAutomationEvent({
        type: 'reservation.created',
        entityId: 'res-col',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        idempotencyKey: 'col-root',
      })
    );
    expect(colPayloads).toEqual(['R1', 'R2']);

    // 3. Negative & non-integer depth rejection
    const negRes = await colBus.dispatch(
      createAutomationEvent({
        type: 'reservation.created',
        entityId: 'res-neg',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        depth: -5,
      }),
      { maxDepth: 0 }
    );
    expect(negRes.executed).toEqual([]);
    expect(negRes.blocked).toEqual([{ ruleId: '*', reason: 'INVALID_DEPTH' }]);

    const floatRes = await colBus.dispatch(
      createAutomationEvent({
        type: 'reservation.created',
        entityId: 'res-float',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        depth: 1.5,
      })
    );
    expect(floatRes.blocked).toEqual([{ ruleId: '*', reason: 'INVALID_DEPTH' }]);
  });

  it('does not poison idempotency cache on blocks/errors, deduplicates concurrent cross-entity keys, supports live getControlState, and redacts error secrets/phones', async () => {
    const confirmRule = makeRule({
      id: 'AUTO-RETRY-CONFIRM',
      desencadenante: 'reservation.deletion_requested',
      prioridad: 10,
      permisos: {
        requiredRoles: ['Coordinador'],
        requireManager: true,
        requireHumanConfirmation: true,
      },
    });
    const flakyRule = makeRule({
      id: 'AUTO-RETRY-FLAKY',
      desencadenante: 'reservation.updated',
      prioridad: 10,
      permisos: { requiredRoles: ['Sistema'] },
    });
    const liveParent = makeRule({
      id: 'AUTO-LIVE-PARENT',
      desencadenante: 'reservation.created',
      prioridad: 10,
      permisos: { requiredRoles: ['Sistema'] },
    });
    const liveChild = makeRule({
      id: 'AUTO-LIVE-CHILD',
      desencadenante: 'space.released',
      prioridad: 10,
      permisos: { requiredRoles: ['Sistema'] },
    });

    let liveControl = createDefaultAutomationControlState();
    const bus = createAutomationEventBus({
      catalog: [confirmRule, flakyRule, liveParent, liveChild],
      getControlState: () => liveControl,
    });

    let confirmRuns = 0;
    let flakyAttempt = 0;
    let liveChildRuns = 0;
    bus.registerHandler('AUTO-RETRY-CONFIRM', () => { confirmRuns += 1; });
    bus.registerHandler('AUTO-RETRY-FLAKY', async () => {
      flakyAttempt += 1;
      if (flakyAttempt === 1) {
        throw new Error('DB fail password=TopSecret99 api_key=RawKey88 phone +56 9 8765 4321 Basic ZGVtbzpzZWNyZXQ=');
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
    bus.registerHandler('AUTO-LIVE-PARENT', async (_evt, ctx) => {
      liveControl = setGlobalKillSwitch(liveControl, MANAGER, true, 'Mid-cascade stop');
      await ctx.emitChildEvent({ type: 'space.released' });
    });
    bus.registerHandler('AUTO-LIVE-CHILD', () => {
      liveChildRuns += 1;
    });

    // Retry after HUMAN_CONFIRMATION_REQUIRED
    const evtConfirm = createAutomationEvent({
      type: 'reservation.deletion_requested',
      entityId: 'res-retry-conf',
      entityType: 'reservation',
      actorId: MANAGER.username,
      actorType: 'user',
      idempotencyKey: 'retry-confirm-key',
    });
    const blockedConfirm = await bus.dispatch(evtConfirm, { actor: MANAGER, humanConfirmed: false });
    expect(blockedConfirm.blocked).toEqual([
      { ruleId: 'AUTO-RETRY-CONFIRM', reason: 'HUMAN_CONFIRMATION_REQUIRED' },
    ]);
    const retriedConfirm = await bus.dispatch(evtConfirm, { actor: MANAGER, humanConfirmed: true });
    expect(retriedConfirm.deduplicated).toBe(false);
    expect(retriedConfirm.executed).toEqual(['AUTO-RETRY-CONFIRM']);
    expect(confirmRuns).toBe(1);

    // Retry after error + redaction check
    const evtFlaky = createAutomationEvent({
      type: 'reservation.updated',
      entityId: 'res-retry-err',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'retry-flaky-key',
    });
    const firstErr = await bus.dispatch(evtFlaky);
    expect(firstErr.errors).toHaveLength(1);
    expect(firstErr.errors[0].error).not.toContain('TopSecret99');
    expect(firstErr.errors[0].error).not.toContain('RawKey88');
    expect(firstErr.errors[0].error).not.toContain('8765 4321');
    expect(firstErr.errors[0].error).not.toContain('ZGVtbzpzZWNyZXQ=');

    const retriedOk = await bus.dispatch(evtFlaky);
    expect(retriedOk.deduplicated).toBe(false);
    expect(retriedOk.executed).toEqual(['AUTO-RETRY-FLAKY']);

    // Concurrent cross-entity dispatches with same idempotencyKey
    const beforeConcurrent = flakyAttempt;
    const [c1, c2] = await Promise.all([
      bus.dispatch(
        createAutomationEvent({
          type: 'reservation.updated',
          entityId: 'ent-cross-1',
          entityType: 'reservation',
          actorId: 'system',
          actorType: 'system',
          idempotencyKey: 'concurrent-cross-key',
        })
      ),
      bus.dispatch(
        createAutomationEvent({
          type: 'reservation.updated',
          entityId: 'ent-cross-2',
          entityType: 'reservation',
          actorId: 'system',
          actorType: 'system',
          idempotencyKey: 'concurrent-cross-key',
        })
      ),
    ]);
    expect(flakyAttempt - beforeConcurrent).toBe(1);
    expect([c1.deduplicated, c2.deduplicated].sort()).toEqual([false, true]);

    // Mid-cascade immutable kill-switch via live getControlState + retry after unpause
    const evtLive = createAutomationEvent({
      type: 'reservation.created',
      entityId: 'res-live-ks',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'live-ks-key',
    });
    await bus.dispatch(evtLive);
    expect(liveChildRuns).toBe(0);

    // Also verify retry after GLOBAL_KILL_SWITCH block
    const pausedEvt = createAutomationEvent({
      type: 'reservation.created',
      entityId: 'res-ks-retry',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'ks-retry-key',
    });
    const blockedByKs = await bus.dispatch(pausedEvt);
    expect(blockedByKs.blocked).toEqual([{ ruleId: 'AUTO-LIVE-PARENT', reason: 'GLOBAL_KILL_SWITCH' }]);
    liveControl = setGlobalKillSwitch(liveControl, MANAGER, false);
    const unpausedOk = await bus.dispatch(pausedEvt);
    expect(unpausedOk.deduplicated).toBe(false);
    expect(unpausedOk.executed).toEqual(['AUTO-LIVE-PARENT']);
  });
});
