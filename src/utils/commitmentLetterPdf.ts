import type { jsPDF } from 'jspdf';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import { loadPdfLibraries } from './loadPdfLibraries';
import type { Reservation } from '../types';
import type { AuthUser } from '../services/authService';
import { formatDocumentFolioPure } from './documentTemplates';
import {
  formatIsoToSlashDatePure,
  getSantiagoLocalDateStringPure,
  parseIsoCalendarUtcMsPure,
} from './reservationMetrics';
import { formatDateDDMMYYYY, getDayOfWeekFromDateString } from './dateUtils';
import { getRecommendedSpaceCapacity } from './validationUtils';
import {
  COMMITMENT_LETTER_OATH,
  getCommitmentLetterClauses,
  isRecurringCommitmentReservation,
} from './commitmentLetterClauses';

export interface CommitmentScheduleSlot {
  fecha: string;
  horaInicio: string;
  horaFin: string;
  espacio: string;
}

export interface CommitmentLetterOptions {
  seriesScheduleItems?: CommitmentScheduleSlot[];
  allReservations?: Reservation[];
  isDraft?: boolean;
  humanReviewConfirmed?: boolean;
  requireOfficialEmission?: boolean;
  actor?: Partial<AuthUser> | null;
}

function formatSpanishDatePartsUtc(dateStr: string, includeYearPreposition = true): string {
  const utcMs = parseIsoCalendarUtcMsPure(dateStr);
  if (utcMs === null) return formatIsoToSlashDatePure(dateStr);
  const date = new Date(utcMs);
  try {
    const parts = new Intl.DateTimeFormat('es-CL', {
      timeZone: 'UTC',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    const weekday = get('weekday');
    const day = get('day');
    const month = get('month');
    const year = get('year');
    if (weekday && day && month && year) {
      return includeYearPreposition
        ? `${weekday} ${day} de ${month} de ${year}`
        : `${weekday} ${day} de ${month}, ${year}`;
    }
  } catch {
    // fallback below
  }
  return formatIsoToSlashDatePure(dateStr);
}

/**
 * Safely formats a 'YYYY-MM-DD' or date string to full Spanish date with weekday
 * (e.g., 'viernes 4 de septiembre de 2026') without timezone drift.
 */
export function formatFechaConDiaEsp(dateStr?: string): string {
  if (!dateStr) return '';
  const clean = dateStr.split('T')[0].trim();
  return formatSpanishDatePartsUtc(clean, true);
}

/**
 * Determines if a reservation activity or loan type requires / activates the Carta de Compromiso by default.
 * Eligible types: únicamente PRÉSTAMO o CUMPLEAÑOS.
 */
export function isCommitmentLetterEligible(tipoActividad?: string, tipoPrestamo?: string): boolean {
  const normalize = (val?: string) =>
    (val || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

  const combined = `${normalize(tipoActividad)} ${normalize(tipoPrestamo)}`;
  if (!combined.trim()) return false;

  const allowedKeywords = ['prestamo', 'cumplean'];
  return allowedKeywords.some((keyword) => combined.includes(keyword));
}

/**
 * Determines if the Carta de Compromiso is active for a reservation,
 * either by default (préstamo o cumpleaños) or explicitly activated via 1-click (requiereCartaCompromiso = true).
 */
export function isCommitmentLetterActive(
  reserva?: { tipoActividad?: string; tipoPrestamo?: string; requiereCartaCompromiso?: boolean } | null
): boolean {
  if (!reserva) return false;
  if (reserva.requiereCartaCompromiso) return true;
  return isCommitmentLetterEligible(reserva.tipoActividad, reserva.tipoPrestamo);
}

export function formatCommitmentFolio(id?: string, dateStr?: string): string {
  return formatDocumentFolioPure(id, dateStr);
}

export function extractScheduleSlots(
  reservation: Partial<Reservation>,
  options?: CommitmentLetterOptions
): CommitmentScheduleSlot[] {
  if (options?.seriesScheduleItems && options.seriesScheduleItems.length > 0) {
    return [...options.seriesScheduleItems].sort((a, b) => {
      if (a.fecha !== b.fecha) return a.fecha.localeCompare(b.fecha);
      return (a.horaInicio || '').localeCompare(b.horaInicio || '');
    });
  }

  // 1. Match by serieRecurrente / recurrenteId across all reservations
  const sId = reservation.serieRecurrente || reservation.recurrenteId;
  if (sId && options?.allReservations && options.allReservations.length > 0) {
    const matches = options.allReservations.filter(
      (r) => r.serieRecurrente === sId || r.recurrenteId === sId
    );
    if (matches.length > 0) {
      return matches
        .map((r) => ({
          fecha: r.fecha,
          horaInicio: r.horaInicio || '10:00',
          horaFin: r.horaFin || '12:00',
          espacio: r.espacio || 'ESPACIO'
        }))
        .sort((a, b) => {
          if (a.fecha !== b.fecha) return a.fecha.localeCompare(b.fecha);
          return (a.horaInicio || '').localeCompare(b.horaInicio || '');
        });
    }
  }

  // 2. Sibling lookup for single-day multi-space reservations in allReservations
  if (options?.allReservations && options.allReservations.length > 0 && reservation.fecha) {
    const respLower = String(reservation.responsable ?? '').trim().toLowerCase();
    const isMultiSpaceCandidate =
      reservation.tipoRecurrencia === 'doble_espacio' ||
      reservation.totalEnSerie === 2 ||
      (typeof reservation.espacio === 'string' && (reservation.espacio.includes('/') || reservation.espacio.includes(',')));

    if (isMultiSpaceCandidate && respLower) {
      const siblingMatches = options.allReservations.filter((r) => {
        if (r.fecha !== reservation.fecha) return false;
        const rResp = (r.responsable || '').trim().toLowerCase();
        if (rResp !== respLower) return false;
        return (
          r.id === reservation.id ||
          r.tipoRecurrencia === 'doble_espacio' ||
          r.totalEnSerie === 2 ||
          (r.createdAt && reservation.createdAt && Math.abs(new Date(r.createdAt).getTime() - new Date(reservation.createdAt).getTime()) < 60000)
        );
      });

      if (siblingMatches.length > 1) {
        return siblingMatches
          .map((r) => ({
            fecha: r.fecha,
            horaInicio: r.horaInicio || '10:00',
            horaFin: r.horaFin || '12:00',
            espacio: r.espacio || 'ESPACIO'
          }))
          .sort((a, b) => {
            if (a.fecha !== b.fecha) return a.fecha.localeCompare(b.fecha);
            return (a.horaInicio || '').localeCompare(b.horaInicio || '');
          });
      }
    }
  }

  // 3. Direct second space fields on the reservation object
  const anyRes = reservation as any;
  const rawSecondSpace = anyRes?.secondEspacio || anyRes?.segundoEspacio;
  if (rawSecondSpace && typeof rawSecondSpace === 'string' && rawSecondSpace.trim()) {
    const secEsp = rawSecondSpace.trim();
    const baseEsp = (reservation.espacio || 'ESPACIO').split(/[/,]/)[0].trim();
    const s1Start = reservation.horaInicio || '10:00';
    const s1End = reservation.horaFin || '12:00';
    const s2Start = anyRes?.secondHoraInicio || anyRes?.segundoHoraInicio || reservation.horaFin || '11:00';
    const s2End = anyRes?.secondHoraFin || anyRes?.segundoHoraFin || '12:00';
    const dateStr = reservation.fecha || getSantiagoLocalDateStringPure();
    return [
      {
        fecha: dateStr,
        horaInicio: s1Start,
        horaFin: s1End,
        espacio: baseEsp
      },
      {
        fecha: dateStr,
        horaInicio: s2Start,
        horaFin: s2End,
        espacio: secEsp
      }
    ];
  }

  // 4. Combined space string like "SALA 1 / SALA 2"
  if (reservation.espacio && (reservation.espacio.includes('/') || reservation.espacio.includes(','))) {
    const parts = reservation.espacio.split(/[/,]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      const dateStr = reservation.fecha || getSantiagoLocalDateStringPure();
      return parts.map((p) => ({
        fecha: dateStr,
        horaInicio: reservation.horaInicio || '10:00',
        horaFin: reservation.horaFin || '12:00',
        espacio: p
      }));
    }
  }

  // Fallback to single slot
  return [
    {
      fecha: reservation.fecha || format(new Date(), 'yyyy-MM-dd'),
      horaInicio: reservation.horaInicio || '10:00',
      horaFin: reservation.horaFin || '12:00',
      espacio: reservation.espacio || 'ESPACIO'
    }
  ];
}

export interface CommitmentDateRangeSummary {
  isMultiSlot: boolean;
  startDate: string;
  endDate: string;
  formattedStart: string;
  formattedEnd: string;
  formattedRange: string;
  formattedDateWithDay: string;
  totalSessions: number;
  daysAndHoursText: string;
  uniqueSpacesText: string;
  daySummaries: {
    dayName: string;
    dayNum: number;
    horaInicio: string;
    horaFin: string;
    espacio: string;
    count: number;
  }[];
  slots: CommitmentScheduleSlot[];
}

export function computeCommitmentDateRangeAndDays(
  slots: CommitmentScheduleSlot[],
  reservation: Partial<Reservation>
): CommitmentDateRangeSummary {
  const effectiveSlots = slots.length > 0 ? slots : extractScheduleSlots(reservation);
  const sortedSlots = [...effectiveSlots].sort((a, b) => {
    if (a.fecha !== b.fecha) return a.fecha.localeCompare(b.fecha);
    return (a.horaInicio || '').localeCompare(b.horaInicio || '');
  });

  const startDate = sortedSlots[0]?.fecha || reservation.fecha || format(new Date(), 'yyyy-MM-dd');
  const endDate = sortedSlots[sortedSlots.length - 1]?.fecha || startDate;
  const isMultiSlot = sortedSlots.length > 1;
  const isSameDay = startDate === endDate;

  const formattedStart = formatDateDDMMYYYY(startDate);
  const formattedEnd = formatDateDDMMYYYY(endDate);

  const formattedRange = !isSameDay && isMultiSlot
    ? `Desde el ${formattedStart} hasta el ${formattedEnd}`
    : `Fecha: ${formattedStart}`;

  const formattedDateWithDay = formatFechaConDiaEsp(startDate);

  // Group by day of week, preserving all distinct schedule segments per day
  const dayMap = new Map<number, { dayName: string; dayNum: number; slots: CommitmentScheduleSlot[] }>();
  const spacesSet = new Set<string>();

  sortedSlots.forEach((slot) => {
    const dayNum = getDayOfWeekFromDateString(slot.fecha);
    let dayName = '';
    const cleanSlotDate = (slot.fecha || '').split('T')[0];
    const parts = cleanSlotDate.split('-');
    if (parts.length === 3) {
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const d = parseInt(parts[2], 10);
      if (!isNaN(y) && !isNaN(m) && !isNaN(d)) {
        dayName = format(new Date(y, m, d, 12, 0, 0), 'EEEE', { locale: es });
      }
    }
    if (!dayName) {
      dayName = `Día ${dayNum}`;
    }

    if (slot.espacio) {
      const partsEsp = slot.espacio.split(/[/,]/).map((s) => s.trim().toUpperCase()).filter(Boolean);
      partsEsp.forEach((p) => spacesSet.add(p));
    }

    if (!dayMap.has(dayNum)) {
      dayMap.set(dayNum, {
        dayName,
        dayNum,
        slots: [slot]
      });
    } else {
      const entry = dayMap.get(dayNum)!;
      entry.slots.push(slot);
    }
  });

  // Also harvest any combined spaces in reservation.espacio
  if (reservation.espacio) {
    const partsEsp = reservation.espacio.split(/[/,]/).map((s) => s.trim().toUpperCase()).filter(Boolean);
    partsEsp.forEach((p) => spacesSet.add(p));
  }

  const sortedDayEntries = Array.from(dayMap.values()).sort((a, b) => a.dayNum - b.dayNum);

  let daysAndHoursText = '';
  if (isSameDay && sortedSlots.length > 1) {
    // Single day with multiple slots / spaces
    const allSameHours = sortedSlots.every(
      (s) => s.horaInicio === sortedSlots[0].horaInicio && s.horaFin === sortedSlots[0].horaFin
    );
    if (allSameHours) {
      daysAndHoursText = `${sortedSlots[0].horaInicio} a ${sortedSlots[0].horaFin} hrs.`;
    } else {
      daysAndHoursText = sortedSlots
        .map((s) => `${s.horaInicio} a ${s.horaFin} hrs. (${s.espacio})`)
        .join(' / ');
    }
  } else if (sortedDayEntries.length > 0) {
    daysAndHoursText = sortedDayEntries
      .map((d) => {
        const uniqueTimesInDay = d.slots.filter(
          (s, idx, arr) =>
            arr.findIndex(
              (x) => x.horaInicio === s.horaInicio && x.horaFin === s.horaFin && x.espacio === s.espacio
            ) === idx
        );
        const allSameInDay = uniqueTimesInDay.every(
          (s) => s.horaInicio === uniqueTimesInDay[0].horaInicio && s.horaFin === uniqueTimesInDay[0].horaFin
        );
        if (allSameInDay && uniqueTimesInDay.length > 0) {
          return `${d.dayName} (${uniqueTimesInDay[0].horaInicio} a ${uniqueTimesInDay[0].horaFin} hrs.)`;
        }
        const timesStr = uniqueTimesInDay
          .map((s) => `${s.horaInicio} a ${s.horaFin} hrs. (${s.espacio})`)
          .join(' / ');
        return `${d.dayName} (${timesStr})`;
      })
      .join(', ');
  }

  const uniqueSpacesText =
    Array.from(spacesSet).join(' / ') || (reservation.espacio || 'ESPACIO').toUpperCase();

  const daySummaries = sortedDayEntries.map((d) => ({
    dayName: d.dayName,
    dayNum: d.dayNum,
    horaInicio: d.slots[0]?.horaInicio || '10:00',
    horaFin: d.slots[0]?.horaFin || '12:00',
    espacio: d.slots.map((s) => s.espacio).join(' / '),
    count: d.slots.length
  }));

  return {
    isMultiSlot,
    startDate,
    endDate,
    formattedStart,
    formattedEnd,
    formattedRange,
    formattedDateWithDay,
    totalSessions: sortedSlots.length,
    daysAndHoursText: daysAndHoursText || `${reservation.horaInicio || '14:00'} a ${reservation.horaFin || '22:00'} hrs.`,
    uniqueSpacesText,
    daySummaries,
    slots: sortedSlots
  };
}

export interface CommitmentPoint2Details {
  fechaDiaStr: string;
  horarioStr: string;
  espacioStr: string;
  modalidadStr: string;
  aforoStr: string;
  propositoStr: string;
}

/**
 * Computes all 6 fields of Section 2 ('DETALLES DEL ESPACIO Y HORARIO AUTORIZADO')
 * fully populated and styled from the reservation data entered by the user.
 */
export function computeCommitmentPoint2Details(
  reservation: Partial<Reservation>,
  rangeInfo: CommitmentDateRangeSummary
): CommitmentPoint2Details {
  const isMultiSlot = rangeInfo.isMultiSlot;
  const isSameDay = rangeInfo.startDate === rangeInfo.endDate;

  // 1. FECHA Y DÍA
  let fechaDiaStr = '';
  if (isMultiSlot && !isSameDay) {
    const sessionsLabel = `${rangeInfo.totalSessions} ${rangeInfo.totalSessions === 1 ? 'SESIÓN' : 'SESIONES'}`;
    fechaDiaStr = `${rangeInfo.formattedRange.toUpperCase()} (${sessionsLabel})`;
  } else {
    const singleDateFormatted = formatFechaConDiaEsp(reservation.fecha || rangeInfo.startDate);
    fechaDiaStr = singleDateFormatted ? singleDateFormatted.toUpperCase() : rangeInfo.formattedStart.toUpperCase();
  }

  // 2. HORARIO AUTORIZADO
  let horarioStr = '';
  if (rangeInfo.daysAndHoursText) {
    horarioStr = rangeInfo.daysAndHoursText.toUpperCase();
  } else {
    const hInicio = (reservation.horaInicio || '14:00').trim();
    const hFin = (reservation.horaFin || '22:00').trim();
    horarioStr = `${hInicio} A ${hFin} HRS.`;
  }

  // 3. ESPACIO ASIGNADO
  let espacioStr = '';
  if (rangeInfo.uniqueSpacesText) {
    espacioStr = rangeInfo.uniqueSpacesText.trim().toUpperCase();
  } else {
    espacioStr = (reservation.espacio || 'SALA 3').trim().toUpperCase();
  }

  // 4. TIPO DE ACTIVIDAD
  const modalidadStr = String(reservation.tipoActividad ?? '').trim().toUpperCase();

  // 5. AFORO ESTIMADO
  let aforoStr = '';
  if (typeof reservation.cantidadParticipantes === 'number' && reservation.cantidadParticipantes > 0) {
    aforoStr = reservation.cantidadParticipantes === 1
      ? '1 PERSONA'
      : `${reservation.cantidadParticipantes} PERSONAS`;
  } else if (reservation.espacio) {
    const recCap = getRecommendedSpaceCapacity(reservation.espacio);
    aforoStr = recCap ? `SEGÚN CAPACIDAD DEL ESPACIO (${recCap} PERSONAS MÁX)` : 'SEGÚN CAPACIDAD DEL ESPACIO';
  } else {
    aforoStr = 'SEGÚN CAPACIDAD';
  }

  // 6. PROPÓSITO / EVENTO
  let propositoStr = '';
  const desc = (reservation.descripcion || '').trim();
  const tipoAct = (reservation.tipoActividad || '').trim();
  if (desc && tipoAct) {
    if (desc.toLowerCase().includes(tipoAct.toLowerCase())) {
      propositoStr = desc.toUpperCase();
    } else {
      propositoStr = `${tipoAct.toUpperCase()} — ${desc.toUpperCase()}`;
    }
  } else if (desc) {
    propositoStr = desc.toUpperCase();
  } else if (tipoAct) {
    propositoStr = tipoAct.toUpperCase();
  } else {
    propositoStr = 'USO AUTORIZADO DE ESPACIO';
  }

  return {
    fechaDiaStr,
    horarioStr,
    espacioStr,
    modalidadStr,
    aforoStr,
    propositoStr
  };
}

export async function generateCommitmentLetterPdfDoc(
  reservation: Partial<Reservation>,
  options?: CommitmentLetterOptions
): Promise<jsPDF> {
  const { jsPDF, autoTable } = await loadPdfLibraries();
  // 8.5 x 13 inches = 215.9 mm x 330.2 mm (Tamaño Oficio / Folio tradicional chileno)
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [215.9, 330.2]
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 11;
  const contentWidth = pageWidth - margin * 2;

  const folioNumber = formatCommitmentFolio(reservation.id, reservation.fecha);
  const slots = extractScheduleSlots(reservation, options);
  const rangeInfo = computeCommitmentDateRangeAndDays(slots, reservation);
  const point2 = computeCommitmentPoint2Details(reservation, rangeInfo);
  const isRecurring = isRecurringCommitmentReservation(reservation, slots);
  const clauses = getCommitmentLetterClauses(isRecurring);

  // Format data from reservation to complete the template blanks
  const resp = String(reservation.responsable ?? '').trim().toUpperCase();
  const rutStr = String(reservation.rut ?? '').trim().toUpperCase();
  const tel = String(reservation.telefonoContacto ?? '').trim().toUpperCase();
  const emailStr = String(reservation.emailContacto ?? '').trim().toUpperCase();
  const dom = String(reservation.domicilio ?? '').trim().toUpperCase();
  const tipoAct = (reservation.tipoActividad || 'PRÉSTAMO DE ESPACIO').trim().toUpperCase();

  const fechaDiaStr = point2.fechaDiaStr;
  const horarioStr = point2.horarioStr;
  const esp = point2.espacioStr;
  const modalidadStr = point2.modalidadStr;
  const aforoStr = point2.aforoStr;
  const propositoStr = point2.propositoStr;

  // Color constants matching the official template
  const navyHeaderBg = [24, 43, 73]; // #182b49 navy blue
  const navyBorder = [185, 200, 220];

  // Helper for drawing blue section banner
  const drawBanner = (title: string, currentY: number) => {
    doc.setFillColor(navyHeaderBg[0], navyHeaderBg[1], navyHeaderBg[2]);
    doc.rect(margin, currentY, contentWidth, 5.2, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.9);
    doc.text(title, margin + 2.5, currentY + 3.7);
    return currentY + 5.2;
  };

  // =========================================================================
  // PAGE 1: FULL DOCUMENT SIZED SPECIFICALLY TO 8.5 X 13 (OFICIO)
  // =========================================================================
  let y = 8.5;

  // Document Main Header & Subtitle
  doc.setFont('times', 'bold');
  doc.setFontSize(13.5);
  doc.setTextColor(20, 35, 65);
  doc.text('CARTA DE COMPROMISO Y CONDICIONES DE USO DE ESPACIOS', pageWidth / 2, y + 2, { align: 'center' });
  y += 5.8;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(80, 95, 120);
  doc.text('CENTRO COMUNITARIO DIAGUITAS — MUNICIPALIDAD DE LAS CONDES', pageWidth / 2, y + 2, { align: 'center' });
  y += 4.8;

  // SECTION 1: IDENTIFICACIÓN DEL SOLICITANTE / TITULAR RESPONSABLE
  y = drawBanner('1. IDENTIFICACIÓN DEL SOLICITANTE / TITULAR RESPONSABLE', y);

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    margin: { left: margin, right: margin },
    body: [
      [
        { content: `Nombre Completo: ${resp || '__________________________________________'}` },
        { content: `Cédula / R.U.T.: ${rutStr || '______________________'}` }
      ],
      [
        { content: `Teléfono Contacto: ${tel || '__________________________________________'}` },
        { content: `Correo Electrónico: ${emailStr || '______________________'}` }
      ],
      [
        { content: `Domicilio / Dirección: ${dom || '__________________________________________'}` },
        { content: `Tipo de Actividad: ${tipoAct || '______________________'}` }
      ]
    ],
    styles: {
      font: 'helvetica',
      fontSize: 8.3,
      textColor: [20, 30, 45],
      lineColor: [navyBorder[0], navyBorder[1], navyBorder[2]],
      lineWidth: 0.25,
      cellPadding: 2.1,
      valign: 'middle'
    },
    columnStyles: {
      0: { cellWidth: contentWidth / 2 },
      1: { cellWidth: contentWidth / 2 }
    }
  });

  // @ts-expect-error autoTable adds lastAutoTable to doc
  y = doc.lastAutoTable.finalY + 2.8;

  // SECTION 2: DETALLES DEL ESPACIO Y HORARIO AUTORIZADO
  y = drawBanner('2. DETALLES DEL ESPACIO Y HORARIO AUTORIZADO', y);

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    margin: { left: margin, right: margin },
    body: [
      [
        { content: `Fecha y Día: ${fechaDiaStr || '__________________________________________'}` },
        { content: `Horario Autorizado: ${horarioStr || '______________________'}` }
      ],
      [
        { content: `Espacio Asignado: ${esp || '__________________________________________'}` },
        { content: `Tipo de actividad: ${modalidadStr || '______________________'}` }
      ],
      [
        { content: `Aforo Estimado: ${aforoStr || '__________________________________________'}` },
        { content: `Propósito / Evento: ${propositoStr || '______________________'}` }
      ]
    ],
    styles: {
      font: 'helvetica',
      fontSize: 8.3,
      textColor: [20, 30, 45],
      lineColor: [navyBorder[0], navyBorder[1], navyBorder[2]],
      lineWidth: 0.25,
      cellPadding: 2.1,
      valign: 'middle'
    },
    columnStyles: {
      0: { cellWidth: contentWidth / 2 },
      1: { cellWidth: contentWidth / 2 }
    }
  });

  // @ts-expect-error autoTable adds lastAutoTable to doc
  y = doc.lastAutoTable.finalY + 2.8;

  // SECTION 3: MARCO LEGAL, COMPROMISOS DE COMPORTAMIENTO Y CONDICIONES DE USO
  y = drawBanner('3. MARCO LEGAL, COMPROMISOS DE COMPORTAMIENTO Y CONDICIONES DE USO', y);
  y += 2.2;

  // Adaptive vertical typography presets so 11 or 12 clauses + oath + signatures
  // always fit cleanly on Page 1 (8.5" x 13" Oficio) above the footer at y = 323mm.
  const maxPage1BottomY = 318;
  const layoutPresets = [
    {
      titleSize: 8.2,
      bodySize: 7.9,
      titleGap: 3.15,
      lineHeight: 3.05,
      clauseGap: 1.9,
      oathSize: 8.0,
      oathLineHeight: 3.2,
      preOathGap: 1.4,
      postOathGap: 3.2,
      sigTopGap: 4.2,
      sigLineOffset: 12.0,
      nameOffset: 16.0,
      rutOffset: 20.2,
    },
    {
      titleSize: 7.8,
      bodySize: 7.5,
      titleGap: 2.95,
      lineHeight: 2.88,
      clauseGap: 1.45,
      oathSize: 7.6,
      oathLineHeight: 3.0,
      preOathGap: 1.1,
      postOathGap: 2.6,
      sigTopGap: 3.6,
      sigLineOffset: 11.0,
      nameOffset: 14.8,
      rutOffset: 18.8,
    },
    {
      titleSize: 7.45,
      bodySize: 7.15,
      titleGap: 2.75,
      lineHeight: 2.72,
      clauseGap: 1.15,
      oathSize: 7.3,
      oathLineHeight: 2.85,
      preOathGap: 0.9,
      postOathGap: 2.2,
      sigTopGap: 3.2,
      sigLineOffset: 10.0,
      nameOffset: 13.6,
      rutOffset: 17.4,
    },
    {
      titleSize: 7.1,
      bodySize: 6.8,
      titleGap: 2.6,
      lineHeight: 2.58,
      clauseGap: 0.95,
      oathSize: 7.0,
      oathLineHeight: 2.7,
      preOathGap: 0.7,
      postOathGap: 1.8,
      sigTopGap: 2.8,
      sigLineOffset: 9.2,
      nameOffset: 12.6,
      rutOffset: 16.2,
    },
  ];

  const measureSection3EndY = (preset: (typeof layoutPresets)[number]) => {
    let cursorY = y;
    for (const clause of clauses) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(preset.titleSize);
      const splitTitle = doc.splitTextToSize(clause.title, contentWidth);
      cursorY += (splitTitle.length - 1) * preset.lineHeight + preset.titleGap;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(preset.bodySize);
      const splitBody = doc.splitTextToSize(clause.body, contentWidth);
      cursorY += splitBody.length * preset.lineHeight + preset.clauseGap;
    }

    cursorY += preset.preOathGap;
    doc.setFont('times', 'italic');
    doc.setFontSize(preset.oathSize);
    const splitOathMeasure = doc.splitTextToSize(COMMITMENT_LETTER_OATH, contentWidth);
    cursorY += splitOathMeasure.length * preset.oathLineHeight + preset.postOathGap;
    cursorY += preset.sigTopGap + preset.rutOffset;
    return cursorY;
  };

  const chosenPreset =
    layoutPresets.find((preset) => measureSection3EndY(preset) <= maxPage1BottomY) ??
    layoutPresets[layoutPresets.length - 1];

  for (const clause of clauses) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(chosenPreset.titleSize);
    doc.setTextColor(15, 23, 42);
    const splitTitle = doc.splitTextToSize(clause.title, contentWidth);
    doc.text(splitTitle, margin, y);
    y += (splitTitle.length - 1) * chosenPreset.lineHeight + chosenPreset.titleGap;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(chosenPreset.bodySize);
    doc.setTextColor(30, 41, 59);
    const splitBody = doc.splitTextToSize(clause.body, contentWidth);
    doc.text(splitBody, margin, y);
    y += splitBody.length * chosenPreset.lineHeight + chosenPreset.clauseGap;
  }

  y += chosenPreset.preOathGap;

  // Sworn Statement (Juramento)
  doc.setFont('times', 'italic');
  doc.setFontSize(chosenPreset.oathSize);
  doc.setTextColor(30, 41, 59);
  const splitOath = doc.splitTextToSize(COMMITMENT_LETTER_OATH, contentWidth);
  doc.text(splitOath, margin, y);
  y += splitOath.length * chosenPreset.oathLineHeight + chosenPreset.postOathGap;

  // Horizontal line separating content from signatures
  doc.setDrawColor(navyBorder[0], navyBorder[1], navyBorder[2]);
  doc.setLineWidth(0.35);
  doc.line(margin, y, margin + contentWidth, y);
  y += chosenPreset.sigTopGap;

  // Signatures 2 columns
  const col1X = margin;
  const col2X = margin + contentWidth / 2 + 5;
  const signatureLineWidth = (contentWidth / 2) - 10;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);

  // Column 1: Solicitante
  doc.text('FIRMA DEL SOLICITANTE', col1X, y);

  // Column 2: Administración
  doc.text('ADMINISTRACIÓN CENTRO COMUNITARIO DIAGUITAS', col2X, y);

  // Guide lines for physical signing & stamping
  doc.setDrawColor(200, 210, 225);
  doc.setLineWidth(0.2);
  doc.line(col1X, y + chosenPreset.sigLineOffset, col1X + signatureLineWidth, y + chosenPreset.sigLineOffset);
  doc.line(col2X, y + chosenPreset.sigLineOffset, col2X + signatureLineWidth, y + chosenPreset.sigLineOffset);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.0);
  doc.text(`Nombre: ${resp || '____________________________________'}`, col1X, y + chosenPreset.nameOffset);
  doc.text(`RUT: ${rutStr || '____________________________________'}`, col1X, y + chosenPreset.rutOffset);

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.6);
  doc.setTextColor(100, 115, 135);
  doc.text('Firma y Timbre de Autorización', col2X, y + chosenPreset.nameOffset);

  // Footer tracking on Page 1 (at bottom of 8.5 x 13 sheet)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.0);
  doc.setTextColor(120, 130, 145);
  doc.text(`Folio: ${folioNumber} | Papel: 8.5" × 13" (Oficio) | Centro Comunitario Diaguitas`, pageWidth - margin, 323, { align: 'right' });

  // =========================================================================
  // OPTIONAL PAGE 2: MULTI-SLOT CALENDAR ANNEX (IF SERIES HAS MULTIPLE SESSIONS)
  // =========================================================================
  if (
    rangeInfo.isMultiSlot &&
    rangeInfo.slots.length > 1 &&
    (rangeInfo.startDate !== rangeInfo.endDate || rangeInfo.slots.length > 2)
  ) {
    doc.addPage([215.9, 330.2], 'portrait');
    let y3 = 10;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`ANEXO: CALENDARIO DETALLADO DE SESIONES (${rangeInfo.totalSessions} SESIONES)`, margin, y3);
    y3 += 5.0;

    const isDocDraft = Boolean(options?.isDraft || !reservation.id || reservation.estado !== 'activa');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.0);
    doc.setTextColor(71, 85, 105);
    doc.text(`Folio de referencia: ${folioNumber} | Solicitante: ${resp || '______________________'}`, margin, y3);
    y3 += 5.5;

    const slotsTableBody = rangeInfo.slots.map((s, idx) => {
      let dayName = '';
      try {
        dayName = format(parseISO(s.fecha), "EEEE d 'de' MMMM, yyyy", { locale: es });
        dayName = dayName.charAt(0).toUpperCase() + dayName.slice(1);
      } catch {
        dayName = formatDateDDMMYYYY(s.fecha);
      }

      return [
        `${idx + 1}`,
        dayName,
        (s.espacio || 'ESPACIO').toUpperCase(),
        `${s.horaInicio} - ${s.horaFin} hrs.`,
        isDocDraft ? 'Borrador' : 'Autorizado'
      ];
    });

    autoTable(doc, {
      startY: y3,
      head: [['N°', 'Fecha y Día', 'Espacio Asignado', 'Horario Concedido', 'Estado']],
      body: slotsTableBody,
      theme: 'grid',
      margin: { left: margin, right: margin },
      headStyles: {
        fillColor: [navyHeaderBg[0], navyHeaderBg[1], navyHeaderBg[2]],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8.2,
        halign: 'center',
        cellPadding: 2.2
      },
      styles: {
        fontSize: 8.0,
        cellPadding: 2.0,
        textColor: [30, 41, 59],
        valign: 'middle'
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: 12 },
        1: { cellWidth: 70 },
        2: { cellWidth: 55 },
        3: { halign: 'center', cellWidth: 35 },
        4: { halign: 'center', cellWidth: 22 }
      }
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.0);
    doc.setTextColor(120, 130, 145);
    doc.text(`Folio: ${folioNumber} | Anexo de Sesiones (Pág. 2) | Papel: 8.5" × 13" (Oficio)`, pageWidth - margin, 323, { align: 'right' });
  }

  return doc;
}

export async function downloadCommitmentLetterPdf(
  reservation: Partial<Reservation>,
  options?: CommitmentLetterOptions
): Promise<void> {
  try {
    const doc = await generateCommitmentLetterPdfDoc(reservation, options);
    const slots = extractScheduleSlots(reservation, options);
    const rangeInfo = computeCommitmentDateRangeAndDays(slots, reservation);
    const spaceLabel = (rangeInfo.uniqueSpacesText || reservation.espacio || 'Espacio')
      .replace(/[\/\\]/g, '_')
      .replace(/\s+/g, '_');
    const filename = `Carta_Compromiso_${spaceLabel}_${reservation.fecha || 'Fecha'}.pdf`;
    await doc.save(filename, { returnPromise: true });
  } catch (err) {
    console.error('Error generating and downloading Commitment Letter PDF:', err);
    throw err;
  }
}
