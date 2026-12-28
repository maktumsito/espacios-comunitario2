import { doc, getDoc, runTransaction, dataRequest, usesDataApi } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { CAKE_CAPACITY, type CakeStock } from '../utils/reservationCakes';

const INVENTORY_COLLECTION = '_reservation_inventory';
const CAKE_DOC_ID = 'tortas';

function normalizeStock(raw?: Record<string, any> | null): CakeStock {
  const capacity = Number.isFinite(Number(raw?.capacity)) ? Math.max(0, Math.floor(Number(raw?.capacity))) : CAKE_CAPACITY;
  const assigned = Number.isFinite(Number(raw?.assigned)) ? Math.max(0, Math.floor(Number(raw?.assigned))) : 0;
  return {
    capacity,
    available: Math.max(0, capacity - assigned),
  };
}

export async function readCakeStock(): Promise<CakeStock> {
  if (usesDataApi()) {
    return dataRequest('/api/reservations/cake-stock', {});
  }
  const db = getDb();
  const snap = await getDoc(doc(db, INVENTORY_COLLECTION, CAKE_DOC_ID));
  return normalizeStock(snap.exists() ? (snap.data() as Record<string, any>) : null);
}

export async function adjustCakeStock(params: {
  operationId: string;
  delta: number;
  reason?: string;
}): Promise<CakeStock> {
  if (usesDataApi()) {
    return dataRequest('/api/reservations/cake-stock/adjust', params);
  }
  const delta = Math.trunc(params.delta);
  if (!Number.isSafeInteger(delta) || delta === 0) {
    throw new Error('La cantidad del ajuste debe ser un número entero distinto de cero.');
  }
  const db = getDb();
  const ref = doc(db, INVENTORY_COLLECTION, CAKE_DOC_ID);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists() ? (snap.data() as Record<string, any>) : {};
    if (params.operationId && data.lastOperationId === params.operationId) {
      return normalizeStock(data);
    }
    const current = normalizeStock(data);
    const assigned = Math.max(0, current.capacity - current.available);
    const nextCapacity = current.capacity + delta;
    if (nextCapacity < assigned || !Number.isSafeInteger(nextCapacity)) {
      throw new Error('No puedes reducir el stock por debajo de las tortas ya asignadas.');
    }
    const nextRecord = {
      capacity: nextCapacity,
      assigned,
      lastOperationId: params.operationId,
      lastReason: String(params.reason || '').trim().slice(0, 300),
      updatedAt: new Date().toISOString(),
    };
    tx.set(ref, nextRecord, { merge: true });
    return {
      capacity: nextCapacity,
      available: Math.max(0, nextCapacity - assigned),
    };
  });
}
