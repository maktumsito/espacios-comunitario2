// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDraftNotice } from '../useDraftNotice';

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('hides at 30 seconds, preserves stored drafts and allows recovery', () => {
  localStorage.setItem('draft', 'saved progress');
  const { result, rerender } = renderHook(({ id }) => useDraftNotice(id), { initialProps: { id: 'draft:1' } });
  act(() => vi.advanceTimersByTime(29_999));
  rerender({ id: 'draft:1' });
  expect(result.current.visible).toBe(true);
  act(() => vi.advanceTimersByTime(1));
  expect(result.current.visible).toBe(false);
  expect(localStorage.getItem('draft')).toBe('saved progress');
  act(() => result.current.reveal());
  expect(result.current.visible).toBe(true);
  act(() => vi.advanceTimersByTime(30_000));
  expect(result.current.visible).toBe(false);
  rerender({ id: 'draft:2' });
  expect(result.current.visible).toBe(true);
});

it('cancels automatic dismissal when the user interacts', () => {
  const { result } = renderHook(() => useDraftNotice('draft:1'));
  act(() => vi.advanceTimersByTime(29_000));
  act(() => result.current.onInteract());
  act(() => vi.advanceTimersByTime(60_000));
  expect(result.current.visible).toBe(true);
});

it('starts the deadline only when the notice can be displayed', () => {
  const { result, rerender } = renderHook(({ enabled }) => useDraftNotice('draft:1', enabled), { initialProps: { enabled: false } });
  act(() => vi.advanceTimersByTime(60_000));
  rerender({ enabled: true });
  expect(result.current.visible).toBe(true);
  act(() => vi.advanceTimersByTime(30_000));
  expect(result.current.visible).toBe(false);
});
