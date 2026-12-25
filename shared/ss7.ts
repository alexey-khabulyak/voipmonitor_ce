import { z } from 'zod'
import { instant, periodHours, validPeriod } from './cdrTemplates.ts'
export const isupStates={call_setup:'Установка соединения',in_call:'Разговор',completed:'Завершён',rejected:'Отклонён',canceled:'Отменён'}
export const ss7Ranges=['cic','opc','dpc','duration','connect_duration','progress_time'] as const
const point=z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.int().max(4294967295)).optional()
const seconds=z.string().regex(/^\d{1,9}(?:\.\d{1,3})?$/).transform(Number).optional()
const party=z.string().trim().regex(/^\+?\d{1,40}$/).optional()
const country=z.string().regex(/^[A-Za-z0-9]{1,5}$/).optional()
export const ss7Query=z.strictObject({
  from:instant.optional(),to:instant.optional(),
  hours:z.coerce.number().pipe(periodHours).optional(),page:z.coerce.number().int().min(1).max(1000).default(1),
  state:z.enum(Object.keys(isupStates) as (keyof typeof isupStates)[]).optional(),
  cic:z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.int().max(65535)).optional(),
  number:party,caller:party,called:party,callerCountry:country,calledCountry:country,
  sensor:z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.int().max(65535)).optional(),
  opc:point,dpc:point,cicMin:point,cicMax:point,opcMin:point,opcMax:point,dpcMin:point,dpcMax:point,
  durationMin:seconds,durationMax:seconds,connect_durationMin:seconds,connect_durationMax:seconds,
  progress_timeMin:seconds,progress_timeMax:seconds,
}).refine(v=>validPeriod(v) && ss7Ranges.every(k=>{
  const min=v[`${k}Min`], max=v[`${k}Max`]
  const exact=k==='cic'||k==='opc'||k==='dpc'?v[k]:undefined
  return (min==null||max==null||min<max) && (exact==null || (min==null && max==null))
}))
export const isupTimes=['time_iam','time_acm','time_cpg','time_anm','time_rel','time_rlc'] as const
export function isupSequence(row:Record<typeof isupTimes[number],string|null>) {
  return isupTimes.flatMap(field=>row[field]?[{message:field.slice(5).toUpperCase(),at:row[field]!}]:[])
    .sort((a,b)=>a.at.localeCompare(b.at))
}
