// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useReservationSaveHandler } from '../useReservationSaveHandler';
import { conversionBase as base, conversionProps } from '../../test/reservationConversionFixture';
import { buildReservationIdIndex } from '../../utils/reservationIndex';
beforeEach(()=>{localStorage.clear();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-06T15:00:00Z'));});afterEach(()=>{cleanup();vi.useRealTimers();});

it('saves a duplicate on a different day as new even when the form retains the source version', async () => {
  const save = vi.fn().mockResolvedValue(true), p = conversionProps(save);
  const duplicate = { ...base, id: 'duplicate-new', fecha: '2026-10-13' };
  p.formData = duplicate;
  p.editingReservation = { ...duplicate, fecha: base.fecha };
  p.isDuplicating = true;
  p.isEditingExisting = false;
  p.bookingMode = 'single';
  p.excludeReservationIds = [];
  p.onClose = vi.fn();
  const { result } = renderHook(() => useReservationSaveHandler(p));
  await act(() => result.current.executeSave());
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0]).toMatchObject({
    id: duplicate.id, fecha: duplicate.fecha, version: 0,
    horaInicio: base.horaInicio, horaFin: base.horaFin, espacio: base.espacio,
    responsable: base.responsable, descripcion: base.descripcion, tipoActividad: base.tipoActividad,
  });
  expect(save.mock.calls[0][1]).toBe(false);
  expect(p.onClose).toHaveBeenCalledOnce();
  expect(base.version).toBe(3);
});

