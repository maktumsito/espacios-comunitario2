import fs from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const WORKSPACE_ROOT = path.resolve('.');
const hasDateFns = fs.existsSync(path.join(WORKSPACE_ROOT, 'node_modules', 'date-fns', 'package.json'));
const hasZod = fs.existsSync(path.join(WORKSPACE_ROOT, 'node_modules', 'zod', 'package.json'));
const hasFirebase = fs.existsSync(path.join(WORKSPACE_ROOT, 'node_modules', 'firebase', 'package.json'));
const hasFirebaseAdmin = fs.existsSync(path.join(WORKSPACE_ROOT, 'node_modules', 'firebase-admin', 'package.json'));

function extractRuntimeExportsFromTypesFile() {
  const typesPath = path.join(WORKSPACE_ROOT, 'src', 'types.ts');
  if (!fs.existsSync(typesPath)) return ['isSingleDayMultiSpaceReservation'];
  const src = fs.readFileSync(typesPath, 'utf8');
  const names = new Set();
  const re = /export\s+(?:async\s+)?(?:function|const|class|let|var)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    names.add(m[1]);
  }
  return [...names];
}

const runtimeTypesExports = extractRuntimeExportsFromTypesFile();

const DATE_FNS_SHIM_SOURCE = `
const EN_MONTHS_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
const EN_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const EN_WEEKDAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EN_WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const ES_MONTHS_FULL = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
];
const ES_MONTHS_SHORT = ['ene.', 'feb.', 'mar.', 'abr.', 'may.', 'jun.', 'jul.', 'ago.', 'sept', 'oct.', 'nov.', 'dic.'];
const ES_WEEKDAYS_FULL = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const ES_WEEKDAYS_SHORT = ['dom.', 'lun.', 'mar.', 'mié.', 'jue.', 'vie.', 'sáb.'];

function toDate(value) {
  if (value instanceof Date) return new Date(value.getTime());
  if (typeof value === 'number') return new Date(value);
  return new Date(NaN);
}

export function isValid(date) {
  if (date instanceof Date) return !Number.isNaN(date.getTime());
  if (typeof date === 'number') return Number.isFinite(date) && !Number.isNaN(new Date(date).getTime());
  return false;
}

export function parseISO(input) {
  if (typeof input !== 'string') return new Date(NaN);
  const s = input.trim();
  if (!s) return new Date(NaN);

  const dateOnly = s.match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    if (m < 1 || m > 12 || d < 1 || d > 31) return new Date(NaN);
    const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return new Date(NaN);
    return dt;
  }

  const ymOnly = s.match(/^(\\d{4})-(\\d{2})$/);
  if (ymOnly) {
    const y = Number(ymOnly[1]);
    const m = Number(ymOnly[2]);
    if (m < 1 || m > 12) return new Date(NaN);
    return new Date(y, m - 1, 1, 0, 0, 0, 0);
  }

  const dtMatch = s.match(/^(\\d{4})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,3}))?)?(Z|[+-]\\d{2}:?\\d{2})?$/);
  if (dtMatch) {
    const y = Number(dtMatch[1]);
    const m = Number(dtMatch[2]);
    const d = Number(dtMatch[3]);
    const hh = Number(dtMatch[4]);
    const mm = Number(dtMatch[5]);
    const ss = Number(dtMatch[6] || '0');
    const ms = Number((dtMatch[7] || '0').padEnd(3, '0'));
    const tz = dtMatch[8];
    if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return new Date(NaN);
    const calCheck = new Date(Date.UTC(y, m - 1, d));
    if (calCheck.getUTCFullYear() !== y || calCheck.getUTCMonth() !== m - 1 || calCheck.getUTCDate() !== d) {
      return new Date(NaN);
    }
    if (tz) {
      const normalizedTz = tz === 'Z' ? 'Z' : (tz.includes(':') ? tz : tz.slice(0, 3) + ':' + tz.slice(3));
      const iso = dtMatch[1] + '-' + dtMatch[2] + '-' + dtMatch[3] + 'T' + dtMatch[4] + ':' + dtMatch[5] + ':' + (dtMatch[6] || '00') + '.' + (dtMatch[7] || '000').padEnd(3, '0') + normalizedTz;
      return new Date(iso);
    }
    return new Date(y, m - 1, d, hh, mm, ss, ms);
  }

  const compact = s.match(/^(\\d{4})(\\d{2})(\\d{2})$/);
  if (compact) {
    return parseISO(compact[1] + '-' + compact[2] + '-' + compact[3]);
  }

  return new Date(NaN);
}

const TOKEN_RE = /''|'([^']*(?:''[^']*)*)'|yyyy|yy|MMMM|MMM|MM|M|dd|d|EEEE|EEE|EE|E|HH|H|mm|m|ss|s|PP|P/g;

export function format(dateInput, formatStr, options) {
  const date = toDate(dateInput);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid time value');
  }
  const isEs = options?.locale?.code === 'es';
  const monthsFull = isEs ? ES_MONTHS_FULL : EN_MONTHS_FULL;
  const monthsShort = isEs ? ES_MONTHS_SHORT : EN_MONTHS_SHORT;
  const weekdaysFull = isEs ? ES_WEEKDAYS_FULL : EN_WEEKDAYS_FULL;
  const weekdaysShort = isEs ? ES_WEEKDAYS_SHORT : EN_WEEKDAYS_SHORT;

  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();
  const dow = date.getDay();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = date.getSeconds();
  const pad2 = (n) => String(n).padStart(2, '0');

  return String(formatStr).replace(TOKEN_RE, (match, quoted) => {
    if (match === "''") {
      return "'";
    }
    if (quoted !== undefined) {
      return quoted === '' ? "'" : quoted.replace(/''/g, "'");
    }
    switch (match) {
      case 'yyyy': return String(year).padStart(4, '0');
      case 'yy': return String(year).slice(-2).padStart(2, '0');
      case 'MMMM': return monthsFull[month];
      case 'MMM': return monthsShort[month];
      case 'MM': return pad2(month + 1);
      case 'M': return String(month + 1);
      case 'dd': return pad2(day);
      case 'd': return String(day);
      case 'EEEE': return weekdaysFull[dow];
      case 'EEE':
      case 'EE':
      case 'E': return weekdaysShort[dow];
      case 'HH': return pad2(hours);
      case 'H': return String(hours);
      case 'mm': return pad2(minutes);
      case 'm': return String(minutes);
      case 'ss': return pad2(seconds);
      case 's': return String(seconds);
      case 'PP': return day + ' ' + monthsShort[month] + ' ' + year;
      case 'P': return pad2(day) + '/' + pad2(month + 1) + '/' + year;
      default: return match;
    }
  });
}

export function addDays(dateInput, amount) {
  const date = toDate(dateInput);
  if (Number.isNaN(date.getTime())) return new Date(NaN);
  date.setDate(date.getDate() + Math.trunc(Number(amount)));
  return date;
}

export function addMonths(dateInput, amount) {
  const date = toDate(dateInput);
  if (Number.isNaN(date.getTime())) return new Date(NaN);
  const months = Math.trunc(Number(amount));
  if (Number.isNaN(months)) return new Date(NaN);
  if (!months) return date;
  const dayOfMonth = date.getDate();
  const target = new Date(date.getTime());
  target.setDate(1);
  target.setMonth(target.getMonth() + months + 1);
  target.setDate(0);
  const daysInTargetMonth = target.getDate();
  date.setDate(Math.min(dayOfMonth, daysInTargetMonth));
  date.setMonth(target.getMonth());
  date.setFullYear(target.getFullYear());
  return date;
}

export function differenceInCalendarDays(dateLeft, dateRight) {
  const l = toDate(dateLeft);
  const r = toDate(dateRight);
  if (Number.isNaN(l.getTime()) || Number.isNaN(r.getTime())) return NaN;
  const utcL = Date.UTC(l.getFullYear(), l.getMonth(), l.getDate());
  const utcR = Date.UTC(r.getFullYear(), r.getMonth(), r.getDate());
  return Math.round((utcL - utcR) / 86400000);
}

export function startOfDay(dateInput) {
  const d = toDate(dateInput);
  if (Number.isNaN(d.getTime())) return new Date(NaN);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function endOfDay(dateInput) {
  const d = toDate(dateInput);
  if (Number.isNaN(d.getTime())) return new Date(NaN);
  d.setHours(23, 59, 59, 999);
  return d;
}

export function startOfWeek(dateInput, options) {
  const d = startOfDay(dateInput);
  if (Number.isNaN(d.getTime())) return new Date(NaN);
  const weekStartsOn = options?.weekStartsOn ?? options?.locale?.options?.weekStartsOn ?? 0;
  const diff = (d.getDay() < weekStartsOn ? 7 : 0) + d.getDay() - weekStartsOn;
  d.setDate(d.getDate() - diff);
  return d;
}

export function endOfWeek(dateInput, options) {
  const d = startOfWeek(dateInput, options);
  if (Number.isNaN(d.getTime())) return new Date(NaN);
  d.setDate(d.getDate() + 6);
  d.setHours(23, 59, 59, 999);
  return d;
}

export function startOfMonth(dateInput) {
  const d = startOfDay(dateInput);
  if (Number.isNaN(d.getTime())) return new Date(NaN);
  d.setDate(1);
  return d;
}

export function endOfMonth(dateInput) {
  const d = toDate(dateInput);
  if (Number.isNaN(d.getTime())) return new Date(NaN);
  d.setMonth(d.getMonth() + 1, 0);
  d.setHours(23, 59, 59, 999);
  return d;
}

export function eachDayOfInterval(interval) {
  const start = startOfDay(interval?.start);
  const end = startOfDay(interval?.end);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start.getTime() > end.getTime()) {
    throw new RangeError('Invalid interval');
  }
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0, 0, 0);
  const days = [];
  let cur = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
  while (cur.getTime() <= endDay.getTime()) {
    days.push(new Date(cur.getTime()));
    cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1, 0, 0, 0, 0);
  }
  return days;
}

export function isWithinInterval(dateInput, interval) {
  const t = toDate(dateInput).getTime();
  const s = toDate(interval?.start).getTime();
  const e = toDate(interval?.end).getTime();
  if (Number.isNaN(t) || Number.isNaN(s) || Number.isNaN(e)) return false;
  return t >= Math.min(s, e) && t <= Math.max(s, e);
}

export function isAfter(dateInput, dateToCompare) {
  return toDate(dateInput).getTime() > toDate(dateToCompare).getTime();
}

export function isBefore(dateInput, dateToCompare) {
  return toDate(dateInput).getTime() < toDate(dateToCompare).getTime();
}

export function getDay(dateInput) {
  return toDate(dateInput).getDay();
}

export function isSaturday(dateInput) {
  return toDate(dateInput).getDay() === 6;
}

export function isSunday(dateInput) {
  return toDate(dateInput).getDay() === 0;
}

export function nextSaturday(dateInput) {
  const d = toDate(dateInput);
  if (Number.isNaN(d.getTime())) return new Date(NaN);
  const delta = (6 - d.getDay() + 7) % 7 || 7;
  return addDays(d, delta);
}

export function nextSunday(dateInput) {
  const d = toDate(dateInput);
  if (Number.isNaN(d.getTime())) return new Date(NaN);
  const delta = (7 - d.getDay()) % 7 || 7;
  return addDays(d, delta);
}
`;

