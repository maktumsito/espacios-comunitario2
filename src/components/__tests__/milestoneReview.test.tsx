// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { makeSyntheticReservation as make, SYNTHETIC_SPACES } from '../../../tests/e2e/harness/syntheticFixtures';
import { PeriodReview } from '../PeriodReview';
import { NormalizationReview } from '../NormalizationReview';
import { ApplicantContactSection } from '../ApplicantContactSection';
import { saveReservation } from '../../services/reservationService';

vi.mock('../../services/reservationService', () => ({saveReservation:vi.fn()}));
vi.mock('../../firebase/gateway', async importOriginal => ({
  ...await importOriginal<typeof import('../../firebase/gateway')>(), usesDataApi: () => true,
}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('previews a date, opens a task and renders a draft without writing', () => {
  const row = make('review', {telefonoContacto:''});
  const open = vi.fn();
  render(<PeriodReview reservations={[row]} spaces={SYNTHETIC_SPACES} onReviewReservation={open} />);
  fireEvent.change(screen.getByLabelText('Fecha de referencia'),{target:{value:row.fecha}});
  fireEvent.change(screen.getByRole('combobox',{name:'Período'}),{target:{value:'mensual'}});
  expect(screen.getByText(/2026-10-01 al 2026-10-31/)).toBeTruthy();
  fireEvent.click(screen.getByText(/Pendientes \(/));
  fireEvent.click(screen.getByRole('button',{name:'Revisar reserva'}));
  expect(open).toHaveBeenCalledWith(row);
  fireEvent.change(screen.getByRole('combobox',{name:'Revisión individual'}),{target:{value:row.id}});
  expect(screen.getByText(/Aviso operativo \(borrador\)/)).toBeTruthy();
  expect(saveReservation).not.toHaveBeenCalled();
});

it('preserves typed contact data and offers no silent replacement for a conflicting RUT', () => {
  const setFormData = vi.fn();
  const row = make('recent');
  render(<ApplicantContactSection formData={{rut:row.rut, emailContacto:'otro@example.test'}}
    allReservations={[row]} setFormData={setFormData} handleResponsableChange={vi.fn()}
    uniqueResponsablesList={[]} hasAutoFilledContact={false} phoneValidation={{isValid:true}}
    rutValidation={{isValid:true}} emailValidation={{isValid:true}}
    primarySpaceCapacityWarning={{hasWarning:false, recommendedCapacity:20, requestedCount:1}}
    responsibleHistoryAlert={{hasHistory:false,totalLoans:0,averageRating:0,hasCriticalIncidents:false,incidents:[]}}
    descargarCartaAlCrear={false}
    setDescargarCartaAlCrear={vi.fn()} setShowCommitmentLetterModal={vi.fn()} />);
  expect(screen.getByText(/difieren del historial/)).toBeTruthy();
  expect(screen.queryByText(/Completar campos vacíos/)).toBeNull();
  expect(setFormData).not.toHaveBeenCalled();
});

it('requires review and confirmation and commits only checked fields with the reviewed version', async () => {
  const before = make('sample', {espacio:'sala2', version:7, serieRecurrente:'serie'});
  const after = {...before, espacio:'SALA 2', serieRecurrente:undefined};
  const save = vi.mocked(saveReservation);
  save.mockResolvedValue({confirmedIds:[before.id], pendingIds:[], operationId:'op', reservations:[before], deletedIds:[]});
  render(<NormalizationReview source={{items:[{before,after,changedFields:['espacio']}],skippedInvalidIds:[]}} enabled />);
  fireEvent.click(screen.getByText(/Preparar vista previa/));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByText(/Aplicar selección/));
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/Aplicar selección/));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar aplicación' }));
  await waitFor(() => expect(screen.getByText(/1 confirmadas/)).toBeTruthy());
  expect(save).toHaveBeenCalledWith({...before, espacio:'SALA 2'},expect.objectContaining({
    expectedVersions:{sample:7},intent:'update',requireAtomic:true,
  }));
});
