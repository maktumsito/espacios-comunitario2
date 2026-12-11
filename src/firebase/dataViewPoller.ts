export interface DataViewQuery {
  path: string;
  kind: 'document' | 'query';
  constraints?: unknown[];
  version?: string;
  light?: boolean;
  delta?: boolean;
}
export interface DataViewMessage {
  version?: string;
  unchanged?: boolean;
  docs?: any[];
  delta?: { baseVersion: string; upserts: any[]; removedIds: string[]; orderedIds: string[] };
  error?: string;
  status?: number;
  code?: string;
  retryAfterMs?: number;
}
type Listener = { next: (message: DataViewMessage) => void; error: (error: any) => void };
interface Entry {
  query: DataViewQuery;
  listeners: Set<Listener>;
  last?: DataViewMessage;
  retryAt: number;
  blocked: boolean;
  failed: boolean;
  serverConfirmed: boolean;
}

interface WarmEntry {
  query: DataViewQuery;
  last: DataViewMessage;
  cachedAt: number;
  serverConfirmed: boolean;
  token: string;
}

const WARM_CACHE_TTL_MS = 15_000;
const MAX_WARM_CACHE_ENTRIES = 32;

function parseReservasRange(constraints?: unknown[]): { start: string; end: string | null } | null {
  if (!constraints || !constraints.length) return { start: '', end: null };
  if (!Array.isArray(constraints)) return null;
  const range: { start: string | null; end: string | null } = { start: null, end: null };
  for (const raw of constraints) {
    const c = raw as { type?: string; field?: string; op?: string; direction?: string; value?: unknown } | undefined;
    if (!c) return null;
    if (c.type === 'orderBy') {
      if (c.field !== 'fecha' || (c.direction && c.direction !== 'asc')) return null;
      continue;
    }
    if (c.type === 'where' && c.field === 'fecha') {
      if (typeof c.value !== 'string' || !c.value) return null;
      if (c.op === '>=') {
        range.start = range.start === null || c.value > range.start ? c.value : range.start;
        continue;
      }
      if (c.op === '<=') {
        range.end = range.end === null || c.value < range.end ? c.value : range.end;
        continue;
      }
    }
    return null;
  }
  if (range.start !== null && range.end !== null && range.end < range.start) return null;
  return { start: range.start ?? '', end: range.end };
}

function parseBlocksRange(constraints?: unknown[]): { start: string | null } | null {
  if (!constraints || !constraints.length) return { start: null };
  if (!Array.isArray(constraints)) return null;
  const range: { start: string | null } = { start: null };
  for (const raw of constraints) {
    const c = raw as { type?: string; field?: string; op?: string; value?: unknown } | undefined;
    if (!c) return null;
    if (c.type === 'where' && c.field === 'fechaFin' && c.op === '>=' && typeof c.value === 'string' && c.value) {
      range.start = range.start === null || c.value > range.start ? c.value : range.start;
      continue;
    }
    return null;
  }
  return range;
}

function compareDocsByFechaAsc(a: any, b: any): number {
  const fa = a?.data?.fecha || '';
  const fb = b?.data?.fecha || '';
  if (fa !== fb) return fa < fb ? -1 : 1;
  const ha = a?.data?.horaInicio || '';
  const hb = b?.data?.horaInicio || '';
  return ha < hb ? -1 : ha > hb ? 1 : 0;
}

function matchesQueryConstraints(data: Record<string, any> | undefined, id: string, constraints?: unknown[]): boolean {
  if (!data) return false;
  if (!Array.isArray(constraints) || !constraints.length) return true;
  for (const raw of constraints) {
    const c = raw as { type?: string; field?: string; op?: string; value?: any } | undefined;
    if (!c || c.type !== 'where' || !c.field) continue;
    const fieldVal = c.field === '__name__' ? id : data[c.field];
    switch (c.op) {
      case '==':
        if (fieldVal !== c.value) return false;
        break;
      case '!=':
        if (fieldVal === c.value) return false;
        break;
      case '>=':
        if (!(fieldVal >= c.value)) return false;
        break;
      case '>':
        if (!(fieldVal > c.value)) return false;
        break;
      case '<=':
        if (!(fieldVal <= c.value)) return false;
        break;
      case '<':
        if (!(fieldVal < c.value)) return false;
        break;
      case 'in':
        if (!Array.isArray(c.value) || !c.value.includes(fieldVal)) return false;
        break;
      default:
        break;
    }
  }
  return true;
}

