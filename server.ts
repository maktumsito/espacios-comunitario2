import { SpaceRatingInputSchema } from './src/schemas/spaceRatingSchema';
import { EmailRequestSchema } from './src/schemas/emailRequestSchema';
import { normalizeWeekendSchedule, isWeekendDispatchDue } from './src/utils/weekendDispatch';
import { registerPublicFiles } from './server/publicFiles';
import { registerBackupApi } from './server/backupApi';
import { registerBackupMaintenanceApi } from './server/backupMaintenanceApi';
import { registerRequestAiApi } from './server/requestAiApi';
import { APP_BUILD_INFO } from './src/buildInfo';
import { claimDelivery, finishDelivery } from './server/deliveryLease';
import { dispatchProfileCycle, recordProfileDelivery, buildDispatchProfileEmail } from './server/dispatchProfiles';
import { registerReservationApi } from './server/reservationApi';
import { getServerDatabase, isEmulatorDatabaseEnabled, isServerDatabaseEnabled, serverAuth } from './server/database';
import { registerDataApi, manager } from './server/dataApi';
import { formatSantiagoCutoff, isPurgeableScheduleSlot, guardedSlotCleanup } from './server/scheduleSlotCleanup';
import { fetchDispatchReservations, fetchOldSlotPage } from './server/firestoreQueries';
import { buildConfirmedRating, reservationEndDate } from './server/ratingValidation';
import { AppSessions, requireReservationWriter } from './server/appSession';
import { LiveAccountStore, accountDocId } from './server/liveAccountStore';
import { migrateAccountPassword } from './server/accountPasswordMigration';
import { SharedServerDocument } from './server/sharedDocument';
import { GmailConnection } from './server/gmailConnection';
import { googleEmergencyConfig, registerGoogleEmergencyLogin } from './server/googleEmergencyLogin';
import { registerScheduledCheck, profileRetryGate, singleFlight, checkIndependentDispatches } from './server/scheduledDispatch';
import { createImportantEmailService, registerImportantEmailRoutes, IMPORTANT_EMAIL_CONFIG_DOC, IMPORTANT_EMAIL_STATE_DOC } from './server/importantReservationsEmail';
import { dispatchCakeNotices } from './server/reservationCakes';
import { selectDispatchReservations, importantReminderDates } from './src/utils/activityDispatchSelection';
import { sanitizeAttachmentFilename } from './src/utils/attachmentSecurity';
import { SecurityAuditLogger, extractClientIp } from './server/securityAudit';
import { requireAuthHeaderBeforeLargeBody, requireSameOriginForBrowserWrites, securityHeadersMiddleware } from './server/securityHeaders';
import { SlidingWindowRateLimiter } from './server/rateLimiter';
import firebaseAppletConfig from './firebase-applet-config.json';
import { reservationPermission } from './src/utils/userPermissions';
import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import dotenv from 'dotenv';
import nodemailer from 'nodemailer';
import {
  collection,
  doc,
  getDocFromServer,
  query,
  setDoc,
  where,
  runTransaction,
  Firestore
} from './src/firebase/gateway';

import type { UserAccount } from './src/services/authService';
import {
  generateDailySchedulePdf,
  getDailySchedulePdfFilename,
  docToBase64
} from './src/utils/dailySchedulePdf';
import { buildRfc2822Email, calculateActivityDatesForDispatchDate } from './src/services/gmailDispatchService';
import { formatDateDDMMYYYY } from './src/utils/dateUtils';

// Load environment variables
if (process.env.VITE_LOCAL_TEST_MODE !== 'true') dotenv.config();
const localTestMode = process.env.VITE_LOCAL_TEST_MODE === 'true';

// The container routes ingress through nginx on port 8080 to localhost:3000.
// The container startup probe also probes port 3000. Therefore, the server must listen on 3000.
const PORT = 3000;
const TIMEZONE = 'America/Santiago';
const DEFAULT_ADMIN_EMAIL = (process.env.BOOTSTRAP_ADMIN_EMAIL || 'cristianshute@gmail.com').trim().toLowerCase();
const DEFAULT_SENDER_EMAIL = (process.env.GMAIL_SENDER_EMAIL || process.env.SMTP_USER || process.env.GMAIL_USER || DEFAULT_ADMIN_EMAIL).trim();



let serverDbEnabled = isServerDatabaseEnabled();
let emergencyGoogle = serverDbEnabled ? googleEmergencyConfig() : null;

function getServerDb(): Firestore | null {
  if (!serverDbEnabled) return null;
  try { return getServerDatabase() as unknown as Firestore; }
  catch { return null; }
}

const securityAudit = new SecurityAuditLogger(
  (() => {
    if (!serverDbEnabled) return null;
    try { return getServerDatabase(); }
    catch { return null; }
  })()
);

const gmailConnection = new GmailConnection({
  clientId: process.env.GMAIL_OAUTH_CLIENT_ID,
  clientSecret: process.env.GMAIL_OAUTH_CLIENT_SECRET,
  redirectUri: process.env.GMAIL_OAUTH_REDIRECT_URI || (process.env.APP_URL?.startsWith('http') ? process.env.APP_URL.replace(/\/$/, '') + '/api/email/gmail/callback' : undefined),
  encryptionSecret: process.env.GMAIL_TOKEN_ENCRYPTION_KEY,
  sender: DEFAULT_SENDER_EMAIL,
  securityAudit,
  store: {
    async read() {
      const db = getServerDb();
      if (!db) throw new Error('Base de datos de credenciales no disponible.');
      const snap = await getDocFromServer(doc(db, 'configuracion_sistema', 'gmail_oauth_credentials'));
      return snap.exists() ? snap.data().encrypted || null : null;
    },
    async write(encrypted) {
      const db = getServerDb();
      if (!db) throw new Error('Base de datos de credenciales no disponible.');
      await setDoc(doc(db, 'configuracion_sistema', 'gmail_oauth_credentials'), { encrypted, updatedAt: new Date().toISOString() });
    }
  }
});

const liveAccountStore = new LiveAccountStore(
  () => (serverDbEnabled ? getServerDb() as any : null),
  {
    fallbackReadAccount: async (username) => {
      const db = getServerDb();
      if (!db) throw new Error('Firestore no disponible.');
      const snapshot = await getDocFromServer(doc(db, 'usuarios_sistema', accountDocId(username)));
      return snapshot.exists() ? snapshot.data() as UserAccount : null;
    },
    fallbackListDirectory: async () => {
      const snapshot = await getServerDatabase().collection('usuarios_sistema')
        .select('username', 'name', 'initials', 'avatarColor').get();
      return snapshot.docs.map(d => d.data() as UserAccount);
    },
  },
);

const appSessions = new AppSessions(
  username => liveAccountStore.readAccount(username),
  process.env.AUTH_SESSION_SECRET || ((process.env.GMAIL_TOKEN_ENCRYPTION_KEY || process.env.GMAIL_OAUTH_CLIENT_SECRET)
  ? crypto.createHash('sha256').update(`app-session:${process.env.GMAIL_TOKEN_ENCRYPTION_KEY || process.env.GMAIL_OAUTH_CLIENT_SECRET}`).digest('hex')
  : undefined),
async token => {
  try { const identity = await serverAuth().verifyIdToken(token);
    return identity.email_verified === true && identity.firebase.sign_in_provider === 'google.com' ? identity.email || null : null;
  } catch { return null; }
},
(account, password) => migrateAccountPassword(getServerDatabase(), account, password),
securityAudit
);