it('converts a normal booking to all remaining dates after omitting conflicting days',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);
  p.allReservations=[base,{...base,id:'occupied',fecha:'2026-10-20'}];p.setShowConflictDialog=vi.fn();
  const {result}=renderHook(()=>useReservationSaveHandler(p));
  await act(()=>result.current.executeSave());expect(p.setShowConflictDialog).toHaveBeenCalledWith(true);expect(save).not.toHaveBeenCalled();
  await act(()=>result.current.executeSave(false,{bookingMode:'specific',specificDates:['2026-10-06','2026-10-13']}));
  const batch=save.mock.calls[0][4];expect(batch.updatedReservations.map((r:any)=>r.fecha)).toEqual(['2026-10-06','2026-10-13']);
  expect(batch.updatedReservations[0].id).toBe(base.id);expect(batch.updatedReservations[0].version).toBe(base.version);
  expect(batch.updatedReservations.every((r:any)=>r.actividadRecurrente==='Sí'&&r.serieRecurrente==='SER_convert-normal'&&r.totalEnSerie===2)).toBe(true);
});
it('moves the original ID to the first free date when its original day is omitted',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);const {result}=renderHook(()=>useReservationSaveHandler(p));
  await act(()=>result.current.executeSave(false,{bookingMode:'specific',specificDates:['2026-10-13','2026-10-20']}));
  const batch=save.mock.calls[0][4];expect(batch.updatedReservations[0]).toMatchObject({id:base.id,fecha:'2026-10-13',version:base.version});
  expect(batch.deletedIds).toBeUndefined();expect(batch.updatedReservations[1].id).not.toBe(base.id);
});
it('converts even when only one free occurrence remains',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);const {result}=renderHook(()=>useReservationSaveHandler(p));
  await act(()=>result.current.executeSave(false,{bookingMode:'specific',specificDates:['2026-10-13']}));
  expect(save.mock.calls[0][4].updatedReservations).toHaveLength(1);
  expect(save.mock.calls[0][4].updatedReservations[0]).toMatchObject({id:base.id,fecha:'2026-10-13',actividadRecurrente:'Sí',totalEnSerie:1});
});
it('keeps the original booking and draft when no free dates remain',async()=>{
  const save=vi.fn(),p=conversionProps(save);p.onClose=vi.fn();p.clearDraft=vi.fn();p.showFormFeedback=vi.fn();
  const {result}=renderHook(()=>useReservationSaveHandler(p));
  await act(()=>result.current.executeSave(false,{bookingMode:'specific',specificDates:[]}));
  expect(save).not.toHaveBeenCalled();expect(p.onClose).not.toHaveBeenCalled();expect(p.clearDraft).not.toHaveBeenCalled();expect(p.showFormFeedback).toHaveBeenCalled();
});
it('preserves single-occurrence edits of an existing series',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);p.editingReservation={...base,actividadRecurrente:'Sí',serieRecurrente:'existing'};p.isEditingRecurring=true;p.isEditingSingleOccurrence=true;
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  expect(save.mock.calls[0][4].updatedReservations).toHaveLength(1);expect(save.mock.calls[0][4].updatedReservations[0].serieRecurrente).toBe('existing');
});
it('keeps converted data open when persistence rejects the operation',async()=>{
  const save=vi.fn().mockResolvedValue(false),p=conversionProps(save);p.onClose=vi.fn();p.clearDraft=vi.fn();
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  expect(p.onClose).not.toHaveBeenCalled();expect(p.clearDraft).not.toHaveBeenCalled();expect(p.isSubmittingRef.current).toBe(false);
});
it('does not reintroduce omitted dates from stale holiday analysis',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);
  p.specificHolidayAnalysis={validDates:['2026-10-06','2026-10-13'],omittedHolidays:[{date:'2026-10-12',holiday:{name:'Feriado'}}]};
  const {result}=renderHook(()=>useReservationSaveHandler(p));
  await act(()=>result.current.executeSave(false,{bookingMode:'specific',specificDates:['2026-10-13']}));
  expect(save.mock.calls[0][4].updatedReservations.map((r:any)=>r.fecha)).toEqual(['2026-10-13']);
});
it('preserves date-specific schedules and a second room while converting',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);const {result}=renderHook(()=>useReservationSaveHandler(p));
  await act(()=>result.current.executeSave(false,{bookingMode:'specific',specificDates:['2026-10-13','2026-10-20'],useCustomSchedulesPerDate:true,dateSchedules:{'2026-10-13':{horaInicio:'12:00',horaFin:'13:00',espacio:'SALA 2',hasSecondSlot:true,secondEspacio:'SALA 3',secondHoraInicio:'14:00',secondHoraFin:'15:00'}}}));
  const rows=save.mock.calls[0][4].updatedReservations;expect(rows).toHaveLength(3);
  expect(rows[0]).toMatchObject({id:base.id,fecha:'2026-10-13',horaInicio:'12:00'});
  expect(rows[1]).toMatchObject({fecha:'2026-10-13',espacio:'SALA 3',horaInicio:'14:00'});
});
it('reviews and updates only pending dates, ignoring historical conflicts and maintenance',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);
  const source={...base,fecha:'2026-10-13',actividadRecurrente:'Sí',serieRecurrente:'existing'};
  const past={...source,id:'past',fecha:'2026-10-05'};
  const future={...source,id:'future',fecha:'2026-10-20'};
  p.editingReservation=source;p.formData={...source,horaInicio:'12:00',horaFin:'13:00'};
  p.isEditingRecurring=true;p.isEditingSingleOccurrence=false;p.updateScope='series';p.generateFullSeries=true;
  p.affectedReservations=[past,source,future];p.excludeReservationIds=[past.id,source.id,future.id];
  p.generatedDates=p.rawPatternDates=['2026-10-05','2026-10-13','2026-10-20'];
  p.allReservations=[past,source,future,{...past,id:'occupied-past',horaInicio:'12:00',horaFin:'13:00'}];
  p.spaceBlocks=[{id:'past-block',espacio:'SALA 2',fechaInicio:'2026-10-05',fechaFin:'2026-10-05',todoElDia:true,activo:true,motivo:'Mantención',descripcion:'Pasada',createdAt:''}];
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  expect(save).toHaveBeenCalledOnce();
  const batch=save.mock.calls[0][4];
  expect(batch.updatedReservations.map((r:any)=>r.fecha)).toEqual(['2026-10-13','2026-10-20']);
  expect(batch.updatedReservations.some((r:any)=>r.id===past.id)).toBe(false);
  expect(batch.deletedIds||[]).not.toContain(past.id);
});
it('restricts this-and-following editing to dates on or after the selected occurrence',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);
  const source={...base,fecha:'2026-10-13',actividadRecurrente:'Sí',serieRecurrente:'existing'};
  const earlier={...source,id:'earlier',fecha:'2026-10-06'},later={...source,id:'later',fecha:'2026-10-20'};
  p.editingReservation=source;p.formData=source;p.isEditingRecurring=true;p.isEditingSingleOccurrence=false;p.updateScope='future';p.generateFullSeries=true;
  p.affectedReservations=[source,later];p.excludeReservationIds=[source.id,later.id];p.allReservations=[earlier,source,later];
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  expect(save.mock.calls[0][4].updatedReservations.map((r:any)=>r.fecha)).toEqual(['2026-10-13','2026-10-20']);
});