/** One authenticated request serves all live views in this browser tab. */
export class DataViewPoller {
  private entries = new Map<string, Entry>();
  private warmCache = new Map<string, WarmEntry>();
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  private generation = 0;
  private failures = 0;
  private retryAt = 0;
  private dirty = false;
  private lastSuccessAt = -Infinity;

  constructor(
    private request: (queries: DataViewQuery[], signal: AbortSignal) => Promise<{ results: DataViewMessage[] }>,
    private token: () => string,
    private visible: () => boolean,
  ) {}

  private pruneWarmCache(now = Date.now(), currentToken = this.token()) {
    for (const [key, warm] of this.warmCache) {
      if (!currentToken || warm.token !== currentToken || now - warm.cachedAt > WARM_CACHE_TTL_MS) {
        this.warmCache.delete(key);
      }
    }
    while (this.warmCache.size > MAX_WARM_CACHE_ENTRIES) {
      const oldestKey = this.warmCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.warmCache.delete(oldestKey);
    }
  }

  getCoveredSnapshot(query: DataViewQuery): DataViewMessage | undefined {
    const currentToken = this.token();
    if (!currentToken || query.kind !== 'query') return undefined;
    const now = Date.now();
    this.pruneWarmCache(now, currentToken);

    const candidates: Array<{ query: DataViewQuery; last: DataViewMessage }> = [];
    for (const entry of this.entries.values()) {
      if (entry.serverConfirmed && !entry.failed && !entry.blocked && entry.last?.docs) {
        candidates.push({ query: entry.query, last: entry.last });
      }
    }
    for (const warm of this.warmCache.values()) {
      if (warm.serverConfirmed && warm.token === currentToken && warm.last?.docs) {
        candidates.push({ query: warm.query, last: warm.last });
      }
    }

    if (query.path === 'reservas' && query.light === true) {
      const targetRange = parseReservasRange(query.constraints);
      if (!targetRange) return undefined;
      for (const candidate of candidates) {
        if (candidate.query.path !== 'reservas' || candidate.query.kind !== 'query' || candidate.query.light !== true) continue;
        const sourceRange = parseReservasRange(candidate.query.constraints);
        if (!sourceRange) continue;
        if (
          sourceRange.start <= targetRange.start &&
          (sourceRange.end === null || (targetRange.end !== null && sourceRange.end >= targetRange.end))
        ) {
          const docs = candidate.last.docs!
            .filter((doc: any) => {
              const fecha = doc?.data?.fecha;
              return (
                typeof fecha === 'string' &&
                fecha >= targetRange.start &&
                (targetRange.end === null || fecha <= targetRange.end)
              );
            })
            .slice()
            .sort(compareDocsByFechaAsc);
          return { docs };
        }
      }
      return undefined;
    }

    if (query.path === 'bloqueos_espacios') {
      const targetRange = parseBlocksRange(query.constraints);
      if (!targetRange) return undefined;
      for (const candidate of candidates) {
        if (candidate.query.path !== 'bloqueos_espacios' || candidate.query.kind !== 'query') continue;
        const sourceRange = parseBlocksRange(candidate.query.constraints);
        if (!sourceRange) continue;
        if (sourceRange.start === null || (targetRange.start !== null && sourceRange.start <= targetRange.start)) {
          const docs = targetRange.start === null
            ? [...candidate.last.docs!]
            : candidate.last.docs!.filter((doc: any) => String(doc?.data?.fechaFin || '') >= targetRange.start!);
          return { docs };
        }
      }
      return undefined;
    }

    return undefined;
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.generation++;
    this.controller?.abort();
    this.controller = undefined;
    this.dirty = false;
    this.entries.clear();
    this.warmCache.clear();
  }

