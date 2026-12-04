import { describe, expect, it, vi } from 'vitest';
import type { Reservation } from '../../types';
import { buildFilteredScheduleRows, exportFilteredSchedulePdf } from '../filteredScheduleExport';

const mocks = vi.hoisted(() => ({ table: vi.fn(), save: vi.fn() }));
vi.mock('../loadPdfLibraries', async () => {
  const { jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  return {
    loadPdfLibraries: async () => ({
      jsPDF: class extends jsPDF {
        constructor(options: any) {
          super(options);
          this.save = mocks.save;
        }
      },
      autoTable: (doc: any, options: any) => {
        mocks.table(doc, options);
        autoTable(doc, options);
      }
    })
  };
});

describe('filtered schedule PDF comments', () => {
  it.each([false, true])('renders a dedicated, wrapping comments column (personal data: %s)', async includePersonalData => {
    const reservation: Reservation = {
      id: 'comments', fecha: '2026-12-07', horaInicio: '10:00', horaFin: '11:00',
      espacio: 'SALA 2', responsable: 'Ana', tipoActividad: 'Taller', descripcion: 'Actividad de prueba',
      actividadRecurrente: 'No', comentarios: 'Primera línea & <texto>\n' + 'Preparar la sala con sillas y mesas. '.repeat(110)
    };
    const rows = buildFilteredScheduleRows([reservation], includePersonalData);
    await exportFilteredSchedulePdf(rows, {
      startDate: '2026-12-07', endDate: '2026-12-07', spaces: [], weekdays: [], includePersonalData
    });
    const [doc, options] = mocks.table.mock.calls.at(-1)!;
    expect(options.head[0].at(-1)).toBe('Comentarios');
    expect(options.body[0][3]).toBe(rows[0].actividad);
    expect(options.body[0].at(-1)).toBe(rows[0].comentarios);
    const width = Object.values(options.columnStyles).reduce((sum: number, style: any) => sum + style.cellWidth, 0);
    expect(width).toBeLessThanOrEqual(doc.internal.pageSize.getWidth() - 24 + 0.001);
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
    expect(mocks.save).toHaveBeenCalled();
  });
});
