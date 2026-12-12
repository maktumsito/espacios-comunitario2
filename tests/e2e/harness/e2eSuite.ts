import assert from 'node:assert/strict';

export type E2EStatus =
  | 'PASSED'
  | 'FAILED'
  | 'PENDING_MILESTONE'
  | 'SKIPPED_MISSING_NODE_MODULES';

export type ContractTag = 'Baseline' | 'M1' | 'M2' | 'M3' | 'M4';
export type MilestoneTag = 'M1' | 'M2' | 'M3' | 'M4';
export type E2ETier = 1 | 2 | 3 | 4;

export type R5Category =
  | 'Tareas rutinarias'
  | 'Reservas y disponibilidad'
  | 'Actividades recurrentes'
  | 'Inscripciones y cupos'
  | 'Asignación de recursos'
  | 'Cálculos e informes'
  | 'Alertas y recordatorios'
  | 'Procesamiento por lotes'
  | 'Concurrencia y duplicidades'
  | 'Fallos/recuperación/reversión';

export interface E2ERunContext {
  createTempDir: (prefix?: string) => string;
  readWorkspaceFile: (relPath: string) => string;
  workspaceFileExists: (relPath: string) => boolean;
  registerCleanup: (fn: () => void) => void;
  cleanup: () => void;
}

export interface E2EScenario {
  id: string;
  tier: E2ETier;
  featureGroup: string;
  title: string;
  contracts: readonly ContractTag[];
  r5Category: R5Category;
  run: (ctx: E2ERunContext) => Promise<void> | void;
}

export interface E2EResult {
  id: string;
  tier: E2ETier;
  featureGroup: string;
  title: string;
  contracts: readonly ContractTag[];
  r5Category: R5Category;
  status: E2EStatus;
  durationMs: number;
  milestone?: MilestoneTag;
  missingPackage?: string;
  detail?: string;
  error?: string;
}

export interface E2ESuiteSummary {
  total: number;
  passed: number;
  failed: number;
  pendingMilestone: number;
  skippedMissingNodeModules: number;
  pendingByMilestone: Record<string, number>;
  skippedByPackage: Record<string, number>;
  results: E2EResult[];
}

export class PendingMilestoneError extends Error {
  milestone: MilestoneTag;
  detail: string;

  constructor(milestone: MilestoneTag, detail: string) {
    super(`[${milestone}] ${detail}`);
    this.name = 'PendingMilestoneError';
    this.milestone = milestone;
    this.detail = detail;
  }
}

export class MissingNodeModuleError extends Error {
  pkg: string;
  detail: string;

  constructor(pkg: string, detail?: string) {
    super(detail || `Dependencia externa '${pkg}' ausente en node_modules.`);
    this.name = 'MissingNodeModuleError';
    this.pkg = pkg;
    this.detail = detail || `Dependencia externa '${pkg}' ausente en node_modules.`;
  }
}

const EXTERNAL_PACKAGES = new Set(['zod', 'fuse.js', 'date-fns', 'jspdf', 'jspdf-autotable', 'xlsx', 'express']);

export function detectMissingExternalPackage(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const errObj = err as { code?: string; message?: string; pkg?: string };
  if (err instanceof MissingNodeModuleError) {
    return err.pkg;
  }
  const msg = String(errObj.message || '');
  if (msg.startsWith('MISSING_NODE_MODULE:')) {
    return msg.slice('MISSING_NODE_MODULE:'.length).trim() || 'node_modules';
  }
  if (errObj.code === 'ERR_MODULE_NOT_FOUND' || msg.includes('Cannot find package') || msg.includes('Cannot find module')) {
    const pkgMatch = msg.match(/Cannot find (?:package|module) '([^']+)'/);
    if (pkgMatch) {
      const candidate = pkgMatch[1];
      const isLocalOrBuiltin =
        candidate.startsWith('.') ||
        candidate.startsWith('/') ||
        candidate.startsWith('\\\\') ||
        /^[A-Za-z]:[\\/]/.test(candidate) ||
        candidate.startsWith('file:') ||
        candidate.startsWith('node:') ||
        candidate.startsWith('@/');
      if (!isLocalOrBuiltin) {
        const rootPkg = candidate.startsWith('@') ? candidate.split('/').slice(0, 2).join('/') : candidate.split('/')[0];
        if (EXTERNAL_PACKAGES.has(rootPkg) || !candidate.endsWith('.ts')) {
          return rootPkg;
        }
      }
    }
  }
  return null;
}

export function isLocalModuleMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const errObj = err as { code?: string; message?: string };
  if (errObj.code !== 'ERR_MODULE_NOT_FOUND' && !String(errObj.message || '').includes('Cannot find module')) {
    return false;
  }
  return detectMissingExternalPackage(err) === null;
}

