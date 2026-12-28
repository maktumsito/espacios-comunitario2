// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindBrowserSession, storeBrowserSessionToken } from '../../services/browserSession';
import { DataApiError, dataRequest } from '../gateway';

describe('gateway resilience', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('espacios_auth_user', JSON.stringify({ username: 'qa-user' }));
    localStorage.setItem('espacios_auth_session_start_v1', '1');
    localStorage.setItem('espacios_auth_session_id_v1', 's1');
    bindBrowserSession();
    storeBrowserSessionToken('qa.token');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('throws DataApiError instead of SyntaxError when the server returns non-JSON 502 HTML', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>502 Bad Gateway</html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html' },
    })));
    await expect(dataRequest('/api/data/read', { path: 'reservas' })).rejects.toBeInstanceOf(DataApiError);
  });

  it('aborts hung requests after timeout and rejects with 504 deadline-exceeded DataApiError', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      });
    })));
    const promise = dataRequest('/api/data/listen-batch', { queries: [] });
    const assertion = expect(promise).rejects.toMatchObject({ status: 504, code: 'deadline-exceeded' });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});
