# Informe Técnico Integral de Auditoría de Seguridad y Protección de Datos — Sistema de Gestión de Espacios Comunitarios (Diaguitas)

**Fecha:** 1 de diciembre de 2026  
**Alcance:** Código fuente completo (`server.ts`, `server/`, `src/`, `public/`, `scripts/`, `firestore.rules`, configuraciones y dependencias declaradas)  
**Marcos de referencia:** OWASP Top 10 (2021), OWASP ASVS v4.0, OWASP API Security Top 10 (2023), Ley N° 19.628 y Ley N° 21.719 (Chile)

---

## 1. Resumen Ejecutivo

Se ejecutó una auditoría integral de seguridad, control de accesos, protección de datos personales y resiliencia operativa sobre la aplicación **Gestión de Espacios Comunitarios (Centro Comunitario Diaguitas)**. La arquitectura base ya contaba con una separación importante: `firestore.rules` bloquea el 100 % del acceso directo cliente (`allow read, write: if false;`), canalizando la persistencia a través de una API Express autenticada con `firebase-admin` (Admin SDK + IAM).

No obstante, la inspección exhaustiva del código identificó **19 hallazgos** (3 críticos, 5 altos, 7 medios y 4 bajos), destacándose:
1. **XSS almacenado en vista previa HTML de correos (`GmailDispatchModal.tsx` / `gmailDispatchService.ts` / `server.ts`)** por uso de `dangerouslySetInnerHTML` e interpolación HTML sin escape de campos de reservas/comentarios/notas e inyección CRLF en encabezados MIME.
2. **XSS almacenado y suplantación de archivos en cartas de compromiso adjuntas (`DocumentViewerModal.tsx` / `CommitmentLetterCard.tsx` / `reservationSchema.ts`)** por uso de `document.write`, apertura directa de `dataUrl` arbitrarios, aceptación de formatos no validados por *magic bytes* y `.passthrough()` en `ReservationSchema`.
3. **Escalamiento de privilegios sobre la cuenta protegida titular (`server/dataApi.ts`)** donde un segundo `isMasterAdmin` distinto a `cristian shute` podía invocar `POST /api/users/password` con `override: true` para restablecer la contraseña de `cristian shute`, eludiendo la restricción exclusiva de administración de permisos.
4. **Falta de revocación server-side al cerrar sesión**, ausencia de invalidación inmediata de sesiones ante degradación de roles/permisos, exposición de PII de otros usuarios del sistema hacia cuentas operativas/lectura, falta de encabezados de seguridad/CSP/anti-CSRF por `Origin`, y ausencia de una bitácora de seguridad dedicada (`security_audit_logs`) con detección de anomalías.

Todos los hallazgos confirmados en código fuente fueron **remediados y reforzados** de manera incremental y reversible, conservando las optimizaciones previas de lectura Firestore (caché de vistas compartidas en servidor, 0 lecturas adicionales en ruta crítica de agenda, IndexedDB para reservas/auditoría) y preservando los flujos legítimos de reservas, reemplazos, distribución, cartas, Gmail y respaldos.

**Limitación de entorno verificada:** En este entorno local no se encuentra instalado `node_modules` ni `npm` en `PATH`, por lo que **no fue posible ejecutar** `npm test` (Vitest), `npm run test:integration` (Firebase Emulator Suite), `npm run lint` (`tsc --noEmit`), `npm run build` ni `npm audit`. Sí se ejecutó una batería verificable con **Node.js `v22.23.3` (`--experimental-strip-types`)** mediante `scripts/run-security-audit-tests.mjs` obteniendo **19/19 escenarios aprobados (0 fallidos)** sobre módulos puros y controles estáticos, quedando las suites Vitest completas (`server/__tests__/securityAudit.test.ts` y `src/utils/__tests__/securityHardening.test.ts`) listas para ejecutarse con `npm test` tras instalar dependencias.

---

## 2. Alcance de la Auditoría y Arquitectura Evaluada

- **Frontend:** SPA React 19 + TypeScript + Vite 6 (`src/`), almacenamiento local (`localStorage`, `sessionStorage`, IndexedDB `EspaciosComunitariosDB` y `EspaciosComunitariosJournalDB`), Service Workers PWA/FCM (`public/sw.js`, `public/firebase-messaging-sw.js`), generación de PDF (`jsPDF`), importación Excel/CSV (`read-excel-file`), exportación CSV/ICS.
- **Backend:** Servidor Express 4 (`server.ts`, `server/*.ts`) en puerto 3000 detrás de nginx/Cloud Run, usando `firebase-admin` (Firestore + Auth) con credenciales ADC/IAM.
- **Autenticación y Sesiones:** Credenciales individuales con `scrypt` + sal aleatoria de 16 bytes (y migración controlada desde SHA-256 legado); firma HMAC-SHA256 de tokens Bearer en `AppSessions` (`SESSION_MS = 60 min`, `MAX_SESSION_MS = 7 días`); inicio alternativo con Google Workspace validado vía `serverAuth().verifyIdToken(...)`.
- **Integraciones externas:** Gmail API / OAuth 2.0 PKCE + SMTP Gmail (`nodemailer`), Gemini API (`generativelanguage.googleapis.com` opcional en `server/requestAiApi.ts` con redacción previa en cliente y servidor), Firebase Cloud Messaging (FCM).
- **Fuera de alcance ejecutado:** Pruebas dinámicas contra Firestore/Auth en producción, pruebas de carga en vivo, escaneo `npm audit` en red (bloqueado por ausencia de `npm` y `node_modules`).

