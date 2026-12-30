import { randomUUID } from 'node:crypto';

const firestore = '127.0.0.1:8087';
const auth = '127.0.0.1:9099';
if (process.env.FIRESTORE_EMULATOR_HOST !== firestore ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== auth) {
  throw new Error('Inicia las pruebas con los emuladores de demo-espacios.');
}

const firestoreCheck = await fetch(`http://${firestore}/v1/projects/demo-espacios/databases/(default)/documents/reservas?pageSize=1`, {
  headers: { Authorization: 'Bearer owner' },
  signal: AbortSignal.timeout(5000),
});
const authCheck = await fetch(`http://${auth}/emulator/v1/projects/demo-espacios/config`, {
  signal: AbortSignal.timeout(5000),
});
if (!firestoreCheck.ok || !authCheck.ok) {
  throw new Error('Los emuladores locales no están disponibles.');
}

const reset = await fetch(`http://${firestore}/emulator/v1/projects/demo-espacios/databases/(default)/documents`, {
  method: 'DELETE',
  signal: AbortSignal.timeout(10_000),
});
if (!reset.ok) throw new Error('No se pudo reiniciar Firestore para las pruebas de navegador.');

process.env.VITE_LOCAL_TEST_MODE = 'true';
process.env.AUTH_SESSION_SECRET = randomUUID();
const { getServerDatabase } = await import('../server/database');
const { hashPassword } = await import('../server/passwords');
await getServerDatabase().doc('usuarios_sistema/e2elector').set({
  username: 'e2elector',
  name: 'Cuenta de prueba',
  role: 'Consulta',
  passwordHash: await hashPassword('Pruebas-locales-123!'),
  canCreateReservations: false,
  canEditReservations: false,
  canDeleteReservations: false,
});
await getServerDatabase().doc('usuarios_sistema/e2egestor').set({
  username: 'e2egestor',
  name: 'Gestor de prueba',
  role: 'Coordenador',
  passwordHash: await hashPassword('Pruebas-locales-123!'),
  canCreateReservations: true,
  canEditReservations: true,
  canDeleteReservations: true,
});
await import('../server');