it('preserves reviewed versions and session-specific details when editing the future of a long series', async () => {
  const save = vi.fn<Parameters<typeof useReservationSaveHandler>[0]['onSave']>().mockResolvedValue(true);
  const props = conversionProps(save);
  const series = Array.from({ length: 40 }, (_, index) => ({
    ...base,
    id: `weekly-${index}`,
    fecha: new Date(Date.UTC(2026, 9, 6 + index * 7)).toISOString().slice(0, 10),
    actividadRecurrente: 'Sí' as const,
    serieRecurrente: 'weekly',
    indiceEnSerie: index + 1,
    totalEnSerie: 40,
    responsable: `Responsable ${index}`,
    version: index + 1,
  }));
  const selected = series[10];
  const future = series.slice(10);
  const latest = series.map(row => ({ ...row, version: (row.version ?? 0) + 1 }));
  Object.assign(props, {
    editingReservation: selected,
    initialFormData: selected,
    initialReservations: series,
    formData: { ...selected, descripcion: 'Descripción actualizada' },
    scheduleChanged: false,
    isEditingRecurring: true,
    updateScope: 'future',
    affectedReservations: latest.slice(10),
    allReservations: latest,
    reservationsById: buildReservationIdIndex(latest),
    excludeReservationIds: future.map(row => row.id),
  });
  const { result } = renderHook(() => useReservationSaveHandler(props));
  await act(() => result.current.executeSave());

  expect(save).toHaveBeenCalledOnce();
  const batch = save.mock.calls[0][4];
  expect(batch?.updatedReservations.map(row => row.id)).toEqual(future.map(row => row.id));
  expect(batch?.updatedReservations.at(-1)).toMatchObject({
    descripcion: 'Descripción actualizada',
    responsable: series[39].responsable,
    indiceEnSerie: 40,
    totalEnSerie: 40,
  });
  expect(batch?.expectedVersions).toEqual(Object.fromEntries(future.map(row => [row.id, row.version])));
  expect(batch?.addedIds).toEqual([]);
  expect(batch?.deletedIds).toBeUndefined();
});

