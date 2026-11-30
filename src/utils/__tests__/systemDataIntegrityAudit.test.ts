import { describe, it, expect } from 'vitest';
import type { ActivityTypeItem, EquipmentItem, Reservation, SpaceBlock, SpaceInfo, SpaceRating } from '../../types';
import {
  normalizeReservationInput,
  normalizePersonOrEntityName,
  normalizeEmailAddress,
  normalizePhoneInput,
  normalizeRutCanonical,
  generateSecureId
} from '../dataNormalization';
import { validateReservationWithZod } from '../../schemas/reservationSchema';
import {
  validateRut,
  validateEmail,
  validatePhone,
  validateStrictCalendarDate,
  validateTimeRange
} from '../validationUtils';
import { getChileDateTimeParts, addChileCalendarDays } from '../dateUtils';
import { computeAnalyticsSummary, computeSafePercentage } from '../reservationMetrics';
import { buildApplicantSummaries, matchesApplicantIdentity } from '../../services/applicantDirectoryService';
import { findPotentialDuplicatesForCandidate, findDuplicateCandidates } from '../maintenanceDiagnostics';
import { checkSpaceDependencies, checkActivityTypeDependencies, checkEquipmentDependencies } from '../referentialIntegrity';
import { analyzeCsvImportPreview } from '../csvImportValidator';
import { parseCsvRecords, parseCsvRows } from '../csvParser';
import { escapeCsvCell } from '../csvExportImport';
import { backupChecksum, simulateBackupRestoreInIsolation } from '../backupIntegrity';
import { runComprehensiveDataAudit, buildControlledNormalizationPlan } from '../dataIntegrityAudit';
import { hasReservationMaterialChange, ReservationVersionError } from '../../services/reservationWriter';
import { detectAllConflicts } from '../conflictDetector';

const SAMPLE_SPACES: SpaceInfo[] = [
  { id: 'AUD', name: 'AUDITORIO', category: 'Eventos', color: '#2563eb', iconName: 'Building', capacity: 150, description: 'Auditorio principal', activo: true },
  { id: 'SN', name: 'SALÓN NORTE', category: 'Salas de Clases', color: '#0284c7', iconName: 'Layers', capacity: 40, description: 'Salón norte', activo: true },
  { id: 'S2', name: 'SALA 2', category: 'Salas de Clases', color: '#059669', iconName: 'Layers', capacity: 25, description: 'Sala multiuso 2', activo: true },
  { id: 'TAT', name: 'TATAMI', category: 'Deporte', color: '#d97706', iconName: 'Layers', capacity: 30, description: 'Sala tatami', activo: true }
];

const SAMPLE_ACTIVITIES: ActivityTypeItem[] = [
  { id: 'ACT_1', name: 'TALLER COMUNITARIO', category: 'Comunidad', color: '#2563eb' },
  { id: 'ACT_2', name: 'REUNIÓN VECINAL', category: 'Comunidad', color: '#059669' },
  { id: 'ACT_3', name: 'CUMPLEAÑOS', category: 'Celebración', color: '#d97706' }
];

const SAMPLE_EQUIPMENT: EquipmentItem[] = [
  { id: 'EQ_MIC', name: 'Micrófono Inalámbrico', category: 'Audio', totalQuantity: 4 },
  { id: 'EQ_PROY', name: 'Proyector HD', category: 'Video', totalQuantity: 2 }
];

