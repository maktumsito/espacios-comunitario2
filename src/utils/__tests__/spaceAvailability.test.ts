import { expect, it } from 'vitest';
import type { Reservation, SpaceBlock, SpaceInfo } from '../../types';
import {
  computeAllRoomsDaySummary,
  computeRoomDayFreeSlots,
  filterEnabledSpaceReservations,
  formatDurationCompact,
  getDailySpaceAvailability,
  getEnabledSpaces,
  getRoomLiveStatus,
  hasEnabledSpace,
  mergeSpaceOrder,
} from '../spaceAvailability';
const room = (name: string, activo?: boolean): SpaceInfo => ({ id: name, name, activo, description: '', category: 'General', iconName: 'Layers', color: '#0284c7' });
it('treats legacy spaces as active and keeps explicit inactive entries out of choices', () => {
  const catalog = [room('SALA 2'), room('SALA 3', false), room('SALA 4', true)];
  expect(getEnabledSpaces(catalog).map(s => s.name)).toEqual(['SALA 2', 'SALA 4']);
  expect(hasEnabledSpace('sala3', catalog)).toBe(false);
});
it('keeps an active space enabled even if an inactive alias normalizes to the same name', () => {
  const catalog = [room('PATIO EXTERIOR', true), room('EXTERIOR', false)];
  expect(hasEnabledSpace('PATIO EXTERIOR', catalog)).toBe(true);
  expect(filterEnabledSpaceReservations([{ espacio: 'PATIO EXTERIOR', id: 'keep' }], catalog).map(r => r.id)).toEqual(['keep']);
});
it('hides inactive-only bookings while preserving shared bookings and their original data', () => {
  const catalog = [room('SALA 2', false), room('SALA 3')];
  const rows = [{ espacio: 'sala2', id: 'hidden' }, { espacio: 'SALA 2 / SALA 3', id: 'shared' }, { espacio: 'SALA ANTIGUA', id: 'legacy' }];
  const visible = filterEnabledSpaceReservations(rows, catalog);
  expect(visible.map(r => r.id)).toEqual(['shared', 'legacy']);
  expect(visible[0]).toBe(rows[1]);
  expect(filterEnabledSpaceReservations(rows, catalog.map(s => ({ ...s, activo: true })))).toEqual(rows);
});
it('preserves inactive spaces and their metadata during visible-column reordering', () => {
  const catalog = [room('A'), room('B', false), room('C')];
  const reordered = mergeSpaceOrder(catalog, [catalog[2], catalog[0]]);
  expect(reordered.map(s => s.id)).toEqual(['C', 'B', 'A']);
  expect(reordered[1]).toBe(catalog[1]);
  expect(mergeSpaceOrder(catalog, [])).toEqual(catalog);
});

it('lists all regular gaps across active rooms with shared bookings, overnight use and multiple maintenance blocks', () => {
  const fecha = '2026-11-10';
  const combined: Reservation = {
    id: 'combined', fecha, espacio: 'SALA 2 / SALA 3', horaInicio: '10:00', horaFin: '11:00',
    responsable: '', tipoActividad: '', descripcion: '', actividadRecurrente: 'No',
  };
  const block: SpaceBlock = {
    id: 'maintenance', espacio: 'SALA 2', fechaInicio: fecha, fechaFin: fecha, horaInicio: '11:00', horaFin: '12:00',
    activo: true, todoElDia: false, motivo: 'Mantención', descripcion: '', createdAt: '',
  };
  const results = getDailySpaceAvailability({
    fecha,
    spaces: [room('SALA 2'), room('SALA 3'), room('SALA 4'), room('SALA 5'), room('SALA 6', false)],
    reservations: [combined,
      { ...combined, id: 'overnight', fecha: '2026-11-09', espacio: 'SALA 2', horaInicio: '21:00', horaFin: '09:00', terminaDiaSiguiente: true },
      { ...combined, id: 'cancelled', espacio: 'SALA 3', horaInicio: '08:30', horaFin: '10:00', estado: 'cancelada' },
    ],
    blocks: [block,
      { ...block, id: 'second', horaInicio: '12:05', horaFin: '15:00' },
      { ...block, id: 'all-day', espacio: 'SALA 4', todoElDia: true },
    ],
  });

  expect(results.map(({ space, slots }) => [space.name, slots.map(({ startTime, endTime }) => `${startTime}-${endTime}`)])).toEqual([
    ['SALA 2', ['09:00-10:00', '12:00-12:05', '15:00-22:00']],
    ['SALA 3', ['08:30-10:00', '11:00-22:00']],
    ['SALA 4', []],
    ['SALA 5', ['08:30-22:00']],
  ]);
});

