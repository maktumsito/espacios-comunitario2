import { useEffect, useMemo, useState } from 'react';
import type { EquipmentItem, Reservation, SpaceBlock, SpaceInfo } from '../types';
import { getChileDateTimeParts } from '../utils/dateUtils';
import { generateFilteredPeriodReport, generateMondayWeeklyReport } from '../utils/periodReports';
import { buildLogisticsSummary, requiresPhysicalReturnConfirmation } from '../utils/logisticsSummary';
import { buildSmartPendingTasks } from '../utils/smartPendingTasks';
import { renderDocumentTemplatePreview } from '../utils/documentTemplates';
import { buildPostCancellationSlotAlternatives } from '../utils/slotLiberation';
import { addCalendarDaysIsoPure } from '../utils/reservationMetrics';

export interface ReviewProps {
  reservations: Reservation[];
  spaces: SpaceInfo[];
  spaceBlocks?: SpaceBlock[];
  equipment?: EquipmentItem[];
  onReviewReservation?: (row: Reservation) => void;
  hasActiveFilters?: boolean;
}

function monthBounds(anchor: string) {
  const startDate = anchor.slice(0,7) + '-01';
  const next = new Date(startDate + 'T12:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { startDate, endDate: addCalendarDaysIsoPure(next.toISOString().slice(0,10), -1) };
}

export function PeriodReview({ reservations, spaces, equipment, spaceBlocks, onReviewReservation, hasActiveFilters }: ReviewProps) {
  const [clock, setClock] = useState(() => getChileDateTimeParts());
  const [date, setDate] = useState(clock.dateStr);
  const [period, setPeriod] = useState<'diario'|'semanal'|'mensual'>('semanal');
  const [selected, setSelected] = useState('');
  useEffect(() => {
    const timer = setInterval(() => setClock(getChileDateTimeParts()), 60000);
    return () => clearInterval(timer);
  }, []);
  const review = useMemo(() => {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '0001-01-01' || date > '9999-11-30') return;
    const report = period === 'semanal' ? generateMondayWeeklyReport(reservations, spaces, date) :
      generateFilteredPeriodReport({ reservations, spaces, periodType: period,
        ...(period === 'mensual' ? monthBounds(date) : { startDate: date, endDate: date }) });
    const { startDate, endDate } = report.metadata;
    const rows = reservations.filter(r => r.fecha >= startDate && r.fecha <= endDate);
    const logistics = buildLogisticsSummary(rows, { spaces, equipmentCatalog: equipment, startDate, endDate });
    return { report, rows, logistics, byId: new Map(rows.map(r => [r.id, r])) };
  }, [reservations, spaces, date, period, equipment]);
  const tasks = useMemo(() => review ? buildSmartPendingTasks({ reservations, spaces, spaceBlocks,
    today: clock.dateStr, time: clock.timeStr }).filter(t => review.byId.has(t.targetReservationId)) : [],
    [review, reservations, spaces, spaceBlocks, clock]);
  const row = review?.byId.get(selected);
  const released = useMemo(() => row?.estado === 'cancelada' && !hasActiveFilters ?
    buildPostCancellationSlotAlternatives(row, reservations, { spaces, spaceBlocks }) : undefined,
    [row, reservations, spaces, spaceBlocks, hasActiveFilters]);
  const button = 'min-h-11 rounded-lg border border-[var(--border-control)] bg-white px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 transition motion-reduce:transition-none cursor-pointer';
  return <div className="space-y-3 text-sm text-slate-800">
    <div className="flex flex-wrap gap-3">
      <label>Período <select className={button} value={period} onChange={e => setPeriod(e.target.value as typeof period)}>
        <option value="diario">Día</option><option value="semanal">Semana</option><option value="mensual">Mes</option>
      </select></label>
      <label>Fecha de referencia <input type="date" className={button} value={date} onChange={e => setDate(e.target.value)} /></label>
    </div>
    {review && <>
      <p>{review.report.metadata.startDate} al {review.report.metadata.endDate} · {review.report.metadata.generatedAtSantiago} · America/Santiago</p>
      <p>{hasActiveFilters ? 'Se aplican los filtros actuales.' : 'Sin filtros adicionales.'} Solo incluye reservas cargadas.</p>
      <p className="rounded-lg bg-blue-50 p-3">{review.report.totals.active} reservas activas · {review.report.totals.completed} realizadas · {review.report.totals.forecast} participantes previstos · {review.report.totals.actual} registrados</p>
      <details><summary className="cursor-pointer py-2 font-semibold">Pendientes ({tasks.length})</summary>
        <ul>{tasks.map(task => <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 border-t py-2">
          <span>{task.date} · {review.byId.get(task.targetReservationId)?.espacio} · {task.recommendedAction} · Prioridad {task.importance}</span>
          {onReviewReservation && <button type="button" className={button} onClick={() => onReviewReservation(review.byId.get(task.targetReservationId)!)}>Revisar reserva</button>}
        </li>)}</ul>
      </details>
      <details><summary className="cursor-pointer py-2 font-semibold">Preparación y equipos ({review.logistics.prepItems.length})</summary>
        {review.logistics.prepItems.map(item => <div key={item.reservationId} className="border-t py-2">
          <strong>{item.fechaFormateada} · {item.horaInicio}–{item.horaFin} · {item.espacio}</strong>
          <p>{item.actividad} · {item.montaje.label} {item.montaje.instrucciones}</p>
          <p>{item.equipamiento.map(e => e.quantity + ' × ' + e.equipmentName).join(', ')}</p>
        </div>)}
        {review.logistics.pendingAlerts.map(a => <p key={a.id}>{a.message} {a.suggestedAction}</p>)}
      </details>
      {!!review.rows.length && <label className="block">Revisión individual
        <select className={button + ' block w-full'} value={row?.id ?? ''} onChange={e => setSelected(e.target.value)}>
          <option value="">Seleccionar reserva</option>
          {review.rows.map(r => <option key={r.id} value={r.id}>{r.fecha} · {r.horaInicio} · {r.espacio} · {r.descripcion}</option>)}
        </select>
      </label>}
      {row && (row.estado === 'cancelada' ? <div>
        {requiresPhysicalReturnConfirmation(row) && <p>Verifica la devolución física de equipos antes de cerrar la entrega.</p>}
        {released?.freedWindows.map(w => <p key={w.fecha+w.espacio+w.startTime}>Tramo cancelado {w.espacio} · {w.startTime}–{w.endTime}. Verifica la disponibilidad antes de reservar.</p>)}
      </div> : <pre className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3">{renderDocumentTemplatePreview('AVISO_OPERATIVO', row).content}</pre>)}
    </>}
  </div>;
}
