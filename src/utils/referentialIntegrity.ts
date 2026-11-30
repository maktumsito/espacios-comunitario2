import type { Reservation, SpaceBlock } from '../types';
import { normalizeSpaceName } from '../data/spacesData';
import { getConstituentSpaces, isReservationActiveForAvailability } from './conflictDetector';

export interface DependencyCheckResult {
  hasDependencies: boolean;
  activeReservationsCount: number;
  historicalReservationsCount: number;
  activeBlocksCount: number;
  sampleReservationIds: string[];
  summary: string;
}

const norm = (value?: string) =>
  (value || '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('es');

/**
 * Checks whether a space is referenced by reservations or space blocks before deletion.
 */
export function checkSpaceDependencies(
  spaceName: string,
  reservations: Reservation[],
  blocks: SpaceBlock[] = []
): DependencyCheckResult {
  const target = normalizeSpaceName(spaceName);
  const matchingReservations = reservations.filter(res => {
    const spaces = getConstituentSpaces(res.espacio);
    return spaces.some(part => normalizeSpaceName(part) === target) || normalizeSpaceName(res.espacio) === target;
  });
  const activeReservations = matchingReservations.filter(r => isReservationActiveForAvailability(r));
  const activeBlocks = blocks.filter(block =>
    block.activo !== false && normalizeSpaceName(block.espacio) === target
  );

  const parts: string[] = [];
  if (activeReservations.length > 0) parts.push(`${activeReservations.length} reserva(s) activa(s)`);
  if (matchingReservations.length - activeReservations.length > 0) {
    parts.push(`${matchingReservations.length - activeReservations.length} registro(s) histórico(s)`);
  }
  if (activeBlocks.length > 0) parts.push(`${activeBlocks.length} bloqueo(s) vigente(s)`);

  return {
    hasDependencies: activeReservations.length > 0 || activeBlocks.length > 0,
    activeReservationsCount: activeReservations.length,
    historicalReservationsCount: matchingReservations.length - activeReservations.length,
    activeBlocksCount: activeBlocks.length,
    sampleReservationIds: activeReservations.slice(0, 5).map(r => r.id),
    summary: parts.length > 0
      ? `El espacio "${spaceName}" está asociado a ${parts.join(', ')}. Se recomienda desactivarlo en lugar de eliminarlo para conservar el historial e integridad referencial.`
      : `El espacio "${spaceName}" no tiene reservas ni bloqueos activos asociados.`
  };
}

/**
 * Checks whether an activity type / loan category is referenced by reservations before deletion.
 */
export function checkActivityTypeDependencies(
  activityName: string,
  reservations: Reservation[]
): DependencyCheckResult {
  const target = norm(activityName);
  const matchingReservations = reservations.filter(res => norm(res.tipoActividad) === target);
  const activeReservations = matchingReservations.filter(r => isReservationActiveForAvailability(r));

  const parts: string[] = [];
  if (activeReservations.length > 0) parts.push(`${activeReservations.length} reserva(s) activa(s)`);
  if (matchingReservations.length - activeReservations.length > 0) {
    parts.push(`${matchingReservations.length - activeReservations.length} registro(s) histórico(s)`);
  }

  return {
    hasDependencies: activeReservations.length > 0,
    activeReservationsCount: activeReservations.length,
    historicalReservationsCount: matchingReservations.length - activeReservations.length,
    activeBlocksCount: 0,
    sampleReservationIds: activeReservations.slice(0, 5).map(r => r.id),
    summary: parts.length > 0
      ? `La categoría "${activityName}" tiene ${parts.join(' y ')}. Eliminarla rompería la correspondencia con el catálogo actual.`
      : `La categoría "${activityName}" no registra reservas asociadas.`
  };
}

/**
 * Checks whether an equipment item is requested by active or historical reservations before deletion.
 */
export function checkEquipmentDependencies(
  equipment: { id: string; name: string },
  reservations: Reservation[]
): DependencyCheckResult {
  const targetId = norm(equipment.id);
  const targetName = norm(equipment.name);
  const matchingReservations = reservations.filter(res => {
    const items = Array.isArray(res.equipamientoSolicitado) ? res.equipamientoSolicitado : [];
    return items.some(item => {
      const id = norm(item.equipmentId);
      const name = norm(item.equipmentName);
      return (targetId && id === targetId) || (targetName && name === targetName);
    });
  });
  const activeReservations = matchingReservations.filter(r => isReservationActiveForAvailability(r));

  const parts: string[] = [];
  if (activeReservations.length > 0) parts.push(`${activeReservations.length} reserva(s) activa(s)`);
  if (matchingReservations.length - activeReservations.length > 0) {
    parts.push(`${matchingReservations.length - activeReservations.length} registro(s) histórico(s)`);
  }

  return {
    hasDependencies: activeReservations.length > 0,
    activeReservationsCount: activeReservations.length,
    historicalReservationsCount: matchingReservations.length - activeReservations.length,
    activeBlocksCount: 0,
    sampleReservationIds: activeReservations.slice(0, 5).map(r => r.id),
    summary: parts.length > 0
      ? `El equipamiento "${equipment.name}" está asignado en ${parts.join(' y ')}. Desactívalo en lugar de eliminarlo para evitar referencias huérfanas.`
      : `El equipamiento "${equipment.name}" no tiene asignaciones registradas.`
  };
}
