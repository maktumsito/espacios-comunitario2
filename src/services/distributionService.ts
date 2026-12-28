import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  where,
} from '../firebase/gateway';
import { getDb } from '../firebase/config';
import type {
  DistributionSnapshot,
  DistributionProposal,
  Reservation,
  SpaceBlock,
  SpaceInfo,
  EquipmentItem,
} from '../types';
import { commitReservationChanges } from './reservationService';
import { validateReservationWithZod } from '../schemas/reservationSchema';
import { prepareReservation } from './reservationWriter';
import { getStoredSpaces } from './adminConfigService';
import { getStoredEquipment } from './equipmentService';

export async function loadDistributionSnapshot(
  fecha: string,
  _signal?: AbortSignal,
  fechaFin?: string,
): Promise<DistributionSnapshot> {
  const db = getDb();
  const endDate = fechaFin || fecha;
  const [resSnap, blocksSnap, spacesSnap, equipSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, 'reservas'),
        where('fecha', '>=', fecha),
        where('fecha', '<=', endDate),
        limit(1000),
      ),
    ),
    getDocs(
      query(
        collection(db, 'bloqueos_espacios'),
        where('fechaFin', '>=', fecha),
        limit(300),
      ),
    ),
    getDoc(doc(db, 'configuracion_sistema', 'espacios')),
    getDoc(doc(db, 'configuracion_sistema', 'equipamiento')),
  ]);

  const reservations = resSnap.docs.map((d) => ({
    ...(d.data() as Reservation),
    id: d.id,
  }));
  const blocks = blocksSnap.docs
    .map((d) => ({ ...(d.data() as SpaceBlock), id: d.id }))
    .filter((b) => b.activo !== false && b.fechaInicio <= endDate && b.fechaFin >= fecha);
  const spaces: SpaceInfo[] = spacesSnap.exists() && Array.isArray(spacesSnap.data()?.data)
    ? (spacesSnap.data()?.data as SpaceInfo[])
    : getStoredSpaces();
  const equipment: EquipmentItem[] = equipSnap.exists() && Array.isArray(equipSnap.data()?.items)
    ? (equipSnap.data()?.items as EquipmentItem[])
    : getStoredEquipment();

  return {
    fecha,
    loadedAt: new Date().toISOString(),
    ...(fechaFin !== undefined ? { fechaFin } : {}),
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