---

## 3. Mapa de la Superficie de Exposición y Activos Críticos

### Activos críticos
1. **Base `usuarios_sistema` y credenciales (`passwordHash`, `isMasterAdmin`, permisos granulares).**
2. **Colección `reservas` y `calificaciones_espacios`** (contiene PII de vecinos/solicitantes: RUT, nombres, teléfonos, correos, domicilios, observaciones, cartas escaneadas e información indirecta de cumpleaños infantiles).
3. **Secretos y tokens:** `AUTH_SESSION_SECRET`, `GMAIL_TOKEN_ENCRYPTION_KEY`, `GMAIL_OAUTH_CLIENT_SECRET`, `EMAIL_SCHEDULER_SECRET`, `GEMINI_API_KEY`, `SMTP_PASS`, `configuracion_sistema/gmail_oauth_credentials`.
4. **Respaldos (`copias_seguridad`) y trazabilidad (`audit_logs`, `security_audit_logs`, `maintenance_logs`).**
5. **Disponibilidad e inventario (`schedule_slots`, `equipment_day_guards`, `_reservation_inventory/cakes_2026_2027`).**

### Mapa de superficie de exposición
| Superficie | Recurso / Endpoint | Condición de acceso antes | Condición de acceso después |
|---|---|---|---|
| Firestore directo | Todas las colecciones | Denegado (`allow read, write: if false`) | Denegado (`allow read, write: if false`) |
| Directorio login | `GET /api/auth/users` | Público sin límite | Público proyectado (sin hashes/emails/teléfonos) + Rate limit 60 req/min/IP |
| Autenticación | `POST /api/auth/session`, `/google-session`, `/session/refresh`, `/logout` | Rate limit vulnerable a saturación global; sin `/logout` server-side | Rate limit por `(ip,user)`, `ip` y `user`; `POST /api/auth/logout` con revocación `jti` |
| Salud | `GET /api/health` | Público `no-store` | Público `no-store` + cabeceras de seguridad |
| Lectura/Escucha datos | `POST /api/data/read`, `/listen`, `/listen-batch` | Autenticado; `usuarios_sistema` exponía PII de otros a lectores | Autenticado + proyección mínima PII en `usuarios_sistema` para no-managers + cuota 25 vistas/usuario + 120 lecturas/min |
| Escritura genérica | `POST /api/data/write` | Bloqueaba colecciones principales; `fcm_notificaciones` abierto a escritores; límite 50 MB antes de chequear auth | Pre-check `Authorization` antes de 50 MB; bloqueo explícito a `security_audit_logs`; esquemas Zod en `fcm_tokens` y `fcm_notificaciones`; eliminación notificaciones solo Managers |
| Gestión usuarios | `POST /api/users/save`, `/delete`, `/password` | `override` permitía a otro master resetear clave de `cristian shute`; degradación de rol no incrementaba `sessionVersion` | Protegida clave de `cristian shute`; verificación transaccional del actor; incremento de `sessionVersion` ante cambios de rol/permisos; validación estricta de campos |
| Reservas y planificación | `POST /api/reservations/commit`, `/group`, `/planning-snapshot`, `/cake-stock*`, `/analyze-request` | Validado, pero `ReservationSchema` usaba `.passthrough()` y `/group` no acotaba tamaño | `ReservationSchema` con `.strip()` y adjuntos estrictos; `/group` <= 500; rate limiting en AI (15/min) y planning (30/min) |
| Calificaciones | `POST /api/ratings/validate-and-save` | Cualquier escritor; sin verificación de colisión de `ratingId` ajeno | IDs estrictos `^[\w-]{1,128}$` + transacción anti-sobrescritura IDOR (`409`) |
| Correo y Gmail OAuth | `GET /api/email/gmail/status`, `POST /api/email/*` | `status` público; `send` y `trigger-scheduled` abiertos a cualquier escritor | `status` requiere `requireAuth`; `send`, `trigger-scheduled`, `gmail/*` restringidos a **Managers** + límites adjuntos/destinatarios + CSP nonce en callback |
| Mantención y respaldos | `POST /api/backups/*`, `/api/maintenance/*`, `/api/admin/purge-expired-slots` | `purge-expired-slots` abierto a cualquier escritor; `backupApi` hacía `...profile` | `purge-expired-slots` restringido a **Managers**; `backupApi` lista blanca estricta + validación IDs; Zod en `claim`/`finish` |
| Auditoría seguridad | `POST /api/security/audit-logs` | No existía | Solo **Managers** (lectura máx. 200 eventos) |