  applyReservationProgress(detail: { reservations?: any[]; deletedIds?: string[] }) {
    const reservations = Array.isArray(detail?.reservations) ? detail.reservations : [];
    const deletedIds = new Set(Array.isArray(detail?.deletedIds) ? detail.deletedIds : []);
    if (!reservations.length && !deletedIds.size) return;

    const patchDocs = (docs: any[], constraints?: unknown[]) => {
      const byId = new Map<string, { id: string; data: any }>(
        docs.map((doc: any) => [doc.id, doc]),
      );
      let changed = false;
      for (const delId of deletedIds) {
        if (byId.delete(delId)) changed = true;
      }
      for (const res of reservations) {
        if (!res?.id) continue;
        if (matchesQueryConstraints(res, res.id, constraints)) {
          byId.set(res.id, { id: res.id, data: res });
          changed = true;
        } else if (byId.delete(res.id)) {
          changed = true;
        }
      }
      if (!changed) return null;
      return [...byId.values()].sort(compareDocsByFechaAsc);
    };

    for (const entry of this.entries.values()) {
      if (entry.query.path !== 'reservas' || !entry.last?.docs) continue;
      const nextDocs = patchDocs(entry.last.docs, entry.query.constraints);
      if (nextDocs) {
        const nextMessage: DataViewMessage = {
          ...entry.last,
          unchanged: false,
          docs: nextDocs,
        };
        entry.last = nextMessage;
        entry.query.version = undefined;
        (entry as any).localWriteStamp = ((entry as any).localWriteStamp || 0) + 1;
        this.dirty = true;
        for (const listener of entry.listeners) {
          listener.next(nextMessage);
        }
      }
    }

    this.pruneWarmCache();
    for (const warm of this.warmCache.values()) {
      if (warm.query.path !== 'reservas' || !warm.last?.docs) continue;
      const nextDocs = patchDocs(warm.last.docs, warm.query.constraints);
      if (nextDocs) {
        warm.last = { ...warm.last, unchanged: false, docs: nextDocs };
        warm.query.version = undefined;
      }
    }
  }

  subscribe(query: DataViewQuery, next: Listener['next'], error: Listener['error']) {
    const key = JSON.stringify(query);
    const currentToken = this.token();
    const now = Date.now();
    this.pruneWarmCache(now, currentToken);
    let entry = this.entries.get(key);
    const listener = { next, error };
    if (!entry) {
      const warm = currentToken ? this.warmCache.get(key) : undefined;
      if (warm && warm.token === currentToken && warm.serverConfirmed && now - warm.cachedAt <= WARM_CACHE_TTL_MS) {
        this.warmCache.delete(key);
        entry = {
          query: { ...query, version: warm.query.version },
          listeners: new Set(),
          last: warm.last,
          retryAt: 0,
          blocked: false,
          failed: false,
          serverConfirmed: true,
        };
      } else {
        const covered = this.getCoveredSnapshot(query);
        entry = {
          query: { ...query },
          listeners: new Set(),
          last: covered,
          retryAt: 0,
          blocked: false,
          failed: false,
          serverConfirmed: false,
        };
      }
      this.entries.set(key, entry);
      this.dirty = true;
    }
    entry.listeners.add(listener);
    if (entry.last) next(entry.last);
    this.schedule(25);
    return () => {
      entry!.listeners.delete(listener);
      if (!entry!.listeners.size) {
        const activeToken = this.token();
        if (entry!.last?.docs && entry!.serverConfirmed && !entry!.failed && !entry!.blocked && activeToken) {
          this.warmCache.set(key, {
            query: { ...entry!.query },
            last: entry!.last,
            cachedAt: Date.now(),
            serverConfirmed: true,
            token: activeToken,
          });
          this.pruneWarmCache(Date.now(), activeToken);
        }
        this.entries.delete(key);
      }
      if (!this.entries.size) {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.generation++;
        this.controller?.abort();
        this.controller = undefined;
        this.dirty = false;
      }
    };
  }

  refresh(resetSession = false, immediate = false) {
    if (!resetSession && !immediate && Date.now() - this.lastSuccessAt < 10_000) return;
    if (resetSession) {
      this.generation++;
      this.controller?.abort();
      this.controller = undefined;
      this.retryAt = 0;
      this.failures = 0;
      this.warmCache.clear();
      for (const entry of this.entries.values()) {
        entry.query.version = undefined;
        entry.last = undefined;
        entry.blocked = false;
        entry.failed = false;
        entry.serverConfirmed = false;
        entry.retryAt = 0;
      }
    }
    this.dirty = true;
    this.schedule(50);
  }

  /** Resets backoff cooldowns and triggers an immediate poll (e.g. user clicked "Reintentar" or browser came back online). */
  forceRetry(path?: string) {
    if (!this.entries.size || (path && ![...this.entries.values()].some(entry => entry.query.path === path))) return false;
    clearTimeout(this.timer);
    if (this.controller) {
      this.generation++;
      this.controller.abort();
      this.controller = undefined;
    }
    this.retryAt = 0;
    this.failures = 0;
    for (const entry of this.entries.values()) {
      entry.failed = true;
      entry.blocked = false;
      entry.retryAt = 0;
    }
    this.dirty = true;
    this.schedule(0);
    return true;
  }

