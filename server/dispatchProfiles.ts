import type { GmailDispatchConfig } from '../src/services/gmailDispatchService';
import { generateActivitiesEmailContent, type ActivityEmailItem } from '../src/services/gmailDispatchService';
import { formatDateDDMMYYYY } from '../src/utils/dateUtils';
import { escapeHtml } from '../src/utils/attachmentSecurity';

/** Preserve the original cycle key for the primary configuration. */
export function dispatchProfileCycle(profileId: string, date: string, manualAt?: number): string {
  const cycle = manualAt === undefined ? date : `manual-${date}-${manualAt}`;
  return profileId === 'default' ? cycle : `${cycle}-profile-${profileId}`;
}

/** Record delivery without restoring settings that changed while Gmail was sending. */
export function recordProfileDelivery(
  current: GmailDispatchConfig,
  profileId: string,
  date: string,
  sentAt: string,
): GmailDispatchConfig {
  const record = <T extends GmailDispatchConfig>(profile: T): T => ({
    ...profile,
    schedule: {
      ...profile.schedule!,
      ultimoEnvio: sentAt,
      ultimaFechaDespacho: date,
    },
    updatedAt: sentAt,
  });
  return profileId === 'default'
    ? record(current)
    : { ...current, profiles: current.profiles?.map(profile => profile.id === profileId ? record(profile) : profile) };
}

export function buildDispatchProfileEmail(
  config: GmailDispatchConfig,
  dates: string[],
  activities: ActivityEmailItem[],
  attachmentNames: string[],
  defaultSubject: string,
) {
  const content = generateActivitiesEmailContent({
    dates, activities, customNote: config.customHeaderNote,
    includeObservations: config.includeObservations !== false,
    includeResponsibleContact: config.includeResponsibleContact !== false,
  });
  const attachmentsHtml = `<div style="margin:20px 28px;padding:16px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px">
    <h3>Planillas PDF adjuntas para imprimir (${attachmentNames.length})</h3>
    <p>Se adjunta una planilla PDF por cada día con actividades seleccionadas.</p>
    <ul>${attachmentNames.map(name => `<li>${escapeHtml(name)}</li>`).join('')}</ul>
  </div>`;
  return {
    subject: config.subjectTemplate?.trim()
      ? config.subjectTemplate.replaceAll('{FECHAS}', dates.map(formatDateDDMMYYYY).join(', '))
      : defaultSubject,
    html: content.html.replace('<div class="footer">', `${attachmentsHtml}<div class="footer">`),
    text: `${content.text}\nAdjuntos para impresión (${attachmentNames.length}):\n${attachmentNames.map(name => `- ${name}`).join('\n')}`,
  };
}