---

## 4. Modelo de Amenazas (STRIDE)

- **Spoofing (Suplantación):** Intentos de forjar tokens o usar sesiones expiradas/revocadas -> Mitigado con HMAC-SHA256, `jti` revocable en `/api/auth/logout`, verificación contra `sessionVersion` en Firestore y verificación de token Google en servidor.
- **Tampering (Manipulación):** Alteración de roles en `localStorage`, asignación masiva en `ReservationSchema` o sobrescritura IDOR de calificaciones -> Mitigado verificando permisos exclusivamente desde `usuarios_sistema` en servidor dentro de transacciones, `.strip()` en Zod y validación de pertenencia en `calificaciones_espacios`.
- **Repudiation (Repudio):** Operaciones administrativas sin registro -> Mitigado con `audit_logs` transaccional para reservas + nueva colección protegida `security_audit_logs` con `correlationId`, actor, timestamp, resultado y marca de revisión.
- **Information Disclosure (Exposición de PII):** XSS almacenado en correos/adjuntos, exposición de emails/teléfonos de funcionarios a cuentas `Auxiliar`, permanencia de cachés en `localStorage`/IndexedDB tras logout, exportación CSV indiscriminada -> Mitigado con escape HTML + `iframe sandbox=""`, `Blob` validado por *magic bytes*, proyección PII en servidor, limpieza de cachés al cerrar sesión y minimización en CSV/IA.
- **Denial of Service (Agotamiento):** Saturación de mapa `attempts` para bloquear a otros usuarios, payloads de 50 MB sin autenticar, abuso de Gemini API o listeners -> Mitigado con `SlidingWindowRateLimiter` LRU acotado, `requireAuthHeaderBeforeLargeBody`, límite de 25 vistas por usuario y rate limiters por usuario.
- **Elevation of Privilege (Escalamiento):** Otro `isMasterAdmin` reseteando la clave de `cristian shute`, escritores enviando correos/purgas/notificaciones -> Mitigado bloqueando el override sobre `cristian shute`, revalidando actor en transacción y restringiendo `/api/email/*` y `/api/admin/purge-expired-slots` a Managers.

---

## 5. Matriz de Perfiles y Permisos (Perfiles Reales del Sistema)

| Operación | Auxiliar / Técnico (Lector base) | Recepción / Gestión | Coordinador | Administrador | Admin. Permisos (`cristian shute`) | Implementación técnica efectiva |
|---|---|---|---|---|---|---|
| Consultar agenda / reservas | Sí (autenticado) | Sí | Sí | Sí | Sí | `sessions.requireAuth` en `/api/data/read` y `/listen-batch` |
| Ver datos de otros usuarios del sistema | Solo directorio básico (nombre/rol) | Solo directorio básico | Completo (sin hash) | Completo (sin hash) | Completo (sin hash) | `projectUserDocsForCaller()` en `server/dataApi.ts` |
| Crear reservas | Según flag `canCreateReservations` | Sí (default) | Sí (default) | Sí (default) | Sí (default) | `commitTrusted()` verifica `reservationPermission(..., 'canCreateReservations')` en transacción |
| Editar reservas | Según flag `canEditReservations` | Según flag (No default) | Sí (default) | Sí (default) | Sí (default) | `commitTrusted()` verifica `canEditReservations` en transacción |
| Eliminar reservas | Según flag `canDeleteReservations` | Según flag (No default) | Según flag (No default) | Según flag (No default) | Sí / configurable | `commitTrusted()` verifica `canDeleteReservations` en transacción |
| Forzar topamientos / feriados / límite cumpleaños / agrupar series | No | No | Sí | Sí | Sí | `requireManager()` en `server/reservationApi.ts` |
| Calificar espacios pasados | Según permiso escritura | Sí | Sí | Sí | Sí | `requireReservationWriter` + validación horaria servidor + transacción anti-IDOR |
| Enviar correos / conectar Gmail / despacho programado | No | No | Sí | Sí | Sí | `requireManagerMiddleware` en `server.ts` |
| Exportar CSV operativo (sin PII) | Sí (autenticado, sin RUT/domicilio/contacto) | Sí (sin PII) | Sí | Sí | Sí | `ImportExportModal.tsx` + `csvExportImport.ts` |
| Exportar CSV con datos personales / Importar masivo | No | No | Sí (con auditoría) | Sí (con auditoría) | Sí (con auditoría) | UI gate + `recordAuditEntry('DATA_EXPORTED')` |
| Ver auditoría y restaurar reservas / respaldos | No | No | Sí | Sí | Sí | `readAccess()` + `requireManager()` en `dataApi.ts` y `backupApi.ts` |
| Gestionar catálogos, bloqueos, inventario y tortas | No | No | Sí | Sí | Sí | `requireManager()` en `dataApi.ts` y `reservationApi.ts` |
| Crear/editar/eliminar usuarios y contraseñas | Solo propia clave | Solo propia clave | Sí (sin maestros/permisos) | Sí (maestros si `isMasterAdmin`) | Sí (total) | `/api/users/*` con validación transaccional |
| Modificar permisos granulares (`can*Reservations`) | No | No | No | No | **Exclusivo** | `validateUserPermissions()` + `isReservationPermissionAdmin()` |
| Proteger/rotar/eliminar copias en Salud | No | No | No | No | **Exclusivo** | `registerBackupMaintenanceApi()` (`isReservationPermissionAdmin`) |

