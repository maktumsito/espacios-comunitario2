// A tab stays bound to the login it opened. Shared credentials must never be
// used with the previous account's UI while a storage event is still pending.
export const SESSION_TOKEN_STORAGE_KEY = 'espacios_auth_token_v2';
export const AUTH_SESSION_ID_KEY = 'espacios_auth_session_id_v1';
export const SESSION_CREDENTIAL_STORAGE_KEY = 'espacios_auth_credential_v1';
export const SESSION_REJECTED_EVENT = 'auth-session-rejected';
const SESSION_CHANNEL_NAME = 'espacios_auth_session_sync_v1';

let boundIdentity: string | null | undefined;
let memoryCredential: { identity: string; token: string } | null = null;
let sessionChannel: BroadcastChannel | null = null;

function ensureSessionChannel(): BroadcastChannel | null {
  if (sessionChannel || typeof BroadcastChannel === 'undefined') return sessionChannel;
  try {
    sessionChannel = new BroadcastChannel(SESSION_CHANNEL_NAME);
    sessionChannel.onmessage = (event: MessageEvent) => {
      const data = event?.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'token-renewed' && typeof data.identity === 'string' && typeof data.token === 'string') {
        if (boundIdentity && data.identity === boundIdentity && isSupportedBrowserSessionToken(data.token)) {
          memoryCredential = { identity: data.identity, token: data.token };
          try {
            sessionStorage.setItem(SESSION_CREDENTIAL_STORAGE_KEY, JSON.stringify(memoryCredential));
          } catch {
            // Storage may be disabled.
          }
        }
      } else if (data.type === 'session-released') {
        if (!boundIdentity || data.identity === boundIdentity) {
          memoryCredential = null;
          try {
            sessionStorage.removeItem(SESSION_CREDENTIAL_STORAGE_KEY);
            sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
          } catch {
            // Storage may be disabled.
          }
        }
      }
    };
  } catch {
    sessionChannel = null;
  }
  return sessionChannel;
}

export function isSupportedBrowserSessionToken(token: string): boolean {
  return (
    !token.startsWith('cookie.') &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?$/.test(token)
  );
}

function sharedIdentity(): string | null {
  try {
    const user = JSON.parse(localStorage.getItem('espacios_auth_user') || 'null');
    if (typeof user?.username !== 'string') return null;
    return JSON.stringify([user.username, localStorage.getItem('espacios_auth_session_start_v1'),
      localStorage.getItem(AUTH_SESSION_ID_KEY)]);
  } catch {
    return null;
  }
}

export function bindBrowserSession(): void {
  boundIdentity = sharedIdentity();
  if (memoryCredential && memoryCredential.identity !== boundIdentity) {
    memoryCredential = null;
  }
  ensureSessionChannel();
}

export function hasBrowserSessionChanged(): boolean {
  if (boundIdentity === undefined) bindBrowserSession();
  return boundIdentity !== sharedIdentity();
}

export function releaseBrowserSession(): void {
  const previousIdentity = boundIdentity;
  const ownsSharedSession = previousIdentity !== null && previousIdentity !== undefined && previousIdentity === sharedIdentity();
  boundIdentity = null;
  memoryCredential = null;
  try {
    sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_CREDENTIAL_STORAGE_KEY);
  } catch { /* Storage may be disabled. */ }
  if (ownsSharedSession) {
    try {
      localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
      localStorage.removeItem(SESSION_CREDENTIAL_STORAGE_KEY);
    } catch { /* Storage may be disabled. */ }
  }
  try {
    ensureSessionChannel()?.postMessage({ type: 'session-released', identity: previousIdentity });
  } catch { /* ignore */ }
}

export function storeBrowserSessionToken(token: string): void {
  if (hasBrowserSessionChanged() || !boundIdentity) throw new Error('La sesión cambió. Inicia sesión nuevamente.');
  memoryCredential = { identity: boundIdentity, token };
  try {
    sessionStorage.setItem(SESSION_CREDENTIAL_STORAGE_KEY, JSON.stringify(memoryCredential));
    sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
  } catch { /* Storage may be disabled. */ }
  // Clean up any legacy persisted tokens from localStorage so bearer credentials stay off persistent storage.
  try {
    localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    localStorage.removeItem(SESSION_CREDENTIAL_STORAGE_KEY);
  } catch { /* Storage may be disabled. */ }
  try {
    ensureSessionChannel()?.postMessage({ type: 'token-renewed', identity: boundIdentity, token });
  } catch { /* ignore */ }
}

export function readBrowserSessionToken(): string {
  if (typeof localStorage === 'undefined' || hasBrowserSessionChanged() || !boundIdentity) return '';
  try {
    // Prefer cross-tab localStorage renewal only if another legacy tab wrote an explicit matching credential.
    const sharedLegacy = localStorage.getItem(SESSION_CREDENTIAL_STORAGE_KEY);
    if (sharedLegacy) {
      const parsed = JSON.parse(sharedLegacy);
      if (parsed?.identity === boundIdentity && typeof parsed.token === 'string' && parsed.token) {
        memoryCredential = { identity: boundIdentity, token: parsed.token };
        return parsed.token;
      }
    }
    if (memoryCredential && memoryCredential.identity === boundIdentity) {
      return memoryCredential.token;
    }
    if (typeof sessionStorage !== 'undefined') {
      const tabCredential = sessionStorage.getItem(SESSION_CREDENTIAL_STORAGE_KEY);
      if (tabCredential) {
        const parsed = JSON.parse(tabCredential);
        if (parsed?.identity === boundIdentity && typeof parsed.token === 'string' && parsed.token) {
          memoryCredential = { identity: boundIdentity, token: parsed.token };
          return parsed.token;
        }
      }
    }
    // Sessions opened before this update can keep working until their deadline.
    return localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}
