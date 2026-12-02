interface WindowEntry {
  timestamps: number[];
  expiresAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Bounded in-memory sliding-window rate limiter with LRU eviction and
 * automatic expiration pruning so invalid traffic cannot cause OOM or global DoS.
 */
export class SlidingWindowRateLimiter {
  private entries = new Map<string, WindowEntry>();
  private lastPruneAt = 0;
  private readonly maxEntries: number;

  constructor(maxEntries = 5000) {
    this.maxEntries = maxEntries;
  }

  private prune(now: number) {
    if (now - this.lastPruneAt < 30_000 && this.entries.size < this.maxEntries) {
      return;
    }
    this.lastPruneAt = now;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
      }
    }
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  check(key: string, maxRequests: number, windowMs: number, now = Date.now()): RateLimitResult {
    this.prune(now);
    const windowStart = now - windowMs;
    const existing = this.entries.get(key);
    const active = existing
      ? existing.timestamps.filter((ts) => ts > windowStart)
      : [];

    if (active.length >= maxRequests) {
      const oldestInWindow = active[0] ?? now;
      const retryAfterMs = Math.max(1000, oldestInWindow + windowMs - now);
      // Refresh insertion order for LRU behavior
      this.entries.delete(key);
      this.entries.set(key, { timestamps: active, expiresAt: oldestInWindow + windowMs });
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(now);
    this.entries.delete(key);
    this.entries.set(key, { timestamps: active, expiresAt: now + windowMs });
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }

  /**
   * Checks current count without consuming a slot (useful when recording only failures).
   */
  peek(key: string, maxRequests: number, windowMs: number, now = Date.now()): RateLimitResult {
    const windowStart = now - windowMs;
    const existing = this.entries.get(key);
    const active = existing ? existing.timestamps.filter((ts) => ts > windowStart) : [];
    if (active.length >= maxRequests) {
      const oldestInWindow = active[0] ?? now;
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(Math.max(1000, oldestInWindow + windowMs - now) / 1000),
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}
