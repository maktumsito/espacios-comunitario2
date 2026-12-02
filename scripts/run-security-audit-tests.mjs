import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  dataUrlToSafeBlob,
  escapeHtml,
  isSafeAttachmentDataUrl,
  isSafeMailtoEmail,
  isSafeSameOriginPath,
  sanitizeAttachmentFilename,
  verifyAttachmentMagicBytes,
} from '../src/utils/attachmentSecurity.ts';
import {
  defaultNewUserPermissions,
  isReservationPermissionAdmin,
  reservationPermission,
} from '../src/utils/userPermissions.ts';
import { redactRequestPersonalData } from '../src/utils/requestAiPrivacy.ts';
import {
  hashPassword,
  publicProfile,
  verifyLegacyPassword,
  verifyPassword,
} from '../server/passwords.ts';
import { SlidingWindowRateLimiter } from '../server/rateLimiter.ts';
import { SecurityAuditLogger } from '../server/securityAudit.ts';
import { isPurgeableScheduleSlot } from '../server/scheduleSlotCleanup.ts';

const results = [];
async function test(id, category, fn) {
  try {
    await fn();
    results.push({ id, category, status: 'PASSED' });
  } catch (err) {
    results.push({ id, category, status: 'FAILED', error: err?.message || String(err) });
  }
}

