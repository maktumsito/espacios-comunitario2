# Informe Técnico y Administrativo de Auditoría de Automatización Inteligente de Procesos — Sistema de Gestión de Espacios Comunitarios (Diaguitas)

**Fecha:** 2 de diciembre de 2026  
**Alcance:** Código fuente completo (`src/`, `server/`, `scripts/`, `docs/`, `firebase-blueprint.json`, `firestore.rules`)  
**Alineación normativa y metodológica:** `docs/auditoria-seguridad-2026-12-01.md`, `docs/optimizacion-ux-2026-11-30.md`, `docs/firestore-read-policy.md`, Ley N° 19.628 y Ley N° 21.719 (Chile)

---

## 1. Resumen Ejecutivo

Se ejecutó una auditoría exhaustiva de automatización inteligente sobre la aplicación **Gestión de Espacios Comunitarios (Centro Comunitario Diaguitas)** —SPA React 19 + TypeScript + Vite 6 respaldada por Express 4 y `firebase-admin` (`firestore.rules: allow read, write: if false;`)— abarcando sus **9 módulos funcionales**, procedimientos operativos, reglas de negocio (`BR-01` a `BR-15`) y recorridos reales de los perfiles administrativos (`Auxiliar / Técnico`, `Recepción / Gestión`, `Coordinador`, `Administrador` y administrador exclusivo de permisos/respaldos `cristian shute`).

Como resultado de la fase de diagnóstico (R1) e implementación fundacional controlada (M1):
1. Se relevaron **35 procesos repetitivos o automatizables** distribuidos en los 9 módulos operativos, clasificándolos rigurosamente en **Niveles 1 a 4** según riesgo administrativo, impacto institucional, frecuencia, reversibilidad y reglas de negocio vigentes.
2. Se delimitó con precisión el alcance real del dominio **«Inscripciones y cupos»**, verificando en `src/types.ts` y `firebase-blueprint.json` que el sistema actual **no posee padrón nominal ni lista de espera individual de asistentes**, sino control operativo de **aforo de salas**, **cupo diario de cumpleaños (2/día)**, **cupo anual de tortas municipales (15/año)**, **stock físico de equipamiento** y **liberación inmediata de tramos**; la gestión de inscritos individuales queda explícitamente documentada como propuesta arquitectónica acotada.
3. Se establecieron límites inamovibles de **control humano**, **frontera de IA existente** (`server/requestAiApi.ts` únicamente, sin nuevos servicios externos ni envío de PII/credenciales) y **presupuesto de lecturas Firestore** (`docs/firestore-read-policy.md`).
4. Se implementó la infraestructura fundacional determinista de **M1**:
   - **Registro Centralizado de Reglas Deterministas** (`src/utils/automationRuleRegistry.ts`) con los **13 atributos obligatorios** por regla sobre los 9 dominios y anclado en `BR-01`..`BR-15`.
   - **Bus Reactivo Idempotente de Eventos** (`src/utils/automationEventBus.ts`) con deduplicación por `idempotencyKey`, bloqueo de concurrencia por entidad, tope de profundidad (`depth <= 5`), detección de ciclos (`visitedRuleIds`), compuerta RBAC/confirmación humana y aislamiento de fallos por regla.
   - **Supervisión, Kill-Switch y Trazabilidad `actorType`** (`src/utils/automationControl.ts`, `src/types.ts`, `src/services/storageService.ts`, `server/automationAudit.ts`, `server/reservationApi.ts`) diferenciando acciones `'user'` vs. `'system'` con redacción recursiva de PII y secretos.

---

## 2. Entorno de Ejecución Verificado y Línea Base

Siguiendo el estándar verificable de `docs/auditoria-seguridad-2026-12-01.md` y `docs/optimizacion-ux-2026-11-30.md`, se verificó el estado exacto de herramientas disponibles en el host:

| Herramienta / Suite | Estado verificado en host | Evidencia y alcance |
|---|---|---|
| `npm`, `vitest`, `tsc`, `node_modules`, `dist` | **Ausentes en el host / `PATH`** | No es posible ejecutar `npm test` (Vitest), `tsc --noEmit` ni `npm run build` localmente hasta instalar dependencias en CI o entorno completo. |
| Node.js `v22.23.3` (`C:\Users\crist\.cache\territoriales-audit-tools\node22\node.exe`) | **Disponible** (`--experimental-strip-types`) | Ejecuta módulos TypeScript ESM compatibles de forma autónoma sin dependencias externas. |
| `scripts/run-security-audit-tests.mjs` | **Aprobado: 19/19 (0 fallidos)** | Verificado en Node `v22.23.3`, código de salida `0` (`SEC-T-001` a `SEC-T-019`). |
| `scripts/run-filtered-schedule-tests.mjs` | **Aprobado: 6/6 (0 fallidos)** | Verificado en Node `v22.23.3`, código de salida `0` (`FS-001` a `FS-006`). |
| Suite Vitest existente en repositorio | **150 archivos `*.test.*` previos a M1 (94 `*.test.ts` + 56 `*.test.tsx`; 153 totales tras M1) / último registro previo: 1.810 aprobadas, 0 fallidas, 68 omitidas** | Registrado en `docs/optimizacion-ux-2026-11-30.md:101` (con 68 pruebas de integración en `demo-espacios`). |

