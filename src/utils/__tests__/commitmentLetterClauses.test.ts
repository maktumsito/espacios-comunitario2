import { describe, it, expect } from 'vitest';
import {
  COMMITMENT_LETTER_OATH,
  getCommitmentLetterClauses,
  isRecurringCommitmentReservation,
} from '../commitmentLetterClauses';
import { generateCommitmentLetterPdfDoc } from '../commitmentLetterPdf';
import { autocompleteDocumentContext, renderGuardedDocumentText } from '../documentTemplates';
import type { Reservation } from '../../types';

describe('Commitment Letter - Recurring Detection & Chilean Legal Clauses', () => {
  it('treats single-date and same-day double-space reservations as non-recurring', () => {
    const single: Partial<Reservation> = {
      id: 'RSV_SINGLE',
      fecha: '2026-10-15',
      horaInicio: '10:00',
      horaFin: '12:00',
      espacio: 'SALA 1',
      actividadRecurrente: 'No',
    };
    expect(isRecurringCommitmentReservation(single)).toBe(false);

    const doubleSpaceSameDay: Partial<Reservation> = {
      id: 'RSV_DBL',
      fecha: '2026-10-15',
      horaInicio: '10:00',
      horaFin: '12:00',
      espacio: 'SALA 1',
      actividadRecurrente: 'No',
      tipoRecurrencia: 'doble_espacio',
      totalEnSerie: 2,
    };
    expect(
      isRecurringCommitmentReservation(doubleSpaceSameDay, [
        { fecha: '2026-10-15', horaInicio: '10:00', horaFin: '12:00', espacio: 'SALA 1' },
        { fecha: '2026-10-15', horaInicio: '12:00', horaFin: '14:00', espacio: 'SALA 2' },
      ])
    ).toBe(false);
  });

  it('detects recurring reservations by flag, recurrence type, series count, or multiple calendar dates', () => {
    expect(isRecurringCommitmentReservation({ actividadRecurrente: 'Sí' })).toBe(true);
    expect(isRecurringCommitmentReservation({ actividadRecurrente: 'Múltiples' })).toBe(true);
    expect(isRecurringCommitmentReservation({ tipoRecurrencia: 'semanal' })).toBe(true);
    expect(isRecurringCommitmentReservation({ totalEnSerie: 4 })).toBe(true);
    expect(
      isRecurringCommitmentReservation(
        { actividadRecurrente: 'No', fecha: '2026-10-01' },
        [
          { fecha: '2026-10-01', horaInicio: '10:00', horaFin: '12:00', espacio: 'SALA 1' },
          { fecha: '2026-10-08', horaInicio: '10:00', horaFin: '12:00', espacio: 'SALA 1' },
        ]
      )
    ).toBe(true);
  });

  it('includes 11 clauses for non-recurring reservations and adds Clause 12 exclusively for recurring ones', () => {
    const nonRecurringClauses = getCommitmentLetterClauses(false);
    const recurringClauses = getCommitmentLetterClauses(true);

    expect(nonRecurringClauses).toHaveLength(11);
    expect(nonRecurringClauses.some((c) => c.number === 12)).toBe(false);

    expect(recurringClauses).toHaveLength(12);
    const clause12 = recurringClauses[11];
    expect(clause12.number).toBe(12);
    expect(clause12.body).toContain('priorizará mantener el espacio señalado');
    expect(clause12.body).toContain('asignar otro espacio disponible');
    expect(clause12.body).toContain('suspender una o más sesiones');
    expect(clause12.body).toContain('48 horas de anticipación');
    expect(clause12.body).toContain('correo electrónico');
    expect(clause12.body).toContain('llamada telefónica');
    expect(clause12.body).toContain('WhatsApp');
    expect(clause12.body).toContain('Art. 45 Código Civil');
  });

  it('enforces rule and administrative instruction cancellation in Clause 10 across all reservations', () => {
    for (const isRecurring of [false, true]) {
      const clauses = getCommitmentLetterClauses(isRecurring);
      const clause10 = clauses.find((c) => c.number === 10);
      expect(clause10).toBeDefined();
      expect(clause10!.body).toContain('reglas establecidas en esta carta');
      expect(clause10!.body).toContain('instrucciones operativas y de seguridad impartidas por la administración');
      expect(clause10!.body).toContain('cancelar, suspender o revocar de inmediato el préstamo');
      expect(clause10!.body).toContain('la sesión en curso y/o la totalidad de las sesiones restantes de la serie');
      expect(clause10!.body).toContain('63 letras f), g) e i) Ley N° 18.695');
    }
    expect(COMMITMENT_LETTER_OATH).toContain('instrucciones impartidas por la administración');
  });

  it('uses accurate Chilean statutory citations and removes previously erroneous references', () => {
    const allText = getCommitmentLetterClauses(true)
      .map((c) => `${c.title} ${c.body}`)
      .join('\n');

    // Removed inaccurate or contradictory references
    expect(allText).not.toContain('Art. 1545');
    expect(allText).not.toContain('21.575');
    expect(allText).not.toContain('Art. 4° letra h)');
    expect(allText).not.toContain('496 N° 1 y 5');
    expect(allText).not.toContain('494 N° 3');

    // Verified Chilean legal references present
    expect(allText).toContain('Ley N° 19.419');
    expect(allText).toContain('Leyes N° 20.660 y N° 21.642');
    expect(allText).toContain('Art. 3° letra f) Ley N° 18.695');
    expect(allText).toContain('Arts. 4° letras b) y j)');
    expect(allText).toContain('63 letras f), g) e i) Ley N° 18.695');
    expect(allText).toContain('Art. 45 Código Civil');
  });

  it('keeps single-reservation PDF to 1 Oficio page and recurring PDF to 2 pages (Page 1 body + Page 2 annex)', async () => {
    const singleReservation: Partial<Reservation> = {
      id: 'RSV_SINGLE_PDF',
      fecha: '2026-10-15',
      horaInicio: '14:00',
      horaFin: '18:00',
      espacio: 'SALA 3',
      responsable: 'María Pérez González',
      rut: '12.345.678-9',
      telefonoContacto: '+56 9 8765 4321',
      emailContacto: 'maria@example.cl',
      domicilio: 'Av. Las Condes 4500',
      tipoActividad: 'PRÉSTAMO',
      descripcion: 'Reunión comunitaria de vecinos',
      actividadRecurrente: 'No',
      estado: 'activa',
    };

    const singleDoc = await generateCommitmentLetterPdfDoc(singleReservation);
    expect(singleDoc.getNumberOfPages()).toBe(1);

    const recurringReservation: Partial<Reservation> = {
      ...singleReservation,
      id: 'RSV_REC_PDF',
      actividadRecurrente: 'Sí',
      tipoRecurrencia: 'semanal',
      totalEnSerie: 4,
      descripcion: 'Taller comunitario semanal de acuarela y dibujo para vecinos del sector',
    };

    const recurringDoc = await generateCommitmentLetterPdfDoc(recurringReservation, {
      seriesScheduleItems: [
        { fecha: '2026-10-06', horaInicio: '15:00', horaFin: '17:00', espacio: 'SALA 3' },
        { fecha: '2026-10-13', horaInicio: '15:00', horaFin: '17:00', espacio: 'SALA 3' },
        { fecha: '2026-10-20', horaInicio: '15:00', horaFin: '17:00', espacio: 'SALA 3' },
        { fecha: '2026-10-27', horaInicio: '15:00', horaFin: '17:00', espacio: 'SALA 3' },
      ],
    });
    expect(recurringDoc.getNumberOfPages()).toBe(2);
  });

  it('includes recurring 48-hour condition in guarded official text only for recurring reservations', () => {
    const baseOfficial: Partial<Reservation> = {
      id: 'RSV_GUARD_1',
      estado: 'activa',
      responsable: 'Carlos Díaz',
      rut: '11.222.333-4',
      espacio: 'SALA 2',
      fecha: '2026-10-15',
      horaInicio: '10:00',
      horaFin: '12:00',
      actoAutorizaUso: 'Decreto Alcaldicio N° 1234',
      normativaUsoAplicable: 'Ordenanza de Uso de Espacios Comunitarios',
      fundamentoGratuidad: 'Art. 36 Ley N° 18.695',
      delegacionFacultades: 'Resolución DIDECO N° 45',
      autorizadoPor: 'Jefatura CCD',
    };

    const singleCtx = autocompleteDocumentContext(
      { ...baseOfficial, actividadRecurrente: 'No' },
      'carta_compromiso',
      undefined,
      { humanReviewConfirmed: true, mode: 'official' }
    );
    const singleText = renderGuardedDocumentText(singleCtx);
    expect(singleText).toContain('instrucciones impartidas por la administración');
    expect(singleText).not.toContain('48 horas de anticipación');

    const recurringCtx = autocompleteDocumentContext(
      { ...baseOfficial, actividadRecurrente: 'Sí' },
      'carta_compromiso',
      undefined,
      { humanReviewConfirmed: true, mode: 'official' }
    );
    const recurringText = renderGuardedDocumentText(recurringCtx);
    expect(recurringText).toContain('instrucciones impartidas por la administración');
    expect(recurringText).toContain('48 horas de anticipación');
    expect(recurringText).toContain('WhatsApp');
  });
});
