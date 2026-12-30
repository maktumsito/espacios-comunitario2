import type { Reservation } from '../types';
import { formatDateDDMMYYYY, WEEKDAYS } from './dateUtils';

export type SaveAndSyncVisualCode =
  | 'unsaved_changes'
  | 'saving'
  | 'draft_saved'
  | 'saved'
  | 'save_error'
  | 'offline'
  | 'sync_pending';

export interface SaveAndSyncVisualState {
  code: SaveAndSyncVisualCode;
  label: string;
  ariaLabel: string;
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
}

export type UxFrictionCategory =
  | 'validation_error'
  | 'duplicate_attempt'
  | 'schedule_conflict'
  | 'draft_restored'
  | 'draft_discarded'
  | 'operation_cancelled'
  | 'concurrency_conflict'
  | 'network_retry';

export interface UxFrictionEventInput {
  category: UxFrictionCategory;
  fieldOrModule: string;
}

export interface UxFrictionHotspot {
  category: UxFrictionCategory;
  fieldOrModule: string;
  count: number;
}

export interface HumanErrorRiskEntry {
  modulo: string;
  operacion: string;
  errorPotencial: string;
  causa: string;
  probabilidad: 'Alta' | 'Media' | 'Baja';
  impacto: 'Crítico' | 'Alto' | 'Medio' | 'Bajo';
  detectabilidad: 'Alta' | 'Media' | 'Baja';
  prevencion: string;
  recuperacion: string;
  estado: 'Validado' | 'Corregido' | 'Pendiente';
}

