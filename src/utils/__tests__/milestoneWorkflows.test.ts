import { expect, it, vi } from 'vitest';
import { makeSyntheticReservation as make, SYNTHETIC_SPACES as spaces } from '../../../tests/e2e/harness/syntheticFixtures';
import { detectApplicantContradictions, detectOutdatedApplicantRecord, lookupApplicantByRut } from '../smartAutofill';
import { generateFilteredPeriodReport, generateMondayWeeklyReport } from '../periodReports';
import { buildSmartPendingTasks, deriveOperationalTimeStatus } from '../smartPendingTasks';
import { createBatchJobPlan, executeBatchJob } from '../batchAutomationRunner';
import { createBackgroundTaskQueue } from '../backgroundTaskQueue';
import { requiresPhysicalReturnConfirmation } from '../logisticsSummary';
import { buildPostCancellationSlotAlternatives } from '../slotLiberation';

it('normalizes contact formats and excludes invalid RUTs and deleted records', () => {
  const last = make('recent');
  const rows = [last, make('removed', { estado: 'eliminada', fecha: '2026-11-15' }), make('early', {fecha:'2026-10-01'})];
  expect(lookupApplicantByRut('111111111', rows)?.fecha).toBe(last.fecha);
  expect(lookupApplicantByRut('123456780', [make('bad', {rut:'123456780'})])).toBeUndefined();
  expect(detectApplicantContradictions({ ...last, telefonoContacto: '900000001' }, rows).hasContradiction).toBe(false);
  expect(detectApplicantContradictions({ ...last, emailContacto: 'nuevo@example.test' }, rows).contradictions).toEqual(['emailContacto']);
  expect(detectOutdatedApplicantRecord(last, '2027-04-13').needsReview).toBe(false);
  expect(detectOutdatedApplicantRecord(last, '2027-04-14').needsReview).toBe(true);
});

it('reports Monday through Sunday, separates actuals, filters rooms and omits contact data', () => {
  const rows = [make('before', {fecha:'2026-10-11'}), make('start', {fecha:'2026-10-12', realizada:'Sí',
    checkInRegistro:{ estado:'Sí', participantesReales:9, registradoPor:'qa', fechaHora:'2026-10-12T16:10:00Z' }}),
    make('end',{fecha:'2026-10-18', espacio:'SALA 3'}), make('after',{fecha:'2026-10-19'})];
  const weekly = generateMondayWeeklyReport(rows, spaces, '2026-10-18');
  expect(weekly.metadata).toMatchObject({startDate:'2026-10-12',endDate:'2026-10-18',recordCount:2});
  expect(weekly.totals).toMatchObject({forecast:30, actual:9});
  expect(JSON.stringify(weekly)).not.toContain(rows[0].responsable);
  const report = generateFilteredPeriodReport({reservations:rows, spaces, periodType:'personalizado',
    startDate:'2026-10-12',endDate:'2026-10-18',appliedFilters:{ espacios:['SALA 3'] }});
  expect(report.metadata.recordCount).toBe(1);
  expect(report.totals.actual).toBe(0);
});

it('requires separate confirmation for equipment even if the booking is cancelled', () => {
  const row = make('released',{estado:'cancelada', equipamientoSolicitado:[{equipmentId:'monitor',equipmentName:'Monitor',quantity:1}]});
  expect(requiresPhysicalReturnConfirmation(row)).toBe(true);
  expect(requiresPhysicalReturnConfirmation(make('empty'))).toBe(false);
  const released = buildPostCancellationSlotAlternatives(row, []);
  expect(released.freedWindows).toHaveLength(1);
  expect(buildPostCancellationSlotAlternatives(row, [make('replacement')]).freedWindows).toHaveLength(0);
  expect(released.autonomousActionTaken).toBe(false);
});

it('honors overnight end times, deduplicates and sorts tasks, and never changes the check-in', () => {
  const night = make('late',{horaInicio:'22:00',horaFin:'01:00',terminaDiaSiguiente:true});
  expect(deriveOperationalTimeStatus(night,{dateStr:'2026-10-16',timeStr:'00:30'}).elapsed).toBe(false);
  const tasks = buildSmartPendingTasks({reservations:[night, night, make('next',{fecha:'2026-10-17',cantidadParticipantes:9999})],
    today:'2026-10-16',time:'01:05',spaces});
  expect(tasks.map(t => t.reason)).toEqual(['capacity','checkin']);
  expect(night.realizada).toBe('No');
});

it('does not write during preview, rejects duplicate IDs and isolates retries by plan', async () => {
  const spec = { jobId:'qa',operationType:'edit',items:[{id:'a'},{id:'b'}],maxChunkSize:1 };
  const handler = vi.fn(async ({id}:{id:string}) => id);
  const plan = createBatchJobPlan(spec);
  expect(handler).not.toHaveBeenCalled();
  expect(() => createBatchJobPlan({...spec,items:[{id:'a'},{id:'a'}]})).toThrow();
  const stop = new AbortController();
  const previousState = await executeBatchJob(plan, handler, {signal:stop.signal,onProgress:s => {
    s.succeededIds.length = 0;
    stop.abort();
  }});
  expect(previousState.succeededIds).toEqual(['a']);
  await expect(executeBatchJob(createBatchJobPlan(spec),handler,{previousState})).rejects.toThrow();
  await executeBatchJob(plan,handler,{previousState});
  expect(handler.mock.calls.map(([item]) => item.id)).toEqual(['a','b']);
});

it('runs interactive work before queued imports, even if a task rejects', async () => {
  const q = createBackgroundTaskQueue({maxConcurrency:1});
  const order:string[] = [];
  let active = 0;
  let peak = 0;
  const work = async (name:string) => {
    peak = Math.max(peak, ++active);
    order.push(name);
    await Promise.resolve();
    active--;
    if (name === 'bad') throw new Error('test');
  };
  await Promise.allSettled([q.enqueue('low',()=>work('import')),q.enqueue('interactive',()=>work('bad')),q.enqueue('normal',()=>work('read'))]);
  expect(peak).toBe(1);
  expect(order).toEqual(['bad','read','import']);
});