// Intl.DateTimeFormat construction is expensive; reuse these instances across
// healthchecks, ratings and scheduled jobs.
const SANTIAGO_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('es-CL', {
  timeZone: TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  weekday: 'short'
});
const SANTIAGO_WEEKDAY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: TIMEZONE,
  weekday: 'short'
});
const WEEKDAY_TO_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

// Helper to get time in America/Santiago
function getSantiagoTime(): {
  dayOfWeek: number; // 0=Dom, 1=Lun, ..., 6=Sab
  hour: number;
  minute: number;
  dateStr: string;
  timeFormatted: string;
} {
  const now = new Date();
  const parts = SANTIAGO_DATE_TIME_FORMATTER.formatToParts(now);
  const getPart = (t: string) => parts.find((p) => p.type === t)?.value || '';

  const year = getPart('year');
  const month = getPart('month');
  const day = getPart('day');
  const hour = (parseInt(getPart('hour'), 10) || 0) % 24;
  const minute = parseInt(getPart('minute'), 10) || 0;

  const weekdayStr = SANTIAGO_WEEKDAY_FORMATTER.format(now);
  const dayOfWeek = WEEKDAY_TO_INDEX[weekdayStr] ?? now.getDay();
  const dateStr = `${year}-${month}-${day}`;
  const timeFormatted = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  return { dayOfWeek, hour, minute, dateStr, timeFormatted };
}

// Email Transporter / Dispatcher
export interface EmailAttachmentServer {
  filename: string;
  content: string; // base64 string
  contentType?: string;
}

export interface EmailSendOptions {
  to: string | string[];
  subject: string;
  bodyText: string;
  html?: string;
  purpose?: string;
  attachments?: EmailAttachmentServer[];
  gmailAccessToken?: string | null;
  gmailOnly?: boolean;
}

interface EmailSendResult {
  success: boolean;
  mode: 'smtp' | 'gmail_api' | 'logged' | 'unconfigured';
  messageId?: string;
  timestamp: string;
  error?: string;
  attachmentsCount?: number;
  reauthorize?: boolean;
  safeToRetry?: boolean;
}

type SmtpTransport = ReturnType<typeof nodemailer.createTransport>;
let pooledSmtpTransport: { key: string; transport: SmtpTransport } | null = null;

function getPooledSmtpTransport(smtpUser: string, smtpPass: string): SmtpTransport {
  const key = `${smtpUser}:${crypto.createHash('sha256').update(smtpPass).digest('hex').slice(0, 12)}`;
  if (pooledSmtpTransport && pooledSmtpTransport.key === key) {
    return pooledSmtpTransport.transport;
  }
  if (pooledSmtpTransport) {
    try { pooledSmtpTransport.transport.close(); } catch { /* ignore */ }
  }
  const transport = nodemailer.createTransport({
    service: 'gmail',
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    auth: {
      user: smtpUser,
      pass: smtpPass
    }
  });
  pooledSmtpTransport = { key, transport };
  return transport;
}

async function parseJsonSafely(response: Response): Promise<any> {
  const contentType = response.headers.get('content-type') || '';
  const rawText = await response.text();
  if (!rawText) return {};
  if (!contentType.toLowerCase().includes('json')) {
    return { error: { message: `Respuesta inesperada del proveedor (${response.status}).` } };
  }
  try {
    return JSON.parse(rawText);
  } catch {
    return { error: { message: `Respuesta JSON inválida del proveedor (${response.status}).` } };
  }
}

async function sendEmailServer(options: EmailSendOptions): Promise<EmailSendResult> {
  const { to, subject, bodyText, html, purpose = 'general', attachments = [] } = options;
  if (localTestMode) return { success: true, mode: 'logged', messageId: `local-simulated-${crypto.randomUUID()}`, timestamp: new Date().toISOString(), attachmentsCount: attachments.length };
  const recipients = Array.isArray(to) ? to.join(', ') : to;
  const nowIso = new Date().toISOString();

  // Server-side OAuth renews Gmail authorization without an open browser (only when server DB is enabled).
  let gmailSubmitted = false;
  try {
    let accessToken = options.gmailAccessToken || (serverDbEnabled ? await gmailConnection.getAccessToken() : null);
    if (accessToken) {
      const raw = buildRfc2822Email({
        from: DEFAULT_SENDER_EMAIL, to: Array.isArray(to) ? to : [to], subject,
        htmlBody: html || bodyText, textBody: bodyText,
        attachments: attachments.map(attachment => ({ filename: attachment.filename, contentType: attachment.contentType || 'application/pdf', contentBase64: attachment.content }))
      });
      const deliver = (token: string) => {
        gmailSubmitted = true;
        return fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }),
          signal: AbortSignal.timeout(30_000),
        });
      };
      let response = await deliver(accessToken);
      if (response.status === 401 && serverDbEnabled) {
        gmailSubmitted = false;
        accessToken = await gmailConnection.getAccessToken(true);
        if (accessToken) response = await deliver(accessToken);
      }
      if (options.gmailOnly && [401, 403, 429].includes(response.status))
        return { success: false, mode: 'gmail_api', safeToRetry: true, timestamp: nowIso };
      const data = await parseJsonSafely(response);
      if (response.status === 401) return { success: false, mode: 'gmail_api', reauthorize: true, error: 'La autorización de Gmail venció. Vuelve a conectar con Google.', timestamp: nowIso };
      if (!response.ok) throw new Error(data?.error?.message || `Gmail no pudo enviar el correo (HTTP ${response.status}).`);
      await logDispatchToFirestore({ purpose, recipients, subject, mode: 'gmail_api', success: true, messageId: data.id, attachmentsCount: attachments.length, timestamp: nowIso });
      return { success: true, mode: 'gmail_api', messageId: data.id, attachmentsCount: attachments.length, timestamp: nowIso };
    }
  } catch (error) {
    return { success: false, mode: 'gmail_api', safeToRetry: !gmailSubmitted, reauthorize: (error as Error).name === 'GmailAuthorizationExpired', error: (error as Error).message, timestamp: nowIso };
  }
  if (options.gmailOnly) return { success: false, mode: 'unconfigured', safeToRetry: true, timestamp: nowIso };

  // 1. Automatic Gmail SMTP config (pooled transport)
  const smtpUser = process.env.SMTP_USER || process.env.GMAIL_USER || DEFAULT_SENDER_EMAIL;
  const smtpPass = process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || process.env.GMAIL_PASSWORD;
  const isGmail = (process.env.SMTP_HOST === 'smtp.gmail.com') || (!process.env.SMTP_HOST && smtpUser.endsWith('@gmail.com'));
  const smtpFrom = process.env.SMTP_FROM || `Gestión de Espacios Diaguitas <${smtpUser}>`;

  if (smtpPass && smtpUser && isGmail) {
    try {
      const transporter = getPooledSmtpTransport(smtpUser, smtpPass);

      const mailAttachments = attachments.map(att => ({
        filename: att.filename,
        content: Buffer.from(att.content, 'base64'),
        contentType: att.contentType || 'application/pdf'
      }));

      const info = await transporter.sendMail({
        from: smtpFrom,
        to: recipients,
        subject,
        text: bodyText,
        html: html || bodyText.replace(/\n/g, '<br>'),
        attachments: mailAttachments
      });

      console.log(`[Email Server] Mail sent successfully via Gmail SMTP to ${recipients} (ID: ${info.messageId}, Attachments: ${mailAttachments.length})`);
      await logDispatchToFirestore({
        purpose,
        recipients,
        subject,
        mode: 'smtp',
        success: true,
        messageId: info.messageId,
        attachmentsCount: mailAttachments.length,
        timestamp: nowIso
      });

      return {
        success: true,
        mode: 'smtp',
        messageId: info.messageId,
        attachmentsCount: mailAttachments.length,
        timestamp: nowIso
      };
    } catch (err: any) {
      console.error('[Email Server] SMTP error:', err);
      // Fallback to recording the failure
      await logDispatchToFirestore({
        purpose,
        recipients,
        subject,
        mode: 'smtp',
        success: false,
        error: err?.message || String(err),
        timestamp: nowIso
      });
      return {
        success: false,
        mode: 'smtp',
        error: err?.message || String(err),
        timestamp: nowIso
      };
    }
  }

  // Free-only mode: no commercial mail-provider fallback.
  // 3. Unconfigured Mode (No SMTP or Resend credentials available)
  // Transparently informs the client that dispatch could not occur because no mail service is configured.
  console.warn(`[Email Server - Unconfigured] Cannot dispatch email: no SMTP or Resend credentials found.`);
  console.warn(`To: ${recipients}, Subject: ${subject}`);

  await logDispatchToFirestore({
    purpose,
    recipients,
    subject,
    mode: 'unconfigured',
    success: false,
    error: 'Configura Gmail OAuth o SMTP de Gmail para el envío gratuito.',
    timestamp: nowIso
  });

  return {
    success: false,
    mode: 'unconfigured',
    error: 'El correo requiere Gmail OAuth o SMTP de Gmail configurado.',
    timestamp: nowIso
  };
}