// 1. Autenticación y sesiones
await test('SEC-T-001', 'Autenticación y sesiones', async () => {
  const hash = await hashPassword('Fictitious-Strong-Key-2026!');
  assert.match(hash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.equal(await verifyPassword('Fictitious-Strong-Key-2026!', hash), true);
  assert.equal(await verifyPassword('wrong-password', hash), false);
  assert.equal(await verifyPassword(hash, hash), false);
});

await test('SEC-T-002', 'Autenticación y sesiones', async () => {
  await assert.rejects(() => hashPassword('1234567'));
  await assert.rejects(() => hashPassword('a'.repeat(257)));
  assert.equal(verifyLegacyPassword('nonexistent', 'not-a-hex-digest'), false);
});

await test('SEC-T-003', 'Autenticación y sesiones', async () => {
  const sanitized = publicProfile({
    username: 'demo',
    name: 'Demo',
    role: 'Auxiliar',
    passwordHash: 'scrypt$secret',
    sessionVersion: 9,
  });
  assert.equal(sanitized.passwordHash, '');
  assert.equal((sanitized).sessionVersion, undefined);
});

await test('SEC-T-004', 'Autenticación y sesiones', async () => {
  const limiter = new SlidingWindowRateLimiter(100);
  for (let i = 0; i < 5; i++) {
    assert.equal(limiter.check('ip1:user1', 5, 60_000, 1000).allowed, true);
  }
  const sixth = limiter.check('ip1:user1', 5, 60_000, 1001);
  assert.equal(sixth.allowed, false);
  assert.ok(sixth.retryAfterSeconds >= 59);
  assert.equal(limiter.check('ip2:other', 5, 60_000, 1001).allowed, true);
});

await test('SEC-T-005', 'Autenticación y sesiones', async () => {
  const appSessionCode = fs.readFileSync('server/appSession.ts', 'utf8');
  assert.match(appSessionCode, /app\.post\(['"]\/api\/auth\/logout['"]/);
  assert.match(appSessionCode, /revokedTokens/);
  assert.match(appSessionCode, /jti/);
});

// 2. Autorización, permisos y anti-escalamiento
await test('SEC-T-006', 'Autorización y permisos', async () => {
  assert.equal(isReservationPermissionAdmin({ username: 'cristian shute', role: 'Administrador', isMasterAdmin: true }), true);
  assert.equal(isReservationPermissionAdmin({ username: 'otro.admin', role: 'Administrador', isMasterAdmin: true }), false);
  assert.equal(isReservationPermissionAdmin({ username: 'cristian shute', role: 'Auxiliar', isMasterAdmin: false }), false);
});

await test('SEC-T-007', 'Autorización y permisos', async () => {
  assert.deepEqual(defaultNewUserPermissions('Auxiliar'), {
    canCreateReservations: false,
    canEditReservations: false,
    canDeleteReservations: false,
  });
  assert.deepEqual(defaultNewUserPermissions('Recepción'), {
    canCreateReservations: true,
    canEditReservations: false,
    canDeleteReservations: false,
  });
  assert.equal(reservationPermission({ role: 'Administrador', canEditReservations: false }, 'canEditReservations'), false);
});

await test('SEC-T-008', 'Autorización y permisos', async () => {
  const dataApiCode = fs.readFileSync('server/dataApi.ts', 'utf8');
  assert.match(dataApiCode, /Solo Cristian Shute puede modificar la contraseña de su cuenta protegida/);
  assert.match(dataApiCode, /roleOrPrivilegeChanged/);
  assert.match(dataApiCode, /projectUserDocsForCaller/);
});

await test('SEC-T-009', 'Autorización y permisos', async () => {
  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.match(serverCode, /app\.post\(['"]\/api\/email\/send['"],\s*requireAuth,\s*requireManagerMiddleware/);
  assert.match(serverCode, /app\.post\(['"]\/api\/email\/trigger-scheduled['"],\s*requireAuth,\s*requireManagerMiddleware/);
  assert.match(serverCode, /app\.post\(['"]\/api\/admin\/purge-expired-slots['"],\s*requireAuth,\s*requireManagerMiddleware/);
});

// 3. Reglas de Firestore y persistencia
await test('SEC-T-010', 'Reglas de Firestore y persistencia', async () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rules, /allow\s+read,\s*write:\s*if\s+false\s*;/);
  const dataApiCode = fs.readFileSync('server/dataApi.ts', 'utf8');
  assert.match(dataApiCode, /"security_audit_logs"/);
  assert.match(dataApiCode, /"usuarios_sistema"/);
  assert.match(dataApiCode, /"audit_logs"/);
  assert.equal(isPurgeableScheduleSlot('2026-01-01_SALA', { bookings: [{ id: 'r1' }] }, '2026-02-01'), false);
  assert.equal(isPurgeableScheduleSlot('2026-01-01_SALA', { bookings: [] }, '2026-02-01'), true);
});

// 4. Validación de entradas y XSS / Adjuntos
await test('SEC-T-011', 'Validación de entradas', async () => {
  const escaped = escapeHtml('<script>alert("xss")</script>');
  assert.equal(escaped.includes('<'), false);
  assert.equal(escaped.includes('>'), false);
  assert.equal(isSafeAttachmentDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), false);
  assert.equal(isSafeAttachmentDataUrl('data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4='), false);
  assert.equal(ALLOWED_ATTACHMENT_MIME_TYPES.includes('image/svg+xml'), false);
});

await test('SEC-T-012', 'Validación de entradas', async () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.equal(verifyAttachmentMagicBytes(pdf, 'application/pdf'), true);
  assert.equal(verifyAttachmentMagicBytes(svg, 'application/pdf'), false);
  assert.equal(dataUrlToSafeBlob(`data:application/pdf;base64,${Buffer.from(svg).toString('base64')}`), null);
  assert.notEqual(dataUrlToSafeBlob(`data:application/pdf;base64,${Buffer.from(pdf).toString('base64')}`), null);
  assert.equal(sanitizeAttachmentFilename('../a/b\\c"d.pdf'), '._a_b_cd.pdf');
});

await test('SEC-T-013', 'Validación de entradas', async () => {
  assert.equal(isSafeMailtoEmail('persona@ejemplo.cl'), true);
  assert.equal(isSafeMailtoEmail('persona@ejemplo.cl?bcc=atacante@evil.cl'), false);
  assert.equal(isSafeSameOriginPath('/'), true);
  assert.equal(isSafeSameOriginPath('//evil.cl/phish'), false);
  assert.equal(isSafeSameOriginPath('https://evil.cl'), false);
});

// 5. Protección de datos personales y NNA
await test('SEC-T-014', 'Protección de datos personales', async () => {
  const sample = 'Cumpleaños de Lucas Soto, 8 años, Apoderado: Marta Soto, RUT 12.345.678-5, fono +56 2 2333 4444, Av. Apoquindo N° 3400 Depto 501, marta@ejemplo.cl';
  const redacted = redactRequestPersonalData(sample);
  for (const sensitive of ['Lucas Soto', '8 años', 'Marta Soto', '12.345.678-5', '2333 4444', 'Apoquindo', 'marta@ejemplo.cl']) {
    assert.equal(redacted.includes(sensitive), false, `Exposed: ${sensitive}`);
  }
});

// 6. Operaciones administrativas críticas & 7. Importaciones/Exportaciones
await test('SEC-T-015', 'Importaciones y exportaciones', async () => {
  const csvCode = fs.readFileSync('src/utils/csvExportImport.ts', 'utf8');
  assert.match(csvCode, /includePersonalData/);
  assert.match(csvCode, /\\0=\+\\-@\|\\t\\r\\n/);
  const backupApiCode = fs.readFileSync('server/backupApi.ts', 'utf8');
  assert.match(backupApiCode, /allowedBackupUserFields/);
  assert.match(backupApiCode, /BACKUP_RESTORED/);
});

// 8. Concurrencia y agotamiento de recursos
await test('SEC-T-016', 'Concurrencia y operaciones repetidas', async () => {
  const limiter = new SlidingWindowRateLimiter(3);
  limiter.check('a', 1, 60_000, 100);
  limiter.check('b', 1, 60_000, 100);
  limiter.check('c', 1, 60_000, 100);
  limiter.check('d', 1, 60_000, 100);
  assert.equal(limiter.check('e', 1, 60_000, 100).allowed, true);
});

// 9. Configuraciones, dependencias y superficie
await test('SEC-T-017', 'Configuraciones y dependencias', async () => {
  const headersCode = fs.readFileSync('server/securityHeaders.ts', 'utf8');
  assert.match(headersCode, /X-Content-Type-Options/);
  assert.match(headersCode, /X-Frame-Options/);
  assert.match(headersCode, /same-origin-allow-popups/);
  assert.match(headersCode, /frame-ancestors 'none'/);
  const publicFilesCode = fs.readFileSync('server/publicFiles.ts', 'utf8');
  assert.match(publicFilesCode, /name\.endsWith\('\.map'\)/);
  assert.match(publicFilesCode, /server\\\.cjs/);
  const gmailModalCode = fs.readFileSync('src/components/GmailDispatchModal.tsx', 'utf8');
  assert.equal(gmailModalCode.includes('dangerouslySetInnerHTML'), false);
  const docViewerCode = fs.readFileSync('src/components/DocumentViewerModal.tsx', 'utf8');
  assert.equal(docViewerCode.includes('document.write'), false);
});

// 10. Auditoría y recuperación
await test('SEC-T-018', 'Auditoría y recuperación', async () => {
  const logger = new SecurityAuditLogger(null);
  let lastEntry = null;
  for (let i = 0; i < 5; i++) {
    lastEntry = await logger.log({
      eventType: 'AUTH_LOGIN_FAILURE',
      actor: 'usuario.ficticio',
      outcome: 'failure',
      ip: '203.0.113.5',
      details: { password: 'FictitiousSecretValue', token: 'JwtSecretValue' },
    });
  }
  assert.equal(lastEntry.anomaly, true);
  assert.equal(JSON.stringify(lastEntry).includes('FictitiousSecretValue'), false);
  assert.equal(JSON.stringify(lastEntry).includes('JwtSecretValue'), false);
});

// 11. Verificación de ausencia de secretos privados en código fuente
await test('SEC-T-019', 'Configuraciones y dependencias', async () => {
  const filesToScan = [
    'server.ts', 'server/appSession.ts', 'server/dataApi.ts', 'server/gmailConnection.ts',
    'server/backupApi.ts', 'server/reservationApi.ts', 'server/securityAudit.ts',
    'server/securityHeaders.ts', 'server/rateLimiter.ts', 'src/utils/attachmentSecurity.ts',
  ];
  for (const file of filesToScan) {
    const content = fs.readFileSync(path.resolve(file), 'utf8');
    assert.equal(/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/.test(content), false, `Private key found in ${file}`);
  }
});

const passed = results.filter((r) => r.status === 'PASSED').length;
const failed = results.filter((r) => r.status === 'FAILED');
console.log(JSON.stringify({ totalExecuted: results.length, passed, failedCount: failed.length, results }, null, 2));
if (failed.length > 0) process.exitCode = 1;