> **Nota metodológica sobre métricas:** Ninguna estimación de ahorro futuro se presenta como resultado comprobado. La columna **`Ahorro comprobado`** de la Matriz de Oportunidades distingue estrictamente entre evidencia ya medida en auditorías previas (`docs/optimizacion-ux-2026-11-30.md`) y valores **`Pendiente (entorno aislado M5)`** que serán medidos en el hito de evaluación comparativa.

---

## 3. Fronteras Arquitectónicas y Restricciones Obligatorias

### 3.1 Alcance Real de «Inscripciones y Cupos» (`src/types.ts` y `firebase-blueprint.json`)
Tras inspeccionar `src/types.ts` y `firebase-blueprint.json` (colecciones: `reservas`, `usuarios_sistema`, `calificaciones_espacios`, `configuracion_sistema`, `audit_logs`, `fcm_tokens`, `fcm_notificaciones`, `copias_seguridad`, `schedule_slots`, `bloqueos_espacios`), se confirma que **no existe entidad ni colección para padrón nominal de inscritos individuales ni lista de espera por participante**.

En consecuencia, el dominio **«Inscripciones y cupos»** opera en dos planos claramente separados:
1. **Automatización operativa sobre el modelo vigente:**
   - **Aforo / capacidad de sala:** `Reservation.cantidadParticipantes` (previsión) vs. `SpaceInfo.capacity` (`BR-13`: advertencia en reserva estándar, restricción dura en `DistributionPlannerModal`).
   - **Asistencia real vs. previsión:** `CheckInRecord.participantesReales` separado de `cantidadParticipantes` (`BR-03`, `QuickCheckInModal.tsx`).
   - **Cupo diario de cumpleaños:** límite institucional `MAX_DAILY_BIRTHDAYS = 2` cumpleaños activos por fecha calendario (`BR-11`, `birthdayLimit.ts`, validación transaccional en `server/reservationApi.ts`).
   - **Cupo anual de tortas municipales:** stock acotado (`CAKE_CAPACITY = 15`, período `2026-11-15` a `2027-11-15`, `reservationCakes.ts`) con descuento y devolución transaccional.
   - **Cupos de equipamiento compartido:** control por franja horaria mediante `equipment_day_guards` (`BR-12`, `server/equipmentAllocation.ts`).
   - **Liberación inmediata de tramos y cupos:** al cancelar o eliminar una reserva, solo los registros activos (`isReservationActiveForAvailability`, `BR-01`) retienen sala, cumpleaños, tortas o equipos.
2. **Propuesta arquitectónica acotada (fuera de alcance automático actual):**
   - La gestión nominal de inscritos individuales, validación de requisitos personales por taller y listas de espera nominativas con promoción asistida requiere crear una nueva colección (`inscripciones_actividad`) y aprobar reglamento de prioridades, quedando clasificada como **`Propuesta acotada (Pendiente — Requiere nuevo modelo de datos)`**.

### 3.2 Frontera de Inteligencia Artificial y Privacidad (R2)
- **Único punto de IA opcional vigente:** `server/requestAiApi.ts` (`POST /api/reservations/analyze-request`), protegido con redacción previa de datos personales y menores en cliente y servidor mediante `src/utils/requestAiPrivacy.ts`, validación estricta contra catálogos vigentes y fallback determinista local en `src/utils/requestTextParser.ts`.
- **Prohibición estricta:** No se integran nuevos servicios externos de IA ni se envían datos personales (RUT, nombres, teléfonos, correos, domicilios, NNA), credenciales, tokens ni información institucional restringida fuera del sistema. Toda la automatización M1–M5 prioriza reglas deterministas auditablemente reproducibles.

### 3.3 Restricciones de Costos Firestore (`docs/firestore-read-policy.md`)
Toda automatización reactiva, cálculo incremental o tarea programada debe preservar íntegramente los controles de costo vigentes:
- Ventana activa de **30 días** y caché histórica de **60 minutos** en navegador/IndexedDB.
- Listeners compartidos vía `/api/data/listen-batch` (con proyección PII por perfil).
- Escrituras por diferencia en `schedule_slots` (sin reescribir slots sin cambios).
- Snapshots inline de auditoría `<= 16.000` bytes en `AUDIT_OP_<id>` (partes separadas solo para lotes grandes).
- **Cero escaneos completos recurrentes** de `reservas` u otras colecciones fuera de los respaldos explícitos con lease distribuido (`backupScheduleCoordinator.ts`).