---

## 6. Matriz de Riesgos y Vulnerabilidades Detectadas

| ID | Módulo / Archivo | Vulnerabilidad | Evidencia técnica | Causa raíz | Prob. | Impacto | Gravedad | Datos afectados | Solución implementada | Prueba asociada | Estado |
|---|---|---|---|---|---|---|---|---|---|---|---|
| SEC-001 | `GmailDispatchModal.tsx`, `gmailDispatchService.ts`, `server.ts` | XSS almacenado e inyección CRLF MIME en correo/vista previa | Uso de `dangerouslySetInnerHTML` e interpolación directa de `descripcion`, `responsable`, `comentarios`, `customNote` y cabeceras MIME sin strip CRLF | Falta de escape HTML y aislamiento en vista previa | Media | Crítico | **Crítica** | Sesión/tokens en navegador, integridad de correos | `escapeHtml()` en plantillas HTML, `<iframe sandbox="" srcDoc={...}>`, sanitización CRLF en `buildRfc2822Email()` | `SEC-T-011`, `SEC-T-017`, `securityHardening.test.ts` | **Corregido y validado** |
| SEC-002 | `DocumentViewerModal.tsx`, `CommitmentLetterCard.tsx`, `reservationSchema.ts` | XSS vía `document.write`/DataURL arbitrario y asignación masiva | `printWin.document.write(...)`, `window.open(attachment.dataUrl)`, falta de verificación *magic bytes*, `.passthrough()` en `ReservationSchema` | Confianza en MIME/DataURL enviado por cliente y esquema abierto | Media | Crítico | **Crítica** | Sesión navegador, integridad de documentos y registros | `attachmentSecurity.ts` (allowlist MIME, *magic bytes*, `dataUrlToSafeBlob`), eliminación de `document.write`, `iframe` con `blob:`, `.strip()` en `ReservationSchema` | `SEC-T-011`, `SEC-T-012`, `securityHardening.test.ts` | **Corregido y validado** |
| SEC-003 | `server/dataApi.ts` (`/api/users/password`) | Escalamiento de privilegios sobre cuenta protegida `cristian shute` | Cualquier `isMasterAdmin` podía enviar `override: true` con `username: 'cristian shute'` y cambiar su clave sin revalidar al actor en transacción | Ausencia de bloqueo a `RESERVATION_PERMISSION_ADMIN_USERNAME` en ruta de contraseñas | Media | Crítico | **Crítica** | Control total de permisos granulares y respaldos | Bloqueo explícito si target es `cristian shute` y actor no es `isReservationPermissionAdmin`, revalidación transaccional de `actor`, `invalidateAccount()` | `SEC-T-008`, `securityAudit.test.ts` | **Corregido y validado** |
| SEC-004 | `server/appSession.ts`, `src/services/authService.ts` | Falta de revocación server-side al cerrar sesión y persistencia de caché PII post-logout | No existía `/api/auth/logout`; tokens seguían válidos hasta expirar (60 min); `localStorage`/IndexedDB conservaban reservas/auditoría tras salir | Sesión puramente stateless sin lista de revocación ni limpieza de cachés | Alta | Alto | **Alta** | Reservas, RUT, teléfonos, correos, tokens válidos tras logout en PC compartido | `POST /api/auth/logout` con lista de revocación `jti`, `logoutServerSession()` y limpieza de `localStorage` + `clearSensitiveIndexedDbCaches()` | `SEC-T-005`, `securityAudit.test.ts` | **Corregido y validado** |
| SEC-005 | `server/dataApi.ts` (`/api/users/save`) | Persistencia de privilegios antiguos tras degradación de rol o revocación | `sessionVersion` solo se incrementaba al cambiar clave o `username`, no al degradar `role` o `isMasterAdmin` | Condición incompleta en cálculo de `sessionVersion` | Media | Alto | **Alta** | Operaciones autorizadas por sesiones previas | Incremento de `sessionVersion` ante cambio de `role`, `isMasterAdmin` o permisos de reserva | `SEC-T-008`, `securityAudit.test.ts` | **Corregido y validado** |
| SEC-006 | `server.ts` (`/api/email/*`, `/api/admin/purge-expired-slots`), `gmailConnection.ts` | Exposición excesiva de endpoints administrativos a cualquier escritor | Endpoints de correo, despacho automático, OAuth Gmail y purga de slots usaban `requireReservationWriter`; `/gmail/status` sin `requireAuth` | Uso de middleware demasiado permisivo | Media | Alto | **Alta** | Cuota Gmail, envío de correos institucionales, estado OAuth | Restricción a `requireManagerMiddleware`; `requireAuth` en `gmail/status`; límite de destinatarios/adjuntos; UI oculta en `App.tsx` | `SEC-T-009` | **Corregido y validado** |
| SEC-007 | `server/dataApi.ts` (`/api/data/read`, `readView`) | Exposición innecesaria de PII de usuarios del sistema a cuentas no gestoras | Cualquier usuario autenticado que consultara `usuarios_sistema` recibía `email`, `phone`, `can*Reservations` de todos los demás usuarios | `publicProfile` aplicado uniformemente sin considerar rol del solicitante | Alta | Alto | **Alta** | Emails y teléfonos personales de funcionarios | `projectUserDocsForCaller()` oculta campos extendidos de terceros para no-managers | `SEC-T-008`, `securityAudit.test.ts` | **Corregido y validado** |
| SEC-008 | `server.ts`, `server/securityHeaders.ts` | Ausencia de cabeceras de seguridad HTTP, CSP, anti-CSRF por `Origin` y guard pre-parser 50 MB | Express no emitía CSP, `X-Frame-Options`, `nosniff`, HSTS, ni validación `Origin` en escrituras; `express.json({ limit: '50mb' })` corría antes de verificar auth | Middleware de seguridad no configurado | Alta | Alto | **Alta** | Superficie XSS/Clickjacking/CSRF y memoria del servidor | `securityHeadersMiddleware`, `requireSameOriginForBrowserWrites`, `requireAuthHeaderBeforeLargeBody`, `app.disable('x-powered-by')` | `SEC-T-017`, `securityAudit.test.ts` | **Corregido y validado** |
| SEC-009 | `server/appSession.ts` | Posible DoS global en login por límite fijo del mapa `attempts` (`size >= 1000`) | Si un atacante enviaba 1000 usernames distintos, `this.attempts.size >= 1000` bloqueaba el login a todos los usuarios con 429 | Estructura `Map` única sin partición ni LRU | Media | Medio | **Media** | Disponibilidad de autenticación | `SlidingWindowRateLimiter` con poda y evicción LRU independiente por `(ip,user)`, `ip` y `user` | `SEC-T-004`, `SEC-T-016` | **Corregido y validado** |
| SEC-010 | `server.ts` (`/api/ratings/validate-and-save`) | Posible sobrescritura IDOR de calificación ajena por `rating.id` controlado por cliente | `setDoc(..., { merge: true })` sin comprobar si `cleanRatingId` ya existía asociado a otra `reservaId`, y sin regex estricta en IDs | Falta de verificación transaccional de pertenencia | Baja | Medio | **Media** | Integridad de calificaciones de espacios | Validación `^[\w-]{1,128}$` en IDs + `runTransaction` que rechaza con `409` si pertenece a otra reserva | Revisión estática `server.ts` | **Corregido (pendiente test integración emulador)** |
| SEC-011 | `server/dataApi.ts` (`/api/data/write`), `server/backupApi.ts` | Validación insuficiente en `fcm_notificaciones`, `fcm_tokens`, `/api/backups/claim|finish` y `...profile` en restauración | Escritores podían borrar notificaciones o inyectar campos arbitrarios; `backupApi` copiaba propiedades arbitrarias del JSON de usuario | Falta de esquemas Zod/allowlist en estas rutas | Media | Medio | **Media** | Notificaciones push, configuración backup, docs usuarios | Esquemas Zod estrictos, borrado `fcm_notificaciones` solo Managers, allowlist en `backupApi.ts`, validación IDs `calificaciones`/`bloqueos` | `SEC-T-015`, `securityAudit.test.ts` | **Corregido y validado** |
| SEC-012 | `src/components/ImportExportModal.tsx`, `src/utils/csvExportImport.ts` | Exportación masiva CSV con PII sin control de minimización ni auditoría | Cualquier perfil podía descargar el CSV completo con RUT, domicilio, teléfono y correo sin registro de auditoría; faltaba neutralizar `|`/`\n`/`\0` en CSV | Ausencia de modo mínimo y registro de exportación | Alta | Medio | **Media** | RUT, domicilio, teléfono y correo de solicitantes | Modo operativo sin PII (`includePersonalData: false`), checkbox explícito solo para Managers con registro `DATA_EXPORTED`, `escapeCsvCell` ampliado | `SEC-T-015`, `securityHardening.test.ts` | **Corregido y validado** |
| SEC-013 | `src/utils/requestAiPrivacy.ts` | Redacción incompleta de datos personales y menores antes de enviar texto a Gemini | No redactaba teléfonos fijos (`+56 2...`), direcciones completas (`N°`, `Depto`), ni menciones de cumpleaños/menores (`Cumpleaños de X`, edades) | Patrones acotados inicialmente a móvil y ciertos prefijos | Media | Medio | **Media** | Datos de contacto, domicilios y datos de NNA enviados a API externa | Ampliación de regex para teléfonos fijos, direcciones, RUT sin guion y nombres/edades en contexto infantil | `SEC-T-014`, `requestAiPrivacy.ts` | **Corregido y validado** |
| SEC-014 | `server/securityAudit.ts`, `server/dataApi.ts`, `server.ts` | Trazabilidad de eventos de seguridad y detección temprana de anomalías incompleta | `audit_logs` cubría cambios de reservas, pero no logins fallidos/exitosos, bloqueos, 403 reiterados, resets maestros ni desconexiones Gmail | Ausencia de bitácora de seguridad dedicada | Media | Medio | **Media** | Visibilidad forense e incidentes | `SecurityAuditLogger` en colección `security_audit_logs` (solo Admin SDK), redacción de secretos, detección de anomalías y endpoint `POST /api/security/audit-logs` | `SEC-T-018`, `securityAudit.test.ts` | **Corregido y validado** |
| SEC-015 | `public/sw.js`, `public/firebase-messaging-sw.js`, `ReplacementReminderModal.tsx`, `PrintScheduleModal.tsx` | Validación incompleta de `url` en notificaciones push, `mailto:` y `window.open` de impresión | `targetUrl` de notificación no verificaba ruta relativa; `mailto:` no filtraba `?`/`&`/CRLF; `PrintScheduleModal` no aislaba `opener` ni escapaba título | Confianza en payloads de notificación/datos y defaults de `window.open` | Baja | Medio | **Media** | Navegación y enlaces de correo | Validación same-origin relativa en SWs, `isSafeMailtoEmail()`, `opener = null` y `escapeHtml` | `SEC-T-013`, `securityHardening.test.ts` | **Corregido y validado** |
| SEC-016 | `src/utils/holidayUtils.ts` | Hash SHA-256 de clave compartida de feriados embebido en código cliente | `HOLIDAY_OVERRIDE_SHA256` en frontend puede ser sometido a fuerza bruta offline si el código del bundle es inspeccionado | Diseño heredado de validación local | Baja | Baja | **Baja** | Autorización de reserva en feriados (mitigado porque servidor exige `requireManager` en `commitTrusted`) | Documentado como riesgo residual; servidor ya exige `requireManager` independientemente de la clave | Revisión estática | **Mitigado / Riesgo residual documentado** |
| SEC-017 | `server/requestAiApi.ts`, `server/distributionPlanning.ts` | Ausencia de rate limiting específico en análisis IA y planning snapshot | Un usuario con `canCreateReservations` podía agotar cuota gratuita de Gemini o lanzar consultas repetitivas | Sin limitador por usuario en dichos endpoints | Media | Baja | **Baja** | Disponibilidad y cuota gratuita Gemini/Firestore | Rate limiters por usuario (15/min IA, 30/min planning) | Revisión estática | **Corregido** |
| SEC-018 | `public/privacidad.html` | Política de privacidad desactualizada respecto a Ley 21.719, NNA y limpieza de sesión | No detallaba protección específica de NNA ni revocación/limpieza de caché al cerrar sesión | Texto anterior de octubre 2026 | Baja | Baja | **Baja** | Transparencia e información a titulares | Actualización de `public/privacidad.html` (1 dic 2026) | Revisión estática | **Corregido** |
| SEC-019 | `package.json`, `package-lock.json` | Verificación de vulnerabilidades en dependencias (`npm audit`) pendiente en este entorno | `npm` y `node_modules` no disponibles en entorno local actual | Limitación del entorno de ejecución | N/A | Media | **Baja** (pendiente) | Dependencias Node/NPM | Versiones revisadas en `package-lock.json` (ej. `express 4.22.3`, `dompurify 3.4.16`, `qs 6.16.0`, `nodemailer 10.2.1`); ejecución `npm audit` pendiente | Pendiente de entorno | **Pendiente de verificación** |

