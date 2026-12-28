import { collection, getDocs, limit, orderBy, query } from '../firebase/gateway';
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

async function fetchMaintenanceStatusClient(): Promise<MaintenanceStatus> {
  const db = getDb();
  const [backupsSnap, logsSnap] = await Promise.all([
    getDocs(query(collection(db, 'copias_seguridad'), orderBy('timestamp', 'desc'), limit(25))),
    getDocs(query(collection(db, 'audit_logs'), orderBy('timestamp', 'desc'), limit(40))),
  ]);

  const backups = backupsSnap.docs.map((d) => ({
    ...(d.data() as DatabaseBackupMetadata),
    id: d.id,
  }));

  const logs = logsSnap.docs
    .map((d) => {
      const data = d.data() as Record<string, any>;
      return {
        id: d.id,
        timestamp: String(data.timestamp || ''),
        actor: String(data.user || 'Sistema'),
        action: String(data.action || ''),
        backupId: String(data.reservaId || ''),
      };
    })
    .filter((entry) => entry.action.startsWith('BACKUP_'))
    .slice(0, 15);

  const lastPurgeTs = typeof localStorage !== 'undefined' ? Number(localStorage.getItem('espacios_last_slot_purge_v1') || 0) : 0;

  return {
    checkedAt: new Date().toISOString(),
    backups,
    limited: false,
    slotCleanup: lastPurgeTs
      ? { checkedAt: new Date(lastPurgeTs).toISOString(), daysOld: 30, purgedCount: 0, ok: true }
      : null,
    logs,
  };
}

export async function readSystemDiagnostics() {
  const [remote, pending] = await Promise.allSettled([
    fetchMaintenanceStatusClient(),
    readPendingOperations(),
  ]);
  return {
    remote: remote.status === 'fulfilled' ? remote.value : null,
    remoteError: remote.status === 'rejected' ? remote.reason?.message || 'No se pudo verificar la base de datos.' : '',
    pendingCount: pending.status === 'fulfilled' ? pending.value.length : null,
    pendingError: pending.status === 'rejected' ? 'No se pudo verificar el registro de guardados pendientes.' : '',
    storage: getLocalStorageStats(),
  };
}