### 3.4 Decisiones Reservadas a Control Humano e Intervención Física
Ninguna regla o evento automático puede ejecutar autónomamente las siguientes decisiones críticas:
1. **Autorización de excepciones y overrides:** topamientos horarios (`BR-10`), feriados nacionales (`BR-08`), horario extendido (`BR-07`), límite de 2 cumpleaños diarios (`BR-11`) o agrupación de series (reservado exclusivamente a `Administrador` / `Coordinador`).
2. **Aprobación o rechazo de solicitudes de eliminación:** flujo `PendingDeletionsModal` (`BR-04`), exclusivo para cuentas autorizadas con confirmación explícita.
3. **Fusión o eliminación de registros duplicados:** requiere revisión y confirmación humana (`MergeReservationsModal` / `SystemMaintenanceView`).
4. **Emisión de firmas, autorizaciones institucionales o declaraciones de cumplimiento:** `CommitmentLetterModal` autocompleta borradores editables; nunca firma ni aprueba legalmente sin respaldo humano.
5. **Confirmación de hechos físicos y asistencia real:** marcar `realizada: 'Sí'` o `participantesReales`, o liberar físicamente equipamiento/salas tras término anticipado de una actividad exige confirmación humana (diferenciando vencimiento temporal de hecho confirmado).
6. **Reactivación de espacios desactivados:** en `DistributionPlannerModal` (`activationApproved`) exige aprobación explícita de un Administrador/Coordinador.
7. **Modificación de permisos granulares y protección de respaldos:** reservada exclusivamente al administrador titular de permisos (`cristian shute`, `isReservationPermissionAdmin`).

---

## 4. Criterios de Clasificación por Niveles (Nivel 1 a Nivel 4)

| Nivel | Denominación | Criterio de aplicación (riesgo, reversibilidad y reglas) | Control humano requerido |
|---|---|---|---|
| **Nivel 1** | **Asistencia al usuario** | Apoyo contextual en pantalla (autocompletado, duración sugerida, filtros habituales, checklist pre-confirmación, vista previa). Riesgo **bajo**, **100 % reversible** antes de guardar. | Usuario acepta, ajusta o descarta la sugerencia. |
| **Nivel 2** | **Automatización asistida** | Pre-cálculo o preparación de acciones compuestas (lookup multi-campo con alerta de contradicciones, impacto previo de series, borradores de informes/plantillas, normalización mecánica en lote, listado logístico). Riesgo **bajo a medio**, reversible. | Operador o Manager revisa el resumen previo y confirma la acción. |
| **Nivel 3** | **Automatización supervisada** | Orquestación reactiva multi-entidad o programada (reubicación sugerida tras mantención/cancelación, despacho programado bajo configuración vigente, alertas clasificadas y panel de pendientes con distinción temporal vs. hecho físico). Riesgo **medio a alto**. | Supervisión administrativa activa, autorización explícita de excepciones/cambios y monitoreo mediante kill-switch. |
| **Nivel 4** | **Automatización autónoma controlada** | Reglas deterministas idempotentes y cálculos de integridad en línea (`BR-01`..`BR-15`, validaciones transaccionales `schedule_slots` / `equipment_day_guards` / tortas, cálculo incremental de KPIs, purga de slots vacíos antiguos en `America/Santiago`, respaldo con lease distribuido). | Controlada por reglas fijas verificables, sin discrecionalidad administrativa, con **kill-switch global y pausa por regla** protegidos por RBAC y trazabilidad `actorType: 'system'`. |

---

## 5. Matriz de Oportunidades de Automatización (R1 — 13 Columnas)

Se presentan los **35 procesos verificados** en los **9 módulos** del sistema con las **13 columnas exactas** exigidas por R1:

