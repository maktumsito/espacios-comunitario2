import type { AuditActionType } from '../types';
import type { ReservationPermission } from './userPermissions';

export type AutomationLevel = 1 | 2 | 3 | 4;

export type AutomationRuleStatus = 'activa' | 'pausada' | 'deshabilitada';

export type AutomationRuleDomain =
  | 'reservas'
  | 'espacios'
  | 'recurrencia'
  | 'cupos'
  | 'recursos'
  | 'calculos'
  | 'alertas'
  | 'lotes'
  | 'limpieza';

export type AutomationRuleFrequency =
  | 'por_evento'
  | 'bajo_demanda'
  | 'diaria'
  | 'semanal'
  | 'periodica';

export type AutomationRuleReversibility =
  | 'total'
  | 'parcial'
  | 'solo_lectura'
  | 'no_aplica';

export const AUTOMATION_RULE_DOMAINS: readonly AutomationRuleDomain[] = [
  'reservas',
  'espacios',
  'recurrencia',
  'cupos',
  'recursos',
  'calculos',
  'alertas',
  'lotes',
  'limpieza',
] as const;

export const VALID_AUTOMATION_RULE_STATUSES: readonly AutomationRuleStatus[] = [
  'activa',
  'pausada',
  'deshabilitada',
] as const;

export interface AutomationRulePermissions {
  requiredRoles: readonly string[];
  requireManager?: boolean;
  requireHumanConfirmation?: boolean;
  permissionKey?: ReservationPermission;
}

export interface AutomationRuleTraceability {
  auditAction?: AuditActionType | 'AUTOMATION_EXECUTION' | 'AUTOMATION_CONTROL';
  actorType: 'system' | 'user';
  logLevel: 'audit' | 'diagnostic' | 'none';
  redactPii: true;
}

export interface AutomationRuleDefinition {
  id: string;
  nombre: string;
  desencadenante: string | string[];
  condiciones: string;
  accion: string;
  prioridad: number;
  permisos: AutomationRulePermissions;
  frecuencia: AutomationRuleFrequency;
  dependencias: readonly string[];
  reversibilidad: AutomationRuleReversibility;
  recuperacion: string;
  estado: AutomationRuleStatus;
  trazabilidad: AutomationRuleTraceability;
  nivel: AutomationLevel;
  dominio: AutomationRuleDomain;
  conditionFn?: (event: unknown, context?: unknown) => boolean;
  actionFn?: (event: unknown, context?: unknown) => unknown | Promise<unknown>;
}

export interface RuleRegistryValidationResult {
  valid: boolean;
  errors: string[];
}

