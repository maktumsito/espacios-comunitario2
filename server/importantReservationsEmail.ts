import type { Express, RequestHandler } from 'express';
import type { Reservation } from '../src/types';
import { buildImportantReservationsEmail, defaultImportantEmailConfig, importantEmailConfigSchema, importantEmailMigrationNotice, importantEmailDue, resolveImportantEmailRange, type ImportantEmailConfig, type ImportantEmailState } from '../src/utils/importantReservationsEmail';
import { getSantiagoDateStr, nextImportantDispatchDate } from '../src/utils/activityDispatchSelection';
import { singleFlight, type ScheduledDispatchResult } from './scheduledDispatch';

export const IMPORTANT_EMAIL_CONFIG_DOC = 'important_reservations_email_config';
export const IMPORTANT_EMAIL_STATE_DOC = 'important_reservations_email_state';
export interface ImportantEmailDependencies {
  readConfig(): Promise<unknown>;
  writeConfig(config: ImportantEmailConfig): Promise<void>;
  readState(): Promise<ImportantEmailState>;
  writeState(state: ImportantEmailState): Promise<void>;
  reservations(range: { from: string; to: string }): Promise<Reservation[]>;
  send(message: { to: string[]; subject: string; bodyText: string; html: string; purpose: string }): Promise<{ success: boolean; error?: string; skipped?: boolean }>;
  now?: () => Date;
}

export function createImportantEmailService(deps: ImportantEmailDependencies) {
  let confirmedDispatchDate: string | undefined;
  const now = () => deps.now?.() ?? new Date();
  const config = async () => importantEmailConfigSchema.parse((await deps.readConfig()) ?? defaultImportantEmailConfig());
  const check = singleFlight(async (): Promise<ScheduledDispatchResult> => {
    try {
      const saved = await config();
      if (!saved.enabled) return { success: false, skipped: true, message: 'Correo de importantes desactivado.' };
      const currentTime = now();
      if (confirmedDispatchDate === getSantiagoDateStr(currentTime)) return { success: false, skipped: true, message: 'Correo de importantes ya enviado hoy.' };
      if (!importantEmailDue(saved, await deps.readState(), currentTime)) {
        return { success: false, skipped: true, message: 'Correo de importantes fuera de horario o ya enviado hoy.' };
      }
      const today = getSantiagoDateStr(currentTime);
      const message = buildImportantReservationsEmail(saved, await deps.reservations(resolveImportantEmailRange(saved, today)), today);
      if (message.total === 0) return { success: false, skipped: true, message: 'No hay actividades importantes vigentes para recordar.' };
      const sent = await deps.send({ to: saved.recipients, subject: message.subject, bodyText: message.text, html: message.html, purpose: 'automated_important_reservations' });
      if (sent.skipped) return { success: false, skipped: true, message: 'Correo de importantes ya reservado o pendiente de reconciliación.' };
      if (!sent.success) return { success: false, message: 'No se pudo enviar el correo de importantes.', error: sent.error };
      confirmedDispatchDate = today;
      await deps.writeState({ lastDispatchDate: getSantiagoDateStr(currentTime), lastSentAt: now().toISOString() });
      return { success: true, message: `Correo de importantes enviado (${message.total} reservas).` };
    } catch {
      return { success: false, message: 'Error al comprobar o registrar el correo de importantes.' };
    }
  });
  return {
    check,
    async load() {
      const raw = await deps.readConfig();
      return { config: importantEmailConfigSchema.parse(raw ?? defaultImportantEmailConfig()), state: await deps.readState(), migrationNotice: importantEmailMigrationNotice(raw) };
    },
    async save(value: unknown) {
      const parsed = importantEmailConfigSchema.parse(value);
      resolveImportantEmailRange(parsed, getSantiagoDateStr(now()));
      await deps.writeConfig(parsed);
      return { config: parsed };
    },
    async preview(value: unknown) {
      const parsed = importantEmailConfigSchema.parse(value);
      const today = nextImportantDispatchDate(getSantiagoDateStr(now()));
      return buildImportantReservationsEmail(parsed, await deps.reservations(resolveImportantEmailRange(parsed, today)), today);
    }
  };
}

export function registerImportantEmailRoutes(app: Express, authenticate: RequestHandler, service: ReturnType<typeof createImportantEmailService>) {
  const admin: RequestHandler = (req, res, next) => {
    const role = String((req as any).user?.role || '').trim().toLowerCase();
    if (!['administrador', 'coordinador'].includes(role)) {
      res.status(403).json({ error: 'Se requiere permiso de administración o coordinación.' });
      return;
    }
    next();
  };
  const handle = (action: (value: unknown) => Promise<unknown>): RequestHandler => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try { res.json(await action(req.body)); }
    catch (error) {
      if (error instanceof RangeError) {
        res.status(400).json({ error: error.message });
      } else if (error && typeof error === 'object' && 'issues' in error) {
        const issues = (error as { issues: { message: string }[] }).issues;
        res.status(400).json({ error: issues.map(issue => issue.message).join(' ') });
      } else {
        res.status(503).json({ error: 'No se pudo procesar el correo de importantes. Revisa el rango y la conexión con el servidor.' });
      }
    }
  };
  app.get('/api/email/important-reservations/config', authenticate, admin, handle(() => service.load()));
  app.post('/api/email/important-reservations/config', authenticate, admin, handle(value => service.save(value)));
  app.post('/api/email/important-reservations/preview', authenticate, admin, handle(value => service.preview(value)));
}