// Helper to save email logs to Firestore
async function logDispatchToFirestore(data: Record<string, any>) {
  try {
    const db = getServerDb();
    if (!db) return;

    // Save in configuracion_sistema for consistency with firestore rules
    await setDoc(doc(db, 'configuracion_sistema', 'last_email_dispatch'), {
      data: {
        ...data,
        updatedAt: new Date().toISOString()
      }
    }, { merge: true });
  } catch (e) {
    console.warn('[Server] Could not persist email dispatch log to Firestore:', e);
  }
}

// Helper for transient-resilient Firestore document reads with automatic retry
async function getDocWithRetry(docRef: any, maxRetries = 2, delayMs = 1500) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await getDocFromServer(docRef);
    } catch (err: any) {
      const isTransient = err?.code === 'unavailable' ||
        err?.code === 'deadline-exceeded' ||
        (err?.message && (err.message.includes('temporarily unavailable') || err.message.includes('unavailable')));
      if (isTransient && attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
        continue;
      }
      throw err;
    }
  }
  return await getDocFromServer(docRef);
}

// Background Automated Scheduler for Daily Printable Activities Sheets
const confirmedDispatchDates = new Map<string, string>();
let dispatchConfiguration: SharedServerDocument | undefined;
async function executeDispatchProfile(config: any, profileId: string, force = false): Promise<{
  success: boolean;
  skipped?: boolean;
  message: string;
  activityDates?: string[];
  attachments?: string[];
  recipients?: string[];
  error?: string;
  details?: any;
}> {
  const db = getServerDb();
  if (!db) {
    return { success: false, message: 'Base de datos Firestore no disponible en el servidor.' };
  }

  const santiago = getSantiagoTime();
  if (!force && confirmedDispatchDates.get(profileId) === santiago.dateStr) {
    return { success: false, skipped: true, message: 'El despacho de hoy ya fue confirmado.' };
  }

  try {
    const schedule = normalizeWeekendSchedule(config?.schedule);

    const importantReminders = config?.dispatchFilterMode === 'solo_importantes';
    const reminderDue = schedule.enabled && importantReminderDates(santiago.dateStr).length > 0 && santiago.timeFormatted >= schedule.horaEnvio
      && schedule.ultimaFechaDespacho !== santiago.dateStr;
    if (!force && !(importantReminders ? reminderDue : isWeekendDispatchDue(schedule))) {
      return { success: false, skipped: true, message: 'Despacho desactivado, fuera de los días u hora configurados, o ya enviado hoy.' };
    }

    // 5. Determine activity dates to include based on configured scope
    const alcance = schedule.alcanceActividades || 'fin_de_semana';
    const specificDays = schedule.diasActividadesEspecificos || [6, 0];
    let activityDates = importantReminders
      ? importantReminderDates(santiago.dateStr)
      : calculateActivityDatesForDispatchDate(santiago.dateStr, alcance, specificDays);

    if (activityDates.length === 0) {
      return { success: false, skipped: true, message: 'No hay fechas de actividades calculadas para despachar en este ciclo.' };
    }

    // 6. Fetch reservations from Firestore and filter according to configured dispatchFilterMode
    const allReservations = await fetchDispatchReservations(db, activityDates);
    const filterMode = config?.dispatchFilterMode || 'todas';
    const emailReservations = selectDispatchReservations(allReservations, {
      dates: activityDates,
      referenceDate: santiago.dateStr,
      filterMode,
      selectedActivityTypes: config?.selectedActivityTypes
    });
    activityDates = activityDates.filter(date => emailReservations.some(r => r.fecha === date));
    if (activityDates.length === 0) {
      return { success: false, skipped: true, message: 'No hay actividades seleccionadas de la semana en curso para enviar.' };
    }

    // 7. Generate ONE printable PDF sheet for EACH day to be dispatched
    const attachments: EmailAttachmentServer[] = [];
    for (const dateStr of activityDates) {
      const doc = await generateDailySchedulePdf({
        dateStr,
        reservations: emailReservations,
        onlyOccupiedSpaces: true,
        include3DaysImportant: false,
        generatedBy: filterMode === 'solo_prestamos'
          ? 'Despacho Oficial de Préstamos Diaguitas'
          : 'Despacho Automático Diaguitas'
      });
      const filename = getDailySchedulePdfFilename(dateStr);
      const content = docToBase64(doc);
      attachments.push({
        filename,
        content,
        contentType: 'application/pdf'
      });
    }

    // 8. Build Email Subject & Body
    const recipients: string[] = Array.isArray(config?.defaultRecipients) && config.defaultRecipients.length > 0
      ? config.defaultRecipients
      : [DEFAULT_SENDER_EMAIL];

    const formattedDatesList = activityDates.map(formatDateDDMMYYYY).join(', ');
    const filterDescription = filterMode === 'solo_importantes'
      ? 'Reservas Importantes'
      : filterMode === 'solo_prestamos'
      ? 'Préstamos de Espacios'
      : filterMode === 'prestamos_y_seleccionadas'
      ? 'Préstamos y Actividades Seleccionadas'
      : filterMode === 'actividades_seleccionadas'
      ? 'Actividades Seleccionadas'
      : 'Cartelera de Actividades';

    const message = buildDispatchProfileEmail(
      config || {}, activityDates, emailReservations, attachments.map(attachment => attachment.filename),
      `[Planillas Oficiales - ${filterDescription}] (${formattedDatesList}) - Centro Comunitario Diaguitas`
    );
    const { subject, html: htmlBody, text: textBody } = message;

    const deliveryCycle = dispatchProfileCycle(profileId, santiago.dateStr, force ? Date.now() : undefined);
    const delivery = await claimDelivery(getServerDatabase(), deliveryCycle, Date.now(), true);
    if (!delivery) return { success: false, skipped: true, message: 'El ciclo ya se envió, está en curso o requiere revisión de su resultado. No se repetirá automáticamente.' };
    // 9. Send through the free Gmail transport.
    const result = await sendEmailServer({
      to: recipients,
      subject,
      bodyText: textBody,
      html: htmlBody,
      purpose: 'automated_daily_pdf_dispatch',
      attachments
    });

    try {
      await finishDelivery(getServerDatabase(), delivery, result.success, result.messageId, Boolean(result.safeToRetry));
    } catch {
      console.warn('[Scheduler] Despacho pendiente de reconciliación; no se repetirá automáticamente.');
    }
    if (result.success) {
      // A failed Firestore timestamp write must not resend an already delivered email.
      confirmedDispatchDates.set(profileId, santiago.dateStr);
      const nowIso = new Date().toISOString();
      try {
        const ref = doc(db, 'configuracion_sistema', 'gmail_dispatch_config');
        await runTransaction(db, async transaction => {
          const snap = await transaction.get(ref);
          if (!snap.exists()) return;
          const raw = snap.data();
          const current = raw?.data || raw || {};
          const data = recordProfileDelivery(current, profileId, santiago.dateStr, nowIso);
          transaction.set(ref, { id: 'gmail_dispatch_config', data, updatedAt: nowIso }, { merge: true });
        });
      } catch (dbErr) {
        console.warn('[Server Scheduler] Warning: could not persist ultimoEnvio timestamp to Firestore:', dbErr);
      }

      return {
        success: true,
        message: `Despacho ejecutado exitosamente vía ${result.mode}. Se enviaron ${attachments.length} planillas PDF a ${recipients.join(', ')}.`,
        activityDates,
        attachments: attachments.map(a => a.filename),
        recipients,
        details: result
      };
    } else {
      return {
        success: false,
        message: `Error al enviar correo: ${result.error || 'Error desconocido'}`,
        activityDates,
        attachments: attachments.map(a => a.filename),
        recipients,
        error: result.error,
        details: result
      };
    }
  } catch (err: any) {
    const isPermissionError = err?.code === 'permission-denied' ||
      (err?.message && (err.message.includes('permissions') || err.message.includes('Missing or insufficient')));
    const isTransientUnavailable = err?.code === 'unavailable' ||
      err?.code === 'deadline-exceeded' ||
      err?.code === 'resource-exhausted' ||
      (err?.message && (
        err.message.includes('temporarily unavailable') ||
        err.message.includes('unavailable') ||
        err.message.includes('deadline-exceeded') ||
        err.message.includes('network') ||
        err.message.includes('fetch failed') ||
        err.message.includes('ECONNRESET') ||
        err.message.includes('ETIMEDOUT')
      ));

    if (isPermissionError) {
      console.warn('[Server Scheduler] Firestore rules/permission check: esperando sincronización de permisos o credenciales para despacho programado.');
    } else if (isTransientUnavailable) {
      console.warn('[Server Scheduler] Servicio Firestore temporalmente no disponible (se reintentará automáticamente en el próximo ciclo programado):', err?.message || String(err));
    } else {
      console.error('[Server Scheduler] Error executing scheduled dispatch:', err);
    }
    return {
      success: false,
      message: `Excepción en despacho programado: ${err?.message || String(err)}`,
      error: err?.message || String(err)
    };
  }
}

