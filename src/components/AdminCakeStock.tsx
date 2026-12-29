import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Cake } from 'lucide-react';
import { readCakeStockClient, adjustCakeStockClient } from '../services/cakeStockService';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import { CAKE_END, CAKE_START, CAKE_STOCK_CHANGED, type CakeStock } from '../utils/reservationCakes';
import { invalidateSwrCache, readSwrCache, writeSwrCache } from '../utils/clientCacheRegistry';

const CAKE_STOCK_CACHE_KEY = 'admin-cake-stock';
const CAKE_STOCK_SWR_TTL_MS = 30_000;

export function AdminCakeStock() {
  const cachedStock = readSwrCache<CakeStock>(CAKE_STOCK_CACHE_KEY, CAKE_STOCK_SWR_TTL_MS);
  const [stock, setStock] = useState<CakeStock | null>(() => cachedStock?.data ?? null);
  const [revalidating, setRevalidating] = useState(() => !cachedStock);
  const [direction, setDirection] = useState<'add' | 'remove'>('add');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef<{ key: string; id: string } | null>(null);
  const count = Number(quantity);
  const delta = Number.isSafeInteger(count) && count > 0 ? (direction === 'add' ? count : -count) : 0;
  const proposedCapacity = stock ? stock.capacity + delta : 0;
  const exceedsStock = Boolean(stock && stock.available + delta < 0);
  const exceedsLimit = !Number.isSafeInteger(proposedCapacity);
  const showEstimate = Boolean(stock && delta && !exceedsStock && !exceedsLimit);
  const refresh = useCallback(async () => {
    setRevalidating(true);
    try {
      const fresh = await readCakeStockClient();
      setStock(fresh);
      writeSwrCache(CAKE_STOCK_CACHE_KEY, fresh);
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo consultar el stock.');
    } finally {
      setRevalidating(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const onChange = () => {
      invalidateSwrCache(CAKE_STOCK_CACHE_KEY);
      void refresh();
    };
    window.addEventListener(CAKE_STOCK_CHANGED, onChange);
    window.addEventListener('focus', onChange);
    return () => {
      window.removeEventListener(CAKE_STOCK_CHANGED, onChange);
      window.removeEventListener('focus', onChange);
    };
  }, [refresh]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!stock || saving || !delta || exceedsStock || exceedsLimit) return;
    const key = JSON.stringify([delta, reason.trim()]);
    const operationId = pending.current?.key === key ? pending.current.id : crypto.randomUUID();
    pending.current = { key, id: operationId };
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const updated = await adjustCakeStockClient(operationId, delta, reason);
      setStock(updated);
      writeSwrCache(CAKE_STOCK_CACHE_KEY, updated);
      pending.current = null;
      setQuantity('');
      setReason('');
      setNotice('Stock actualizado. El aviso quedó programado por correo.');
      window.dispatchEvent(new Event(CAKE_STOCK_CHANGED));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo confirmar el ajuste.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="soft-card space-y-4 rounded-2xl border-slate-200 bg-white p-4 sm:p-6">
      <header className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-amber-100 text-amber-900"><Cake size={22} aria-hidden="true" /></span>
        <div>
          <h2 className="font-bold text-slate-950">Tortas</h2>
          <p className="text-sm text-slate-600">Actividades municipales del {formatDateDDMMYYYY(CAKE_START)} al {formatDateDDMMYYYY(CAKE_END)}</p>
        </div>
      </header>
      <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm text-amber-950" aria-live="polite">
        {stock ? <>
          <strong className="text-lg tabular-nums">{stock.available + (showEstimate ? delta : 0)} de {showEstimate ? proposedCapacity : stock.capacity}</strong> tortas disponibles · {stock.capacity - stock.available} asignadas
          {revalidating && <span className="ml-2 text-xs font-medium text-amber-900">Actualizando…</span>}
          {showEstimate && <span className="block text-xs">Saldo estimado al guardar</span>}
        </> :
          error ? <button type="button" className="min-h-11 font-semibold underline cursor-pointer" onClick={() => void refresh()}>Volver a consultar el stock</button> : 'Consultando stock…'}
      </div>
      <form onSubmit={submit} className="space-y-4">
        <fieldset disabled={!stock || saving} className="grid gap-3 sm:grid-cols-[1fr_10rem]">
          <label className="grid gap-1 text-sm font-medium text-slate-800">Ajuste
            <select className="min-h-11 rounded-lg border border-[var(--border-control)] bg-white px-3 text-slate-900" value={direction} onChange={e => setDirection(e.target.value as 'add' | 'remove')}>
              <option value="add">Agregar al stock</option>
              <option value="remove">Retirar del stock</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium text-slate-800">Cantidad
            <input type="number" className="min-h-11 min-w-0 rounded-lg border border-[var(--border-control)] bg-white px-3 text-slate-900" min={1} step={1} required
              value={quantity} onChange={e => setQuantity(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium text-slate-800 sm:col-span-2">Motivo (opcional)
            <input className="min-h-11 rounded-lg border border-[var(--border-control)] bg-white px-3 text-slate-900 placeholder-slate-500" maxLength={300} value={reason} onChange={e => setReason(e.target.value)} />
          </label>
        </fieldset>
        {(exceedsStock || exceedsLimit || error) && <p role="alert" className="text-sm font-medium text-rose-800">
          {exceedsStock ? 'La cantidad a retirar supera el stock disponible.' : exceedsLimit ? 'La cantidad supera el límite permitido.' : error}
        </p>}
        {notice && <p role="status" className="text-sm font-medium text-emerald-800">{notice}</p>}
        <button type="submit" disabled={!stock || saving || !delta || exceedsStock || exceedsLimit} className="min-h-11 rounded-lg bg-blue-700 hover:bg-blue-800 px-4 text-sm font-semibold text-white disabled:opacity-50 transition motion-reduce:transition-none cursor-pointer">
          {saving ? 'Guardando…' : 'Guardar ajuste'}
        </button>
      </form>
    </section>
  );
}