| Módulo | Proceso | Frecuencia | Tiempo manual | Complejidad | Riesgo | Automatización propuesta | Nivel de automatización | Tiempo optimizado | Ahorro estimado | Ahorro comprobado | Intervención humana | Estado |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1. Calendario y Agenda | Reconfigurar filtros habituales (`FilterBar` / `MobileAgendaView`) al abrir o recargar sesión | Muy alta (diaria, 10–20/día) | 20–40 s/vez | Baja | Bajo | Presets de filtros guardados por usuario + aplicación rápida desde barra y `GlobalCommandPalette` | Nivel 1 | 2–5 s/vez | ~85 % tiempo | Pendiente (entorno aislado M5) | Usuario selecciona o guarda preset | Pendiente (M2) |
| 1. Calendario y Agenda | Consultar salas y tramos libres del día antes de atender solicitud | Muy alta (diaria, 15–30/día) | 1–2 min/consulta | Baja | Bajo | Índice incremental de disponibilidad por sala/franja en `AgendaToolbar` y `GlobalCommandPalette` | Nivel 4 | < 5 s (inmediato) | ~92 % tiempo | Pendiente (entorno aislado M5) | Lectura y elección final de horario | Parcialmente existente (M2) |
| 1. Calendario y Agenda | Cambiar fecha/espacio arrastrando en timeline (`DailyUsageView`) para series | Media (semanal) | 1–3 min/movimiento | Media | Medio | Previsualización unificada de sesiones omitidas/disponibles antes de confirmar alcance en `RecurringMoveScopeModal` | Nivel 2 | 15–30 s | ~75 % tiempo | Parcialmente validado (`optimizacion-ux`) | Confirmar alcance y excepciones | Parcialmente existente (M2) |
| 2. Reservas | Definir hora término al elegir `tipoPrestamo` (`LoanType.defaultDurationMinutes`) | Muy alta (cada reserva) | 10–15 s/reserva | Baja | Bajo | Aplicar automáticamente `defaultDurationMinutes` al crear reserva si el usuario no fijó hora fin manual | Nivel 1 | < 1 s | ~90 % tiempo | Pendiente (entorno aislado M5) | Usuario puede ajustar duración manual | Pendiente (M2) |
| 2. Reservas | Digitar `unidadMunicipal` en talleres municipales (`ReservationStep1Activity`) | Media (semanal) | 15–25 s/reserva | Baja | Bajo | Autocompletado contextual con catálogo histórico de direcciones/departamentos municipales | Nivel 1 | 2–3 s | ~85 % tiempo | Pendiente (entorno aislado M5) | Usuario selecciona o escribe nueva unidad | Pendiente (M2) |
| 2. Reservas | Buscar solicitante por RUT/email/teléfono y detectar datos contradictorios (`ReservationModal` Step 3) | Muy alta (cada reserva) | 40–90 s/reserva | Media | Medio | Lookup multi-campo (RUT, email, teléfono, nombre) con alerta explícita si hay teléfonos/correos contradictorios o desactualizados | Nivel 2 | 5–10 s | ~85 % tiempo | Pendiente (entorno aislado M5) | Operador decide conservar dato nuevo o actualizar historial | Parcialmente existente (M2) |
| 2. Reservas | Autorizar feriados y horario extendido en UI cuando ya es Admin/Coordinador | Media (semanal) | 15–30 s/reserva | Baja | Bajo | Permitir autorización directa por rol de sesión verificada en backend (`requireManager`), manteniendo motivo auditable | Nivel 2 | 3–5 s | ~80 % tiempo | Pendiente (entorno aislado M5) | Aprobación explícita de excepción por Admin/Coord. | Pendiente (M2) |
| 2. Reservas | Revisar si una reserva está incompleta antes de confirmar (`ReservationStep5Review`) | Alta (cada reserva) | 30–60 s/revisión | Media | Medio | Checklist determinista pre-confirmación (carta elegible sin gestión, contacto incompleto, montaje pendiente) | Nivel 1 | 5–10 s | ~80 % tiempo | Pendiente (entorno aislado M5) | Operador completa o confirma con advertencia | Pendiente (M2) |
| 2. Reservas | Procesar solicitudes recibidas por texto/WhatsApp/correo (`QuickRequestCreatorModal`) | Alta (diaria) | 2–4 min/solicitud | Media | Medio | Mantener parser local determinista + Gemini opcional con redacción PII (`requestAiPrivacy.ts`) y chequeo automático de topamientos/aforo | Nivel 2 | 25–45 s | ~78 % tiempo | Parcialmente existente (`QuickRequestCreatorModal`) | Revisión obligatoria (`isReviewed`) antes de crear | Existente (proteger en M2) |
| 2. Reservas | Liberar hueco y ofrecer alternativas tras cancelar/eliminar una reserva (`ReservationDetailModal`) | Media (3–10/semana) | 2–5 min/cancelación | Media | Medio | Evento reactivo `reservation.cancelled` que libera `schedule_slots`/cupos y notifica tramos liberados para solicitudes compatibles | Nivel 3 | 10–20 s | ~85 % tiempo | Pendiente (entorno aislado M5) | Coordinador decide si reasigna o agenda nueva actividad | Parcialmente existente (M2) |
| 2. Reservas | Priorizar y revisar solicitudes de eliminación (`PendingDeletionsModal`) | Media (semanal) | 1–2 min/solicitud | Baja | Alto | Ordenar por urgencia temporal (hoy/próximas 48h primero) con vista previa de impacto en series/recursos | Nivel 2 | 15–25 s | ~75 % tiempo | Pendiente (entorno aislado M5) | Decisión exclusiva Admin/Coordinador (`authorize`/`reject`) | Pendiente (M4) |
| 3. Espacios | Reubicar reservas afectadas al crear un bloqueo de mantención (`SpaceBlockModal` -> `DistributionPlannerModal`) | Baja-Media (mensual/semanal) | 10–20 min/bloqueo | Alta | Alto | Al detectar impacto (`BR-14`), ofrecer salto directo con reservas afectadas precargadas al planificador de distribución | Nivel 3 | 1–2 min | ~85 % tiempo | Pendiente (entorno aislado M5) | Admin aprueba reubicación o cancelación y activación de salas | Pendiente (M2) |
| 3. Espacios | Recalcular ocupación en vivo de tableros (`SpaceDashboard` / `SpaceAvailabilityModal`) | Muy alta (continua) | N/A (cálculo UI) | Media | Bajo | Índice incremental de disponibilidad actualizado solo ante eventos `reservation.*` / `space.block_saved` | Nivel 4 | < 10 ms/evento | ~90 % cómputo/pasos | Pendiente (entorno aislado M5) | Sin intervención (solo lectura determinista) | Parcialmente existente (M2) |
| 4. Actividades Recurrentes | Asignar espacio y categoría en importación masiva de talleres (`WorkshopImport`) | Baja-Media (inicio de período) | 10–25 min/planilla | Media | Medio | Pre-sugerir espacio y categoría según historial de talleres/profesores y validar lote completo previo a guardar | Nivel 2 | 2–4 min | ~80 % tiempo | Pendiente (entorno aislado M5) | Operador revisa y aprueba tabla de importación | Parcialmente existente (M2) |
| 4. Actividades Recurrentes | Evaluar impacto completo al editar/suspender/eliminar una serie (`RecurringSeriesScopeSelector` / `AdminRecurringView`) | Media (semanal) | 2–4 min/edición | Alta | Alto | Resumen unificado previo de fechas afectadas, feriados omitidos, conflictos, equipamiento, tortas y excepciones protegidas | Nivel 2 | 15–30 s | ~85 % tiempo | Parcialmente validado (`optimizacion-ux`) | Usuario confirma alcance (`single`/`future`/`series`/`dateRange`/`selected`) | Parcialmente existente (M2) |
| 5. Inscripciones y Cupos | Validar aforo de sala y sobrecupo en eventos (`checkSpaceCapacityWarning`) | Alta (cada reserva) | 15–30 s/reserva | Baja | Medio | Validación automática en vivo (advertencia en reserva estándar, bloqueo en distribución automática `BR-13`) con sugerencia de sala mayor | Nivel 4 | < 1 s | ~95 % cálculos | Existente en `businessRulesEngine` | Usuario elige sala mayor o asume advertencia | Parcialmente existente (M2) |
| 5. Inscripciones y Cupos | Controlar límite de 2 cumpleaños diarios (`birthdayLimit.ts`) | Media (semanal) | 1–2 min/verificación | Media | Medio | Validación determinista cliente + transacción servidor (`BR-11`) con sugerencia automática de fechas cercanas con cupo libre | Nivel 4 (valid.) / Nivel 1 (sug.) | < 2 s | ~95 % cálculos | Existente (`birthdayLimit.ts`) | Excepción exclusiva Admin/Coordinador | Parcialmente existente (M2) |
| 5. Inscripciones y Cupos | Controlar cupo anual de tortas municipales (`reservationCakes.ts`) | Baja-Media (eventos municipales) | 1–2 min/consulta | Media | Alto | Verificación atómica en vivo en `ReservationCakePicker` y reserva/devolución transaccional al crear/cancelar | Nivel 4 | < 1 s | ~95 % errores cupo | Existente (`server/reservationCakes.ts`) | Operador selecciona cantidad de tortas por fecha | Existente (proteger en M2) |
| 5. Inscripciones y Cupos | Registrar asistencia real separada de previsión (`QuickCheckInModal`) | Alta (diaria) | 30–60 s/actividad | Baja | Medio | Registro rápido con valores pre-cargados, separación `cantidadParticipantes` vs. `participantesReales` y bloqueo en inactivas (`BR-03`) | Nivel 2 | 10–15 s | ~75 % tiempo | Validado en Edge (`optimizacion-ux`) | Auxiliar/operador confirma asistencia real | Existente (proteger en M3/M4) |
| 5. Inscripciones y Cupos | Gestión nominal de inscritos individuales y lista de espera con promoción asistida | N/A (fuera de esquema actual) | Manual externo (planillas) | Alta | Alto | Diseñar colección `inscripciones_actividad` + reglas de cupo nominal, detección de duplicados y lista de espera asistida sin reasignación automática sin regla | Nivel 2–3 (propuesto) | N/A (propuesto) | ~70 % estimado | No aplica (requiere modelo nuevo) | Aprobación institucional de reglamento y reasignación | Propuesta acotada (`Pendiente`) |
| 6. Recursos y Logística | Pre-sugerir montaje de sala (`montaje`) según tipo de actividad y aforo | Alta (cada evento/taller) | 20–40 s/reserva | Baja | Bajo | Pre-selección contextual sugerida (`auditorio`, `aula`, `mesas`, `circulo`, `despejado`) con instrucciones editables | Nivel 1 | 2–5 s | ~85 % tiempo | Pendiente (entorno aislado M5) | Usuario acepta o cambia montaje | Pendiente (M3) |
| 6. Recursos y Logística | Preparar listado diario/semanal de montaje, equipamiento y tortas para auxiliares | Alta (diaria) | 10–15 min/día | Media | Bajo | Generador consolidado determinista (`logisticsSummary.ts`) por jornada/semana con horas, salas, equipos, notas y montaje | Nivel 2 | 15–30 s | ~95 % tiempo | Pendiente (entorno aislado M5) | Auxiliar/Coordinador confirma ejecución física | Pendiente (M3) |
| 6. Recursos y Logística | Monitorear stock bajo en inventario (`AdminInventory`) y reservas con déficit de equipos | Media (semanal) | 5–10 min/revisión | Media | Medio | Alertas automáticas clasificadas por déficit (`detectAllEquipmentShortages`) y stock `<= minimumQuantity` enviadas al Panel Inteligente | Nivel 3 | < 5 s | ~90 % tiempo | Pendiente (entorno aislado M5) | Encargado repone inventario o reasigna equipos (sin liberación física auto) | Pendiente (M3/M4) |
| 7. Cálculos, Informes y Documentos | Unificar KPIs de ocupación real, asistencia real vs. prevista y totales (`reservationMetrics.ts`) | Alta (semanal/mensual) | 15–30 min/cálculo | Media | Medio | Motor único incremental en `reservationMetrics.ts` consumido por `AnalyticsView`, `SpaceDashboard`, `ApplicantDirectoryView` y exportaciones | Nivel 4 | < 50 ms | ~95 % cálculos manuales | Parcial (`computeAnalyticsSummary`) | Interpretación administrativa de indicadores | Parcialmente existente (M3) |
| 7. Cálculos, Informes y Documentos | Generar informes administrativos filtrables (diario/semanal/mensual/anual) con trazabilidad de emisión | Media-Alta (semanal/mensual) | 10–20 min/informe | Media | Bajo | Generador determinista (`reportGenerator.ts`) que estampa período, filtros aplicados, `America/Santiago` y conteos verificables | Nivel 2 | 15–30 s | ~85 % tiempo | Pendiente (entorno aislado M5) | Usuario elige período/filtros y valida antes de exportar | Pendiente (M3) |
| 7. Cálculos, Informes y Documentos | Emitir documentos repetitivos (Carta de Compromiso, reporte semanal de lunes) mediante plantillas | Alta (diaria/semanal) | 3–6 min/documento | Baja-Media | Medio | Plantillas reutilizables con autocompletado y vista previa (`documentTemplates.ts`), bloqueando firmas/declaraciones automáticas sin respaldo | Nivel 2 | 20–40 s | ~80 % tiempo | Parcial (`CommitmentLetterModal`) | Revisión obligatoria y firma humana/institucional | Parcialmente existente (M3) |
| 8. Alertas, Panel y Recordatorios | Deduplicar y priorizar alertas (`NotificationCenterModal`) por importancia, urgencia e intervención | Alta (diaria) | 3–5 min/revisión | Media | Medio | Clasificador determinista con clave de deduplicación (qué ocurrió, entidad, acción) evitando repetición y saturación | Nivel 4 | < 1 s | ~80 % ruido operativo | Pendiente (entorno aislado M5) | Usuario atiende o descarta alertas accionables | Pendiente (M4) |
| 8. Alertas, Panel y Recordatorios | Consolidar pendientes operativos (eliminaciones, conflictos, check-ins vencidos, cartas, evaluaciones) | Alta (diaria) | 10–15 min/día revisando 5 vistas | Media | Medio | Panel Inteligente de Tareas Pendientes (`smartPendingTasks.ts`) priorizado por reglas objetivas con acceso directo al registro | Nivel 2–3 | 1–2 min/día | ~85 % tiempo búsqueda | Pendiente (entorno aislado M5) | Operador ejecuta o aprueba cada pendiente | Pendiente (M4) |
| 8. Alertas, Panel y Recordatorios | Diferenciar vencimiento temporal de confirmación administrativa efectiva en estados | Continua | Revisión manual | Media | Alto | Máquina de estados determinista: transiciones automáticas solo marcan condición temporal (`vencida sin check-in`), nunca confirman asistencia/entrega física | Nivel 3–4 | < 1 s | ~90 % errores estado | Parcial (`businessRulesEngine`) | Confirmación humana obligatoria para hecho físico (`realizada: 'Sí'`) | Pendiente (M4) |
| 9. Mantenimiento, Backups y Seguridad | Ejecutar plan de normalización mecánica (`buildControlledNormalizationPlan`) en lote | Baja-Media (mensual/por lote) | 15–45 min manual | Media | Medio | Controlador por lotes (`batchAutomationRunner.ts`) con vista previa, límite por chunk, progreso, cancelación, reintento sin duplicar exitosos y reporte de rechazados | Nivel 2–3 | 1–2 min | ~90 % tiempo | Pendiente (entorno aislado M5) | Admin revisa plan y aprueba ejecución del lote | Pendiente (M4) |
| 9. Mantenimiento, Backups y Seguridad | Purgar `schedule_slots` vacíos >30 días usando fecha `America/Santiago` (`server.ts:641`) | Diaria (programada) | N/A (automático con bug TZ) | Baja | Medio | Corregir cálculo de fecha de corte en `executeExpiredSlotsCleanup` a `America/Santiago` + respetar `guardedSlotCleanup` | Nivel 4 | < 2 s | 100 % precisión TZ | Bug verificado en `server.ts:648-651` | Sin intervención (solo vacíos históricos) | Pendiente (M4) |
| 9. Mantenimiento, Backups y Seguridad | Despacho programado de planillas por correo (`scheduledDispatch.ts`) | Semanal/diaria | 10–15 min/envío | Media | Medio | Mantener `singleFlight` + `scheduledRetryGate` + evaluación de Cloud Scheduler vs. Apps Script sin depender de navegador abierto | Nivel 3–4 | Automático (< 10 s) | ~95 % tiempo | Existente (`server/scheduledDispatch.ts`) | Admin configura destinatarios, alcance y habilitación | Existente (evaluar infra M4) |
| 9. Mantenimiento, Backups y Seguridad | Respaldo automático cada 15 días (`backupService.ts` + `App.tsx:706`) | Quincenal | 5–10 min/control | Media | Alto | Evaluar endpoint programado server-side compatible con Cloud Run/Scheduler + lease distribuido para no depender de navegador Admin abierto | Nivel 4 | Automático | 100 % continuidad | Parcial (`backupScheduleCoordinator.ts`) | Admin protege copias y autoriza restauraciones | Parcialmente existente (M4) |
| 9. Mantenimiento, Backups y Seguridad | Supervisar, pausar y auditar reglas de automatización (`actorType: 'user' \| 'system'`) | Continua / bajo demanda | N/A (inexistente) | Media | Alto | Registro de reglas + `automationControl.ts` (pausa por regla y kill-switch global Admin) + trazabilidad en `audit_logs` diferenciando usuario vs. sistema | Nivel 4 (controlado) | Inmediato | 100 % trazabilidad | Implementado núcleo M1 (pruebas Node 22) | Admin/Coord. habilita o pausa reglas | Implementado núcleo (M1) / UI en M4 |
| 9. Mantenimiento, Backups y Seguridad | Registrar cambios de reservas con trazabilidad diferenciada usuario vs. sistema y redacción de secretos/PII | Continua (cada commit/auditoría) | N/A (sin `actorType`) | Media | Alto | Extensión retrocompatible `actorType` y `automationRuleId` en `AuditChangeLogEntry`, `storageService.ts`, `server/automationAudit.ts` y `server/reservationApi.ts` | Nivel 4 | Inmediato | 100 % trazabilidad | Implementado núcleo M1 (pruebas Node 22) | Lectura en `AuditLogModal` / reversión exclusiva Admin/Coord. | Implementado (M1) |

