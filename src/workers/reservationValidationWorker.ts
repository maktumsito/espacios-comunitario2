import type { Reservation } from '../types';
import { findReservationConflicts, type DetectedConflictDetail, type FindConflictsOptions } from '../utils/conflictDetector';
import { validateReservationWithZod } from '../schemas/reservationSchema';

export interface BatchValidationWorkerRequest {
  requestId: number;
  mode: 'conflicts' | 'zod' | 'both';
  candidates: Reservation[];
  existingReservations: Reservation[];
  options?: {
    excludeReservationIds?: string[];
    excludeSeriesId?: string;
  };
}

export interface BatchValidationWorkerResponse {
  requestId: number;
  conflicts: DetectedConflictDetail[];
  invalidIndices: { index: number; firstError: string }[];
  error?: string;
}

self.onmessage = (event: MessageEvent<BatchValidationWorkerRequest>) => {
  const { requestId, mode, candidates, existingReservations, options } = event.data;
  try {
    const conflictOptions: FindConflictsOptions | undefined = options
      ? {
          excludeReservationIds: options.excludeReservationIds,
          excludeSeriesId: options.excludeSeriesId,
        }
      : undefined;

    const conflicts =
      mode === 'conflicts' || mode === 'both'
        ? findReservationConflicts(candidates, existingReservations, conflictOptions)
        : [];

    const invalidIndices: { index: number; firstError: string }[] = [];
    if (mode === 'zod' || mode === 'both') {
      for (let i = 0; i < candidates.length; i++) {
        const res = validateReservationWithZod(candidates[i]);
        if (!res.success) {
          invalidIndices.push({ index: i, firstError: res.firstError || 'Datos no válidos' });
        }
      }
    }

    const response: BatchValidationWorkerResponse = { requestId, conflicts, invalidIndices };
    self.postMessage(response);
  } catch (err) {
    const response: BatchValidationWorkerResponse = {
      requestId,
      conflicts: [],
      invalidIndices: [],
      error: err instanceof Error ? err.message : 'Worker validation failed',
    };
    self.postMessage(response);
  }
};
