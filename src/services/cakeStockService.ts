import { dataRequest, doc, getDoc, runTransaction, usesDataApi } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { getStoredAuthUser } from './authService';
import { CAKE_CAPACITY, type CakeStock } from '../utils/reservationCakes';

const STOCK_COLLECTION = '_reservation_inventory';
const STOCK_DOC_ID = 'cakes_2026_2027';
const OUTBOX_COLLECTION = '_reservation_cake_mail';

export async function readCakeStockClient(): Promise<CakeStock> {
  if (usesDataApi() || !getDb()) {
    return dataRequest('/api/reservations/cake-stock', {});
  }
  const db = getDb();
  const snap = await getDoc(doc(db, STOCK_COLLECTION, STOCK_DOC_ID));
  const data = snap.exists() ? (snap.data() as Record<string, any>) : null;
  return {
    capacity: typeof data?.capacity === 'number' ? data.capacity : CAKE_CAPACITY,
    available: typeof data?.available === 'number' ? data.available : CAKE_CAPACITY,
  };
}

export async function adjustCakeStockClient(
  operationId: string,
  delta: number,
  reason: string,
): Promise<CakeStock> {
  if (!Number.isSafeInteger(delta) || delta === 0) {
    throw new Error('Ingresa una cantidad entera distinta de cero.');
  }
  const cleanReason = String(reason || '').trim().slice(0, 300);
  if (usesDataApi() || !getDb()) {
    return dataRequest('/api/reservations/cake-stock/adjust', {
      operationId,
      delta,
      reason: cleanReason,
    });
  }
  const db = getDb();
  const stockRef = doc(db, STOCK_COLLECTION, STOCK_DOC_ID);
  const receiptRef = doc(db, OUTBOX_COLLECTION, `stock-${operationId}`);
  const currentUser = getStoredAuthUser();
  const actor = String(currentUser?.name || currentUser?.username || 'Administrador').slice(0, 120);

  const next = await runTransaction(db, async (tx) => {
    const [stockSnap, receiptSnap] = await Promise.all([
      tx.get(stockRef),
      tx.get(receiptRef),
    ]);
    const stock = stockSnap.exists() ? (stockSnap.data() as Record<string, any>) : null;
    const capacity = typeof stock?.capacity === 'number' ? stock.capacity : CAKE_CAPACITY;
    const available = typeof stock?.available === 'number' ? stock.available : CAKE_CAPACITY;
    const previous = receiptSnap.exists() ? (receiptSnap.data() as Record<string, any>)?.adjustment : null;
    if (previous) {
      if (previous.delta !== delta || previous.actor !== actor || previous.reason !== cleanReason) {
        throw new Error('Ya se registró otro ajuste con este identificador.');
      }
      return { capacity, available };
    }
    const updatedCapacity = capacity + delta;
    const updatedAvailable = available + delta;
    if (updatedAvailable < 0) {
      throw new Error(`Solo quedan ${available} tortas disponibles para retirar.`);
    }
    if (!Number.isSafeInteger(updatedCapacity)) {
      throw new Error('El total de tortas excede el límite permitido.');
    }
    tx.set(stockRef, {
      capacity: updatedCapacity,
      available: updatedAvailable,
      allocations: stock?.allocations || {},
    });
    tx.set(receiptRef, {
      capacity: updatedCapacity,
      available: updatedAvailable,
      adjustment: { delta, actor, reason: cleanReason },
      additions: [],
      state: 'pending',
      nextAttemptAt: Date.now(),
    });
    return { capacity: updatedCapacity, available: updatedAvailable };
  });

  return {
    capacity: next.capacity,
    available: next.available,
  };
}