const DATE_FNS_LOCALE_SHIM_SOURCE = `
export const es = {
  code: 'es',
  options: { weekStartsOn: 1, firstWeekContainsDate: 1 }
};
`;

const FIREBASE_APP_STUB_SOURCE = `
const apps = [];
export function initializeApp(config, name = '[DEFAULT]') {
  const existing = apps.find((a) => a.name === name);
  if (existing) return existing;
  const app = { name, options: config || {} };
  apps.push(app);
  return app;
}
export function getApps() { return [...apps]; }
export function getApp(name = '[DEFAULT]') {
  return apps.find((a) => a.name === name) || initializeApp({}, name);
}
`;

const FIREBASE_FIRESTORE_STUB_SOURCE = `
export class Timestamp {
  constructor(seconds, nanoseconds) {
    this.seconds = seconds;
    this.nanoseconds = nanoseconds;
  }
  toDate() { return new Date(this.seconds * 1000); }
  static now() { return new Timestamp(Math.floor(Date.now() / 1000), 0); }
  static fromDate(d) { return new Timestamp(Math.floor(d.getTime() / 1000), 0); }
}
export class Firestore {}
export function initializeFirestore(app) { return { __stub: true, app, type: 'firestore' }; }
export function getFirestore(app) { return { __stub: true, app, type: 'firestore' }; }
export function setLogLevel() {}
export function connectFirestoreEmulator() {}
export function persistentLocalCache() { return {}; }
export function persistentMultipleTabManager() { return {}; }
export function collection(_db, ...segments) { return { type: 'collection', path: segments.join('/') }; }
export function doc(_db, ...segments) { return { type: 'document', path: segments.join('/') }; }
export function query(target, ...constraints) { return { type: 'query', path: target?.path || '', constraints }; }
export function where(field, op, value) { return { type: 'where', field, op, value }; }
export function orderBy(field, direction = 'asc') { return { type: 'orderBy', field, direction }; }
export function limit(n) { return { type: 'limit', n }; }
export function documentId() { return '__name__'; }
export function refEqual(a, b) { return a?.path === b?.path; }
export function queryEqual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
export async function getDoc(ref) { return { id: ref?.path?.split('/').pop() || '', exists: () => false, data: () => undefined, metadata: { fromCache: false, hasPendingWrites: false } }; }
export async function getDocs() { return { empty: true, size: 0, docs: [], docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } }; }
export async function setDoc() {}
export async function updateDoc() {}
export async function deleteDoc() {}
export function writeBatch() { return { set() {}, update() {}, delete() {}, async commit() {} }; }
export async function runTransaction(_db, fn) { return fn({ get: getDoc, set() {}, update() {}, delete() {} }); }
export function onSnapshot() { return () => {}; }
export function serverTimestamp() { return new Date().toISOString(); }
export function deleteField() { return { __op: 'deleteField' }; }
export function increment(n) { return { __op: 'increment', n }; }
export function arrayUnion(...items) { return { __op: 'arrayUnion', items }; }
export function arrayRemove(...items) { return { __op: 'arrayRemove', items }; }
`;

