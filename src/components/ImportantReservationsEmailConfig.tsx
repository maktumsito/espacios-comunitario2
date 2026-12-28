import { useEffect, useState } from 'react';
import { collection, doc, getDoc, getDocs, limit, query, setDoc, usesDataApi, where } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import { gmailServerRequest } from '../services/gmailConnectionClient';
import type { Reservation } from '../types';
import { importantReminderDates } from '../utils/activityDispatchSelection';
import { getChileLocalDateString } from '../utils/dateUtils';
import {
  IMPORTANT_EMAIL_FIELDS,
  buildImportantReservationsEmail,
  defaultImportantEmailConfig,
  importantEmailConfigSchema,
  importantEmailMigrationNotice,
  type ImportantEmailConfig,
  type ImportantEmailField,
  type ImportantEmailState,
} from '../utils/importantReservationsEmail';

const IMPORTANT_CONFIG_DOC = 'important_reservations_email_config';
const IMPORTANT_STATE_DOC = 'important_reservations_email_state';

type Preview = ReturnType<typeof buildImportantReservationsEmail>;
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
  const [migrationNotice, setMigrationNotice] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);

  useEffect(() => {
    let active = true;
    const loadConfig = async () => {
      if (usesDataApi() || !getDb()) {
        const data = await gmailServerRequest('important-reservations/config');
        if (!active) return;
        const parsed = importantEmailConfigSchema.parse(data.config);
        setConfig(parsed);
        setRecipients(parsed.recipients.join(', '));
        setState(data.state || {});
        setMigrationNotice(data.migrationNotice || '');
        setLoaded(true);
        return;
      }
      const db = getDb();
      const [cfgSnap, stateSnap] = await Promise.all([
        getDoc(doc(db, 'configuracion_sistema', IMPORTANT_CONFIG_DOC)),
        getDoc(doc(db, 'configuracion_sistema', IMPORTANT_STATE_DOC)),
      ]);
      if (!active) return;
      const rawCfg = cfgSnap.exists() ? (cfgSnap.data() as Record<string, any>) : null;
      const candidate = rawCfg ? (rawCfg.data ?? rawCfg) : null;
      const stripped = candidate && typeof candidate === 'object'
        ? (({ updatedAt: _u, ...rest }) => rest)(candidate)
        : null;
      const parsed = stripped ? importantEmailConfigSchema.safeParse(stripped) : { success: false as const };
      const safeCfg = parsed.success ? parsed.data : defaultImportantEmailConfig();
      setConfig(safeCfg);
      setRecipients(safeCfg.recipients.join(', '));
      setState(stateSnap.exists() ? (stateSnap.data() as ImportantEmailState) : {});
      setMigrationNotice(importantEmailMigrationNotice(candidate) || '');
      setLoaded(true);
    };
    loadConfig().catch((err) => {
      if (active) {
        setError(err instanceof Error ? err.message : 'No se pudo cargar la configuración.');
      }
    });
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
      if (usesDataApi() || !getDb()) {
        const data = await gmailServerRequest(`important-reservations/${action}`, parsed.data);
        if (action === 'preview') {
          setPreview(data);
        } else {
          setMigrationNotice('');
          setConfig(data.config);
          setRecipients(data.config.recipients.join(', '));
          setNotice('Configuración de importantes guardada.');
        }
        return;
      }
      const db = getDb();
      if (action === 'preview') {
        const today = getChileLocalDateString();
        const targetDates = importantReminderDates(today);
        let rows: Reservation[] = [];
        if (targetDates.length > 0) {
          const snap = await getDocs(
            query(collection(db, 'reservas'), where('fecha', 'in', targetDates.slice(0, 30)), limit(500)),
          );
          rows = snap.docs.map((d) => ({ ...(d.data() as Reservation), id: d.id }));
        }
        setPreview(buildImportantReservationsEmail(parsed.data, rows, today));
      } else {
        await setDoc(
          doc(db, 'configuracion_sistema', IMPORTANT_CONFIG_DOC),
          { ...parsed.data, updatedAt: new Date().toISOString() },
          { merge: true },
        );
        setMigrationNotice('');
        setConfig(parsed.data);
        setRecipients(parsed.data.recipients.join(', '));
        setNotice('Configuración de importantes guardada.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo procesar la solicitud.');
    } finally {
      setBusy(false);
    }
  }
  const allFields = [...config.fields, ...(Object.keys(IMPORTANT_EMAIL_FIELDS) as ImportantEmailField[]).filter(field => !config.fields.includes(field))];
  return <section className="bg-white border border-amber-200 rounded-2xl p-5 space-y-4" aria-labelledby="important-email-title">
    <div>
      <h3 id="important-email-title" className="font-bold text-slate-900">Avisos de actividades importantes</h3>
      <p className="text-sm text-slate-600">Envía avisos 3 días y 1 día antes, de lunes a viernes durante todo el año. Si un aviso cae sábado o domingo, se adelanta al viernes anterior. Los avisos que coinciden se agrupan en un solo correo.</p>
    </div>
    {!loaded && !error && <p role="status">Cargando configuración…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {migrationNotice && <p role="status" className="text-sm text-amber-800">{migrationNotice}</p>}
    {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
    <form onSubmit={event => { event.preventDefault(); void submit('config'); }}>
      <fieldset disabled={!loaded || busy} className="space-y-4 disabled:opacity-60">
        <label className="flex items-center gap-2 font-semibold text-sm"><input type="checkbox" checked={config.enabled} onChange={event => change({ enabled: event.target.checked })} />Activar envío automático de importantes</label>
        <label className="block text-sm space-y-1"><span>Destinatarios (separados por coma)</span><input className={inputClass} value={recipients} onChange={event => { setRecipients(event.target.value); setPreview(null); setNotice(''); }} placeholder="nombre@ejemplo.cl" /></label>
        <label className="block text-sm max-w-xs space-y-1"><span>Hora de envío (Santiago)</span><input type="time" className={inputClass} value={config.sendTime} onChange={event => change({ sendTime: event.target.value })} /></label>
        <p className="text-sm font-medium text-blue-800">Programación permanente de lunes a viernes. Los avisos de fin de semana se adelantan al viernes.</p>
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