export async function probeMilestoneModule<T extends Record<string, unknown>>(
  specifiers: readonly string[],
  milestone: MilestoneTag,
  featureLabel: string
): Promise<{ mod: T; specifier: string }> {
  let lastLocalErr: unknown = null;
  for (const specifier of specifiers) {
    try {
      const mod = (await import(specifier)) as T;
      return { mod, specifier };
    } catch (err) {
      const missingPkg = detectMissingExternalPackage(err);
      if (missingPkg) {
        throw new MissingNodeModuleError(missingPkg, `${featureLabel}: requiere '${missingPkg}' (${specifier}).`);
      }
      if (isLocalModuleMissingError(err)) {
        lastLocalErr = err;
        continue;
      }
      throw err;
    }
  }
  const reason = lastLocalErr instanceof Error ? lastLocalErr.message : specifiers.join(', ');
  throw new PendingMilestoneError(milestone, `${featureLabel}: pendiente en workspace (${reason}).`);
}

export async function importExternalAware<T extends Record<string, unknown>>(specifier: string): Promise<T> {
  try {
    return (await import(specifier)) as T;
  } catch (err) {
    const missingPkg = detectMissingExternalPackage(err);
    if (missingPkg) {
      throw new MissingNodeModuleError(missingPkg, `Módulo '${specifier}' requiere paquete '${missingPkg}'.`);
    }
    throw err;
  }
}

export function requireExport<T>(
  mod: Record<string, unknown>,
  exportName: string,
  milestone: MilestoneTag,
  featureLabel: string
): T {
  const val = mod[exportName];
  if (val === undefined) {
    throw new PendingMilestoneError(milestone, `${featureLabel}: export '${exportName}' aún no implementado.`);
  }
  return val as T;
}

export const e2eAssert: typeof assert = assert;

export async function executeSingleScenario(
  scenario: E2EScenario,
  ctxFactory: () => E2ERunContext
): Promise<E2EResult> {
  const started = Date.now();
  const ctx = ctxFactory();
  try {
    await scenario.run(ctx);
    return {
      id: scenario.id,
      tier: scenario.tier,
      featureGroup: scenario.featureGroup,
      title: scenario.title,
      contracts: scenario.contracts,
      r5Category: scenario.r5Category,
      status: 'PASSED',
      durationMs: Date.now() - started,
    };
  } catch (err) {
    if (err instanceof PendingMilestoneError) {
      return {
        id: scenario.id,
        tier: scenario.tier,
        featureGroup: scenario.featureGroup,
        title: scenario.title,
        contracts: scenario.contracts,
        r5Category: scenario.r5Category,
        status: 'PENDING_MILESTONE',
        durationMs: Date.now() - started,
        milestone: err.milestone,
        detail: err.detail,
      };
    }
    const missingPkg = detectMissingExternalPackage(err);
    if (missingPkg) {
      return {
        id: scenario.id,
        tier: scenario.tier,
        featureGroup: scenario.featureGroup,
        title: scenario.title,
        contracts: scenario.contracts,
        r5Category: scenario.r5Category,
        status: 'SKIPPED_MISSING_NODE_MODULES',
        durationMs: Date.now() - started,
        missingPackage: missingPkg,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
    return {
      id: scenario.id,
      tier: scenario.tier,
      featureGroup: scenario.featureGroup,
      title: scenario.title,
      contracts: scenario.contracts,
      r5Category: scenario.r5Category,
      status: 'FAILED',
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.stack || err.message : String(err),
    };
  } finally {
    ctx.cleanup();
  }
}

export async function runE2EScenarios(
  scenarios: readonly E2EScenario[],
  ctxFactory: () => E2ERunContext
): Promise<E2ESuiteSummary> {
  const results: E2EResult[] = [];
  for (const scenario of scenarios) {
    results.push(await executeSingleScenario(scenario, ctxFactory));
  }
  const pendingByMilestone: Record<string, number> = {};
  const skippedByPackage: Record<string, number> = {};
  let passed = 0;
  let failed = 0;
  let pendingMilestone = 0;
  let skippedMissingNodeModules = 0;

  for (const r of results) {
    if (r.status === 'PASSED') passed++;
    else if (r.status === 'FAILED') failed++;
    else if (r.status === 'PENDING_MILESTONE') {
      pendingMilestone++;
      const key = r.milestone || 'UNKNOWN';
      pendingByMilestone[key] = (pendingByMilestone[key] || 0) + 1;
    } else if (r.status === 'SKIPPED_MISSING_NODE_MODULES') {
      skippedMissingNodeModules++;
      const pkg = r.missingPackage || 'unknown';
      skippedByPackage[pkg] = (skippedByPackage[pkg] || 0) + 1;
    }
  }

  return {
    total: results.length,
    passed,
    failed,
    pendingMilestone,
    skippedMissingNodeModules,
    pendingByMilestone,
    skippedByPackage,
    results,
  };
}
