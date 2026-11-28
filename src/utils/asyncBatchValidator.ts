import type { Reservation } from '../types';
import { findReservationConflicts, type DetectedConflictDetail } from './conflictDetector';
import { validateReservationWithZod } from '../schemas/reservationSchema';
import type { BatchValidationWorkerRequest, BatchValidationWorkerResponse } from '../workers/reservationValidationWorker';

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<
  number,
  {
    resolve: (res: BatchValidationWorkerResponse) => void;
    reject: (err: Error) => void;
  }
>();

function getOrCreateWorker(): Worker | null {
  if (typeof Worker === 'undefined' || typeof window === 'undefined') return null;
  if (sharedWorker) return sharedWorker;
  try {
    sharedWorker = new Worker(new URL('../workers/reservationValidationWorker.ts', import.meta.url), {
      type: 'module',
    });
    sharedWorker.onmessage = (event: MessageEvent<BatchValidationWorkerResponse>) => {
      const payload = event.data;
      const entry = pendingRequests.get(payload.requestId);
      if (!entry) return;
      pendingRequests.delete(payload.requestId);
      if (payload.error) {
        entry.reject(new Error(payload.error));
      } else {
        entry.resolve(payload);
      }
    };
    sharedWorker.onerror = (err) => {
      pendingRequests.forEach((entry) => entry.reject(new Error(err.message || 'Worker error')));
      pendingRequests.clear();
      sharedWorker?.terminate();
      sharedWorker = null;
    };
    return sharedWorker;
  } catch {
    return null;
  }
}

/**
 * Validates large reservation batches or recurring series off the main thread when
 * Web Workers are supported and workload size justifies worker serialization.
 */
export async function validateReservationBatchAsync(params: {
  mode: 'conflicts' | 'zod' | 'both';
  candidates: Reservation[];
  existingReservations: Reservation[];
  excludeReservationIds?: string[];
  excludeSeriesId?: string;
}): Promise<{ conflicts: DetectedConflictDetail[]; invalidIndices: { index: number; firstError: string }[] }> {
  const { mode, candidates, existingReservations, excludeReservationIds, excludeSeriesId } = params;
  const totalWork = candidates.length * Math.max(1, existingReservations.length);
  const worker = candidates.length >= 25 || totalWork >= 50_000 ? getOrCreateWorker() : null;

  if (!worker) {
    const conflicts =
      mode === 'conflicts' || mode === 'both'
        ? findReservationConflicts(candidates, existingReservations, { excludeReservationIds, excludeSeriesId })
        : [];
    const invalidIndices: { index: number; firstError: string }[] = [];
    if (mode === 'zod' || mode === 'both') {
      for (let i = 0; i < candidates.length; i++) {
        const res = validateReservationWithZod(candidates[i]);
        if (!res.success) invalidIndices.push({ index: i, firstError: res.firstError || 'Datos no válidos' });
      }
    }
    return { conflicts, invalidIndices };
  }

  const requestId = nextRequestId++;
  const payload: BatchValidationWorkerRequest = {
    requestId,
    mode,
    candidates,
    existingReservations,
    options: { excludeReservationIds, excludeSeriesId },
  };

  return new Promise((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject });
    worker.postMessage(payload);
  });
}
