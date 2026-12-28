import { collection, dataRequest, getDocs, limit, orderBy, query, usesDataApi } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { readPendingOperations } from './reservationOperationJournal';
import { getLocalStorageStats } from './storageService';
import { SLOT_CLEANUP_META_KEY } from './reservationService';
import type { DatabaseBackupMetadata } from './backupService';

export interface MaintenanceStatus {
  checkedAt: string;
  backups: DatabaseBackupMetadata[];
  limited: boolean;
  slotCleanup?: { checkedAt: string; daysOld: number; purgedCount: number; ok: boolean } | null;
  logs: { id: string; timestamp: string; actor: string; action: string; backupId: string }[];
}

function readLocalSlotCleanupMeta(): MaintenanceStatus['slotCleanup'] {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SLOT_CLEANUP_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.checkedAt === 'string') return parsed;
  } catch {
    // ignore
  }
  return null;
}

async function readRemoteDiagnosticsFromClient(): Promise<MaintenanceStatus> {
  const db = getDb();
  const [backupsRes, logsRes] = await Promise.allSettled([
    getDocs(query(collection(db, 'copias_seguridad'), orderBy('timestamp', 'desc'), limit(25))),
    getDocs(query(collection(db, 'maintenance_logs'), orderBy('timestamp', 'desc'), limit(25))),
  ]);

  if (backupsRes.status === 'rejected' && logsRes.status === 'rejected') {
    throw backupsRes.reason || new Error('No se pudo verificar la base de datos.');
  }

  const backups: DatabaseBackupMetadata[] =
    backupsRes.status === 'fulfilled'
      ? backupsRes.value.docs.map(d => ({ ...(d.data() as Record<string, any>), id: d.id } as DatabaseBackupMetadata))
      : [];
  const logs: MaintenanceStatus['logs'] =
    logsRes.status === 'fulfilled'
      ? logsRes.value.docs.map(d => {
          const data = d.data() as Record<string, any>;
          return {
            id: d.id,
            timestamp: String(data.timestamp || ''),
            actor: String(data.actor || 'Sistema'),
            action: String(data.action || ''),
            backupId: String(data.backupId || ''),
          };
        })
      : [];

  return {
    checkedAt: new Date().toISOString(),
    backups,
    limited: backupsRes.status === 'rejected' || logsRes.status === 'rejected',
    slotCleanup: readLocalSlotCleanupMeta(),
    logs,
  };
}

export async function readSystemDiagnostics() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const remotePromise = usesDataApi()
      ? (dataRequest('/api/maintenance/status', {}, controller.signal) as Promise<MaintenanceStatus>)
      : readRemoteDiagnosticsFromClient();
    const [remote, pending] = await Promise.allSettled([
      remotePromise,
      readPendingOperations(),
    ]);
    return {
      remote: remote.status === 'fulfilled' ? remote.value : null,
      remoteError: remote.status === 'rejected' ? remote.reason?.message || 'No se pudo verificar la base de datos.' : '',
      pendingCount: pending.status === 'fulfilled' ? pending.value.length : null,
      pendingError: pending.status === 'rejected' ? 'No se pudo verificar el registro de guardados pendientes.' : '',
      storage: getLocalStorageStats(),
    };
  } finally {
    clearTimeout(timeout);
  }
}