export const AUTOMATION_RULES_CATALOG: readonly AutomationRuleDefinition[] = [
  {
    id: 'AUTO-RES-01',
    nombre: 'Validación determinista de integridad y ciclo de vida de reserva',
    desencadenante: ['reservation.created', 'reservation.updated', 'reservation.state_changed'],
    condiciones: 'La reserva candidata posee identificador válido y cumple reglas BR-01, BR-02 y BR-05 (horarios, responsable, espacio, actividad y estado activo).',
    accion: 'Ejecutar validación estructural y de ciclo de vida antes de confirmar persistencia, rechazando ediciones sobre registros eliminados.',
    prioridad: 10,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'por_evento',
    dependencias: ['BR-01', 'BR-02', 'BR-05'],
    reversibilidad: 'solo_lectura',
    recuperacion: 'Rechazar transición o guardado manteniendo intactos los datos del formulario/cliente para corrección inmediata.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'diagnostic',
      redactPii: true,
    },
    nivel: 4,
    dominio: 'reservas',
  },
  {
    id: 'AUTO-RES-02',
    nombre: 'Autocompletado contextual y detección de contradicciones de solicitante',
    desencadenante: ['reservation.created', 'participant.updated', 'data.corrected'],
    condiciones: 'Existe tipo de préstamo con defaultDurationMinutes o registro previo coincidente por RUT, correo o teléfono.',
    accion: 'Proponer duración predeterminada, unidad municipal y alerta no destructiva cuando existan datos de contacto contradictorios o desactualizados.',
    prioridad: 20,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión'],
      requireManager: false,
      requireHumanConfirmation: false,
      permissionKey: 'canCreateReservations',
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-RES-01'],
    reversibilidad: 'total',
    recuperacion: 'Conservar los valores ingresados por el operador si descarta la sugerencia sin mutar el historial previo.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'user',
      logLevel: 'diagnostic',
      redactPii: true,
    },
    nivel: 2,
    dominio: 'reservas',
  },
  {
    id: 'AUTO-RES-03',
    nombre: 'Canalización y priorización de solicitudes de eliminación sin auto-aprobación',
    desencadenante: 'reservation.deletion_requested',
    condiciones: 'El usuario carece de permiso directo canDeleteReservations y la reserva no está eliminada ni tiene solicitud pendiente previa (BR-04).',
    accion: 'Registrar solicitud única ordenada por proximidad temporal para revisión obligatoria de Administrador o Coordinador.',
    prioridad: 30,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador'],
      requireManager: true,
      requireHumanConfirmation: true,
      permissionKey: 'canDeleteReservations',
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-RES-01', 'BR-04'],
    reversibilidad: 'total',
    recuperacion: 'Si la autorización falla o es rechazada, conservar la reserva activa y marcar la solicitud como rechazada en bitácora.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'REQUEST_DELETE',
      actorType: 'user',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 3,
    dominio: 'reservas',
  },
  {
    id: 'AUTO-RES-04',
    nombre: 'Validación y resguardo administrativo para horario extendido y feriados nacionales',
    desencadenante: ['reservation.created', 'reservation.updated', 'reservation.reactivated'],
    condiciones: 'La reserva solicita franja fuera de 08:30–22:00 (BR-07) o cae en feriado oficial de Chile (BR-08).',
    accion: 'Exigir rol Administrador o Coordinador verificado en sesión antes de autorizar la excepción de horario extendido o feriado.',
    prioridad: 32,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador'],
      requireManager: true,
      requireHumanConfirmation: true,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-RES-01', 'BR-07', 'BR-08'],
    reversibilidad: 'total',
    recuperacion: 'Bloquear el guardado y solicitar autorización explícita de un Administrador o Coordinador manteniendo los datos ingresados.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'user',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 2,
    dominio: 'reservas',
  },
  {
    id: 'AUTO-ESP-01',
    nombre: 'Control de espacios activos, bloqueos de mantención y topamientos horarios',
    desencadenante: ['reservation.created', 'reservation.updated', 'reservation.reactivated', 'space.block_saved'],
    condiciones: 'La reserva o bloqueo activo modifica ocupación de sala simple o compuesta (BR-06, BR-09, BR-10).',
    accion: 'Bloquear espacios inactivos y detectar colisiones con bloqueos de mantenimiento o reservas existentes (incluyendo cruces nocturnos).',
    prioridad: 15,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-RES-01', 'BR-06', 'BR-09', 'BR-10'],
    reversibilidad: 'solo_lectura',
    recuperacion: 'Emitir detalle de conflicto y sugerir horarios/salas alternativas sin confirmar reserva automáticamente.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 4,
    dominio: 'espacios',
  },
  {
    id: 'AUTO-ESP-02',
    nombre: 'Liberación reactiva de tramos y recálculo de disponibilidad tras cancelación o bloqueo',
    desencadenante: ['reservation.cancelled', 'reservation.deleted', 'space.released', 'space.block_saved'],
    condiciones: 'Se libera un bloque horario previamente ocupado o se registra un bloqueo con reservas impactadas (BR-14).',
    accion: 'Actualizar índice incremental de tramos disponibles, calcular alternativas compatibles y notificar impacto al planificador.',
    prioridad: 35,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-ESP-01', 'BR-14'],
    reversibilidad: 'total',
    recuperacion: 'Reconstruir índice de disponibilidad por jornada desde las reservas vigentes en memoria sin lecturas extra a Firestore.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 3,
    dominio: 'espacios',
  },
  {
    id: 'AUTO-REC-01',
    nombre: 'Previsualización unificada de impacto en actividades recurrentes',
    desencadenante: ['reservation.updated', 'reservation.replaced', 'conflict.detected'],
    condiciones: 'La operación afecta una serie recurrente (alcance single, future, series, dateRange o selected).',
    accion: 'Consolidar fechas afectadas, feriados omitidos, conflictos, equipamiento, tortas y excepciones de reemplazo sin alterar sesiones pasadas.',
    prioridad: 25,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión'],
      requireManager: false,
      requireHumanConfirmation: true,
      permissionKey: 'canEditReservations',
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-RES-01', 'AUTO-ESP-01'],
    reversibilidad: 'parcial',
    recuperacion: 'Abortar commit de serie ante conflicto o cambio de versión y restaurar desde snapshot de auditoría si se confirmó.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'UPDATE',
      actorType: 'user',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 2,
    dominio: 'recurrencia',
  },
  {
    id: 'AUTO-CUP-01',
    nombre: 'Control de aforo de sala, cupo diario de cumpleaños y stock de tortas municipales',
    desencadenante: ['reservation.created', 'reservation.updated', 'reservation.cancelled', 'capacity.changed', 'participant.updated'],
    condiciones: 'La reserva activa informa participantes, categoría cumpleaños (BR-11) o tortas municipales, o cambia capacidad de sala (BR-13).',
    accion: 'Validar aforo referencial, límite máximo de 2 cumpleaños diarios y stock anual de tortas (15/año) con devolución inmediata al cancelar.',
    prioridad: 18,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-RES-01', 'BR-11', 'BR-13'],
    reversibilidad: 'total',
    recuperacion: 'Mantener transacción atómica en cake_stock/reservas; en caso de error de versión, revertir contador y reintentar con datos frescos.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 4,
    dominio: 'cupos',
  },
  {
    id: 'AUTO-CUP-02',
    nombre: 'Resguardo de previsión frente a registro efectivo de asistencia',
    desencadenante: ['reservation.attendance_recorded', 'reservation.completed'],
    condiciones: 'La reserva está activa (BR-03) y se registra check-in con participantes reales o estado de realización.',
    accion: 'Registrar checkInRegistro.participantesReales manteniendo intacto cantidadParticipantes original para comparabilidad estadística.',
    prioridad: 40,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Auxiliar'],
      requireManager: false,
      requireHumanConfirmation: true,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-CUP-01', 'BR-03'],
    reversibilidad: 'total',
    recuperacion: 'Conservar estado previo del formulario ante error de versión y permitir corrección explícita del operador.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'TOGGLE_REALIZADA',
      actorType: 'user',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 2,
    dominio: 'cupos',
  },
  {
    id: 'AUTO-RSC-01',
    nombre: 'Validación transaccional de stock de equipamiento físico',
    desencadenante: ['reservation.created', 'reservation.updated', 'resource.assigned', 'capacity.changed'],
    condiciones: 'La reserva solicita equipamiento compartido o el inventario reduce existencias (BR-12, BR-15).',
    accion: 'Verificar stock disponible por bloque horario (incluyendo extensión nocturna) mediante equipment_day_guards y detectar déficits.',
    prioridad: 22,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-RES-01', 'BR-12', 'BR-15'],
    reversibilidad: 'total',
    recuperacion: 'Rechazar asignación sobrevenida sin alterar el stock físico ni liberar equipos de reservas concurrentes.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 4,
    dominio: 'recursos',
  },
  {
    id: 'AUTO-RSC-02',
    nombre: 'Preparación logística y resguardo de confirmación física en liberación de recursos',
    desencadenante: ['reservation.cancelled', 'reservation.completed', 'resource.released'],
    condiciones: 'Se requiere actualizar hoja de montaje/equipos o liberar recursos tras término anticipado de actividad.',
    accion: 'Actualizar listado operativo de preparación y exigir confirmación humana/física antes de marcar recursos físicos como devueltos.',
    prioridad: 45,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Auxiliar', 'Recepción', 'Gestión'],
      requireManager: false,
      requireHumanConfirmation: true,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-RSC-01'],
    reversibilidad: 'parcial',
    recuperacion: 'Mantener recursos marcados como en uso hasta confirmación física explícita del auxiliar o coordinador.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'user',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 2,
    dominio: 'recursos',
  },
  {
    id: 'AUTO-CAL-01',
    nombre: 'Recálculo incremental centralizado de indicadores y ocupación en reservationMetrics',
    desencadenante: [
      'reservation.created',
      'reservation.updated',
      'reservation.cancelled',
      'reservation.deleted',
      'reservation.attendance_recorded',
      'reservation.completed',
      'space.released',
    ],
    condiciones: 'Cambió el conjunto activo, asistencia o franja horaria de reservas cargadas en memoria.',
    accion: 'Recalcular totales, subtotales, tasas de ocupación, asistencia real vs. prevista y distribución sin lecturas adicionales a Firestore.',
    prioridad: 50,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Auxiliar', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-CUP-01', 'AUTO-CUP-02'],
    reversibilidad: 'solo_lectura',
    recuperacion: 'Recalcular determinísticamente desde el snapshot en memoria de reservas y espacios.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'diagnostic',
      redactPii: true,
    },
    nivel: 4,
    dominio: 'calculos',
  },
  {
    id: 'AUTO-CAL-02',
    nombre: 'Estampado de metadatos auditables en informes periódicos y plantillas',
    desencadenante: ['data.corrected', 'schedule.date_reached'],
    condiciones: 'Se solicita informe administrativo o documento repetitivo con período diario, semanal, mensual o anual.',
    accion: 'Adjuntar período exacto, filtros aplicados, fecha/hora America/Santiago y conteo verificable bloqueando firmas automáticas.',
    prioridad: 55,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'bajo_demanda',
    dependencias: ['AUTO-CAL-01'],
    reversibilidad: 'solo_lectura',
    recuperacion: 'Regenerar borrador del informe con filtros explícitos sin persistir firmas ni declaraciones institucionales.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'diagnostic',
      redactPii: true,
    },
    nivel: 2,
    dominio: 'calculos',
  },
  {
    id: 'AUTO-ALT-01',
    nombre: 'Clasificación y deduplicación de alertas preventivas operativas',
    desencadenante: ['conflict.detected', 'space.block_saved', 'space.released', 'data.corrected'],
    condiciones: 'Se detecta topamiento, stock bajo, hueco liberado relevante o dato de solicitante contradictorio.',
    accion: 'Generar alerta deduplicada con nivel de importancia, urgencia, entidad afectada y acción sugerida evitando saturación.',
    prioridad: 60,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'por_evento',
    dependencias: ['AUTO-ESP-02', 'AUTO-RSC-01'],
    reversibilidad: 'total',
    recuperacion: 'Descartar o re-evaluar alertas locales en memoria según estado vigente de las reservas.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'diagnostic',
      redactPii: true,
    },
    nivel: 3,
    dominio: 'alertas',
  },
  {
    id: 'AUTO-ALT-02',
    nombre: 'Priorización de panel de pendientes y distinción temporal vs. confirmación humana',
    desencadenante: ['schedule.date_reached', 'reservation.deletion_requested', 'reservation.state_changed'],
    condiciones: 'Una actividad supera su hora de término sin check-in o ingresa una solicitud de eliminación/carta pendiente.',
    accion: 'Ordenar tareas pendientes por urgencia y marcar solo condición temporal (vencida sin check-in) sin confirmar asistencia automáticamente.',
    prioridad: 65,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Recepción', 'Gestión', 'Auxiliar', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'periodica',
    dependencias: ['AUTO-ALT-01', 'AUTO-RES-03'],
    reversibilidad: 'total',
    recuperacion: 'Recalcular cola priorizada en cliente/servidor sin mutar el estado de realización ni la previsión de asistentes.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'diagnostic',
      redactPii: true,
    },
    nivel: 3,
    dominio: 'alertas',
  },
  {
    id: 'AUTO-LOT-01',
    nombre: 'Ejecución controlada por lotes con vista previa, límite de chunk y reanudación idempotente',
    desencadenante: ['batch.chunk_completed', 'data.corrected'],
    condiciones: 'Un Administrador o Coordinador aprueba un plan de normalización o importación tras revisar vista previa y tamaño de lote.',
    accion: 'Procesar bloques acotados omitiendo registros ya confirmados, permitiendo cancelación segura y reportando ítems rechazados.',
    prioridad: 70,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador'],
      requireManager: true,
      requireHumanConfirmation: true,
    },
    frecuencia: 'bajo_demanda',
    dependencias: ['AUTO-RES-01'],
    reversibilidad: 'parcial',
    recuperacion: 'Detener ante cancelación o error de versión conservando succeededIds y reanudando únicamente ítems pendientes.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'user',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 3,
    dominio: 'lotes',
  },
  {
    id: 'AUTO-CLN-01',
    nombre: 'Purga programada de schedule_slots vacíos históricos bajo calendario America/Santiago',
    desencadenante: 'schedule.date_reached',
    condiciones: 'El slot supera 30 días de antigüedad respecto a America/Santiago y su arreglo bookings permanece vacío en transacción.',
    accion: 'Eliminar únicamente documentos schedule_slots vacíos vencidos respetando guardedSlotCleanup sin borrar ocupación histórica.',
    prioridad: 80,
    permisos: {
      requiredRoles: ['Administrador', 'Coordinador', 'Sistema'],
      requireManager: false,
      requireHumanConfirmation: false,
    },
    frecuencia: 'diaria',
    dependencias: [],
    reversibilidad: 'no_aplica',
    recuperacion: 'Ante fallo parcial o contención transaccional, omitir el slot afectado y reintentar en la siguiente ventana diaria.',
    estado: 'activa',
    trazabilidad: {
      auditAction: 'AUTOMATION_EXECUTION',
      actorType: 'system',
      logLevel: 'audit',
      redactPii: true,
    },
    nivel: 4,
    dominio: 'limpieza',
  },
] as const;