const FIREBASE_AUTH_STUB_SOURCE = `
export class Auth {}
export class User {}
export class GoogleAuthProvider {}
export function getAuth(app) { return { __stub: true, app, currentUser: null }; }
export function connectAuthEmulator() {}
export async function signInWithPopup() { return { user: null }; }
export function onAuthStateChanged(_auth, cb) { if (typeof cb === 'function') cb(null); return () => {}; }
export async function signOut() {}
`;

const FIREBASE_STORAGE_STUB_SOURCE = `
export function getStorage(app) { return { __stub: true, app }; }
export function ref(_storage, p) { return { fullPath: p || '' }; }
export async function uploadBytes() { return { ref: {} }; }
export async function getDownloadURL() { return ''; }
export async function deleteObject() {}
`;

const FIREBASE_ADMIN_APP_STUB_SOURCE = `
export function applicationDefault() { return {}; }
export function getApps() { return []; }
export function initializeApp(config) { return { name: '[DEFAULT]', options: config || {} }; }
`;

const FIREBASE_ADMIN_FIRESTORE_STUB_SOURCE = `
export const FieldValue = {
  serverTimestamp: () => new Date().toISOString(),
  increment: (n) => ({ __op: 'increment', n }),
  delete: () => ({ __op: 'delete' }),
  arrayUnion: (...items) => ({ __op: 'arrayUnion', items }),
  arrayRemove: (...items) => ({ __op: 'arrayRemove', items }),
};
export function getFirestore() { return null; }
`;

