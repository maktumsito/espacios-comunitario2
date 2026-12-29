import { useEffect, useState, type FormEvent } from 'react';
import {
  collection,
  dataRequest,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  usesDataApi,
} from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { ConfirmationModal } from './common/ConfirmationModal';
import { EmptyState } from './common/EmptyState';
import { invalidateSwrCache, readSwrCache, writeSwrCache } from '../utils/clientCacheRegistry';

const INVENTORY_SWR_TTL_MS = 30_000;
const LOCATIONS_CACHE_KEY = 'admin-inventory:locations';
const LOCATIONS_COLLECTION = 'inventario_lugares';

function articlesCacheKey(location: { id: string; generation: string }) {
  return `admin-inventory:articles:${location.id}:${location.generation}`;
}

type Location = { id: string; name: string; generation: string };
type Article = { id: string; name: string; quantity: number; minimumQuantity: number | null };

const field = 'min-h-11 min-w-0 rounded-lg border border-[var(--border-control)] bg-white px-3 text-slate-900 placeholder-slate-500';
const button = 'min-h-11 rounded-lg bg-blue-700 hover:bg-blue-800 px-4 text-sm font-semibold text-white disabled:opacity-50 transition motion-reduce:transition-none cursor-pointer';
const secondary = 'min-h-11 rounded-lg border border-[var(--border-control)] bg-white hover:bg-slate-50 px-3 text-sm font-semibold text-slate-700 disabled:opacity-50 transition motion-reduce:transition-none cursor-pointer';

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'No se pudo completar la operación. Vuelve a intentar.';
}

function normalizeInventoryName(value: string): string {
  const clean = value.trim().replace(/\s+/g, ' ');
  if (!clean || clean.length > 120) {
    throw new Error('Escribe un nombre de hasta 120 caracteres.');
  }
  return clean;
}