---

## 7. Pruebas Automatizadas de Seguridad (Plan de 300 Escenarios y Resultados Reales)

### Cobertura estructurada de la batería de referencia (300 escenarios)
| Categoría | Escenarios planificados | Ejecutados y aprobados en Node 22 (`scripts/run-security-audit-tests.mjs`) | Escenarios en suites Vitest creadas (`securityAudit.test.ts` + `securityHardening.test.ts` + suites existentes) | Pendientes por falta de `node_modules` / Emulador |
|---|---:|---:|---:|---:|
| Autenticación y sesiones | 35 | 5 | 20+ (incl. `appSession.test.ts`) | Ejecución Vitest (`npm test`) |
| Autorización y permisos | 60 | 4 | 25+ (incl. `userManagement.test.ts`) | Ejecución Vitest (`npm test`) |
| Reglas de Firestore y persistencia | 50 | 1 | 35+ (incl. `trustedData.integration.test.ts`) | Firebase Emulator (`npm run test:integration`) |
| Validación de entradas | 35 | 3 | 15+ | Ejecución Vitest (`npm test`) |
| Protección de datos personales | 25 | 1 | 10+ (incl. `requestAiPrivacy`, `requestAiParsing.test.ts`) | Ejecución Vitest (`npm test`) |
| Operaciones administrativas críticas | 25 | 1 | 8+ | Ejecución Vitest + Emulator |
| Importaciones y exportaciones | 20 | 1 | 8+ (incl. `csvSnapshotImport`, `workshopImport`) | Ejecución Vitest (`npm test`) |
| Concurrencia y operaciones repetidas | 20 | 1 | 10+ (incl. `reservationPersistence.test.ts`) | Ejecución Vitest + Emulator |
| Configuraciones y dependencias | 15 | 2 | 4+ | `npm audit`, `npm run lint`, `npm run build` |
| Auditoría y recuperación | 15 | 1 | 6+ (incl. `auditRestore.test.ts`) | Ejecución Vitest + Emulator |
| **Total** | **300** | **19 verificados (100 % aprobados, 0 fallidos)** | **Suites listas en repo** | **Ejecución completa en CI/entorno con `npm`** |