const FIREBASE_ADMIN_AUTH_STUB_SOURCE = `
export function getAuth() { return null; }
`;

const FIREBASE_APPLET_CONFIG_STUB_SOURCE = `
export default {
  projectId: 'demo-espacios-e2e',
  apiKey: 'local-e2e-stub',
  authDomain: 'localhost',
  firestoreDatabaseId: '(default)'
};
`;

const RESERVATION_SCHEMA_FOR_WRITER_STUB_SOURCE = `
export const MIN_OPERATIONAL_YEAR = 2000;
export const MAX_OPERATIONAL_YEAR = 2100;
export function validateReservationWithZod() {
  throw new Error('MISSING_NODE_MODULE: zod');
}
export const DateStringSchema = { safeParse() { throw new Error('MISSING_NODE_MODULE: zod'); } };
export const ReservationSchema = { safeParse() { throw new Error('MISSING_NODE_MODULE: zod'); } };
`;

const loaderConfig = {
  workspaceRoot: WORKSPACE_ROOT,
  hasDateFns,
  hasZod,
  hasFirebase,
  hasFirebaseAdmin,
  runtimeTypesExports,
  stubs: {
    'e2e-stub:///date-fns': DATE_FNS_SHIM_SOURCE,
    'e2e-stub:///date-fns/locale': DATE_FNS_LOCALE_SHIM_SOURCE,
    'e2e-stub:///firebase/app': FIREBASE_APP_STUB_SOURCE,
    'e2e-stub:///firebase/firestore': FIREBASE_FIRESTORE_STUB_SOURCE,
    'e2e-stub:///firebase/auth': FIREBASE_AUTH_STUB_SOURCE,
    'e2e-stub:///firebase/storage': FIREBASE_STORAGE_STUB_SOURCE,
    'e2e-stub:///firebase-admin/app': FIREBASE_ADMIN_APP_STUB_SOURCE,
    'e2e-stub:///firebase-admin/firestore': FIREBASE_ADMIN_FIRESTORE_STUB_SOURCE,
    'e2e-stub:///firebase-admin/auth': FIREBASE_ADMIN_AUTH_STUB_SOURCE,
    'e2e-stub:///firebase-applet-config.json': FIREBASE_APPLET_CONFIG_STUB_SOURCE,
    'e2e-stub:///reservationSchema-for-writer': RESERVATION_SCHEMA_FOR_WRITER_STUB_SOURCE,
  },
};