const retryDispatchProfile = profileRetryGate();
async function executeScheduledDispatchInternal(force = false) {
  const db = getServerDb();
  if (!db) return { success: false, message: 'Base de datos Firestore no disponible en el servidor.' };
  try {
    const ref = doc(db, 'configuracion_sistema', 'gmail_dispatch_config');
    let raw: any;
    if (force) {
      const snap = await getDocWithRetry(ref);
      raw = snap.exists() ? snap.data() : null;
    } else {
      dispatchConfiguration ??= new SharedServerDocument(ref);
      raw = await dispatchConfiguration.read();
    }
    const config = raw?.data || raw;
    const execute = (profile: any, id: string) => force
      ? executeDispatchProfile(profile, id, true)
      : retryDispatchProfile(id, () => executeDispatchProfile(profile, id));
    if (!config?.profiles?.length) return execute(config, 'default');
    return checkIndependentDispatches([
      () => execute(config, 'default'),
      ...config.profiles.map((profile: any) => () => execute(profile, profile.id))
    ]);
  } catch (err: any) {
    console.error('[Server Scheduler] Error loading Gmail dispatch configuration:', err?.message || err);
    return { success: false, message: 'No se pudieron cargar las configuraciones de Gmail.', error: err?.message || String(err) };
  }
}

const checkScheduledDispatch = singleFlight(() => executeScheduledDispatchInternal(false));
export function executeScheduledDispatchServer(force = false) {
  return force ? executeScheduledDispatchInternal(true) : checkScheduledDispatch();
}

let importantConfiguration: SharedServerDocument | undefined;
let importantState: SharedServerDocument | undefined;
const importantEmailService = createImportantEmailService({
  async readConfig() {
    const db = getServerDb();
    if (!db) throw new Error('Firestore no disponible.');
    importantConfiguration ??= new SharedServerDocument(doc(db, 'configuracion_sistema', IMPORTANT_EMAIL_CONFIG_DOC));
    return (await importantConfiguration.read())?.data;
  },
  async writeConfig(config) {
    await getServerDatabase().doc(`configuracion_sistema/${IMPORTANT_EMAIL_CONFIG_DOC}`).set({
      id: IMPORTANT_EMAIL_CONFIG_DOC, data: config, updatedAt: new Date().toISOString()
    });
    importantConfiguration?.close(); importantConfiguration = undefined;
  },
  async readState() {
    const db = getServerDb();
    if (!db) throw new Error('Firestore no disponible.');
    importantState ??= new SharedServerDocument(doc(db, 'configuracion_sistema', IMPORTANT_EMAIL_STATE_DOC));
    return (await importantState.read())?.data || {};
  },
  async writeState(state) {
    await getServerDatabase().doc(`configuracion_sistema/${IMPORTANT_EMAIL_STATE_DOC}`).set({
      id: IMPORTANT_EMAIL_STATE_DOC, data: state, updatedAt: new Date().toISOString()
    });
    importantState?.close(); importantState = undefined;
  },
  async reservations(range) {
    const snapshot = await getServerDatabase().collection('reservas')
      .where('fecha', '>=', range.from).where('fecha', '<=', range.to).get();
    return snapshot.docs.map(document => ({ ...document.data(), id: document.id } as import('./src/types').Reservation));
  },
  async send(message) {
    const db = getServerDatabase();
    const profilesSnapshot = await db.doc('configuracion_sistema/gmail_dispatch_config').get();
    const savedProfiles = profilesSnapshot.data()?.data || profilesSnapshot.data() || {};
    const activeImportantProfiles = [savedProfiles, ...(savedProfiles.profiles || [])]
      .filter((profile: any) => profile.dispatchFilterMode === 'solo_importantes' && profile.schedule?.enabled);
    const profileRecipients = new Set<string>(activeImportantProfiles.flatMap((profile: any) =>
      (profile.defaultRecipients || []).map((email: string) => email.trim().toLowerCase())));
    const remainingRecipients = message.to.filter(email => !profileRecipients.has(email.trim().toLowerCase()));
    if (remainingRecipients.length === 0) return { success: false, skipped: true };
    message = { ...message, to: remainingRecipients };
    const delivery = await claimDelivery(db, `important-reservations-${getSantiagoTime().dateStr}`, Date.now(), true);
    if (!delivery) return { success: false, skipped: true };
    const result = await sendEmailServer(message);
    try { await finishDelivery(db, delivery, result.success, result.messageId, Boolean(result.safeToRetry)); }
    catch { console.warn('[Scheduler] Correo de importantes pendiente de reconciliación.'); }
    return result;
  }
});
const checkAllScheduledDispatches = singleFlight(() => checkIndependentDispatches([
  () => executeScheduledDispatchServer(false), importantEmailService.check
]));