---

## 6. Arquitectura Implementada en M1: Registro de Reglas, Bus de Eventos y Supervisión

### 6.1 Registro Centralizado de Reglas Deterministas (`src/utils/automationRuleRegistry.ts`)
Proporcional a la complejidad real del sistema y complementario a `BUSINESS_RULES_CATALOG` (`BR-01`..`BR-15` en `src/utils/businessRulesEngine.ts`), se definieron **17 reglas deterministas** en `AUTOMATION_RULES_CATALOG` cubriendo los **9 dominios** (`reservas`, `espacios`, `recurrencia`, `cupos`, `recursos`, `calculos`, `alertas`, `lotes`, `limpieza`) y anclando todas las reglas `BR-01`..`BR-15`.

Cada `AutomationRuleDefinition` implementa los **13 atributos obligatorios** exigidos por R2 (más `nivel` y `dominio`):
1. `id` (`AUTO-RES-01`..`AUTO-CLN-01`)
2. `nombre`
3. `desencadenante` (tipo de evento de dominio o arreglo de eventos)
4. `condiciones` (predicado determinista + `conditionFn` opcional pura)
5. `accion` (acción determinista + `actionFn` opcional)
6. `prioridad` (orden determinista `(prioridad, id)`)
7. `permisos` (`requiredRoles`, `requireManager`, `requireHumanConfirmation`, `permissionKey`)
8. `frecuencia` (`por_evento`, `bajo_demanda`, `diaria`, `semanal`, `periodica`)
9. `dependencias` (referencias a `BR-*` o `AUTO-*` validadas como grafo acíclico mediante DFS de 3 colores en `validateRuleRegistry`)
10. `reversibilidad` (`total`, `parcial`, `solo_lectura`, `no_aplica`)
11. `recuperacion` (estrategia explícita de respaldo/reintento/rollback)
12. `estado` (`activa`, `pausada`, `deshabilitada`)
13. `trazabilidad` (`auditAction`, `actorType: 'system' | 'user'`, `logLevel`, `redactPii: true`)

