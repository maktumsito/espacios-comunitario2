// @vitest-environment jsdom
import { renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useReservationSeriesState } from '../useReservationSeriesState';
import type { Reservation, UpdateScope } from '../../types';
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-06T15:00:00Z')); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const rows:Reservation[] = ['2026-10-05','2026-10-06','2026-10-07'].map((fecha,i)=>({id:`scope-${i}`,fecha,horaInicio:'10:00',horaFin:'11:00',espacio:'SALA 2',responsable:'Vecino',descripcion:'Taller',tipoActividad:'Taller',actividadRecurrente:'Sí',serieRecurrente:'series',estado:'activa'}));
it('includes only the selected past session when correcting one occurrence', () => {
  localStorage.clear();
  const { result } = renderHook(() => useReservationSeriesState({ editingReservation: rows[0], allReservations: rows, updateScope: 'single',
    rangeStartDate: '', rangeEndDate: '', selectedOccurrenceIds: new Set([rows[0].id]),
    bookingMode: 'specific', recurrenceStartDate: rows[0].fecha, recurrenceEndDate: rows[2].fecha, selectedDays: [1, 2, 3],
    specificDates: rows.map(row => row.fecha), formData: rows[0], includeHolidaysInSeries: false, holidayApprovalRequested: false }));
  expect(result.current.affectedReservations).toEqual([rows[0]]);
  expect(result.current.excludeReservationIds).toEqual([rows[0].id]);
});
it.each<UpdateScope>(['series', 'future', 'dateRange', 'selected'])('includes earlier pending sessions in the preview only for the whole series (%s)', updateScope => {
  localStorage.clear();
  const { result } = renderHook(() => useReservationSeriesState({ editingReservation: rows[2], allReservations: rows, updateScope,
    rangeStartDate: '2026-10-05', rangeEndDate: '2026-10-07', selectedOccurrenceIds: new Set(rows.map(row => row.id)),
    bookingMode: 'pattern', recurrenceStartDate: '2026-10-05', recurrenceEndDate: '2026-10-07', selectedDays: [1, 2, 3],
    specificDates: [], formData: rows[2], includeHolidaysInSeries: false, holidayApprovalRequested: false }));
  const expected = updateScope === 'series' ? ['scope-1', 'scope-2'] : ['scope-2'];
  expect(result.current.seriesReservations.map(row => row.id)).toEqual(['scope-1', 'scope-2']);
  expect(result.current.affectedReservations.map(row => row.id)).toEqual(expected);
  expect(result.current.excludeReservationIds).toEqual(expected);
  expect(result.current.rawPatternDates).toEqual(updateScope === 'series'
    ? ['2026-10-06', '2026-10-07'] : ['2026-10-07']);
});
it.each<[UpdateScope,string[]]>([['single',['scope-1']],['future',['scope-1','scope-2']],['series',['scope-1','scope-2']],['dateRange',['scope-2']],['selected',['scope-2']]])('excludes only pending occurrences affected by %s', (updateScope,ids)=> {
  localStorage.clear();
  const {result}=renderHook(()=>useReservationSeriesState({editingReservation:rows[1],allReservations:rows,updateScope,rangeStartDate:'2026-10-07',rangeEndDate:'2026-10-07',selectedOccurrenceIds:new Set(['scope-0','scope-2']),bookingMode:'pattern',recurrenceStartDate:'2026-10-05',recurrenceEndDate:'2026-10-07',selectedDays:[1,2,3],specificDates:[],formData:rows[1],includeHolidaysInSeries:false,holidayApprovalRequested:false}));
  expect(result.current.affectedReservations.map(r=>r.id)).toEqual(ids);
  expect(new Set(result.current.excludeReservationIds)).toEqual(new Set(ids));
  expect(result.current.excludeSeriesId).toBeUndefined();
});
it('omits replaced dates from regeneration even if the replacement is cancelled', () => {
  const history = rows.map(r => r.id === 'scope-1' ? { ...r, estado: 'cancelada', reemplazadaPorReservaId: 'exception' } : r);
  const { result } = renderHook(() => useReservationSeriesState({ editingReservation: rows[0], allReservations: history, updateScope: 'series', rangeStartDate: '', rangeEndDate: '', selectedOccurrenceIds: new Set(), bookingMode: 'pattern', recurrenceStartDate: '2026-10-05', recurrenceEndDate: '2026-10-07', selectedDays: [1, 2, 3], specificDates: [], formData: rows[0], includeHolidaysInSeries: false, holidayApprovalRequested: false }));
  expect(result.current.generatedDates).toEqual(['2026-10-07']);
  expect(result.current.affectedReservations.map(r => r.id)).toEqual(['scope-2']);
});
it('does not mix another series with the same activity and responsible when the target has no pending sessions',()=>{
  const archived={...rows[0],fecha:'2026-10-05',serieRecurrente:'archived'};
  const {result}=renderHook(()=>useReservationSeriesState({editingReservation:archived,allReservations:[archived,...rows],updateScope:'series',rangeStartDate:'',rangeEndDate:'',selectedOccurrenceIds:new Set(),bookingMode:'pattern',recurrenceStartDate:'2026-10-05',recurrenceEndDate:'2026-10-07',selectedDays:[1,2,3],specificDates:[],formData:archived,includeHolidaysInSeries:false,holidayApprovalRequested:false}));
  expect(result.current.seriesReservations).toEqual([]);expect(result.current.affectedReservations).toEqual([]);
});
it('limits pattern previews to a date range rather than checking the whole series',()=>{
  const {result}=renderHook(()=>useReservationSeriesState({editingReservation:rows[1],allReservations:rows,updateScope:'dateRange',rangeStartDate:'2026-10-07',rangeEndDate:'2026-10-07',selectedOccurrenceIds:new Set(),bookingMode:'pattern',recurrenceStartDate:'2026-10-05',recurrenceEndDate:'2026-10-07',selectedDays:[1,2,3],specificDates:[],formData:rows[1],includeHolidaysInSeries:false,holidayApprovalRequested:false}));
  expect(result.current.generatedDates).toEqual(['2026-10-07']);
});

it('applies future edits from editingReservation.fecha while ignoring past sessions', () => {
  const base = rows[0];
  const seriesRows: Reservation[] = [
    { ...base, id: 'p-1', fecha: '2026-10-05' },
    { ...base, id: 'p-2', fecha: '2026-10-07' },
    { ...base, id: 'p-3', fecha: '2026-10-14' },
  ];
  const { result } = renderHook(
    ({ updateScope }: { updateScope: 'series' | 'future' }) =>
      useReservationSeriesState({
        isDuplicating: false,
        editingReservation: seriesRows[1],
        formData: seriesRows[1],
        allReservations: seriesRows,
        updateScope,
        rangeStartDate: '',
        rangeEndDate: '',
        selectedOccurrenceIds: new Set(),
        bookingMode: 'pattern',
        recurrenceStartDate: '2026-10-05',
        recurrenceEndDate: '2026-10-14',
        selectedDays: [1, 3],
        specificDates: [],
        includeHolidaysInSeries: false,
        holidayApprovalRequested: false,
      }),
    { initialProps: { updateScope: 'series' as 'series' | 'future' } }
  );

  expect(result.current.seriesReservations.map(r => r.id)).toEqual(['p-2', 'p-3']);
  expect(result.current.affectedReservations.map(r => r.id)).toEqual(['p-2', 'p-3']);
});
