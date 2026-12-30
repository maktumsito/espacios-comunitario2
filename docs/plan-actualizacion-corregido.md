# Plan de actualización del calendario de espacios comunitarios

**Centro Comunitario Diaguitas · Versión 2 · 30 de diciembre de 2026**

**Estado** — Cambios preparados para revisión en GitHub. La activación en producción queda sujeta a la comprobación de accesos, al respaldo y al despliegue coordinado de aplicación y reglas.

| Fase | Estado de la implementación local |
|---|---|
| 0 | Referencia Git conciliada y medición de CPU antes y después. Se midió también el navegador con un conjunto sintético en escritorio y móvil. Los tiempos de arranque variaron entre muestras y no bastan para certificar el rendimiento de producción. El estado público confirmó que el servidor está habilitado. Queda pendiente comprobar los perfiles y la recuperación de datos con acceso administrativo. |
| 1 | Comandos de reglas, auditoría e integración con Auth y Firestore en el proyecto ficticio `demo-espacios`. Los emuladores fijados requieren Java 25. |
| 2 | Reservas, colección histórica y franjas se escriben mediante la API. Feriados, medias jornadas y horario extendido requieren autorización del perfil. Una aprobación anterior se conserva si la ocupación sigue igual. Las claves históricas se descartan al guardar. |
| 3 | Fin de año calculado por fecha, pruebas de medianoche y cupo de cumpleaños en el servidor. El emulador comprueba que la escritura directa queda rechazada, incluso para un gestor autenticado. |
| 4 | Validación Zod de guardado de reservas, bloqueos, calificaciones, perfiles, contraseñas, inventario y correo. La resolución de semver usada por jsonwebtoken se fijó en 7.8.6. Se conservan los contratos de lectura. Los comentarios heredados de más de 2.000 caracteres deben corregirse expresamente al editar. |
| 5 | GitHub Actions ejecuta tipos, reglas, auditoría, pruebas unitarias, compilación, integración y Chromium. La suite de navegador cubre acceso, ciclo de reserva, permisos, validación de textos y concurrencia de cumpleaños en escritorio y móvil. |
| 6 | La entrega a GitHub precede al despliegue en producción. Antes de aplicar las reglas, comprobar una cuenta de cada rol autorizado, la versión del servidor, el respaldo y la reversión. Mantener las escrituras pausadas si el servidor no está disponible. |

