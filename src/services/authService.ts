import {
  dataRequest,
  announceDataChange,
  usesDataApi,
  collection,
  doc,
  getDoc,
  setDoc,
  writeBatch,
} from "../firebase/gateway";
import { canUseManagerOverrides, isReservationPermissionAdmin, reservationPermission } from '../utils/userPermissions';
import { sharedOnSnapshot as onSnapshot } from "../firebase/sharedSnapshot";
import { getDb } from "../firebase/config";
import { AUTH_SESSION_ID_KEY, SESSION_CREDENTIAL_STORAGE_KEY, SESSION_TOKEN_STORAGE_KEY, bindBrowserSession,
  hasBrowserSessionChanged, readBrowserSessionToken, releaseBrowserSession, storeBrowserSessionToken } from './browserSession';
import { clearSensitiveIndexedDbCaches } from '../utils/indexedDbStorage';
export { hasBrowserSessionChanged } from './browserSession';

export const BOOTSTRAP_ADMIN_EMAIL = "cristianshute@gmail.com";
export const AUTH_DIRECTORY_COLLECTION = "auth_directory";

export function normalizeAuthEmailKey(email: string): string {
  return email.trim().toLowerCase();
}

export function isBootstrapAdminEmail(email?: string | null): boolean {
  return normalizeAuthEmailKey(email || "") === BOOTSTRAP_ADMIN_EMAIL;
}

function extractUserEmailKey(user: Pick<AuthUser, "email" | "username">): string | null {
  const candidate = normalizeAuthEmailKey(user.email || "");
  if (candidate.includes("@")) return candidate;
  const usernameCandidate = normalizeAuthEmailKey(user.username || "");
  if (usernameCandidate.includes("@")) return usernameCandidate;
  return null;
}

function buildAuthDirectoryEntry(user: AuthUser, emailKey: string) {
  return {
    email: emailKey,
    username: user.username,
    name: user.name,
    role: user.role,
    initials: user.initials || user.name.slice(0, 2).toUpperCase(),
    avatarColor: user.avatarColor || "bg-blue-600",
    isMasterAdmin: Boolean(user.isMasterAdmin) || isBootstrapAdminEmail(emailKey),
    canCreateReservations: user.canCreateReservations ?? true,
    canEditReservations: user.canEditReservations ?? true,
    canDeleteReservations: user.canDeleteReservations ?? false,
    active: true,
    updatedAt: new Date().toISOString(),
  };
}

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

export type LoginAccount = Pick<AuthUser, 'username' | 'name' | 'role' | 'initials' | 'avatarColor'>;

