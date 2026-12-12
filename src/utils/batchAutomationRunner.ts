export interface BatchItem { id: string }
interface PlanInput<T extends BatchItem> {
  jobId: string;
  operationType: string;
  items: readonly T[];
  maxChunkSize?: number;
}
export interface BatchState {
  jobId: string;
  planId: string;
  status: 'running' | 'completed' | 'cancelled' | 'partial';
  currentChunk: number;
  totalChunks: number;
  succeededIds: string[];
  failedItems: { id: string; reason: string }[];
}
interface BatchOptions {
  signal?: AbortSignal;
  previousState?: BatchState;
  onProgress?: (snapshot: BatchState) => void;
}

/** Planning never invokes a write handler. Each item represents one independent operation. */
export function createBatchJobPlan<T extends BatchItem>({ jobId, operationType, items, maxChunkSize = 50 }: PlanInput<T>) {
  if (!jobId.trim() || !operationType.trim()) throw new Error('Identificador u operación ausente');
  if (!Number.isInteger(maxChunkSize) || maxChunkSize < 1 || maxChunkSize > 450) {
    throw new RangeError('El tamaño del bloque debe estar entre 1 y 450');
  }
  const ids = new Set<string>();
  const snapshot = structuredClone(items).map(item => {
    if (!item.id?.trim() || ids.has(item.id)) throw new Error('Identificador vacío o repetido');
    ids.add(item.id);
    return Object.freeze(item);
  });
  return Object.freeze({ jobId, operationType, planId: crypto.randomUUID(), items: Object.freeze(snapshot),
    maxChunkSize, totalChunks: Math.ceil(items.length / maxChunkSize) });
}

const running = new Set<string>();

/** The handler must reject unsuccessful commits and enforce permissions and live versions at write time. */
export async function executeBatchJob<T extends BatchItem>(
  plan: ReturnType<typeof createBatchJobPlan<T>>, handler: (item: Readonly<T>) => Promise<unknown>,
  options: BatchOptions = {}
): Promise<BatchState> {
  const { previousState, onProgress, signal } = options;
  if (previousState && (previousState.jobId !== plan.jobId || previousState.planId !== plan.planId)) {
    throw new Error('La reanudación requiere el mismo plan');
  }
  if (running.has(plan.jobId)) throw new Error('Lote ya en ejecución');
  const done = new Set(previousState?.succeededIds);
  const failures = new Map(previousState?.failedItems.map(item => [item.id, item.reason]));
  let currentChunk = 0;
  const snapshot = (status: BatchState['status']): BatchState => ({
    jobId: plan.jobId, planId: plan.planId, status, currentChunk, totalChunks: plan.totalChunks,
    succeededIds: [...done], failedItems: Array.from(failures, ([id, reason]) => ({ id, reason })),
  });
  running.add(plan.jobId);
  try {
    for (let start = 0; start < plan.items.length; start += plan.maxChunkSize) {
      if (signal?.aborted) return snapshot('cancelled');
      currentChunk++;
      for (const item of plan.items.slice(start, start + plan.maxChunkSize)) {
        if (done.has(item.id)) continue;
        try {
          await handler(structuredClone(item));
          done.add(item.id);
          failures.delete(item.id);
        } catch (error) {
          failures.set(item.id, error instanceof Error ? error.message : 'Operación rechazada');
        }
      }
      onProgress?.(snapshot('running'));
    }
    return snapshot(failures.size ? 'partial' : 'completed');
  } finally {
    running.delete(plan.jobId);
  }
}
