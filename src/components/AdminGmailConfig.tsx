import { getSantiagoDateStr, importantReminderDates, importantReminderLabel, nextImportantDispatchDate, selectDispatchReservations } from '../utils/activityDispatchSelection';
import React, { useState, useEffect, useMemo } from 'react';
import { canManageMasterConfig } from '../services/authService';
import { ImportantReservationsEmailConfig } from './ImportantReservationsEmailConfig';
import {
  Mail,
  Send,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ShieldCheck,
  Users,
  Sparkles,
  Plus,
  X,
  Filter,
  Check,
  Building2,
  BookmarkCheck,
  Tag
} from 'lucide-react';
import {
  DEFAULT_GMAIL_SENDER,
  DEFAULT_GMAIL_DISPATCH_CONFIG,
  connectGoogleGmailAccount,
  isGmailConnected,
  isPersistentGmailConnection,
  disconnectGoogleGmail,
  subscribeGmailAuthState,
  loadGmailDispatchConfig,
  saveGmailDispatchConfig,
  GmailDispatchConfig,
  ScheduledDispatchConfig,
  normalizeWeekendSchedule,
  calculateActivityDatesForDispatchDate,
  EmailDispatchFilterMode
} from '../services/gmailDispatchService';
import { ActivityTypeItem, LoanType, Reservation } from '../types';
import { formatDateDDMMYYYY } from '../utils/dateUtils';

interface AdminGmailConfigProps {
  activityTypes: ActivityTypeItem[];
  loanTypes: LoanType[];
  reservations?: Reservation[];
  onOpenGmailDispatch?: (date?: string) => void;
  currentUser?: any;
}

