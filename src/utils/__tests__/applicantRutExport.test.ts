import { describe, expect, it } from 'vitest';
import type { Reservation } from '../../types';
import {
  buildApplicantRutCsv,
  buildApplicantRutPlainText,
  extractApplicantNamesWithRut,
  isWorkshopOrMunicipalReservation,
} from '../applicantRutExport';

const makeReservation = (overrides: Partial<Reservation>): Reservation => ({
  id: 'res-1',
  fecha: '2026-11-10',
  horaInicio: '10:00',
  horaFin: '12:00',
  espacio: 'SALA 2',
  responsable: 'María Pérez',
  rut: '12.345.678-5',
  tipoActividad: 'PRÉSTAMO',
  descripcion: 'Reunión vecinal',
  actividadRecurrente: 'No',
  estado: 'activa',
  ...overrides,
});

describe('applicantRutExport', () => {
  it('excludes workshops and municipal activities while keeping personal/community bookings', () => {
    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'TALLER CCD' })).toBe(true);
    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'TALLER MUNICIPAL' })).toBe(true);
    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'TALLER JJV' })).toBe(true);
    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'ACTIVIDAD MUNICIPAL' })).toBe(true);
    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'PRÉSTAMO', tipoPrestamo: 'Evento Municipal' })).toBe(true);

    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'PRÉSTAMO' })).toBe(false);
    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'ENSAYO' })).toBe(false);
    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'CUMPLEAÑOS' })).toBe(false);
    expect(isWorkshopOrMunicipalReservation({ tipoActividad: 'OTROS' })).toBe(false);
  });

  it('extracts unique people with RUT, skips missing RUTs, and excludes workshops/municipal/deleted', () => {
    const data: Reservation[] = [
      makeReservation({ id: '1', responsable: 'Ana', rut: '12345678-5', tipoActividad: 'PRÉSTAMO' }),
      makeReservation({ id: '2', responsable: 'Ana María González', rut: '12.345.678-5', tipoActividad: 'CUMPLEAÑOS' }),
      makeReservation({ id: '3', responsable: 'Carlos Soto', rut: '11.111.111-1', tipoActividad: 'ENSAYO' }),
      makeReservation({ id: '4', responsable: 'Sin Rut', rut: '', tipoActividad: 'PRÉSTAMO' }),
      makeReservation({ id: '5', responsable: 'Profesor Taller', rut: '9.876.545-K', tipoActividad: 'TALLER CCD' }),
      makeReservation({ id: '6', responsable: 'Funcionario Muni', rut: '8.765.432-1', tipoActividad: 'ACTIVIDAD MUNICIPAL' }),
      makeReservation({ id: '7', responsable: 'Eliminada', rut: '7.654.321-0', tipoActividad: 'PRÉSTAMO', estado: 'eliminada' }),
      makeReservation({ id: '8', responsable: 'Cancelada', rut: '6.543.210-K', tipoActividad: 'PRÉSTAMO', estado: 'cancelada' }),
    ];

    const uniqueResult = extractApplicantNamesWithRut(data);
    expect(uniqueResult.records).toEqual([
      { nombre: 'Ana María González', rut: '12.345.678-5', rutKey: '123456785', reservasCount: 2 },
      { nombre: 'Carlos Soto', rut: '11.111.111-1', rutKey: '111111111', reservasCount: 1 },
    ]);
    expect(uniqueResult.excludedWorkshopsOrMunicipalCount).toBe(2);
    expect(uniqueResult.skippedWithoutRutCount).toBe(1);
    expect(uniqueResult.matchingReservationsCount).toBe(3);

    const allMode = extractApplicantNamesWithRut(data, { mode: 'all', excludeCancelledOrRejected: false });
    expect(allMode.records.map((r) => [r.nombre, r.rut])).toEqual([
      ['Ana', '12.345.678-5'],
      ['Ana María González', '12.345.678-5'],
      ['Cancelada', '6.543.210-K'],
      ['Carlos Soto', '11.111.111-1'],
    ]);
  });

  it('builds strictly 2-column CSV (Nombre;RUT) and tab-separated text safely', () => {
    const rows = [
      { nombre: 'Ana María González', rut: '12.345.678-5' },
      { nombre: '=CMD()', rut: '11.111.111-1' },
    ];

    const csv = buildApplicantRutCsv(rows, ';');
    expect(csv.startsWith('\uFEFFNombre;RUT\r\n')).toBe(true);
    expect(csv).toContain('Ana María González;12.345.678-5');
    expect(csv).toContain("\"'=CMD()\";11.111.111-1");

    const plain = buildApplicantRutPlainText(rows);
    expect(plain).toBe('Ana María González\t12.345.678-5\n=CMD()\t11.111.111-1');
  });
});
