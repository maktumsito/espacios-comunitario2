import { collection, getDocs, limit, orderBy, query, dataRequest, usesDataApi } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { readPendingOperations } from './reservationOperationJournal';
import { getLocalStorageStats } from './storageService';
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
    const raw = localStorage.getItem('espacios_last_slot_purge_meta_v1');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function readClientMaintenanceStatus(): Promise<MaintenanceStatus> {
  const db = getDb();
  const [backupsSnap, logsSnap] = await Promise.all([
    getDocs(query(collection(db, 'copias_seguridad'), orderBy('timestamp', 'desc'), limit(25))),
    getDocs(query(collection(db, 'maintenance_logs'), orderBy('timestamp', 'desc'), limit(25))),
  ]);
  const backups = backupsSnap.docs.map(d => ({ ...(d.data() as DatabaseBackupMetadata), id: d.id }));
  const logs = logsSnap.docs.map(d => {
    const data = d.data() as Record<string, any>;
    return {
      id: d.id,
      timestamp: String(data.timestamp || ''),
      actor: String(data.actor || ''),
      action: String(data.action || ''),
      backupId: String(data.backupId || ''),
    };
  });
  return {
    checkedAt: new Date().toISOString(),
    backups,
    limited: false,
    slotCleanup: readLocalSlotCleanupMeta(),
    logs,
  };
}

export async function readSystemDiagnostics() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const [remote, pending] = await Promise.allSettled([
      usesDataApi()
        ? (dataRequest('/api/maintenance/status', {}, controller.signal) as Promise<MaintenanceStatus>)
        : readClientMaintenanceStatus(),
      readPendingOperations(),
    ]);
    return { remote: remote.status === 'fulfilled' ? remote.value : null,
      remoteError: remote.status === 'rejected' ? remote.reason?.message || 'No se pudo verificar la base de datos.' : '',
      pendingCount: pending.status === 'fulfilled' ? pending.value.length : null,
      pendingError: pending.status === 'rejected' ? 'No se pudo verificar el registro de guardados pendientes.' : '',
      storage: getLocalStorageStats() };
  } finally { clearTimeout(timeout); }
}
