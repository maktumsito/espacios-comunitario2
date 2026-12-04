import type { ScheduledDispatchConfig } from '../services/gmailDispatchService';
import { getSantiagoDateStr } from './activityDispatchSelection';

/** One permanent weekly rule, shared by the editor and the server. */
export function normalizeWeekendSchedule(schedule?: Partial<ScheduledDispatchConfig>): ScheduledDispatchConfig {
  return {
    ...schedule,
    enabled: schedule?.enabled ?? false,
    diasSemana: [5],
    horaEnvio: schedule?.horaEnvio || '08:30',
    fechaInicio: '',
    fechaFin: '',
    alcanceActividades: 'fin_de_semana',
    diasActividadesEspecificos: [6, 0],
    attachDailyPdfs: true,
  };
}

export function isWeekendDispatchDue(schedule: ScheduledDispatchConfig & { ultimaFechaDespacho?: string }, now = new Date()): boolean {
  const today = getSantiagoDateStr(now);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  const lastDate = schedule.ultimaFechaDespacho || (schedule.ultimoEnvio ? getSantiagoDateStr(new Date(schedule.ultimoEnvio)) : undefined);
  return schedule.enabled && new Date(`${today}T00:00:00Z`).getUTCDay() === 5
    && time >= schedule.horaEnvio && lastDate !== today;
}