async function computeInventoryId(name: string): Promise<string> {
  const normalized = name.normalize('NFC').toLocaleLowerCase('es');
  const bytes = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function includeRecord<T extends { id: string; name: string }>(records: T[], record: T) {
  return [...records.filter(entry => entry.id !== record.id), record]
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

function InventoryArticles({ location, locked, saving, setSaving, onRemove }: {
  location: Location;
  locked: boolean;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onRemove: (location: Location) => Promise<void>;
}) {
  const cacheKey = articlesCacheKey(location);
  const cachedArticles = readSwrCache<Article[]>(cacheKey, INVENTORY_SWR_TTL_MS);
  const [items, setItems] = useState<Article[] | null>(() => cachedArticles?.data ?? null);
  const [revision, setRevision] = useState(0);
  const [reading, setReading] = useState(() => !cachedArticles);
  const [revalidating, setRevalidating] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<Article | null>(null);
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [minimumQuantity, setMinimumQuantity] = useState('');
  const [confirmRemoval, setConfirmRemoval] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setRevalidating(true);
    const load = usesDataApi()
      ? dataRequest('/api/inventario/articulos', { locationId: location.id, generation: location.generation }, controller.signal)
          .then((res: any) => res.items as Article[])
      : (() => {
          const db = getDb();
          const placeRef = doc(db, LOCATIONS_COLLECTION, location.id);
          return getDoc(placeRef).then(async (placeSnap) => {
            if (!placeSnap.exists() || placeSnap.data()?.archivedAt) {
              throw new Error('El lugar ya no está en el inventario.');
            }
            const currentGen = String(placeSnap.data()?.generation ?? '');
            if (currentGen !== location.generation) {
              throw new Error('El lugar cambió. Vuelve a abrir Inventario.');
            }
            const subName = currentGen ? `articulos_${currentGen}` : 'articulos';
            const snap = await getDocs(
              query(collection(db, LOCATIONS_COLLECTION, location.id, subName), orderBy('name'), limit(500)),
            );
            return snap.docs.map((d) => {
              const data = d.data() as Record<string, any>;
              return {
                id: d.id,
                name: String(data.name || ''),
                quantity: Number(data.quantity || 0),
                minimumQuantity: data.minimumQuantity ?? null,
              } as Article;
            });
          });
        })();
    load
      .then((loadedItems) => {
        if (active && !controller.signal.aborted) {
          setItems(loadedItems);
          writeSwrCache(cacheKey, loadedItems);
          setError('');
        }
      })
      .catch((err) => {
        if (active && !controller.signal.aborted) setError(errorMessage(err));
      })
      .finally(() => {
        if (active && !controller.signal.aborted) {
          setReading(false);
          setRevalidating(false);
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [location.id, location.generation, revision, cacheKey]);

  function reload() {
    invalidateSwrCache(cacheKey);
    setEditing(null);
    setName('');
    setQuantity('');
    setMinimumQuantity('');
    setError('');
    setNotice('');
    setRevalidating(true);
    if (!items) setReading(true);
    setRevision(value => value + 1);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || reading || locked || !name.trim() || !quantity.trim()) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const cleanName = normalizeInventoryName(name);
      const parsedQty = Number(quantity);
      const parsedMin = minimumQuantity === '' ? null : Number(minimumQuantity);
      if (!Number.isSafeInteger(parsedQty) || parsedQty < 0) {
        throw new Error('La cantidad debe ser un número entero mayor o igual a cero.');
      }
      if (parsedMin !== null && (!Number.isSafeInteger(parsedMin) || parsedMin < 0)) {
        throw new Error('El mínimo de alerta debe ser un número entero mayor o igual a cero.');
      }
      const previousQuantity = editing?.quantity ?? null;
      const previousMinimumQuantity = editing?.minimumQuantity ?? null;
      let savedItem: Article;
      if (usesDataApi()) {
        const res = await dataRequest('/api/inventario/guardar-articulo', {
          locationId: location.id,
          generation: location.generation,
          name: cleanName,
          quantity: parsedQty,
          previousQuantity,
          minimumQuantity: parsedMin,
          previousMinimumQuantity,
        });
        savedItem = res.item;
      } else {
        const itemId = await computeInventoryId(cleanName);
        const db = getDb();
        const placeRef = doc(db, LOCATIONS_COLLECTION, location.id);

        savedItem = await runTransaction(db, async (tx) => {
          const placeSnap = await tx.get(placeRef);
          if (!placeSnap.exists() || placeSnap.data()?.archivedAt) {
            throw new Error('El lugar ya no está en el inventario.');
          }
          const currentGen = String(placeSnap.data()?.generation ?? '');
          if (currentGen !== location.generation) {
            throw new Error('El lugar cambió. Vuelve a abrir Inventario.');
          }
          const subName = currentGen ? `articulos_${currentGen}` : 'articulos';
          const itemRef = doc(db, LOCATIONS_COLLECTION, location.id, subName, itemId);
          const existingSnap = await tx.get(itemRef);
          const existingData = existingSnap.exists() ? (existingSnap.data() as Record<string, any>) : null;
          const currentQty = existingData ? Number(existingData.quantity) : null;
          const currentMin = existingData ? (existingData.minimumQuantity ?? null) : null;
          const item: Article = {
            id: itemId,
            name: existingData ? String(existingData.name) : cleanName,
            quantity: parsedQty,
            minimumQuantity: parsedMin,
          };
          if (currentQty === parsedQty && currentMin === parsedMin) return item;
          if (currentQty !== previousQuantity || currentMin !== previousMinimumQuantity) {
            throw new Error('El artículo ya existe o cambió. Actualiza el listado antes de editar.');
          }
          tx.set(itemRef, {
            name: item.name,
            quantity: parsedQty,
            minimumQuantity: parsedMin,
          });
          return item;
        });
      }

      setItems(current => {
        const next = includeRecord(current ?? [], savedItem);
        writeSwrCache(cacheKey, next);
        return next;
      });
      setEditing(null);
      setName('');
      setQuantity('');
      setMinimumQuantity('');
      setNotice('Artículo guardado.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return <div className="space-y-4 border-t border-slate-200 pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-slate-900">Artículos de {location.name}</h3>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} disabled={reading || saving || locked} onClick={reload}>Actualizar listado</button>
        <button type="button" disabled={reading || saving || locked || !items}
          className="min-h-11 rounded-lg border border-rose-300 bg-white px-3 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 transition motion-reduce:transition-none cursor-pointer"
          onClick={() => setConfirmRemoval(true)}>Eliminar lugar</button>
      </div>
    </div>
    <form onSubmit={save} className="space-y-3">
      <fieldset disabled={reading || saving || locked || !items} className="grid gap-3 sm:grid-cols-2 sm:items-end lg:grid-cols-[1fr_9rem_11rem_auto]">
        <label className="grid gap-1 text-sm font-medium text-slate-700">Nombre del artículo
          <input className={field} required maxLength={120} readOnly={Boolean(editing)}
            value={name} onChange={event => setName(event.target.value)} />
        </label>
        <label className="grid gap-1 text-sm font-medium text-slate-700">Cantidad actual
          <input className={field} type="number" min={0} step={1} required
            value={quantity} onChange={event => setQuantity(event.target.value)} />
        </label>
        <label className="grid gap-1 text-sm font-medium text-slate-700">Mínimo de alerta (opcional)
          <input className={field} type="number" min={0} step={1} placeholder="Sin alerta"
            value={minimumQuantity} onChange={event => setMinimumQuantity(event.target.value)} />
        </label>
        <button type="submit" className={button}>{saving ? 'Guardando…' : editing ? 'Guardar artículo' : 'Agregar artículo'}</button>
      </fieldset>
      {editing && <button type="button" className={secondary} disabled={saving} onClick={() => {
        setEditing(null);
        setName('');
        setQuantity('');
        setMinimumQuantity('');
        setError('');
      }}>Cancelar edición</button>}
    </form>
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
    {reading && <p role="status" className="text-sm text-slate-600">Cargando artículos…</p>}
    {!reading && revalidating && items && <p role="status" className="text-xs text-slate-600">Actualizando listado…</p>}
    {items?.length === 0 && !reading && (
      <EmptyState
        compact
        title="Este lugar todavía no tiene artículos"
        description="Completa el formulario superior para registrar el primer artículo de este espacio."
      />
    )}
    {Boolean(items?.length) && <table className="w-full table-fixed border-collapse text-left text-sm">
      <thead className="bg-slate-50 text-slate-700"><tr>
        <th scope="col" className="p-2">Artículo</th>
        <th scope="col" className="w-20 p-2 text-right">Cantidad</th>
        <th scope="col" className="w-28 p-2"><span className="sr-only">Acción</span></th>
      </tr></thead>
      <tbody>{items?.map(item => <tr key={item.id} className="border-b border-slate-200">
        <th scope="row" className="break-words p-2 font-medium text-slate-900">
          {item.name}
          {item.minimumQuantity != null && item.quantity <= item.minimumQuantity && (
            <span className="mt-1 block w-fit rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">Stock bajo</span>
          )}
        </th>
        <td className="break-all p-2 text-right tabular-nums">
          {item.quantity}
          {item.minimumQuantity != null && <span className="block text-xs text-slate-600">Mín. {item.minimumQuantity}</span>}
        </td>
        <td className="p-2 text-right"><button type="button" disabled={saving || reading} className={secondary}
          aria-label={`Editar ${item.name}`} onClick={() => {
            setEditing(item);
            setName(item.name);
            setQuantity(String(item.quantity));
            setMinimumQuantity(item.minimumQuantity == null ? '' : String(item.minimumQuantity));
            setNotice('');
            setError('');
          }}>Editar</button></td>
      </tr>)}</tbody>
    </table>}
    <ConfirmationModal isOpen={confirmRemoval} title={`¿Eliminar ${location.name}?`}
      message={`${items?.length === 1 ? 'Hay 1 artículo' : `Hay ${items?.length ?? 0} artículos`} en el listado. El lugar y sus artículos se archivarán y dejarán de aparecer en Inventario.`}
      variant="danger" confirmLabel="Eliminar lugar"
      onConfirm={() => onRemove(location)} onCancel={() => setConfirmRemoval(false)} />
  </div>;
}

export function AdminInventory() {
  const cachedLocations = readSwrCache<Location[]>(LOCATIONS_CACHE_KEY, INVENTORY_SWR_TTL_MS);
  const [locations, setLocations] = useState<Location[] | null>(() => cachedLocations?.data ?? null);
  const [selected, setSelected] = useState('');
  const [revision, setRevision] = useState(0);
  const [reading, setReading] = useState(() => !cachedLocations);
  const [revalidating, setRevalidating] = useState(true);
  const [saving, setSaving] = useState(false);
  const [articleSaving, setArticleSaving] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const location = locations?.find(place => place.id === selected) ?? locations?.[0];

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setRevalidating(true);
    const load = usesDataApi()
      ? dataRequest('/api/inventario/lugares', {}, controller.signal).then((res: any) => res.locations as Location[])
      : (() => {
          const db = getDb();
          return getDocs(query(collection(db, LOCATIONS_COLLECTION), orderBy('name'), limit(200))).then((snap) =>
            snap.docs
              .filter((d) => !d.data()?.archivedAt)
              .map((d) => ({
                id: d.id,
                name: String(d.data()?.name || ''),
                generation: String(d.data()?.generation ?? ''),
              })),
          );
        })();
    load
      .then((loaded) => {
        if (!active || controller.signal.aborted) return;
        setLocations(loaded);
        writeSwrCache(LOCATIONS_CACHE_KEY, loaded);
        setError('');
      })
      .catch((err) => {
        if (active && !controller.signal.aborted) setError(errorMessage(err));
      })
      .finally(() => {
        if (active && !controller.signal.aborted) {
          setReading(false);
          setRevalidating(false);
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [revision]);

  async function createLocation(event: FormEvent) {
    event.preventDefault();
    if (saving || articleSaving || reading || !name.trim()) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const cleanName = normalizeInventoryName(name);
      let createdLocation: Location;
      if (usesDataApi()) {
        const res = await dataRequest('/api/inventario/crear-lugar', { name: cleanName });
        createdLocation = res.location;
      } else {
        const id = await computeInventoryId(cleanName);
        const db = getDb();
        const ref = doc(db, LOCATIONS_COLLECTION, id);
        createdLocation = await runTransaction(db, async (tx) => {
          const existing = await tx.get(ref);
          if (existing.exists() && !existing.data()?.archivedAt) {
            return {
              id,
              name: String(existing.data()?.name || cleanName),
              generation: String(existing.data()?.generation ?? ''),
            };
          }
          const generation = existing.exists() ? crypto.randomUUID() : '';
          tx.set(ref, { name: cleanName, generation });
          return { id, name: cleanName, generation };
        });
      }
      setLocations(current => {
        const next = includeRecord(current ?? [], createdLocation);
        writeSwrCache(LOCATIONS_CACHE_KEY, next);
        return next;
      });
      setSelected(createdLocation.id);
      setName('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function removeLocation(place: Location) {
    setSaving(true);
    setNotice('');
    try {
      if (usesDataApi()) {
        await dataRequest('/api/inventario/eliminar-lugar', { locationId: place.id, generation: place.generation });
      } else {
        const db = getDb();
        const ref = doc(db, LOCATIONS_COLLECTION, place.id);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          const data = snap.data() as Record<string, any>;
          if (data.archivedAt && String(data.generation ?? '') === place.generation) return;
          if (data.archivedAt) throw new Error('El lugar ya no está en el inventario.');
          if (String(data.generation ?? '') !== place.generation) {
            throw new Error('El lugar cambió. Vuelve a abrir Inventario.');
          }
          tx.update(ref, { archivedAt: new Date().toISOString() });
        });
      }
      setLocations(current => {
        const next = current?.filter(entry => entry.id !== place.id) ?? null;
        if (next) writeSwrCache(LOCATIONS_CACHE_KEY, next);
        return next;
      });
      invalidateSwrCache(`admin-inventory:articles:${place.id}:`);
      setSelected('');
      setError('');
      setNotice(`Lugar eliminado del inventario. ${place.name} quedó archivado.`);
    } finally {
      setSaving(false);
    }
  }

  return <section className="soft-card space-y-4 rounded-2xl border-slate-200 bg-white p-4 sm:p-6">
    <h2 className="font-bold text-slate-900">Inventario</h2>
    <form onSubmit={createLocation}>
      <fieldset disabled={reading || saving || articleSaving || !locations} className="grid max-w-xl gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <label className="grid gap-1 text-sm font-medium text-slate-700">Nombre del nuevo lugar
          <input className={field} required maxLength={120} placeholder="Ej. Bodega principal"
            value={name} onChange={event => setName(event.target.value)} />
        </label>
        <button type="submit" className={button}>{saving ? 'Guardando…' : 'Crear lugar'}</button>
      </fieldset>
    </form>
    {reading && <p role="status" className="text-sm text-slate-600">Cargando lugares…</p>}
    {!reading && revalidating && locations && <p role="status" className="text-xs text-slate-600">Actualizando lugares…</p>}
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
    {!locations && !reading && <button type="button" className={secondary} onClick={() => {
      setError('');
      setReading(true);
      setRevision(value => value + 1);
    }}>Volver a cargar lugares</button>}
    {locations?.length === 0 && (
      <EmptyState
        compact
        title="Sin lugares de inventario"
        description="Crea un lugar para empezar a registrar sus artículos."
      />
    )}
    {location && <label className="grid max-w-xl gap-1 text-sm font-medium text-slate-700">Lugar de inventario
      <select className={field} disabled={saving || articleSaving} value={location.id} onChange={event => setSelected(event.target.value)}>
        {locations?.map(place => <option key={place.id} value={place.id}>{place.name}</option>)}
      </select>
    </label>}
    {location && <InventoryArticles key={`${location.id}:${location.generation}`} location={location} locked={saving || reading}
      saving={articleSaving} setSaving={setArticleSaving} onRemove={removeLocation} />}
  </section>;
}