export const AdminGmailConfig: React.FC<AdminGmailConfigProps> = ({
  activityTypes,
  reservations = [],
  onOpenGmailDispatch,
  currentUser
}) => {
  const [hasToken, setHasToken] = useState(isGmailConnected());
  const [connectionPersistent, setConnectionPersistent] = useState(isPersistentGmailConnection());
  const [isConnecting, setIsConnecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Configuration state
  const [storedConfig, setStoredConfig] = useState<GmailDispatchConfig>({
    senderEmail: DEFAULT_GMAIL_SENDER,
    defaultRecipients: [DEFAULT_GMAIL_SENDER],
    selectedActivityTypes: ['ALL'],
    subjectTemplate: 'Actividades Comunitarias - {FECHAS}',
    customHeaderNote: 'Adjuntamos el detalle consolidado de actividades y uso de espacios programados.',
    includeObservations: true,
    includeResponsibleContact: true
  });

  const [profileId, setProfileId] = useState('default');
  const config: GmailDispatchConfig = profileId === 'default' ? storedConfig : storedConfig.profiles?.find(profile => profile.id === profileId) || storedConfig;
  const setConfig = (change: React.SetStateAction<GmailDispatchConfig>) => {
    setStoredConfig(previous => {
      const current = profileId === 'default' ? previous : previous.profiles?.find(profile => profile.id === profileId) || previous;
      const next = typeof change === 'function' ? change(current) : change;
      return profileId === 'default' ? next : { ...previous, profiles: previous.profiles?.map(profile => profile.id === profileId ? { ...next, id: profile.id, name: next.name || profile.name } : profile) };
    });
    setSaveSuccessToast(false);
  };
  const addProfile = (important = false) => {
    const id = crypto.randomUUID();
    setStoredConfig(previous => ({ ...previous, profiles: [...(previous.profiles || []), {
      ...DEFAULT_GMAIL_DISPATCH_CONFIG, id, name: important ? 'Solo importantes' : 'Nueva configuración',
      dispatchFilterMode: important ? 'solo_importantes' : 'todas',
      schedule: normalizeWeekendSchedule({ enabled: false })
    }] }));
    setProfileId(id);
    setSaveSuccessToast(false);
  };

  const [isSaving, setIsSaving] = useState(false);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveSuccessToast, setSaveSuccessToast] = useState(false);
  const [newRecipientInput, setNewRecipientInput] = useState('');
  const [recipientError, setRecipientError] = useState<string | null>(null);
  // Subscribe to auth state
  useEffect(() => {
    const unsub = subscribeGmailAuthState((_user, token, serverConnected, persistent) => {
      setHasToken(Boolean(token) || Boolean(serverConnected));
      setConnectionPersistent(Boolean(persistent));
    });
    return unsub;
  }, []);

  // Load config on mount
  useEffect(() => {
    let mounted = true;
    loadGmailDispatchConfig().then(saved => {
      if (mounted) {
        setStoredConfig({ ...saved, schedule: normalizeWeekendSchedule(saved.schedule) });
        setConfigLoaded(true);
      }
    }).catch(() => { if (mounted) setSaveError('No se pudo cargar la configuración. Vuelve a abrir esta sección.'); });
    return () => {
      mounted = false;
    };
  }, []);

  const handleConnect = async () => {
    setIsConnecting(true);
    setAuthError(null);
    try {
      await connectGoogleGmailAccount(DEFAULT_GMAIL_SENDER);
    } catch (err: any) {
      setAuthError(err?.message || 'Error al conectar con Google.');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try { await disconnectGoogleGmail(); }
    catch (error) { setAuthError((error as Error).message); }
  };

  const handleAddRecipient = () => {
    setRecipientError(null);
    const val = newRecipientInput.trim().toLowerCase();
    if (!val) return;

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(val)) {
      setRecipientError('Formato de correo inválido.');
      return;
    }

    if (!config.defaultRecipients.includes(val)) {
      setConfig(prev => ({
        ...prev,
        defaultRecipients: [...prev.defaultRecipients, val]
      }));
    }
    setNewRecipientInput('');
  };

  const handleRemoveRecipient = (emailToRemove: string) => {
    setConfig(prev => ({
      ...prev,
      defaultRecipients: prev.defaultRecipients.filter(e => e !== emailToRemove)
    }));
  };

  const handleToggleActivityType = (typeName: string) => {
    setConfig(prev => {
      const current = prev.selectedActivityTypes;
      if (current.includes('ALL')) {
        return {
          ...prev,
          selectedActivityTypes: [typeName]
        };
      }
      if (current.includes(typeName)) {
        const next = current.filter(t => t !== typeName);
        return {
          ...prev,
          selectedActivityTypes: next
        };
      }
      return {
        ...prev,
        selectedActivityTypes: [...current, typeName]
      };
    });
  };

  const currentSchedule = normalizeWeekendSchedule(config.schedule);
  const importantReminders = config.dispatchFilterMode === 'solo_importantes';
  const handleScheduleChange = (field: keyof ScheduledDispatchConfig, value: unknown) => {
    setConfig(previous => ({ ...previous, schedule: normalizeWeekendSchedule({ ...normalizeWeekendSchedule(previous.schedule), [field]: value }) }));
  };
  const nextDispatchDate = useMemo(() => {
    const now = new Date();
    const today = getSantiagoDateStr(now);
    const date = new Date(today + 'T00:00:00Z');
    let offset = importantReminders ? 0 : Math.min(...currentSchedule.diasSemana.map(day => (day - date.getUTCDay() + 7) % 7));
    const lastDate = currentSchedule.ultimaFechaDespacho || (currentSchedule.ultimoEnvio ? getSantiagoDateStr(new Date(currentSchedule.ultimoEnvio)) : undefined);
    const currentTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
    if (offset === 0 && (lastDate === today || currentTime > currentSchedule.horaEnvio)) {
      offset = importantReminders ? 1 : 7;
    }
    date.setUTCDate(date.getUTCDate() + offset);
    const candidate = date.toISOString().slice(0, 10);
    return importantReminders ? nextImportantDispatchDate(candidate) : candidate;
  }, [importantReminders, currentSchedule.diasSemana, currentSchedule.horaEnvio, currentSchedule.ultimaFechaDespacho, currentSchedule.ultimoEnvio]);
  const nextActivityDates = importantReminders
    ? importantReminderDates(nextDispatchDate)
    : calculateActivityDatesForDispatchDate(nextDispatchDate, currentSchedule.alcanceActividades, currentSchedule.diasActividadesEspecificos);
  const previewReservations = importantReminders ? selectDispatchReservations(reservations, {
    dates: nextActivityDates,
    filterMode: 'solo_importantes',
    selectedActivityTypes: config.selectedActivityTypes,
  }) : [];

  const handleSave = async () => {
    if (!configLoaded) return;
    setSaveError('');
    if ([storedConfig, ...(storedConfig.profiles || [])].some(profile => !/^([01]\d|2[0-3]):[0-5]\d$/.test(normalizeWeekendSchedule(profile.schedule).horaEnvio))) {
      setSaveError('Selecciona una hora de envío válida.'); return;
    }
    if ([storedConfig, ...(storedConfig.profiles || [])].some(profile => normalizeWeekendSchedule(profile.schedule).enabled && (!profile.defaultRecipients.length || profile.defaultRecipients.some(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))))) {
      setSaveError('Agrega destinatarios válidos antes de activar el resumen.'); return;
    }
    setIsSaving(true);
    const ok = await saveGmailDispatchConfig({ ...storedConfig, schedule: normalizeWeekendSchedule(storedConfig.schedule) }, currentUser?.email || DEFAULT_GMAIL_SENDER);
    setIsSaving(false);
    if (ok) {
      setSaveSuccessToast(true);
      setTimeout(() => setSaveSuccessToast(false), 3000);
    } else { setSaveError('No se pudo guardar la configuración. Inténtalo nuevamente.'); }
  };

  return (
    <div className="space-y-6">
      {saveError && <p role="alert" className="text-sm text-red-700">{saveError}</p>}
      {!configLoaded && !saveError && <p role="status">Cargando configuración de envíos…</p>}
      {canManageMasterConfig(currentUser) && <ImportantReservationsEmailConfig />}
      <div className="soft-card rounded-2xl border-slate-200 p-4 space-y-3">
        <label className="block text-sm font-semibold text-slate-900">Configuración de envío
          <select aria-label="Configuración de envío" disabled={!configLoaded || isSaving} value={profileId} onChange={event => { setProfileId(event.target.value); setNewRecipientInput(''); setRecipientError(null); }} className="mt-2 min-h-11 block w-full rounded-lg border border-[var(--border-control)] bg-white p-2 text-slate-900">
            <option value="default">{storedConfig.name || 'Configuración principal'}</option>
            {(storedConfig.profiles || []).map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
          </select>
        </label>
        <label className="block text-sm text-slate-800">Nombre de la configuración
          <input aria-label="Nombre de la configuración" value={config.name ?? (profileId === 'default' ? 'Configuración principal' : '')} onChange={event => setConfig(previous => ({ ...previous, name: event.target.value }))} className="mt-1 min-h-11 block w-full rounded-lg border border-[var(--border-control)] bg-white p-2 text-slate-900" />
        </label>
        <div className="flex flex-wrap gap-3 text-sm">
          <button type="button" disabled={!configLoaded || isSaving} onClick={() => addProfile()} className="min-h-11 rounded-lg border border-[var(--border-control)] bg-white hover:bg-slate-50 px-3 font-semibold text-slate-700 disabled:opacity-50 transition motion-reduce:transition-none cursor-pointer">Agregar configuración</button>
          <button type="button" disabled={!configLoaded || isSaving} onClick={() => addProfile(true)} className="min-h-11 rounded-lg border border-[var(--border-control)] bg-white hover:bg-slate-50 px-3 font-semibold text-slate-700 disabled:opacity-50 transition motion-reduce:transition-none cursor-pointer">Agregar configuración de importantes</button>
          {profileId !== 'default' && <button type="button" disabled={isSaving} onClick={() => { setStoredConfig(previous => ({ ...previous, profiles: previous.profiles?.filter(profile => profile.id !== profileId) })); setProfileId('default'); setSaveSuccessToast(false); }} className="min-h-11 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 px-3 font-semibold text-rose-800 disabled:opacity-50 transition motion-reduce:transition-none cursor-pointer">Eliminar configuración</button>}
        </div>
        <p className="text-xs text-slate-600">Cada configuración conserva sus destinatarios, filtros y horario. Guarda los cambios para aplicarlos a todos los perfiles.</p>
      </div>
      {/* Header & Main Dispatch Action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Mail className="w-5 h-5 text-blue-700" />
            Configuración y Despacho de Actividades por Gmail
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Envía el resumen diario o semanal de actividades a los correos que ingreses directamente desde la cuenta oficial{' '}
            <strong className="text-slate-800 font-mono">{DEFAULT_GMAIL_SENDER}</strong>.
          </p>
        </div>

        {onOpenGmailDispatch && (
          <button
            type="button"
            id="admin-btn-open-gmail-dispatch"
            onClick={() => onOpenGmailDispatch()}
            className="min-h-11 flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold shadow-md shadow-blue-700/20 transition motion-reduce:transition-none active:scale-95 motion-reduce:active:scale-100 cursor-pointer self-start sm:self-auto"
          >
            <Send className="w-4 h-4" />
            <span>Abrir Asistente de Envío</span>
          </button>
        )}
      </div>

      {/* Account Connection Status Card */}
      <div className="soft-card rounded-2xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start space-x-3.5">
          <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-700 shrink-0">
            <Mail className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="text-sm font-bold text-slate-900">Cuenta Emisora Oficial</h3>
              <span className="text-[10px] font-bold bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full">
                Google Workspace OAuth
              </span>
            </div>
            <p className="text-xs font-mono font-bold text-slate-800 mt-0.5">{DEFAULT_GMAIL_SENDER}</p>
            <div className="flex items-center space-x-2 mt-1.5">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  hasToken ? 'bg-emerald-500 ring-4 ring-emerald-100' : 'bg-amber-500 ring-4 ring-amber-100'
                }`}
              />
              <span className="text-xs text-slate-600">
                {hasToken ? (
                  <strong className="text-emerald-800">{connectionPersistent ? 'Conectado con renovación automática' : 'Conectado; sesión temporal recuperable al recargar'}</strong>
                ) : (
                  <span className="text-amber-800">Requiere conectar con Google para emitir correos</span>
                )}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center space-x-2 shrink-0">
          {!hasToken ? (
            <button
              type="button"
              id="admin-btn-connect-google"
              onClick={handleConnect}
              disabled={isConnecting}
              className="min-h-11 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-[var(--border-control)] text-slate-800 text-xs font-bold shadow-2xs transition motion-reduce:transition-none flex items-center space-x-2 cursor-pointer disabled:opacity-50"
            >
              {isConnecting ? (
                <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none text-blue-700" />
              ) : (
                <svg className="w-4 h-4" viewBox="0 0 48 48">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
              )}
              <span>Conectar con Google</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleDisconnect}
              className="min-h-11 px-3 py-2 rounded-xl border border-[var(--border-control)] bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer"
            >
              Cerrar Sesión Google
            </button>
          )}
        </div>
      </div>

      {authError && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center space-x-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
          <span>{authError}</span>
        </div>
      )}

      <section aria-labelledby="weekend-email-title" className="soft-card border-blue-200 rounded-2xl p-6">
        <div className={importantReminders ? 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(300px,1fr)]' : 'space-y-4'}>
        <div className="space-y-4">
        <h3 id="weekend-email-title" className="font-bold text-slate-900">{importantReminders ? 'Avisos de actividades importantes' : 'Resumen del fin de semana'}</h3>
        <p className="text-sm text-slate-600">{importantReminders ? 'Envía avisos 3 días y 1 día antes, de lunes a viernes durante todo el año. Si un aviso cae en fin de semana, se adelanta al viernes anterior. Los avisos que coinciden se agrupan.' : 'Elige los días y el horario. De forma predeterminada, se envía los viernes con las actividades del sábado y domingo.'}</p>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input id="admin-schedule-enabled-toggle" type="checkbox" checked={currentSchedule.enabled} onChange={event => handleScheduleChange('enabled', event.target.checked)} />
          Activar envío automático
        </label>
        <label className="block text-sm max-w-xs space-y-1"><span>Hora de envío (Santiago)</span>
          <input id="admin-schedule-time" type="time" required value={currentSchedule.horaEnvio} onChange={event => { if (event.target.value) handleScheduleChange('horaEnvio', event.target.value); }} className="min-h-11 block w-full rounded-lg border border-[var(--border-control)] bg-white px-3 py-2 text-slate-900" />
        </label>
        {!importantReminders && <fieldset className="space-y-2"><legend className="text-sm font-semibold">Días de envío</legend><div className="flex flex-wrap gap-2">{[['Lun',1],['Mar',2],['Mié',3],['Jue',4],['Vie',5],['Sáb',6],['Dom',0]].map(([label, day]) => <label key={day} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-control)] bg-white px-3 py-2 text-sm"><input type="checkbox" checked={currentSchedule.diasSemana.includes(Number(day))} onChange={event => handleScheduleChange('diasSemana', event.target.checked ? [...currentSchedule.diasSemana, Number(day)] : currentSchedule.diasSemana.filter(value => value !== Number(day)))} />{label}</label>)}</div></fieldset>}
        <p className="text-sm text-slate-600">{currentSchedule.enabled ? 'Próximo envío previsto' : 'Al activar, próximo envío previsto'}: <strong>{formatDateDDMMYYYY(nextDispatchDate)}</strong> a las {currentSchedule.horaEnvio}. Actividades del <strong>{nextActivityDates.map(formatDateDDMMYYYY).join(', ')}</strong>.</p>
        <div className="flex flex-wrap items-center gap-3">
          <button id="admin-btn-save-schedule" type="button" disabled={isSaving || !configLoaded} onClick={handleSave} className="min-h-11 rounded-xl bg-blue-700 hover:bg-blue-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 transition motion-reduce:transition-none cursor-pointer">{isSaving ? 'Guardando…' : 'Guardar programación'}</button>
          {onOpenGmailDispatch && <button type="button" onClick={() => onOpenGmailDispatch(nextActivityDates[0])} className="min-h-11 rounded-xl border border-[var(--border-control)] bg-white hover:bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-700 transition motion-reduce:transition-none cursor-pointer">Asistente de envío manual</button>}
          {saveSuccessToast && <p role="status" className="text-sm text-emerald-800">Programación guardada.</p>}
        </div>
        </div>
        {importantReminders && <aside aria-label="Vista previa de la configuración de importantes" className="rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-bold text-slate-900">Vista previa del envío</h4><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${currentSchedule.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}`}>{currentSchedule.enabled ? 'Activo' : 'Pausado'}</span></div>
          <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <div className="bg-slate-800 p-4 text-white"><p className="text-xs font-semibold tracking-wide text-blue-200">CENTRO COMUNITARIO DIAGUITAS</p><p className="mt-1 font-bold">Actividades importantes</p><p className="text-xs text-slate-200">Avisos para coordinación · {formatDateDDMMYYYY(nextDispatchDate)}</p></div>
            <div className="p-4 space-y-3 text-sm">
              {nextActivityDates.map((date, index) => <div key={date} className={index ? 'border-t border-slate-100 pt-3' : ''}><span className="rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800">{importantReminderLabel(date, nextDispatchDate).toUpperCase()}</span><p className="mt-2 font-medium">{formatDateDDMMYYYY(date)}</p>{previewReservations.filter(reservation => reservation.fecha === date).map(reservation => <div key={reservation.id} className="mt-2 rounded-lg border border-slate-200 p-3"><strong>{reservation.tipoActividad}</strong><p>{reservation.horaInicio}–{reservation.horaFin} · {reservation.espacio}</p><p>Responsable: {reservation.responsable}</p>{reservation.descripcion && <p>{reservation.descripcion}</p>}</div>)}{!previewReservations.some(reservation => reservation.fecha === date) && <p className="text-xs text-slate-600">Sin actividades seleccionadas.</p>}</div>)}
              <p className="border-t border-slate-100 pt-3 text-xs text-slate-600">Se adjuntará una planilla PDF por fecha con actividades.</p>
            </div>
          </div>
          <div className="space-y-1 text-sm"><p><strong>Destinatarios:</strong> {config.defaultRecipients.length ? config.defaultRecipients.join(', ') : 'Agrega al menos un correo'}</p><p><strong>Hora:</strong> {currentSchedule.horaEnvio} (Santiago)</p><p><strong>Tipos:</strong> {config.selectedActivityTypes.includes('ALL') ? 'Todos los tipos importantes' : config.selectedActivityTypes.length ? config.selectedActivityTypes.join(', ') : 'Ningún tipo seleccionado'}</p></div>
          <p className="text-xs text-slate-600">Vista con las actividades actuales. El envío volverá a consultar las reservas al ejecutarse.</p>
        </aside>}
        </div>
      </section>

      {/* Main Settings Card */}
      <div className="soft-card rounded-2xl p-6 space-y-6">
        <h3 className="text-sm font-bold text-slate-900 border-b border-slate-100 pb-3">
          Preferencias Predeterminadas de Envío
        </h3>

        {/* 1. Destinatarios predeterminados */}
        <div className="space-y-3">
          <label className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center space-x-1.5">
            <Users className="w-4 h-4 text-blue-700" />
            <span>Destinatarios Frecuentes / Predeterminados ({config.defaultRecipients.length})</span>
          </label>
          <p className="text-xs text-slate-600">
            Los correos que ingreses aquí aparecerán automáticamente en el asistente de despacho.
          </p>

          <div className="flex items-center space-x-2">
            <input
              type="email"
              placeholder="Ingresa un correo electrónico (ej: usuario@gmail.com)..."
              value={newRecipientInput}
              onChange={e => setNewRecipientInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddRecipient();
                }
              }}
              className="min-h-11 max-w-md flex-1 px-3 py-2 bg-white border border-[var(--border-control)] rounded-xl text-xs font-medium text-slate-800 placeholder-slate-500 shadow-2xs focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
            />
            <button
              type="button"
              onClick={handleAddRecipient}
              className="min-h-11 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold shadow-2xs transition motion-reduce:transition-none cursor-pointer flex items-center space-x-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Añadir</span>
            </button>
          </div>

          {recipientError && (
            <p className="text-xs text-red-700 font-medium">{recipientError}</p>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            {config.defaultRecipients.map(email => (
              <span
                key={email}
                className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-xl bg-slate-50 border border-slate-200 text-xs font-medium text-slate-800 shadow-2xs"
              >
                <Mail className="w-3 h-3 text-slate-600" />
                <span>{email}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveRecipient(email)}
                  className="text-slate-600 hover:text-red-700 transition motion-reduce:transition-none cursor-pointer ml-1"
                  title="Eliminar de destinatarios predeterminados"
                  aria-label={`Eliminar ${email} de destinatarios predeterminados`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            ))}
          </div>
        </div>

        {/* 2. Filtro de Despacho por Correo: Préstamos o Actividades Seleccionadas */}
        <div className="space-y-4 pt-2 border-t border-slate-100">
          <div>
            <div className="flex items-center space-x-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center space-x-1.5">
                <Tag className="w-4 h-4 text-blue-700" />
                <span>2. Filtro de Despacho por Correo (¿Qué reservas se envían?)</span>
              </label>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-800">
                Regla de Despacho
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Configura el alcance del correo: el despacho puede restringirse <strong>únicamente a préstamos</strong> o a los tipos de actividades que selecciones específicamente.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { id: 'solo_importantes' as EmailDispatchFilterMode, title: 'Solo importantes', badge: 'Importantes', badgeColor: 'bg-amber-100 text-amber-800 border-amber-200', icon: BookmarkCheck, desc: 'Incluye únicamente reservas marcadas como importantes, tanto en el correo como en los PDF.' },
              {
                id: 'solo_prestamos' as EmailDispatchFilterMode,
                title: 'Solo Préstamos',
                badge: 'Recomendado',
                badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-200',
                icon: Building2,
                desc: 'Envía única y exclusivamente reservas que correspondan a préstamos (CAM, Iglesias, Clubes, Mobiliario o con tipo de préstamo asignado).'
              },
              {
                id: 'prestamos_y_seleccionadas' as EmailDispatchFilterMode,
                title: 'Préstamos o Actividades Seleccionadas',
                badge: 'Flexible',
                badgeColor: 'bg-blue-100 text-blue-800 border-blue-200',
                icon: BookmarkCheck,
                desc: 'Envía todos los préstamos más los tipos de actividad adicionales que marques en la lista inferior.'
              },
              {
                id: 'actividades_seleccionadas' as EmailDispatchFilterMode,
                title: 'Solo Actividades Seleccionadas',
                badge: 'Estricto',
                badgeColor: 'bg-amber-100 text-amber-800 border-amber-200',
                icon: Filter,
                desc: 'Envía exclusivamente los tipos de actividades que tengas expresamente seleccionados abajo.'
              },
              {
                id: 'todas' as EmailDispatchFilterMode,
                title: 'Todas las Actividades',
                badge: 'Sin filtro',
                badgeColor: 'bg-slate-100 text-slate-700 border-slate-200',
                icon: CheckCircle2,
                desc: 'Incluye todas las actividades programadas para la fecha sin ningún filtro de categoría.'
              }
            ].map(item => {
              const Icon = item.icon;
              const isSelected = (config.dispatchFilterMode || 'todas') === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setConfig(prev => ({ ...prev, dispatchFilterMode: item.id }))}
                  className={`p-3.5 rounded-2xl border text-left transition motion-reduce:transition-none cursor-pointer flex flex-col justify-between ${
                    isSelected
                      ? 'bg-blue-700 border-blue-700 text-white shadow-md shadow-blue-700/10 ring-2 ring-blue-700/30'
                      : 'bg-white border-[var(--border-control)] text-slate-700 hover:bg-slate-50 hover:border-slate-500'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-2">
                      <div className={`p-1.5 rounded-xl ${isSelected ? 'bg-white/20 text-white' : 'bg-blue-50 text-blue-700'}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                        isSelected ? 'bg-white/20 text-white border-white/30' : item.badgeColor
                      }`}>
                        {item.badge}
                      </span>
                    </div>
                    <div className="font-bold text-xs leading-snug mb-1">{item.title}</div>
                    <p className={`text-[11px] leading-relaxed ${isSelected ? 'text-blue-100' : 'text-slate-600'}`}>
                      {item.desc}
                    </p>
                  </div>
                  {isSelected && (
                    <div className="mt-2.5 pt-2 border-t border-white/20 flex items-center space-x-1 text-[11px] font-semibold text-blue-100">
                      <Check className="w-3.5 h-3.5 text-white" />
                      <span>Modo Activo</span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* Callout explicativo cuando está en modo Solo Préstamos */}
          {(config.dispatchFilterMode || 'todas') === 'solo_prestamos' && (
            <div className="p-3.5 bg-emerald-50/80 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-start space-x-2.5">
              <Building2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <span className="font-bold">Regla activa: El correo está restringido estrictamente a Préstamos</span>
                <p className="text-[11px] text-emerald-800 leading-relaxed">
                  Tanto el despacho automático en segundo plano como las planillas PDF adjuntas procesarán únicamente reservas catalogadas como préstamos de espacios, salas o equipamiento (ej. CAM Adulto Mayor, Iglesias, Clubes, organizaciones comunitarias).
                </p>
              </div>
            </div>
          )}

          {/* Selector de tipos de actividad (visible o editable según modo) */}
          {(config.dispatchFilterMode === 'prestamos_y_seleccionadas' || config.dispatchFilterMode === 'actividades_seleccionadas') && (
            <div className="p-4 bg-slate-50 border border-blue-200 rounded-xl space-y-3 animate-in fade-in motion-reduce:animate-none">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-800 flex items-center space-x-1.5">
                  <Filter className="w-4 h-4 text-blue-700" />
                  <span>
                    {config.dispatchFilterMode === 'prestamos_y_seleccionadas'
                      ? 'Actividades Adicionales Seleccionadas (además de Préstamos)'
                      : 'Actividades Seleccionadas a Incluir'}
                  </span>
                </label>
                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => setConfig(prev => ({ ...prev, selectedActivityTypes: activityTypes.map(a => a.name) }))}
                    className="text-xs text-blue-700 hover:text-blue-800 font-semibold cursor-pointer underline"
                  >
                    Seleccionar Todas
                  </button>
                  <span className="text-slate-400" aria-hidden="true">|</span>
                  <button
                    type="button"
                    onClick={() => setConfig(prev => ({ ...prev, selectedActivityTypes: [] }))}
                    className="text-xs text-slate-600 hover:text-slate-800 font-semibold cursor-pointer"
                  >
                    Limpiar
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                {activityTypes.map(act => {
                  const isSelected = Array.isArray(config.selectedActivityTypes) &&
                    (config.selectedActivityTypes.includes('ALL') || config.selectedActivityTypes.includes(act.name));

                  return (
                    <button
                      key={act.id}
                      type="button"
                      onClick={() => handleToggleActivityType(act.name)}
                      className={`min-h-11 flex items-center justify-between p-2.5 rounded-xl border text-xs font-semibold transition motion-reduce:transition-none cursor-pointer text-left truncate ${
                        isSelected
                          ? 'bg-blue-50 border-blue-400 text-blue-800 shadow-2xs'
                          : 'bg-white border-[var(--border-control)] text-slate-700 hover:bg-slate-50'
                      }`}
                      title={act.name}
                    >
                      <span className="truncate">{act.name}</span>
                      {isSelected && <CheckCircle2 className="w-4 h-4 text-blue-700 shrink-0 ml-1" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* 3. Plantilla de Asunto y Nota */}
        <div className="space-y-4 pt-2 border-t border-slate-100">
          <label className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center space-x-1.5">
            <Sparkles className="w-4 h-4 text-blue-700" />
            <span>Plantilla de Mensaje</span>
          </label>

          <div>
            <label className="text-xs font-medium text-slate-700 mb-1 block">Plantilla de Asunto:</label>
            <input
              type="text"
              value={config.subjectTemplate}
              onChange={e => setConfig(prev => ({ ...prev, subjectTemplate: e.target.value }))}
              placeholder="Actividades Comunitarias - {FECHAS}"
              className="min-h-11 max-w-md w-full px-3 py-2 bg-white border border-[var(--border-control)] rounded-xl text-xs font-semibold text-slate-800 placeholder-slate-500 shadow-2xs focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
            />
            <p className="text-[11px] text-slate-600 mt-1">Usa &#123;FECHAS&#125; para insertar automáticamente el rango o día seleccionado.</p>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-700 mb-1 block">Nota introductoria por defecto:</label>
            <textarea
              value={config.customHeaderNote || ''}
              onChange={e => setConfig(prev => ({ ...prev, customHeaderNote: e.target.value }))}
              rows={2}
              placeholder="Mensaje introductorio o saludo..."
              className="max-w-xl w-full px-3 py-2 bg-white border border-[var(--border-control)] rounded-xl text-xs text-slate-800 placeholder-slate-500 shadow-2xs focus:ring-2 focus:ring-blue-600 focus:outline-hidden resize-none"
            />
          </div>

          <div className="flex flex-wrap gap-4 text-xs">
            <label className="flex items-center space-x-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.includeResponsibleContact}
                onChange={e => setConfig(prev => ({ ...prev, includeResponsibleContact: e.target.checked }))}
                className="rounded border-[var(--border-control)] text-blue-700 focus:ring-blue-600 w-4 h-4"
              />
              <span className="font-medium text-slate-700">Incluir contacto del responsable (teléfono / email)</span>
            </label>

            <label className="flex items-center space-x-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.includeObservations}
                onChange={e => setConfig(prev => ({ ...prev, includeObservations: e.target.checked }))}
                className="rounded border-[var(--border-control)] text-blue-700 focus:ring-blue-600 w-4 h-4"
              />
              <span className="font-medium text-slate-700">Incluir observaciones de las actividades</span>
            </label>
          </div>
        </div>

        {/* Save Bar */}
        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <button
              type="button"
              id="admin-btn-save-gmail-config"
              onClick={handleSave}
              disabled={isSaving || !configLoaded}
              className="min-h-11 px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold shadow-xs transition motion-reduce:transition-none cursor-pointer flex items-center space-x-2 disabled:opacity-50"
            >
              {isSaving ? (
                <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
              <span>Guardar configuración de correo</span>
            </button>

            {saveSuccessToast && (
              <span className="text-xs font-semibold text-emerald-800 flex items-center space-x-1 animate-in fade-in motion-reduce:animate-none">
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                <span>¡Preferencias guardadas exitosamente!</span>
              </span>
            )}
          </div>

          <div className="text-[11px] text-slate-600">
            Última actualización: {config.updatedAt ? new Date(config.updatedAt).toLocaleString('es-CL') : 'Predeterminado'}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminGmailConfig;