### 6.2 Bus Reactivo Idempotente (`src/utils/automationEventBus.ts`)
El `AutomationEventBus` procesa eventos tipados (`AutomationEvent`: `eventId`, `type`, `entityId`, `entityType`, `timestampSantiago`, `actorId`, `actorType`, `correlationId`, `depth`, `visitedRuleIds`, `idempotencyKey?`, `payload`) garantizando:
- **Idempotencia acotada:** caché LRU/FIFO con límite (`DEFAULT_MAX_IDEMPOTENCY_ENTRIES = 2000`) por `idempotencyKey` o `${type}:${entityId}:${correlationId}`.
- **Control de concurrencia y reentrada:** cola mutex por `lockKey` (`entityType:entityId`), permitiendo reentrada segura en cascadas hijas (`emitChildEvent`) sin interbloqueos mientras serializa eventos concurrentes sobre la misma entidad.
- **Prevención de bucles infinitos y dependencias circulares:** corte estricto `depth <= MAX_AUTOMATION_DEPTH` (`5`) y omisión inmediata si `rule.id` ya figura en `visitedRuleIds` (`CYCLE_DETECTED`).
- **Compuerta de control, RBAC y confirmación humana:** verifica `isAutomationExecutionAllowed`, roles/permisos (`reservationPermission`, `canManageAutomationControl`) y `requireHumanConfirmation` antes de invocar manejadores.
- **Aislamiento de errores:** cada regla se ejecuta en bloque `try/catch` independiente con sanitización de mensajes (`sanitizeErrorMessage`), sin abortar reglas hermanas ni filtrar secretos/PII.

