// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImportantReservationsEmailConfig } from '../ImportantReservationsEmailConfig';
import { gmailServerRequest } from '../../services/gmailConnectionClient';
import { defaultImportantEmailConfig } from '../../utils/importantReservationsEmail';

vi.mock('../../services/gmailConnectionClient', () => ({ gmailServerRequest: vi.fn() }));
const request = vi.mocked(gmailServerRequest);
beforeEach(() => request.mockResolvedValue({ config: defaultImportantEmailConfig(), state: {} }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('important email configuration', () => {
  it('loads defaults, validates activation and saves only the selected fields in order', async () => {
    render(<ImportantReservationsEmailConfig />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar programación de importantes' }).closest('fieldset')!.disabled).toBe(false));
    expect(screen.queryByText('Participantes')).toBeNull();
    fireEvent.click(screen.getByLabelText('Activar envío automático de importantes'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar programación de importantes' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Agrega destinatarios');
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Destinatarios (separados por coma)'), { target: { value: 'ana@example.cl, otra@example.cl' } });
    fireEvent.click(screen.getByLabelText('Responsable'));
    fireEvent.click(screen.getByLabelText('Teléfono'));
    fireEvent.click(screen.getByRole('button', { name: 'Subir Teléfono' }));
    request.mockImplementationOnce(async (_path, body) => ({ config: body }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar programación de importantes' }));
    await screen.findByText('Configuración de importantes guardada.');
    expect(request).toHaveBeenLastCalledWith('important-reservations/config', expect.objectContaining({ enabled: true, recipients: ['ana@example.cl', 'otra@example.cl'], fields: ['fecha', 'horaInicio', 'horaFin', 'espacio', 'tipoActividad', 'telefonoContacto', 'descripcion'] }));
  });
  it('previews a custom send time without saving and invalidates the preview on changes', async () => {
    request.mockResolvedValueOnce({ config: { ...defaultImportantEmailConfig(), leadDays: 0 }, state: {} });
    render(<ImportantReservationsEmailConfig />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Vista previa de importantes' }).closest('fieldset')!.disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Hora de envío (Santiago)'), { target: { value: '09:15' } });
    request.mockResolvedValueOnce({ total: 0, html: '<p>No hay reservas importantes</p>' });
    fireEvent.click(screen.getByRole('button', { name: 'Vista previa de importantes' }));
    const frame = await screen.findByTitle('Vista previa del correo de importantes');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('No hay reservas importantes');
    expect(request).toHaveBeenLastCalledWith('important-reservations/preview', expect.objectContaining({ sendTime: '09:15', leadDays: 0 }));
    fireEvent.click(screen.getByLabelText('Observaciones'));
    expect(screen.queryByTitle('Vista previa del correo de importantes')).toBeNull();
  });
  it('shows the migration notice until the new preferences are saved', async () => {
    request.mockResolvedValueOnce({ config: defaultImportantEmailConfig(), state: {}, migrationNotice: 'La programación anterior ahora usa 7 días de anticipación.' });
    render(<ImportantReservationsEmailConfig />);
    await screen.findByText('La programación anterior ahora usa 7 días de anticipación.');
    expect(screen.queryByLabelText('Rango de reservas')).toBeNull();
    request.mockImplementationOnce(async (_path, body) => ({ config: body }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar programación de importantes' }));
    await screen.findByText('Configuración de importantes guardada.');
    expect(screen.queryByText('La programación anterior ahora usa 7 días de anticipación.')).toBeNull();
  });
  it('shows load errors and keeps saving disabled instead of overwriting existing preferences', async () => {
    request.mockRejectedValueOnce(new Error('Servidor no disponible'));
    render(<ImportantReservationsEmailConfig />);
    expect((await screen.findByRole('alert')).textContent).toContain('Servidor no disponible');
    expect(screen.getByRole('button', { name: 'Guardar programación de importantes' }).closest('fieldset')!.disabled).toBe(true);
  });
});
