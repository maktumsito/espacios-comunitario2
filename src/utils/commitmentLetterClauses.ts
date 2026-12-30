import type { Reservation } from '../types';

export interface CommitmentClauseItem {
  number: number;
  title: string;
  body: string;
  recurringOnly?: boolean;
}

export interface CommitmentSlotLike {
  fecha?: string;
  horaInicio?: string;
  horaFin?: string;
  espacio?: string;
}

function normalizeText(value?: string): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Determines whether a reservation should be treated as a recurring series for
 * Commitment Letter clauses. Single-day double-space bookings (`doble_espacio`
 * on the same calendar date) are intentionally excluded so Clause 12 only
 * appears on genuinely recurring reservations.
 */
export function isRecurringCommitmentReservation(
  reservation?: Partial<Reservation> | null,
  slots?: readonly CommitmentSlotLike[]
): boolean {
  if (!reservation && (!slots || slots.length === 0)) {
    return false;
  }

  const actividadRec = normalizeText(reservation?.actividadRecurrente);
  if (actividadRec === 'si' || actividadRec === 'multiples') {
    return true;
  }

  if (slots && slots.length > 1) {
    const distinctDates = new Set(
      slots
        .map((s) => String(s.fecha ?? '').split('T')[0].trim())
        .filter(Boolean)
    );
    if (distinctDates.size > 1) {
      return true;
    }
  }

  const tipoRec = normalizeText(reservation?.tipoRecurrencia);
  const isDoubleSpaceOnly = tipoRec === 'doble_espacio';

  if (
    tipoRec &&
    !isDoubleSpaceOnly &&
    tipoRec !== 'no' &&
    tipoRec !== 'ninguna' &&
    tipoRec !== 'unica'
  ) {
    return true;
  }

  const fechaInicioRec = String(reservation?.fechaInicioRecurrencia ?? '').split('T')[0].trim();
  const fechaFinRec = String(reservation?.fechaFinRecurrencia ?? '').split('T')[0].trim();
  if (fechaInicioRec && fechaFinRec && fechaInicioRec !== fechaFinRec) {
    return true;
  }

  if (
    !isDoubleSpaceOnly &&
    typeof reservation?.totalEnSerie === 'number' &&
    reservation.totalEnSerie > 1
  ) {
    return true;
  }

  return false;
}

