// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GmailDispatchModal } from '../GmailDispatchModal';
import { generateDailyPdfsForDates } from '../../utils/dailySchedulePdf';
import { DEFAULT_GMAIL_DISPATCH_CONFIG, sendActivitiesViaGmail, saveGmailDispatchConfig, loadGmailDispatchConfig } from '../../services/gmailDispatchService';
import type { Reservation } from '../../types';

vi.mock('../../services/gmailDispatchService', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/gmailDispatchService')>(),
  getGmailAccessToken: () => 'test-token',
  isGmailConnected: () => true,
  getCurrentGoogleUser: () => null,
  subscribeGmailAuthState: () => () => {},
  loadGmailDispatchConfig: vi.fn().mockResolvedValue({ defaultRecipients: ['recipient@example.com'], selectedActivityTypes: ['ALL'] }),
  saveGmailDispatchConfig: vi.fn().mockResolvedValue(true),
  sendActivitiesViaGmail: vi.fn().mockResolvedValue({ success: true, messageId: 'test-id' })
}));
vi.mock('../../services/auditLogService', () => ({ recordAuditEntry: vi.fn() }));
vi.mock('../../utils/dailySchedulePdf', () => ({
  getDailySchedulePdfFilename: (date: string) => `day-${date}.pdf`,
  generateDailyPdfsForDates: vi.fn(async (dates: string[]) => dates.map(date => ({ filename: `day-${date}.pdf`, base64: date })))
}));

afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

const booking = (id: string, fecha = '2026-10-01'): Reservation => ({
  id, fecha, horaInicio: '09:00', horaFin: '10:00', espacio: 'SALA 2', responsable: 'Ana',
  tipoActividad: 'Taller', descripcion: id, actividadRecurrente: 'No'
});

