// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Reservation } from '../../types';
import { FilteredScheduleModal } from '../FilteredScheduleModal';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), refresh: vi.fn(), csv: vi.fn(), excel: vi.fn(), pdf: vi.fn(), download: vi.fn(), audit: vi.fn()
}));
vi.mock('../../services/reservationService', () => ({ fetchReservationsByDateRange: mocks.fetch, queryReservationsByDateRange: mocks.refresh }));
vi.mock('../../firebase/gateway', () => ({ dataRequest: mocks.audit, usesDataApi: () => true }));
vi.mock('../../services/toastNotificationService', () => ({ showToast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../services/authService', () => ({ isCoordinatorOrAdmin: () => true, getStoredAuthUser: () => null }));
vi.mock('../common/BaseModal', () => ({ BaseModal: ({ children, footer }: any) => <div>{children}{footer}</div> }));
vi.mock('../common/CalendarDateInput', () => ({ CalendarDateInput: ({ onValueChange, ...props }: any) => <input {...props} type="date" onChange={event => onValueChange(event.target.value)} /> }));
vi.mock('../../utils/filteredScheduleExport', async importOriginal => ({
  ...await importOriginal<typeof import('../../utils/filteredScheduleExport')>(),
  generateFilteredScheduleCsv: mocks.csv,
  generateFilteredScheduleExcelXml: mocks.excel,
  exportFilteredSchedulePdf: mocks.pdf,
  downloadTextFile: mocks.download
}));
const makeReservation = (id: string, overrides: Partial<Reservation> = {}): Reservation => ({
  id, fecha: '2026-12-07', horaInicio: '10:00', horaFin: '11:00', espacio: 'SALA 2',
  responsable: 'Ana', tipoActividad: 'Taller', descripcion: `Actividad ${id}`, actividadRecurrente: 'Sí',
  serieRecurrente: 'series-1', estado: 'activa', ...overrides
});
const sample = [makeReservation('first'), makeReservation('second')];
function mount(reservations = sample) {
  return render(<FilteredScheduleModal isOpen onClose={vi.fn()} initialDate="2026-12-07" reservations={reservations} />);
}
const exportButton = () => screen.getByRole('button', { name: 'CSV' }) as HTMLButtonElement;
const removeButton = (id: string) => screen.getByRole('button', { name: new RegExp(`Quitar de esta planilla: Actividad ${id},`, 'i') });
async function loaded() { await waitFor(() => expect(exportButton().disabled).toBe(false)); }

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetch.mockResolvedValue(sample);
  mocks.refresh.mockResolvedValue(sample);
  mocks.pdf.mockResolvedValue(undefined);
  mocks.audit.mockResolvedValue(undefined);
  mocks.csv.mockReturnValue('csv');
  mocks.excel.mockReturnValue('xml');
});
afterEach(cleanup);

describe('FilteredScheduleModal selection', () => {
  const commentField = (id: string) => screen.getByRole('textbox', { name: new RegExp(`^Comentarios: Actividad ${id},`, 'i') }) as HTMLTextAreaElement;

  it('shows saved comments and exports temporary edits and empty values in every format without mutating reservations', async () => {
    const saved = [makeReservation('first', { comentarios: 'Comentario guardado' }), makeReservation('second')];
    mocks.fetch.mockResolvedValue(saved);
    mount(saved); await loaded();
    expect(commentField('first').value).toBe('Comentario guardado');
    expect(commentField('second').value).toBe('');
    expect(commentField('first').maxLength).toBe(4000);
    fireEvent.change(commentField('first'), { target: { value: '' } });
    fireEvent.change(commentField('second'), { target: { value: '=SUM(A1:A2) & <texto>\nPreparar sillas' } });
    fireEvent.click(exportButton());
    fireEvent.click(screen.getByRole('button', { name: 'Excel (.xls)' }));
    fireEvent.click(screen.getByRole('button', { name: 'PDF' })); await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir' })); await loaded();
    for (const generator of [mocks.csv, mocks.excel, mocks.pdf]) {
      for (const call of generator.mock.calls) {
        expect(call[0].map((row: any) => row.comentarios)).toEqual(['', '=SUM(A1:A2) & <texto>\nPreparar sillas']);
      }
    }
    expect(saved[0].comentarios).toBe('Comentario guardado');
    expect(saved[1].comentarios).toBeUndefined();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('keeps edited comments through filtering, pagination, exclusion and refresh and restores the latest saved value', async () => {
    const many = Array.from({ length: 101 }, (_, i) => makeReservation(String(i).padStart(3, '0')));
    mocks.fetch.mockResolvedValue(many);
    mocks.refresh.mockResolvedValue(many.map(row => ({ ...row, comentarios: 'Actualizado en servidor' })));
    mount(many); await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fireEvent.change(commentField('100'), { target: { value: 'Nota local' } });
    fireEvent.click(removeButton('100'));
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Por espacio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar en vivo' })); await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(commentField('100').value).toBe('Nota local');
    fireEvent.click(screen.getByRole('button', { name: /^Restablecer comentario guardado: Actividad 100,/ }));
    expect(commentField('100').value).toBe('Actualizado en servidor');
  });

  it('discards temporary comments when the generator closes and reopens', async () => {
    const view = mount(); await loaded();
    fireEvent.change(commentField('first'), { target: { value: 'Temporal' } });
    view.rerender(<FilteredScheduleModal isOpen={false} onClose={vi.fn()} initialDate="2026-12-07" reservations={sample} />);
    view.rerender(<FilteredScheduleModal isOpen onClose={vi.fn()} initialDate="2026-12-07" reservations={sample} />);
    await loaded();
    expect(commentField('first').value).toBe('');
  });

  it('disables comment editing and reset during PDF generation and range loading', async () => {
    let finishPdf!: () => void;
    mocks.pdf.mockImplementationOnce(() => new Promise<void>(resolve => { finishPdf = resolve; }));
    mount(); await loaded();
    fireEvent.change(commentField('first'), { target: { value: 'Temporal' } });
    fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
    expect(commentField('first').matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /^Restablecer comentario guardado:/ }).matches(':disabled')).toBe(true);
    finishPdf(); await loaded();
    let finishFetch!: (rows: Reservation[]) => void;
    mocks.refresh.mockImplementationOnce(() => new Promise(resolve => { finishFetch = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar en vivo' }));
    expect(commentField('first').matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /^Restablecer comentario guardado:/ }).matches(':disabled')).toBe(true);
    finishFetch(sample); await loaded();
    expect(commentField('first').value).toBe('Temporal');
  });

  it('exports the same selected IDs to CSV, Excel, PDF, printing and audit without changing the series', async () => {
    mount();
    await loaded();
    fireEvent.click(removeButton('first'));
    expect(screen.getByText('Encontradas: 2 · A exportar: 1 · Excluidas: 1')).toBeTruthy();
    fireEvent.click(screen.getByText('Opciones de datos personales'));
    fireEvent.click(screen.getByRole('checkbox', { name: /Incluir datos personales/ }));
    fireEvent.click(exportButton());
    fireEvent.click(screen.getByRole('button', { name: 'Excel (.xls)' }));
    fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir' }));
    await loaded();
    for (const generator of [mocks.csv, mocks.excel, mocks.pdf]) {
      for (const call of generator.mock.calls) expect(call[0].map((row: any) => row.id)).toEqual(['second']);
    }
    expect(mocks.pdf.mock.calls.map(call => call[2].mode)).toEqual(['download', 'print']);
    expect(mocks.audit).toHaveBeenCalledTimes(4);
    expect(mocks.audit.mock.calls.every(call => call[1].description.includes('de 1 actividades'))).toBe(true);
    expect(sample.map(reservation => reservation.id)).toEqual(['first', 'second']);
  });

  it('supports undo, individual restoration and restoring all after excluding everything', async () => {
    mount(); await loaded();
    fireEvent.click(removeButton('first'));
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(removeButton('first')).toBeTruthy();
    fireEvent.click(removeButton('first'));
    fireEvent.click(screen.getByText('Excluidas de esta planilla (1)'));
    fireEvent.click(screen.getByRole('button', { name: /Restaurar: Actividad first,/i }));
    expect(removeButton('first')).toBeTruthy();
    fireEvent.click(removeButton('first'));
    fireEvent.click(removeButton('second'));
    expect(exportButton().disabled).toBe(true);
    expect(screen.getByText(/Quitaste todas las actividades/)).toBeTruthy();
    fireEvent.click(screen.getByText('Excluidas de esta planilla (2)'));
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar todas' }));
    expect(exportButton().disabled).toBe(false);
    expect(screen.getByText('Encontradas: 2 · A exportar: 2 · Excluidas: 0')).toBeTruthy();
  });

  it('allows excluding rows after the first hundred', async () => {
    const many = Array.from({ length: 102 }, (_, index) => makeReservation(String(index)));
    mocks.fetch.mockResolvedValue(many);
    mount(many); await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fireEvent.click(removeButton('101'));
    fireEvent.click(exportButton());
    const ids = mocks.csv.mock.calls[0][0].map((row: any) => row.id);
    expect(ids).toHaveLength(101);
    expect(ids).not.toContain('101');
    expect(ids).toContain('100');
  });

  it('keeps exclusions through filtering and refresh', async () => {
    mount(); await loaded();
    fireEvent.click(removeButton('first'));
    fireEvent.click(screen.getByRole('button', { name: 'Mar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Por espacio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar en vivo' }));
    await loaded();
    fireEvent.click(exportButton());
    expect(mocks.csv.mock.calls[0][0].map((row: any) => row.id)).toEqual(['second']);
    expect(screen.getByText('Encontradas: 2 · A exportar: 1 · Excluidas: 1')).toBeTruthy();
  });

  it('blocks exports while the range is loading and ignores previous range results', async () => {
    let finish!: (reservations: Reservation[]) => void;
    mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mount();
    expect(exportButton().disabled).toBe(true);
    finish(sample); await loaded();
    let finishNewRange!: (reservations: Reservation[]) => void;
    mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finishNewRange = resolve; }));
    fireEvent.change(screen.getByLabelText('Fecha hasta'), { target: { value: '2026-12-14' } });
    expect(exportButton().disabled).toBe(true);
    fireEvent.click(exportButton());
    expect(mocks.csv).not.toHaveBeenCalled();
    finishNewRange([makeReservation('new-range', { fecha: '2026-12-14' })]);
    await loaded();
    fireEvent.click(exportButton());
    expect(mocks.csv.mock.calls[0][0].map((row: any) => row.id)).toEqual(['new-range']);
  });

  it('ignores an outdated request and permits current local data when the latest request fails', async () => {
    let finishOld!: (reservations: Reservation[]) => void;
    let failCurrent!: (reason: Error) => void;
    mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    mount();
    mocks.fetch.mockImplementationOnce(() => new Promise((_, reject) => { failCurrent = reject; }));
    fireEvent.change(screen.getByLabelText('Fecha hasta'), { target: { value: '2026-12-14' } });
    finishOld([makeReservation('outdated')]);
    await waitFor(() => expect(exportButton().disabled).toBe(true));
    failCurrent(new Error('Sin conexión'));
    await loaded();
    expect(screen.queryByRole('button', { name: /Quitar de esta planilla: Actividad outdated,/i })).toBeNull();
    fireEvent.click(exportButton());
    expect(mocks.csv.mock.calls[0][0].map((row: any) => row.id)).toEqual(['first', 'second']);
    expect(screen.getByText(/Mostrando datos disponibles en memoria local/)).toBeTruthy();
  });


  it('freezes filters, removal and restoration while a PDF snapshot is generated, keeping Close available', async () => {
    let finishPdf!: () => void;
    mocks.pdf.mockImplementationOnce(() => new Promise<void>(resolve => { finishPdf = resolve; }));
    mount(); await loaded();
    fireEvent.click(removeButton('first'));
    fireEvent.click(screen.getByText('Excluidas de esta planilla (1)'));
    fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
    const controls = [
      screen.getByRole('button', { name: 'Deshacer' }),
      screen.getByRole('button', { name: 'Restaurar todas' }),
      screen.getByRole('button', { name: /Restaurar: Actividad first,/i }),
      screen.getByRole('button', { name: 'Lun' }),
      removeButton('second')
    ];
    for (const control of controls) {
      expect(control.matches(':disabled')).toBe(true);
      (control as HTMLButtonElement).click();
    }
    expect(screen.getByLabelText('Fecha hasta').matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Cerrar' }).matches(':disabled')).toBe(false);
    expect(screen.getByText('Encontradas: 2 · A exportar: 1 · Excluidas: 1')).toBeTruthy();
    expect(mocks.pdf.mock.calls[0][0].map((row: any) => row.id)).toEqual(['second']);
    finishPdf(); await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(screen.getByText('Encontradas: 2 · A exportar: 2 · Excluidas: 0')).toBeTruthy();
  });

});
