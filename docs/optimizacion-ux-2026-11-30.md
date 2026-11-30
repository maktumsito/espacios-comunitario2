# Optimización de Espacios Comunitarios

Intervención iniciada el 30 de noviembre de 2026. La revisión de diseño del 4 de noviembre describe el punto de partida de agenda y reservas. Esta matriz registra la evidencia disponible para la intervención actual.

## Matriz de fricción

| Módulo | Tarea | Clics actuales | Tiempo actual | Problema | Causa | Solución | Clics optimizados | Tiempo optimizado | Impacto | Estado |
| --- | --- | ---: | --- | --- | --- | --- | ---: | --- | --- | --- |
| Reservas | Avanzar de Actividad a Revisión con los campos completos, sin recursos aplicables | 4 | 199–229 ms (medianas) | Se interrumpía el flujo con una sección opcional | Secuencia fija | Omitir Recursos cuando no corresponda y ofrecerlo desde Revisión | 3 | 158–179 ms (medianas) | Una activación de avance menos (25 % en este tramo) | Validado en Edge |
| Reservas | Añadir recursos o notas desde Revisión | 1 | Pendiente | La acción se identificaba como «Modificar» aunque no hubiera recursos | Texto genérico | Acción explícita que abre la sección de recursos | 1 | Pendiente | La acción se reconoce antes de abrirla | Implementado |
| Reservas | Avanzar con teclado | Pendiente | Pendiente | El foco dependía del control que se activó | Cada entrada navegaba por separado | Compartir el avance y enfocar el paso activo | Pendiente | Pendiente | Menos búsqueda del nuevo contexto | Implementado |
| Agenda | Crear desde un día o una franja | Pendiente | Pendiente | La lista móvil solo asignaba el espacio si recibía uno | Preparación distinta por vista | Unificar mes y lista, e iniciar desde un contexto tipado | Pendiente | Pendiente | Fecha y espacio coherentes entre vistas | Implementado |
| Agenda | Cambiar fecha o vista, consultar disponibilidad o filtrar | Pendiente | Pendiente | Controles con alturas mínimas de 28–32 px | Estilos compactos | Ampliar a 44 px los controles de la barra | Pendiente | Pendiente | Áreas de pulsación más amplias | Implementado |
| Reservas | Guardar serie, editar una ocurrencia, duplicar, eliminar y recuperar borradores | Pendiente | Pendiente | Revisar fricción y alcance de los fallos de regresión | Pendiente | Medir recorridos con datos de prueba | Pendiente | Pendiente | Evitar cambios involuntarios | Pendiente |
| Series | Elegir el alcance de una edición | Pendiente | Pendiente | La explicación podía indicar que toda fecha anterior a la sesión abierta se conservaba, aunque toda la serie pendiente empieza hoy | Ayuda y selector sin los mismos límites que el guardado | Mostrar las fechas aplicables con el cálculo existente y limitar el selector avanzado a sesiones elegibles | Pendiente | Pendiente | Reducir errores en operaciones que afectan varias sesiones | Validado en prueba focalizada |
| Acceso y navegación | Primer ingreso, búsqueda global, cambio de módulo y sesión vencida | Pendiente | Pendiente | Contrastar visibilidad, permisos y recuperación | Pendiente | Medir por perfil | Pendiente | Pendiente | Orientación y recuperación | Pendiente |
| Solicitantes | Buscar por nombre o RUT y restablecer filtros | Pendiente | Pendiente | Las diferencias de formato impedían algunos resultados, y cada filtro se limpiaba por separado | Comparación literal y ausencia de reinicio conjunto | Buscar con texto normalizado, anunciar el recuento y ofrecer un reinicio conjunto | 1 para limpiar todos | Pendiente | Encontrar y restablecer con menos esfuerzo | Validado en prueba focalizada |
| Conflictos | Revisar una alternativa de horario o espacio | 3 para llegar al editor | Pendiente | La propuesta se perdía al abrir el editor y el panel pedía una segunda apertura | Se mezclaba la propuesta con el registro original y había dos controles de expansión | Enviar la propuesta al formulario por separado, conservar el original y abrir las opciones directamente | 2 para llegar al editor | Pendiente | Una activación menos y revisión efectiva de la alternativa | Validado en Edge y pruebas focalizadas |
| Asistencia | Registrar o corregir asistentes reales | Pendiente | Pendiente | El guardado reemplazaba la previsión y un resultado sin confirmar podía cerrar el formulario | Número previsto y real mezclados. El cierre no comprobaba el resultado | Mantener ambos valores, exigir confirmación de la versión y conservar campos ante un rechazo | Pendiente | Pendiente | Previsiones intactas y reintento en el mismo formulario | Probado en Edge y pruebas focalizadas |
| Calificaciones | Elegir una nota y encontrar una evaluación | Pendiente | Pendiente | El foco se perdía al cambiar una estrella y el total de «Todos» seguía al filtro seleccionado | Se volvía a montar el control. El selector usaba el recuento filtrado | Usar opciones nativas con nombre accesible y aclarar el recuento, con una acción para limpiar filtros | Pendiente | Pendiente | Operación por teclado y resultados fáciles de interpretar | Validado en Edge y pruebas focalizadas |
| Informes | Consultar un valor por hora y llegar a la agenda de un espacio | Pendiente | Pendiente | El gráfico horario era la única consulta y la descripción confundía reservas con disponibilidad | Faltaban valores en tabla y enlaces a registros | Aplicar los filtros existentes, ofrecer tabla por hora y abrir la agenda desde la lista de espacios | Pendiente | Pendiente | Consultar cifras por teclado y pasar de un indicador a sus registros | Validado en Edge y pruebas focalizadas |
| Exportación | Descargar en CSV las reservas que coinciden con los filtros | Pendiente | Pendiente | La única descarga CSV incluía todos los registros cargados | El diálogo no recibía el conjunto filtrado | Ofrecer el CSV filtrado junto al CSV de todos los datos cargados, con nombre y cantidad de registros distintos | Pendiente | Pendiente | Reducir filtrado posterior y confusión de alcance | Validado en Edge |
| Intercambio | Importar e imprimir | Pendiente | Pendiente | Evaluar alcance visible, acciones masivas y manejo de errores | Pendiente | Medir con importaciones ficticias y descargas locales | Pendiente | Pendiente | Menos pasos y resultados contextualizados | Pendiente |
| Administración y mantenimiento | Configurar, administrar inventario, consultar auditoría, respaldar y restaurar | Pendiente | Pendiente | Revisar permisos, indicadores y confirmaciones | Pendiente | Recorrer con cuentas de prueba y emulador | Pendiente | Pendiente | Priorizar tareas con datos verificables | Pendiente |

