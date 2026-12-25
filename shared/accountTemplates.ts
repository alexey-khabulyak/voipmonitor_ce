import { z } from 'zod'
import { chartTemplateSchema, type ChartTemplate } from '../app/lib/chart-templates.ts'
import { templateFilter, templateName, type CdrTemplate, type TemplateValues } from './cdrTemplates.ts'
import { restoreSavedCharts } from './savedCharts.ts'
import { maskedFiltersAllowed } from './cdrMask.ts'

export type TemplateKind = 'cdr' | 'charts'
export type SavedTemplate = CdrTemplate | ChartTemplate
export type TemplateList<T extends SavedTemplate> = { revision: number, items: T[], skipped?:number,
  rights?:{create:boolean,edit:boolean,remove:boolean} }
export const templateBytes = 512 * 1024

export function templateListSchema(kind: TemplateKind, masked: boolean) {
  // Validate display values without applying the SQL scale transforms on load.
  const cdr = z.strictObject({
    name: templateName,
    values: z.custom<TemplateValues>(value => templateFilter.safeParse(value).success &&
      (!masked || maskedFiltersAllowed(value as object))),
  })
  const item = kind === 'cdr' ? cdr : chartTemplateSchema(masked)
  return z.array(item).refine(rows => new Set(rows.map(r => r.name.toLowerCase())).size === rows.length)
}

// Older browser lists may contain damaged or incompatible entries. Leave those
// entries local, so a later save cannot silently erase them or re-import deleted rows.
export function legacyTemplates(raw:string,kind:TemplateKind,masked:boolean) {
  const valid:SavedTemplate[]=[]
  const skipped:unknown[]=[]
  const schema=templateListSchema(kind,masked)
  let entries:unknown
  try { entries=JSON.parse(raw) } catch { entries=null }
  if(!Array.isArray(entries)) return {valid,invalid:1,remainder:raw}
  for(const entry of entries) {
    const candidate=kind==='charts' ? JSON.parse(JSON.stringify(entry),restoreSavedCharts) : entry
    const result=schema.safeParse([candidate])
    if(result.success) valid.push(result.data[0]!)
    else skipped.push(entry)
  }
  return {valid,invalid:skipped.length,remainder:skipped.length ? JSON.stringify(skipped) : null}
}

export function mergeTemplates<T extends SavedTemplate>(stored:T[], local:T[]):T[] {
  const result = [...stored]
  const names = new Map(stored.map(item => [item.name.toLowerCase(),item]))
  for (const item of local) {
    let name = item.name
    for (let i=2;;i++) {
      const match = names.get(name.toLowerCase())
      if (!match) {
        const saved = {...item,name}
        names.set(name.toLowerCase(),saved)
        result.push(saved)
        break
      }
      if (JSON.stringify({...match,name:''}) === JSON.stringify({...item,name:''})) break
      const suffix = ' ('+i+')'
      name = item.name.slice(0,64-suffix.length).replace(/[\uD800-\uDBFF]$/,'') + suffix
    }
  }
  return result
}