export const HUMAN_ERROR_RISK_MATRIX: readonly HumanErrorRiskEntry[] = [
  {
    modulo: 'Formulario Reserva (Paso 2)',
    operacion: 'Definir horario o cruce nocturno',
    errorPotencial: 'Ingresar hora término anterior a inicio o elegir franja ya ocupada.',
    causa: 'Prisa operativa o desconocimiento de salas compuestas.',
    probabilidad: 'Alta',
    impacto: 'Crítico',
    detectabilidad: 'Alta',
    prevencion: 'Validación contextual en tiempo real, botón Siguiente deshabilitado con motivo explícito y sugerencias automáticas de horario/sala.',
    recuperacion: 'Botones de autocorrección en un clic y conservación íntegra de datos ingresados.',
    estado: 'Validado'
  },
  {
    modulo: 'Formulario Reserva (Paso 3)',
    operacion: 'Ingresar RUT, teléfono, correo o nombre',
    errorPotencial: 'Errores tipográficos en RUT/DV, espacios o saltos de línea pegados, rechazo falso de ñ/tildes.',
    causa: 'Copiar/pegar desde WhatsApp o correos bajo estrés.',
    probabilidad: 'Alta',
    impacto: 'Medio',
    detectabilidad: 'Alta',
    prevencion: 'Formateo inteligente chileno (RUT XX.XXX.XXX-Y y teléfono +56), sanitización onBlur respetando tildes/ñ/apellidos compuestos y autocompletado histórico.',
    recuperacion: 'Corrección asistida en línea sin borrar el formulario y detección previa de duplicados.',
    estado: 'Corregido'
  },
  {
    modulo: 'Formulario Reserva (Paso 4)',
    operacion: 'Solicitar equipamiento compartido',
    errorPotencial: 'Reservar más equipos de los existentes o ignorar ocupación post-medianoche.',
    causa: 'Desconocimiento del stock comprometido en salas simultáneas.',
    probabilidad: 'Media',
    impacto: 'Alto',
    detectabilidad: 'Alta',
    prevencion: 'Descuento vivo por horario (incluido día siguiente en nocturnas), filtro IA por stock real y bloqueo en Paso 4/Submit si falta inventario.',
    recuperacion: 'Ajuste directo en selector antes de confirmar y alerta en Conflictos.',
    estado: 'Validado'
  },
  {
    modulo: 'Autoguardado y Borradores',
    operacion: 'Cierre accidental, recarga o caída de red',
    errorPotencial: 'Pérdida de progreso o exposición accidental de claves/Base64 en navegador.',
    causa: 'Interrupción externa o uso de equipo compartido.',
    probabilidad: 'Media',
    impacto: 'Alto',
    detectabilidad: 'Media',
    prevencion: 'Sanitización estricta de claves y adjuntos pesados antes de guardar borrador local e indicador claro de cambios pendientes/guardados.',
    recuperacion: 'Banner de restauración de progreso tras recargar y cola de operaciones pendientes.',
    estado: 'Corregido'
  },
  {
    modulo: 'Envío de Formularios / CRUD',
    operacion: 'Doble clic o reintento por red lenta',
    errorPotencial: 'Creación o eliminación duplicada de registros.',
    causa: 'Ansiedad por latencia de red o pulsaciones repetidas.',
    probabilidad: 'Alta',
    impacto: 'Crítico',
    detectabilidad: 'Media',
    prevencion: 'Locks saveInFlight / pendingRef sincronizados, deshabilitación inmediata con spinner y control transaccional/versión en servidor.',
    recuperacion: 'Diálogo de conflicto de versión con recarga segura sin perder ediciones locales.',
    estado: 'Validado'
  },
  {
    modulo: 'Eliminación Individual y de Series',
    operacion: 'Borrar una fecha vs. toda una serie recurrente',
    errorPotencial: 'Eliminar erróneamente toda la serie anual al querer borrar solo una fecha.',
    causa: 'Confirmaciones genéricas y falta de distinción de alcance.',
    probabilidad: 'Media',
    impacto: 'Crítico',
    detectabilidad: 'Media',
    prevencion: 'Selector explícito de alcance (solo esta fecha / esta y siguientes / serie), fecha con día de semana y previsualización exacta de afectadas.',
    recuperacion: 'Papelera y registro de auditoría con restauración controlada para Administradores.',
    estado: 'Validado'
  },
  {
    modulo: 'Eliminación Masiva del Día',
    operacion: 'Purga de reservas de una fecha',
    errorPotencial: 'Borrar actividades ocultas por filtros activos o elegir día equivocado.',
    causa: 'Operación rápida sin vista previa de filas afectadas.',
    probabilidad: 'Baja',
    impacto: 'Crítico',
    detectabilidad: 'Alta',
    prevencion: 'Consulta fresca en vivo sin filtros ocultos, lista seleccionable con conteo exacto y día de la semana visible antes de confirmar.',
    recuperacion: 'Detección optimista de versiones y auditoría grupal en Firestore.',
    estado: 'Validado'
  },
  {
    modulo: 'Confirmaciones y Mensajes de Error',
    operacion: 'Errores de red/servidor o acciones destructivas',
    errorPotencial: 'Mensajes técnicos crípticos ("403", "Failed to fetch") o diálogos genéricos ("¿Está seguro?").',
    causa: 'Propagación directa de excepciones técnicas y textos genéricos.',
    probabilidad: 'Alta',
    impacto: 'Alto',
    detectabilidad: 'Alta',
    prevencion: 'Humanización obligatoria (`humanizeSystemError`) indicando qué pasó, acción sugerida y preservación de datos; confirmaciones contextualizadas con conteo e irreversibilidad.',
    recuperacion: 'Reintento seguro sin pérdida de estado en formulario o modal.',
    estado: 'Corregido'
  },
  {
    modulo: 'Detalle y Check-in Rápido',
    operacion: 'Registrar asistencia post-actividad',
    errorPotencial: 'Marcar asistencia sobre reservas canceladas, rechazadas o eliminadas.',
    causa: 'Botón visible sin validar estado de vigencia.',
    probabilidad: 'Media',
    impacto: 'Alto',
    detectabilidad: 'Alta',
    prevencion: 'Poka-Yoke ocultando Check-in fuera de estado activo, bloqueo en `canRecordAttendance` y advertencia al cancelar actividad ya realizada.',
    recuperacion: 'Reactivación previa controlada si fue cancelada por error.',
    estado: 'Validado'
  },
  {
    modulo: 'Administración de Inventario y Aforo',
    operacion: 'Reducir stock de equipos o capacidad de sala',
    errorPotencial: 'Dejar reservas vigentes sin equipamiento físico o por sobre nuevo aforo.',
    causa: 'Edición aislada del catálogo sin revisar agenda futura.',
    probabilidad: 'Media',
    impacto: 'Alto',
    detectabilidad: 'Baja',
    prevencion: 'Bloqueo automático en `AdminView` si stock nuevo < comprometido futuro y alerta visual de reservas afectadas al bajar aforo.',
    recuperacion: 'Conservación del inventario anterior y edición guiada de conflicto.',
    estado: 'Validado'
  },
  {
    modulo: 'Mantenciones y Bloqueos',
    operacion: 'Programar cierre de espacio por obra o aseo',
    errorPotencial: 'Sobrescribir o invisibilizar reservas activas ya confirmadas.',
    causa: 'Planificación sin cruce previo con agenda.',
    probabilidad: 'Media',
    impacto: 'Alto',
    detectabilidad: 'Media',
    prevencion: 'Previsualización en vivo de colisiones activas dentro de `SpaceBlockModal` y visibilidad unificada en `ConflictsView`.',
    recuperacion: 'Reagendamiento guiado desde panel de Conflictos.',
    estado: 'Validado'
  },
  {
    modulo: 'Respaldos y Restauración JSON/CSV',
    operacion: 'Importar o restaurar base de datos',
    errorPotencial: 'Inyección de fórmulas CSV, corrupción de datos o sobreescritura ciega.',
    causa: 'Archivos editados manualmente o selección equivocada de respaldo.',
    probabilidad: 'Baja',
    impacto: 'Crítico',
    detectabilidad: 'Alta',
    prevencion: 'Simulación aislada previa (`simulateBackupRestoreInIsolation`), checksum SHA-256, saneamiento CSV y confirmación con conteo actual vs. respaldo.',
    recuperacion: 'Rechazo previo antes de escribir en base de datos activa.',
    estado: 'Corregido'
  },
  {
    modulo: 'Navegación, Móvil y Accesibilidad',
    operacion: 'Operar formularios o acciones en pantalla táctil / teclado',
    errorPotencial: 'Toques erróneos en botones pequeños o pérdida de foco tras error.',
    causa: 'Controles <44px o falta de foco automático al primer campo inválido.',
    probabilidad: 'Media',
    impacto: 'Medio',
    detectabilidad: 'Alta',
    prevencion: 'Objetivos táctiles >=44px, `focusFirstInvalidFieldForStep` ampliado hasta Paso 4, `aria-describedby`, `role="alert"` y contraste AA.',
    recuperacion: 'Navegación libre por pasos validados y atajo `Esc` en pila de modales.',
    estado: 'Corregido'
  },
  {
    modulo: 'Diagnóstico Preventivo de Fricción',
    operacion: 'Monitoreo continuo de usabilidad',
    errorPotencial: 'Repetición silenciosa de errores de usuario sin visibilidad de causa raíz.',
    causa: 'Ausencia de registro agregado no invasivo.',
    probabilidad: 'Baja',
    impacto: 'Medio',
    detectabilidad: 'Baja',
    prevencion: 'Contadores agregados en memoria sin PII (`recordUxFrictionEvent`) para detectar campos o pasos con mayor tasa de fricción.',
    recuperacion: 'Priorización objetiva de mejoras UX sin exponer datos personales.',
    estado: 'Corregido'
  }
];

function extractRawErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message || '';
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message || '');
  }
  return '';
}

function redactTechnicalSecrets(raw: string): string {
  return raw
    .replace(/\r?\n\s*at\s+[^\r\n]+/g, '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, '[credencial protegida]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[clave protegida]')
    .replace(/([?&](?:token|key|sig|signature|auth)=)[^&\s]+/gi, '$1[oculto]')
    .replace(/\s+/g, ' ')
    .trim();
}

export function humanizeSystemError(
  error: unknown,
  options: { operation?: string; dataPreserved?: boolean } = {}
): string {
  const { operation = 'completar la operación', dataPreserved = true } = options;
  const safetySuffix = dataPreserved
    ? ' Tus datos ingresados se conservaron y puedes volver a intentarlo de forma segura.'
    : '';
  const cleaned = redactTechnicalSecrets(extractRawErrorMessage(error));
  const lower = cleaned.toLowerCase();

  if (!cleaned) {
    return `No se pudo ${operation} en este momento.${safetySuffix}`;
  }

  // Network / connectivity failures
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('err_internet') ||
    lower.includes('load failed') ||
    lower.includes('offline')
  ) {
    return `Sin conexión estable con el servidor al intentar ${operation}. Verifica tu acceso a internet.${safetySuffix}`;
  }

  // Timeout
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('aborted')
  ) {
    return `El servidor tardó demasiado en responder al ${operation} (posible conexión lenta).${safetySuffix}`;
  }

  // Unauthenticated / 401
  if (
    /\b401\b/.test(lower) ||
    lower.includes('unauthenticated') ||
    lower.includes('unauthorized') ||
    lower.includes('session expired')
  ) {
    return `Tu sesión caducó o requiere volver a iniciar sesión antes de ${operation}. Vuelve a autenticarte e inténtalo nuevamente.${safetySuffix}`;
  }

  // Forbidden / 403
  if (
    /\b403\b/.test(lower) ||
    lower.includes('permission_denied') ||
    lower.includes('permission denied') ||
    lower.includes('forbidden')
  ) {
    return `Tu perfil no tiene autorización para ${operation}. Si necesitas hacerlo, solicita apoyo a un Administrador o Coordinador.${safetySuffix}`;
  }

  // Not found / 404
  if (/\b404\b/.test(lower) || lower.includes('not found')) {
    return `El registro solicitado ya no existe o fue eliminado previamente al intentar ${operation}. Actualiza la vista para ver el estado vigente.`;
  }

  // Concurrency / version conflict / 409
  if (
    /\b409\b/.test(lower) ||
    lower.includes('version mismatch') ||
    lower.includes('concurrent')
  ) {
    return `Otro usuario modificó este registro mientras trabajabas. Recarga los datos actualizados para revisar los cambios antes de guardar.${safetySuffix}`;
  }

  // Rate limit / quota / 429
  if (
    /\b429\b/.test(lower) ||
    lower.includes('resource_exhausted') ||
    lower.includes('too many requests') ||
    lower.includes('quotaexceedederror') ||
    lower.includes('quota exceeded')
  ) {
    return `Se alcanzó temporalmente el límite de almacenamiento o solicitudes del navegador/servidor. Espera unos segundos e inténtalo de nuevo.${safetySuffix}`;
  }

  // Server 5xx
  if (
    /\b50[0234]\b/.test(lower) ||
    lower.includes('internal server error') ||
    lower.includes('service unavailable') ||
    lower.includes('bad gateway')
  ) {
    return `El servicio tuvo una interrupción temporal al ${operation}. No es un error de tus datos; intenta nuevamente en unos segundos.${safetySuffix}`;
  }

  // Malformed JSON / parsing errors
  if (
    lower.includes('unexpected token') ||
    lower.includes('json.parse') ||
    lower.includes('is not valid json')
  ) {
    return `El archivo o respuesta recibida no tiene un formato válido para ${operation}. Verifica que el archivo no esté dañado.${safetySuffix}`;
  }

  // Domain Spanish messages already readable -> return cleanly without losing detail
  return cleaned;
}