El recuento de cuatro a tres corresponde a la ruta secuencial con el botón de avance. La comparación excluye completar campos y pulsar la confirmación final. La navegación directa por el indicador de pasos sigue disponible en ambos recorridos. Las mediciones corresponden al tramo desde el primer clic en Siguiente hasta que Revisión pasa a ser el paso activo. Incluyen el llenado automatizado del solicitante y la comprobación del espacio. No miden la escritura humana, la persistencia ni el INP.

## Evidencia y seguimiento

- Línea base de Vitest en el árbol de trabajo previo a este incremento. 1.784 aprobadas, 19 fallidas y 67 omitidas. Entre los fallos aparecen casos de alcance de series, persistencia de cambios y una selección de campo desactualizada en una prueba del formulario.
- La validación nueva cubre la revisión sin guardar, el regreso al solicitante, la adición de notas desde revisión y el recorrido con carta de compromiso.
- Código de este incremento en la barra de agenda, la preparación de reservas, el asistente, su encabezado y pie, las secciones de actividad y revisión y las pruebas del asistente.
- La auditoría por perfil, las mediciones repetidas antes y después, la revisión completa de WCAG 2.2 AA, el emulador y la validación multidispositivo quedan pendientes de evidencia. Las simulaciones no permiten estimar satisfacción humana ni INP de campo.

## Simulación en Edge 158