### 6.3 Supervisión Administrativa y Trazabilidad `actorType` (R4)
- **Control administrativo (`src/utils/automationControl.ts`):** `setGlobalKillSwitch` (detención de emergencia *fail-closed*) y `setRuleControlStatus` (`activa` / `pausada` / `deshabilitada`) restringidos a `Administrador` / `Coordinador` (`canManageAutomationControl`). `canModifyAutomationSecurityPolicy` delega estrictamente en `isReservationPermissionAdmin` (`cristian shute`).
- **Trazabilidad retrocompatible (`src/types.ts`, `src/services/storageService.ts`, `server/automationAudit.ts`, `server/reservationApi.ts`):**
  - `AuditActionType` incorpora `'AUTOMATION_EXECUTION' | 'AUTOMATION_CONTROL'`.
  - `AuditChangeLogEntry` agrega los campos opcionales `actorType?: 'user' | 'system'` y `automationRuleId?: string`, preservados por `sanitizeAuditEntriesForLocalStorage`, `commitTrusted` y `/api/audit/record` (sin alterar la lectura o restauración de registros legados).
  - `server/automationAudit.ts` implementa `redactAutomationPayload` y `redactAutomationText` para eliminar recursivamente llaves sensibles (tokens, contraseñas, API keys, RUT, domicilios, adjuntos `dataUrl`, teléfonos, correos) antes de escribir en `audit_logs`.

---

## 7. Próximos Hitos Incrementales Planificados

| Hito | Alcance principal | Estado |
|---|---|---|
| **M1** | Auditoría R1 + Matriz 13 columnas, Registro de Reglas, Event Bus idempotente, Kill-Switch y Trazabilidad `actorType` | **Completado (núcleo + pruebas Node 22)** |
| **M2** | Autocompletado contextual y contradicciones, reservas/cupos/liberación de tramos y previsualización unificada de series recurrentes | Planificado |
| **M3** | Listados logísticos, unificación de KPIs (`reservationMetrics`), informes periódicos estampados y plantillas con vista previa segura | Planificado |
| **M4** | Alertas deduplicadas, Panel Inteligente de Tareas Pendientes, corredor por lotes, corrección TZ `America/Santiago` en `executeExpiredSlotsCleanup` e UI de Supervisión | Planificado |
| **M5** | Medición línea base vs. post-implementación, suite aislada de hasta 300 escenarios sintéticos e Informe Técnico y Administrativo Final | Planificado |
