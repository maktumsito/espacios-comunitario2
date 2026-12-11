import type { ViewMode } from '../types';

export type PrefetchableTarget =
  | ViewMode
  | 'ReservationModal'
  | 'ReservationDetailModal'
  | 'GlobalCommandPalette'
  | 'QuickRequestCreatorModal'
  | 'SpaceAvailabilityModal'
  | 'ImportExportModal'
  | 'PrintScheduleModal'
  | 'FilteredScheduleModal'
  | 'GmailDispatchModal';

const PREFETCH_LOADERS: Record<PrefetchableTarget, () => Promise<unknown>> = {
  calendar: () => import('../components/CalendarView'),
  daily: () => import('../components/DailyUsageView'),
  timeline: () => import('../components/DailyUsageView'),
  mobile: () => import('../components/MobileAgendaView'),
  spaces: () => import('../components/SpaceDashboard'),
  analytics: () => import('../components/AnalyticsView'),
  conflicts: () => import('../components/ConflictsView'),
  ratings: () => import('../components/RatingsDashboardView'),
  admin: () => import('../components/AdminView'),
  directory: () => Promise.all([
    import('../components/AdminView'),
    import('../components/ApplicantDirectoryView'),
  ]),
  maintenance: () => Promise.all([
    import('../components/AdminView'),
    import('../components/MaintenanceDashboardView'),
  ]),
  ReservationModal: () => import('../components/ReservationModal'),
  ReservationDetailModal: () => import('../components/ReservationDetailModal'),
  GlobalCommandPalette: () => import('../components/GlobalCommandPalette'),
  QuickRequestCreatorModal: () => import('../components/QuickRequestCreatorModal'),
  SpaceAvailabilityModal: () => import('../components/SpaceAvailabilityModal'),
  ImportExportModal: () => import('../components/ImportExportModal'),
  PrintScheduleModal: () => import('../components/PrintScheduleModal'),
  FilteredScheduleModal: () => import('../components/FilteredScheduleModal'),
  GmailDispatchModal: () => import('../components/GmailDispatchModal'),
};

const prefetchedTargets = new Set<PrefetchableTarget>();
const loadedTargets = new Set<PrefetchableTarget>();

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return Boolean(connection?.saveData);
}

export function isTargetLoaded(target: PrefetchableTarget): boolean {
  return loadedTargets.has(target);
}

export function prefetchTarget(target: PrefetchableTarget): void {
  if (prefetchedTargets.has(target)) return;
  const loader = PREFETCH_LOADERS[target];
  if (!loader) return;

  prefetchedTargets.add(target);
  void loader()
    .then(() => {
      loadedTargets.add(target);
    })
    .catch(() => {
      prefetchedTargets.delete(target);
    });
}

export function scheduleIdlePrefetch(
  targets: readonly PrefetchableTarget[],
  timeoutMs = 3000,
): () => void {
  if (typeof window === 'undefined' || targets.length === 0 || isSaveDataEnabled()) {
    return () => {};
  }

  let cancelled = false;
  const runPrefetch = () => {
    if (cancelled || isSaveDataEnabled()) return;
    for (const target of targets) {
      prefetchTarget(target);
    }
  };

  if (typeof window.requestIdleCallback === 'function') {
    const idleId = window.requestIdleCallback(runPrefetch, { timeout: timeoutMs });
    return () => {
      cancelled = true;
      if (typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
    };
  }

  const timer = window.setTimeout(runPrefetch, Math.min(timeoutMs, 2000));
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
  };
}
