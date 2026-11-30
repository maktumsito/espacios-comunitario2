/** Integrity of exported data, including UTF-8 byte length. Legacy CHK files are
 * checked using their original algorithm; new exports use SHA-256. */
export async function backupChecksum(serialized: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(serialized),
  );
  return (
    "SHA256_" +
    Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}
export function legacyBackupChecksum(serialized: string) {
  let hash = 0;
  for (let i = 0; i < serialized.length; i++)
    hash = ((hash << 5) - hash + serialized.charCodeAt(i)) | 0;
  return `CHK_${Math.abs(hash).toString(16).toUpperCase().padStart(8, "0")}`;
}
export async function validateBackupRecord(
  record: any,
  serialized = JSON.stringify(record.data),
) {
  const data = record.data;
  if (
    !data ||
    ![
      "reservas",
      "espacios",
      "tiposPrestamo",
      "tiposActividad",
      "equipamiento",
      "usuarios",
      "calificaciones",
    ].every((k) => Array.isArray(data[k]))
  )
    throw new Error("El respaldo no contiene todas las entidades esperadas.");
  if (data.bloqueos !== undefined && !Array.isArray(data.bloqueos))
    throw new Error("Lista de bloqueos inválida.");
  for (const key of [
    "reservas",
    "equipamiento",
    "calificaciones",
    "bloqueos",
  ]) {
    const rows = data[key] || [];
    if (
      rows.some(
        (r: any) =>
          !r || typeof r.id !== "string" || !r.id || r.id.includes("/"),
      ) ||
      new Set(rows.map((r: any) => r.id)).size !== rows.length
    )
      throw new Error(`IDs inválidos o duplicados en ${key}.`);
  }
  if (typeof record.checksum !== "string" || !record.checksum)
    throw new Error("El respaldo no tiene checksum. No se restauró.");
  const calculated = record.checksum.startsWith("CHK_")
    ? legacyBackupChecksum(serialized)
    : await backupChecksum(serialized);
  if (calculated !== record.checksum)
    throw new Error("El checksum del respaldo no coincide. No se restauró.");
  if (record.tamanoBytes !== new TextEncoder().encode(serialized).byteLength)
    throw new Error("El tamaño del respaldo no coincide.");
  for (const [field, key] of [
    ["totalReservas", "reservas"],
    ["totalEspacios", "espacios"],
    ["totalEquipamiento", "equipamiento"],
    ["totalUsuarios", "usuarios"],
    ["totalCalificaciones", "calificaciones"],
  ])
    if (record[field] !== data[key].length)
      throw new Error(`Cantidad incorrecta: ${field}.`);
}

export interface IsolatedBackupRestoreReport {
  valid: boolean;
  checksumVerified: boolean;
  byteSizeVerified: boolean;
  totalReservations: number;
  validReservationsCount: number;
  schemaErrors: string[];
  duplicateIds: string[];
  entityCounts: {
    reservas: number;
    espacios: number;
    tiposPrestamo: number;
    tiposActividad: number;
    equipamiento: number;
    usuarios: number;
    calificaciones: number;
    bloqueos: number;
  };
  canonicalHash: string;
  error?: string;
}

/**
 * Simulates restoring a backup in isolated memory without writing to Firestore or live caches.
 * Verifies checksum, byte length, entity ID uniqueness, and structural reservation integrity.
 */
export async function simulateBackupRestoreInIsolation(
  record: any
): Promise<IsolatedBackupRestoreReport> {
  const emptyCounts = {
    reservas: 0,
    espacios: 0,
    tiposPrestamo: 0,
    tiposActividad: 0,
    equipamiento: 0,
    usuarios: 0,
    calificaciones: 0,
    bloqueos: 0,
  };

  try {
    const serialized = JSON.stringify(record?.data);
    await validateBackupRecord(record, serialized);

    const data = record.data;
    const reservas = Array.isArray(data.reservas) ? data.reservas : [];
    const seenIds = new Set<string>();
    const duplicateIds: string[] = [];
    const schemaErrors: string[] = [];
    let validReservationsCount = 0;

    for (let i = 0; i < reservas.length; i++) {
      const r = reservas[i];
      if (!r || typeof r !== 'object') {
        schemaErrors.push(`Reserva índice ${i}: formato inválido`);
        continue;
      }
      if (!r.id || typeof r.id !== 'string') {
        schemaErrors.push(`Reserva índice ${i}: ID faltante`);
        continue;
      }
      if (seenIds.has(r.id)) {
        duplicateIds.push(r.id);
      }
      seenIds.add(r.id);
      const hasCoreFields =
        typeof r.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.fecha) &&
        typeof r.horaInicio === 'string' && /^\d{2}:\d{2}$/.test(r.horaInicio) &&
        typeof r.horaFin === 'string' && /^\d{2}:\d{2}$/.test(r.horaFin) &&
        typeof r.espacio === 'string' && r.espacio.trim().length > 0 &&
        typeof r.responsable === 'string' && r.responsable.trim().length > 0;
      if (!hasCoreFields) {
        schemaErrors.push(`Reserva ${r.id}: campos obligatorios incompletos o con formato inválido`);
      } else {
        validReservationsCount++;
      }
    }

    const canonicalHash = await backupChecksum(serialized);
    const valid = duplicateIds.length === 0 && schemaErrors.length === 0;

    return {
      valid,
      checksumVerified: true,
      byteSizeVerified: true,
      totalReservations: reservas.length,
      validReservationsCount,
      schemaErrors: schemaErrors.slice(0, 25),
      duplicateIds,
      entityCounts: {
        reservas: reservas.length,
        espacios: data.espacios.length,
        tiposPrestamo: data.tiposPrestamo.length,
        tiposActividad: data.tiposActividad.length,
        equipamiento: data.equipamiento.length,
        usuarios: data.usuarios.length,
        calificaciones: data.calificaciones.length,
        bloqueos: Array.isArray(data.bloqueos) ? data.bloqueos.length : 0,
      },
      canonicalHash,
      error: valid ? undefined : `Se detectaron ${schemaErrors.length} error(es) de esquema y ${duplicateIds.length} ID(s) duplicados.`,
    };
  } catch (err: any) {
    return {
      valid: false,
      checksumVerified: false,
      byteSizeVerified: false,
      totalReservations: Array.isArray(record?.data?.reservas) ? record.data.reservas.length : 0,
      validReservationsCount: 0,
      schemaErrors: [],
      duplicateIds: [],
      entityCounts: emptyCounts,
      canonicalHash: '',
      error: err?.message || 'Error al validar la copia de seguridad en aislamiento.',
    };
  }
}
