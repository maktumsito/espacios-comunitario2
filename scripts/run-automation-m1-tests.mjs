import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Register minimal loader hook so extensionless TypeScript relative imports and
// type-only imports from types.ts resolve cleanly under Node 22 strip-types.
const loaderCode = `
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier) && context.parentURL?.startsWith('file:')) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
      const candidate = path.resolve(parentDir, specifier + ext);
      if (fs.existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:') && url.endsWith('.ts')) {
    const filePath = fileURLToPath(url);
    const source = fs.readFileSync(filePath, 'utf8');
    const patched = source.replace(
      /import\\s+\\{([^}]+)\\}\\s+from\\s+(['"][^'"]*\\/types['"]);/g,
      'import type {$1} from $2;'
    );
    if (patched !== source) {
      return { format: 'module-typescript', source: patched, shortCircuit: true };
    }
  }
  return nextLoad(url, context);
}
`;

register(
  `data:text/javascript;base64,${Buffer.from(loaderCode, 'utf8').toString('base64')}`,
  pathToFileURL(path.resolve('.'))
);

const {
  AUTOMATION_RULE_DOMAINS,
  AUTOMATION_RULES_CATALOG,
  getRuleById,
  getRulesForTrigger,
  validateRuleRegistry,
} = await import('../src/utils/automationRuleRegistry.ts');

const {
  canManageAutomationControl,
  canModifyAutomationSecurityPolicy,
  createDefaultAutomationControlState,
  formatSantiagoControlTimestamp,
  getEffectiveRuleStatus,
  isAutomationExecutionAllowed,
  setGlobalKillSwitch,
  setRuleControlStatus,
} = await import('../src/utils/automationControl.ts');

const {
  MAX_AUTOMATION_DEPTH,
  createAutomationEvent,
  createAutomationEventBus,
} = await import('../src/utils/automationEventBus.ts');

const {
  buildAutomationAuditEntry,
  recordAutomationAudit,
  redactAutomationPayload,
  redactAutomationText,
} = await import('../server/automationAudit.ts');

const { sanitizeAuditEntriesForLocalStorage } = await import('../src/services/storageService.ts');

const MANAGER = { username: 'coord.demo', name: 'Coordinador Demo', role: 'Coordinador' };
const ADMIN = { username: 'admin.demo', name: 'Admin Demo', role: 'Administrador', isMasterAdmin: true };
const CRISTIAN = {
  username: 'cristian shute',
  name: 'Cristian Shute',
  role: 'Administrador',
  isMasterAdmin: true,
};
const AUXILIAR = { username: 'aux.demo', name: 'Auxiliar Demo', role: 'Auxiliar' };
const RECEPCION = {
  username: 'recep.demo',
  name: 'Recepcion Demo',
  role: 'Recepción',
  canCreateReservations: true,
  canEditReservations: false,
  canDeleteReservations: false,
};

const results = [];
async function test(id, category, fn) {
  try {
    await fn();
    results.push({ id, category, status: 'PASSED' });
  } catch (err) {
    results.push({
      id,
      category,
      status: 'FAILED',
      error: err?.stack || err?.message || String(err),
    });
  }
}

await test('M1-REG-001', 'Registry', () => {
  const validation = validateRuleRegistry(AUTOMATION_RULES_CATALOG);
  assert.deepEqual(validation, { valid: true, errors: [] });

  const domains = new Set(AUTOMATION_RULES_CATALOG.map((r) => r.dominio));
  for (const domain of AUTOMATION_RULE_DOMAINS) {
    assert.equal(domains.has(domain), true, `Missing domain: ${domain}`);
  }

  const allDeps = new Set(AUTOMATION_RULES_CATALOG.flatMap((r) => [...r.dependencias]));
  for (let i = 1; i <= 15; i += 1) {
    const code = `BR-${String(i).padStart(2, '0')}`;
    assert.equal(allDeps.has(code), true, `Missing BR anchor: ${code}`);
  }
});

