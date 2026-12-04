import { useState, useEffect, useCallback } from 'react';
import { AuditChangeLogEntry } from '../types';
import { getAuditHistory, hasMoreAuditLogs, loadMoreAuditLogs, subscribeToAuditLogs } from '../services/auditLogService';

export function useAuditLogs(enabled: boolean = true): {
  auditLogs: AuditChangeLogEntry[];
  setAuditLogs: React.Dispatch<React.SetStateAction<AuditChangeLogEntry[]>>;
  hasMoreAuditLogs: boolean;
  loadMoreAuditLogs: () => Promise<AuditChangeLogEntry[]>;
} {
  const [auditLogs, setAuditLogs] = useState<AuditChangeLogEntry[]>(() => getAuditHistory());
  const [hasMore, setHasMore] = useState(() => hasMoreAuditLogs());
  const loadMore = useCallback(async () => {
    const rows = await loadMoreAuditLogs();
    if (rows.length) setAuditLogs(previous => [...previous.filter(old => !rows.some(row => row.id === old.id)), ...rows].sort((a, b) => b.timestamp.localeCompare(a.timestamp)));
    setHasMore(hasMoreAuditLogs());
    return rows;
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const unsubAudit = subscribeToAuditLogs((data) => {
      if (Array.isArray(data)) {
        setAuditLogs(data);
        setHasMore(hasMoreAuditLogs());
      }
    });

    const handleAuditUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<AuditChangeLogEntry[]>;
      if (customEvent.detail) {
        setAuditLogs(customEvent.detail);
      }
    };

    window.addEventListener('app_audit_changelog_changed', handleAuditUpdate);

    return () => {
      if (typeof unsubAudit === 'function') unsubAudit();
      window.removeEventListener('app_audit_changelog_changed', handleAuditUpdate);
    };
  }, [enabled]);

  return { auditLogs, setAuditLogs, hasMoreAuditLogs: hasMore, loadMoreAuditLogs: loadMore };
}
