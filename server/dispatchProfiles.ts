import type { GmailDispatchConfig } from '../src/services/gmailDispatchService';
import { generateActivitiesEmailContent, type ActivityEmailItem } from '../src/services/gmailDispatchService';
import { formatDateDDMMYYYY } from '../src/utils/dateUtils';
import { escapeHtml } from '../src/utils/attachmentSecurity';
import { getSantiagoDateStr } from '../src/utils/activityDispatchSelection';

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
  if (config.dispatchFilterMode === 'solo_importantes') {
    return buildImportantProfileEmail(config, dates, activities, attachmentNames, defaultSubject);
  }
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

function buildImportantProfileEmail(
  config: GmailDispatchConfig,
  dates: string[],
  activities: ActivityEmailItem[],
  attachmentNames: string[],
  defaultSubject: string,
) {
  const subject = config.subjectTemplate?.trim()
    ? config.subjectTemplate.replaceAll('{FECHAS}', dates.map(formatDateDDMMYYYY).join(', '))
    : defaultSubject;
  const sortedDates = [...dates].sort();
  const today = getSantiagoDateStr();
  const groups = sortedDates.map(date => ({
    date,
    heading: (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000 === 1
      ? 'Mañana' : 'En 3 días',
    items: activities.filter(activity => activity.fecha === date)
      .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio)),
  }));
  const detailRows = (activity: ActivityEmailItem) => [
    ['Lugar', activity.espacio],
    ['Responsable', activity.responsable],
    ...(config.includeResponsibleContact === false ? [] : [
      ['Teléfono', activity.telefonoContacto], ['Correo', activity.emailContacto]
    ]),
    ['Participantes', activity.cantidadParticipantes?.toString()],
    ...(config.includeObservations === false ? [] : [['Observaciones', activity.comentarios]]),
  ].filter(([, value]) => Boolean(value));
  const text = [
    subject,
    config.customHeaderNote || '',
    ...groups.map(group => [
      `${group.heading.toUpperCase()} · ${formatDateDDMMYYYY(group.date)}`,
      ...group.items.map(activity => [
        `${activity.tipoActividad}${activity.descripcion ? ` · ${activity.descripcion}` : ''}`,
        `${activity.horaInicio}–${activity.horaFin}`,
        ...detailRows(activity).map(([label, value]) => `${label}: ${value}`),
      ].join('\n')),
    ].join('\n\n')),
    `Planillas PDF adjuntas: ${attachmentNames.join(', ')}`,
  ].filter(Boolean).join('\n\n');
  const html = `<div lang="es" style="max-width:680px;margin:auto;font-family:Arial,sans-serif;color:#1e293b;background:#fff">
    <div style="background:#183c68;color:#fff;padding:26px 28px">
      <p style="margin:0 0 9px;font-size:12px;font-weight:bold;letter-spacing:.04em">CENTRO COMUNITARIO DIAGUITAS</p>
      <h1 style="margin:0;font-size:24px;line-height:1.3">Actividades importantes</h1>
      <p style="margin:9px 0 0;color:#d6e6fb">Avisos para coordinación</p>
    </div>
    <div style="padding:24px 28px">
      ${config.customHeaderNote ? `<p style="font-size:14px;line-height:1.5">${escapeHtml(config.customHeaderNote)}</p>` : ''}
      ${groups.map(group => `<section style="margin:0 0 24px">
        <h2 style="margin:0 0 10px;font-size:13px;color:#8b5a0c">${group.heading.toUpperCase()} · ${formatDateDDMMYYYY(group.date)}</h2>
        ${group.items.map(activity => `<div style="border:1px solid #e0e7f0;border-radius:12px;padding:17px;margin-bottom:12px">
          <h3 style="margin:0 0 5px;font-size:18px">${escapeHtml(activity.tipoActividad || 'Actividad')}</h3>
          ${activity.descripcion ? `<p style="margin:0 0 10px;font-size:14px">${escapeHtml(activity.descripcion)}</p>` : ''}
          <p style="margin:0 0 12px;color:#64748b;font-size:14px">${escapeHtml(activity.horaInicio)}–${escapeHtml(activity.horaFin)}</p>
          ${detailRows(activity).map(([label, value]) => `<p style="margin:5px 0;font-size:13px;line-height:1.45"><strong>${label}:</strong> ${escapeHtml(value || '').replace(/\r?\n/g, '<br>')}</p>`).join('')}
        </div>`).join('')}
      </section>`).join('')}
    </div>
    <div style="padding:16px 28px;background:#f5f7fb;color:#627086;font-size:12px">${attachmentNames.length} planilla(s) PDF adjunta(s) por fecha.</div>
  </div>`;
  return { subject, html, text };
}