await test('M1-REG-002', 'Registry', () => {
  assert.equal(getRuleById('AUTO-RES-01')?.dominio, 'reservas');
  assert.equal(getRuleById('NO-EXISTE'), undefined);

  const custom = [
    { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-Z', desencadenante: 'reservation.created', prioridad: 30 },
    { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-B', desencadenante: ['reservation.created'], prioridad: 10 },
    { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-A', desencadenante: '*', prioridad: 10 },
  ];
  assert.deepEqual(
    getRulesForTrigger('reservation.created', custom).map((r) => r.id),
    ['AUTO-A', 'AUTO-B', 'AUTO-Z']
  );
});

await test('M1-REG-003', 'Registry Negative', () => {
  const base = AUTOMATION_RULES_CATALOG[0];

  const dup = validateRuleRegistry([base, { ...base }]);
  assert.equal(dup.valid, false);
  assert.equal(dup.errors.some((e) => e.includes('duplicado')), true);

  const cycle = validateRuleRegistry([
    { ...base, id: 'AUTO-C1', dependencias: ['AUTO-C2'] },
    { ...base, id: 'AUTO-C2', dependencias: ['AUTO-C1'] },
  ]);
  assert.equal(cycle.valid, false);
  assert.equal(cycle.errors.some((e) => e.includes('Dependencia circular')), true);

  const missingDep = validateRuleRegistry([
    { ...base, id: 'AUTO-BAD-DEP', dependencias: ['AUTO-UNKNOWN'] },
  ]);
  assert.equal(missingDep.valid, false);

  const badLevelDomain = validateRuleRegistry([
    { ...base, id: 'AUTO-BAD-META', nivel: 99, dominio: 'inventado' },
  ]);
  assert.equal(badLevelDomain.valid, false);
  assert.equal(badLevelDomain.errors.some((e) => e.includes('nivel')), true);
  assert.equal(badLevelDomain.errors.some((e) => e.includes('dominio')), true);
});

await test('M1-BUS-001', 'Event Bus Idempotency', async () => {
  let count = 0;
  const rule = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-BUS-IDEM',
    desencadenante: 'reservation.created',
    dependencias: [],
    permisos: { requiredRoles: ['Sistema'] },
  };
  const bus = createAutomationEventBus({ catalog: [rule], maxIdempotencyEntries: 2 });
  bus.registerHandler(rule.id, () => {
    count += 1;
  });

  const evt = createAutomationEvent({
    type: 'reservation.created',
    entityId: 'res-1',
    entityType: 'reservation',
    actorId: 'system',
    actorType: 'system',
    idempotencyKey: 'k-1',
  });
  const r1 = await bus.dispatch(evt);
  const r2 = await bus.dispatch(evt);
  assert.equal(r1.deduplicated, false);
  assert.equal(r2.deduplicated, true);
  assert.equal(count, 1);

  await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.created',
      entityId: 'res-2',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'k-2',
    })
  );
  await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.created',
      entityId: 'res-3',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'k-3',
    })
  );
  assert.equal(bus.getIdempotencyCacheSize(), 2);
});

await test('M1-BUS-002', 'Event Bus Concurrency Lock', async () => {
  const order = [];
  const rule = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-BUS-LOCK',
    desencadenante: 'reservation.updated',
    dependencias: [],
    permisos: { requiredRoles: ['Sistema'] },
  };
  const bus = createAutomationEventBus({ catalog: [rule] });
  bus.registerHandler(rule.id, async (event) => {
    const tag = String(event.payload.tag);
    order.push(`start:${tag}`);
    await new Promise((resolve) => setTimeout(resolve, tag === 'first' ? 20 : 5));
    order.push(`end:${tag}`);
  });

  await Promise.all([
    bus.dispatch(
      createAutomationEvent({
        type: 'reservation.updated',
        entityId: 'ent-lock',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        idempotencyKey: 'lock-a',
        payload: { tag: 'first' },
      })
    ),
    bus.dispatch(
      createAutomationEvent({
        type: 'reservation.updated',
        entityId: 'ent-lock',
        entityType: 'reservation',
        actorId: 'system',
        actorType: 'system',
        idempotencyKey: 'lock-b',
        payload: { tag: 'second' },
      })
    ),
  ]);

  assert.deepEqual(order, ['start:first', 'end:first', 'start:second', 'end:second']);
});