export function getRuleById(
  id: string,
  catalog: readonly AutomationRuleDefinition[] = AUTOMATION_RULES_CATALOG
): AutomationRuleDefinition | undefined {
  return catalog.find((rule) => rule.id === id);
}

export function getRulesForTrigger(
  eventType: string,
  catalog: readonly AutomationRuleDefinition[] = AUTOMATION_RULES_CATALOG
): AutomationRuleDefinition[] {
  return catalog
    .filter((rule) => {
      if (Array.isArray(rule.desencadenante)) {
        return rule.desencadenante.includes(eventType) || rule.desencadenante.includes('*');
      }
      return rule.desencadenante === eventType || rule.desencadenante === '*';
    })
    .sort((a, b) => a.prioridad - b.prioridad || a.id.localeCompare(b.id));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateRuleRegistry(
  rules: readonly AutomationRuleDefinition[] = AUTOMATION_RULES_CATALOG
): RuleRegistryValidationResult {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const ruleById = new Map<string, AutomationRuleDefinition>();

  for (const rule of rules) {
    if (!isNonEmptyString(rule.id)) {
      errors.push('Regla sin identificador válido.');
      continue;
    }
    if (seenIds.has(rule.id)) {
      errors.push(`Identificador de regla duplicado: ${rule.id}`);
    }
    seenIds.add(rule.id);
    ruleById.set(rule.id, rule);

    if (!isNonEmptyString(rule.nombre)) {
      errors.push(`Regla ${rule.id}: atributo 'nombre' vacío o inválido.`);
    }
    const validTrigger = Array.isArray(rule.desencadenante)
      ? rule.desencadenante.length > 0 && rule.desencadenante.every(isNonEmptyString)
      : isNonEmptyString(rule.desencadenante);
    if (!validTrigger) {
      errors.push(`Regla ${rule.id}: atributo 'desencadenante' inválido.`);
    }
    if (!isNonEmptyString(rule.condiciones)) {
      errors.push(`Regla ${rule.id}: atributo 'condiciones' vacío.`);
    }
    if (!isNonEmptyString(rule.accion)) {
      errors.push(`Regla ${rule.id}: atributo 'accion' vacío.`);
    }
    if (typeof rule.prioridad !== 'number' || !Number.isFinite(rule.prioridad)) {
      errors.push(`Regla ${rule.id}: atributo 'prioridad' debe ser un número finito.`);
    }
    if (!rule.permisos || !Array.isArray(rule.permisos.requiredRoles)) {
      errors.push(`Regla ${rule.id}: atributo 'permisos' inválido.`);
    }
    if (!isNonEmptyString(rule.frecuencia)) {
      errors.push(`Regla ${rule.id}: atributo 'frecuencia' vacío.`);
    }
    if (!Array.isArray(rule.dependencias)) {
      errors.push(`Regla ${rule.id}: atributo 'dependencias' debe ser un arreglo.`);
    }
    if (!isNonEmptyString(rule.reversibilidad)) {
      errors.push(`Regla ${rule.id}: atributo 'reversibilidad' vacío.`);
    }
    if (!isNonEmptyString(rule.recuperacion)) {
      errors.push(`Regla ${rule.id}: atributo 'recuperacion' vacío.`);
    }
    if (!VALID_AUTOMATION_RULE_STATUSES.includes(rule.estado)) {
      errors.push(`Regla ${rule.id}: estado '${String(rule.estado)}' no válido.`);
    }
    if (rule.nivel !== 1 && rule.nivel !== 2 && rule.nivel !== 3 && rule.nivel !== 4) {
      errors.push(`Regla ${rule.id}: nivel '${String(rule.nivel)}' no válido (debe ser 1, 2, 3 o 4).`);
    }
    if (!AUTOMATION_RULE_DOMAINS.includes(rule.dominio)) {
      errors.push(`Regla ${rule.id}: dominio '${String(rule.dominio)}' no válido.`);
    }
    if (
      !rule.trazabilidad ||
      (rule.trazabilidad.actorType !== 'system' && rule.trazabilidad.actorType !== 'user') ||
      !isNonEmptyString(rule.trazabilidad.logLevel) ||
      rule.trazabilidad.redactPii !== true
    ) {
      errors.push(`Regla ${rule.id}: atributo 'trazabilidad' incompleto o sin redactPii: true.`);
    }
  }

  // Validate internal dependencies and detect cycles via 3-color DFS
  const visitState = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=visited

  const dfs = (ruleId: string, stack: string[]) => {
    const state = visitState.get(ruleId) ?? 0;
    if (state === 1) {
      const cycleStart = stack.indexOf(ruleId);
      const cyclePath = [...stack.slice(Math.max(0, cycleStart)), ruleId].join(' -> ');
      errors.push(`Dependencia circular detectada: ${cyclePath}`);
      return;
    }
    if (state === 2) return;

    visitState.set(ruleId, 1);
    const rule = ruleById.get(ruleId);
    if (rule && Array.isArray(rule.dependencias)) {
      for (const dep of rule.dependencias) {
        if (dep.startsWith('AUTO-') && !ruleById.has(dep)) {
          errors.push(`Regla ${rule.id}: dependencia interna inexistente '${dep}'.`);
          continue;
        }
        if (ruleById.has(dep)) {
          dfs(dep, [...stack, ruleId]);
        }
      }
    }
    visitState.set(ruleId, 2);
  };

  for (const rule of rules) {
    if (isNonEmptyString(rule.id) && (visitState.get(rule.id) ?? 0) === 0) {
      dfs(rule.id, []);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