const loaderCode = `
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CFG = ${JSON.stringify(loaderConfig)};
const RUNTIME_TYPE_EXPORTS = new Set(CFG.runtimeTypesExports);
const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs'];

function resolveFileCandidate(basePath) {
  if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
    return basePath;
  }
  for (const ext of EXTENSIONS) {
    const withExt = basePath + ext;
    if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) {
      return withExt;
    }
  }
  for (const ext of EXTENSIONS) {
    const indexFile = path.join(basePath, 'index' + ext);
    if (fs.existsSync(indexFile) && fs.statSync(indexFile).isFile()) {
      return indexFile;
    }
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('e2e-stub:///')) {
    return { url: specifier, shortCircuit: true };
  }

  // Always isolate firebase-applet-config.json so production Firebase config is never loaded
  if (specifier.endsWith('firebase-applet-config.json')) {
    return { url: 'e2e-stub:///firebase-applet-config.json', shortCircuit: true };
  }

  // Always stub firebase/* unless FIRESTORE_EMULATOR_HOST is explicitly set and package exists
  const allowEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST) && CFG.hasFirebase;
  if (!allowEmulator && specifier.startsWith('firebase/')) {
    const key = 'e2e-stub:///' + specifier;
    if (CFG.stubs[key]) {
      return { url: key, shortCircuit: true };
    }
    return { url: 'e2e-stub:///firebase/app', shortCircuit: true };
  }

  if (!CFG.hasFirebaseAdmin && specifier.startsWith('firebase-admin/')) {
    const key = 'e2e-stub:///' + specifier;
    if (CFG.stubs[key]) {
      return { url: key, shortCircuit: true };
    }
  }

  // Date-fns pure-JS shim only when node_modules/date-fns is absent
  if (!CFG.hasDateFns) {
    if (specifier === 'date-fns') {
      return { url: 'e2e-stub:///date-fns', shortCircuit: true };
    }
    if (specifier === 'date-fns/locale' || specifier === 'date-fns/locale/es') {
      return { url: 'e2e-stub:///date-fns/locale', shortCircuit: true };
    }
  }

  // Allow businessRulesEngine -> reservationWriter to load without zod when node_modules is absent,
  // while keeping direct zod-dependent modules (roomDistribution, workshopImport) reporting missing zod.
  if (
    !CFG.hasZod &&
    specifier === '../schemas/reservationSchema' &&
    context.parentURL &&
    context.parentURL.endsWith('/src/services/reservationWriter.ts')
  ) {
    return { url: 'e2e-stub:///reservationSchema-for-writer', shortCircuit: true };
  }

  // Resolve @/ path alias
  if (specifier.startsWith('@/')) {
    const targetBase = path.resolve(CFG.workspaceRoot, specifier.slice(2));
    const resolved = resolveFileCandidate(targetBase);
    if (resolved) {
      return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    const err = new Error(\`Cannot find module '\${specifier}' imported from \${context.parentURL || 'e2e'}\`);
    err.code = 'ERR_MODULE_NOT_FOUND';
    throw err;
  }

  // Resolve relative extensionless TS/JS imports
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    const targetBase = path.resolve(parentDir, specifier);
    const resolved = resolveFileCandidate(targetBase);
    if (resolved) {
      return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    // Preserve relative specifier in error message so Windows absolute paths are not misclassified as npm packages
    const err = new Error(\`Cannot find module '\${specifier}' imported from \${context.parentURL}\`);
    err.code = 'ERR_MODULE_NOT_FOUND';
    throw err;
  }

  return nextResolve(specifier, context);
}

function patchTypesImports(source) {
  return source.replace(
    /import\\s*\\{([^}]+)\\}\\s*from\\s*(['"][^'"]*\\/types(?:\\.ts)?['"])\\s*;/g,
    (fullMatch, inner, modulePath) => {
      // Never rewrite imports that already contain an inline 'type ' modifier
      if (/\\btype\\s+/.test(inner)) {
        return fullMatch;
      }
      const parts = inner
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 0) return fullMatch;

      const runtimeParts = [];
      const typeParts = [];
      for (const part of parts) {
        const baseName = part.split(/\\s+as\\s+/)[0].trim();
        if (RUNTIME_TYPE_EXPORTS.has(baseName)) {
          runtimeParts.push(part);
        } else {
          typeParts.push(part);
        }
      }

      if (runtimeParts.length === 0) {
        return 'import type {' + inner + '} from ' + modulePath + ';';
      }
      if (typeParts.length === 0) {
        return fullMatch;
      }
      const combined = parts.map((p) => {
        const baseName = p.split(/\\s+as\\s+/)[0].trim();
        return RUNTIME_TYPE_EXPORTS.has(baseName) ? p : 'type ' + p;
      });
      return 'import { ' + combined.join(', ') + ' } from ' + modulePath + ';';
    }
  );
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('e2e-stub:///')) {
    const stubSource = CFG.stubs[url];
    if (stubSource !== undefined) {
      return { format: 'module', source: stubSource, shortCircuit: true };
    }
  }

  if (url.startsWith('file:') && (url.endsWith('.ts') || url.endsWith('.tsx'))) {
    const filePath = fileURLToPath(url);
    const source = fs.readFileSync(filePath, 'utf8');
    const patched = patchTypesImports(source);

    // Transform files that use constructor parameter properties / enums / namespaces / JSX cleanly
    const needsTransform =
      url.endsWith('.tsx') ||
      /\\bconstructor\\s*\\([^)]*\\b(?:public|private|protected|readonly)\\b/s.test(patched) ||
      /\\b(?:enum|namespace)\\s+[A-Za-z_$]/.test(patched);

    if (needsTransform) {
      const transformed = stripTypeScriptTypes(patched, { mode: 'transform', sourceUrl: url });
      return { format: 'module', source: transformed, shortCircuit: true };
    }

    if (patched !== source) {
      return { format: 'module-typescript', source: patched, shortCircuit: true };
    }
  }

  return nextLoad(url, context);
}
`;

