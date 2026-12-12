import { useEffect, useRef, useState } from 'react';
import type { ControlledNormalizationPlan } from '../utils/dataIntegrityAudit';
import { createBatchJobPlan, executeBatchJob, type BatchState } from '../utils/batchAutomationRunner';
import { createBackgroundTaskQueue } from '../utils/backgroundTaskQueue';
import { saveReservation } from '../services/reservationService';
import { usesDataApi } from '../firebase/gateway';
import { isReservationActiveForAvailability } from '../utils/conflictDetector';

const queue = createBackgroundTaskQueue({ maxConcurrency: 1 });
const fields = ['espacio', 'responsable', 'rut', 'emailContacto', 'telefonoContacto', 'domicilio',
  'tipoActividad', 'tipoPrestamo', 'descripcion', 'comentarios'] as const;

export function prepareNormalizationJob(source: ControlledNormalizationPlan) {
  const items = source.items.flatMap(({ before, after, changedFields }) => {
    if (!before.id || before.id !== after.id || !Number.isSafeInteger(before.version) || !before.version ||
      !isReservationActiveForAvailability(before) || !changedFields.length ||
      changedFields.some(key => !fields.some(field => field === key))) return [];
    // Only apply reviewed fields. Schema defaults must not replace attachments or series metadata.
    const row = { ...before };
    for (const key of fields) {
      if (changedFields.includes(key)) {
        if (typeof after[key] !== 'string' || (before[key] && !after[key]?.trim())) return [];
        Object.assign(row, { [key]: after[key] });
      }
    }
    return [{ id: before.id, row, before, changedFields, operationId: crypto.randomUUID(), version: before.version }];
  });
  return createBatchJobPlan({ jobId: crypto.randomUUID(), operationType: 'normalization', maxChunkSize: 5, items });
}

type Job = ReturnType<typeof prepareNormalizationJob>;

export function NormalizationReview({ source, enabled }: { source: ControlledNormalizationPlan; enabled: boolean }) {
  const [preview, setPreview] = useState<Job>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [job, setJob] = useState<Job>();
  const [state, setState] = useState<BatchState>();
  const [message, setMessage] = useState('');
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => controller.current?.abort(), []);
  const button = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50';
  function reset() {
    setPreview(undefined); setJob(undefined); setState(undefined); setChosen(new Set()); setMessage('');
  }
  async function apply() {
    if (!preview || controller.current || !enabled || !usesDataApi()) return;
    const plan = job ?? createBatchJobPlan({ ...preview, items: preview.items.filter(i => chosen.has(i.id)) });
    if (!plan.items.length || !window.confirm('¿Aplicar los cambios revisados a ' + plan.items.length + ' reservas? Los guardados confirmados no se deshacen al detener el lote.')) return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true); setJob(plan); setMessage('');
    try {
      const result = await executeBatchJob(plan, item => queue.enqueue('low', async () => {
        if (current.signal.aborted) throw new Error('Operación detenida');
        const result = await saveReservation(item.row, { expectedVersions: { [item.id]: item.version },
          operationId: item.operationId, intent: 'update', requireAtomic: true });
        if (!result.confirmedIds.includes(item.id)) throw new Error('Guardado sin confirmar');
      }), { signal: current.signal, previousState: state, onProgress: setState });
      setState(result);
    } catch {
      setMessage('No se pudo completar el lote. Revisa las reservas antes de continuar.');
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }
  if (!preview) return source.items.length ? <button type="button" className={button} onClick={() => {
    try { setPreview(prepareNormalizationJob(source)); }
    catch { setMessage('Revisa los identificadores repetidos antes de preparar el lote.'); }
  }}>{message || 'Preparar vista previa de normalización'}</button> : null;
  return <section className="space-y-3 rounded-xl border p-3 text-sm">
    <p>Selecciona los cambios que deseas aplicar. Se omiten las reservas inactivas, sin versión o con cambios fuera del alcance.</p>
    <div className="max-h-72 overflow-y-auto">{preview.items.map(({ id, row, before, changedFields }) =>
      <label key={id} className="block border-t py-2 break-words">
        <input type="checkbox" disabled={!!job} checked={chosen.has(id)} onChange={e => {
          const next = new Set(chosen);
          if (e.target.checked) next.add(id); else next.delete(id);
          setChosen(next);
        }} /> {row.fecha} · {row.horaInicio} · {row.espacio}
        {fields.filter(key => changedFields.includes(key)).map(key =>
          <span className="block" key={key}>{key} · {before[key]} → {row[key]}</span>)}
      </label>)}</div>
    {!preview.items.length && <p>No hay cambios aptos para aplicar.</p>}
    {state && <p role="status">Bloque {state.currentChunk} de {state.totalChunks} · {state.succeededIds.length} confirmadas · {state.failedItems.length} rechazadas</p>}
    {state?.failedItems.map(f => <p key={f.id}>{f.id} · {f.reason}</p>)}
    {message && <p role="alert">{message}</p>}
    {busy ? <button className={button} type="button" onClick={() => controller.current?.abort()}>Detener lote</button> :
      <div className="flex flex-wrap gap-2">
        {state?.status !== 'completed' && <button className={button} type="button" disabled={!enabled || !chosen.size}
          onClick={apply}>{job ? 'Reanudar pendientes' : 'Aplicar selección'} ({chosen.size - (state?.succeededIds.length ?? 0)})</button>}
        <button className={button} type="button" onClick={reset}>Cerrar vista previa</button>
      </div>}
  </section>;
}
