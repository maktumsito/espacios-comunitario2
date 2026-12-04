# Despacho sin la app abierta

## Resumen automático del próximo fin de semana

En Administración → Gmail, el resumen semanal queda preparado para enviarse
cada viernes a las 08:30, hora de Santiago, con las actividades del sábado y
domingo inmediatamente siguientes. Por ejemplo, el viernes 4 de diciembre de
2026 incluye el 5 y el 6 de diciembre. Se pueden configurar la hora, los
destinatarios y el filtro de actividades. Adjunta una planilla PDF por cada día
que tenga actividades seleccionadas; si no hay actividades, omite el envío.

La programación no caduca. Las configuraciones anteriores se normalizan a
viernes y fin de semana, sin conservar fechas de término que puedan detenerla.
Se mantienen la activación, la hora y el registro de entregas existentes. Una
configuración nueva comienza desactivada: agrega destinatarios y activa el
envío con una conexión persistente de Gmail disponible. No se envía ningún
correo por abrir la configuración o consultar una vista previa.

## Recordatorios de actividades importantes

La sección **Correo de reservas importantes** tiene configuración independiente
de destinatarios, hora de Santiago y anticipación personalizada en días. Con
una anticipación de N días, cada actividad marcada como importante entra en
los recordatorios N días antes de su fecha y se incluye una vez al día hasta
el propio día del evento, inclusive. N puede ser cero: en ese caso solo se
incluye el día del evento. La repetición es diaria, incluidos sábados y domingos.

Por ejemplo, un evento del 10 de diciembre con anticipación de 3 días aparece
en los correos del 7, 8, 9 y 10 de diciembre. El 11 deja de aparecer. El plazo
se aplica respecto de la fecha de cada actividad; no está limitado a la semana
actual. Si cambia la fecha del evento, las siguientes comprobaciones utilizan
la nueva fecha. Las actividades pasadas dejan de enviarse automáticamente.

El correo consolida las actividades que corresponden a ese día, en HTML y texto
equivalente, sin adjuntos. Si no hay actividades importantes dentro del plazo,
se omite el envío. Un fallo al consultar reservas tampoco genera un correo
vacío. La selección y el orden de campos se aplican a cada ficha: se omiten los
campos sin datos, los no seleccionados y participantes. Agrega destinatarios,
revisa la vista previa y guarda para activar.

Solo se incluyen reservas marcadas con `importante: 'Sí'`, excluyendo las
canceladas, rechazadas y eliminadas. Administradores y coordinadores pueden
guardar y previsualizar. La vista previa usa los valores del formulario y no
envía correos ni guarda cambios.

La configuración se guarda en
`configuracion_sistema/important_reservations_email_config` y el último envío
en `configuracion_sistema/important_reservations_email_state`. Guardar
preferencias no reinicia la protección de envío diario. La ausencia de
configuración equivale a desactivado. Al leer preferencias antiguas, un rango
de próximos N días se convierte en N − 1 días de anticipación para conservar
el alcance inclusivo. Los rangos de fechas fijas se convierten en 7 días de
anticipación. La pantalla muestra un aviso para revisar estos valores y
guardar el nuevo formato; se conservan los destinatarios, la hora y la activación.

Reutiliza el temporizador y `/api/email/scheduled-check` descritos abajo;
no necesita otra tarea de Cloud Scheduler. Los dos despachos se comprueban de
forma independiente: el fallo de uno no impide ejecutar el otro. Cada uno
conserva su registro diario, de modo que un reintento omite el ya enviado.
El resumen reutiliza las reservas de entrega de `_email_dispatches` con un
ciclo propio por fecha de Santiago. Un envío confirmado o de resultado incierto
no se repite automáticamente; los errores que el transporte identifica como
seguros para reintentar liberan la reserva de entrega. La configuración y el
estado se mantienen mediante las suscripciones compartidas del servidor y las
consultas de reservas se limitan al rango solicitado.

Rutas autenticadas (Administrador o Coordinador):
`GET/POST /api/email/important-reservations/config` y
`POST /api/email/important-reservations/preview`. Las operaciones POST reciben
la configuración completa; la vista previa devuelve asunto, HTML, texto, rango
y total, sin exponer campos de reservas no seleccionados.

## Programador externo y planillas

Cloud Run con mínimo cero y CPU por solicitud no garantiza temporizadores cuando
no hay visitas. Un programador externo debe llamar por HTTPS a
`POST /api/email/scheduled-check` y esperar la respuesta del servidor.

Configuración propuesta de Cloud Scheduler:

- Nombre: `planillas-actividades`.
- Región: `us-east1`.
- Frecuencia: `*/5 * * * *`; zona `America/Santiago`.
- URL: `https://espacios.ai.studio/api/email/scheduled-check`.
- Método: POST, cuerpo `{}`.
- Encabezado `X-Scheduler-Token`: clave aleatoria exclusiva (al menos 32 caracteres),
  guardada también como `EMAIL_SCHEDULER_SECRET` en los secretos del servidor.
- Tiempo límite: 300 segundos. Reintentos limitados; no usar el endpoint manual
  `trigger-scheduled`, que permite forzar un envío.

Cada comprobación respeta la habilitación y la hora de Santiago de cada flujo.
El resumen semanal se envía los viernes con las actividades seleccionadas del
fin de semana inmediato y un PDF por día. Los recordatorios de importantes se
comprueban diariamente según su anticipación y la fecha vigente de cada evento. Puede enviar hasta cinco minutos después de la hora
configurada, además del tiempo de generación y entrega. No requiere navegador
abierto ni computador encendido. Gmail debe conservar una autorización válida.

Una comprobación omitida normalmente responde HTTP 200; un error de entrega
responde 503 para permitir reintentos. La respuesta no incluye destinatarios ni
adjuntos. El temporizador y las solicitudes externas comparten la misma ejecución
en curso dentro de una instancia. Se guarda la fecha local de despacho para
evitar repetir un envío exitoso durante el día. Mantener máximo una instancia;
esta protección no es una garantía de entrega exactamente una vez ante caídas
durante el envío o fallos de escritura posteriores al correo.

Cloud Scheduler ofrece tres tareas gratuitas por **cuenta de facturación**,
incluidas las pausadas. Verificar las tareas de todos los proyectos vinculados
antes de crear una. El cupo gratuito del programador no garantiza que todo el
consumo de Cloud Run, Firestore u otros servicios de la cuenta sea gratuito.
Fuente: https://cloud.google.com/scheduler/pricing

Estado verificado el 1 de octubre de 2026:

- Ruta publicada y secreto configurado en el servidor.
- Tarea `planillas-actividades` habilitada en `gen-lang-client-0391852968`,
  región `us-east1`, zona `America/Santiago`, cada cinco minutos.
- Google Cloud mostró la primera ejecución como **Sin errores**.
- Comprobación sin clave: HTTP 401. Con clave: HTTP 200, omitido porque el jueves
  no figura en los días de envío guardados. No se forzó ningún correo de prueba.
- Programación guardada: viernes 08:30, actividades de sábado y domingo.
- OAuth de Gmail en producción; autorización renovada después de publicar.
- El proyecto no tenía tareas de Scheduler. En los otros tres proyectos de la
  misma cuenta la API de Scheduler estaba deshabilitada. No se habilitó ningún
  servicio en esos proyectos ni se contrataron funciones adicionales.

La ruta queda cerrada si se elimina el secreto. No publicar su valor en Git,
capturas, documentación o registros.
