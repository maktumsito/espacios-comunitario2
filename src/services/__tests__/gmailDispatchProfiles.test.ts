import { describe, expect, it } from 'vitest';
import { DEFAULT_GMAIL_DISPATCH_CONFIG, hasGmailDispatchConfigMaterialChange, type GmailDispatchConfig } from '../gmailDispatchService';

describe('Gmail dispatch profile persistence', () => {
  const config = (): GmailDispatchConfig => ({
    ...DEFAULT_GMAIL_DISPATCH_CONFIG,
    profiles: [{ ...DEFAULT_GMAIL_DISPATCH_CONFIG, id: 'important', name: 'Importantes', dispatchFilterMode: 'solo_importantes' }]
  });

  it('detects changes to profile names, recipients, filters, notes and schedules', () => {
    const original = config();
    for (const patch of [
      { name: 'Otro nombre' }, { defaultRecipients: ['other@example.com'] },
      { dispatchFilterMode: 'todas' as const }, { customHeaderNote: 'Nueva nota' },
      { schedule: { ...DEFAULT_GMAIL_DISPATCH_CONFIG.schedule!, enabled: true, horaEnvio: '14:30' } }
    ]) {
      const changed = { ...original, profiles: [{ ...original.profiles![0], ...patch }] };
      expect(hasGmailDispatchConfigMaterialChange(original, changed)).toBe(true);
    }
  });

  it('detects adding and deleting profiles while unchanged profiles skip writes', () => {
    const original = config();
    expect(hasGmailDispatchConfigMaterialChange(original, structuredClone(original))).toBe(false);
    expect(hasGmailDispatchConfigMaterialChange(DEFAULT_GMAIL_DISPATCH_CONFIG, original)).toBe(true);
    expect(hasGmailDispatchConfigMaterialChange(original, { ...original, profiles: [] })).toBe(true);
  });
});
