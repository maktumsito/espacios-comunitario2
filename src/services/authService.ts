import {
  dataRequest,
  announceDataChange,
  usesDataApi,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  query,
  where,
  limit,
} from "../firebase/gateway";
import { canUseManagerOverrides, isReservationPermissionAdmin, reservationPermission } from '../utils/userPermissions';
import { sharedOnSnapshot as onSnapshot } from "../firebase/sharedSnapshot";
import { getDb } from "../firebase/config";
import { getFirebaseAuth } from "../firebase/authClient";
import { AUTH_SESSION_ID_KEY, SESSION_CREDENTIAL_STORAGE_KEY, SESSION_TOKEN_STORAGE_KEY, bindBrowserSession,
  hasBrowserSessionChanged, readBrowserSessionToken, releaseBrowserSession, storeBrowserSessionToken } from './browserSession';
import { clearSensitiveIndexedDbCaches } from '../utils/indexedDbStorage';
import { SENSITIVE_SESSION_CACHE_KEYS } from '../utils/cacheKeys';
export { hasBrowserSessionChanged } from './browserSession';

export const BOOTSTRAP_ADMIN_EMAIL = 'cristianshute@gmail.com';

export interface AuthUser {
  username: string;
  name: string;
  role: string;
  initials: string;
  avatarColor: string;
  email?: string;
  phone?: string;
  createdAt?: string;
  isCustom?: boolean;
  isMasterAdmin?: boolean;
  // Permisos granulares de reservas administrados exclusivamente por Cristian Shute:
  canCreateReservations?: boolean; // ¿Puede registrar nuevas reservas?
  canEditReservations?: boolean; // ¿Puede editar o cambiar reservas existentes?
  canDeleteReservations?: boolean; // ¿Puede eliminar reservas?
}

export interface UserAccount extends AuthUser {
  passwordHash: string;
}

export type LoginAccount = Pick<AuthUser, 'username' | 'name' | 'initials' | 'avatarColor'>;

/** Only the display directory is returned when authenticated in Client SDK mode. */
export async function fetchLoginAccounts(signal?: AbortSignal): Promise<LoginAccount[]> {
  if (!usesDataApi()) {
    const auth = getFirebaseAuth();
    if (!auth.currentUser) return [];
    const snap = await getDocs(query(collection(getDb(), USERS_COLLECTION), limit(100)));
    return snap.docs.map((d) => {
      const data = d.data() as UserAccount;
      return {
        username: data.username,
        name: data.name,
        initials: data.initials,
        avatarColor: data.avatarColor,
      };
    });
  }
  const response = await fetch('/api/auth/users', { signal, cache: 'no-store' });
  const result = await response.json();
  if (!response.ok || result.success !== true || !Array.isArray(result.users)) {
    throw new Error('No se pudo cargar la lista de usuarios. Intenta nuevamente.');
  }
  return result.users;
}

/** Google identities must match an explicitly registered email, never a substring. */
export function findAuthorizedGoogleAccount(
  email: string,
  users: readonly UserAccount[],
): AuthUser | null {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const account = users.find(
    (user) => (user.email || user.username).trim().toLowerCase() === normalized,
  );
  if (!account) return null;
  const { passwordHash: _password, ...safe } = account;
  return safe;
}

export const DEFAULT_USERS: UserAccount[] = [];

export const USER_ACCOUNTS_STORAGE_KEY = "espacios_users_accounts_v2";
export const AUTH_SESSION_STORAGE_KEY = "espacios_auth_user";
const USERS_COLLECTION = "usuarios_sistema";

// Password verification runs exclusively on the server.

// -------------------------------------------------------------
// Rate Limiting & Anti-Brute-Force Lockout
// -------------------------------------------------------------
const LOCKOUT_STORAGE_KEY = "espacios_login_lockout_v2";
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 60_000; // 60s cooldown

interface LockoutState {
  failedAttempts: number;
  lockedUntil: number;
}

export function getLockoutStatus(username?: string): {
  isLocked: boolean;
  remainingSeconds: number;
  attempts: number;
} {
  if (!isBrowser) return { isLocked: false, remainingSeconds: 0, attempts: 0 };
  try {
    const key = `${LOCKOUT_STORAGE_KEY}_${(username || "global").trim().toLowerCase()}`;
    const raw = localStorage.getItem(key);
    if (!raw) return { isLocked: false, remainingSeconds: 0, attempts: 0 };
    const parsed: LockoutState = JSON.parse(raw);
    const now = Date.now();
    if (parsed.lockedUntil > now) {
      const remainingSeconds = Math.ceil((parsed.lockedUntil - now) / 1000);
      return {
        isLocked: true,
        remainingSeconds,
        attempts: parsed.failedAttempts,
      };
    }
    return {
      isLocked: false,
      remainingSeconds: 0,
      attempts: parsed.failedAttempts,
    };
  } catch {
    return { isLocked: false, remainingSeconds: 0, attempts: 0 };
  }
}