await test('M1-BUS-003', 'Event Bus Cycle & Depth Guards', async () => {
  const ruleA = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-LOOP-A',
    desencadenante: 'reservation.cancelled',
    dependencias: [],
    permisos: { requiredRoles: ['Sistema'] },
  };
  const ruleB = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-LOOP-B',
    desencadenante: 'space.released',
    dependencias: [],
    permisos: { requiredRoles: ['Sistema'] },
  };

  const bus = createAutomationEventBus({ catalog: [ruleA, ruleB] });
  let childB = null;
  bus.registerHandler('AUTO-LOOP-A', async (_evt, ctx) => {
    await ctx.emitChildEvent({ type: 'space.released', idempotencyKey: 'child-b' });
  });
  bus.registerHandler('AUTO-LOOP-B', async (_evt, ctx) => {
    childB = await ctx.emitChildEvent({ type: 'reservation.cancelled', idempotencyKey: 'child-a' });
  });

  const root = await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.cancelled',
      entityId: 'res-cycle',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'root-cycle',
    })
  );
  assert.deepEqual(root.executed, ['AUTO-LOOP-A']);
  assert.equal(
    childB.skipped.some((s) => s.ruleId === 'AUTO-LOOP-A' && s.reason === 'CYCLE_DETECTED'),
    true
  );

  const maxDepthRes = await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.cancelled',
      entityId: 'res-depth',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      depth: MAX_AUTOMATION_DEPTH + 1,
    })
  );
  assert.deepEqual(maxDepthRes.blocked, [{ ruleId: '*', reason: 'MAX_DEPTH_EXCEEDED' }]);
});

await test('M1-BUS-004', 'Event Bus RBAC, Confirmation & Error Isolation', async () => {
  const mgrRule = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-MGR-ONLY',
    desencadenante: 'reservation.deletion_requested',
    prioridad: 10,
    dependencias: [],
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador'],
      requireManager: true,
      requireHumanConfirmation: true,
    },
  };
  const badRule = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-FAIL',
    desencadenante: 'reservation.created',
    prioridad: 10,
    dependencias: [],
    permisos: { requiredRoles: ['Recepción', 'Coordinador'] },
  };
  const okRule = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-OK',
    desencadenante: 'reservation.created',
    prioridad: 20,
    dependencias: [],
    permisos: { requiredRoles: ['Recepción', 'Coordinador'], permissionKey: 'canCreateReservations' },
  };

  const bus = createAutomationEventBus({ catalog: [mgrRule, badRule, okRule] });
  bus.registerHandler('AUTO-MGR-ONLY', () => 'ok');
  bus.registerHandler('AUTO-FAIL', () => {
    throw new Error('Error Bearer SuperSecretToken999 correo vecino@ejemplo.cl RUT 12.345.678-5');
  });
  bus.registerHandler('AUTO-OK', () => 'done');

  const resErr = await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.created',
      entityId: 'res-iso',
      entityType: 'reservation',
      actorId: RECEPCION.username,
      actorType: 'user',
      idempotencyKey: 'iso-1',
    }),
    { actor: RECEPCION }
  );
  assert.deepEqual(resErr.executed, ['AUTO-OK']);
  assert.equal(resErr.errors.length, 1);
  assert.equal(resErr.errors[0].error.includes('SuperSecretToken999'), false);
  assert.equal(resErr.errors[0].error.includes('vecino@ejemplo.cl'), false);
  assert.equal(resErr.errors[0].error.includes('12.345.678-5'), false);

  const resAux = await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.deletion_requested',
      entityId: 'res-del-aux',
      entityType: 'reservation',
      actorId: AUXILIAR.username,
      actorType: 'user',
      idempotencyKey: 'aux-1',
    }),
    { actor: AUXILIAR, humanConfirmed: true }
  );
  assert.deepEqual(resAux.blocked, [{ ruleId: 'AUTO-MGR-ONLY', reason: 'INSUFFICIENT_ROLE' }]);
});