it('does not offer regular booking slots on a holiday', () => {
  const space = room('SALA 2');
  expect(getDailySpaceAvailability({ fecha: '2026-12-25', spaces: [space], reservations: [], blocks: [] }))
    .toEqual([{ space, slots: [] }]);
});

it('computes detailed room free gaps, occupancy percentage, and live status', () => {
  const fecha = '2026-11-10';
  const reservations: Reservation[] = [
    {
      id: 'r1', fecha, espacio: 'SALA 2', horaInicio: '10:00', horaFin: '12:00',
      responsable: 'Ana', tipoActividad: 'TALLER CCD', descripcion: 'Yoga', actividadRecurrente: 'No',
    },
  ];
  const blocks: SpaceBlock[] = [
    {
      id: 'b1', espacio: 'SALA 2', fechaInicio: fecha, fechaFin: fecha,
      horaInicio: '15:00', horaFin: '16:30', activo: true, todoElDia: false,
      motivo: 'Mantención', descripcion: 'Revisión', createdAt: '',
    },
  ];

  const summary = computeRoomDayFreeSlots('SALA 2', fecha, reservations, blocks);
  expect(summary.slots.map(s => `${s.startTime}-${s.endTime}`)).toEqual([
    '08:30-10:00',
    '12:00-15:00',
    '16:30-22:00',
  ]);
  expect(summary.occupiedMinutes).toBe(210);
  expect(summary.freeMinutes).toBe(600);
  expect(formatDurationCompact(90)).toBe('1h 30m');
  expect(formatDurationCompact(45)).toBe('45m');

  expect(getRoomLiveStatus('SALA 2', fecha, 9 * 60, reservations, blocks)).toMatchObject({
    status: 'free',
    untilTime: '10:00',
  });
  expect(getRoomLiveStatus('SALA 2', fecha, 10 * 60 + 30, reservations, blocks)).toMatchObject({
    status: 'occupied',
    untilTime: '12:00',
  });
  expect(getRoomLiveStatus('SALA 2', fecha, 15 * 60 + 15, reservations, blocks)).toMatchObject({
    status: 'maintenance',
    untilTime: '16:30',
  });
});

it('computeAllRoomsDaySummary matches computeRoomDayFreeSlots across shared, overnight, and blocked spaces', () => {
  const fecha = '2026-11-10';
  const catalog = [room('SALA 2'), room('SALA 3'), room('SALA 4'), room('AUDITORIO')];
  const reservations: Reservation[] = [
    {
      id: 'shared-1', fecha, espacio: 'SALA 2 / SALA 3', horaInicio: '10:00', horaFin: '11:30',
      responsable: 'Ana', tipoActividad: 'Taller', descripcion: 'Mix', actividadRecurrente: 'No', estado: 'activa',
    },
    {
      id: 'overnight-1', fecha: '2026-11-09', espacio: 'SALA 3', horaInicio: '21:00', horaFin: '09:30',
      terminaDiaSiguiente: true, responsable: 'Luis', tipoActividad: 'Ensayo', descripcion: 'Noche', actividadRecurrente: 'No', estado: 'activa',
    },
    {
      id: 'cancelled-1', fecha, espacio: 'AUDITORIO', horaInicio: '09:00', horaFin: '12:00',
      responsable: 'X', tipoActividad: 'Taller', descripcion: 'No activo', actividadRecurrente: 'No', estado: 'cancelada',
    },
  ];
  const blocks: SpaceBlock[] = [
    {
      id: 'blk-1', espacio: 'SALA 4', fechaInicio: fecha, fechaFin: fecha,
      horaInicio: '08:30', horaFin: '22:00', activo: true, todoElDia: true,
      motivo: 'Mantención', descripcion: 'Todo el día', createdAt: '',
    },
  ];

  const batch = computeAllRoomsDaySummary(catalog, fecha, reservations, blocks, { minSlotMinutes: 30 });
  for (const sp of catalog) {
    const single = computeRoomDayFreeSlots(sp.name, fecha, reservations, blocks, { minSlotMinutes: 30 });
    expect(batch.get(sp.name)).toEqual(single);
  }
});
