// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../../App';
import { ErrorBoundary } from '../ErrorBoundary';

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });

  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('mounts App inside ErrorBoundary without TDZ or runtime errors', async () => {
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );

  expect(screen.queryByText('Ocurrió un problema al cargar esta sección.')).toBeNull();
  expect(screen.queryByText(/Cannot access '.*' before initialization/i)).toBeNull();
  expect(screen.getByText('Gestión de Espacios')).toBeTruthy();
  expect(screen.getByText('Acceso Autenticado')).toBeTruthy();

  const boundaryErrors = consoleErrorSpy.mock.calls.filter((args) =>
    args.some((arg) => String(arg).includes('Uncaught React Error in ErrorBoundary')),
  );
  expect(boundaryErrors).toHaveLength(0);

  consoleErrorSpy.mockRestore();
});
