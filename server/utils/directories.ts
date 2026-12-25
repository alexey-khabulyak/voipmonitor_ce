import { createError } from 'h3'
import { directoryFields, directoryKeys, type DirectoryField,
  type DirectoryGroup, type DirectoryList } from '../../shared/directories.ts'
import type { Permission } from '../../shared/access.ts'

export function directoryView(list:DirectoryList, namesOnly:boolean) {
  return namesOnly ? { revision:list.revision,rows:list.rows.map(({ id,name,kind }) => ({ id,name,kind,entries:[] })) } : list
}

// Resolve a single consistent snapshot for the common filter and all OR branches.
// Missing references must never silently turn a filtered query into an unrestricted one.
export function resolveDirectories(filters:Partial<Record<DirectoryField|'callDirection'|'summaryGroupA'|'summaryGroupB',string>>[], grants:Permission[],
  read?:()=>DirectoryList, requireIpGroups = false) {
  if (!requireIpGroups && !filters.some(f=>f.summaryGroupA || f.summaryGroupB || f.callDirection || directoryKeys.some(key=>f[key]))) return
  if (!grants.includes('directories')) throw createError({ statusCode:403 })
  if (!read) throw createError({statusCode:409})
  const index = new Map(read().rows.map(row => [row.id,row]))
  for (const filter of filters) {
    for (const key of directoryKeys) {
      const id = filter[key]
      if (!id) continue
      if (index.get(id)?.kind !== directoryFields[key]) throw createError({ statusCode:409 })
    }
  }
  return index
}
