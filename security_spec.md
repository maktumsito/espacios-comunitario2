# Firestore Security Specification — Gestión de Espacios Comunitarios

## 1. Authentication & Role Model (Trust Boundaries)
- **Authentication**: Firebase Auth with Google Sign-In (`request.auth != null && request.auth.token.email is string && request.auth.token.email_verified == true`). Unauthenticated or unverified accounts have zero read/write access anywhere.
- **Bootstrap Master Admin**: `cristianshute@gmail.com` (`email_verified == true`).
- **Authorized Staff Registry**: `/usuarios_sistema/{userId}` where `userId = lower(email)` with `+ -> %2B`, `@ -> %40`, `. -> _`.
  - **Admin / Coordinator (`isAdmin()`)**: Bootstrap admin OR registered user with `isMasterAdmin == true` OR `role in ['Administrador', 'Admin', 'Coordinador', 'Superadmin']`.
  - **Standard Staff (`isRegisteredUser()`)**: Bootstrap admin OR existing user record in `/usuarios_sistema/{emailDocId()}`.
  - **Reservation Writers (`canCreateRes()`, `canWriteRes()`, `canDeleteRes()`)**: Enforced from the user's `usuarios_sistema` record (`role` not read-only and respective permission flags not explicitly `false`, with `canDeleteReservations == true` required for non-admin deletion).

## 2. Collection Data Invariants
1. **`usuarios_sistema/{userId}`**:
   - Strict PII isolation: non-admin users can ONLY `get` their own document (`userId == emailDocId()` or `resource.data.email == verifiedEmail()`) or `list` strictly filtered by `email == verifiedEmail()`.
   - Only `isAdmin()` may create, update, or delete user accounts; only `isBootstrapAdmin()` may grant `isMasterAdmin: true`.
   - Admins cannot delete their own record (`userId != emailDocId()`).
2. **`reservas/{reservaId}` & `reservas_comunitarias_v2/{reservaId}`**:
   - Readable only by `isRegisteredUser()`.
   - `id` must match `reservaId`, `fecha` matches `YYYY-MM-DD`, `horaInicio`/`horaFin` match `HH:mm`, all string fields bounded, `claveAutorizacion` / `claveAutorizacionFeriado` NEVER persisted.
   - Immutable `id` and `createdAt` on update.
3. **`schedule_slots/{slotId}`**:
   - Readable by `isRegisteredUser()`, writable by `canCreateRes() || canWriteRes()`, deletable only by `isAdmin()`.
   - `bookings` must be a bounded list (`<= 500`), `fecha` valid date string, `espacio` bounded string.
4. **`bloqueos_espacios/{bloqueoId}`**:
   - Readable by `isRegisteredUser()`, writable/deletable only by `isAdmin()`.
5. **`calificaciones_espacios/{calificacionId}`**:
   - Readable by `isRegisteredUser()`, writable by `canWriteRes()` with strict 1..5 bounds on score fields, deletable only by `isAdmin()`.
6. **`configuracion_sistema/{configId}`**:
   - Readable by `isRegisteredUser()`, writable/deletable only by `isAdmin()`.
7. **`audit_logs/{logId}` & `audit_logs/{logId}/partes/{partId}`**:
   - Append-only creation by `isRegisteredUser()`, NEVER deletable (`allow delete: if false`).
   - Updates restricted exclusively to `isAdmin()` transitioning `isReverted` from non-true to `true` via `affectedKeys().hasOnly(['isReverted', 'revertedAt', 'revertedBy', 'restoreOperationId'])`. Once `isReverted == true`, document is terminally locked.
8. **`fcm_tokens/{tokenId}` & `fcm_notificaciones/{notificationId}`**:
   - `fcm_tokens` `list` restricted to `isAdmin()` (no device-token harvesting); `get`/`delete` scoped to admin or matching `ownerEmail`.
9. **`copias_seguridad/{backupId}` & `copias_seguridad/{backupId}/partes/{parteId}`**:
   - Admin-only read/write. Updates limited strictly to toggling `protected` boolean. Protected backups (`resource.data.protected == true`) cannot be deleted.
10. **`inventario_lugares/{locationId}` & subcollections `articulos(_...)/{articleId}`**:
    - Readable by `isRegisteredUser()`, writable/deletable only by `isAdmin()`. Subcollection name restricted to `^articulos(_[a-zA-Z0-9_-]+)?$`.
11. **`_reservation_inventory/{docId}` & `_reservation_cake_mail/{docId}`**:
    - `_reservation_inventory`: `get` by `isRegisteredUser()`, `list`/`create`/`update` by `isAdmin()` with non-negative `available <= capacity`, `delete` denied.
    - `_reservation_cake_mail`: `get`/`list`/`create` by `isAdmin()`, immutable (`update`/`delete` denied).

## 3. Adversarial Test Matrix ("The Dirty Dozen")
1. **Unauthenticated read/write**: Signed-out request to `/reservas/r1` or `/configuracion_sistema/espacios` -> DENY.
2. **Unverified Google email**: Signed-in token with `email_verified: false` (even matching `cristianshute@gmail.com`) -> DENY.
3. **Unregistered Google user**: Verified email not present in `/usuarios_sistema/{emailDocId()}` reading `/reservas` -> DENY.
4. **PII Harvesting on `usuarios_sistema`**: Non-admin staff calling `list` on `/usuarios_sistema` without `where('email', '==', ownEmail)` -> DENY.
5. **Privilege Escalation**: Non-admin user updating own `/usuarios_sistema/{self}` to set `role: 'Administrador'` or `isMasterAdmin: true` -> DENY.
6. **Master Admin Spoofing**: Non-bootstrap admin attempting to set `isMasterAdmin: true` on another user -> DENY.
7. **Shadow Update on `audit_logs`**: Admin updating `description` or `action` on an existing audit log -> DENY.
8. **Terminal State Resurrection**: Admin updating an already-reverted `audit_logs` doc (`resource.data.isReverted == true`) -> DENY.
9. **Audit Log Deletion**: Even bootstrap admin attempting `delete` on `/audit_logs/{id}` -> DENY.
10. **Protected Backup Deletion**: Admin attempting `delete` on `/copias_seguridad/{id}` while `resource.data.protected == true` -> DENY.
11. **Value/Schema Poisoning**: Reservation writer creating a reservation with `fecha: 'bad-date'`, oversized `descripcion > 2000`, plaintext `claveAutorizacion`, or negative `cantidadParticipantes` -> DENY.
12. **Arbitrary Unknown Collection / Path Traversal**: Authenticated admin writing to `/unknown_collection/doc1` or invalid doc ID `../etc` -> DENY (default-deny safety net).