let schedulerInterval: NodeJS.Timeout | null = null;
let cakeDispatchInterval: NodeJS.Timeout | null = null;
let slotCleanupInterval: NodeJS.Timeout | null = null;

// Automatic backend cleanup of historical concurrency slots older than 30 days
export const purgeExpiredSlotsServer = guardedSlotCleanup(executeExpiredSlotsCleanup);
async function executeExpiredSlotsCleanup(daysOld = 30): Promise<{ purgedCount: number; message: string }> {
  const db = getServerDb();
  if (!db) throw new Error('Firestore no disponible en el servidor');

  try {
    const cutoffDateStr = formatSantiagoCutoff(daysOld);

    let purgedCount = 0;
    let cursor: import('firebase/firestore').QueryDocumentSnapshot | undefined;
    for (;;) {
      const page = await fetchOldSlotPage(db, cutoffDateStr, cursor);
      const expiredIds = page.docs.filter(snapshot =>
        isPurgeableScheduleSlot(snapshot.id, snapshot.data(), cutoffDateStr)).map(snapshot => snapshot.id);
      if (expiredIds.length) {
        purgedCount += await runTransaction(db, async tx => {
          const snapshots = await Promise.all(expiredIds.map(id => tx.get(doc(db, 'schedule_slots', id))));
          const eligible = snapshots.filter(snapshot => {
            const exists = typeof snapshot.exists === 'function' ? snapshot.exists() : Boolean(snapshot.exists);
            const data = typeof snapshot.data === 'function' ? snapshot.data() : (snapshot.data as any);
            return exists && data && isPurgeableScheduleSlot(snapshot.id, data, cutoffDateStr);
          });
          eligible.forEach(snapshot => tx.delete(snapshot.ref));
          return eligible.length;
        });
      }
      if (page.size < 400) break;
      cursor = page.docs[page.docs.length - 1];
    }
    return { purgedCount, message: `Se purgaron ${purgedCount} índices vacíos anteriores al ${cutoffDateStr}.` };

  } catch (err: any) {
    console.warn('[Server Cleanup] Error en purga automática de slots:', err);
    throw err;
  }
}

// Background Scheduler: runs check every 60 seconds
function startBackgroundScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
  }

  console.log('[Background Scheduler] Service started. Checking schedule every 60 seconds (America/Santiago)...');

  // Check immediately on startup (after 10 seconds warm-up to ensure Firestore connection is active)
  setTimeout(() => {
    checkAllScheduledDispatches().catch(err => {
      console.warn('[Background Scheduler] Initial check notice:', err?.message || err);
    });
    purgeExpiredSlotsServer(30).catch(err => {
      console.warn('[Background Scheduler] Initial slots cleanup notice:', err?.message || err);
    });
  }, 10000);

  // Periodic check every 60 seconds
  schedulerInterval = setInterval(() => {
    checkAllScheduledDispatches().catch(err => {
      console.warn('[Background Scheduler] Periodic check notice:', err);
    });
  }, 60 * 1000);
  schedulerInterval.unref();

  // Periodic cake outbox drain every 5 minutes (supports both Gmail OAuth and Gmail SMTP)
  cakeDispatchInterval = setInterval(() => {
    dispatchCakeNotices(getServerDatabase(), email => sendEmailServer(email)).catch(err => {
      console.warn('[Background Scheduler] Cake mail dispatch notice:', err);
    });
  }, 5 * 60 * 1000);
  cakeDispatchInterval.unref();

  // Periodic slots cleanup every 24 hours
  slotCleanupInterval = setInterval(() => {
    purgeExpiredSlotsServer(30).catch(err => {
      console.warn('[Background Scheduler] Daily slots cleanup notice:', err);
    });
  }, 24 * 60 * 60 * 1000);
  slotCleanupInterval.unref();
}