function buildSyntheticReservations(count: number): Reservation[] {
  const rows: Reservation[] = [];
  const spacePool = ['AUDITORIO', 'SALÓN NORTE', 'SALA 2', 'Salón Norte / sala2', 'TATAMI'];
  const activityPool = ['TALLER COMUNITARIO', 'REUNIÓN VECINAL', 'Actividad Especial'];

  for (let i = 0; i < count; i++) {
    const dayOffset = i % 365;
    const fecha = addChileCalendarDays('2026-01-01', dayOffset);
    const startHour = 8 + (i % 12);
    const endHour = startHour + 1;
    const isCancelled = i % 10 === 9;
    const isRejected = i % 25 === 24;
    const isOvernight = i % 50 === 49;

    rows.push({
      id: `RSV_SYN_${String(i + 1).padStart(6, '0')}`,
      fecha,
      horaInicio: isOvernight ? '22:00' : `${String(startHour).padStart(2, '0')}:00`,
      horaFin: isOvernight ? '01:00' : `${String(endHour).padStart(2, '0')}:00`,
      terminaDiaSiguiente: isOvernight,
      espacio: spacePool[i % spacePool.length],
      responsable: `María José Núñez ${i % 40}`,
      telefonoContacto: '+56 9 8765 4321',
      emailContacto: `vecina${i % 40}@example.cl`,
      rut: i % 2 === 0 ? '12.345.678-5' : '9.876.543-3',
      tipoActividad: activityPool[i % activityPool.length],
      tipoPrestamo: 'PRÉSTAMO',
      descripcion: `Sesión comunitaria #${i + 1}`,
      actividadRecurrente: 'No',
      cantidadParticipantes: i % 17 === 0 ? 0 : 10 + (i % 30),
      realizada: 'No',
      estado: isRejected ? 'rechazada' : isCancelled ? 'cancelada' : 'activa'
    });
  }
  return rows;
}

