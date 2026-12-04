// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGmailConfig } from '../AdminGmailConfig';
import { DEFAULT_GMAIL_DISPATCH_CONFIG, loadGmailDispatchConfig, normalizeWeekendSchedule, saveGmailDispatchConfig } from '../../services/gmailDispatchService';

vi.mock('../../services/authService', () => ({ canManageMasterConfig: () => false }));
vi.mock('../../services/gmailDispatchService', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/gmailDispatchService')>(),
  isGmailConnected: () => true,
  isPersistentGmailConnection: () => true,
  subscribeGmailAuthState: () => () => {},
  loadGmailDispatchConfig: vi.fn(),
  saveGmailDispatchConfig: vi.fn().mockResolvedValue(true)
}));

beforeEach(() => {
  vi.mocked(loadGmailDispatchConfig).mockResolvedValue({
    ...DEFAULT_GMAIL_DISPATCH_CONFIG,
    defaultRecipients: ['main@example.cl'],
    schedule: normalizeWeekendSchedule({ enabled: true, horaEnvio: '09:15' }),
    profiles: []
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function openSettings() {
  render(<AdminGmailConfig activityTypes={[]} loanTypes={[]} currentUser={{ email: 'admin@example.cl' }} />);
  await waitFor(() => expect((screen.getByLabelText('Configuración de envío') as HTMLSelectElement).disabled).toBe(false));
}

describe('Gmail dispatch profiles', () => {
  it('creates and edits an important-only profile without overwriting the main settings', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar configuración de importantes' }));
    const selector = screen.getByLabelText('Configuración de envío') as HTMLSelectElement;
    const importantId = selector.value;
    expect(importantId).not.toBe('default');
    expect((screen.getByLabelText('Nombre de la configuración') as HTMLInputElement).value).toBe('Solo importantes');
    expect((screen.getByLabelText('Activar resumen automático de los viernes') as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByLabelText('Nombre de la configuración'), { target: { value: 'Equipo de importantes' } });
    fireEvent.change(screen.getByPlaceholderText('Ingresa un correo electrónico (ej: usuario@gmail.com)...'), { target: { value: 'important@example.cl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Añadir' }));
    fireEvent.change(screen.getByLabelText('Hora de envío del viernes (Santiago)'), { target: { value: '14:30' } });
    fireEvent.change(selector, { target: { value: 'default' } });
    expect(screen.getByText('main@example.cl')).toBeTruthy();
    expect(screen.queryByText('important@example.cl')).toBeNull();
    expect((screen.getByLabelText('Hora de envío del viernes (Santiago)') as HTMLInputElement).value).toBe('09:15');
    fireEvent.change(selector, { target: { value: importantId } });
    expect((screen.getByLabelText('Nombre de la configuración') as HTMLInputElement).value).toBe('Equipo de importantes');
    expect(screen.getByText('important@example.cl')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Configuración en Firestore' }));
    await waitFor(() => expect(saveGmailDispatchConfig).toHaveBeenCalledOnce());
    expect(saveGmailDispatchConfig).toHaveBeenCalledWith(expect.objectContaining({
      defaultRecipients: ['main@example.cl'],
      schedule: expect.objectContaining({ enabled: true, horaEnvio: '09:15' }),
      profiles: [expect.objectContaining({
        id: importantId, name: 'Equipo de importantes', dispatchFilterMode: 'solo_importantes',
        defaultRecipients: expect.arrayContaining(['important@example.cl']),
        schedule: expect.objectContaining({ enabled: false, horaEnvio: '14:30' })
      })]
    }), 'admin@example.cl');
  });

  it('deletes only the selected extra profile and persists its removal', async () => {
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar configuración' }));
    fireEvent.change(screen.getByLabelText('Nombre de la configuración'), { target: { value: 'Conservar' } });
    const keepId = (screen.getByLabelText('Configuración de envío') as HTMLSelectElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Agregar configuración de importantes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar configuración' }));
    expect((screen.getByLabelText('Configuración de envío') as HTMLSelectElement).value).toBe('default');
    expect(screen.queryByRole('option', { name: 'Solo importantes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Configuración en Firestore' }));
    await waitFor(() => expect(saveGmailDispatchConfig).toHaveBeenCalledOnce());
    const saved = vi.mocked(saveGmailDispatchConfig).mock.calls[0][0];
    expect(saved.defaultRecipients).toEqual(['main@example.cl']);
    expect(saved.profiles?.map(profile => ({ id: profile.id, name: profile.name }))).toEqual([{ id: keepId, name: 'Conservar' }]);
  });
});
