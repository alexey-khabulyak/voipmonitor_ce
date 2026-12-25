import { isIPv4 } from 'node:net'
import type { SipGroups } from '../../shared/sipFlow.ts'
import { ipNumber } from './rtp-query.ts'
import { createError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { directoryFields, directoryKeys, type DirectoryField, type DirectoryGroup } from '../../shared/directories.ts'
import { codebookEntries, codebookKind, type CodebookKind as Kind } from '../../shared/nativeCodebooks.ts'
import type { Schema } from './db.ts'

const kinds = codebookKind.options
type Source = { id: number, name: string | null, members: string | null, side: number | null, trunk?:number|null, server?:number|null }
type Group = DirectoryGroup & { side: number }
type Filters = Partial<Record<DirectoryField|'callDirection'|'summaryGroupA'|'summaryGroupB',string>>

// The CDR selector needs names and side, never group members or notes.
export function nativeGroupOptions(groups: Group[]) {
  return groups.map(({id, name, kind, side}) => ({id, name, kind, side, entries: [] as string[]}))
}

async function readGroups(db: Kysely<Schema>, kind: Kind, ids?: number[], mode?: 'sipHistory'|'roles') {
  if (ids && !ids.length) return []
  const table = 'cb_' + kind + '_groups'
  const columns = ['id','descr',kind, ...(kind === 'domain' ? ['side'] : [])]
  if (mode === 'sipHistory') columns.push('sip_history_group')
  if (mode === 'roles') columns.push('trunk')
  const available = await sql<{name:string}>`select column_name as name from information_schema.columns
    where table_schema=database() and table_name=${table} and find_in_set('select',privileges)`.execute(db)
  if (!columns.every(name => available.rows.some(c => c.name === name))) {
    if (mode === 'roles') throw createError({statusCode:409})
    return []
  }
  const result = await sql<Source>`select id, left(descr, 255) as name, left(${sql.ref(kind)}, 1025) as members,
    ${kind === 'domain' ? sql`side` : sql`null`} as side
    ${mode === 'roles' ? sql`, trunk` : sql``} from ${sql.table(table)}
    ${mode === 'sipHistory' ? sql`where sip_history_group=1` : ids ? sql`where id in (${sql.join(ids)})` : sql``} order by id limit 501`.execute(db)
  if (result.rows.length > 500) throw createError({statusCode:413})
  return result.rows.flatMap(row => {
    const group = nativeCdrGroup(kind, row)
    // Incomplete membership could turn an external call into an internal call.
    if (mode === 'roles' && !group && row.trunk!==0 && row.trunk!==null) throw createError({statusCode:409})
    return group ? [group] : []
  })
}

// Only return names for endpoints already present in the authorized SIP flow.
// A host claimed by more than one group is left separate.
export function sipGroupLabels(groups: Group[], endpoints: Set<string>): SipGroups | undefined {
  const index = new Map<number, Map<number,Group|null>>()
  for (const group of groups) {
    for (const entry of group.entries) {
      const [address, bits='32'] = entry.split('/')
      const size = 2 ** (32 - Number(bits))
      const network = ipNumber(address!)
      const ranges = index.get(size) ?? new Map<number,Group|null>()
      if (!ranges.has(network)) ranges.set(network,group)
      else if (ranges.get(network)?.id !== group.id) ranges.set(network,null)
      index.set(size,ranges)
    }
  }
  const labels:SipGroups = {}
  for (const endpoint of endpoints) {
    const [address] = endpoint.split(':')
    if (!address || !isIPv4(address)) continue
    const ip = ipNumber(address)
    let match: Group | undefined
    for (const [size,ranges] of index) {
      const group = ranges.get(ip - ip % size)
      if (group === undefined) continue
      if (!group || (match && group.id !== match.id)) { match = undefined; break }
      match = group
    }
    if (match) labels[endpoint] = {id:match.id, name:match.name}
  }
  return Object.keys(labels).length ? labels : undefined
}

export async function nativeSipGroups(db:Kysely<Schema>, endpoints:Set<string>) {
  try {
    const groups = await readGroups(db,'ip',undefined,'sipHistory')
    if (groups.length) return sipGroupLabels(groups,endpoints)
  } catch {
    // An unavailable or oversized codebook must not hide the SIP messages.
  }
}

export async function listNativeGroups(db: Kysely<Schema>) {
  const groups: Group[] = []
  for (const kind of kinds) groups.push(...await readGroups(db,kind))
  return nativeGroupOptions(groups)
}

// Validate a whole codebook row. Using only its supported members would change the filter.
export function nativeCdrGroup(kind: Kind, row: Source): Group | null {
  const name = row.name?.trim()
  const side = row.side ?? 0
  if (!Number.isSafeInteger(row.id) || row.id <= 0 || !name || /[\p{Cc}]/u.test(name) ||
      ![0,1,2].includes(side) || !row.members || row.members.length > 1024) return null
  const entries = codebookEntries(kind,row.members)
  if (!entries) return null
  const group = { id: 'gui:' + kind + ':' + row.id, kind, name, entries, side }
  if (kind !== 'ip' || (row.trunk === undefined && row.server === undefined)) return group
  if (![row.trunk,row.server ?? null].every(value=>value === 1 || value === 0 || value === null)) return null
  return {...group, trunk:row.trunk === 1, server:row.server === 1}
}

// Chart series are compared within the base selection. Resolve both from the
// GUI codebooks in one read and keep the trunk roles the base filter needs.
export function seriesGroups(db: Kysely<Schema>, base: Filters & { nativeTrunks?: unknown }, comparisons: Filters[], read = readGroups) {
  return resolveNativeGroups(db, [base, ...comparisons], read, !!base.nativeTrunks)
}

export async function resolveNativeGroups(db: Kysely<Schema>, filters: Filters[], read = readGroups, direction = false, summary = false) {
  const requested: {id:string, key:DirectoryField}[] = []
  const ids = new Map<Kind,Set<number>>()
  const unavailable = () => createError({statusCode:409,statusMessage:'Group unavailable'})
  for (const filter of filters) {
    if ((!summary && (filter.summaryGroupA || filter.summaryGroupB)) || (filter.callDirection && (!direction || filter.callDirection==='unknown'))) throw unavailable()
    for (const key of directoryKeys) {
      const id = filter[key]
      if (!id) continue
      const kind = directoryFields[key]
      if (kind === 'period' || !id.startsWith('gui:' + kind + ':')) throw unavailable()
      if (!ids.has(kind)) ids.set(kind,new Set())
      ids.get(kind)!.add(Number(id.split(':')[2]))
      requested.push({id,key})
    }
  }
  if (!requested.length && !direction && !summary) return
  // The chosen IP filter is only one group. Classification must still see all groups.
  const groups: Group[] = direction || summary ? await read(db,'ip',undefined,direction?'roles':undefined) : []
  if (direction || summary) ids.delete('ip')
  for (const [kind, selected] of ids) groups.push(...await read(db, kind, [...selected]))
  const index = new Map(groups.map(group => [group.id,group]))
  for (const {id,key} of requested) {
    const group = index.get(id)
    if (!group || (group.side && group.side !== (key === 'callerDomainGroup' ? 1 : 2))) throw unavailable()
  }
  return index
}