await test('M1-BUS-005', 'System Actor RBAC & Auxiliar Cascade Scoping', async () => {
  const autoRes02 = getRuleById('AUTO-RES-02');
  const autoRec01 = getRuleById('AUTO-REC-01');
  const autoEsp02 = getRuleById('AUTO-ESP-02');
  const auxRoot = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-AUX-CASCADE',
    desencadenante: 'reservation.cancelled',
    prioridad: 5,
    dependencias: [],
    permisos: { requiredRoles: ['Auxiliar', 'Coordinador'], requireManager: false },
  };
  const mgrChild = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-CHILD-MGR',
    desencadenante: 'space.released',
    prioridad: 10,
    dependencias: [],
    permisos: { requiredRoles: ['Sistema', 'Coordinador'], requireManager: true },
  };
  const permChild = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-CHILD-PERM',
    desencadenante: 'space.released',
    prioridad: 15,
    dependencias: [],
    permisos: { requiredRoles: ['Sistema', 'Recepción'], permissionKey: 'canCreateReservations' },
  };

  const bus = createAutomationEventBus({
    catalog: [autoRes02, autoRec01, autoEsp02, auxRoot, mgrChild, permChild],
  });
  const ran = [];
  let childRes = null;
  bus.registerHandler('AUTO-RES-02', () => ran.push('AUTO-RES-02'));
  bus.registerHandler('AUTO-REC-01', () => ran.push('AUTO-REC-01'));
  bus.registerHandler('AUTO-ESP-02', () => ran.push('AUTO-ESP-02'));
  bus.registerHandler('AUTO-CHILD-MGR', () => ran.push('AUTO-CHILD-MGR'));
  bus.registerHandler('AUTO-CHILD-PERM', () => ran.push('AUTO-CHILD-PERM'));
  bus.registerHandler('AUTO-AUX-CASCADE', async (_evt, ctx) => {
    ran.push('AUTO-AUX-CASCADE');
    childRes = await ctx.emitChildEvent({ type: 'space.released' });
  });

  const sysRes02 = await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.created',
      entityId: 'sys-r1',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'm1-sys-res02',
    })
  );
  assert.deepEqual(sysRes02.executed, []);
  assert.deepEqual(sysRes02.blocked, [{ ruleId: 'AUTO-RES-02', reason: 'ACTOR_REQUIRED' }]);

  const sysRec01 = await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.replaced',
      entityId: 'sys-r2',
      entityType: 'reservation',
      actorId: 'system',
      actorType: 'system',
      idempotencyKey: 'm1-sys-rec01',
    }),
    { humanConfirmed: true }
  );
  assert.deepEqual(sysRec01.executed, []);
  assert.deepEqual(sysRec01.blocked, [{ ruleId: 'AUTO-REC-01', reason: 'ACTOR_REQUIRED' }]);

  const auxRes = await bus.dispatch(
    createAutomationEvent({
      type: 'reservation.cancelled',
      entityId: 'aux-r1',
      entityType: 'reservation',
      actorId: AUXILIAR.username,
      actorType: 'user',
      idempotencyKey: 'm1-aux-cascade',
    }),
    { actor: AUXILIAR }
  );
  assert.deepEqual(auxRes.executed, ['AUTO-AUX-CASCADE']);
  assert.deepEqual(childRes.executed, ['AUTO-ESP-02']);
  assert.deepEqual(childRes.blocked, [
    { ruleId: 'AUTO-CHILD-MGR', reason: 'MANAGER_ACTOR_REQUIRED' },
    { ruleId: 'AUTO-CHILD-PERM', reason: 'ACTOR_REQUIRED' },
  ]);
  assert.deepEqual(ran, ['AUTO-AUX-CASCADE', 'AUTO-ESP-02']);
});