register(
  `data:text/javascript;base64,${Buffer.from(loaderCode, 'utf8').toString('base64')}`,
  pathToFileURL(WORKSPACE_ROOT)
);

function parseCliArgs(argv) {
  let tier = 'all';
  let strictAll = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--strict-all') {
      strictAll = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--tier=')) {
      tier = arg.slice('--tier='.length).trim().toLowerCase();
    } else if (arg === '--tier' && argv[i + 1]) {
      tier = argv[++i].trim().toLowerCase();
    } else {
      throw new Error(`Argumento no reconocido: ${arg}`);
    }
  }

  if (!['1', '2', '3', '4', 'all'].includes(tier)) {
    throw new Error(`Valor inválido para --tier: '${tier}'. Valores válidos: 1, 2, 3, 4, all.`);
  }
  return { tier, strictAll, json };
}

const TIER_DEFINITIONS = [
  { key: '1', relPath: 'tests/e2e/tiers/tier1FeatureCoverage.ts', exportName: 'TIER1_SCENARIOS', label: 'Tier 1 (Feature Coverage)' },
  { key: '2', relPath: 'tests/e2e/tiers/tier2BoundaryCorners.ts', exportName: 'TIER2_SCENARIOS', label: 'Tier 2 (Boundary & Negative)' },
  { key: '3', relPath: 'tests/e2e/tiers/tier3CrossFeature.ts', exportName: 'TIER3_SCENARIOS', label: 'Tier 3 (Cross-Feature)' },
  { key: '4', relPath: 'tests/e2e/tiers/tier4RealWorld.ts', exportName: 'TIER4_SCENARIOS', label: 'Tier 4 (Real-World CCD)' },
];

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const selectedTiers = opts.tier === 'all'
    ? TIER_DEFINITIONS
    : TIER_DEFINITIONS.filter((t) => t.key === opts.tier);

  const missingTiers = [];
  const scenarios = [];

  for (const t of selectedTiers) {
    const absPath = path.resolve(WORKSPACE_ROOT, t.relPath);
    if (!fs.existsSync(absPath)) {
      if (opts.tier === 'all' || opts.strictAll) {
        throw new Error(`Falta el archivo requerido ${t.relPath} para --tier=${opts.tier}.`);
      }
      missingTiers.push({ tier: t.key, relPath: t.relPath, label: t.label });
      continue;
    }
    const mod = await import(pathToFileURL(absPath).href);
    const list = mod[t.exportName];
    if (!Array.isArray(list)) {
      throw new Error(`El módulo ${t.relPath} no exporta el arreglo '${t.exportName}'.`);
    }
    scenarios.push(...list);
  }

  const { runE2EScenarios } = await import(pathToFileURL(path.resolve(WORKSPACE_ROOT, 'tests/e2e/harness/e2eSuite.ts')).href);
  const { createE2ERunContext } = await import(pathToFileURL(path.resolve(WORKSPACE_ROOT, 'tests/e2e/harness/opaqueBoxHarness.ts')).href);

  const summary = await runE2EScenarios(scenarios, createE2ERunContext);

  const payload = {
    tier: opts.tier,
    strictAll: opts.strictAll,
    nodeVersion: process.version,
    nodeModulesPresent: {
      dateFns: hasDateFns,
      zod: hasZod,
      firebase: hasFirebase,
    },
    missingTiers,
    ...summary,
  };

  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`=== E2E Automation Suite (tier=${opts.tier}, strictAll=${opts.strictAll}) ===`);
    console.log(
      `Total: ${summary.total} | Passed: ${summary.passed} | Failed: ${summary.failed} | Pending Milestone: ${summary.pendingMilestone} | Skipped (missing node_modules): ${summary.skippedMissingNodeModules}`
    );
    if (Object.keys(summary.pendingByMilestone).length > 0) {
      console.log('Pending by milestone:', summary.pendingByMilestone);
    }
    if (Object.keys(summary.skippedByPackage).length > 0) {
      console.log('Skipped by missing package:', summary.skippedByPackage);
    }
    if (missingTiers.length > 0) {
      console.log('Note — filtered tier file not yet created:', missingTiers.map((m) => m.relPath).join(', '));
    }
    const failures = summary.results.filter((r) => r.status === 'FAILED');
    if (failures.length > 0) {
      console.log('\n--- FAILURES ---');
      for (const f of failures) {
        console.log(`[${f.id}] ${f.title}\n${f.error || f.detail || 'Unknown error'}\n`);
      }
    }
  }

  const hasFailures = summary.failed > 0;
  const hasStrictGaps = opts.strictAll && (summary.pendingMilestone > 0 || summary.skippedMissingNodeModules > 0);
  if (hasFailures || hasStrictGaps) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err?.stack || err?.message || String(err));
  process.exitCode = 1;
});