export function recordFailedAttempt(username?: string): {
  isLocked: boolean;
  remainingSeconds: number;
  attempts: number;
} {
  if (!isBrowser) return { isLocked: false, remainingSeconds: 0, attempts: 1 };
  try {
    const key = `${LOCKOUT_STORAGE_KEY}_${(username || "global").trim().toLowerCase()}`;
    const status = getLockoutStatus(username);
    const attempts = status.attempts + 1;
    const now = Date.now();
    const isLocked = attempts >= MAX_FAILED_ATTEMPTS;
    const lockedUntil = isLocked ? now + LOCKOUT_DURATION_MS : 0;

    localStorage.setItem(
      key,
      JSON.stringify({
        failedAttempts: isLocked ? 0 : attempts,
        lockedUntil: isLocked ? lockedUntil : 0,
      }),
    );

    return {
      isLocked,
      remainingSeconds: isLocked ? Math.ceil(LOCKOUT_DURATION_MS / 1000) : 0,
      attempts,
    };
  } catch {
    return { isLocked: false, remainingSeconds: 0, attempts: 1 };
  }
}

export function resetFailedAttempts(username?: string): void {
  if (!isBrowser) return;
  try {
    const key = `${LOCKOUT_STORAGE_KEY}_${(username || "global").trim().toLowerCase()}`;
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

// -------------------------------------------------------------
// Session Token Helpers
// -------------------------------------------------------------

async function requestVerifiedSession(
  path: string,
  body: Record<string, string>,
): Promise<{
  success: boolean;
  user?: AuthUser;
  error?: string;
  remainingSeconds?: number;
  status?: number;
  expiresAt?: number;
  token?: string;
}> {
  const requestToken = getAuthSessionToken();
  const response = await fetch(`/api/auth/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(getAuthSessionToken()
        ? { Authorization: `Bearer ${getAuthSessionToken()}` }
        : {}),
    },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (
    !response.ok ||
    !result.success ||
    !result.user ||
    typeof result.token !== "string"
  ) {
    return {
      success: false,
      error: result.error || "La cuenta no tiene acceso.",
      remainingSeconds: result.remainingSeconds,
      status: response.status,
    };
  }
  // A renewal response must never restore credentials after logout or expiry.
  if (path === "session/refresh" && (requestToken !== getAuthSessionToken() || isSessionExpired())) {
    return { success: false, error: "La sesión venció. Selecciona tu usuario e inicia sesión nuevamente." };
  }
  return {
    success: true,
    user: result.user,
    token: result.token,
    expiresAt:
      typeof result.expiresAt === "number" ? result.expiresAt : undefined,
  };
}

export async function getApiSessionToken(forceRefresh = false): Promise<string> {
  if (usesDataApi()) return readBrowserSessionToken();
  if (typeof window !== "undefined") {
    try {
      const current = getFirebaseAuth().currentUser;
      if (current) {
        const token = await current.getIdToken(forceRefresh);
        try {
          storeBrowserSessionToken(token);
        } catch {
          // Session may not be bound yet during initial auth bootstrap.
        }
        return token;
      }
    } catch {
      // Fall back to stored token below.
    }
  }
  return readBrowserSessionToken();
}

function buildBootstrapAdminProfile(email: string, displayName?: string | null): AuthUser {
  const cleanEmail = email.trim().toLowerCase();
  const cleanName = (displayName || "Cristian Shute").trim().slice(0, 150) || "Cristian Shute";
  return {
    username: cleanEmail,
    name: cleanName,
    role: "Administrador",
    initials: cleanName
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() || "")
      .join("") || "CS",
    avatarColor: "#2563eb",
    email: cleanEmail,
    isMasterAdmin: true,
    canCreateReservations: true,
    canEditReservations: true,
    canDeleteReservations: true,
  };
}

function stripAccountSecret(account: Partial<UserAccount> & { username: string }): AuthUser {
  const { passwordHash: _pw, ...safe } = account as UserAccount;
  return {
    username: safe.username,
    name: safe.name || safe.username,
    role: safe.role || "Recepción",
    initials: safe.initials || (safe.name || safe.username).slice(0, 2).toUpperCase(),
    avatarColor: safe.avatarColor || "#2563eb",
    email: safe.email,
    phone: safe.phone,
    createdAt: safe.createdAt,
    isCustom: safe.isCustom,
    isMasterAdmin: safe.isMasterAdmin === true,
    canCreateReservations: safe.canCreateReservations,
    canEditReservations: safe.canEditReservations,
    canDeleteReservations: safe.canDeleteReservations,
  };
}

export async function resolveFirestoreUserProfile(
  email: string,
  displayName?: string | null,
): Promise<AuthUser | null> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return null;
  const db = getDb();
  const docId = sanitizeUsernameDocId(normalizedEmail);

  try {
    const directSnap = await getDoc(doc(db, USERS_COLLECTION, docId));
    if (directSnap.exists()) {
      const profile = stripAccountSecret(directSnap.data() as UserAccount);
      if (normalizedEmail === BOOTSTRAP_ADMIN_EMAIL) {
        return {
          ...profile,
          isMasterAdmin: true,
          canCreateReservations: true,
          canEditReservations: true,
          canDeleteReservations: true,
        };
      }
      return profile;
    }
  } catch (err) {
    console.warn("[Auth] Direct user profile lookup fallback:", err);
  }

  try {
    const byEmailSnap = await getDocs(
      query(collection(db, USERS_COLLECTION), where("email", "==", normalizedEmail), limit(1)),
    );
    if (!byEmailSnap.empty) {
      const profile = stripAccountSecret(byEmailSnap.docs[0].data() as UserAccount);
      if (normalizedEmail === BOOTSTRAP_ADMIN_EMAIL) {
        return {
          ...profile,
          isMasterAdmin: true,
          canCreateReservations: true,
          canEditReservations: true,
          canDeleteReservations: true,
        };
      }
      return profile;
    }
  } catch (err) {
    console.warn("[Auth] Email user profile lookup fallback:", err);
  }

  if (normalizedEmail === BOOTSTRAP_ADMIN_EMAIL) {
    const bootstrapProfile = buildBootstrapAdminProfile(normalizedEmail, displayName);
    void setDoc(
      doc(db, USERS_COLLECTION, docId),
      {
        ...bootstrapProfile,
        passwordHash: "",
        createdAt: new Date().toISOString(),
      },
      { merge: true },
    ).catch(() => {});
    return bootstrapProfile;
  }

  return null;
}

export async function signInWithGoogleClient(): Promise<AuthUser> {
  const { GoogleAuthProvider, signInWithPopup, signOut } = await import("firebase/auth");
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(auth, provider);
  const fbUser = result.user;
  if (!fbUser.email || !fbUser.emailVerified) {
    await signOut(auth).catch(() => {});
    throw new Error("Tu cuenta de Google debe tener un correo electrónico verificado.");
  }

  if (usesDataApi()) {
    try {
      return await authenticateGoogleSession('', await fbUser.getIdToken());
    } finally {
      await signOut(auth).catch(() => {});
    }
  }

  const profile = await resolveFirestoreUserProfile(fbUser.email, fbUser.displayName);
  if (!profile) {
    await signOut(auth).catch(() => {});
    throw new Error(
      `La cuenta ${fbUser.email} no está registrada en el sistema. Solicita al administrador que agregue tu correo.`,
    );
  }

  const token = await fbUser.getIdToken();
  saveAuthUser(profile, SESSION_DURATION_MS, { token, expiresAt: Date.now() + SESSION_DURATION_MS });
  return profile;
}

let googleEmergencyError = '';
export const getGoogleEmergencyError = () => googleEmergencyError;

export async function finishGoogleEmergencySignIn(): Promise<void> {
  const url = new URL(window.location.href);
  const status = url.searchParams.get('googleAccess');
  if (!status) return;
  url.searchParams.delete('googleAccess');
  window.history.replaceState(window.history.state, '', url);
  if (status === 'denied') {
    googleEmergencyError = 'La cuenta de Google no tiene un correo verificado vinculado al directorio.';
    return;
  }
  if (status === 'cancelled') {
    googleEmergencyError = 'Se canceló el acceso de emergencia.';
    return;
  }
  try {
    if (status === 'ready') {
      const response = await fetch('/api/auth/google/complete', {
        method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) {
        const result = await response.json();
        if (result.success && result.user && typeof result.token === 'string') {
          saveAuthUser(result.user, SESSION_DURATION_MS, result);
          return;
        }
      }
    }
  } catch { /* Allow the user to retry from the login screen. */ }
  googleEmergencyError = 'No se pudo completar el acceso de emergencia. Intenta nuevamente.';
}

export function subscribeToFirebaseAuth(
  onState: (state: { authReady: boolean; user: AuthUser | null }) => void,
): () => void {
  if (usesDataApi()) {
    // A Firebase ID token from a previous deployment is not an app session.
    if (getAuthSessionToken().split('.').length !== 2) clearAuthUser();
    onState({ authReady: true, user: getStoredAuthUser() });
    return () => {};
  }
  if (!isBrowser) {
    onState({ authReady: true, user: getStoredAuthUser() });
    return () => {};
  }
  const auth = getFirebaseAuth();
  if (!auth) {
    onState({ authReady: true, user: getStoredAuthUser() });
    return () => {};
  }
  let active = true;
  let unsubscribeAuth: (() => void) | null = null;

  void import("firebase/auth")
    .then(({ onAuthStateChanged, signOut }) => {
      if (!active) return;
      unsubscribeAuth = onAuthStateChanged(auth, async (fbUser) => {
        if (!active) return;
        if (!fbUser || !fbUser.email || !fbUser.emailVerified) {
          if (getStoredAuthUser()) {
            clearAuthUser();
          }
          onState({ authReady: true, user: null });
          return;
        }
        try {
          const profile = await resolveFirestoreUserProfile(fbUser.email, fbUser.displayName);
          if (!active) return;
          if (!profile) {
            await signOut(auth).catch(() => {});
            clearAuthUser();
            onState({ authReady: true, user: null });
            return;
          }
          const token = await fbUser.getIdToken();
          if (!active) return;
          saveAuthUser(profile, SESSION_DURATION_MS, {
            token,
            expiresAt: Date.now() + SESSION_DURATION_MS,
          });
          onState({ authReady: true, user: profile });
        } catch (err) {
          console.warn("[Auth] Error resolving Firebase Auth profile:", err);
          if (active) {
            onState({ authReady: true, user: getStoredAuthUser() });
          }
        }
      });
    })
    .catch((err) => {
      console.warn("[Auth] Error loading firebase/auth:", err);
      if (active) onState({ authReady: true, user: null });
    });

  return () => {
    active = false;
    unsubscribeAuth?.();
  };
}

export async function authenticateGoogleSession(
  username: string,
  idToken: string,
): Promise<AuthUser> {
  if (!usesDataApi()) {
    const auth = getFirebaseAuth();
    const email = auth.currentUser?.email || username;
    const profile = await resolveFirestoreUserProfile(email, auth.currentUser?.displayName);
    if (!profile) {
      throw new Error("Tu cuenta de Google no está autorizada en el sistema.");
    }
    saveAuthUser(profile, SESSION_DURATION_MS, {
      token: idToken,
      expiresAt: Date.now() + SESSION_DURATION_MS,
    });
    return profile;
  }
  const result = await requestVerifiedSession("google-session", {
    username,
    idToken,
  });
  if (!result.success || !result.user)
    throw new Error(result.error || "Google no confirmó el acceso.");
  saveAuthUser(result.user, SESSION_DURATION_MS, result);
  return result.user;
}

export function getAuthSessionToken(): string {
  return readBrowserSessionToken();
}

// In-memory cache for fast synchronous lookup
let inMemoryUsers: UserAccount[] = [];

/**
 * Sanitizes a username to be a safe Firestore document ID
 */
export function sanitizeUsernameDocId(username: string): string {
  return encodeURIComponent(username.trim().toLowerCase()).replace(/\./g, "_");
}

const isBrowser =
  typeof window !== "undefined" && typeof localStorage !== "undefined";

/**
 * Obtiene todos los usuarios autorizados desde cache local / memoria
 */
export function getAllAuthorizedUsers(): UserAccount[] {
  if (inMemoryUsers.length) return inMemoryUsers;
  try {
    const parsed = isBrowser
      ? JSON.parse(localStorage.getItem(USER_ACCOUNTS_STORAGE_KEY) || "[]")
      : [];
    if (Array.isArray(parsed)) {
      saveAllAuthorizedUsers(parsed);
      return inMemoryUsers;
    }
  } catch {}
  return [];
}

/**
 * Guarda el listado completo de usuarios autorizados en local cache
 */
export function saveAllAuthorizedUsers(users: UserAccount[]): void {
  users = users.map(
    ({
      passwordHash: _secret,
      password: _plain,
      sessionVersion: _version,
      ...profile
    }: any) => ({ ...profile, passwordHash: "" }),
  );
  inMemoryUsers = users;
  if (!isBrowser) return;
  try {
    localStorage.setItem(USER_ACCOUNTS_STORAGE_KEY, JSON.stringify(users));
  } catch (err) {
    console.error("Error saving all authorized users to localStorage:", err);
  }
}

/**
 * Subscribes to real-time user updates from Firestore across all computers/devices
 * using a stale-while-revalidate pattern.
 */
export function subscribeToUsers(
  onUpdate: (users: UserAccount[], isLiveFromFirestore: boolean) => void,
  onError?: (error: Error) => void,
): () => void {
  // 1. [STALE] Emit locally cached users immediately so login / UI works with 0ms perceived lag
  const localInitial = getAllAuthorizedUsers();
  onUpdate(localInitial, false);

  try {
    const db = getDb();
    const colRef = query(collection(db, USERS_COLLECTION), limit(200));

    // 2. [REVALIDATE] Silently update from Firestore
    const unsubscribe = onSnapshot(
      colRef,
      (snapshot) => {
        if (!snapshot.empty) {
          const remoteUsers: UserAccount[] = snapshot.docs.map(
            (d) => d.data() as UserAccount,
          );
          saveAllAuthorizedUsers(remoteUsers);
          onUpdate(remoteUsers, true);
        } else {
          // If Firestore collection is empty, seed defaults and provide local cache
          const local = getAllAuthorizedUsers();
          onUpdate(local, true);
          saveAllAuthorizedUsers([]);
          onUpdate([], true);
        }
      },
      (err) => {
        console.warn(
          "Firestore users subscription fallback to local cache:",
          err,
        );
        const local = getAllAuthorizedUsers();
        onUpdate(local, false);
        if (onError) onError(err);
      },
    );

    return unsubscribe;
  } catch (err: any) {
    console.warn("Error starting Firestore users subscription:", err);
    const local = getAllAuthorizedUsers();
    onUpdate(local, false);
    return () => {};
  }
}

/**
 * Guarda o actualiza un usuario individual y lo sincroniza con Firestore
 */
export async function saveUserAccount(
  user: UserAccount,
  originalUsername?: string,
): Promise<UserAccount[]> {
  if (!usesDataApi()) {
    const db = getDb();
    const cleanUsername = String(user?.username || "").trim().toLowerCase();
    if (!cleanUsername) {
      throw new Error("El nombre de usuario es obligatorio.");
    }
    const cleanEmail = String(user?.email || (cleanUsername.includes("@") ? cleanUsername : "")).trim().toLowerCase();
    const docId = sanitizeUsernameDocId(cleanEmail || cleanUsername);
    const cleanName = String(user?.name || cleanUsername).trim().slice(0, 150) || cleanUsername;
    const cleanRole = String(user?.role || "Recepción").trim().slice(0, 50) || "Recepción";
    const sanitizedUser: UserAccount = {
      username: cleanUsername,
      name: cleanName,
      role: cleanRole,
      initials: String(user?.initials || cleanName.slice(0, 2)).trim().toUpperCase().slice(0, 10),
      avatarColor: String(user?.avatarColor || "#2563eb").trim().slice(0, 50),
      ...(cleanEmail ? { email: cleanEmail } : {}),
      ...(user?.phone ? { phone: String(user.phone).trim().slice(0, 50) } : {}),
      createdAt: user?.createdAt || new Date().toISOString(),
      isCustom: user?.isCustom ?? true,
      isMasterAdmin: user?.isMasterAdmin === true,
      ...(typeof user?.canCreateReservations === "boolean" ? { canCreateReservations: user.canCreateReservations } : {}),
      ...(typeof user?.canEditReservations === "boolean" ? { canEditReservations: user.canEditReservations } : {}),
      ...(typeof user?.canDeleteReservations === "boolean" ? { canDeleteReservations: user.canDeleteReservations } : {}),
      passwordHash: "",
    };

    await setDoc(doc(db, USERS_COLLECTION, docId), sanitizedUser, { merge: true });
    if (originalUsername) {
      const oldId = sanitizeUsernameDocId(originalUsername);
      if (oldId !== docId) {
        await deleteDoc(doc(db, USERS_COLLECTION, oldId)).catch(() => {});
      }
    }
    const snap = await getDocs(query(collection(db, USERS_COLLECTION), limit(100)));
    const nextUsers = snap.docs.map((d) => d.data() as UserAccount);
    saveAllAuthorizedUsers(nextUsers);
    announceDataChange();
    return getAllAuthorizedUsers();
  }
  const { passwordHash, ...profile } = user;
  const result = await dataRequest("/api/users/save", {
    user: profile,
    originalUsername,
    password: passwordHash || undefined,
  });
  saveAllAuthorizedUsers(result.users);
  announceDataChange();
  return getAllAuthorizedUsers();
}

/**
 * Identifica si un usuario posee privilegios de Super Administrador / Acceso Maestro.
 * Específicamente Cristian Shute y Patricio Flores (o Pato Flores) poseen acceso maestro absoluto y permanente.
 */
export function isMasterAdmin(user?: AuthUser | null): boolean {
  return user?.isMasterAdmin === true;
}

/**
 * Identifica si un usuario es específicamente Cristian Shute (Super Administrador titular y dueño de la cuenta maestra).
 */
export function isCristianShute(user?: AuthUser | null): boolean {
  return isReservationPermissionAdmin(user);
}

/**
 * Determina si el usuario tiene permiso para registrar nuevas reservas.
 * Si Cristian Shute configuró explícitamente el permiso en el usuario, se respeta la decisión.
 */
export function userCanCreateReservations(
  user?: AuthUser | UserAccount | null,
): boolean {
  return reservationPermission(user, 'canCreateReservations');
}

/**
 * Determina si el usuario tiene permiso para editar o cambiar reservas existentes.
 * Si Cristian Shute configuró explícitamente el permiso en el usuario, se respeta la decisión.
 */
export function userCanEditReservations(
  user?: AuthUser | UserAccount | null,
): boolean {
  return reservationPermission(user, 'canEditReservations');
}

/**
 * Determina si el usuario tiene permiso para eliminar reservas directamente.
 * Si Cristian Shute configuró explícitamente el permiso en el usuario, se respeta la decisión.
 */
export function userCanDeleteReservations(
  user?: AuthUser | UserAccount | null,
): boolean {
  return reservationPermission(user, 'canDeleteReservations');
}

/**
 * Elimina un usuario por su username y lo borra de Firestore
 */
export async function deleteUserAccount(
  username: string,
): Promise<{ success: boolean; message?: string; users: UserAccount[] }> {
  if (!usesDataApi()) {
    try {
      const db = getDb();
      const docId = sanitizeUsernameDocId(username);
      await deleteDoc(doc(db, USERS_COLLECTION, docId));
      const snap = await getDocs(query(collection(db, USERS_COLLECTION), limit(100)));
      const nextUsers = snap.docs.map((d) => d.data() as UserAccount);
      saveAllAuthorizedUsers(nextUsers);
      return { success: true, users: getAllAuthorizedUsers() };
    } catch (e: any) {
      return {
        success: false,
        message: e?.message || "No se pudo eliminar el usuario.",
        users: getAllAuthorizedUsers(),
      };
    }
  }
  try {
    const r = await dataRequest("/api/users/delete", { username });
    saveAllAuthorizedUsers(r.users);
    return { success: true, users: getAllAuthorizedUsers() };
  } catch (e: any) {
    return {
      success: false,
      message: e.message,
      users: getAllAuthorizedUsers(),
    };
  }
}

/**
 * Permite a cualquier usuario autenticado cambiar su propia clave de acceso.
 * En modo SDK de cliente con Google Auth, la contraseña se administra desde Google.
 */
export async function changeUserPassword(
  username: string,
  currentPasswordInput: string,
  newPasswordInput: string,
  isMasterOverride = false,
): Promise<{ success: boolean; message: string; user?: AuthUser }> {
  if (!usesDataApi()) {
    return {
      success: false,
      message:
        "El acceso se administra mediante Google Workspace. Cambia tu contraseña directamente en tu cuenta de Google.",
    };
  }
  try {
    const r = await dataRequest("/api/users/password", {
      username,
      currentPassword: currentPasswordInput,
      newPassword: newPasswordInput,
      override: isMasterOverride,
    });
    if (getStoredAuthUser()?.username === username) clearAuthUser();
    return { success: true, message: r.message };
  } catch (e: any) {
    return { success: false, message: e.message };
  }
}

/**
 * Permite a los Administradores Maestros (Cristian Shute, Patricio Flores)
 * restablecer directamente la clave de acceso de cualquier usuario del sistema.
 */
export async function adminResetUserPassword(
  username: string,
  newPasswordInput: string,
): Promise<{ success: boolean; message: string }> {
  return changeUserPassword(username, "", newPasswordInput, true);
}

/**
 * Restablece los usuarios a la lista por defecto y los sube a Firestore
 */
export async function resetUsersToDefault(): Promise<UserAccount[]> {
  throw new Error(
    "Las cuentas predeterminadas se retiraron. Administra perfiles individuales.",
  );
}

/**
 * Para retrocompatibilidad con componentes existentes
 */
export const AUTHORIZED_USERS = DEFAULT_USERS;

/**
 * Autenticación segura mediante usuario explícito y clave de acceso,
 * con protección contra fuerza bruta y verificación de hash criptográfico SHA-256.
 */
export async function authenticateUser(
  username: string,
  passwordInput: string,
  _customUsersList?: UserAccount[],
): Promise<{
  success: boolean;
  user?: AuthUser;
  error?: string;
  remainingSeconds?: number;
}> {
  const cleanUsername = username.trim().toLowerCase();
  const cleanPass = passwordInput.trim();
  if (!cleanUsername || !cleanPass)
    return { success: false, error: "Usuario y contraseña son obligatorios." };
  const lockout = getLockoutStatus(cleanUsername);
  if (lockout.isLocked)
    return {
      success: false,
      error: "Acceso bloqueado temporalmente.",
      remainingSeconds: lockout.remainingSeconds,
    };
  try {
    const result = await requestVerifiedSession("session", {
      username: cleanUsername,
      password: cleanPass,
    });
    if (!result.success || !result.user) {
      if (result.status === 401 || result.status === 429)
        recordFailedAttempt(cleanUsername);
      return result;
    }
    resetFailedAttempts(cleanUsername);
    saveAuthUser(result.user, SESSION_DURATION_MS, result);
    return { success: true, user: result.user };
  } catch {
    return {
      success: false,
      error:
        "No se pudo verificar la cuenta en el servidor. Intenta nuevamente.",
    };
  }
}

/**
 * Previsualiza una cuenta legada en el formulario, sin emitir ni cambiar la sesión.
 */
export function authenticateByPassword(
  _password: string,
  _users?: UserAccount[],
): AuthUser | null {
  return null;
}
export async function authenticateByPasswordAsync(
  password: string,
  users?: UserAccount[],
): Promise<AuthUser | null> {
  const u = users?.length === 1 ? users[0] : getStoredAuthUser();
  if (!u) return null;
  return (await authenticateUser(u.username, password)).user || null;
}

export function isCoordinatorOrAdmin(user?: AuthUser | null): boolean {
  return canUseManagerOverrides(user);
}

export function isAuxiliar(user?: AuthUser | null): boolean {
  if (!user) return false;
  const role = (user.role || "").trim().toLowerCase();
  return (
    role === "auxiliar" ||
    role === "tecnico" ||
    role === "técnico" ||
    role.includes("operativo")
  );
}

/**
 * Denominación única, unificada y coherente para los roles del sistema
 */
export function getRoleDisplayName(role?: string): string {
  if (!role) return "Usuario";
  const r = role.trim().toLowerCase();
  if (r === "administrador") return "Administrador";
  if (r === "coordinador") return "Coordinador";
  if (r === "recepción" || r === "recepcion") return "Recepción";
  if (r === "gestión" || r === "gestion") return "Gestión";
  if (
    r === "auxiliar" ||
    r === "tecnico" ||
    r === "técnico" ||
    r.includes("operativo")
  ) {
    return "Personal Auxiliar (Operativo)";
  }
  return role;
}

/**
 * Control estricto RBAC: Solo Administrador y Coordinador pueden realizar
 * importaciones masivas o sincronización destructiva con Firestore
 */
export function canPerformMassDataSync(user?: AuthUser | null): boolean {
  return isCoordinatorOrAdmin(user);
}

export function canAccessAdminPanel(user?: AuthUser | null): boolean {
  if (!user) return false;
  return true;
}

export function canManageMasterConfig(user?: AuthUser | null): boolean {
  return isCoordinatorOrAdmin(user);
}

/**
 * Solo usuarios Administrador o Coordinador pueden ver el registro de auditoría/cambios y deshacerlos
 */
export function canViewAuditLog(user?: AuthUser | null): boolean {
  return isCoordinatorOrAdmin(user);
}

// Cierre de sesión tras una hora sin actividad.
export const SESSION_DURATION_MS = 60 * 60 * 1000;
export const AUTH_SESSION_EXPIRY_KEY = "espacios_auth_session_expiry_v1";
export const AUTH_SESSION_START_KEY = "espacios_auth_session_start_v1";
export const AUTH_SESSION_TOKEN_EXPIRY_KEY = "espacios_auth_token_expiry_v1";

/**
 * Retorna los milisegundos restantes de la sesión actual (o 0 si ya expiró)
 */
export function getSessionRemainingMs(now = Date.now()): number {
  if (!isBrowser) return 0;
  try {
    const expiryRaw = localStorage.getItem(AUTH_SESSION_EXPIRY_KEY);
    if (!expiryRaw) return 0;
    const expiresAt = Number(expiryRaw);
    if (!Number.isFinite(expiresAt)) return 0;
    const remaining = expiresAt - now;
    return remaining > 0 ? remaining : 0;
  } catch {
    return 0;
  }
}

/** The server credential has its own deadline, independent of user activity. */
export function getSessionTokenRemainingMs(now = Date.now()): number {
  if (!isBrowser) return 0;
  const raw = localStorage.getItem(AUTH_SESSION_TOKEN_EXPIRY_KEY);
  // Compatibility with sessions opened before the inactivity timer was added.
  if (raw === null) return getSessionRemainingMs(now);
  const expiresAt = Number(raw);
  return Number.isFinite(expiresAt) ? Math.max(0, expiresAt - now) : 0;
}

/** Activity may extend a live session, but must never revive an expired login. */
export function recordSessionActivity(): boolean {
  if (isSessionExpired()) return false;
  if (localStorage.getItem(AUTH_SESSION_TOKEN_EXPIRY_KEY) === null) {
    localStorage.setItem(AUTH_SESSION_TOKEN_EXPIRY_KEY, localStorage.getItem(AUTH_SESSION_EXPIRY_KEY)!);
  }
  localStorage.setItem(AUTH_SESSION_EXPIRY_KEY, String(Date.now() + SESSION_DURATION_MS));
  return true;
}

/**
 * Verifica si la sesión de 1 hora ha caducado
 */
export function isSessionExpired(): boolean {
  if (!isBrowser) return true;
  try {
    return hasBrowserSessionChanged() || !localStorage.getItem(AUTH_SESSION_STORAGE_KEY) ||
      getSessionRemainingMs() <= 0 || getSessionTokenRemainingMs() <= 0;
  } catch {
    return true;
  }
}

/**
 * Renueva o reinicia el reloj de la sesión por hasta 1 hora adicional
 */
export async function refreshSession(
  durationMs: number = SESSION_DURATION_MS,
  { preserveIdleDeadline = false }: { preserveIdleDeadline?: boolean } = {},
): Promise<void> {
  if (!isBrowser) return;
  try {
    const userRaw = localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!userRaw || isSessionExpired()) {
      clearAuthUser();
      throw new Error("La sesión venció. Inicia sesión nuevamente con Google.");
    }
    const boundedDuration = Math.min(
      Math.max(durationMs, 60000),
      SESSION_DURATION_MS,
    );
    const now = Date.now();
    if (!usesDataApi()) {
      const fbUser = getFirebaseAuth().currentUser;
      if (!fbUser) {
        clearAuthUser();
        throw new Error("La sesión de Google venció. Inicia sesión nuevamente.");
      }
      const token = await fbUser.getIdToken(true);
      const tokenExpiry = now + SESSION_DURATION_MS;
      const expiresAt = Math.min(now + boundedDuration, tokenExpiry);
      localStorage.setItem(AUTH_SESSION_TOKEN_EXPIRY_KEY, String(tokenExpiry));
      if (!preserveIdleDeadline) localStorage.setItem(AUTH_SESSION_EXPIRY_KEY, expiresAt.toString());
      storeBrowserSessionToken(token);
      window.dispatchEvent(new Event("auth-session-changed"));
      return;
    }
    const refreshed = await requestVerifiedSession("session/refresh", {});
    if (!refreshed.success) {
      if (isSessionExpired()) clearAuthUser();
      throw new Error(
        refreshed.error || "Inicia sesión nuevamente para renovar el acceso.",
      );
    }
    const expiresAt = Math.min(
      now + boundedDuration,
      refreshed.expiresAt ?? Infinity,
    );
    localStorage.setItem(AUTH_SESSION_TOKEN_EXPIRY_KEY, String(refreshed.expiresAt ?? now + SESSION_DURATION_MS));
    if (!preserveIdleDeadline) localStorage.setItem(AUTH_SESSION_EXPIRY_KEY, expiresAt.toString());
    if (refreshed.token) storeBrowserSessionToken(refreshed.token);
    window.dispatchEvent(new Event("auth-session-changed"));
  } catch (err) {
    throw err;
  }
}

export function getStoredAuthUser(): AuthUser | null {
  if (!isBrowser) return null;
  try {
    if (hasBrowserSessionChanged()) return null;
    if (isSessionExpired()) {
      clearAuthUser();
      return null;
    }
    const raw = localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

/**
 * Retorna el usuario actualmente autenticado en la sesión
 */
export function getCurrentUser(): AuthUser | null {
  return getStoredAuthUser();
}

export function saveAuthUser(
  user: AuthUser,
  durationMs: number = SESSION_DURATION_MS,
  session?: { token?: string; expiresAt?: number },
): void {
  if (!isBrowser) return;
  try {
    const now = Date.now();
    const boundedDuration = Math.min(
      Math.max(durationMs, 60000),
      SESSION_DURATION_MS,
    );
    const expiresAt = Math.min(now + boundedDuration, session?.expiresAt ?? Infinity);
    localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(user));
    localStorage.setItem(AUTH_SESSION_EXPIRY_KEY, expiresAt.toString());
    localStorage.setItem(AUTH_SESSION_TOKEN_EXPIRY_KEY, String(session?.expiresAt ?? expiresAt));
    localStorage.setItem(AUTH_SESSION_START_KEY, now.toString());
    localStorage.setItem(AUTH_SESSION_ID_KEY, crypto.randomUUID());
    bindBrowserSession();
    if (session?.token) storeBrowserSessionToken(session.token);
    window.dispatchEvent(new Event("auth-session-changed"));
  } catch (err) {
    console.error("Error saving auth user", err);
    throw new Error('No se pudo guardar la sesión. Habilita el almacenamiento del navegador e intenta nuevamente.');
  }
}

/** Updating account details must not restart the authenticated session clock. */
export function updateStoredAuthUser(user: AuthUser): void {
  if (!isBrowser || isSessionExpired()) return;
  localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(user));
}

const SENSITIVE_LOCAL_CACHE_KEYS = SENSITIVE_SESSION_CACHE_KEYS;

export function clearAuthUser(): void {
  if (!isBrowser) return;
  const changed = hasBrowserSessionChanged();
  releaseBrowserSession();
  // In-memory reservation state is per-user too: drop it even in obsolete tabs.
  void import('./reservationService')
    .then(module => module.clearReservationMemoryCache())
    .catch(() => undefined);
  try {
    // Closing an obsolete tab must not log out the new account in other tabs.
    if (!changed) {
      localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
      localStorage.removeItem(AUTH_SESSION_EXPIRY_KEY);
      localStorage.removeItem(AUTH_SESSION_START_KEY);
      localStorage.removeItem(AUTH_SESSION_TOKEN_EXPIRY_KEY);
      localStorage.removeItem(AUTH_SESSION_ID_KEY);
      localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
      localStorage.removeItem(SESSION_CREDENTIAL_STORAGE_KEY);
      localStorage.removeItem(USER_ACCOUNTS_STORAGE_KEY);
      for (const key of SENSITIVE_LOCAL_CACHE_KEYS) {
        localStorage.removeItem(key);
      }
      void clearSensitiveIndexedDbCaches();
    }
    window.dispatchEvent(new Event("auth-session-changed"));
  } catch (err) {
    console.error("Error clearing auth user", err);
  }
}

export async function logoutServerSession(): Promise<void> {
  const token = getAuthSessionToken();
  clearAuthUser();
  if (!usesDataApi()) {
    try {
      const { signOut } = await import("firebase/auth");
      await signOut(getFirebaseAuth());
    } catch {
      // Best-effort Firebase Auth signOut; local session is already cleared.
    }
    return;
  }
  if (!token || typeof fetch !== 'function') return;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = controller ? setTimeout(() => controller.abort(), 3000) : null;
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: controller?.signal,
      });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  } catch {
    // Best-effort server token revocation; local session is already cleared.
  }
}
