import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { SpaceBlock } from '../types';
import { retryDataViews } from '../firebase/gateway';
import {
  subscribeToSpaceBlocks,
  saveSpaceBlock,
  saveSpaceBlocksBatch,
  deleteSpaceBlock,
  getLocalCachedBlocks,
  prepareSpaceBlock,
  hasSpaceBlockMaterialChange,
} from '../services/spaceBlockService';
import { getOptimisticOverlayRevision, optimisticOverlay } from '../services/optimisticOverlay';

interface UseSpaceBlocksOptions {
  enabled?: boolean;
  startDate?: string;
  triggerSyncToast?: (message: string, type: 'success' | 'info' | 'warning' | 'error') => void;
}

export function useSpaceBlocks(options: UseSpaceBlocksOptions = {}) {
  const { triggerSyncToast, enabled = true, startDate } = options;
  const scopeKey = `${enabled}:${startDate ?? 'all'}`;
  const [confirmedBlocks, setConfirmedBlocks] = useState<SpaceBlock[]>(() => getLocalCachedBlocks());
  const confirmedBlocksRef = useRef<SpaceBlock[]>(confirmedBlocks);
  confirmedBlocksRef.current = confirmedBlocks;
  const overlayRevision = useSyncExternalStore(
    optimisticOverlay.subscribe,
    () => getOptimisticOverlayRevision(),
  );
  const spaceBlocks = useMemo(
    () => (enabled ? optimisticOverlay.projectSpaceBlocks(confirmedBlocks) : confirmedBlocks),
    [enabled, confirmedBlocks, overlayRevision],
  );
  const [confirmedScope, setConfirmedScope] = useState<string | null>(null);
  const [blocksReadError, setBlocksReadError] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const blockOpSeq = useRef(0);
  const retryBlocksRead = useCallback(() => {
    setBlocksReadError(false);
    if (!retryDataViews('bloqueos_espacios')) setReadAttempt(previous => previous + 1);
  }, []);

  useEffect(() => {
    setConfirmedScope(null);
    setBlocksReadError(false);
    if (!enabled) { setConfirmedBlocks([]); return; }
    let active = true;
    const unsub = subscribeToSpaceBlocks(
      (blocks, serverConfirmed) => {
        if (!active) return;
        setConfirmedBlocks(blocks);
        setConfirmedScope(serverConfirmed ? scopeKey : null);
        if (serverConfirmed) setBlocksReadError(false);
      },
      (err) => {
        if (!active) return;
        setConfirmedScope(null);
        setBlocksReadError(true);
        console.warn('Error sincronizando bloqueos de espacios:', err);
      },
      startDate,
    );
    return () => {
      active = false;
      unsub();
    };
  }, [enabled, scopeKey, startDate, readAttempt]);

  const handleSaveBlock = useCallback(
    async (block: SpaceBlock) => {
      let prepared: SpaceBlock;
      try {
        const existing = block.id ? confirmedBlocksRef.current.find((b) => b.id === block.id) : undefined;
        prepared = prepareSpaceBlock(block, existing);
        if (existing && !hasSpaceBlockMaterialChange(existing, prepared)) {
          return existing;
        }
      } catch (err: any) {
        if (triggerSyncToast) {
          triggerSyncToast(err?.message || 'Error al guardar bloqueo de espacio', 'error');
        }
        throw err;
      }

      const opId = `spaceBlock:save:${prepared.id}:${++blockOpSeq.current}`;
      const handle = optimisticOverlay.applySpaceBlockPatch(opId, [prepared], []);
      try {
        const saved = await saveSpaceBlock(prepared);
        setConfirmedBlocks((prev) => {
          const idx = prev.findIndex((b) => b.id === saved.id);
          return idx >= 0 ? prev.map((b) => (b.id === saved.id ? saved : b)) : [saved, ...prev];
        });
        handle.commit();
        if (triggerSyncToast) {
          triggerSyncToast(
            block.id
              ? `Bloqueo de ${block.espacio} actualizado`
              : `Espacio ${block.espacio} bloqueado por ${block.motivo}`,
            'success'
          );
        }
        return saved;
      } catch (err: any) {
        handle.rollback();
        if (triggerSyncToast) {
          triggerSyncToast(err?.message || 'Error al guardar bloqueo de espacio', 'error');
        }
        throw err;
      }
    },
    [triggerSyncToast]
  );

  const handleSaveBlocksBatch = useCallback(
    async (blocks: SpaceBlock[]) => {
      try {
        const savedList = await saveSpaceBlocksBatch(blocks);
        setConfirmedBlocks((prev) => {
          const byId = new Map(savedList.map((b) => [b.id, b]));
          const next = prev.map((b) => byId.get(b.id) || b);
          const added = savedList.filter((b) => !prev.some((p) => p.id === b.id));
          return [...added, ...next];
        });
        if (triggerSyncToast && savedList.length > 0) {
          triggerSyncToast(
            `${savedList.length} bloqueo(s) de ${savedList[0].espacio} guardados atómicamente`,
            'success'
          );
        }
        return savedList;
      } catch (err: any) {
        if (triggerSyncToast) {
          triggerSyncToast(err?.message || 'Error al guardar lote de bloqueos', 'error');
        }
        throw err;
      }
    },
    [triggerSyncToast]
  );

  const handleDeleteBlock = useCallback(
    async (id: string) => {
      const opId = `spaceBlock:delete:${id}:${++blockOpSeq.current}`;
      const handle = optimisticOverlay.applySpaceBlockPatch(opId, [], [id]);
      try {
        await deleteSpaceBlock(id);
        setConfirmedBlocks((prev) => prev.filter((b) => b.id !== id));
        handle.commit();
        if (triggerSyncToast) {
          triggerSyncToast('Bloqueo de espacio eliminado', 'success');
        }
      } catch (err: any) {
        handle.rollback();
        if (triggerSyncToast) {
          triggerSyncToast(err?.message || 'Error al eliminar bloqueo', 'error');
        }
        throw err;
      }
    },
    [triggerSyncToast]
  );

  return {
    isBlocksReadReady: enabled && confirmedScope === scopeKey,
    blocksReadError,
    retryBlocksRead,
    spaceBlocks,
    setSpaceBlocks: setConfirmedBlocks,
    handleSaveBlock,
    handleSaveBlocksBatch,
    handleDeleteBlock
  };
}
