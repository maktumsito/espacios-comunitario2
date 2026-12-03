import type { EquipmentItem, Reservation, SpaceBlock, SpaceInfo } from '../../../src/types';
import type { AuthUser } from '../../../src/services/authService';
import { SPACES_LIST } from '../../../src/data/spacesData';
import { DEFAULT_EQUIPMENT_ITEMS } from '../../../src/data/equipmentData';

// Valid Modulo-11 synthetic Chilean RUTs (strictly non-real test identifiers)
export const SYNTHETIC_RUTS = {
  primary: '11.111.111-1',
  secondary: '12.345.678-5',
  tertiary: '22.222.222-2',
  quaternary: '33.333.333-3',
  withK: '20.000.003-K',
  invalidDv: '12.345.678-0',
} as const;

export const SYNTHETIC_USERS: Record<
  'cristianAdmin' | 'secondaryAdmin' | 'coordinator' | 'reception' | 'auxiliary',
  AuthUser
> = {
  cristianAdmin: {
    username: 'cristian shute',
    name: 'Cristian Shute (Test)',
    role: 'Administrador',
    initials: 'CS',
    avatarColor: '#2563eb',
    email: 'cristian.shute@ejemplo.test',
    isMasterAdmin: true,
    canCreateReservations: true,
    canEditReservations: true,
    canDeleteReservations: true,
  },
  secondaryAdmin: {
    username: 'admin.sintetico',
    name: 'Administrador Sintético',
    role: 'Administrador',
    initials: 'AS',
    avatarColor: '#7c3aed',
    email: 'admin.sintetico@ejemplo.test',
    isMasterAdmin: true,
    canCreateReservations: true,
    canEditReservations: true,
    canDeleteReservations: true,
  },
  coordinator: {
    username: 'coord.sintetico',
    name: 'Coordinador Sintético',
    role: 'Coordinador',
    initials: 'CO',
    avatarColor: '#059669',
    email: 'coord.sintetico@ejemplo.test',
    isMasterAdmin: false,
    canCreateReservations: true,
    canEditReservations: true,
    canDeleteReservations: true,
  },
  reception: {
    username: 'recep.sintetico',
    name: 'Recepción Sintética',
    role: 'Recepción',
    initials: 'RE',
    avatarColor: '#0284c7',
    email: 'recep.sintetico@ejemplo.test',
    isMasterAdmin: false,
    canCreateReservations: true,
    canEditReservations: false,
    canDeleteReservations: false,
  },
  auxiliary: {
    username: 'aux.sintetico',
    name: 'Auxiliar Sintético',
    role: 'Auxiliar',
    initials: 'AX',
    avatarColor: '#64748b',
    email: 'aux.sintetico@ejemplo.test',
    isMasterAdmin: false,
    canCreateReservations: false,
    canEditReservations: false,
    canDeleteReservations: false,
  },
};

export const SYNTHETIC_SPACES: SpaceInfo[] = [
  ...SPACES_LIST.map((s) => ({ ...s })),
  {
    id: 'BODEGA',
    name: 'BODEGA',
    capacity: 10,
    category: 'Especiales',
    iconName: 'Box',
    color: '#64748b',
    description: 'Espacio desactivado sintético para pruebas de bloqueo e históricos.',
    activo: false,
  },
  {
    id: 'SALA 1',
    name: 'SALA 1',
    capacity: 20,
    category: 'Salas de Clases',
    iconName: 'Users',
    color: '#0284c7',
    description: 'Sala 1 sintética para verificar límite de prefijo frente a SALA 10.',
    activo: true,
  },
  {
    id: 'SALA 10',
    name: 'SALA 10',
    capacity: 20,
    category: 'Salas de Clases',
    iconName: 'Users',
    color: '#0891b2',
    description: 'Sala 10 sintética para verificar límite de prefijo frente a SALA 1.',
    activo: true,
  },
];

export function cloneSyntheticEquipment(): EquipmentItem[] {
  return DEFAULT_EQUIPMENT_ITEMS.map((item) => ({ ...item }));
}

export function makeSyntheticReservation(
  id: string,
  overrides: Partial<Reservation> = {}
): Reservation {
  return {
    id,
    fecha: '2026-10-15',
    horaInicio: '10:00',
    horaFin: '12:00',
    espacio: 'SALA 2',
    responsable: 'Solicitante Sintético',
    telefonoContacto: '+56 9 0000 0001',
    emailContacto: 'solicitante@ejemplo.test',
    rut: SYNTHETIC_RUTS.primary,
    domicilio: 'Calle Ficticia 100, Las Condes',
    tipoActividad: 'TALLER CCD',
    tipoPrestamo: 'TALLER FORMATIVO CCD',
    descripcion: `Actividad sintética ${id}`,
    actividadRecurrente: 'No',
    cantidadParticipantes: 15,
    realizada: 'No',
    importante: 'No',
    estado: 'activa',
    version: 1,
    ...overrides,
  };
}

export function makeSyntheticSeries(
  seriesId: string,
  dates: readonly string[],
  overrides: Partial<Reservation> = {}
): Reservation[] {
  const total = dates.length;
  return dates.map((fecha, index) =>
    makeSyntheticReservation(`${seriesId}_${index + 1}`, {
      fecha,
      actividadRecurrente: 'Sí',
      serieRecurrente: seriesId,
      recurrenteId: seriesId,
      indiceEnSerie: index + 1,
      totalEnSerie: total,
      tipoRecurrencia: 'semanal',
      fechaInicioRecurrencia: dates[0],
      fechaFinRecurrencia: dates[dates.length - 1],
      ...overrides,
    })
  );
}

export function makeSyntheticBlock(
  id: string,
  overrides: Partial<SpaceBlock> = {}
): SpaceBlock {
  return {
    id,
    espacio: 'SALA 2',
    fechaInicio: '2026-10-15',
    fechaFin: '2026-10-15',
    motivo: 'Mantenimiento preventivo sintético',
    descripcion: 'Bloqueo sintético de prueba',
    todoElDia: true,
    bloquearSubEspacios: false,
    activo: true,
    createdBy: 'admin.sintetico',
    createdAt: '2026-10-01T12:00:00Z',
    ...overrides,
  };
}