Cinco repeticiones con una sala ficticia por ancho, en compilaciones locales con API simulada. La línea base usa 43e3f4dbb9383271947f0b988d9f9017d2c34d64. La confirmación quedó visible y no se emitieron escrituras durante el recorrido.

| Ancho | Antes, muestras (ms) | Después, muestras (ms) | Mediana antes → después | Reducción de la mediana |
| ---: | --- | --- | --- | ---: |
| 320 px | 253, 244, 191, 178, 203 | 203, 146, 190, 158, 155 | 203 → 158 ms | 22 % |
| 390 px | 261, 185, 199, 205, 191 | 207, 179, 160, 147, 182 | 199 → 179 ms | 10 % |
| 768 px | 235, 188, 199, 196, 200 | 206, 163, 147, 161, 151 | 199 → 161 ms | 19 % |
| 1366 px | 267, 229, 202, 213, 295 | 185, 172, 180, 173, 164 | 229 → 173 ms | 24 % |

Las mediciones tienen variación entre ejecuciones. Se verificó el ancho del documento y la acción final visible en los cuatro tamaños. La prueba confirmó también que los cambios de configuración denegados se pueden reintentar y se reflejan en otra sesión al confirmarse.

## Inventario de recorridos

| Superficie | Recorridos identificados para auditar | Evidencia disponible |
| --- | --- | --- |
| Acceso, cuenta y navegación | Selector de cuentas, ingreso, cambio de contraseña, sesión vencida, buscador de comandos, notificaciones y herramientas | Pruebas de navegación y teclado focalizadas |
| Agenda y espacios | Mes, día, lista, filtros, intervalos disponibles, consultas, bloqueos y distribución | Paso a paso en Edge para reserva simple. Pruebas de consulta, reintento y respuesta tardía |
| Reservas | Creación rápida y guiada, formulario completo, detalle, equipo, montaje, tortas, recurrencias, conflictos, reemplazos, documentos y papelera | Pruebas focalizadas de navegación, alcance, reemplazo, espacio adicional y eliminación del día |
| Personas y operación | Directorio, historial, asistencia y calificaciones | Prueba focalizada del directorio. Asistencia y calificaciones requieren revisión por perfil |
| Informes y comunicaciones | Indicadores, impresión, PDF, importación, exportación, talleres desde Excel y despacho | Pendiente de recorrido comparativo |
| Administración | Usuarios, configuración, catálogo, existencias, auditoría, diagnósticos, duplicados, respaldos y restauración | Edge verificó la configuración de espacios y el resultado en dos sesiones. Resto pendiente |

## Resultados de regresión

- TypeScript y comprobación de cambios de Git aprobados. La compilación con API simulada se ejecutó en Edge para la línea base y la versión actual.
- Pasaron las suites focalizadas de agenda, teclado y filtrado, reserva guiada, reemplazos, espacios adicionales, directorio de solicitantes y alcance de series. En la última verificación de alcance pasaron 22 pruebas.
- La última suite general terminó con 1.791 aprobadas, 9 fallidas y 67 omitidas. Se corrigieron después cinco fallos de los grupos de alcance y arrastre recurrente, comprobados en sus suites. Quedan sin reevaluar en conjunto las expectativas de color y de persistencia de series.
- La primera ejecución con Firestore y Auth locales obtuvo 65 de 67 pruebas. Tras corregir los datos de prueba y verificar el rechazo mediante el resultado del guardado, pasaron las 67. La prueba de auditoría comprobó la reconstrucción de tres registros válidos y la de cumpleaños verificó que el tercero quede sin guardar y que la excepción siga reservada a administradores y coordinadores. Se usó el proyecto ficticio demo-espacios.
- La auditoría integral sigue abierta. Falta medir los demás recorridos, inspeccionar cada perfil y documentar los criterios aplicables de WCAG 2.2 AA con evidencia suficiente.

## Verificación de informes