describe('Gmail explicit activity selection', () => {
  it('sends only important reservations and matching PDFs using the selected profile recipients', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-01T15:00:00Z'));
    vi.mocked(loadGmailDispatchConfig).mockResolvedValueOnce({
      ...DEFAULT_GMAIL_DISPATCH_CONFIG,
      defaultRecipients: ['main@example.cl'],
      profiles: [{ ...DEFAULT_GMAIL_DISPATCH_CONFIG, id: 'important', name: 'Equipo importantes', dispatchFilterMode: 'solo_importantes', defaultRecipients: ['important@example.cl'] }]
    });
    const view = render(<GmailDispatchModal isOpen onClose={() => {}} initialDate="2026-10-01" reservations={[
      { ...booking('IMPORTANT'), importante: 'Sí' }, booking('ORDINARY'),
      { ...booking('CANCELLED'), importante: 'Sí', estado: 'cancelada' }
    ]} />);
    await screen.findByRole('option', { name: 'Equipo importantes' });
    fireEvent.change(screen.getByLabelText('Configuración de envío'), { target: { value: 'important' } });
    await waitFor(() => expect(screen.getByText('1 de 1 seleccionadas')).toBeTruthy());
    expect(view.baseElement.querySelector('#activity-item-ORDINARY')).toBeNull();
    expect(view.baseElement.querySelector('#activity-item-CANCELLED')).toBeNull();
    fireEvent.click(view.baseElement.querySelector('#btn-trigger-gmail-send')!);
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y Enviar' }));
    await waitFor(() => expect(sendActivitiesViaGmail).toHaveBeenCalledOnce());
    expect(vi.mocked(generateDailyPdfsForDates).mock.calls[0][1].map(reservation => reservation.id)).toEqual(['IMPORTANT']);
    expect(vi.mocked(sendActivitiesViaGmail).mock.calls[0][0]).toEqual(expect.objectContaining({ to: ['important@example.cl'], textBody: expect.stringContaining('Important') }));
    expect(vi.mocked(sendActivitiesViaGmail).mock.calls[0][0].textBody).not.toContain('Ordinary');
  });

  it('saves manual profile preferences without changing the main configuration or other profiles', async () => {
    const schedule = { enabled: false, diasSemana: [5], horaEnvio: '17:45', fechaInicio: '', fechaFin: '', alcanceActividades: 'fin_de_semana' as const };
    const config = {
      ...DEFAULT_GMAIL_DISPATCH_CONFIG,
      defaultRecipients: ['main@example.cl'], schedule,
      profiles: [
        { ...DEFAULT_GMAIL_DISPATCH_CONFIG, id: 'important', name: 'Equipo importantes', dispatchFilterMode: 'solo_importantes' as const, defaultRecipients: ['important@example.cl'], schedule },
        { ...DEFAULT_GMAIL_DISPATCH_CONFIG, id: 'other', name: 'Otra configuración', defaultRecipients: ['other@example.cl'] }
      ]
    };
    vi.mocked(loadGmailDispatchConfig).mockResolvedValueOnce(config);
    render(<GmailDispatchModal isOpen onClose={() => {}} initialDate="2026-10-01" reservations={[]} />);
    await screen.findByRole('option', { name: 'Equipo importantes' });
    fireEvent.change(screen.getByLabelText('Configuración de envío'), { target: { value: 'important' } });
    vi.mocked(loadGmailDispatchConfig).mockResolvedValueOnce(config);
    fireEvent.click(screen.getByText('Guardar configuración seleccionada'));
    await waitFor(() => expect(saveGmailDispatchConfig).toHaveBeenCalledOnce());
    const saved = vi.mocked(saveGmailDispatchConfig).mock.calls[0][0];
    expect(saved.defaultRecipients).toEqual(config.defaultRecipients);
    expect(saved.schedule).toEqual(schedule);
    expect(saved.profiles?.[0]).toEqual(expect.objectContaining({ id: 'important', dispatchFilterMode: 'solo_importantes', defaultRecipients: ['important@example.cl'], schedule }));
    expect(saved.profiles?.[1]).toEqual(config.profiles[1]);
  });

  it('limits a manual week selection to the current week', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-01T15:00:00Z'));
    const reservations = [booking('THURSDAY'), booking('FRIDAY', '2026-10-02'), booking('FUTURE', '2026-10-08')];
    const view = render(<GmailDispatchModal isOpen onClose={() => {}} reservations={reservations} initialDate="2026-10-01" initialFilterMode="todas" />);
    await waitFor(() => expect(screen.getByText('1 de 1 seleccionadas')).toBeTruthy());
    fireEvent.click(screen.getByText('Esta Semana'));
    expect(screen.queryByText('Programación Periódica (Recurrente)')).toBeNull();
    await waitFor(() => expect(view.baseElement.querySelector('#activity-item-FRIDAY')).toBeTruthy());
    expect(view.baseElement.querySelector('#activity-item-FUTURE')).toBeNull();
    fireEvent.click(view.baseElement.querySelector('#btn-select-all-activities')!);
    fireEvent.click(view.baseElement.querySelector('#btn-trigger-gmail-send')!);
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y Enviar' }));
    await waitFor(() => expect(sendActivitiesViaGmail).toHaveBeenCalledOnce());
    expect(vi.mocked(generateDailyPdfsForDates).mock.calls[0][0]).toEqual(['2026-10-01', '2026-10-02']);
    expect(vi.mocked(sendActivitiesViaGmail).mock.calls[0][0].attachments).toHaveLength(2);
  });

  it('preserves a disabled automatic schedule and its time when saving manual preferences', async () => {
    const schedule = { enabled: false, diasSemana: [5], horaEnvio: '17:45', fechaInicio: '', fechaFin: '', alcanceActividades: 'fin_de_semana' as const };
    vi.mocked(loadGmailDispatchConfig).mockResolvedValueOnce({ defaultRecipients: ['recipient@example.com'], selectedActivityTypes: ['ALL'] } as any);
    const view = render(<GmailDispatchModal isOpen onClose={() => {}} reservations={[booking('SELECTED')]} initialDate="2026-10-01" initialFilterMode="todas" />);
    await waitFor(() => expect(screen.getByText('Guardar como Predeterminado')).toBeTruthy());
    vi.mocked(loadGmailDispatchConfig).mockResolvedValueOnce({ schedule } as any);
    fireEvent.click(screen.getByText('Guardar como Predeterminado'));
    await waitFor(() => expect(saveGmailDispatchConfig).toHaveBeenCalledOnce());
    expect(vi.mocked(saveGmailDispatchConfig).mock.calls[0][0].schedule).toEqual(schedule);
  });

  it('preserves deselection on live refresh and sends matching email content and daily PDFs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-01T15:00:00Z'));
    const reservations = [booking('SELECTED'), booking('UNCHECKED'), booking('NEXT_WEEK', '2026-10-08')];
    const props = { isOpen: true, onClose: () => {}, reservations, initialDate: '2026-10-01', initialFilterMode: 'todas' as const };
    const view = render(<GmailDispatchModal {...props} />);
    await waitFor(() => expect(screen.getByText('2 de 2 seleccionadas')).toBeTruthy());
    fireEvent.click(view.baseElement.querySelector('#activity-item-UNCHECKED')!);
    view.rerender(<GmailDispatchModal {...props} reservations={[...reservations, booking('NEW_UNSELECTED')]} />);
    await waitFor(() => expect(screen.getByText('1 de 3 seleccionadas')).toBeTruthy());
    fireEvent.click(view.baseElement.querySelector('#btn-trigger-gmail-send')!);
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y Enviar' }));
    await waitFor(() => expect(sendActivitiesViaGmail).toHaveBeenCalledOnce());
    const [dates, selected] = vi.mocked(generateDailyPdfsForDates).mock.calls[0];
    expect(dates).toEqual(['2026-10-01']);
    expect(selected.map(r => r.id)).toEqual(['SELECTED']);
    const email = vi.mocked(sendActivitiesViaGmail).mock.calls[0][0];
    expect(email.textBody).toContain('Selected');
    expect(email.textBody).not.toContain('Unchecked');
    expect(email.textBody).not.toContain('New_Unselected');
    expect(email.textBody).not.toContain('Next_Week');
    expect(email.attachments).toHaveLength(1);
    view.rerender(<GmailDispatchModal {...props} isOpen={false} />);
    view.rerender(<GmailDispatchModal {...props} />);
    await waitFor(() => expect(screen.getByText('2 de 2 seleccionadas')).toBeTruthy());
  });
});