const BASE_COMMITMENT_CLAUSES: readonly CommitmentClauseItem[] = [
  {
    number: 1,
    title: '1. NATURALEZA JURÍDICA Y PERMISO PRECARIO DE USO:',
    body: 'Este documento no constituye contrato de arriendo ni préstamo remunerado: corresponde a un permiso o autorización administrativa esencialmente precaria y gratuita para el uso temporal de un bien municipal (Arts. 5° letra c) y 36 Ley N° 18.695, DFL N° 1/2006 del Ministerio del Interior), asimilable en lo supletorio al comodato precario (Arts. 2174, 2194 y 2195 inc. 1° Código Civil). Por su carácter precario, se otorga sin derecho adquirido ni plazo garantizado, pudiendo ser modificado o dejado sin efecto por la Municipalidad sin derecho a indemnización.',
  },
  {
    number: 2,
    title: '2. GRATUIDAD ABSOLUTA Y PROHIBICIÓN DE LUCRO:',
    body: 'El uso del espacio es completamente gratuito (Art. 2174 inc. 1° Código Civil; Arts. 41 y 42 D.L. N° 3.063; Art. 36 Ley N° 18.695). Queda estrictamente prohibido cobrar entradas, cuotas, aportes u otro pago, así como vender productos o realizar actividades con fines de lucro dentro del recinto sin autorización expresa de la Municipalidad.',
  },
  {
    number: 3,
    title: '3. TRATO DIGNO Y RESPETO IRRESTRICTO A FUNCIONARIOS, VECINOS Y OTROS USUARIOS:',
    body: 'El solicitante y sus invitados deben tratar con respeto a los vecinos, usuarios del Centro Comunitario, funcionarios municipales, coordinadores, personal de aseo y personal de seguridad. Insultar, amenazar o agredir a un funcionario en ejercicio de sus funciones puede constituir delito (Arts. 261, 262, 264 y 296 Código Penal), en el marco de prevención institucional de la Ley N° 21.643 (Ley Karin). Toda falta grave faculta suspender o cancelar la actividad, requerir auxilio de la fuerza pública, disponer el desalojo e inhabilitar al solicitante.',
  },
  {
    number: 4,
    title: '4. CONDUCTO REGULAR Y CANALIZACIÓN EXCLUSIVA ANTE LA JEFATURA:',
    body: 'Cualquier problema, reclamo o desperfecto debe informarse de manera formal EXCLUSIVAMENTE a la jefatura o administración del Centro Comunitario, y no discutirse con el personal de turno (Arts. 3°, 7° y 24 Ley N° 19.880; Arts. 52 y 53 Ley N° 18.575).',
  },
  {
    number: 5,
    title: '5. MANTENER EL ESPACIO LIMPIO Y EN BUEN ESTADO:',
    body: 'El solicitante debe emplear el mayor cuidado en la conservación del espacio y mobiliario durante toda la actividad, y devolverlos limpios y en el mismo estado en que los recibió (Arts. 2178, 2179 y 2180 Código Civil).',
  },
  {
    number: 6,
    title: '6. PUNTUALIDAD RIGUROSA Y HORARIO CONCEDIDO:',
    body: 'El horario autorizado debe respetarse estrictamente, tanto en su inicio como en su término (Art. 2180 N° 1 Código Civil; Arts. 5° letra c) y 36 Ley N° 18.695; Ordenanza Comunal). Como el Centro Comunitario recibe múltiples actividades en paralelo, si la actividad corre riesgo de exceder el tiempo autorizado, el solicitante debe avisar de inmediato a la administración. No está permitido exigir directamente a otra persona o grupo que desocupe la sala: cualquier situación debe informarse a la administración, quien coordinará la solución.',
  },
  {
    number: 7,
    title: '7. PROHIBICIÓN TOTAL DE ALCOHOL, TABACO, VAPEADORES Y SUSTANCIAS:',
    body: 'No se permite portar, vender ni consumir alcohol (Arts. 25 y 26 Ley N° 19.925), ni fumar o usar cigarrillos electrónicos o vapeadores en espacios interiores o patios del recinto (Arts. 10 y 11 Ley N° 19.419, modificada por Leyes N° 20.660 y N° 21.642). Tampoco se permite portar ni consumir sustancias estupefacientes o psicotrópicas, sancionado como falta (Art. 50 Ley N° 20.000), sin perjuicio de responsabilidades penales mayores si la conducta excede el simple consumo personal.',
  },
  {
    number: 8,
    title: '8. CONVIVENCIA, RUIDO MODERADO Y ORDEN PÚBLICO:',
    body: 'Debe mantenerse un volumen moderado, sin perturbar a los vecinos ni a otras actividades del Centro Comunitario (D.S. N° 38/2011 MMA; Arts. 495 N° 1 y 496 N° 1 Código Penal; Arts. 4° letras b) y j) y 5° letra c) Ley N° 18.695).',
  },
  {
    number: 9,
    title: '9. ASEO, HIGIENE Y RETIRO DE RESIDUOS:',
    body: 'Al finalizar, el solicitante debe retirar toda la basura generada, dejando el recinto limpio y depositando las bolsas en los contenedores habilitados (Arts. 78, 79 y 80 Código Sanitario DFL N° 725; Art. 3° letra f) Ley N° 18.695; Ordenanza Municipal de Aseo).',
  },
  {
    number: 10,
    title: '10. CANCELACIÓN DEL PRÉSTAMO Y DESALOJO POR INCUMPLIMIENTO DE REGLAS O INSTRUCCIONES:',
    body: 'En toda reserva, el incumplimiento de cualquiera de las reglas establecidas en esta carta o de las instrucciones operativas y de seguridad impartidas por la administración o el personal del Centro Comunitario Diaguitas, así como faltas de respeto o desórdenes, faculta a la administración y a la autoridad municipal para cancelar, suspender o revocar de inmediato el préstamo y disponer el desalojo, incluso con auxilio de la fuerza pública (Arts. 5° letra c), 36 y 63 letras f), g) e i) Ley N° 18.695; Arts. 2194 y 2195 inc. 1° Código Civil; Art. 61 Ley N° 19.880; Art. 496 N° 1 Código Penal). Tratándose de reservas recurrentes, según la gravedad o reiteración evaluada por la administración, la cancelación podrá comprender la sesión en curso y/o la totalidad de las sesiones restantes de la serie. Esta medida no genera derecho a indemnización ni reclamo, y podrá acarrear la inhabilitación futura del solicitante.',
  },
  {
    number: 11,
    title: '11. FACULTAD DE LA MUNICIPALIDAD PARA REPROGRAMAR O CANCELAR POR NECESIDAD SUPERIOR:',
    body: 'Por tratarse de un permiso municipal gratuito y esencialmente precario, la Municipalidad puede disponer del espacio ante una necesidad superior o institucional (emergencia, actividad municipal prioritaria, reparación o contingencia de infraestructura), conforme a los Arts. 5° letra c), 36 y 63 letras f) y g) Ley N° 18.695, Arts. 2194 y 2195 inc. 1° Código Civil y Art. 61 Ley N° 19.880 (revocación por mérito, oportunidad o conveniencia). Podrá modificar el horario, reprogramar o cancelar el préstamo, avisando al solicitante con la debida anticipación —salvo caso fortuito o fuerza mayor (Art. 45 Código Civil)— y, de ser posible, ofreciendo una alternativa, sin derecho a indemnización.',
  },
];