- El informe indica si hay filtros activos y advierte que el historial sin consultar queda fuera. El conteo de solicitudes por espacio se presenta como volumen de reservas y no como disponibilidad.
- Edge verificó la tabla horaria y el traslado del foco al buscador de filtros en 390 y 1366 px. Una prueba focalizada comprobó valores horarios, el estado activo de los filtros y la acción para abrir la agenda por sala.
- Otra pasada de Edge reprodujo los tres clics del formulario. Se ejecutó con otras suites en paralelo y no se usó para estimar la diferencia de tiempos.

- Conflictos carga el horario sugerido como cambios pendientes del formulario. Mantiene el ID y la versión del registro original y comienza con una sola ocurrencia si pertenece a una serie. Una alternativa ocupada se vuelve a detectar al abrir el editor. Edge confirmó que la propuesta llega desde Conflictos y que el recorrido no envía escrituras al abrirla.


## Verificación de conflictos y foco

- Las alternativas se abren desde la lista de conflictos sin una segunda expansión. «Revisar cambio» abre el formulario con los valores sugeridos y sin guardar. La prueba del formulario comprobó el ID, la versión y el alcance de una ocurrencia y verificó que un horario ya ocupado bloquea el avance.
- El panel agrupa topamientos, bloqueos y faltas de equipamiento. La navegación conserva el acceso a Conflictos aunque el contador de topamientos esté en cero. Quien no puede editar conserva el acceso al detalle de la reserva.
- En Edge, al cerrar los filtros de un informe con Escape, el foco vuelve al botón que los abrió. La prueba verificó móvil y escritorio, además del traspaso de la sugerencia desde Conflictos al formulario.
- La última suite general finalizó con 1804 aprobadas, 0 fallidas y 67 omitidas. Las pruebas focalizadas posteriores verificaron la navegación y revisión de Conflictos y los informes.

## Verificación de asistencia

- La agenda móvil muestra el estado y una acción «Asistencia» si la cuenta tiene permiso para editar y el estado de la reserva permite registrar asistencia. Una cuenta auxiliar sin ese permiso puede consultar el estado.
- El formulario conserva la previsión y guarda el conteo en el registro de asistencia. Al editar recupera el conteo real guardado. «No asistió» registra cero y «Pendiente» queda sin conteo real. Un «No» antiguo sin registro se presenta como pendiente porque el mismo valor se asignaba a las reservas nuevas.
- La validación focalizada comprobó el rango entero, el bloqueo de envíos repetidos y del cierre durante el guardado, la conservación de campos tras un resultado sin confirmación y la recuperación del valor real. Edge verificó un rechazo seguido de un reintento confirmado con los mismos campos, y el acceso de dos perfiles auxiliares según su permiso.
- El informe cuenta ausencias registradas y muestra la previsión aparte. Las cifras previstas sobrescritas por versiones anteriores no se reconstruyen con este cambio.

## Verificación de calificaciones

- El formulario usa cinco grupos nativos de opciones. En Edge se abrió una evaluación desde un teléfono simulado, se eligió una estrella con Espacio y se avanzó con las flechas. La selección y el foco quedaron en la tercera estrella.
- Las pruebas de filtros verificaron una búsqueda con espacios y sin tildes, la combinación con incidentes, el recuento del período y la limpieza en una acción.
- La prueba de asistencia con Firestore y Auth verificó que se conserva la previsión al guardar el conteo real y que una actualización con versión anterior se rechaza. Pasaron 68 pruebas de integración.

## Verificación de exportación

- Edge descargó dos CSV reales de la aplicación local, con dos reservas ficticias y un filtro por tipo de actividad. La descarga filtrada incluyó solo la fila seleccionada. La descarga completa incluyó ambas filas. La prueba leyó el contenido de cada archivo y comprobó que el recorrido no hizo escrituras.
- La descarga completa conserva el formato anterior. Se muestran el alcance y la cantidad de registros antes de descargar. Si no hay coincidencias, la acción filtrada queda deshabilitada y muestra la razón.

- Suite general tras asistencia, calificaciones y exportación CSV: 1.810 aprobadas, 0 fallidas y 68 omitidas. Las pruebas de integración se ejecutaron aparte con Firestore y Auth locales.