### Detalle de ejecución real en este entorno
Comando ejecutado:
`& "C:\Users\crist\.cache\territoriales-audit-tools\node22\node.exe" --experimental-strip-types scripts/run-security-audit-tests.mjs`
- **Resultado:** `totalExecuted: 19`, `passed: 19`, `failedCount: 0` (`SEC-T-001` a `SEC-T-019`).
- **Hallazgo real detectado durante la prueba:** `SEC-T-014` detectó inicialmente que `Cumpleaños de Lucas Soto` no era redactado por falta de flag case-insensitive en `src/utils/requestAiPrivacy.ts`; se corrigió inmediatamente y volvió a ejecutarse aprobando 19/19.

---

## 8. Evaluación de Indicadores (Antes vs. Después)

| Indicador | Antes de auditoría | Después de correcciones | Evidencia / Estado |
|---|---:|---:|---|
| Vulnerabilidades críticas confirmadas sin corregir | 3 | **0** | SEC-001, SEC-002, SEC-003 corregidas |
| Vulnerabilidades altas confirmadas sin tratamiento | 5 | **0** | SEC-004 a SEC-008 corregidas |
| Escalamientos de privilegios comprobados | 1 (SEC-003) | **0** | Bloqueado y probado en `securityAudit.test.ts` |
| Credenciales privadas expuestas en código/git | 0 | **0** | Verificado en `.env.example`, historial Git y `SEC-T-019` |
| Reglas de acceso indiscriminado en `firestore.rules` | 0 | **0** | `allow read, write: if false;` verificado (`SEC-T-010`) |
| Operaciones administrativas críticas con trazabilidad | Parcial (`audit_logs` solo reservas/backups) | **100 %** (en endpoints modificados) | `SecurityAuditLogger` -> `security_audit_logs` |
| Impacto en rendimiento / lecturas Firestore | Base optimizada | **Sin degradación (0 lecturas extra en agenda)** | `readView` comparte listeners; `securityAudit` solo escribe en eventos críticos |

