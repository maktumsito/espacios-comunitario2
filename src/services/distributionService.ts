import { collection, doc, getDoc, getDocs, limit, query, where, dataRequest, usesDataApi } from '../firebase/gateway';
import { getDb } from '../firebase/config';
import type { DistributionSnapshot, DistributionProposal, Reservation, SpaceBlock, SpaceInfo, EquipmentItem } from '../types';
import { commitReservationChanges } from './reservationService';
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

  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const db = getDb();
  const endDate = fechaFin && fechaFin >= fecha ? fechaFin : fecha;
  const [resSnap, blocksSnap, spacesSnap, equipmentSnap] = await Promise.all([
    getDocs(query(collection(db, 'reservas'), where('fecha', '>=', fecha), where('fecha', '<=', endDate), limit(1000))),
    getDocs(query(collection(db, 'bloqueos_espacios'), where('activo', '==', true), limit(500))),
    getDoc(doc(db, 'configuracion_sistema', 'espacios')),
    getDoc(doc(db, 'configuracion_sistema', 'equipamiento')),
  ]);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const reservations = resSnap.docs.map(d => ({ ...(d.data() as Reservation), id: d.id }));
  const blocks = blocksSnap.docs
    .map(d => ({ ...(d.data() as SpaceBlock), id: d.id }))
    .filter(b => b.activo !== false && b.fechaFin >= fecha && b.fechaInicio <= endDate);
  const spacesData = spacesSnap.exists() ? (spacesSnap.data() as any)?.data : [];
  const equipmentData = equipmentSnap.exists() ? ((equipmentSnap.data() as any)?.items || (equipmentSnap.data() as any)?.data) : [];

  return {
    fecha,
    loadedAt: new Date().toISOString(),
    reservations,
    blocks,
    spaces: Array.isArray(spacesData) ? (spacesData as SpaceInfo[]) : [],
    equipment: Array.isArray(equipmentData) ? (equipmentData as EquipmentItem[]) : [],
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
