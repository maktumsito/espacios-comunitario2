import { collection, dataRequest, doc, getDoc, getDocs, query, usesDataApi, where } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import type { DistributionSnapshot, DistributionProposal, EquipmentItem, Reservation, SpaceBlock, SpaceInfo } from '../types';
import { commitReservationChanges, normalizeReservationFromFirestore } from './reservationService';
import { getStoredSpaces } from './adminConfigService';
import { getStoredEquipment } from './equipmentService';
import { validateReservationWithZod } from '../schemas/reservationSchema';
import { prepareReservation } from './reservationWriter';

export async function loadDistributionSnapshot(fecha: string, signal?: AbortSignal, fechaFin?: string): Promise<DistributionSnapshot> {
  if (usesDataApi()) {
    const response = await dataRequest('/api/reservations/planning-snapshot', { fecha, fechaFin }, signal);
    if (response.snapshot?.fecha !== fecha || (fechaFin !== undefined && response.snapshot.fechaFin !== fechaFin) ||
      !Array.isArray(response.snapshot.reservations) ||
      !Array.isArray(response.snapshot.blocks) || !Array.isArray(response.snapshot.spaces) || !Array.isArray(response.snapshot.equipment))
      throw new Error('No se pudo confirmar la lectura completa de la jornada. Reintenta.');
    return response.snapshot;
  }

  const db = getDb();
  const endDate = fechaFin && fechaFin >= fecha ? fechaFin : fecha;
  const reservationsQuery = endDate > fecha
    ? query(collection(db, 'reservas'), where('fecha', '>=', fecha), where('fecha', '<=', endDate))
    : query(collection(db, 'reservas'), where('fecha', '==', fecha));
  const blocksQuery = query(collection(db, 'bloqueos_espacios'), where('activo', '==', true));

  const [resSnap, blocksSnap, spacesSnap, equipmentSnap] = await Promise.all([
    getDocs(reservationsQuery),
    getDocs(blocksQuery),
    getDoc(doc(db, 'configuracion_sistema', 'espacios')),
    getDoc(doc(db, 'configuracion_sistema', 'equipamiento')),
  ]);

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const reservations: Reservation[] = resSnap.docs.map(d =>
    normalizeReservationFromFirestore(d.id, d.data() as Record<string, any>),
  );
  const blocks: SpaceBlock[] = blocksSnap.docs
    .map(d => ({ ...(d.data() as Record<string, any>), id: d.id } as SpaceBlock))
    .filter(b => b.activo !== false && b.fechaInicio <= endDate && b.fechaFin >= fecha);
  const rawSpaces = spacesSnap.exists() ? (spacesSnap.data() as any)?.data : null;
  const spaces: SpaceInfo[] = Array.isArray(rawSpaces) ? rawSpaces : getStoredSpaces();
  const rawEquipment = equipmentSnap.exists() ? ((equipmentSnap.data() as any)?.items || (equipmentSnap.data() as any)?.data) : null;
  const equipment: EquipmentItem[] = Array.isArray(rawEquipment) ? rawEquipment : getStoredEquipment();

  return {
    fecha,
    loadedAt: new Date().toISOString(),
    reservations,
    blocks,
    spaces,
    equipment,
  };
}

export function validateDistributionProposals(proposals: DistributionProposal[]) {
  for (const proposal of proposals) {
    const check = validateReservationWithZod(proposal.reservation);
    if (!check.success) throw new Error(`${proposal.reservation.descripcion}: ${check.firstError}`);
    prepareReservation(proposal.reservation);
  }
}

export function commitDistribution(fecha: string, proposals: DistributionProposal[], expectedVersions: Record<string, number>, operationId: string, activateSpaceIds: string[] = []) {
  validateDistributionProposals(proposals);
  return commitReservationChanges(proposals.map(p => p.reservation), {
    requireAtomic: true, distributionDate: fecha, expectedVersions, operationId, allowConflictOverride: false,
    ...(activateSpaceIds.length ? { activateSpaceIds } : {}),
  });
}