export const RECURRING_RESERVATION_CLAUSE: CommitmentClauseItem = {
  number: 12,
  title: '12. RESERVAS RECURRENTES: PRIORIDAD DEL ESPACIO, REASIGNACIÓN O SUSPENSIÓN CON AVISO DE 48 HORAS:',
  body: 'Sin perjuicio de lo dispuesto en la cláusula 11, en reservas recurrentes el Centro Comunitario Diaguitas priorizará mantener el espacio señalado en la Sección 2 para el desarrollo de las sesiones programadas. No obstante, atendido el carácter esencialmente precario y gratuito del permiso municipal (Arts. 5° letra c), 36 y 63 letras f) y g) Ley N° 18.695; Arts. 2194 y 2195 inc. 1° Código Civil; Art. 61 Ley N° 19.880), el Centro Comunitario Diaguitas podrá asignar otro espacio disponible del recinto o suspender una o más sesiones de la actividad, avisando al solicitante con al menos 48 horas de anticipación —salvo caso fortuito, fuerza mayor o emergencia sobreviniente (Art. 45 Código Civil)—. El aviso se entenderá válidamente efectuado mediante correo electrónico, llamada telefónica, mensaje de texto o mensajería WhatsApp (si estuviera registrado) dirigidos a cualquiera de los datos de contacto declarados en la Sección 1, sin que ello genere derecho a indemnización ni reclamo económico alguno.',
  recurringOnly: true,
};

export const COMMITMENT_LETTER_OATH =
  'Declaro bajo fe de juramento haber leído, comprendido y aceptado íntegramente las condiciones precedentes, reconociendo el carácter gratuito y esencialmente precario del permiso municipal, su naturaleza no contractual, el deber de cumplir estas reglas y las instrucciones impartidas por la administración, y la plena facultad legal de cancelación inmediata del préstamo e inhabilitación ante cualquier incumplimiento.';

export function getCommitmentLetterClauses(isRecurring: boolean): CommitmentClauseItem[] {
  return isRecurring
    ? [...BASE_COMMITMENT_CLAUSES, RECURRING_RESERVATION_CLAUSE]
    : [...BASE_COMMITMENT_CLAUSES];
}
