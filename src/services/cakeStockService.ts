import { doc, getDoc, runTransaction, usesDataApi, dataRequest } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { CAKE_CAPACITY, type CakeStock } from '../utils/reservationCakes';
import { getStoredAuthUser } from './authService';

const INVENTORY_COLLECTION = '_reservation_inventory';
const CAKE_DOC_ID = 'tortas';

function normalizeCakeStock(data?: Record<string, any> | null): CakeStock {
  const capacity =
    typeof data?.capacity === 'number' && Number.isFinite(data.capacity) && data.capacity >= 0
      ? Math.floor(data.capacity)
      : CAKE_CAPACITY;
  const assigned =
    typeof data?.assigned === 'number' && Number.isFinite(data.assigned) && data.assigned >= 0
      ? Math.floor(data.assigned)
      : 0;
  const available =
    typeof data?.available === 'number' && Number.isFinite(data.available)
      ? Math.max(0, Math.floor(data.available))
      : Math.max(0, capacity - assigned);
  return { capacity, available };
}

export async function readCakeStock(): Promise<CakeStock> {
  if (usesDataApi()) {
    return dataRequest('/api/reservations/cake-stock', {});
  }
  const db = getDb();
  const snap = await getDoc(doc(db, INVENTORY_COLLECTION, CAKE_DOC_ID));
  return normalizeCakeStock(snap.exists() ? (snap.data() as Record<string, any>) : null);
}

export async function adjustCakeStock(params: {
  operationId: string;
  delta: number;
  reason?: string;
}): Promise<CakeStock> {
  const { operationId, delta, reason = '' } = params;
  if (!Number.isSafeInteger(delta) || delta === 0) {
    throw new Error('La cantidad del ajuste de tortas debe ser un número entero distinto de cero.');
  }
  if (usesDataApi()) {
    return dataRequest('/api/reservations/cake-stock/adjust', { operationId, delta, reason });
  }

  const db = getDb();
  const stockRef = doc(db, INVENTORY_COLLECTION, CAKE_DOC_ID);
  const opRef = doc(db, INVENTORY_COLLECTION, CAKE_DOC_ID, 'adjustments', operationId);
  const actor = getStoredAuthUser();
  const nowIso = new Date().toISOString();

  return runTransaction(db, async (tx) => {
    const existingOp = await tx.get(opRef);
    const stockSnap = await tx.get(stockRef);
    const current = normalizeCakeStock(stockSnap.exists() ? (stockSnap.data() as Record<string, any>) : null);

    if (existingOp.exists()) {
      return current;
    }

    const nextAvailable = current.available + delta;
    const nextCapacity = current.capacity + delta;
    if (nextAvailable < 0 || nextCapacity < 0 || !Number.isSafeInteger(nextCapacity)) {
      throw new Error('La cantidad a retirar supera el stock disponible.');
    }

    const assigned = Math.max(0, current.capacity - current.available);
    tx.set(
      stockRef,
      {
        capacity: nextCapacity,
        available: nextAvailable,
        assigned,
        updatedAt: nowIso,
        updatedBy: actor?.name || actor?.username || 'Administrador',
      },
      { merge: true },
    );
    tx.set(opRef, {
      id: operationId,
      delta,
      reason: reason.trim().slice(0, 300),
      previousCapacity: current.capacity,
      previousAvailable: current.available,
      nextCapacity,
      nextAvailable,
      actor: actor?.username || 'admin',
      actorName: actor?.name || actor?.username || 'Administrador',
      createdAt: nowIso,
    });

    return { capacity: nextCapacity, available: nextAvailable };
  });
}
