import { describe, expect, it, vi } from 'vitest';
import { profileRetryGate } from '../scheduledDispatch';
import { buildDispatchProfileEmail, dispatchProfileCycle, recordProfileDelivery } from '../dispatchProfiles';
import { DEFAULT_GMAIL_DISPATCH_CONFIG, type GmailDispatchConfig } from '../../src/services/gmailDispatchService';

const makeConfig = (): GmailDispatchConfig => ({
  ...DEFAULT_GMAIL_DISPATCH_CONFIG,
  schedule: { ...DEFAULT_GMAIL_DISPATCH_CONFIG.schedule!, horaEnvio: '10:00' },
  profiles: [{ ...DEFAULT_GMAIL_DISPATCH_CONFIG, id: 'important', name: 'Importantes',
    defaultRecipients: ['important@example.com'], schedule: { ...DEFAULT_GMAIL_DISPATCH_CONFIG.schedule!, horaEnvio: '15:30', enabled: false } }],
});

describe('independent Gmail dispatch profiles', () => {
  it('labels Friday reminders using their real lead time', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    try {
      const message = buildDispatchProfileEmail(
        { ...makeConfig(), dispatchFilterMode: 'solo_importantes' },
        ['2026-12-06', '2026-12-09'], [], [], 'Avisos',
      );
      expect(message.html).toContain('EN 2 DÍAS');
      expect(message.html).toContain('EN 5 DÍAS');
      expect(message.text).toContain('EN 5 DÍAS');
    } finally { vi.useRealTimers(); }
  });
  it('backs off a failed profile without blocking a different due profile', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const check = profileRetryGate();
      const fail = vi.fn().mockResolvedValue({ success: false, message: 'offline' });
      const send = vi.fn().mockResolvedValue({ success: true, message: 'sent' });
      await check('default', fail);
      await check('default', fail);
      await expect(check('important', send)).resolves.toMatchObject({ success: true });
      expect(fail).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(5 * 60_000);
      await check('default', fail);
      expect(fail).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it('keeps the legacy primary lease and separates profile deliveries', () => {
    expect(dispatchProfileCycle('default', '2026-12-04')).toBe('2026-12-04');
    expect(dispatchProfileCycle('important', '2026-12-04')).toBe('2026-12-04-profile-important');
    expect(dispatchProfileCycle('other', '2026-12-04')).not.toBe(dispatchProfileCycle('important', '2026-12-04'));
    expect(dispatchProfileCycle('important', '2026-12-04', 123)).toBe('manual-2026-12-04-123-profile-important');
  });

  it('records one delivery while retaining edits and other profile state', () => {
    const current = makeConfig();
    const recorded = recordProfileDelivery(current, 'important', '2026-12-04', '2026-12-04T18:00:00Z');
    expect(recorded.schedule).toEqual(current.schedule);
    expect(recorded.profiles![0].defaultRecipients).toEqual(['important@example.com']);
    expect(recorded.profiles![0].schedule).toMatchObject({ horaEnvio: '15:30', enabled: false, ultimaFechaDespacho: '2026-12-04' });
    const primaryRecorded = recordProfileDelivery(recorded, 'default', '2026-12-04', '2026-12-04T18:01:00Z');
    expect(primaryRecorded.profiles).toEqual(recorded.profiles);
    expect(primaryRecorded.schedule).toMatchObject({ horaEnvio: '10:00', ultimaFechaDespacho: '2026-12-04' });
    expect(recordProfileDelivery({ ...current, profiles: [] }, 'important', '2026-12-04', 'now').profiles).toEqual([]);
  });

  it('applies subject, note and privacy preferences while listing PDF attachments', () => {
    const config = { ...makeConfig(), subjectTemplate: 'Importantes {FECHAS}', customHeaderNote: '<recordatorio>', includeObservations: false, includeResponsibleContact: false };
    const message = buildDispatchProfileEmail(config, ['2026-12-05'], [{
      id: 'a', fecha: '2026-12-05', horaInicio: '10:00', horaFin: '11:00', espacio: 'Sala', tipoActividad: 'Taller',
      responsable: 'Ana', descripcion: 'Actividad importante', comentarios: 'private observation', telefonoContacto: 'private phone',
    }], ['sabado.pdf'], 'Fallback');
    expect(message.subject).toBe('Importantes 05-12-2026');
    expect(message.html).toContain('&lt;recordatorio&gt;');
    expect(message.html).toContain('sabado.pdf');
    expect(message.html).toContain('Actividad Importante');
    expect(message.text).toContain('sabado.pdf');
    expect(message.text).not.toContain('private');
    expect(message.html).not.toContain('private');
  });
});