export function formatChileanPhoneSmart(raw: string): string {
  const collapsed = (raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';

  const digits = collapsed.replace(/\D/g, '');

  // Chilean 9-digit mobile: 9 1234 5678
  if (digits.length === 9 && digits.startsWith('9')) {
    return `+56 ${digits[0]} ${digits.slice(1, 5)} ${digits.slice(5)}`;
  }

  // Chilean mobile with country code: 56 9 1234 5678
  if (digits.length === 11 && digits.startsWith('569')) {
    return `+56 9 ${digits.slice(3, 7)} ${digits.slice(7)}`;
  }

  // Chilean Santiago 9-digit landline: 2 2123 4567
  if (digits.length === 9 && digits.startsWith('2')) {
    return `+56 2 ${digits.slice(1, 5)} ${digits.slice(5)}`;
  }

  // Chilean Santiago landline with country code: 56 2 2123 4567
  if (digits.length === 11 && digits.startsWith('562')) {
    return `+56 2 ${digits.slice(3, 7)} ${digits.slice(7)}`;
  }

  return collapsed;
}

export function sanitizeFieldOnBlur(
  raw: string,
  mode: 'singleline' | 'email' | 'multiline' = 'singleline'
): string {
  const withoutZeroWidth = (raw || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
  if (!withoutZeroWidth.trim()) return '';

  if (mode === 'email') {
    const compact = withoutZeroWidth.replace(/[\s\r\n]+/g, '');
    const atIndex = compact.lastIndexOf('@');
    if (atIndex > 0) {
      return `${compact.slice(0, atIndex)}@${compact.slice(atIndex + 1).toLowerCase()}`;
    }
    return compact;
  }

  if (mode === 'multiline') {
    return withoutZeroWidth
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // singleline: preserve accents, ñ/Ñ, ü, apostrophes, hyphens, compound surnames
  return withoutZeroWidth
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatDateWithWeekdayChile(dateIso?: string): string {
  if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso.trim())) {
    return dateIso ? formatDateDDMMYYYY(dateIso) : '';
  }
  const clean = dateIso.trim();
  const [y, m, d] = clean.split('-').map(Number);
  const noon = new Date(y, m - 1, d, 12, 0, 0);
  if (Number.isNaN(noon.getTime()) || noon.getMonth() !== m - 1 || noon.getDate() !== d) {
    return formatDateDDMMYYYY(clean);
  }
  const weekdayEntry = WEEKDAYS.find((w) => w.dayNum === noon.getDay());
  const weekdayLabel = weekdayEntry?.full || '';
  const ddmmyyyy = formatDateDDMMYYYY(clean);
  return weekdayLabel ? `${weekdayLabel} ${ddmmyyyy}` : ddmmyyyy;
}

export function sanitizeDraftForLocalStorage<
  T extends {
    formData: Partial<Reservation>;
    settings?: {
      holidayApprovalRequested: boolean;
      extendedAuthKey: string;
      includeHolidaysInSeries: boolean;
      generateFullSeries: boolean;
    };
  }
>(draft: T): T {
  const safeFormData: Partial<Reservation> = {
    ...draft.formData,
    claveAutorizacion: undefined,
    claveAutorizacionFeriado: undefined,
    cartaCompromisoAdjunta: undefined
  };

  return {
    ...draft,
    formData: safeFormData,
    ...(draft.settings
      ? {
          settings: {
            ...draft.settings,
            holidayApprovalRequested: false,
            extendedAuthKey: ''
          }
        }
      : {})
  };
}

export function resolveSaveAndSyncVisualState(input: {
  hasUnsavedChanges?: boolean;
  isSubmitting?: boolean;
  isAutosaving?: boolean;
  autosaveLastSavedAt?: number | null;
  saveError?: string | null;
  isOnline?: boolean;
  isSyncing?: boolean;
  pendingOperationsCount?: number;
}): SaveAndSyncVisualState {
  if (input.isSubmitting || input.isSyncing) {
    return {
      code: 'saving',
      label: 'Guardando información...',
      ariaLabel: 'Guardando cambios en el servidor',
      tone: 'info'
    };
  }
  if (input.saveError) {
    return {
      code: 'save_error',
      label: 'Error al guardar (datos conservados)',
      ariaLabel: `Error al guardar: ${input.saveError}`,
      tone: 'danger'
    };
  }
  if (input.isOnline === false) {
    return {
      code: 'offline',
      label: 'Sin conexión a internet',
      ariaLabel: 'Sin conexión a internet; tus datos locales están respaldados',
      tone: 'warning'
    };
  }
  if ((input.pendingOperationsCount || 0) > 0) {
    return {
      code: 'sync_pending',
      label: `Sincronización pendiente (${input.pendingOperationsCount})`,
      ariaLabel: `${input.pendingOperationsCount} operación(es) pendiente(s) de sincronizar`,
      tone: 'warning'
    };
  }
  if (input.isAutosaving) {
    return {
      code: 'saving',
      label: 'Guardando borrador...',
      ariaLabel: 'Guardando borrador automático en este dispositivo',
      tone: 'info'
    };
  }
  if (input.hasUnsavedChanges && !input.autosaveLastSavedAt) {
    return {
      code: 'unsaved_changes',
      label: 'Cambios pendientes por guardar',
      ariaLabel: 'Tienes cambios sin guardar todavía',
      tone: 'warning'
    };
  }
  if (input.autosaveLastSavedAt) {
    return {
      code: 'draft_saved',
      label: 'Borrador guardado en este dispositivo',
      ariaLabel: 'Borrador local guardado automáticamente en este dispositivo',
      tone: 'success'
    };
  }
  return {
    code: 'saved',
    label: 'Información guardada correctamente',
    ariaLabel: 'Toda la información se encuentra guardada correctamente',
    tone: 'success'
  };
}

export function buildContextualConfirmationMessage(params: {
  action: string;
  entityLabel: string;
  affectedCount?: number;
  dateIso?: string;
  spaceLabel?: string;
  scheduleLabel?: string;
  consequence: string;
  reversible: boolean;
  recoveryHint?: string;
}): string {
  const countPart =
    typeof params.affectedCount === 'number' && params.affectedCount > 1
      ? ` (${params.affectedCount} registros afectados)`
      : typeof params.affectedCount === 'number' && params.affectedCount === 1
        ? ' (1 registro afectado)'
        : '';
  const datePart = params.dateIso ? ` del ${formatDateWithWeekdayChile(params.dateIso)}` : '';
  const spacePart = params.spaceLabel ? ` en ${params.spaceLabel}` : '';
  const schedulePart = params.scheduleLabel ? ` (${params.scheduleLabel})` : '';
  const reversibilityPart = params.reversible
    ? params.recoveryHint || 'Esta acción se puede revertir posteriormente desde el historial.'
    : params.recoveryHint || 'Esta acción no se puede deshacer automáticamente una vez confirmada.';

  return `Vas a ${params.action} ${params.entityLabel}${countPart}${spacePart}${datePart}${schedulePart}. ${params.consequence} ${reversibilityPart}`
    .replace(/\s+/g, ' ')
    .trim();
}

const frictionCounters = new Map<string, UxFrictionHotspot>();

function sanitizeDiagnosticsKey(raw: string): string {
  return (raw || 'general')
    .toLowerCase()
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+/gi, '[email]')
    .replace(/\d+/g, '#')
    .replace(/[^a-z0-9_#-]/g, '_')
    .slice(0, 64) || 'general';
}

export function recordUxFrictionEvent(event: UxFrictionEventInput): void {
  const safeField = sanitizeDiagnosticsKey(event.fieldOrModule);
  const compositeKey = `${event.category}::${safeField}`;
  const current = frictionCounters.get(compositeKey);
  if (current) {
    current.count += 1;
  } else {
    frictionCounters.set(compositeKey, {
      category: event.category,
      fieldOrModule: safeField,
      count: 1
    });
  }
}

export function getUxFrictionSummary(): UxFrictionHotspot[] {
  return [...frictionCounters.values()].map((item) => ({ ...item }));
}

export function identifyHighFrictionHotspots(limit = 5): UxFrictionHotspot[] {
  return getUxFrictionSummary()
    .sort((a, b) => b.count - a.count || a.fieldOrModule.localeCompare(b.fieldOrModule))
    .slice(0, Math.max(1, limit));
}

export function resetUxFrictionDiagnostics(): void {
  frictionCounters.clear();
}
