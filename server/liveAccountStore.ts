import type { Firestore } from 'firebase-admin/firestore';
import type { UserAccount } from '../src/services/authService';

export const accountDocId = (username: string) =>
  encodeURIComponent(username.trim().toLowerCase()).replace(/\./g, '_');

interface LiveAccountStoreOptions {
  /** Fallback direct read used before initial snapshot confirmation or after listener errors. */
  fallbackReadAccount: (username: string) => Promise<UserAccount | null>;
  /** Fallback directory read used before initial snapshot confirmation or after listener errors. */
  fallbackListDirectory: () => Promise<UserAccount[]>;
  retryDelayMs?: number;
}

/**
 * Maintains a single live `onSnapshot` listener on `usuarios_sistema` so
 * session verification (`requireAuth`) and login directory listing incur
 * 0 Firestore reads per request after startup. Falls back cleanly to direct
 * server reads whenever the listener is unconfirmed or in an error state,
 * preserving quota/permission error reporting and preventing stale access.
 */
export class LiveAccountStore {
  private stop?: () => void;
  private confirmed = false;
  private byId = new Map<string, UserAccount>();
  private retryAt = 0;
  private generation = 0;
  private closed = false;
  private readonly retryDelayMs: number;

  constructor(
    private getDb: () => Firestore | null,
    private options: LiveAccountStoreOptions,
  ) {
    this.retryDelayMs = options.retryDelayMs ?? 30_000;
  }

  private ensureListening(): void {
    if (this.closed || this.stop) return;
    if (Date.now() < this.retryAt) return;
    const db = this.getDb();
    if (!db || typeof (db as any).collection !== 'function') return;

    const col = db.collection('usuarios_sistema');
    if (typeof col?.onSnapshot !== 'function') return;

    const generation = ++this.generation;
    this.confirmed = false;
    try {
      const unsubscribe = col.onSnapshot(
        (snapshot: any) => {
          if (this.closed || generation !== this.generation) return;
          const next = new Map<string, UserAccount>();
          for (const docSnap of snapshot.docs ?? []) {
            const data = typeof docSnap.data === 'function' ? docSnap.data() : undefined;
            if (data) next.set(docSnap.id, data as UserAccount);
          }
          this.byId = next;
          this.confirmed = true;
          this.retryAt = 0;
        },
        (error: any) => {
          if (this.closed || generation !== this.generation) return;
          this.confirmed = false;
          this.byId.clear();
          this.stop = undefined;
          this.retryAt = Date.now() + this.retryDelayMs;
          console.warn('[Auth] LiveAccountStore listener disconnected; falling back to direct reads.', {
            code: error?.code,
            message: error?.message,
          });
        },
      );
      if (!this.closed && generation === this.generation && Date.now() >= this.retryAt) {
        this.stop = unsubscribe;
      } else {
        try { unsubscribe(); } catch {}
      }
    } catch {
      this.confirmed = false;
      this.retryAt = Date.now() + this.retryDelayMs;
    }
  }

  /** Returns true when the live snapshot is actively confirmed in memory. */
  isConfirmed(): boolean {
    return this.confirmed && !this.closed;
  }

  /** Starts the listener proactively if a database instance is available. */
  start(): void {
    this.ensureListening();
  }

  async readAccount(username: string): Promise<UserAccount | null> {
    this.ensureListening();
    if (this.confirmed && !this.closed) {
      return this.byId.get(accountDocId(username)) ?? null;
    }
    return this.options.fallbackReadAccount(username);
  }

  async listDirectory(): Promise<UserAccount[]> {
    this.ensureListening();
    if (this.confirmed && !this.closed) {
      return [...this.byId.values()].map(acc => ({
        username: acc.username,
        name: acc.name,
        initials: acc.initials,
        avatarColor: acc.avatarColor,
      } as UserAccount));
    }
    return this.options.fallbackListDirectory();
  }

  /** Returns all confirmed accounts from memory, or null if the live snapshot is unavailable. */
  readAllConfirmedAccounts(): UserAccount[] | null {
    if (!this.confirmed || this.closed) return null;
    return [...this.byId.values()];
  }

  close(): void {
    this.closed = true;
    this.generation++;
    this.confirmed = false;
    this.byId.clear();
    const stop = this.stop;
    this.stop = undefined;
    try { stop?.(); } catch {}
  }
}