await test('M1-BUS-006', 'Cross-Entity Deadlock Freedom, Cascade Keys, Negative Depth & Retry Recovery', async () => {
  // AB-BA deadlock freedom
  const ruleA = { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-M1-A', desencadenante: 'reservation.created', dependencias: [], permisos: { requiredRoles: ['Sistema'] } };
  const ruleB = { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-M1-B', desencadenante: 'reservation.updated', dependencias: [], permisos: { requiredRoles: ['Sistema'] } };
  const ruleC = { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-M1-C', desencadenante: 'space.released', dependencias: [], permisos: { requiredRoles: ['Sistema'] } };
  const bus = createAutomationEventBus({ catalog: [ruleA, ruleB, ruleC] });
  const targets = [];
  bus.registerHandler('AUTO-M1-A', async (_evt, ctx) => {
    await new Promise((r) => setTimeout(r, 15));
    await ctx.emitChildEvent({ type: 'space.released', entityId: 'ent-B' });
  });
  bus.registerHandler('AUTO-M1-B', async (_evt, ctx) => {
    await new Promise((r) => setTimeout(r, 15));
    await ctx.emitChildEvent({ type: 'space.released', entityId: 'ent-A' });
  });
  bus.registerHandler('AUTO-M1-C', (evt) => targets.push(evt.entityId));

  const race = await Promise.race([
    Promise.all([
      bus.dispatch(createAutomationEvent({ type: 'reservation.created', entityId: 'ent-A', entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: 'ab-1' })),
      bus.dispatch(createAutomationEvent({ type: 'reservation.updated', entityId: 'ent-B', entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: 'ab-2' })),
    ]),
    new Promise((r) => setTimeout(() => r('DEADLOCK_TIMEOUT'), 600)),
  ]);
  assert.notEqual(race, 'DEADLOCK_TIMEOUT');
  assert.deepEqual(targets.sort(), ['ent-A', 'ent-B']);

  // Two rules in one cascade emitting child space.released without explicit key
  const col1 = { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-COL-1', desencadenante: 'reservation.created', prioridad: 10, dependencias: [], permisos: { requiredRoles: ['Sistema'] } };
  const col2 = { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-COL-2', desencadenante: 'reservation.created', prioridad: 20, dependencias: [], permisos: { requiredRoles: ['Sistema'] } };
  const colChild = { ...AUTOMATION_RULES_CATALOG[0], id: 'AUTO-COL-C', desencadenante: 'space.released', dependencias: [], permisos: { requiredRoles: ['Sistema'] } };
  const colBus = createAutomationEventBus({ catalog: [col1, col2, colChild] });
  const payloads = [];
  colBus.registerHandler('AUTO-COL-1', async (_e, ctx) => ctx.emitChildEvent({ type: 'space.released', payload: { from: 'R1' } }));
  colBus.registerHandler('AUTO-COL-2', async (_e, ctx) => ctx.emitChildEvent({ type: 'space.released', payload: { from: 'R2' } }));
  colBus.registerHandler('AUTO-COL-C', (e) => payloads.push(e.payload.from));
  await colBus.dispatch(createAutomationEvent({ type: 'reservation.created', entityId: 'col-ent', entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: 'col-k' }));
  assert.deepEqual(payloads, ['R1', 'R2']);

  // Negative depth blocked even with maxDepth: 0
  const neg = await colBus.dispatch(
    createAutomationEvent({ type: 'reservation.created', entityId: 'neg-ent', entityType: 'reservation', actorId: 'system', actorType: 'system', depth: -5 }),
    { maxDepth: 0 }
  );
  assert.deepEqual(neg.executed, []);
  assert.deepEqual(neg.blocked, [{ ruleId: '*', reason: 'INVALID_DEPTH' }]);

  // Retry after HUMAN_CONFIRMATION_REQUIRED, GLOBAL_KILL_SWITCH, handler error, concurrent cross-entity key, live getControlState, and error redaction
  let liveState = createDefaultAutomationControlState();
  const confirmRule = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-CONF-RETRY',
    desencadenante: 'reservation.deletion_requested',
    dependencias: [],
    permisos: { requiredRoles: ['Coordinador'], requireManager: true, requireHumanConfirmation: true },
  };
  const flakyRule = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-FLAKY-RETRY',
    desencadenante: 'reservation.updated',
    dependencias: [],
    permisos: { requiredRoles: ['Sistema'] },
  };
  const ksParent = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-KS-PARENT',
    desencadenante: 'reservation.created',
    dependencias: [],
    permisos: { requiredRoles: ['Sistema'] },
  };
  const ksChild = {
    ...AUTOMATION_RULES_CATALOG[0],
    id: 'AUTO-KS-CHILD',
    desencadenante: 'space.released',
    dependencias: [],
    permisos: { requiredRoles: ['Sistema'] },
  };
  const retryBus = createAutomationEventBus({
    catalog: [confirmRule, flakyRule, ksParent, ksChild],
    getControlState: () => liveState,
  });
  let flakyRuns = 0;
  let ksChildRuns = 0;
  retryBus.registerHandler('AUTO-CONF-RETRY', () => 'confirmed');
  retryBus.registerHandler('AUTO-FLAKY-RETRY', async () => {
    flakyRuns += 1;
    if (flakyRuns === 1) {
      throw new Error('DB fail password=TopSecret99 api_key=RawKey88 phone +56 9 8765 4321');
    }
    await new Promise((r) => setTimeout(r, 15));
  });
  retryBus.registerHandler('AUTO-KS-PARENT', async (_e, ctx) => {
    liveState = setGlobalKillSwitch(liveState, MANAGER, true, 'Mid-cascade');
    await ctx.emitChildEvent({ type: 'space.released' });
  });
  retryBus.registerHandler('AUTO-KS-CHILD', () => { ksChildRuns += 1; });

  const confEvt = createAutomationEvent({ type: 'reservation.deletion_requested', entityId: 'r-c', entityType: 'reservation', actorId: MANAGER.username, actorType: 'user', idempotencyKey: 'retry-conf' });
  const b1 = await retryBus.dispatch(confEvt, { actor: MANAGER, humanConfirmed: false });
  assert.deepEqual(b1.blocked, [{ ruleId: 'AUTO-CONF-RETRY', reason: 'HUMAN_CONFIRMATION_REQUIRED' }]);
  const b2 = await retryBus.dispatch(confEvt, { actor: MANAGER, humanConfirmed: true });
  assert.equal(b2.deduplicated, false);
  assert.deepEqual(b2.executed, ['AUTO-CONF-RETRY']);

  const errEvt = createAutomationEvent({ type: 'reservation.updated', entityId: 'r-e', entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: 'retry-err' });
  const e1 = await retryBus.dispatch(errEvt);
  assert.equal(e1.errors.length, 1);
  assert.equal(e1.errors[0].error.includes('TopSecret99'), false);
  assert.equal(e1.errors[0].error.includes('RawKey88'), false);
  assert.equal(e1.errors[0].error.includes('8765 4321'), false);
  const e2 = await retryBus.dispatch(errEvt);
  assert.equal(e2.deduplicated, false);
  assert.deepEqual(e2.executed, ['AUTO-FLAKY-RETRY']);

  const beforeCross = flakyRuns;
  const [x1, x2] = await Promise.all([
    retryBus.dispatch(createAutomationEvent({ type: 'reservation.updated', entityId: 'x-1', entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: 'cross-k' })),
    retryBus.dispatch(createAutomationEvent({ type: 'reservation.updated', entityId: 'x-2', entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: 'cross-k' })),
  ]);
  assert.equal(flakyRuns - beforeCross, 1);
  assert.deepEqual([x1.deduplicated, x2.deduplicated].sort(), [false, true]);

  await retryBus.dispatch(createAutomationEvent({ type: 'reservation.created', entityId: 'ks-1', entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: 'ks-live' }));
  assert.equal(ksChildRuns, 0);

  const ksBlockedEvt = createAutomationEvent({ type: 'reservation.created', entityId: 'ks-2', entityType: 'reservation', actorId: 'system', actorType: 'system', idempotencyKey: 'ks-retry' });
  const ksBlocked = await retryBus.dispatch(ksBlockedEvt);
  assert.deepEqual(ksBlocked.blocked, [{ ruleId: 'AUTO-KS-PARENT', reason: 'GLOBAL_KILL_SWITCH' }]);
  liveState = setGlobalKillSwitch(liveState, MANAGER, false);
  const ksUnpaused = await retryBus.dispatch(ksBlockedEvt);
  assert.equal(ksUnpaused.deduplicated, false);
  assert.deepEqual(ksUnpaused.executed, ['AUTO-KS-PARENT']);
});

await test('M1-CTL-001', 'Supervision Control & RBAC', () => {
  assert.equal(canManageAutomationControl(ADMIN), true);
  assert.equal(canManageAutomationControl(MANAGER), true);
  assert.equal(canManageAutomationControl(AUXILIAR), false);
  assert.equal(canManageAutomationControl(RECEPCION), false);

  assert.equal(canModifyAutomationSecurityPolicy(CRISTIAN), true);
  assert.equal(canModifyAutomationSecurityPolicy(ADMIN), false);
  assert.match(formatSantiagoControlTimestamp(), /\[America\/Santiago\]$/);

  let state = createDefaultAutomationControlState();
  assert.throws(() => setGlobalKillSwitch(state, AUXILIAR, true, 'No autorizado'));
  assert.throws(() => setRuleControlStatus(state, RECEPCION, 'AUTO-RES-01', 'pausada'));
  assert.throws(() =>
    setRuleControlStatus(state, MANAGER, 'AUTO-NO-EXISTE', 'pausada', 'x', AUTOMATION_RULES_CATALOG)
  );

  state = setRuleControlStatus(state, MANAGER, 'AUTO-RES-01', 'pausada', 'Pausa', AUTOMATION_RULES_CATALOG);
  assert.equal(getEffectiveRuleStatus(AUTOMATION_RULES_CATALOG[0], state), 'pausada');
  assert.deepEqual(isAutomationExecutionAllowed('AUTO-RES-01', state, AUTOMATION_RULES_CATALOG), {
    allowed: false,
    reason: 'RULE_PAUSED',
  });

  state = setGlobalKillSwitch(state, ADMIN, true, 'Emergencia');
  assert.deepEqual(isAutomationExecutionAllowed('AUTO-ESP-01', state, AUTOMATION_RULES_CATALOG), {
    allowed: false,
    reason: 'GLOBAL_KILL_SWITCH',
  });

  state = setGlobalKillSwitch(state, ADMIN, false);
  assert.equal(state.killSwitchReason, undefined);
  assert.deepEqual(isAutomationExecutionAllowed('AUTO-ESP-01', state, AUTOMATION_RULES_CATALOG), {
    allowed: true,
  });
});

await test('M1-AUD-001', 'Server Automation Audit & Redaction', async () => {
  const rawText =
    'Fallo token=Secret123 password="my secret pass" Authorization: Basic dXNlcjpwYXNz AIzaSyDummyApiKey9876 Bearer JwtTokenValue999 vecino@ejemplo.cl RUT 12.345.678-9 fono +56 9 8765 4321';
  const cleanText = redactAutomationText(rawText);
  for (const sensitive of ['Secret123', 'my secret pass', 'dXNlcjpwYXNz', 'AIzaSyDummyApiKey9876', 'JwtTokenValue999', 'vecino@ejemplo.cl', '12.345.678-9', '8765 4321']) {
    assert.equal(cleanText.includes(sensitive), false, `Exposed: ${sensitive}`);
  }

  const redactedObj = redactAutomationPayload({
    safeCount: 3,
    createdAt: new Date('2026-12-02T12:00:00.000Z'),
    failure: new Error('Error password="secret val" vecino@ejemplo.cl'),
    nested: {
      password: 'hidden',
      api_key: 'AIzaSyHiddenKey111',
      accessToken: 'ya29.hidden',
      cartaCompromisoAdjunta: { dataUrl: 'data:application/pdf;base64,AAA' },
      note: 'Contacto apoderado@ejemplo.cl Av. Apoquindo 3400',
    },
  });
  assert.equal(redactedObj.safeCount, 3);
  assert.equal(redactedObj.createdAt, '2026-12-02T12:00:00.000Z');
  assert.equal(redactedObj.failure.message.includes('secret val'), false);
  assert.equal(redactedObj.failure.message.includes('vecino@ejemplo.cl'), false);
  assert.equal('password' in redactedObj.nested, false);
  assert.equal('api_key' in redactedObj.nested, false);
  assert.equal('accessToken' in redactedObj.nested, false);
  assert.equal('cartaCompromisoAdjunta' in redactedObj.nested, false);
  assert.equal(redactedObj.nested.note.includes('apoderado@ejemplo.cl'), false);

  const built = buildAutomationAuditEntry({
    actorType: 'system',
    automationRuleId: 'AUTO-CLN-01',
    description: 'Limpieza con secreto AIzaSySecretKey12345',
    metadata: { rut: '12.345.678-9', purgedCount: 4 },
  });
  assert.equal(built.actorType, 'system');
  assert.equal(built.automationRuleId, 'AUTO-CLN-01');
  assert.equal(built.description.includes('AIzaSySecretKey12345'), false);
  assert.equal('rut' in (built.metadata || {}), false);
  assert.equal(built.metadata?.purgedCount, 4);

  const memEntry = await recordAutomationAudit(null, {
    actorType: 'user',
    automationRuleId: 'AUTO-LOT-01',
    action: 'AUTOMATION_CONTROL',
    description: 'Pausa manual',
  });
  assert.equal(memEntry.actorType, 'user');
  assert.equal(memEntry.action, 'AUTOMATION_CONTROL');
});

await test('M1-AUD-002', 'Storage & ReservationApi Traceability Contract', () => {
  const sanitized = sanitizeAuditEntriesForLocalStorage([
    {
      id: 'AUDIT_AUTO_1',
      timestamp: '2026-12-02T12:00:00Z',
      user: 'Sistema',
      userRole: 'Sistema',
      actorType: 'system',
      automationRuleId: 'AUTO-CLN-01',
      action: 'AUTOMATION_EXECUTION',
      description: 'Purga diaria',
      reservaId: 'AUTO-CLN-01',
      previousState: [{ id: 'heavy' }],
    },
    {
      id: 'AUDIT_LEGACY_1',
      timestamp: '2026-11-01T10:00:00Z',
      user: 'Admin',
      action: 'CREATE',
      description: 'Legado',
      reservaId: 'res-leg',
    },
  ]);

  assert.equal(sanitized[0].actorType, 'system');
  assert.equal(sanitized[0].automationRuleId, 'AUTO-CLN-01');
  assert.equal(sanitized[0].previousState, undefined);
  assert.equal(sanitized[1].actorType, undefined);
  assert.equal(sanitized[1].automationRuleId, undefined);

  const reservationApiCode = fs.readFileSync(path.resolve('server/reservationApi.ts'), 'utf8');
  assert.match(reservationApiCode, /parseAuditActorType/);
  assert.match(reservationApiCode, /parseAutomationRuleId/);
  assert.match(reservationApiCode, /"AUTOMATION_EXECUTION"/);
  assert.match(reservationApiCode, /"AUTOMATION_CONTROL"/);
  assert.match(reservationApiCode, /redactAutomationText/);
  assert.match(reservationApiCode, /req\.body\.previousState !== undefined \|\| req\.body\.newState !== undefined/);
});

const passed = results.filter((r) => r.status === 'PASSED').length;
const failed = results.filter((r) => r.status === 'FAILED');
console.log(
  JSON.stringify(
    {
      totalExecuted: results.length,
      passed,
      failedCount: failed.length,
      results,
    },
    null,
    2
  )
);
if (failed.length > 0) {
  process.exitCode = 1;
}