it('changes only the description without rebuilding irregular dates or copying per-session resources',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);
  const source={...base,fecha:'2026-10-13',actividadRecurrente:'Sí',serieRecurrente:'existing',indiceEnSerie:5,totalEnSerie:20,googleEventId:'google-source',cantidadParticipantes:4};
  const other={...source,id:'other',fecha:'2026-10-16',horaInicio:'14:00',horaFin:'15:00',espacio:'SALA 3',responsable:'Otra persona',cantidadParticipantes:8,googleEventId:'google-other',indiceEnSerie:6,equipamientoSolicitado:[{equipmentId:'projector',equipmentName:'Proyector',quantity:1}]};
  p.editingReservation=source;p.initialFormData=source;p.formData={...source,descripcion:'Nombre nuevo'};p.scheduleChanged=false;
  p.initialReservations=[source,other];p.isEditingRecurring=true;p.isEditingSingleOccurrence=false;p.updateScope='series';p.affectedReservations=[source,other];p.allReservations=[source,other];p.excludeReservationIds=[source.id,other.id];
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  const rows=save.mock.calls[0][4].updatedReservations;
  expect(rows).toHaveLength(2);expect(rows[1]).toMatchObject({id:'other',fecha:'2026-10-16',horaInicio:'14:00',espacio:'SALA 3',responsable:'Otra persona',cantidadParticipantes:8,descripcion:'Nombre nuevo',googleEventId:'google-other',equipamientoSolicitado:other.equipamientoSolicitado,indiceEnSerie:6,totalEnSerie:20});
  expect(save.mock.calls[0][4].deletedIds).toBeUndefined();expect(save.mock.calls[0][4].addedIds).toEqual([]);
});
it('edits only the selected second session when there are two schedules on the same date',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);
  const source={...base,fecha:'2026-10-13',actividadRecurrente:'Sí',serieRecurrente:'existing'};
  const second={...source,id:'second',horaInicio:'12:00',horaFin:'13:00',espacio:'SALA 3'};
  p.editingReservation=source;p.formData={...source,descripcion:'Actualizada'};p.initialFormData=source;
  p.isEditingRecurring=true;p.isEditingSingleOccurrence=false;p.updateScope='selected';p.bookingMode='specific';p.specificDates=[source.fecha];p.specificHolidayAnalysis={validDates:[source.fecha],omittedHolidays:[]};
  p.affectedReservations=[second];p.allReservations=[source,second];p.excludeReservationIds=[second.id];p.useCustomSchedulesPerDate=true;
  p.dateSchedules={[source.fecha]:{horaInicio:'10:00',horaFin:'11:00',espacio:'SALA 2',hasSecondSlot:true,secondHoraInicio:'14:00',secondHoraFin:'15:00',secondEspacio:'SALA 3'}};
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  const batch=save.mock.calls[0][4];expect(batch.updatedReservations).toHaveLength(1);
  expect(batch.updatedReservations[0]).toMatchObject({id:'second',horaInicio:'14:00',espacio:'SALA 3',descripcion:'Actualizada'});
  expect(batch.addedIds).toEqual([]);expect(batch.deletedIds).toBeUndefined();
});
it('checks maintenance in the actual custom second room, not the global fallback',async()=>{
  const save=vi.fn(),p=conversionProps(save);p.showFormFeedback=vi.fn();p.bookingMode='specific';p.specificDates=['2026-10-13'];p.specificHolidayAnalysis={validDates:p.specificDates,omittedHolidays:[]};
  p.useCustomSchedulesPerDate=true;p.dateSchedules={'2026-10-13':{horaInicio:'10:00',horaFin:'11:00',espacio:'SALA 2',hasSecondSlot:true,secondHoraInicio:'14:00',secondHoraFin:'15:00',secondEspacio:'SALA 3'}};
  p.singleSecondSpace='TATAMI';p.spaceBlocks=[{id:'block',espacio:'SALA 3',fechaInicio:'2026-10-13',fechaFin:'2026-10-13',todoElDia:true,motivo:'Mantención',descripcion:'Trabajo',activo:true,createdAt:''}];
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  expect(save).not.toHaveBeenCalled();expect(p.showFormFeedback).toHaveBeenCalledWith(expect.stringContaining('SALA 3'),'error');
});
it('checks maintenance after midnight and keeps the draft if the next day is blocked',async()=>{
  const save=vi.fn(),p=conversionProps(save);p.showFormFeedback=vi.fn();p.bookingMode='single';p.formData={...base,fecha:'2026-10-13',horaInicio:'23:00',horaFin:'02:00',terminaDiaSiguiente:true};
  p.timeValidation={isValid:true,startMinutes:1380,endMinutes:120,durationMinutes:180};p.isExtensionAuthorized=true;p.loanScheduleCheck={isOutsideRegularHours:true,requiresAuthorization:true};
  p.spaceBlocks=[{id:'block',espacio:'SALA 2',fechaInicio:'2026-10-14',fechaFin:'2026-10-14',todoElDia:true,motivo:'Mantención',descripcion:'Trabajo',activo:true,createdAt:''}];
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  expect(save).not.toHaveBeenCalled();expect(p.showFormFeedback).toHaveBeenCalled();expect(p.isSubmittingRef.current).toBe(false);
});
it('applies a conflict-resolution schedule even if the form schedule was initially unchanged',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);
  const source={...base,actividadRecurrente:'Sí',serieRecurrente:'existing'};
  const future={...source,id:'future',fecha:'2026-10-13'};
  p.editingReservation=source;p.initialFormData=source;p.formData=source;p.scheduleChanged=false;
  p.isEditingRecurring=true;p.isEditingSingleOccurrence=false;p.updateScope='series';p.affectedReservations=[source,future];p.allReservations=[source,future];p.excludeReservationIds=[source.id,future.id];
  const {result}=renderHook(()=>useReservationSaveHandler(p));
  await act(()=>result.current.executeSave(false,{bookingMode:'specific',specificDates:[source.fecha],useCustomSchedulesPerDate:true,dateSchedules:{[source.fecha]:{horaInicio:'12:00',horaFin:'13:00',espacio:'SALA 3'}}}));
  const batch=save.mock.calls[0][4];expect(batch.updatedReservations).toHaveLength(1);
  expect(batch.updatedReservations[0]).toMatchObject({id:source.id,horaInicio:'12:00',espacio:'SALA 3'});
  expect(batch.deletedIds).toEqual([future.id]);
});
it('retains holiday authorization when editing an existing session on the same date',async()=>{
  const save=vi.fn().mockResolvedValue(true),p=conversionProps(save);
  const source={...base,fecha:'2026-10-12',actividadRecurrente:'Sí',serieRecurrente:'existing',claveAutorizacionFeriado:'CCD'};
  p.editingReservation=source;p.formData={...source,descripcion:'Nombre nuevo'};p.bookingMode='single';p.isEditingRecurring=true;p.isEditingSingleOccurrence=true;p.updateScope='single';p.allReservations=[source];p.excludeReservationIds=[source.id];p.singleDateHolidayInfo={name:'Feriado'};
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());
  expect(save).toHaveBeenCalledOnce();expect(save.mock.calls[0][0].claveAutorizacionFeriado).toBe('CCD');
});
it('uses unique stable IDs for new occurrences even when the source ID is very long',async()=>{
  const save=vi.fn().mockResolvedValue(false),p=conversionProps(save);
  const source={...base,id:'a'.repeat(120),actividadRecurrente:'Sí',serieRecurrente:'existing',googleEventId:'old-google',cartaCompromisoDescargada:true};
  p.editingReservation=source;p.formData=source;p.isEditingRecurring=true;p.isEditingSingleOccurrence=false;p.updateScope='series';p.affectedReservations=[source];p.allReservations=[source];p.excludeReservationIds=[source.id];p.generatedDates=['2026-10-13','2026-10-20'];
  const {result}=renderHook(()=>useReservationSaveHandler(p));await act(()=>result.current.executeSave());await act(()=>result.current.executeSave());
  const rows=save.mock.calls[0][4].updatedReservations;
  expect(new Set(rows.map((r:any)=>r.id)).size).toBe(2);expect(rows.every((r:any)=>r.id.length<=128&&r.googleEventId===undefined&&r.cartaCompromisoDescargada===false)).toBe(true);
  expect(save.mock.calls[1][4].updatedReservations.map((r:any)=>r.id)).toEqual(rows.map((r:any)=>r.id));
});