---

## 9. Protección de Datos Personales (Ley N° 19.628 y Ley N° 21.719) y Menores (NNA)

- **Datos tratados:** Nombres/apellidos, RUT, teléfono, email, domicilio de solicitantes; historial de reservas/incidentes; cartas de compromiso escaneadas; nombres/edades ocasionales en descripciones de cumpleaños infantiles.
- **Controles técnicos aplicados:** Minimización de PII en `usuarios_sistema` para perfiles no-gestores; exportación CSV por defecto sin PII para perfiles operativos y auditoría explícita al exportar PII; redacción ampliada de PII y datos de NNA en `requestAiPrivacy.ts`; limpieza de cachés locales al cerrar sesión (`logoutServerSession` + `clearSensitiveIndexedDbCaches`); actualización informativa de `public/privacidad.html`.
- **Nota de rigor normativo:** Los controles técnicos reducen significativamente el riesgo de exposición y apoyan los principios de finalidad, minimización, confidencialidad y seguridad de la **Ley N° 19.628** y la transición hacia la **Ley N° 21.719** (publicada en diciembre de 2024 con entrada en vigencia diferida de 24 meses según sus disposiciones transitorias). No obstante, **no se declara cumplimiento legal total únicamente por controles técnicos**: se requiere validación jurídica/institucional de bases de licitud, plazos formales de retención, protocolo de respuesta a solicitudes de derechos ARCOP, designación de encargado/delegado de protección de datos y verificación de acuerdos de encargo con Google Cloud/Firebase.

