import type { ScheduledDispatchConfig } from '../services/gmailDispatchService';
import { getSantiagoDateStr } from './activityDispatchSelection';

/** Normalize a saved weekly dispatch rule while preserving its selected days. */
export function normalizeWeekendSchedule(schedule?: Partial<ScheduledDispatchConfig>): ScheduledDispatchConfig {
  return {
    ...schedule,
    enabled: schedule?.enabled ?? false,
    diasSemana: [...new Set((schedule?.diasSemana?.length ? schedule.diasSemana : [5]).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))],
    horaEnvio: schedule?.horaEnvio || '08:30',
    fechaInicio: schedule?.fechaInicio || '',
    fechaFin: schedule?.fechaFin || '',
    alcanceActividades: schedule?.alcanceActividades || 'fin_de_semana',
    diasActividadesEspecificos: [...new Set((schedule?.diasActividadesEspecificos?.length ? schedule.diasActividadesEspecificos : [6, 0]).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))],
    attachDailyPdfs: schedule?.attachDailyPdfs !== false,
  };
}

export function isWeekendDispatchDue(schedule: ScheduledDispatchConfig & { ultimaFechaDespacho?: string }, now = new Date()): boolean {
  const today = getSantiagoDateStr(now);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  const lastDate = schedule.ultimaFechaDespacho || (schedule.ultimoEnvio ? getSantiagoDateStr(new Date(schedule.ultimoEnvio)) : undefined);
  return schedule.enabled && schedule.diasSemana.includes(new Date(`${today}T00:00:00Z`).getUTCDay())
    && time >= schedule.horaEnvio && lastDate !== today;
}