**Base técnica** — [maktumsito/espacios-comunitario2 · fe601f2](https://github.com/maktumsito/espacios-comunitario2/tree/fe601f27ac32b05ce0f8135313a2dbf242dc4a6a). La carpeta de trabajo predeterminada es `C:\Users\crist\OneDrive\Escritorio\proyecto calendario`. Su revisión local era `f2fa36f` y la de Descargas era `d332206`. Comprobar nuevamente las tres referencias antes de integrar.

## 1. Decisión y alcance

**Recomendación** — Ejecutar por entregas pequeñas. Empezar por las pruebas que permiten detectar pérdidas de permisos o reservas. Dar prioridad al cambio de año y a la autorización de operaciones sensibles. Mantener el calendario propio, la interfaz y las funciones de negocio existentes.

La actualización debe permitir que dos funcionarios trabajen simultáneamente sin producir reservas incompatibles, que las excepciones tengan un responsable identificable y que una reserva válida pueda guardarse con los mismos criterios en todas las rutas habilitadas.

| Tecnología | Decisión | Motivo y límite |
|---|---|---|
| Zod | Ampliar la instalación actual, ^4.6.6 en la referencia | Compartir validaciones entre formularios y Express. Las reglas de Firestore se verifican aparte. |
| Playwright | Conservar Playwright y añadir @playwright/test en desarrollo | Fijar una versión compatible con la resuelta en el archivo de bloqueo. Probar navegador, API y persistencia. |
| React Hook Form | Postergar | Evaluar un formulario secundario solo si las mediciones evidencian problemas de estado o rendimiento. |
| TanStack Query | Mantener la caché actual | Evitar una segunda gestión de suscripciones, invalidaciones y datos históricos. |
| TanStack Table | Dejar fuera | Reconsiderar si se necesitan tablas complejas con agrupación, filtros y paginación. |
| CASL | Dejar fuera | Centralizar primero las decisiones en TypeScript y comprobar su equivalencia con Firestore. |

Quedan fuera el rediseño visual, la sustitución del motor de calendario, la eliminación de colecciones históricas y los cambios de roles sin validación funcional. No se prevén licencias nuevas. Medir por separado el consumo de Firestore, servidor y minutos de integración continua.

## 2. Plan de entregas y esfuerzo

| Fase | Entregable verificable | Horas estimadas |
|---|---|---:|
| 0 | Base de trabajo conciliada y mediciones reproducibles | 3–5 |
| 1 | Pruebas críticas aisladas con emuladores | 6–10 |
| 2 | Política de acceso y excepciones coherentes | 10–18 |
| 3 | Cupos, recurrencias, noches y cambio de año | 8–16 |
| 4 | Validaciones compartidas por entidad | 10–16 |
| 5 | Pruebas completas en navegador y GitHub Actions | 12–20 |
| 6 | Ensayo de recuperación, publicación y seguimiento | 4–8 |
| **Total** | **Estimación inicial de ingeniería** | **53–93** |

La estimación presupone que se reutilizan los servicios existentes. Revisarla al cerrar la fase 0 si se requiere migrar todas las escrituras al servidor, reconstruir datos históricos o modificar infraestructura. Las mejoras opcionales de la sección 12 se estimarán aparte.

**Entrega urgente de calendario** — Una vez disponibles las pruebas de fechas de la fase 1, adelantar el apartado 3A de la fase 3 en un cambio independiente. Así se puede corregir el paso a 2027 sin esperar la migración de permisos.

**Responsabilidades propuestas** — Desarrollo implementa y documenta. La administración del centro valida los permisos efectivos y las excepciones. La persona responsable del despliegue verifica respaldos, evidencias y reversión. Registrar quién asume cada función.

## 3. Fase 0 · Preparar una base confiable

### Repositorio y datos

1. Registrar rama, commit, remoto, archivos modificados y archivos sin seguimiento. Comparar con `origin/main` en el repositorio correcto. Conservar los cambios locales y trabajar en una rama limpia desde la referencia conciliada. Evitar sobrescribir la copia del escritorio.
2. Mantener fuera de Git los CSV de reservas, datos personales, credenciales, respaldos y documentos ajenos al cambio. Usar datos sintéticos en desarrollo.
3. Identificar qué versión está desplegada, qué reglas están publicadas y qué rutas de lectura y escritura se usan realmente. Revisar `server/database.ts`, `server.ts`, `src/firebase/gateway.ts`, Vite y las variables del entorno sin registrar sus valores privados.
4. Inventariar creación, edición, eliminación, series, importaciones, restauración y procesos programados. Documentar si cada operación pasa por Express, SDK directo o ambos. Incluir clientes antiguos y la colección heredada `reservas_comunitarias_v2`.
5. Antes de cualquier cambio de datos reales, conservar una copia recuperable de documentos afectados, reglas, índices, configuración y versión desplegada. Ensayar su restauración en aislamiento. Registrar fecha, alcance y responsable.

### Línea base técnica

Usar la versión de Node compatible con el proyecto y el archivo de bloqueo elegido por el equipo. Para el flujo npm, trabajar en una copia limpia con `package-lock.json`. Revisar los scripts y configurar el aislamiento antes de ejecutar pruebas que accedan a servicios.

```powershell
git status --short --branch
git remote get-url origin
git rev-parse HEAD
git fetch origin
git log --left-right --oneline HEAD...origin/main
node --version
npm --version
npm ci
npm run lint
npm test
npm run build
npm run verify:deployment
```

En esta revisión, `lint` ejecuta TypeScript. Se identificaron 193 archivos de prueba, no 193 casos aprobados. Registrar casos ejecutados, omitidos y fallidos. Separar los fallos anteriores del cambio introducido.

**Mediciones corregidas** — Los scripts npm actuales insertan `after` en la primera posición. Para registrar la referencia antes del cambio, invocar directamente los programas tras preparar el navegador y el entorno aislado.

```powershell
npm exec -- tsx scripts/measure-performance.ts before
node scripts/measure-browser.cjs before dist
```

Repetir con `after` y el mismo equipo, navegador, datos, compilación y número de ejecuciones. Si el navegador requiere Edge en Windows, adaptar primero el lanzador y medir ambas versiones con el mismo ejecutable. Registrar mediana y p95 para 500, 2.500 y 10.000 reservas, tiempos de agenda y modal, tamaño gzip inicial y lecturas de arranque. Guardar resultados separados por commit.

**Salida** — Informe de diferencias, inventario de permisos y rutas, estado de pruebas y métricas iniciales. Si se desconoce el modo activo, continuar con pruebas locales y aplazar el cambio de reglas de producción.

## 4. Fase 1 · Crear las pruebas antes de cambiar el comportamiento

### Infraestructura y comandos

Usar el proyecto ficticio `demo-espacios`, Firestore en `127.0.0.1:8087` y Auth en `127.0.0.1:9099`. Verificar las versiones de Java, Firebase CLI y Node compatibles con las herramientas fijadas. Asegurar que cliente, servidor y emuladores comparten el identificador de prueba.

| Comando | Situación inicial | Acción |
|---|---|---|
| npm run test:integration | Existe | Ejecutarlo con emuladores activos. El lanzador actual se limita a dos archivos de Vitest. |
| npm run test:rules | Pendiente | Crear el script con `eslint firestore.rules --max-warnings 0`. Añadir pruebas funcionales separadas de las reglas. |
| npm run test:security-audit | Pendiente | Enlazar `tsx scripts/run-security-audit-tests.mjs` y verificar la resolución de imports TypeScript. |
| npm run test:emulator | Pendiente | Crear un lanzador que inicie Auth y Firestore, ejecute integración y pruebas de reglas, y cierre ambos incluso al fallar. |
| npm run test:e2e:browser | Pendiente | Ejecutar Playwright con servicios de prueba disponibles. |
| npm run test:e2e:ci | Pendiente | Orquestar servicios, datos, pruebas y limpieza sin duplicar emuladores. |

Una vez instalada la CLI fijada, esta es la ejecución de referencia para la integración existente. Ampliar el comando interno para incluir las nuevas pruebas de reglas cuando estén disponibles.

```powershell
npm exec -- firebase emulators:exec --project demo-espacios --only auth,firestore "npm run test:integration"
```

**Aislamiento obligatorio de las pruebas** — Interrumpir si falta un emulador, aparece un proyecto real o se intenta usar un servicio externo. Limitar la red del navegador y del proceso servidor durante los escenarios. Simular correo, Gmail y servicios externos. Vaciar únicamente el proyecto de prueba y recrear los datos entre casos.

### Dos recorridos independientes

- **Servidor** — Activar el modo local de prueba, autenticar con datos ficticios y comprobar Express y el resultado persistido.
- **SDK directo** — Utilizar contextos de usuario autenticados contra las reglas cargadas en el emulador. Incluir el escritor real cuando la aplicación soporte esa ruta. Separar las tareas privilegiadas de preparación de los datos de las operaciones que se quieren comprobar.

En `server/database.ts`, el modo local o la presencia del emulador habilitan la base del servidor. Una prueba del navegador en modo local por sí sola no acredita cobertura del SDK directo. Registrar qué ruta se ejecutó.

**Pruebas iniciales** — Cubrir permisos ausentes y explícitos, usuarios inactivos, excepciones, dos reservas simultáneas, tres cumpleaños para dos cupos, paso de año, medianoche y límites de comentarios. Documentar los casos que exponen defectos actuales y convertirlos en pruebas obligatorias al corregirlos.

**Salida** — Ambas rutas tienen evidencia diferenciada y las pruebas se repiten desde datos limpios. Si se retira una ruta, comprobar que rechaza las escrituras correspondientes.

## 5. Fase 2 · Permisos y autorizaciones

**Archivos principales** — `src/shared/authorizationPolicy.ts` (nuevo), `src/utils/userPermissions.ts`, `src/services/authService.ts`, `server.ts`, `server/dataApi.ts`, `server/reservationApi.ts`, `firestore.rules`.

### 2A. Conservar el acceso legítimo

1. Obtener un inventario agregado de roles, alias, usuarios inactivos, permisos ausentes y valores explícitos. Separar crear, editar, eliminar, calificar, restaurar, administrar usuarios y autorizar excepciones.
2. Comparar los resultados actuales de interfaz, API y reglas. En particular, la interfaz admite valores explícitos, las reglas conceden algunos permisos ausentes y la consulta de perfil del servidor trata de manera distinta a Coordinador.
3. Validar con administración la matriz resultante. Preparar una simulación de normalización con recuentos antes y después. Evitar conceder privilegios por similitud de nombres o sustituir un valor explícito por un valor predeterminado sin revisar el caso.
4. Aplicar la normalización de forma repetible y por lotes, con respaldo y registro de cambios. Comprobar que se conserva el acceso administrativo y que cada diferencia tiene justificación antes de endurecer reglas.

| Perfil de prueba | Comportamiento que debe verificarse |
|---|---|
| Sin sesión, no registrado o inactivo | Sin acceso a información protegida ni operaciones de escritura. |
| Consulta y equivalentes de lectura | Solo las lecturas autorizadas. |
| Auxiliar | Lectura y calificación según permisos vigentes. |
| Recepción o Gestión | Creación según permiso vigente. Edición y eliminación solo si están concedidas. |
| Coordinador | Aplicar la política de gestión acordada en las tres capas. Distinguir gestión de reservas y administración de cuentas. |
| Administrador y cuenta principal | Preservar atribuciones verificadas, acceso de recuperación y trazabilidad. |
| Rol desconocido o registro incompleto | Denegar operaciones sin autorización demostrable y registrar la incidencia. |

Esta matriz define casos de prueba. La política definitiva se deriva de los permisos aprobados del centro. Probar para cada operación los valores verdadero, falso y ausente, incluyendo usuarios heredados.

### 2B. Unificar las decisiones

- Compartir funciones puras de autorización entre cliente y servidor. Aplicar reglas equivalentes en Firestore y ejecutar la misma matriz de casos contra cada capa. Validar el estado activo y la revocación de permisos, incluidas sesiones almacenadas en caché.
- Revisar `lookupClientSdkUserProfile`, `canCreateRes`, `canWriteRes`, `canDeleteRes`, `isAdmin` y `isValidUsuarioSistema`. Admitir el campo de estado con valores válidos según el modelo de usuarios. Separar los permisos de gestión de reservas de los privilegios de administración global.
- Reemplazar la dependencia de una identidad personal fija por atributos administrativos protegidos. Mantener una vía de recuperación verificada. Configurar por separado los destinatarios de avisos.
- Comprobar cada escritura de Express. Las bibliotecas de servidor omiten las reglas de Firestore. Usar las [condiciones de seguridad de Firebase](https://firebase.google.com/docs/firestore/security/rules-conditions) como referencia.

### 2C. Excepciones y auditoría

1. Retirar las claves y verificadores de autorización del navegador. Revisar `validationUtils.ts`, `holidayUtils.ts`, `useReservationSaveHandler.ts`, `ReservationModal.tsx` y `ReservationStep2DateTime.tsx`. Invalidar las claves anteriores si siguen operativas. Si el centro requiere una segunda autorización, verificarla en el servidor.
2. Para feriados, medias jornadas, horario extendido, conflictos y cupo de cumpleaños, validar identidad, acción y contexto. Diferenciar los campos persistidos de las opciones transitorias de una petición. No confiar en una marca enviada por el formulario.
3. Permitir conservar una autorización válida al editar un dato ajeno a ella. Reevaluarla al cambiar fecha, horario, sala o circunstancia que la justificó. Evitar que un usuario ordinario pueda crear, sustituir o reutilizar una autorización fuera de su contexto.
4. Registrar actor, motivo, fecha, reserva y `operationId` en la auditoría pertinente. Evitar contraseñas, claves y datos personales innecesarios. Revisar la compilación y los mapas de código para comprobar la retirada de valores anteriores.

**Decisión de arquitectura** — Preferir el servidor para operaciones sensibles si la disponibilidad, permisos de infraestructura y continuidad operativa están verificados. En ese caso, cerrar en reglas las escrituras directas equivalentes y probar el rechazo. Si se conserva el SDK directo, demostrar que las reglas garantizan las mismas restricciones. Cuando una operación requiera verificación exclusiva del servidor, mantenerla indisponible durante una caída y conservar el borrador.

**Salida** — Matriz completa aprobada, sin accesos inesperados ni pérdida de permisos legítimos. Intentos sin sesión o sin permisos rechazados con el resultado correspondiente. Ningún secreto operativo en la aplicación compilada.

**Reversión** — Conservar reglas y servidor compatibles por versión. Ante una discrepancia, suspender la operación afectada y restaurar el último conjunto seguro. Recuperar únicamente registros alterados por la migración que no tengan cambios posteriores.

## 6. Fase 3 · Fechas, concurrencia y capacidad

### 3A. Cambio de año y recurrencias

Corregir las cinco referencias fijas de fin de 2026 detectadas en `SpaceBlockModal.tsx` y `AdminRecurringView.tsx`. Distinguir valores de respaldo, botones de fin de año y fechas que ya fueron guardadas.

- Usar el año de la fecha de inicio seleccionada para la acción «Hasta fin de año». Si se está consultando 2027 desde diciembre de 2026, el resultado debe ser 31 de diciembre de 2027.
- Mantener la duración inicial prevista cuando el formulario propone dos meses. Calcular fechas según el calendario local del centro y evitar desplazamientos de día por UTC.
- Conservar fechas históricas y finales explícitos de series existentes. No sustituir fechas en archivos de datos mediante reemplazo general.
- Probar diciembre de 2026 a enero de 2027, diciembre de 2027 a enero de 2028, 29 de febrero de 2028, último día del mes y una serie que cruza el cambio de año. Verificar creación, edición y cancelación de una ocurrencia y de la serie.

### 3B. Reservas nocturnas y conflictos

Reutilizar `validateTimeRange` y el indicador `terminaDiaSiguiente`. Comprobar que el servidor y las reglas respetan los mismos límites horarios y de duración. Representar el final en la fecha correcta antes de comparar intervalos.

| Caso | Resultado esperado |
|---|---|
| 09:00 a 12:00 en el mismo día | Admitir si hay disponibilidad. |
| 15:00 a 14:00 sin cambio de día | Rechazar. |
| 22:00 a 02:00 con cambio de día | Admitir si se cumplen horario, autorización y disponibilidad de ambas fechas. |
| Otra reserva a las 01:00 del segundo día | Detectar conflicto con la reserva nocturna. |
| Fin e inicio iguales | Aplicar la política de duración vigente, con prueba explícita. |

Verificar salas compuestas y subespacios, bloqueos, montaje, feriados y media jornada. Probar el límite de las 13:30 según la política activa. Al mover o eliminar, liberar los segmentos anteriores de `schedule_slots` sin afectar otras reservas.

### 3C. Máximo de dos cumpleaños por fecha

**Archivos** — `src/utils/birthdayLimit.ts`, `src/services/reservationWriter.ts`, `server/reservationApi.ts`, `firestore.rules` y pruebas de persistencia.

1. Confirmar qué actividades y estados consumen cupo. Usar la fecha local y la clasificación actual del dominio. Identificar excepciones históricas, duplicados y fechas con más de dos registros. Conservarlas para revisión.
2. Verificar primero la transacción del servidor bajo concurrencia real. Si todas las operaciones pasan por un único servicio que garantiza el límite, evitar mantener un segundo contador.
3. Si se mantiene escritura directa, diseñar un registro diario como `birthday_slots/{fecha}` ligado a los identificadores de reservas. Asegurar que reserva, cupo y ocupación horaria se actualizan de manera indivisible. Las reglas deben comprobar la correspondencia entre documentos. Un contador actualizado únicamente por el cliente es insuficiente.
4. Simular la construcción inicial de cupos y comparar contra reservas existentes. Coordinar las escrituras durante la transición, reconciliar diferencias y habilitar el control solo cuando coincidan los resultados. Si las reglas no pueden garantizarlo, encauzar estas operaciones por el servidor.
5. Usar `operationId` y versiones para que los reintentos no dupliquen reservas, auditorías o cupos. Verificar que las excepciones se autorizan y registran de manera independiente.

| Operación | Comprobación |
|---|---|
| Crear o reintentar | Añadir una sola vez el identificador. |
| Editar sin cambio de fecha ni categoría | Mantener el mismo consumo. |
| Mover a otro día | Validar destino y liberar origen en la misma operación. Si falla, conservar origen. |
| Cambiar de categoría o estado | Añadir o liberar el cupo según corresponda. |
| Eliminar, cancelar o restaurar | Liberar o volver a comprobar la capacidad. No restaurar sobre un cambio posterior. |
| Serie, importación o edición masiva | Evaluar por fecha y lote, prever límites transaccionales y reportar cada resultado. Evitar resultados parciales silenciosos. |
| Excepción autorizada | Registrar motivo y responsable, conservar el recuento real y bloquear nuevas altas ordinarias si el día está lleno. |

**Salida** — Con tres solicitudes válidas en espacios distintos para una fecha vacía se guardan exactamente dos sin excepción. Con un cupo ocupado y dos solicitudes simultáneas se acepta una. Repetir para cada ruta habilitada y combinarlas si coexisten. Verificar la base persistida, las versiones, la auditoría y los cupos.

**Reversión** — Mantener los datos derivados hasta reconciliar las operaciones recientes. Si hay diferencias, detener temporalmente las altas afectadas, corregir los registros a partir de las reservas verificadas y repetir el ensayo concurrente.

## 7. Fase 4 · Validaciones compartidas con Zod

Crear `src/schemas/fieldLimits.ts` y `commonPrimitives.ts`. Reutilizar los validadores vigentes de RUT, teléfono, correo, fecha y hora. Integrar primero `reservationSchema.ts`, después bloqueos, calificaciones, cuentas, contraseñas, inventario y envío de correos. Incorporar cada entidad con sus pruebas.

| Campo | Contrato propuesto | Casos de borde |
|---|---|---|
| comentarios de reserva | Hasta 2.000 caracteres | 1.999, 2.000, 2.001, texto con acentos y caracteres compuestos. |
| espacio de reserva | Entre 1 y 200 según las reglas de reserva | 0, 1, 150, 151, 200 y 201. Comprobar también documentos relacionados. |
| espacio en franjas, bloqueos y calificaciones | Las reglas actuales fijan 150 | Resolver antes del guardado cuando una operación genere varios documentos. Acordar un límite compatible o normalizar identificadores. |
| diasAvisoReemplazo | Opcional, de 0 a 3.650 | Ausente, negativo, cero, máximo y exceso. Confirmar si admite decimales. |
| fechas, horas y recurrencias | Fecha real y rango permitido según el día de término | Año bisiesto, medianoche, año nuevo, rangos invertidos y excepciones. |
| datos de contacto | Aplicar obligatoriedad y formato por tipo de solicitud | Vacíos opcionales, formatos locales, RUT inválido y entradas importadas. |

**Compatibilidad** — Inventariar los registros heredados que excedan los nuevos límites. Permitir su lectura y definir una corrección explícita para su edición. Evitar recortes automáticos y pérdida de información. Previsualizar errores de Excel y CSV por fila y columna antes de escribir.

**Integración** — Inventariar todas las rutas de escritura en Express. Usar `safeParse` en las entradas JSON aplicables, devolver errores por campo con HTTP 400 y mantener separados los errores de autorización y conflicto. Para archivos y otros formatos, validar con el mecanismo adecuado. Conservar los contratos de respuesta que usan los clientes anteriores.

**Salida** — Pruebas de paridad en `src/schemas/__tests__/schemaParity.test.ts` y contra reglas reales del emulador. Verificar también documentos derivados. Demostrar que entradas inválidas no dejan escrituras parciales y que las importaciones válidas conservan sus datos.

**Reversión** — Desactivar o revertir el esquema de la entidad afectada junto con sus consumidores, conservando las restricciones de autorización.

## 8. Fase 5 · Automatización en navegador e integración continua

Añadir `playwright.config.ts`, `e2e/fixtures/emulator.ts`, pruebas en `e2e/specs/` y `.github/workflows/ci.yml`. Separar las pruebas de navegador de las pruebas Vitest existentes en `tests/e2e/`. Mantener las pruebas rápidas con datos simulados para diagnóstico.

- Empezar con un proceso de prueba por entorno, Chromium de escritorio a 1366 × 860 y móvil a 390 × 844. Añadir anchos de 320 y 768 píxeles. Ejecutar Firefox y WebKit en la comprobación ampliada.
- Usar reloj fijo para capturas, zona horaria del centro y datos reproducibles. Crear usuarios independientes para concurrencia. Esperar la disponibilidad real de cada servicio antes de abrir el navegador.
- Ejecutar en cada solicitud de integración y actualización de la rama principal. Instalar dependencias fijadas, comprobar tipos y reglas, ejecutar auditoría y Vitest, compilar, verificar el despliegue, arrancar emuladores, probar integración y navegador, publicar informes y cerrar procesos.
- Conservar trazas de fallos con datos sintéticos y acceso limitado. Evitar credenciales de producción. Separar la descarga de herramientas del período de pruebas aislado.

### Matriz de aceptación

| ID | Escenario | Evidencia que debe quedar registrada |
|---|---|---|
| E01 | Acceso y sesión | Entrar y salir con cada rol, rechazar cuentas no registradas o sin verificación cuando corresponda, revocar sesión en otra pestaña y comprobar que no quedan datos de la cuenta anterior. |
| E02 | Ciclo de reserva | Crear, consultar, editar y eliminar. Probar recurrencia, borrador, cartas y restauración. Confirmar versiones, auditoría y liberación de sala. |
| E03 | Concurrencia | Dos funcionarios reservan la misma sala y hora. Solo una operación ordinaria se confirma. Una edición con versión antigua no sobrescribe la nueva. |
| E04 | Cumpleaños | Ejecutar las dos carreras de la fase 3C, cambio de fecha, cancelación, reintento y excepción autorizada. Comparar documentos y cupos. |
| E05 | Horarios especiales | Probar cruces parciales y totales, salas compuestas, mantención, feriados, media jornada, horario extendido y medianoche. Verificar el motivo comunicado al usuario. |
| E06 | Permisos | Repetir la matriz por rol y operación en interfaz, servidor y reglas. Verificar rechazo de cambios privilegiados y conservación de autorizaciones válidas. |
| E07 | Pérdida de conexión | Cortar antes y después de confirmar. Recuperar borrador y reintentar con el mismo identificador. Confirmar una única reserva. |
| E08 | Integridad | Probar límites de texto, RUT, teléfono, correo, importación, restauración desde auditoría y cambio posterior que impide restaurar. |
| E09 | Dispositivos y accesibilidad | Agenda, filtros, reserva, detalle y calificación en cuatro anchos. Comprobar teclado, foco, etiquetas y ancho de página sin desbordamiento superior a un píxel. |
| E10 | Regresión visual y técnica | Comparar componentes estables con reloj fijo. Revisar errores de consola, excepciones, tamaño inicial y tiempos respecto de la referencia. |
| E11 | Cambio de año | Verificar series y bloqueos 2026–2027 y 2027–2028, año bisiesto y conservación de finales históricos. |
| E12 | Migración y recuperación | Simular perfiles incompletos, normalización repetida, reconciliación de cupos y reversión sin borrar operaciones posteriores. |

### Umbrales propuestos

| Indicador | Condición de aceptación |
|---|---|
| Funcionalidad | Todos los casos críticos aprobados. Ningún caso crítico omitido. |
| Repetibilidad | Tres ejecuciones consecutivas correctas sin reintentos que oculten fallos. Seguir midiendo intermitencias después. |
| Validación | p95 hasta un 10 % superior a la referencia en condiciones equivalentes. Investigar desviaciones antes de publicar. |
| Descarga inicial | Crecimiento gzip de hasta un 3 % respecto de la base. |
| Firestore | Sin aumento injustificado de lecturas de arranque. Medir aparte lecturas y escrituras adicionales por reserva. |
| Integración continua | Objetivo inicial de ocho minutos en el ejecutor de referencia. Ajustar con mediciones reales y separar la suite ampliada si hace falta. |
| Aislamiento | Cero accesos a producción y cero correos reales durante las pruebas. |

**Salida** — Informes de ejecución, trazas de fallos y comparativa antes/después. Hacer obligatorias las comprobaciones críticas cuando el entorno sea estable. Si falla la infraestructura, conservar las pruebas funcionales y corregir el entorno antes de exigir el flujo completo.

## 9. Fase 6 · Publicación controlada y reversión

### Antes de publicar

- [ ] Registrar la versión candidata, reglas, índices y configuración compatibles.
- [ ] Comprobar respaldo recuperable, ensayo de restauración y responsable de reversión.
- [ ] Confirmar la matriz de permisos y las cuentas heredadas normalizadas.
- [ ] Verificar los doce escenarios y adjuntar resultados reales, incluidos los de la ruta directa o su cierre.
- [ ] Conciliar reservas, franjas horarias y cupos. Documentar excepciones históricas.
- [ ] Validar el cambio de año, una reserva nocturna, una serie y una importación con datos sintéticos.
- [ ] Ensayar clientes antiguos y pestañas abiertas durante la actualización.
- [ ] Registrar métricas, diferencias aceptadas y decisión de publicación.

### Secuencia de despliegue

1. Publicar la corrección independiente de fechas cuando esté verificada.
2. Preparar los índices necesarios y desplegar el servidor compatible con el cliente vigente. Verificar la identidad de servicio y el acceso administrativo.
3. Normalizar cuentas y preparar cupos únicamente si el diseño elegido los requiere. Reconciliar escrituras recientes.
4. Coordinar la actualización del cliente y las reglas. Si una versión antigua puede escribir fuera de la política, pausar esa operación durante la transición y pedir recarga cuando corresponda.
5. Comprobar en el entorno autorizado el acceso, la agenda, los permisos y los registros de errores. Evitar generar reservas ficticias en producción.
6. Revisar al publicar, a las 24 horas y a las 72 horas los rechazos de permisos, errores de guardado, conflictos, diferencias de cupos, latencia, lecturas y costos. Comparar con la línea base.

### Cuándo detener o revertir

| Señal | Respuesta |
|---|---|
| Pérdida de acceso legítimo | Detener la ampliación del despliegue, comparar perfil anterior y actual, recuperar permisos verificados. |
| Escritura sin autorización | Suspender la operación afectada, conservar evidencia y restaurar una política segura. |
| Duplicados o cupos incoherentes | Detener altas afectadas, identificar operaciones por ID y reconciliar antes de reabrir. |
| Reservas nocturnas, históricas o importaciones válidas rechazadas | Revertir el cambio de validación afectado y repetir sus pruebas. |
| Caída del servidor | Mantener borradores e informar el estado. Evitar activar automáticamente una ruta con menores controles. |
| Regresión de rendimiento | Repetir la medición en condiciones equivalentes y aislar el cambio responsable. |

**Principio de recuperación** — Revertir código y reglas como conjunto compatible. Restaurar datos de forma selectiva según versión e identificador de operación. Un respaldo completo anterior a la publicación puede eliminar reservas posteriores si se aplica sin conciliación.

## 10. Evidencia requerida por entrega

Cada cambio debe ser revisable de manera independiente en el repositorio correcto. Separar pruebas, política, reglas, migraciones y aplicación en cambios trazables, con el orden de compatibilidad indicado.

| Entrega | Evidencia mínima |
|---|---|
| Preparación | Commit base, comparación de copias, modos activos, informe de pruebas y mediciones. |
| Pruebas críticas | Datos ficticios, comandos reproducibles, resultados por ruta y defectos identificados. |
| Autorización | Matriz validada, resumen de migración, cobertura de excepciones y revisión del paquete compilado. |
| Calendario y cupos | Casos de diciembre y enero, carreras concurrentes, reconciliación y ensayo de reversión. |
| Validación | Contratos por entidad, límites de campos y muestras sintéticas de importaciones. |
| Automatización | Informes de navegador, emuladores, tiempos y comparación de rendimiento. |
| Publicación | Versiones desplegadas, hora, responsable, incidencias y seguimiento de 72 horas. |

## 11. Riesgos y decisiones pendientes

| Decisión | Criterio para resolverla | Momento límite |
|---|---|---|
| ¿Qué rutas se usan en producción? | Configuración efectiva y evidencia operativa, incluida la compatibilidad con clientes antiguos. | Antes de elegir la estrategia de escritura. |
| ¿Quién autoriza excepciones? | Política vigente del centro por operación y alcance del rol Coordinador. | Antes de aplicar permisos. |
| ¿Se necesita un contador diario? | Prueba concurrente y capacidad de garantizar la regla en todas las rutas. | Antes de crear datos derivados. |
| ¿Cómo tratar textos heredados y nombres de salas largos? | Inventario agregado y prueba de lectura, edición e importación sin pérdida. | Antes de activar los esquemas. |
| ¿Qué costo adicional es aceptable? | Consumo medido por operación, proyección de volumen y presupuesto disponible. | Antes de ampliar el despliegue. |

Mientras se resuelven estas decisiones pueden avanzar las pruebas aisladas, la medición inicial y la corrección de fechas.

## 12. Mejoras complementarias

- **Durante las fases principales** — Retirar la lectura de `test/connection` si se confirma que carece de consumidor en modo directo. Conservar la señal de conectividad útil. Revisar la resolución transitiva de `semver` señalada por el informe original y actualizar solo si el archivo de bloqueo vigente demuestra que corresponde. Comprobar accesibilidad del interruptor de cumpleaños y las etiquetas de formularios.
- **Después de estabilizar** — Medir las lecturas duplicadas de inventario y distribución antes de reutilizar caché. Incorporar progresivamente ESLint para TypeScript y React. Dividir los componentes grandes por responsabilidad con pruebas de comportamiento.
- **Mantenimiento** — Facilitar la consulta de auditoría por `operationId` con acceso restringido. Revisar el uso de colecciones heredadas antes de proponer su archivo. Mantener cualquier eliminación de datos en una intervención separada.

## 13. Referencias y cierre

- [Código de referencia](https://github.com/maktumsito/espacios-comunitario2/tree/fe601f27ac32b05ce0f8135313a2dbf242dc4a6a) y [scripts del proyecto](https://github.com/maktumsito/espacios-comunitario2/blob/fe601f2/package.json).
- [Reglas actuales](https://github.com/maktumsito/espacios-comunitario2/blob/fe601f2/firestore.rules), [servicio de reservas](https://github.com/maktumsito/espacios-comunitario2/blob/fe601f2/server/reservationApi.ts) y [configuración del servidor](https://github.com/maktumsito/espacios-comunitario2/blob/fe601f2/server/database.ts).
- [Firebase · Pruebas de reglas con el emulador](https://firebase.google.com/docs/firestore/security/test-rules-emulator) y [condiciones de las reglas de Firestore](https://firebase.google.com/docs/firestore/security/rules-conditions).

**Criterio de cierre** — Dar por terminada la actualización cuando las operaciones críticas estén verificadas, los permisos legítimos se conserven, los datos cuadren tras el despliegue y el seguimiento de 72 horas no muestre incidencias críticas pendientes. Documentar los resultados reales y las mejoras aplazadas.