describe('Auditoría integral de calidad de datos, lógica de negocio y tolerancia a volumen', () => {
  it('normaliza y valida nombres con ñ/tildes, RUT Mod-11, teléfonos, correos y fechas estrictas', () => {
    expect(normalizePersonOrEntityName('  María  José\r\n Núñez-Peña  ')).toBe('María José Núñez-Peña');
    expect(normalizeEmailAddress('  USUARIO.Ñuble@Correo.CL \n')).toBe('usuario.ñuble@correo.cl');
    expect(normalizePhoneInput('+56 9 8765 4321')).toBe('+56 9 8765 4321');
    expect(normalizeRutCanonical('9876545k')).toBe('9.876.545-K');
    // Invalid Mod-11 RUT must not be silently mutated so downstream validation rejects it
    expect(normalizeRutCanonical('12345678k')).toBe('12345678k');

    expect(validateRut('12.345.678-5').isValid).toBe(true);
    expect(validateRut('12.345.678-0').isValid).toBe(false);
    expect(validateEmail('contacto.ñandú@municipalidad.cl').isValid).toBe(true);
    expect(validateEmail('correo sin arroba').isValid).toBe(false);
    expect(validatePhone('+56 9 8765 4321').isValid).toBe(true);
    expect(validatePhone('12345').isValid).toBe(false);

    expect(validateStrictCalendarDate('2026-02-31').isValid).toBe(false);
    expect(validateStrictCalendarDate('2025-02-29').isValid).toBe(false);
    expect(validateStrictCalendarDate('2024-02-29').isValid).toBe(true);
    expect(validateTimeRange('10:00', '09:00', false).isValid).toBe(false);
    expect(validateTimeRange('22:00', '01:00', true).isValid).toBe(true);
  });

  it('impide guardar datos inválidos mediante validación estricta de esquema incluso omitiendo la UI', () => {
    const badEstado = validateReservationWithZod({
      id: 'RSV_BAD_1',
      fecha: '2026-06-15',
      horaInicio: '10:00',
      horaFin: '12:00',
      espacio: 'AUDITORIO',
      responsable: 'Ana Pérez',
      tipoActividad: 'TALLER',
      descripcion: 'Prueba',
      actividadRecurrente: 'No',
      estado: 'inventado'
    });
    expect(badEstado.success).toBe(false);

    const badOutOfRangeDate = validateReservationWithZod({
      id: 'RSV_BAD_2',
      fecha: '1999-12-31',
      horaInicio: '10:00',
      horaFin: '12:00',
      espacio: 'AUDITORIO',
      responsable: 'Ana Pérez',
      tipoActividad: 'TALLER',
      descripcion: 'Prueba',
      actividadRecurrente: 'No',
      estado: 'activa'
    });
    expect(badOutOfRangeDate.success).toBe(false);

    const badSeriesIndex = validateReservationWithZod({
      id: 'RSV_BAD_3',
      fecha: '2026-06-15',
      horaInicio: '10:00',
      horaFin: '12:00',
      espacio: 'AUDITORIO',
      responsable: 'Ana Pérez',
      tipoActividad: 'TALLER',
      descripcion: 'Prueba',
      actividadRecurrente: 'No',
      estado: 'activa',
      indiceEnSerie: 5,
      totalEnSerie: 3
    });
    expect(badSeriesIndex.success).toBe(false);

    const dirtyNormalized = normalizeReservationInput({
      id: generateSecureId('RSV'),
      fecha: '2026-06-15',
      horaInicio: '10:00',
      horaFin: '12:00',
      espacio: '  sala   2 ',
      responsable: '  José \n Muñoz  ',
      rut: '123456785',
      emailContacto: '  JOSE@EXAMPLE.CL ',
      tipoActividad: '  TALLER COMUNITARIO ',
      descripcion: 'Taller vecinal',
      actividadRecurrente: 'No',
      estado: 'ACTIVA' as any
    });
    expect(dirtyNormalized.espacio).toBe('SALA 2');
    expect(dirtyNormalized.responsable).toBe('José Muñoz');
    expect(dirtyNormalized.rut).toBe('12.345.678-5');
    expect(dirtyNormalized.emailContacto).toBe('jose@example.cl');
    expect(dirtyNormalized.estado).toBe('activa');
  });

  it('mantiene coherencia de fechas y cambios de horario de verano/invierno en America/Santiago', () => {
    const winterDate = new Date('2026-07-15T23:30:00-04:00');
    const summerDate = new Date('2026-11-15T23:30:00-03:00');

    expect(getChileDateTimeParts(winterDate).dateStr).toBe('2026-07-15');
    expect(getChileDateTimeParts(summerDate).dateStr).toBe('2026-11-15');

    expect(addChileCalendarDays('2026-04-04', 1)).toBe('2026-04-05');
    expect(addChileCalendarDays('2026-09-05', 1)).toBe('2026-09-06');
  });

  it('previene falsos duplicados al editar el propio registro y detecta duplicidades exactas reales', () => {
    const existing: Reservation[] = [
      {
        id: 'RSV_EXIST_1',
        fecha: '2026-08-10',
        horaInicio: '15:00',
        horaFin: '17:00',
        espacio: 'AUDITORIO',
        responsable: 'Camila Soto',
        rut: '12.345.678-5',
        telefonoContacto: '+56 9 1122 3344',
        tipoActividad: 'REUNIÓN VECINAL',
        descripcion: 'Asamblea junta de vecinos',
        actividadRecurrente: 'No',
        estado: 'activa'
      }
    ];

    const selfEdit = findPotentialDuplicatesForCandidate(existing[0], existing, {
      excludeIds: ['RSV_EXIST_1']
    });
    expect(selfEdit).toHaveLength(0);

    const newDuplicate = findPotentialDuplicatesForCandidate(
      {
        fecha: '2026-08-10',
        horaInicio: '15:00',
        horaFin: '17:00',
        espacio: 'Auditorio',
        responsable: '  camila soto  ',
        rut: '12345678-5',
        descripcion: 'Asamblea junta de vecinos'
      },
      existing
    );
    expect(newDuplicate).toHaveLength(1);
    expect(newDuplicate[0].matchType).toBe('exact_event');

    const collisionDifferentEvent: Reservation[] = [
      ...existing,
      {
        ...existing[0],
        id: 'RSV_OTHER_2',
        responsable: 'Pedro Lagos',
        rut: '9.876.543-3',
        descripcion: 'Ensayo coro'
      }
    ];
    expect(findDuplicateCandidates(collisionDifferentEvent)).toHaveLength(0);
  });

  it('protege integridad referencial antes de eliminar espacios, actividades o equipamiento', () => {
    const reservations = buildSyntheticReservations(20);
    reservations[0] = {
      ...reservations[0],
      espacio: 'AUDITORIO',
      tipoActividad: 'TALLER COMUNITARIO',
      equipamientoSolicitado: [{ equipmentId: 'EQ_MIC', equipmentName: 'Micrófono Inalámbrico', quantity: 2 }],
      estado: 'activa'
    };
    const blocks: SpaceBlock[] = [
      {
        id: 'BLK_1',
        espacio: 'AUDITORIO',
        fechaInicio: '2026-09-01',
        fechaFin: '2026-09-02',
        todoElDia: true,
        motivo: 'Mantención',
        descripcion: 'Revisión eléctrica',
        bloquearSubEspacios: true,
        activo: true,
        createdAt: '2026-08-01T10:00:00Z'
      }
    ];

    const spaceDep = checkSpaceDependencies('AUDITORIO', reservations, blocks);
    expect(spaceDep.hasDependencies).toBe(true);
    expect(spaceDep.activeBlocksCount).toBe(1);
    expect(spaceDep.activeReservationsCount).toBeGreaterThan(0);

    const actDep = checkActivityTypeDependencies('TALLER COMUNITARIO', reservations);
    expect(actDep.hasDependencies).toBe(true);

    const eqDep = checkEquipmentDependencies(SAMPLE_EQUIPMENT[0], reservations);
    expect(eqDep.hasDependencies).toBe(true);

    const unusedEqDep = checkEquipmentDependencies(SAMPLE_EQUIPMENT[1], reservations);
    expect(unusedEqDep.hasDependencies).toBe(false);
  });

  it('evita contaminación cruzada por subcadena en directorio y cálculos con cero divisiones por cero', () => {
    expect(matchesApplicantIdentity({ responsable: 'Anabella Rojas' }, { responsable: 'Ana' })).toBe(false);
    expect(matchesApplicantIdentity({ responsable: 'Ana Rojas', rut: '12.345.678-5' }, { responsable: 'Ana Rojas', rut: '9.876.543-3' })).toBe(false);
    expect(matchesApplicantIdentity({ responsable: 'María José' }, { responsable: 'maría  josé' })).toBe(true);

    expect(computeSafePercentage(5, 0)).toBe('0.0');
    expect(computeSafePercentage(5, 0, 0)).toBe('0');
    const emptyAnalytics = computeAnalyticsSummary([], SAMPLE_SPACES, SAMPLE_ACTIVITIES);
    expect(emptyAnalytics.total).toBe(0);
    expect(emptyAnalytics.totalParticipantes).toBe(0);
    expect(emptyAnalytics.spaceCounts.every(s => s.percentage === '0.0')).toBe(true);

    const dir = buildApplicantSummaries([
      {
        id: 'RSV_DEL',
        fecha: '2026-05-01',
        horaInicio: '10:00',
        horaFin: '12:00',
        espacio: 'AUDITORIO',
        responsable: 'Persona Borrada',
        tipoActividad: 'REUNIÓN',
        descripcion: 'Reserva eliminada',
        actividadRecurrente: 'No',
        estado: 'eliminada'
      }
    ], []);
    expect(dir).toHaveLength(0);
  });

  it('procesa CSV RFC 4180 con BOM, fórmulas neutralizadas, vista previa y rechazo de corruptos', () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe("\"'=CMD(\"\"calc\"\")\"");
    expect(escapeCsvCell('+56 9 1234 5678')).toBe("\"'+56 9 1234 5678\"");

    const nativeCsvWithBom = [
      '\uFEFFid,fecha,horaInicio,horaFin,espacio,responsable,telefonoContacto,emailContacto,tipoActividad,estado,serieRecurrente,recurrenteId,indiceEnSerie,totalEnSerie,descripcion',
      `"RSV_CSV_OK","2026-07-10","09:00","11:00","AUDITORIO","Sofía Peña","'+56 9 1234 5678","sofia@example.cl","TALLER COMUNITARIO","activa","","","1","1","Línea 1`,
      `Línea 2 con ñ y ""comillas"""`,
      `"RSV_CSV_BAD_DATE","2026-02-31","09:00","11:00","AUDITORIO","Luis Toro","","","TALLER COMUNITARIO","activa","","","1","1","Fecha inexistente"`
    ].join('\n');

    const records = parseCsvRecords(nativeCsvWithBom);
    expect(records).toHaveLength(3);
    const rows = parseCsvRows(nativeCsvWithBom);
    expect(rows[0].telefonoContacto).toBe('+56 9 1234 5678');
    expect(rows[0].descripcion).toContain('Línea 1');
    expect(rows[0].descripcion).toContain('Línea 2 con ñ');

    const rawCsvForPreview = [
      'id,fecha,horaInicio,horaFin,espacio,responsable,telefonoContacto,tipoActividad,estado,cantidadParticipantes,descripcion',
      '"RSV_NEW_1","2026-07-12","10:00","12:00","SALA 2","Carlos Muñoz","+56 9 2233 4455","REUNIÓN VECINAL","activa","20","Asamblea válida"',
      '"RSV_BAD_PARTICIPANTS","2026-07-12","13:00","15:00","SALA 2","Carlos Muñoz","+56 9 2233 4455","REUNIÓN VECINAL","activa","-4","Participantes negativos"'
    ].join('\n');
    const preview = analyzeCsvImportPreview(rawCsvForPreview, []);
    expect(preview.headersValid).toBe(true);
    expect(preview.toCreate).toHaveLength(1);
    expect(preview.rejected).toHaveLength(1);
  });

  it('verifica control de versiones, idempotencia de cambios materiales y detección de colisiones simultáneas', () => {
    const base: Reservation = {
      id: 'RSV_CONC_1',
      fecha: '2026-10-15',
      horaInicio: '14:00',
      horaFin: '16:00',
      espacio: 'SALA 2',
      responsable: 'Elena Morales',
      tipoActividad: 'REUNIÓN VECINAL',
      descripcion: 'Asamblea territorial',
      actividadRecurrente: 'No',
      estado: 'activa',
      version: 3
    };

    expect(hasReservationMaterialChange(base, { ...base })).toBe(false);
    expect(hasReservationMaterialChange(base, { ...base, horaFin: '16:30' })).toBe(true);

    const versionErr = new ReservationVersionError({ ...base, version: 4 });
    expect(versionErr).toBeInstanceOf(Error);
    expect(versionErr.current.version).toBe(4);
    expect(versionErr.message).toContain('otro usuario');

    const concurrentSameRoom: Reservation = {
      ...base,
      id: 'RSV_CONC_2',
      espacio: 'Salón Norte / sala2',
      horaInicio: '15:00',
      horaFin: '17:00',
      responsable: 'Rodrigo Silva'
    };
    const distinctRoomNoPrefixLeak: Reservation = {
      ...base,
      id: 'RSV_CONC_3',
      espacio: 'SALA 10',
      responsable: 'Taller Robótica'
    };
    const distinctRoomOne: Reservation = {
      ...base,
      id: 'RSV_CONC_4',
      espacio: 'SALA 1',
      responsable: 'Taller Pintura'
    };

    const conflicts = detectAllConflicts([base, concurrentSameRoom, distinctRoomNoPrefixLeak, distinctRoomOne]);
    expect(conflicts).toHaveLength(1);
    expect([conflicts[0].reservaA.id, conflicts[0].reservaB.id].sort()).toEqual(['RSV_CONC_1', 'RSV_CONC_2']);
  });

  it.each([100, 500, 1000, 5000, 10000])(
    'mantiene exactitud matemática, auditoría integral y simulación aislada con %i registros sintéticos',
    async (volume) => {
      const dataset = buildSyntheticReservations(volume);
      const duplicateInjected: Reservation[] = [
        ...dataset,
        { ...dataset[0] }
      ];

      const summary = computeAnalyticsSummary(duplicateInjected, SAMPLE_SPACES, SAMPLE_ACTIVITIES);
      const expectedActive = dataset.filter(r => r.estado === 'activa').length;
      expect(summary.total).toBe(expectedActive);
      expect(Number.isFinite(summary.totalParticipantes)).toBe(true);

      const sumActivityCounts = summary.activityCounts.reduce((acc, a) => acc + a.count, 0);
      expect(sumActivityCounts).toBe(expectedActive);

      const ratings: SpaceRating[] = dataset.slice(0, 10).map((r, idx) => ({
        id: `RAT_${idx}`,
        reservationId: r.id,
        espacio: r.espacio,
        responsable: r.responsable,
        tipoActividad: r.tipoActividad,
        fecha: r.fecha,
        esCumpleanos: false,
        auxiliarName: 'Auxiliar Turno',
        puntajeGeneral: 5,
        limpieza: 5,
        puntualidad: 5,
        cuidadoInstalaciones: 5,
        comportamiento: 5,
        huboDanos: false,
        dejoBasura: false,
        excedioHorario: false,
        observaciones: 'Actividad sin incidentes',
        createdAt: '2026-05-01T12:00:00Z'
      }));

      const auditReport = runComprehensiveDataAudit({
        reservations: dataset,
        spaces: SAMPLE_SPACES,
        activityTypes: SAMPLE_ACTIVITIES,
        equipment: SAMPLE_EQUIPMENT,
        spaceBlocks: [],
        ratings
      });
      expect(auditReport.confirmedErrors).toHaveLength(0);
      expect(auditReport.metrics.reservationsTotal).toBe(volume);
      expect(auditReport.metrics.activeReservationsTotal).toBe(expectedActive);

      const plan = buildControlledNormalizationPlan(dataset);
      expect(plan.skippedInvalidIds).toHaveLength(0);

      const backupData = {
        reservas: dataset,
        espacios: SAMPLE_SPACES,
        tiposPrestamo: [],
        tiposActividad: SAMPLE_ACTIVITIES,
        equipamiento: SAMPLE_EQUIPMENT,
        usuarios: [],
        calificaciones: ratings,
        bloqueos: []
      };
      const serialized = JSON.stringify(backupData);
      const checksum = await backupChecksum(serialized);
      const byteLen = new TextEncoder().encode(serialized).byteLength;

      const simResult = await simulateBackupRestoreInIsolation({
        id: `BKP_${volume}`,
        checksum,
        tamanoBytes: byteLen,
        totalReservas: dataset.length,
        totalEspacios: SAMPLE_SPACES.length,
        totalEquipamiento: SAMPLE_EQUIPMENT.length,
        totalUsuarios: 0,
        totalCalificaciones: ratings.length,
        data: backupData
      });
      expect(simResult.valid).toBe(true);
      expect(simResult.checksumVerified).toBe(true);
      expect(simResult.validReservationsCount).toBe(volume);

      if (volume === 100) {
        const corruptedSim = await simulateBackupRestoreInIsolation({
          id: 'BKP_CORRUPT',
          checksum: 'SHA256_TAMPERED',
          tamanoBytes: byteLen,
          totalReservas: dataset.length,
          totalEspacios: SAMPLE_SPACES.length,
          totalEquipamiento: SAMPLE_EQUIPMENT.length,
          totalUsuarios: 0,
          totalCalificaciones: ratings.length,
          data: backupData
        });
        expect(corruptedSim.valid).toBe(false);
        expect(corruptedSim.checksumVerified).toBe(false);
      }
    },
    30000
  );
});
