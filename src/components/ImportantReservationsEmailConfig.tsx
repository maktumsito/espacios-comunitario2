import React, { useEffect, useState } from 'react';
import { gmailServerRequest } from '../services/gmailConnectionClient';
import { IMPORTANT_EMAIL_FIELDS, defaultImportantEmailConfig, importantEmailConfigSchema, type ImportantEmailConfig, type ImportantEmailField, type ImportantEmailState, type buildImportantReservationsEmail } from '../utils/importantReservationsEmail';

type Preview = ReturnType<typeof buildImportantReservationsEmail>;
const weekdays = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const inputClass = 'rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white w-full';
const buttonClass = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50';

export function ImportantReservationsEmailConfig() {
  const [config, setConfig] = useState<ImportantEmailConfig>(defaultImportantEmailConfig);
  const [recipients, setRecipients] = useState('');
  const [state, setState] = useState<ImportantEmailState>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);

  useEffect(() => {
    let active = true;
    gmailServerRequest('important-reservations/config').then(data => {
      if (!active) return;
      setConfig(data.config); setRecipients(data.config.recipients.join(', ')); setState(data.state); setLoaded(true);
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, []);

  function change(patch: Partial<ImportantEmailConfig>) {
    setConfig(previous => ({ ...previous, ...patch })); setPreview(null); setNotice(''); setError('');
  }
  function move(field: ImportantEmailField, direction: number) {
    const fields = [...config.fields];
    const index = fields.indexOf(field), target = index + direction;
    if (target < 0 || target >= fields.length) return;
    [fields[index], fields[target]] = [fields[target], fields[index]];
    change({ fields });
  }
  async function submit(action: 'config' | 'preview') {
    setError(''); setNotice(''); setPreview(null);
    const parsed = importantEmailConfigSchema.safeParse({ ...config, recipients: recipients.split(/[,;\s]+/).filter(Boolean) });
    if (!parsed.success) { setError(parsed.error.issues.map(issue => issue.message).join(' ')); return; }
    setBusy(true);
    try {
      const data = await gmailServerRequest(`important-reservations/${action}`, parsed.data);
      if (action === 'preview') setPreview(data);
      else { setConfig(data.config); setRecipients(data.config.recipients.join(', ')); setNotice('Configuración de importantes guardada.'); }
    } catch (error) { setError(error instanceof Error ? error.message : 'No se pudo procesar la solicitud.'); }
    finally { setBusy(false); }
  }
  const allFields = [...config.fields, ...(Object.keys(IMPORTANT_EMAIL_FIELDS) as ImportantEmailField[]).filter(field => !config.fields.includes(field))];
  return <section className="bg-white border border-amber-200 rounded-2xl p-5 space-y-4" aria-labelledby="important-email-title">
    <div>
      <h3 id="important-email-title" className="font-bold text-slate-900">Correo de reservas importantes</h3>
      <p className="text-sm text-slate-600">Programación independiente. Cada reserva incluye solo los campos elegidos que tengan datos. Si no hay reservas, se envía un aviso.</p>
    </div>
    {!loaded && !error && <p role="status">Cargando configuración…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
    <form onSubmit={event => { event.preventDefault(); void submit('config'); }}>
      <fieldset disabled={!loaded || busy} className="space-y-4 disabled:opacity-60">
        <label className="flex items-center gap-2 font-semibold text-sm"><input type="checkbox" checked={config.enabled} onChange={event => change({ enabled: event.target.checked })} />Activar envío automático de importantes</label>
        <label className="block text-sm space-y-1"><span>Destinatarios (separados por coma)</span><input className={inputClass} value={recipients} onChange={event => { setRecipients(event.target.value); setPreview(null); setNotice(''); }} placeholder="nombre@ejemplo.cl" /></label>
        <div className="flex flex-wrap gap-3" role="group" aria-label="Días de envío de importantes">
          {[1, 2, 3, 4, 5, 6, 0].map(day => <label key={day} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={config.daysOfWeek.includes(day)} onChange={event => change({ daysOfWeek: event.target.checked ? [...config.daysOfWeek, day] : config.daysOfWeek.filter(value => value !== day) })} />{weekdays[day]}</label>)}
        </div>
        <label className="block text-sm max-w-xs space-y-1"><span>Hora de envío (Santiago)</span><input type="time" className={inputClass} value={config.sendTime} onChange={event => change({ sendTime: event.target.value })} /></label>
        <label className="block text-sm max-w-sm space-y-1"><span>Rango de reservas</span><select className={inputClass} value={config.range.mode} onChange={event => change({ range: event.target.value === 'next_days' ? { mode: 'next_days', days: 7 } : { mode: 'fixed', from: '', to: '' } })}>
          <option value="next_days">Próximos N días, incluyendo hoy</option><option value="fixed">Desde y hasta (inclusive)</option>
        </select></label>
        {config.range.mode === 'next_days'
          ? <label className="block text-sm max-w-xs space-y-1"><span>Cantidad de días</span><input className={inputClass} type="number" min="1" step="1" value={Number.isNaN(config.range.days) ? '' : config.range.days} onChange={event => change({ range: { mode: 'next_days', days: event.target.valueAsNumber } })} /></label>
          : <div className="flex flex-wrap gap-3">{(['from', 'to'] as const).map(key => <label className="text-sm space-y-1" key={key}><span>{key === 'from' ? 'Desde' : 'Hasta'}</span><input type="date" className={inputClass} value={config.range.mode === 'fixed' ? config.range[key] : ''} onChange={event => { if (config.range.mode === 'fixed') change({ range: { ...config.range, [key]: event.target.value } }); }} /></label>)}</div>}
        <div className="space-y-2">
          <p className="text-sm font-semibold">Campos y orden en cada ficha</p>
          <p className="text-xs text-slate-500">Los campos sin datos se omiten individualmente en cada reserva.</p>
          <div className="grid sm:grid-cols-2 gap-2">{allFields.map(field => {
            const index = config.fields.indexOf(field);
            return <div key={field} className="flex items-center gap-2 rounded-lg border border-slate-200 p-2 text-sm">
              <label className="flex items-center gap-2 flex-1"><input type="checkbox" checked={index >= 0} onChange={event => change({ fields: event.target.checked ? [...config.fields, field] : config.fields.filter(value => value !== field) })} />{IMPORTANT_EMAIL_FIELDS[field]}</label>
              {index >= 0 && <><button type="button" aria-label={`Subir ${IMPORTANT_EMAIL_FIELDS[field]}`} disabled={index === 0} onClick={() => move(field, -1)} className="px-2 disabled:opacity-30">↑</button><button type="button" aria-label={`Bajar ${IMPORTANT_EMAIL_FIELDS[field]}`} disabled={index === config.fields.length - 1} onClick={() => move(field, 1)} className="px-2 disabled:opacity-30">↓</button></>}
            </div>;
          })}</div>
        </div>
        <div className="flex flex-wrap gap-2"><button type="submit" className={`${buttonClass} bg-blue-600 text-white`}>Guardar programación de importantes</button><button type="button" className={buttonClass} onClick={() => void submit('preview')}>Vista previa de importantes</button></div>
        {busy && <p role="status" className="text-sm">Procesando…</p>}
      </fieldset>
    </form>
    {state.lastSentAt && <p className="text-xs text-slate-500">Último envío: {new Date(state.lastSentAt).toLocaleString('es-CL', { timeZone: 'America/Santiago' })} (Santiago)</p>}
    {preview && <div className="space-y-2"><p className="text-sm font-semibold">Vista previa: {preview.total} reserva(s). Refleja los valores del formulario; guarda para aplicarlos.</p><iframe title="Vista previa del correo de importantes" sandbox="" srcDoc={preview.html} className="w-full h-96 border border-slate-200 rounded-xl bg-white" /></div>}
  </section>;
}