// Start Express Application
async function startServer() {
  if (serverDbEnabled && !isEmulatorDatabaseEnabled()) {
    if ((process.env.AUTH_SESSION_SECRET?.trim().length ?? 0) < 32) {
      console.warn('[Server] AUTH_SESSION_SECRET no configurado (<32 caracteres); iniciando en modo Firebase Client SDK.');
      serverDbEnabled = false;
      emergencyGoogle = null;
      securityAudit.disablePersistence();
    } else {
      try {
        await getServerDatabase().collection('usuarios_sistema').select('username').limit(1).get();
      } catch (err: any) {
        console.warn(
          '[Server] Sin permisos IAM del servidor para Firestore (Admin SDK); iniciando automáticamente en modo Firebase Client SDK.',
          err?.message || err,
        );
        serverDbEnabled = false;
        emergencyGoogle = null;
        securityAudit.disablePersistence();
      }
    }
  }
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  const isCompiledBundleCheck = (typeof __filename !== 'undefined' && __filename.includes('server.cjs')) ||
    (typeof __dirname !== 'undefined' && __dirname.includes('dist'));
  const isProdMode = process.env.NODE_ENV === 'production' || isCompiledBundleCheck;
  app.use(securityHeadersMiddleware({ isProduction: isProdMode }));
  app.use(requireSameOriginForBrowserWrites());
  const largeJson = express.json({ limit: '50mb' });
  app.use(['/api/backups', '/api/data/write', '/api/reservations/commit', '/api/email/send'], requireAuthHeaderBeforeLargeBody, largeJson);
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ limit: '2mb', extended: true }));

  // -------------------------------------------------------------
  // API ROUTES (Mounted FIRST before Vite middleware)
  // -------------------------------------------------------------
  app.get('/api/health', (_req, res) => {
    const santiago = getSantiagoTime();
    res.set('Cache-Control', 'no-store').json({
      status: 'ok',
      serverAuthEnabled: serverDbEnabled,
      googleEmergencyRedirect: emergencyGoogle !== null,
      build: APP_BUILD_INFO,
      serverTimeUtc: new Date().toISOString(),
      santiagoTime: `${santiago.dateStr} ${santiago.timeFormatted}`,
      dayOfWeek: santiago.dayOfWeek
    });
  });

  // Bounded sliding-window rate limiter for email dispatch to prevent open relay abuse
  const emailRateLimiter = new SlidingWindowRateLimiter(5000);
  function checkEmailRateLimit(ipOrUser: string): boolean {
    return emailRateLimiter.check(`email:${ipOrUser}`, 10, 60_000).allowed;
  }

  // Short-TTL bounded cache for verified Client-SDK Firestore user profiles (prevents privilege escalation)
  const verifiedClientUserCache = new Map<string, { profile: any | null; expiresAt: number }>();
  const CLIENT_USER_CACHE_TTL_MS = 30_000;

  function decodeFirestoreField(field: any): any {
    if (!field || typeof field !== 'object') return undefined;
    if ('stringValue' in field) return field.stringValue;
    if ('booleanValue' in field) return Boolean(field.booleanValue);
    if ('integerValue' in field) return Number(field.integerValue);
    if ('doubleValue' in field) return Number(field.doubleValue);
    if ('nullValue' in field) return null;
    return undefined;
  }

  async function lookupClientSdkUserProfile(email: string, idToken: string): Promise<any | null> {
    const now = Date.now();
    const cached = verifiedClientUserCache.get(email);
    if (cached && cached.expiresAt > now) {
      return cached.profile;
    }

    const projectId = firebaseAppletConfig.projectId;
    const databaseId = firebaseAppletConfig.firestoreDatabaseId || '(default)';
    const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents:runQuery`;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'usuarios_sistema' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'email' },
                op: 'EQUAL',
                value: { stringValue: email },
              },
            },
            limit: 1,
          },
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) return null;
      const rows = await response.json();
      const docFields = Array.isArray(rows) ? rows.find((r: any) => r?.document?.fields)?.document?.fields : null;
      if (!docFields) {
        if (verifiedClientUserCache.size >= 500) {
          verifiedClientUserCache.delete(verifiedClientUserCache.keys().next().value!);
        }
        verifiedClientUserCache.set(email, { profile: null, expiresAt: now + 15_000 });
        return null;
      }
      const role = String(decodeFirestoreField(docFields.role) || 'Visualizador');
      const isActive = decodeFirestoreField(docFields.estado) !== 'Inactivo';
      if (!isActive) return null;
      const permissionProfile = {
        role,
        canCreateReservations: decodeFirestoreField(docFields.canCreateReservations),
        canEditReservations: decodeFirestoreField(docFields.canEditReservations),
        canDeleteReservations: decodeFirestoreField(docFields.canDeleteReservations),
      };
      const profile = {
        u: String(decodeFirestoreField(docFields.username) || email),
        username: String(decodeFirestoreField(docFields.username) || email),
        email,
        name: String(decodeFirestoreField(docFields.name) || email),
        role,
        isMasterAdmin: Boolean(decodeFirestoreField(docFields.isMasterAdmin)),
        canCreateReservations: reservationPermission(permissionProfile, 'canCreateReservations'),
        canEditReservations: reservationPermission(permissionProfile, 'canEditReservations'),
        canDeleteReservations: reservationPermission(permissionProfile, 'canDeleteReservations'),
      };
      if (verifiedClientUserCache.size >= 500) {
        verifiedClientUserCache.delete(verifiedClientUserCache.keys().next().value!);
      }
      verifiedClientUserCache.set(email, { profile, expiresAt: now + CLIENT_USER_CACHE_TTL_MS });
      return profile;
    } catch {
      return null;
    }
  }

  const requireFirebaseTokenAuth: express.RequestHandler = async (req, res, next) => {
    const header = String(req.headers.authorization || '');
    if (!header.startsWith('Bearer ')) {
      res.status(401).json({ success: false, error: 'Inicia sesión con Google para continuar.' });
      return;
    }
    const token = header.slice(7).trim();
    if (!token) {
      res.status(401).json({ success: false, error: 'Token de sesión inválido.' });
      return;
    }
    try {
      const identity = await serverAuth().verifyIdToken(token);
      if (identity.email_verified !== true || typeof identity.email !== 'string') {
        res.status(403).json({ success: false, error: 'Se requiere una cuenta de Google verificada.' });
        return;
      }
      const email = identity.email.trim().toLowerCase();
      // Every account, including the bootstrap administrator, must exist and be
      // active in usuarios_sistema. Never grant admin privileges from email alone.
      const registeredProfile = await lookupClientSdkUserProfile(email, token);
      if (!registeredProfile) {
        res.status(403).json({ success: false, error: 'Tu cuenta de Google no está autorizada en el sistema.' });
        return;
      }
      req.user = registeredProfile;
      next();
    } catch {
      res.status(401).json({ success: false, error: 'Tu sesión de Google venció. Inicia sesión nuevamente.' });
    }
  };

  let stopDataApi: ReturnType<typeof registerDataApi> | undefined;
  if (serverDbEnabled) {
    const findGoogleUsername = async (verifiedEmail: string) => {
      const email = verifiedEmail.trim().toLowerCase();
      const users = getServerDatabase().collection('usuarios_sistema');
      const [byEmail, byUsername] = await Promise.all([
        users.where('email', '==', email).select('username').limit(2).get(),
        users.doc(encodeURIComponent(email).replace(/\./g, '_')).get(),
      ]);
      const matches = new Map(byEmail.docs.map(doc => [doc.id, doc.get('username')]));
      if (byUsername.exists && (byUsername.get('email') || byUsername.get('username')) === email) {
        matches.set(byUsername.id, byUsername.get('username'));
      }
      const username = matches.values().next().value;
      return matches.size === 1 && typeof username === 'string' ? username : null;
    };
    liveAccountStore.start();
    appSessions.register(app, () => liveAccountStore.listDirectory(), findGoogleUsername);
    if (emergencyGoogle) registerGoogleEmergencyLogin(app, emergencyGoogle, appSessions, findGoogleUsername);
    stopDataApi = registerDataApi(app, getServerDatabase(), appSessions, securityAudit);
    registerReservationApi(app, getServerDatabase(), appSessions, securityAudit);
    registerRequestAiApi(app, appSessions);
    registerBackupApi(app, getServerDatabase(), appSessions, securityAudit, {
      getHotViewDocs: stopDataApi?.getHotViewDocs,
      readConfirmedAccounts: () => liveAccountStore.readAllConfirmedAccounts(),
    });
    registerBackupMaintenanceApi(app, getServerDatabase(), appSessions, () => purgeExpiredSlotsServer.status());
  } else {
    registerRequestAiApi(app, { requireAuth: requireFirebaseTokenAuth } as any);
  }
  const requireAuth = serverDbEnabled ? appSessions.requireAuth : requireFirebaseTokenAuth;
  const requireManagerMiddleware: express.RequestHandler = (req, res, next) => {
    const user = req.user;
    if (!user || !manager(user)) {
      void securityAudit.log({
        eventType: 'ACCESS_DENIED',
        actor: user?.username || 'anonymous',
        actorRole: user?.role,
        target: req.path,
        outcome: 'denied',
        ip: extractClientIp(req),
        correlationId: (req as any).correlationId,
      });
      res.status(403).json({ success: false, error: 'Esta operación requiere un Administrador o Coordinador.' });
      return;
    }
    next();
  };
  if (serverDbEnabled && !localTestMode) gmailConnection.register(app, (req, res, next) => {
    void requireAuth(req, res, () => requireManagerMiddleware(req, res, next));
  }, requireAuth);

  app.post('/api/email/send', requireAuth, requireManagerMiddleware, async (req, res) => {
    try {
      const user = req.user;
      const clientIp = extractClientIp(req);
      const rateLimitKey = `${user?.u || clientIp}`;

      if (!checkEmailRateLimit(rateLimitKey)) {
        return res.status(429).json({
          success: false,
          error: 'Límite de envíos alcanzado. Por favor espere un minuto antes de enviar más correos.'
        });
      }

      const input = EmailRequestSchema.safeParse(req.body);
      if (!input.success) {
        return res.status(400).json({ success: false, error: `Correo inválido. Revisa ${input.error.issues[0]?.path.join('.') || 'los datos del mensaje'}.` });
      }
      const { to, subject, bodyText, html, purpose } = input.data;
      const recipientList = [...new Set((Array.isArray(to) ? to : [to]).map(address => address.toLowerCase()))];

      let attachments: EmailAttachmentServer[] | undefined;
      if (req.body.attachments !== undefined) {
        if (!Array.isArray(req.body.attachments) || req.body.attachments.length > 10) {
          return res.status(400).json({ success: false, error: 'Máximo 10 archivos adjuntos permitidos.' });
        }
        let totalBase64Bytes = 0;
        attachments = [];
        for (const att of req.body.attachments) {
          if (!att || typeof att !== 'object' || typeof att.content !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(att.content)) {
            return res.status(400).json({ success: false, error: 'Adjunto de correo inválido.' });
          }
          totalBase64Bytes += att.content.length;
          if (totalBase64Bytes > 12_000_000) {
            return res.status(413).json({ success: false, error: 'Los adjuntos superan el límite permitido.' });
          }
          const contentType = String(att.contentType || 'application/pdf').trim().toLowerCase();
          if (contentType !== 'application/pdf') {
            return res.status(400).json({ success: false, error: 'Solo se permiten planillas PDF adjuntas.' });
          }
          attachments.push({
            filename: sanitizeAttachmentFilename(att.filename || 'planilla.pdf').slice(0, 150),
            content: att.content.replace(/\s+/g, ''),
            contentType: 'application/pdf',
          });
        }
      }

      const cleanSubject = subject.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 200);
      const result = await sendEmailServer({
        to: recipientList,
        subject: cleanSubject,
        bodyText: bodyText.slice(0, 10000),
        html: html ? html.slice(0, 50000) : undefined,
        purpose: typeof purpose === 'string' ? purpose.slice(0, 80) : 'authenticated_request',
        gmailAccessToken: gmailConnection.sessionAccessToken(req),
        attachments
      });

      void securityAudit.log({
        eventType: 'EMAIL_SENT',
        actor: user?.username || 'unknown',
        actorRole: user?.role,
        target: `${recipientList.length} destinatario(s)`,
        outcome: result.success ? 'success' : 'failure',
        ip: clientIp,
        correlationId: (req as any).correlationId,
        details: { purpose: typeof purpose === 'string' ? purpose.slice(0, 80) : 'authenticated_request', subject: cleanSubject, mode: result.mode },
      });

      if (result.reauthorize) gmailConnection.clearSession(res);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ error: e?.message || 'Error sending email' });
    }
  });

  // Trigger scheduled automated dispatch manually / on-demand (emulator / server DB mode only)
  if (serverDbEnabled) {
    registerImportantEmailRoutes(app, requireAuth, importantEmailService);
    registerScheduledCheck(app, () => process.env.EMAIL_SCHEDULER_SECRET, async () => {
      const [scheduled, cakes] = await Promise.allSettled([
        checkAllScheduledDispatches(),
        dispatchCakeNotices(getServerDatabase(), email => sendEmailServer(email)),
      ]);
      if (cakes.status === 'rejected' || scheduled.status === 'rejected')
        return { success: false, message: 'No se pudo completar la comprobación del correo programado.' };
      return scheduled.value;
    });

    app.post('/api/email/trigger-scheduled', requireAuth, requireManagerMiddleware, async (req, res) => {
      try {
        const force = req.body?.force !== false;
        const result = await executeScheduledDispatchServer(force);
        res.json(result);
      } catch (err: any) {
        res.status(500).json({
          success: false,
          error: err?.message || 'Error al ejecutar despacho programado'
        });
      }
    });

    // -------------------------------------------------------------
    // VALIDATION & RATINGS API (Emulator / server DB mode only)
    // -------------------------------------------------------------
    app.post('/api/ratings/validate-and-save', requireAuth, requireReservationWriter, async (req, res) => {
    try {
      const reservation = req.body?.reservation;
      const input = SpaceRatingInputSchema.safeParse(req.body?.rating);
      if (!input.success) {
        return res.status(400).json({ success: false, error: `Calificación inválida. Revisa ${input.error.issues[0]?.path.join('.') || 'sus datos'}.` });
      }
      const rating = input.data;

      const reservationId = String(rating.reservaId || rating.reservationId || reservation?.id || '').trim();
      if (!/^[\w-]{1,128}$/.test(reservationId)) {
        return res.status(400).json({
          success: false,
          error: 'Identificador de reserva (reservaId) inválido o ausente para emitir una evaluación.'
        });
      }

      const db = getServerDb();
      let dbReservation: any = null;

      // Consultar reserva autoritativa directamente desde Firestore para evitar manipulación del cliente
      if (db) {
        try {
          const snap = await getDocFromServer(doc(db, 'reservas', reservationId));
          if (snap.exists()) {
            dbReservation = snap.data();
          }
        } catch (dbErr) {
          console.warn('[Server] Error fetching authoritative reservation from Firestore:', dbErr);
          return res.status(503).json({ success: false, error: 'No se pudo verificar la reserva oficial. Intenta nuevamente.' });
        }
      }

      // Si no se encontró en la base de datos, fallback o error
      if (!dbReservation) {
        if (localTestMode && reservation && reservation.fecha && reservation.horaFin) {
          dbReservation = reservation;
        } else {
          return res.status(404).json({
            success: false,
            error: `La reserva "${reservationId}" no fue encontrada en los registros autoritativos de Firestore.`
          });
        }
      }

      const reservationStatus = String(dbReservation.estado || 'activa').trim().toLowerCase();
      if (['cancelada', 'rechazada', 'eliminada'].includes(reservationStatus) || dbReservation.eliminada === true) {
        return res.status(409).json({
          success: false,
          error: 'No es posible evaluar una reserva cancelada, rechazada o eliminada.'
        });
      }

      const santiago = getSantiagoTime();
      const eventDate = reservationEndDate(dbReservation);
      const rawEndTime = String(dbReservation.horaFin || '23:59').trim();
      const [endH = '23', endM = '59'] = rawEndTime.split(':');
      const eventEndTime = `${endH.padStart(2, '0')}:${endM.padStart(2, '0')}`;

      // Comparación estricta de tiempo de finalización contra hora de Santiago (Chile)
      const isFuture = (eventDate > santiago.dateStr) || (eventDate === santiago.dateStr && eventEndTime > santiago.timeFormatted);
      if (isFuture) {
        return res.status(400).json({
          success: false,
          code: 'FUTURE_EVENT_BLOCKED',
          error: `Bloqueo de seguridad: No es posible calificar un evento futuro o antes de su hora de término. La actividad oficial concluye a las ${eventEndTime} del ${eventDate} (Hora actual: ${santiago.timeFormatted} del ${santiago.dateStr}).`,
          santiagoTime: `${santiago.dateStr} ${santiago.timeFormatted}`,
          eventEnd: `${eventDate} ${eventEndTime}`
        });
      }

      // Sanitizar payload estricto y garantizar unicidad transaccional por reservationId
      const rawRatingId = String(rating.id || '').trim();
      const requestedRatingId = /^[\w-]{1,128}$/.test(rawRatingId)
        ? rawRatingId
        : `calif_${crypto.randomUUID().slice(0, 12)}`;
      const actorName = String(req.user?.u || 'Administrador').slice(0, 100);
      const nowIso = new Date().toISOString();

      let cleanRating = buildConfirmedRating(rating, { ...dbReservation, id: reservationId },
        requestedRatingId, actorName, nowIso);

      if (db) {
        cleanRating = await runTransaction(db as any, async (tx: any) => {
          // Re-read the reservation inside the transaction so a cancellation or
          // move committed after the preliminary read can never be rated.
          const freshSnap = await tx.get(doc(db, 'reservas', reservationId));
          let freshReservation: any = freshSnap?.exists?.() ? freshSnap.data() : null;
          if (!freshReservation) {
            if (localTestMode && reservation && reservation.fecha && reservation.horaFin) {
              freshReservation = reservation;
            } else {
              throw Object.assign(
                new Error(`La reserva "${reservationId}" no fue encontrada en los registros autoritativos de Firestore.`),
                { status: 404 },
              );
            }
          }
          const freshStatus = String(freshReservation.estado || 'activa').trim().toLowerCase();
          if (['cancelada', 'rechazada', 'eliminada'].includes(freshStatus) || freshReservation.eliminada === true) {
            throw Object.assign(
              new Error('No es posible evaluar una reserva cancelada, rechazada o eliminada.'),
              { status: 409 },
            );
          }
          const freshEventDate = reservationEndDate(freshReservation);
          const freshRawEndTime = String(freshReservation.horaFin || '23:59').trim();
          const [freshEndH = '23', freshEndM = '59'] = freshRawEndTime.split(':');
          const freshEventEndTime = `${freshEndH.padStart(2, '0')}:${freshEndM.padStart(2, '0')}`;
          if (
            freshEventDate > santiago.dateStr ||
            (freshEventDate === santiago.dateStr && freshEventEndTime > santiago.timeFormatted)
          ) {
            throw Object.assign(
              new Error('Bloqueo de seguridad: No es posible calificar un evento futuro o antes de su horario de término.'),
              { status: 400 },
            );
          }
          const existingQuery = query(
            collection(db, 'calificaciones_espacios'),
            where('reservationId', '==', reservationId)
          );
          const existingSnap = await tx.get(existingQuery);
          const canonicalId = !existingSnap.empty ? existingSnap.docs[0].id : requestedRatingId;
          if (existingSnap.empty && rawRatingId && /^[\w-]{1,128}$/.test(rawRatingId)) {
            const targetSnap = await tx.get(doc(db, 'calificaciones_espacios', canonicalId));
            if (targetSnap.exists()) {
              const targetData = targetSnap.data() as any;
              const targetResId = targetData?.reservaId || targetData?.reservationId;
              if (targetResId && targetResId !== reservationId) {
                throw Object.assign(new Error('No puedes sobrescribir una calificación perteneciente a otra reserva.'), { status: 409 });
              }
            }
          }
          const existingCreatedAt = !existingSnap.empty ? existingSnap.docs[0].data()?.createdAt : undefined;
          const canonicalRating = buildConfirmedRating(
            rating,
            { ...freshReservation, id: reservationId },
            canonicalId,
            actorName,
            existingCreatedAt || nowIso
          );
          tx.set(doc(db, 'calificaciones_espacios', canonicalId), canonicalRating, { merge: true });
          return canonicalRating;
        });
      }

      return res.json({
        success: true,
        valid: true,
        message: 'Calificación validada contra reserva oficial y guardada en Firestore.',
        ratingId: cleanRating.id,
        rating: cleanRating
      });
    } catch (e: any) {
      if (e?.status === 409 || e?.status === 400 || e?.status === 404) {
        return res.status(e.status).json({ success: false, error: e.message });
      }
      console.error('[Server] Error validating rating:', e);
      return res.status(500).json({ success: false, error: e?.message || 'Error validando calificación' });
    }
  });

  // -------------------------------------------------------------
  // ADMIN CLEANUP & MAINTENANCE API (Executed safely from backend)
  // -------------------------------------------------------------
  app.post('/api/admin/purge-expired-slots', requireAuth, requireManagerMiddleware, async (req, res) => {
    try {
      const daysOld = Number(req.body?.daysOld) || 30;
      const result = await purgeExpiredSlotsServer(daysOld);
      res.json({ success: true, ...result });
    } catch (err: any) {
      console.error('[Server] Error in purge-expired-slots:', err);
      res.status(500).json({ success: false, error: err?.message || 'Error purgando slots' });
    }
  });
  }

  // -------------------------------------------------------------
  // VITE MIDDLEWARE (Development) or STATIC ASSETS (Production)
  // -------------------------------------------------------------
  const distPath = fs.existsSync(path.join(process.cwd(), 'dist', 'index.html'))
    ? path.join(process.cwd(), 'dist')
    : (typeof __dirname !== 'undefined' && fs.existsSync(path.join(__dirname, 'index.html')))
    ? __dirname
    : (typeof __dirname !== 'undefined' && fs.existsSync(path.join(__dirname, '..', 'dist', 'index.html')))
    ? path.join(__dirname, '..', 'dist')
    : path.join(process.cwd(), 'dist');

  // Service Workers explicit MIME-type + no-cache routing (prefer public/ in dev, dist/ in prod)
  const serveServiceWorker = (filename: string) => (_req: express.Request, res: express.Response) => {
    const candidates = isProdMode
      ? [path.join(distPath, filename), path.join(process.cwd(), 'public', filename)]
      : [path.join(process.cwd(), 'public', filename), path.join(distPath, filename)];
    const swPath = candidates.find(candidate => fs.existsSync(candidate));
    if (swPath) {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
      res.sendFile(swPath);
    } else {
      res.status(404).send('// Service worker not found');
    }
  };
  app.get('/firebase-messaging-sw.js', serveServiceWorker('firebase-messaging-sw.js'));
  app.get('/sw.js', serveServiceWorker('sw.js'));

  if (isProdMode) {
    registerPublicFiles(app, distPath);
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/assets/') || /\.[a-z0-9]{1,8}$/i.test(req.path)) {
        res.status(404).end();
        return;
      }
      const indexPath = path.join(distPath, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Application build not found. Please run npm run build.');
      }
    });
  } else {
    try {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa'
      });
      app.use(vite.middlewares);
    } catch (viteErr) {
      console.error('[Server] Error starting Vite middleware in dev mode:', viteErr);
    }
  }

  const server = app.listen(PORT, localTestMode ? '127.0.0.1' : '0.0.0.0', () => {
    console.log(`[Server] Running on http://0.0.0.0:${PORT} (mode: ${isProdMode ? 'production' : 'development'}, firestore: ${serverDbEnabled ? 'admin-sdk' : 'client-sdk'})`);
    console.log(`[Server] Chile Time: ${getSantiagoTime().dateStr} ${getSantiagoTime().timeFormatted}`);
    if (isEmulatorDatabaseEnabled()) {
      startBackgroundScheduler();
    }
  });

  const shutdown = () => {
    if (schedulerInterval) clearInterval(schedulerInterval);
    if (cakeDispatchInterval) clearInterval(cakeDispatchInterval);
    if (slotCleanupInterval) clearInterval(slotCleanupInterval);
    if (pooledSmtpTransport) {
      try { pooledSmtpTransport.transport.close(); } catch { /* ignore */ }
      pooledSmtpTransport = null;
    }
    stopDataApi?.();
    liveAccountStore.close();
    dispatchConfiguration?.close();
    importantConfiguration?.close();
    importantState?.close();
    server.close(() => process.exit(0));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  server.on('error', (err: any) => {
    console.error(`[Server] Listen error on port ${PORT}:`, err);
  });
}

process.on('unhandledRejection', (reason) => {
  console.warn('[Server] Unhandled Rejection:', reason);
});

startServer().catch((err) => {
  console.error('[Server] Fatal startup error:', err);
  process.exit(1);
});
