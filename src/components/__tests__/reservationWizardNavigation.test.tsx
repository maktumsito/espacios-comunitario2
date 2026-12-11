// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReservationModal } from '../ReservationModal';
import type { Reservation } from '../../types';

vi.mock('../../utils/commitmentLetterPdf', async original => ({
  ...await original<typeof import('../../utils/commitmentLetterPdf')>(),
  downloadCommitmentLetterPdf: vi.fn(),
}));

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-08T15:00:00Z'));
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('changing the main reservation space', () => {
  const source: Reservation = {
    id: 'space-change', fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00',
    espacio: 'SALA 2', responsable: 'Vecino de prueba', descripcion: 'Taller comunitario',
    tipoActividad: 'TALLER CCD', actividadRecurrente: 'No', estado: 'activa', version: 3,
  };

  it.each(['semanal', 'especificas'] as const)('renames only one date of a %s reservation through the name shortcut', async tipoRecurrencia => {
    const onSave = vi.fn().mockResolvedValue(true);
    const editing: Reservation = {
      ...source, actividadRecurrente: 'Sí', serieRecurrente: 'rename-series', recurrenteId: 'rename-series',
      tipoRecurrencia, diasSemana: 'mie', fechaInicioRecurrencia: source.fecha, fechaFinRecurrencia: '2026-10-21',
      indiceEnSerie: 1, totalEnSerie: 2,
    };
    const later = { ...editing, id: 'later-rename', fecha: '2026-10-21', indiceEnSerie: 2, descripcion: 'Nombre de otra sesión' };
    const before = structuredClone([editing, later]);
    openForm({ editingReservation: editing, allReservations: [editing, later], onSave });
    fireEvent.change(screen.getByLabelText(/Nombre de la Actividad/), { target: { value: 'Encuentro especial' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar nombre solo para esta fecha' }));
    expect(document.getElementById('btn-scope-single')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(screen.getByLabelText(/Nombre de la Actividad/));
    expect(screen.getByText(/Las demás fechas conservarán su nombre/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' })); });
    expect(onSave).toHaveBeenCalledOnce();
    const batch = onSave.mock.calls[0][4];
    expect(batch.scope).toBe('single');
    expect(batch.affectedIds).toEqual([editing.id]);
    expect(batch.updatedReservations).toHaveLength(1);
    expect(batch.updatedReservations[0]).toMatchObject({
      id: editing.id, fecha: editing.fecha, descripcion: 'Encuentro especial', version: editing.version,
      espacio: editing.espacio, horaInicio: editing.horaInicio, horaFin: editing.horaFin,
      serieRecurrente: editing.serieRecurrente, tipoRecurrencia, indiceEnSerie: 1, totalEnSerie: 2,
    });
    expect(batch.deletedIds).toBeUndefined();
    expect([editing, later]).toEqual(before);
  });

  it('loads a suggested date and room as a single recurring edit, without saving on open', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const original: Reservation = { ...source, actividadRecurrente: 'S\u00ed', serieRecurrente: 'suggested-series', tipoRecurrencia: 'especificas' };
    const later = { ...original, id: 'later-in-series', fecha: '2026-10-21' };
    const slot = { fecha: '2026-10-15', espacio: 'SALA 3', horaInicio: '13:00', horaFin: '14:00' };
    openForm({ editingReservation: original, allReservations: [original, later], suggestedSlot: slot, onSave });
    expect((screen.getByRole('textbox', { name: 'Fecha de la reserva' }) as HTMLInputElement).value).toBe('15/10/2026');
    expect((screen.getByRole('combobox', { name: 'Espacio Requerido' }) as HTMLSelectElement).value).toBe(slot.espacio);
    expect(document.getElementById('btn-scope-single')?.getAttribute('aria-pressed')).toBe('true');
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' }));
    });
    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0][4]).toMatchObject({
      scope: 'single',
      affectedIds: [original.id],
      updatedReservations: [expect.objectContaining({ id: original.id, version: original.version, ...slot })],
    });
  });

  it('checks a suggested schedule again when it became occupied before the editor opened', async () => {
    const onSave = vi.fn();
    const suggestion = { fecha: '2026-10-15', espacio: 'SALA 3', horaInicio: '13:00', horaFin: '14:00' };
    const occupied = { ...source, ...suggestion, id: 'occupied-suggested-slot', responsable: 'Otro grupo' };
    openForm({ editingReservation: source, allReservations: [source, occupied], suggestedSlot: suggestion, onSave });
    expect(screen.getByRole('heading', { name: /Conflicto de Horario Detectado/ })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' }));
    });
    expect(onSave).not.toHaveBeenCalled();
  });

  it('corrects only the selected past Gaita session, preserving its date, times and future sessions', async () => {
    vi.setSystemTime(new Date('2026-10-16T15:00:00Z'));
    const onSave = vi.fn().mockResolvedValue(true);
    const gaita: Reservation = {
      ...source, id: 'RSV_5GBNOSPJ_4', fecha: '2026-10-03', descripcion: 'Ensayo Gaita',
      responsable: 'Ralph Benent', espacio: 'SALA 6', horaInicio: '08:00', horaFin: '13:00',
      actividadRecurrente: 'Sí', serieRecurrente: 'gaita-series', tipoRecurrencia: 'especificas',
      horarioExtendidoAutorizado: true, claveAutorizacion: 'ccd2026', autorizadoPor: 'Cristian Shute',
      indiceEnSerie: 4, totalEnSerie: 15,
    };
    const later = { ...gaita, id: 'later-gaita', fecha: '2026-10-17', espacio: 'SALA DE AUDIO', horaInicio: '09:00', horaFin: '14:00' };
    const occupiedLater = { ...source, id: 'occupied-later', fecha: later.fecha, espacio: later.espacio };
    openForm({ editingReservation: gaita, allReservations: [gaita, later, occupiedLater], onSave,
      availableSpaces: [
        { id: 'SALA 6', name: 'SALA 6', capacity: 70, category: 'Salas', iconName: 'Users', color: '#64748b', description: '' },
        { id: 'SALA DE AUDIO', name: 'SALA DE AUDIO', capacity: 30, category: 'Salas', iconName: 'Users', color: '#64748b', description: '' },
      ] });
    expect(document.getElementById('btn-scope-single')!.className).toContain('bg-indigo-600');
    fireEvent.change(screen.getByRole('combobox', { name: 'Espacio Requerido' }), { target: { value: 'SALA DE AUDIO' } });
    fireEvent.change(screen.getByLabelText(/Clave de autorizaci.n de horario extendido/), { target: { value: 'ccd2026' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' })); });
    expect(onSave).toHaveBeenCalledOnce();
    const batch = onSave.mock.calls[0][4];
    expect(batch.scope).toBe('single');
    expect(batch.affectedIds).toEqual([gaita.id]);
    expect(batch.updatedReservations).toHaveLength(1);
    expect(batch.updatedReservations[0]).toMatchObject({ id: gaita.id, fecha: '2026-10-03', espacio: 'SALA DE AUDIO', horaInicio: '08:00', horaFin: '13:00', version: gaita.version, serieRecurrente: gaita.serieRecurrente, indiceEnSerie: 4, totalEnSerie: 15 });
  });

  it.each(['single', 'specific', 'pattern'] as const)('saves the selected main space in %s mode', async mode => {
    const onSave = vi.fn().mockResolvedValue(true);
    const editing: Reservation = mode === 'single' ? source : {
      ...source, actividadRecurrente: 'Sí', serieRecurrente: 'space-series',
      tipoRecurrencia: mode === 'specific' ? 'especificas' : 'semanal',
      diasSemana: 'mie', fechaInicioRecurrencia: source.fecha, fechaFinRecurrencia: '2026-10-21',
    };
    const later = { ...editing, id: 'later-space-change', fecha: '2026-10-21', horaInicio: '12:00', horaFin: '13:00' };
    openForm({ editingReservation: editing, allReservations: mode === 'single' ? [editing] : [editing, later], onSave });
    fireEvent.change(screen.getByRole('combobox', { name: 'Espacio Requerido' }), { target: { value: 'SALA 3' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' })); });
    expect(onSave).toHaveBeenCalledOnce();
    const batch = onSave.mock.calls[0][4];
    expect(batch.updatedReservations).toHaveLength(mode === 'single' ? 1 : 2);
    expect(batch.updatedReservations.every((row: Reservation) => row.espacio === 'SALA 3')).toBe(true);
    expect(batch.updatedReservations[0]).toMatchObject({ id: source.id, version: source.version, horaInicio: '10:00' });
    if (mode !== 'single') expect(batch.updatedReservations[1]).toMatchObject({ id: later.id, horaInicio: '12:00', horaFin: '13:00' });
  });

  it('keeps the second room and its schedule when changing the primary room', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const editing: Reservation = { ...source, actividadRecurrente: 'Sí', serieRecurrente: 'space-series', tipoRecurrencia: 'especificas' };
    const second = { ...editing, id: 'second-room', espacio: 'TATAMI', horaInicio: '14:00', horaFin: '15:00' };
    const later = { ...editing, id: 'later-room', fecha: '2026-10-21' };
    openForm({ editingReservation: editing, allReservations: [editing, second, later], onSave });
    fireEvent.change(screen.getByRole('combobox', { name: 'Espacio Requerido' }), { target: { value: 'SALA 3' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' })); });
    expect(onSave).toHaveBeenCalledOnce();
    const batch = onSave.mock.calls[0][4];
    expect(batch.updatedReservations).toHaveLength(3);
    expect(batch.updatedReservations.find((row: Reservation) => row.id === second.id)).toMatchObject({ espacio: 'TATAMI', horaInicio: '14:00', horaFin: '15:00' });
    expect(batch.updatedReservations.filter((row: Reservation) => row.id !== second.id).every((row: Reservation) => row.espacio === 'SALA 3')).toBe(true);
    expect(batch.addedIds).toEqual([]);
    expect(batch.deletedIds).toBeUndefined();
  });

  it('omits occupied dates when changing the primary room of a recurring series', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const editing: Reservation = { ...source, actividadRecurrente: 'Sí', serieRecurrente: 'space-series', tipoRecurrencia: 'especificas' };
    const later = { ...editing, id: 'later-room', fecha: '2026-10-21', horaInicio: '12:00', horaFin: '13:00' };
    const occupied = { ...source, id: 'occupied-room', espacio: 'SALA 3', responsable: 'Otro vecino' };
    openForm({ editingReservation: editing, allReservations: [editing, later, occupied], onSave });
    fireEvent.change(screen.getByRole('combobox', { name: 'Espacio Requerido' }), { target: { value: 'SALA 3' } });
    const button = screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' }) as HTMLButtonElement;
    await act(async () => { fireEvent.click(button); });
    expect(onSave).toHaveBeenCalledOnce();
    const batch = onSave.mock.calls[0][4];
    expect(batch.updatedReservations).toHaveLength(1);
    expect(batch.updatedReservations[0]).toMatchObject({ id: later.id, espacio: 'SALA 3' });
    expect(batch.affectedIds).not.toContain(editing.id);
    expect(batch.deletedIds).toBeUndefined();
    expect(screen.queryByRole('heading', { name: 'Alerta de Topamiento Detectado' })).toBeNull();
  });

  it('allows non-admin users with canEditReservations permission to edit reservations directly', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    openForm({
      editingReservation: source,
      allReservations: [source],
      onSave,
      currentUser: {
        username: 'recepcion1',
        name: 'Recepción',
        role: 'Recepción',
        initials: 'R',
        avatarColor: 'teal',
        canCreateReservations: true,
        canEditReservations: true,
        canDeleteReservations: false
      }
    });
    const submitBtn = screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);
    expect(submitBtn.textContent).toContain('Guardar Cambios');
    fireEvent.change(screen.getByLabelText(/Nombre de la Actividad/), { target: { value: 'Taller actualizado' } });
    await act(async () => { fireEvent.click(submitBtn); });
    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0][4].updatedReservations[0]).toMatchObject({
      id: source.id,
      descripcion: 'Taller actualizado'
    });
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

function openForm(overrides: Partial<ComponentProps<typeof ReservationModal>> = {}) {
  const form = (updates: Partial<ComponentProps<typeof ReservationModal>> = {}) => <ReservationModal
    isOpen onClose={vi.fn()} onSave={vi.fn()} allReservations={[]}
    initialDate="2026-10-14" initialSpace="SALA 2"
    initialStartTime="10:00" initialEndTime="11:00" initialResponsable="Vecino de prueba"
    currentUser={{ username: 'test', name: 'Test', role: 'Administrador', initials: 'T', avatarColor: 'blue', canCreateReservations: true, canEditReservations: true }}
    {...overrides} {...updates}
  />;
  const view = render(form());
  return { ...view, rerenderForm: (updates: Partial<ComponentProps<typeof ReservationModal>>) => view.rerender(form(updates)) };
}

function selectStep(step: number) {
  fireEvent.click(document.getElementById(`wizard-step-tab-${step}`)!);
}

function fillActivity() {
  fireEvent.change(screen.getByLabelText(/Nombre de la Actividad/), { target: { value: 'Taller comunitario' } });
}

function expectStep(step: number) {
  expect(document.getElementById(`wizard-step-tab-${step}`)!.className).toContain('bg-blue-600');
}

describe('reservation wizard navigation', () => {
  it('keeps the activity editable and preserves it through a failed block read and retry', () => {
    const onSave = vi.fn();
    const onRetrySpaceBlocksRead = vi.fn();
    const { rerenderForm } = openForm({ onSave, areSpaceBlocksReady: false, onRetrySpaceBlocksRead });

    expect(screen.getByText(/14-10-2026 · Sala 2 · 10:00–11:00/i)).toBeTruthy();
    expect(screen.getByText(/Confirmando disponibilidad/)).toBeTruthy();
    fillActivity();

    rerenderForm({ areSpaceBlocksReady: true });
    selectStep(5);
    expectStep(5);
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Confirmar y guardar reserva de espacio' });
    expect(confirm.disabled).toBe(false);

    rerenderForm({ hasSpaceBlocksReadError: true });
    expect(confirm.disabled).toBe(true);
    fireEvent.submit(document.getElementById('reservation-modal-form')!);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetrySpaceBlocksRead).toHaveBeenCalledOnce();

    rerenderForm({ areSpaceBlocksReady: true });
    expect(confirm.disabled).toBe(false);
    selectStep(1);
    expect(screen.getByLabelText<HTMLInputElement>(/Nombre de la Actividad/).value).toBe('Taller comunitario');
  });

  it('shows the municipal unit field only when Taller Municipal is selected', () => {
    openForm();
    const activityType = screen.getByLabelText(/Tipo de actividad/);
    const unitLabel = '¿A qué dirección o departamento pertenece?';
    expect(screen.queryByLabelText(unitLabel)).toBeNull();
    fireEvent.change(activityType, { target: { value: 'TALLER MUNICIPAL' } });
    const unit = screen.getByLabelText(unitLabel);
    expect(activityType.nextElementSibling?.contains(unit)).toBe(true);
    fireEvent.change(unit, { target: { value: 'Departamento de Deportes' } });
    expect(screen.getByDisplayValue('Departamento de Deportes')).toBeTruthy();
    fireEvent.change(activityType, { target: { value: 'TALLER CCD' } });
    expect(screen.queryByLabelText(unitLabel)).toBeNull();
  });

  it.each([undefined, '', 'Dirección de Cultura'])('saves the municipal unit for a new or existing reservation (%s)', async previousUnit => {
    const onSave = vi.fn().mockResolvedValue(true);
    const editingReservation: Reservation | undefined = previousUnit === undefined ? undefined : {
      id: 'municipal-workshop', fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00',
      espacio: 'SALA 2', responsable: 'Contacto municipal', descripcion: 'Taller municipal de prueba',
      tipoActividad: 'TALLER MUNICIPAL', actividadRecurrente: 'No', unidadMunicipal: previousUnit || undefined,
    };
    openForm({ editingReservation, allReservations: editingReservation ? [editingReservation] : [], onSave });
    if (!editingReservation) {
      fireEvent.change(screen.getByLabelText(/Tipo de actividad/), { target: { value: 'TALLER MUNICIPAL' } });
      fillActivity();
    }
    const unit = screen.getByLabelText<HTMLInputElement>('¿A qué dirección o departamento pertenece?');
    expect(unit.value).toBe(previousUnit || '');
    fireEvent.change(unit, { target: { value: ' Departamento de Deportes ' } });
    if (!editingReservation) selectStep(5);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' }));
    });
    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0][0]).toMatchObject({ tipoActividad: 'TALLER MUNICIPAL', unidadMunicipal: 'Departamento de Deportes' });
    if (editingReservation) expect(onSave.mock.calls[0][0].id).toBe(editingReservation.id);
  });

  it('corrects impossible dates before review and blocks incomplete or invalid dates', () => {
    openForm(); fillActivity(); selectStep(2);
    let input = screen.getByRole('textbox', { name: 'Fecha de la reserva' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '31/11/2026' } });
    expect(input.value).toBe('30/11/2026');
    selectStep(3); expectStep(3);
    selectStep(2);
    input = screen.getByRole('textbox', { name: 'Fecha de la reserva' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '31/13/2026' } });
    selectStep(3); expectStep(2);
    fireEvent.change(input, { target: { value: '31/11/202' } });
    selectStep(5); expectStep(2);
  });
  it.each([2, 3, 5])('requires an activity before selecting step %i and preserves the current step', step => {
    openForm({ initialEndTime: '09:00', initialResponsable: '' });
    selectStep(step);
    expectStep(1);
    expect(screen.getByText(/Por favor ingresa el nombre de la actividad/)).toBeTruthy();
    expect(screen.queryByText(/Por favor ingresa el nombre de la persona/)).toBeNull();
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled();
  });

  it.each([3, 5])('requires a valid schedule before selecting step %i', step => {
    openForm({ initialEndTime: '09:00', initialResponsable: '' });
    fillActivity();
    selectStep(step);
    expectStep(1);
    expect(screen.getByText(/La hora de término .* debe ser posterior/)).toBeTruthy();
    expect(screen.queryByText(/Por favor ingresa el nombre de la actividad/)).toBeNull();
    expect(screen.queryByText(/Por favor ingresa el nombre de la persona/)).toBeNull();
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled();
    selectStep(2);
    expectStep(2);
  });

  it('requires an applicant before selecting review', () => {
    openForm({ initialResponsable: '' });
    fillActivity();
    selectStep(5);
    expectStep(1);
    expect(screen.getByText(/Por favor ingresa el nombre de la persona u organización/)).toBeTruthy();
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled();
    selectStep(3);
    expectStep(3);
  });

  it.each([2, 3, 5])('opens step %i directly with valid prerequisites and scrolls once', step => {
    openForm();
    fillActivity();
    selectStep(step);
    expectStep(step);
    expect(HTMLElement.prototype.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: 'smooth' });
    if (step === 5) expect((screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('returns freely to activity and preserves the draft while switching form modes', () => {
    openForm();
    fillActivity();
    selectStep(5);
    selectStep(1);
    expectStep(1);
    expect((screen.getByLabelText(/Nombre de la Actividad/) as HTMLInputElement).value).toBe('Taller comunitario');
    fireEvent.click(document.getElementById('toggle-wizard-mode-btn')!);
    expect((screen.getByLabelText(/Responsable \/ Solicitante/) as HTMLInputElement).value).toBe('Vecino de prueba');
    fireEvent.click(document.getElementById('toggle-wizard-mode-btn')!);
    expectStep(1);
    selectStep(5);
    expectStep(5);
  });

  it('blocks review when an entered contact is invalid', () => {
    openForm({ initialEmail: 'correo-invalido' });
    fillActivity();
    selectStep(5);
    expectStep(1);
    expect(screen.getByText(/Correo electrónico inválido/)).toBeTruthy();
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled();
  });
});


it('keeps conflicts contextual to the schedule step and preserves conflict blocking', () => {
  openForm({ allReservations: [{ id: 'occupied', descripcion: 'Horario ocupado', fecha: '2026-10-14', espacio: 'SALA 2', horaInicio: '10:00', horaFin: '11:00', responsable: 'Otra organización', tipoActividad: 'Taller', actividadRecurrente: 'No' }] });
  expect(screen.queryByText(/Este espacio está ocupado en el horario seleccionado/)).toBeNull();
  fillActivity();
  selectStep(2);
  expect(screen.getByText(/Este espacio está ocupado en el horario seleccionado/)).toBeTruthy();
  expect((document.getElementById('btn-wizard-next') as HTMLButtonElement).disabled).toBe(true);
  selectStep(5);
  expectStep(2);
});


it('opens review without saving and requires the final confirmation button', async () => {
  const save = vi.fn().mockResolvedValue(true);
  openForm({ onSave: save });
  fillActivity();
  selectStep(3);
  expect(document.getElementById("wizard-step-tab-4")).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reserva' }));
  expectStep(5);
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' })).toBeTruthy();
});

it('returns to the applicant when resources were skipped and allows adding notes from review', () => {
  const save = vi.fn();
  openForm({ onSave: save });
  fillActivity();
  selectStep(3);
  fireEvent.submit(document.getElementById('reservation-modal-form')!);
  expectStep(5);
  expect(screen.getByText(/Paso 4 de 4/)).toBeTruthy();
  expect(document.activeElement?.getAttribute("aria-current")).toBe("step");
  fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
  expectStep(3);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reserva' }));
  fireEvent.click(screen.getByRole('button', { name: 'Agregar recursos o notas' }));
  expectStep(4);
  fireEvent.change(document.getElementById('input-reserva-comentarios')!, { target: { value: 'Dejar acceso despejado' } });
  fireEvent.submit(document.getElementById('reservation-modal-form')!);
  expectStep(5);
  expect(screen.getByText(/Dejar acceso despejado/)).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});

it('keeps resources in the guided flow when the reservation requires a commitment letter', () => {
  openForm();
  fireEvent.change(screen.getByLabelText(/Tipo de actividad/), { target: { value: 'PRÉSTAMO' } });
  fillActivity();
  selectStep(3);
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente: Recursos' }));
  expectStep(4);
  expect(screen.getByText(/Paso 4 de 5/)).toBeTruthy();
});

it('validates the applicant when submitting step 3 instead of jumping to resources or saving', async () => {
  const save = vi.fn();
  openForm({ onSave: save, initialEmail: 'correo-invalido' });
  fillActivity();
  selectStep(3);
  await act(async () => { fireEvent.submit(document.getElementById('reservation-modal-form')!); });
  expectStep(3);
  expect(screen.getByRole('alert').textContent).toContain('Correo electrónico inválido');
  expect(save).not.toHaveBeenCalled();
});

describe('isSeriesHydrating & modal responsiveness', () => {
  const first: Reservation = {
    id: 'hyd-1', fecha: '2026-10-14', horaInicio: '10:00', horaFin: '11:00',
    espacio: 'SALA 2', responsable: 'Vecino', descripcion: 'Taller inicial',
    tipoActividad: 'TALLER CCD', actividadRecurrente: 'Sí', serieRecurrente: 'hyd-series',
    tipoRecurrencia: 'especificas', estado: 'activa', version: 1,
  };
  const second: Reservation = { ...first, id: 'hyd-2', fecha: '2026-10-21', horaInicio: '12:00', horaFin: '13:00' };

  it('opens immediately during series hydration, gates only series-wide submit, and reconciles without clobbering edits or falsely triggering concurrency', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const { rerenderForm } = openForm({
      editingReservation: first,
      allReservations: [first],
      isSeriesHydrating: true,
      onSave,
    });

    const overlay = document.querySelector('[role="dialog"]')!;
    expect(overlay.className).toContain('bg-slate-900/55');
    expect(overlay.className).not.toContain('backdrop-blur-xs');

    expect(screen.getByText(/Cargando sesiones de la serie/)).toBeTruthy();
    const submitBtn = screen.getByRole('button', { name: 'Confirmar y guardar reserva de espacio' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Switching to single occurrence unblocks single-item submit even while hydrating
    fireEvent.click(document.getElementById('btn-scope-single')!);
    expect(submitBtn.disabled).toBe(false);

    // Switch back to whole series and edit non-schedule field while hydrating
    fireEvent.click(document.getElementById('btn-scope-series')!);
    expect(submitBtn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Nombre de la Actividad/), { target: { value: 'Taller editado en vivo' } });

    // Finish hydration: true -> false with full series rows
    rerenderForm({
      editingReservation: first,
      allReservations: [first, second],
      isSeriesHydrating: false,
      onSave,
    });

    expect((screen.getByLabelText(/Nombre de la Actividad/) as HTMLInputElement).value).toBe('Taller editado en vivo');
    expect(screen.queryByText(/La serie cambió durante la edición/)).toBeNull();
    expect(submitBtn.disabled).toBe(false);

    await act(async () => { fireEvent.click(submitBtn); });
    expect(onSave).toHaveBeenCalledOnce();
    const batch = onSave.mock.calls[0][4];
    expect(batch.updatedReservations).toHaveLength(2);
    expect(batch.updatedReservations.every((r: Reservation) => r.descripcion === 'Taller editado en vivo')).toBe(true);
    expect(batch.updatedReservations[1]).toMatchObject({ id: second.id, horaInicio: '12:00', horaFin: '13:00' });
  });

  it('preserves in-progress schedule edits when series hydration completes', () => {
    const { rerenderForm } = openForm({
      editingReservation: first,
      allReservations: [first],
      isSeriesHydrating: true,
    });

    fireEvent.change(screen.getByRole('combobox', { name: 'Espacio Requerido' }), { target: { value: 'SALA 3' } });

    rerenderForm({
      editingReservation: first,
      allReservations: [first, second],
      isSeriesHydrating: false,
    });

    expect((screen.getByRole('combobox', { name: 'Espacio Requerido' }) as HTMLSelectElement).value).toBe('SALA 3');
    expect(screen.queryByText(/La serie cambió durante la edición/)).toBeNull();
  });
});
