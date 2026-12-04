// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReservationModalAlerts } from '../ReservationModalAlerts';
import type { AutosavedReservationDraft } from '../../hooks/useReservationAutosave';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('offers recovery after the notice disappears without discarding or restoring automatically', () => {
  const discard = vi.fn();
  const restore = vi.fn();
  const draft = { contextKey: 'draft:create', savedAt: 100, formData: { responsable: 'Vecino' } } as AutosavedReservationDraft;
  render(<ReservationModalAlerts hasDraft draftData={draft} draftTimeAgo="hace un minuto"
    discardDraft={discard} restoreDraft={restore} isEditingExisting={false} canModifyReservation
    concurrencyConflict={null} onReloadConcurrency={vi.fn()} onDismissConcurrency={vi.fn()} isDuplicating={false} />);
  expect(screen.getByText('Borrador guardado automáticamente')).toBeTruthy();
  act(() => vi.advanceTimersByTime(30_000));
  expect(screen.queryByText('Borrador guardado automáticamente')).toBeNull();
  expect(discard).not.toHaveBeenCalled();
  expect(restore).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Recuperar borrador' }));
  fireEvent.click(screen.getByRole('button', { name: 'Restaurar mi progreso' }));
  expect(restore).toHaveBeenCalledOnce();
  expect(discard).not.toHaveBeenCalled();
});
