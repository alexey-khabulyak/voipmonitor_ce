import { z } from 'zod'
import { codebookKind } from './nativeCodebooks.ts'

export const directoryCsvKind = codebookKind.or(z.literal('hostname'))
export type DirectoryCsvKind = z.infer<typeof directoryCsvKind>
export const directoryCsvQuery = z.strictObject({kind:directoryCsvKind})
export const directoryCsvSelection = z.strictObject({
  ids:z.array(z.int().positive().max(2147483647)).min(1).max(1000)
    .refine(ids=>new Set(ids).size===ids.length),
})
export function directoryTable(kind:DirectoryCsvKind) {
  return kind==='hostname' ? kind : 'cb_'+kind+'_groups'
}
export const directoryCsvColumns = {
  ip:['id','descr','ip','trunk','server','sip_history_group','note'],
  number:['id','descr','number','note'],
  domain:['id','descr','domain','side','note'],
  ua:['id','descr','ua','note'],
  hostname:['id','name','ip','mask','port','color','sensors_id'],
} as const