  private schedule(delay: number) {
    clearTimeout(this.timer);
    if (!this.entries.size || !this.token() || !this.visible() || this.controller || this.retryAt === Infinity) return;
    this.timer = setTimeout(() => void this.poll(), Math.max(delay, this.retryAt - Date.now()));
  }

  private async poll() {
    if (!this.visible() || !this.token() || this.controller) return;
    const entries = [...this.entries.values()].filter(entry => !entry.blocked && entry.retryAt <= Date.now());
    if (!entries.length) {
      const retry = Math.min(...[...this.entries.values()].filter(entry => !entry.blocked).map(entry => entry.retryAt));
      if (Number.isFinite(retry)) this.schedule(Math.max(1000, retry - Date.now()));
      return;
    }
    const generation = this.generation;
    const token = this.token();
    const controller = new AbortController();
    this.controller = controller;
    this.dirty = false;
    try {
      // Bound each batch while still sharing one verification across up to 50 views.
      for (let index = 0; index < entries.length; index += 50) {
        const chunk = entries.slice(index, index + 50);
        const stamps = chunk.map(entry => (entry as any).localWriteStamp || 0);
        const response = await this.request(chunk.map(entry => ({ ...entry.query })), controller.signal);
        if (generation !== this.generation || token !== this.token()) return;
        if (!Array.isArray(response.results) || response.results.length !== chunk.length) throw new Error('Respuesta de sincronización incompleta.');
        response.results.forEach((message, i) => {
          const entry = chunk[i];
          if (((entry as any).localWriteStamp || 0) !== stamps[i]) return;
          if (message.error) {
            entry.failed = true;
            entry.blocked = message.status === 401 || message.status === 403;
            entry.retryAt = Date.now() + (message.code === 'view-warming' ? Math.max(1000, message.retryAfterMs || 4000) : Math.max(60_000, message.retryAfterMs || 0));
            for (const listener of entry.listeners) listener.error(Object.assign(new Error(message.error), message));
            return;
          }
          if (message.delta) {
            const delta = message.delta;
            const byId = new Map<string, any>(entry.last?.docs?.map(doc => [doc.id, doc]));
            if (!Array.isArray(delta.upserts) || !Array.isArray(delta.removedIds) || !Array.isArray(delta.orderedIds)
                || delta.upserts.some(doc => !doc || typeof doc.id !== 'string')
                || delta.baseVersion !== entry.query.version || !entry.last?.docs) {
              entry.query.version = undefined;
              this.dirty = true;
              return;
            }
            delta.removedIds.forEach(id => byId.delete(id));
            delta.upserts.forEach(doc => byId.set(doc.id, doc));
            if (delta.orderedIds.length !== byId.size || new Set(delta.orderedIds).size !== byId.size || delta.orderedIds.some(id => !byId.has(id))) {
              entry.query.version = undefined;
              this.dirty = true;
              return;
            }
            message = { version: message.version, docs: delta.orderedIds.map(id => byId.get(id)) };
          }
          const recovered = entry.failed;
          entry.failed = false;
          entry.serverConfirmed = true;
          entry.query.version = message.version;
          if (message.unchanged) {
            if (recovered && entry.last) {
              for (const listener of entry.listeners) listener.next(entry.last);
            }
            return;
          }
          entry.last = message;
          for (const listener of entry.listeners) listener.next(message);
        });
      }
      this.lastSuccessAt = Date.now();
      this.failures = 0;
      this.retryAt = 0;
    } catch (error: any) {
      if (generation !== this.generation || controller.signal.aborted) return;
      const terminal = error.status === 401 || error.status === 403;
      this.retryAt = terminal ? Infinity : Date.now() + Math.max(error.retryAfterMs || 0, Math.min(300_000, 10_000 * 2 ** Math.min(this.failures++, 5)));
      for (const entry of entries) {
        entry.failed = true;
        for (const listener of entry.listeners) listener.error(error);
      }
    } finally {
      if (generation === this.generation) {
        this.controller = undefined;
        if (this.retryAt !== Infinity) {
          const nextRetry = Math.min(...[...this.entries.values()].filter(entry => !entry.blocked && entry.retryAt > Date.now()).map(entry => entry.retryAt));
          this.schedule(this.dirty ? 50 : Math.min(60_000, nextRetry - Date.now()));
        }
      }
    }
  }
}
