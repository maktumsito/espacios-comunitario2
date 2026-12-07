import { format } from "date-fns";
import { es } from "date-fns/locale";
import { Reservation, ViewMode } from "../types";
import { timeToMinutes } from "./conflictDetector";

export const isAgendaView = (view: ViewMode) =>
  view === "calendar" || view === "daily" || view === "timeline" || view === "mobile";

export type AgendaReadState = "confirmed" | "updating" | "loading" | "error";

export function getAgendaReadState(
  confirmed: boolean,
  hasVisibleRows: boolean,
  hasError: boolean,
): AgendaReadState {
  if (hasError) return "error";
  if (confirmed) return "confirmed";
  return hasVisibleRows ? "updating" : "loading";
}

/** Count unique reservations intersecting the visible period, including overnight bookings. No I/O. */
export function getAgendaPeriodCount(
  reservations: readonly Reservation[],
  view: ViewMode,
  date: Date,
): number {
  if (!isAgendaView(view)) return reservations.length;
  const isMonth = view === "calendar";
  const period = format(date, isMonth ? "yyyy-MM" : "yyyy-MM-dd");
  const prevBoundaryDate = format(
    isMonth
      ? new Date(date.getFullYear(), date.getMonth(), 0)
      : new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1),
    "yyyy-MM-dd",
  );
  const ids = new Set<string>();

  for (let i = 0; i < reservations.length; i++) {
    const reservation = reservations[i];
    const rawFecha = reservation?.fecha;
    if (!rawFecha) continue;
    const fecha = rawFecha.length === 10 ? rawFecha : rawFecha.trim();
    if (fecha.startsWith(period)) {
      ids.add(reservation.id);
      continue;
    }
    if (fecha === prevBoundaryDate) {
      const endMin = timeToMinutes(reservation.horaFin);
      const overnight =
        Boolean(reservation.terminaDiaSiguiente) ||
        (endMin > 0 && endMin <= timeToMinutes(reservation.horaInicio));
      if (overnight) {
        ids.add(reservation.id);
      }
    }
  }
  return ids.size;
}

/**
 * Counts unique reservations intersecting the visible period using a prebuilt date index.
 * Avoids scanning all reservations on day/month navigation and tab switches.
 */
export function getAgendaPeriodCountFromIndex(
  dateIndex: Map<string, Reservation[]>,
  totalReservations: number,
  view: ViewMode,
  date: Date,
): number {
  if (!isAgendaView(view)) return totalReservations;
  if (view !== "calendar") {
    const dayKey = format(date, "yyyy-MM-dd");
    return dateIndex.get(dayKey)?.length ?? 0;
  }

  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const daysInMonth = new Date(year, month, 0).getDate();
  const monthPrefix = `${year}-${month < 10 ? "0" : ""}${month}-`;
  const ids = new Set<string>();

  for (let d = 1; d <= daysInMonth; d++) {
    const list = dateIndex.get(`${monthPrefix}${d < 10 ? "0" : ""}${d}`);
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      ids.add(list[i].id);
    }
  }
  return ids.size;
}

export function getAgendaPeriodLabel(view: ViewMode, date: Date): string {
  return isAgendaView(view)
    ? format(
        date,
        view === "calendar" ? "MMMM 'de' yyyy" : "dd 'de' MMMM 'de' yyyy",
        { locale: es },
      )
    : "datos cargados";
}