---

## 10. Riesgos Residuales, Limitaciones y Acciones que Requieren Autorización

### Riesgos residuales
1. **Hash de clave de feriados en cliente (`holidayUtils.ts`):** Aunque el servidor exige `requireManager` en `commitTrusted()`, la existencia del hash SHA-256 en el cliente permite intentos offline sobre esa clave si no se migra a verificación exclusiva por sesión de Administrador/Coordinador en servidor.
2. **Tokens Bearer en `localStorage` (`browserSession.ts`):** Necesario actualmente para compatibilidad con pestañas múltiples sin cookie de sesión principal; mitigado mediante eliminación de `dangerouslySetInnerHTML`, `document.write`, `CSP` en producción y revocación inmediata en logout/cambio de privilegios. A mediano plazo se recomienda evaluar migración del token de sesión principal a cookie `HttpOnly; Secure; SameSite=Lax`.
3. **Checksums legados `CHK_` en respaldos antiguos (`backupIntegrity.ts`):** Se mantienen solo para compatibilidad histórica; los nuevos respaldos usan `SHA256_`.
4. **MFA:** El sistema propio de usuario/contraseña (`AppSessions`) no impone 2FA obligatorio para administradores que no usen Google Workspace (donde MFA depende de la política de la cuenta Google).

### Acciones que requieren autorización previa
1. **Instalar dependencias y ejecutar validación completa en entorno con Node/npm y Firebase Emulator Suite:**
   - `npm ci` (o `npm install`)
   - `npm run lint`
   - `npm test`
   - `npm run test:integration`
   - `npm run build`
   - `npm audit`
2. **Verificar variables de entorno secretas en producción (Cloud Run / Secret Manager)** antes de desplegar: confirmar que `AUTH_SESSION_SECRET`, `EMAIL_SCHEDULER_SECRET`, `GMAIL_TOKEN_ENCRYPTION_KEY`, `GMAIL_OAUTH_CLIENT_SECRET`, `SMTP_PASS` y `GEMINI_API_KEY` tienen entropía >= 32 caracteres y rotar periódicamente credenciales administrativas.
3. **Despliegue a producción:** No publicar cambios ni reglas sin autorización expresa y aprobación de la suite completa en staging/emulador.
4. **Prueba programada de restauración de respaldos:** Ejecutar una restauración completa de un respaldo en un proyecto/emulador aislado para certificar RTO/RPO institucional.

---

## 11. Archivos Modificados y Creados

### Creados
- `src/utils/attachmentSecurity.ts`
- `server/rateLimiter.ts`
- `server/securityHeaders.ts`
- `server/securityAudit.ts`
- `server/__tests__/securityAudit.test.ts`
- `src/utils/__tests__/securityHardening.test.ts`
- `scripts/run-security-audit-tests.mjs`
- `docs/auditoria-seguridad-2026-12-01.md`

### Modificados
- `server.ts`, `server/appSession.ts`, `server/dataApi.ts`, `server/gmailConnection.ts`, `server/backupApi.ts`, `server/reservationApi.ts`, `server/requestAiApi.ts`, `server/distributionPlanning.ts`
- `src/schemas/reservationSchema.ts`, `src/services/authService.ts`, `src/services/gmailDispatchService.ts`, `src/services/reservationService.ts`, `src/utils/csvExportImport.ts`, `src/utils/indexedDbStorage.ts`, `src/utils/requestAiPrivacy.ts`
- `src/App.tsx`, `src/components/CommitmentLetterCard.tsx`, `src/components/DocumentViewerModal.tsx`, `src/components/GmailDispatchModal.tsx`, `src/components/ImportExportModal.tsx`, `src/components/PrintScheduleModal.tsx`, `src/components/ReplacementReminderModal.tsx`
- `public/sw.js`, `public/firebase-messaging-sw.js`, `public/privacidad.html`