/** Only the display directory is public; passwords and permissions stay on the server. */
export async function fetchLoginAccounts(signal?: AbortSignal): Promise<LoginAccount[]> {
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

export async function authenticateGoogleSession(
  username: string,
  idToken: string,
): Promise<AuthUser> {
  const result = await requestVerifiedSession("google-session", {
    username,
    idToken,
  });
  if (!result.success || !result.user)
    throw new Error(result.error || "Google no confirmó el acceso.");
  saveAuthUser(result.user, SESSION_DURATION_MS, result);
  return result.user;
}

/**
 * Resolves the authenticated user's profile and RBAC role directly from
 * `auth_directory/{email}` using the Firebase Client SDK. Bootstraps the
 * verified Master Admin account (`cristianshute@gmail.com`) automatically.
 */
export async function resolveFirebaseAuthProfile(
  email: string,
  displayName?: string | null,
): Promise<AuthUser | null> {
  const emailKey = normalizeAuthEmailKey(email);
  if (!emailKey) return null;
  const db = getDb();

  try {
    const dirRef = doc(db, AUTH_DIRECTORY_COLLECTION, emailKey);
    const snap = await getDoc(dirRef);
    if (snap.exists()) {
      const data = snap.data() as Record<string, any>;
      if (data.active === false) return null;
      return {
        username: String(data.username || emailKey),
        name: String(data.name || displayName || emailKey),
        role: String(data.role || (isBootstrapAdminEmail(emailKey) ? "Administrador" : "Gestión")),
        initials: String(data.initials || (displayName || emailKey).slice(0, 2).toUpperCase()),
        avatarColor: String(data.avatarColor || "bg-blue-600"),
        email: emailKey,
        isMasterAdmin: Boolean(data.isMasterAdmin) || isBootstrapAdminEmail(emailKey),
        canCreateReservations: data.canCreateReservations ?? true,
        canEditReservations: data.canEditReservations ?? true,
        canDeleteReservations: data.canDeleteReservations ?? isBootstrapAdminEmail(emailKey),
      };
    }
  } catch (err) {
    if (!isBootstrapAdminEmail(emailKey)) {
      console.warn("No se pudo consultar auth_directory para el usuario:", err);
      return null;
    }
  }

  if (isBootstrapAdminEmail(emailKey)) {
    const bootstrapUser: AuthUser = {
      username: BOOTSTRAP_ADMIN_EMAIL,
      name: displayName?.trim() || "Cristian Shute",
      role: "Administrador",
      initials: "CS",
      avatarColor: "bg-blue-600",
      email: BOOTSTRAP_ADMIN_EMAIL,
      isMasterAdmin: true,
      canCreateReservations: true,
      canEditReservations: true,
      canDeleteReservations: true,
    };
    try {
      const batch = writeBatch(db);
      batch.set(
        doc(db, AUTH_DIRECTORY_COLLECTION, BOOTSTRAP_ADMIN_EMAIL),
        buildAuthDirectoryEntry(bootstrapUser, BOOTSTRAP_ADMIN_EMAIL),
        { merge: true },
      );
      batch.set(
        doc(db, USERS_COLLECTION, sanitizeUsernameDocId(BOOTSTRAP_ADMIN_EMAIL)),
        { ...bootstrapUser, passwordHash: "", updatedAt: new Date().toISOString() },
        { merge: true },
      );
      await batch.commit();
    } catch (seedErr) {
      console.warn("Bootstrap admin directory sync skipped:", seedErr);
    }
    return bootstrapUser;
  }

  return null;
}

/**
 * Best-effort sync from `usuarios_sistema` into `auth_directory/{email}` so
 * Firestore security rules can verify every authorized staff member in O(1).
 */
export async function syncAuthDirectoryFromUsers(users: readonly UserAccount[]): Promise<void> {
  if (usesDataApi() || users.length === 0) return;
  try {
    const db = getDb();
    const batch = writeBatch(db);
    let count = 0;
    for (const u of users) {
      const emailKey = extractUserEmailKey(u);
      if (!emailKey) continue;
      batch.set(
        doc(db, AUTH_DIRECTORY_COLLECTION, emailKey),
        buildAuthDirectoryEntry(u, emailKey),
        { merge: true },
      );
      count++;
      if (count >= 450) break;
    }
    if (count > 0) await batch.commit();
  } catch (err) {
    console.warn("Auth directory sync skipped:", err);
  }
}

/**
 * Signs the user in with Google via Firebase Auth (Client SDK) and resolves
 * their authorized role from Firestore `auth_directory`.
 */
export async function authenticateWithGoogleFirebase(): Promise<AuthUser> {
  const [{ GoogleAuthProvider, signInWithPopup, signOut }, { getFirebaseAuth }] = await Promise.all([
    import("firebase/auth"),
    import("../firebase/authClient"),
  ]);
  const firebaseAuth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(firebaseAuth, provider);
  const email = result.user.email?.trim().toLowerCase() || "";
  if (!email || !result.user.emailVerified) {
    await signOut(firebaseAuth).catch(() => {});
    throw new Error("Tu cuenta de Google debe tener el correo verificado para ingresar.");
  }

  const profile = await resolveFirebaseAuthProfile(email, result.user.displayName);
  if (!profile) {
    await signOut(firebaseAuth).catch(() => {});
    throw new Error(
      `La cuenta ${email} no está autorizada en el sistema. Solicita a un Administrador que registre tu correo en Administración > Usuarios.`,
    );
  }

  const idToken = await result.user.getIdToken();
  saveAuthUser(profile, SESSION_DURATION_MS, {
    token: idToken,
    expiresAt: Date.now() + SESSION_DURATION_MS,
  });
  return profile;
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
    const colRef = collection(db, USERS_COLLECTION);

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
    const cleanUsername = user.username.trim();
    const cleanEmail = user.email?.trim().toLowerCase() || (cleanUsername.includes("@") ? cleanUsername.toLowerCase() : "");
    const { passwordHash: _ignored, ...safeProfile } = user;
    const normalizedUser: UserAccount = {
      ...safeProfile,
      username: cleanUsername,
      email: cleanEmail || undefined,
      isMasterAdmin: Boolean(user.isMasterAdmin) || isBootstrapAdminEmail(cleanEmail || cleanUsername),
      passwordHash: "",
    };
    const newDocId = sanitizeUsernameDocId(cleanUsername);
    const oldDocId = originalUsername ? sanitizeUsernameDocId(originalUsername) : null;
    const existingList = getAllAuthorizedUsers();
    const previousUser = originalUsername
      ? existingList.find((u) => u.username.toLowerCase() === originalUsername.trim().toLowerCase())
      : undefined;

    const batch = writeBatch(db);
    batch.set(
      doc(db, USERS_COLLECTION, newDocId),
      { ...normalizedUser, updatedAt: new Date().toISOString() },
      { merge: true },
    );
    if (oldDocId && oldDocId !== newDocId) {
      batch.delete(doc(db, USERS_COLLECTION, oldDocId));
    }
    const newEmailKey = extractUserEmailKey(normalizedUser);
    const oldEmailKey = previousUser ? extractUserEmailKey(previousUser) : null;
    if (newEmailKey) {
      batch.set(
        doc(db, AUTH_DIRECTORY_COLLECTION, newEmailKey),
        buildAuthDirectoryEntry(normalizedUser, newEmailKey),
        { merge: true },
      );
    }
    if (oldEmailKey && oldEmailKey !== newEmailKey && !isBootstrapAdminEmail(oldEmailKey)) {
      batch.delete(doc(db, AUTH_DIRECTORY_COLLECTION, oldEmailKey));
    }
    await batch.commit();

    const nextUsers = [
      ...existingList.filter((u) => {
        const key = u.username.toLowerCase();
        return key !== cleanUsername.toLowerCase() && (!originalUsername || key !== originalUsername.trim().toLowerCase());
      }),
      normalizedUser,
    ];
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
      const existing = getAllAuthorizedUsers();
      const target = existing.find((u) => u.username.toLowerCase() === username.trim().toLowerCase());
      const targetEmail = target ? extractUserEmailKey(target) : normalizeAuthEmailKey(username);
      if (isBootstrapAdminEmail(username) || isBootstrapAdminEmail(targetEmail)) {
        return {
          success: false,
          message: "No se puede eliminar la cuenta del Administrador Maestro principal.",
          users: existing,
        };
      }
      const db = getDb();
      const batch = writeBatch(db);
      batch.delete(doc(db, USERS_COLLECTION, sanitizeUsernameDocId(username)));
      if (targetEmail && targetEmail.includes("@")) {
        batch.delete(doc(db, AUTH_DIRECTORY_COLLECTION, targetEmail));
      }
      await batch.commit();
      const remaining = existing.filter((u) => u.username.toLowerCase() !== username.trim().toLowerCase());
      saveAllAuthorizedUsers(remaining);
      announceDataChange();
      return { success: true, users: getAllAuthorizedUsers() };
    } catch (e: any) {
      return {
        success: false,
        message: e?.message || "No se pudo eliminar la cuenta de usuario.",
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
 * Valida la clave actual (a menos que un Super Admin realice una reasignación forzada),
 * actualiza el hash de contraseña en memoria, almacenamiento local y Firestore en tiempo real.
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
      message: "El sistema utiliza inicio de sesión directo con Google (Firebase Auth); no requiere contraseñas locales.",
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
      const { getFirebaseAuth } = await import("../firebase/authClient");
      const fbUser = getFirebaseAuth().currentUser;
      if (!fbUser) {
        clearAuthUser();
        throw new Error("Tu sesión de Google cerró. Inicia sesión nuevamente.");
      }
      const freshToken = await fbUser.getIdToken(true);
      const tokenExpiry = now + SESSION_DURATION_MS;
      localStorage.setItem(AUTH_SESSION_TOKEN_EXPIRY_KEY, String(tokenExpiry));
      if (!preserveIdleDeadline) {
        localStorage.setItem(AUTH_SESSION_EXPIRY_KEY, String(now + boundedDuration));
      }
      storeBrowserSessionToken(freshToken);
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

const SENSITIVE_LOCAL_CACHE_KEYS = [
  'cc_reservas_cache_v1',
  'reservations_cache',
  'audit_logs_cache',
  'cc_audit_changelog_v1',
  'espacios_ratings_v1',
  'espacios_backup_history_v2',
  'espacios_gmail_dispatch_cfg',
  'espacios_space_blocks_v1',
] as const;

export function clearAuthUser(): void {
  if (!isBrowser) return;
  const changed = hasBrowserSessionChanged();
  releaseBrowserSession();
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
      const [{ signOut }, { getFirebaseAuth }] = await Promise.all([
        import("firebase/auth"),
        import("../firebase/authClient"),
      ]);
      await signOut(getFirebaseAuth());
    } catch {
      // Best-effort Firebase sign-out; local session is already cleared.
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
