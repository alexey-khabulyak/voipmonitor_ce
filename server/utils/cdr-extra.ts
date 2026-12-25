import { dynamicTable } from '../../shared/cdrHeaders.ts'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db'
import type { NumberMask } from '../../shared/visibility.ts'
import { customLabel as builtIn, isFixedHeader } from '../../shared/cdrHeaders.ts'
import { dynamicHeaderColumns } from './dynamic-headers.ts'

const prefix = 'custom_header__'
export const labelPattern = String.raw`^[\p{L}\p{N}_.@+/: -]+$`
export const sensitivePattern = '(^|[^a-z0-9_])(basic|bearer|digest|authorization|password|dtmf|token|pin|secret|cookie)([^a-z0-9_]|$)'
const label = new RegExp(labelPattern, 'u')
const sensitive = new RegExp(sensitivePattern, 'i')

// Only an operator may opt in to additional, non-sensitive fixed columns.
// The browser cannot supply column names. Never infer permissions from the schema.
export function configuredHeaders(config: string) {
  const seen = new Set([builtIn.toLowerCase()])
  const names: string[] = []
  for (const name of config.split(',').map(s => s.trim())) {
    const key = name.toLowerCase()
    if (!isFixedHeader(name) || seen.has(key)) continue
    seen.add(key)
    names.push(name)
    if (names.length === 16) break
  }
  return names
}

export async function cdrHeaderColumns(db: Kysely<Schema>, config: string, includeBuiltIns = true) {
  const names = typeof config === 'string' ? configuredHeaders(config) : []
  const candidates = names.map(name => ({ name,column:prefix + name }))
  if (includeBuiltIns) candidates.unshift({ name:'Call-ID',column:prefix + 'Call-ID' },
    { name:'Call-ID',column:'fbasename' }, { name:builtIn,column:'custom_header1' })
  if (!candidates.length) return []
  const columns = await sql<{ name: string }>`select column_name as name from information_schema.columns
    where table_schema = database() and table_name = 'cdr_next'
    and column_name in (${sql.join(candidates.map(item => item.column))})`.execute(db)
  const found = new Set(columns.rows.map(row => row.name.toLowerCase()))
  return candidates.filter(item => found.has(item.column.toLowerCase()) &&
    (item.column!=='fbasename' || !found.has('custom_header__call-id')))
}

export type CallIdField = 'n.fbasename' | 'n.custom_header__Call-ID'
const callIdFields = new WeakMap<Kysely<Schema>, { until:number, field:Promise<CallIdField> }>()

// Standard sensors store the original ID before filename escaping. If a site
// stores Call-ID separately (e.g. fbasenameheader), use that column exclusively.
// A NULL header on such a site must not link calls by a guessed filename.
export function resolveCallIdField(db:Kysely<Schema>):Promise<CallIdField> {
  const cached=callIdFields.get(db)
  if (cached && cached.until>Date.now()) return cached.field
  const field=cdrHeaderColumns(db,'').then((columns):CallIdField=>{
    const column=columns.find(item=>item.name==='Call-ID')?.column
    if (column==='custom_header__Call-ID') return 'n.custom_header__Call-ID'
    if (column==='fbasename') return 'n.fbasename'
    throw Error('Missing CDR identifier column')
  })
  callIdFields.set(db,{until:Date.now()+60000,field})
  field.catch(()=>{ if(callIdFields.get(db)?.field===field) callIdFields.delete(db) })
  return field
}

// Only short, single-line labels/identifiers, never arbitrary SIP messages or credentials.
function headerValue(name: string, value: unknown, active?:boolean):{name:string,value:string,active?:boolean}[] {
  if (typeof value !== 'string' || value.length > 510 || Array.from(value).length > 255 ||
    /[\r\n]/.test(value) || !label.test(value) || sensitive.test(value)) return []
  const text = value.trim()
  return text ? [{ name, value: text, ...(active === undefined ? {} : {active}) }] : []
}

function ttl(min: number | null, avg10: number | null, max: number | null) {
  if (min == null && avg10 == null && max == null) return null
  return { min, average: avg10 == null ? null : avg10 / 10, max }
}

export async function callExtra(db: Kysely<Schema>, id: string, date: string, config: string, mask?: NumberMask, dynamic = '') {
  const key = sql<string>`cast(${id} as unsigned)`
  // In masked mode do not inspect the header schema or read even the built-in label.
  const names = mask ? [] : (await cdrHeaderColumns(db, config, false)).map(item => item.name)
  const row = await db.selectFrom('cdr')
    .where('cdr.ID', '=', key).where('cdr.calldate', '=', date)
    .select(['cdr.ttl_min', 'cdr.ttl_avg_mult10', 'cdr.ttl_max', 'cdr.vlan', 'cdr.sighup',
      'cdr.max_retransmission_invite',
      'cdr.a_ttl_min', 'cdr.a_ttl_avg_mult10', 'cdr.a_ttl_max', 'cdr.a_reordered',
      'cdr.b_ttl_min', 'cdr.b_ttl_avg_mult10', 'cdr.b_ttl_max', 'cdr.b_reordered'])
    .$if(!mask, query => query
      .leftJoin('cdr_next as n', join => join.onRef('n.cdr_ID', '=', 'cdr.ID').onRef('n.calldate', '=', 'cdr.calldate'))
      .select('n.custom_header1')
      .select(names.map((name, i) => sql<string | null>`${sql.ref('n.' + prefix + name)}`.as(`extra${i}` as const))))
    .executeTakeFirst()
  if (!row) return null
  const headers = mask ? [] : [...headerValue(builtIn, row.custom_header1),
    ...names.flatMap((name, i) => headerValue(name, row[`extra${i}`]))]
  const fields = mask ? [] : await dynamicHeaderColumns(db,dynamic)
  for(const [table,group] of Object.entries(Object.groupBy(fields,f=>dynamicTable(f.name)))) {
    if(!group) continue
    const columns = sql.join(group.map(f=>sql.ref(f.column)))
    const result = await sql<Record<string,unknown>>`select ${columns} from ${sql.table(table)}
      where cdr_ID=${key} and calldate=${date} limit 1`.execute(db)
    for (const {name,column,active} of group) headers.push(...headerValue(name,result.rows[0]?.[column],active))
  }
  const proxies = await db.selectFrom('cdr_proxy')
    .where('cdr_ID', '=', key).where('calldate', '=', date)
    .select('dst').distinct().orderBy('dst').execute()
  return {
    ttl: ttl(row.ttl_min, row.ttl_avg_mult10, row.ttl_max),
    a: { ttl: ttl(row.a_ttl_min, row.a_ttl_avg_mult10, row.a_ttl_max), reordered: row.a_reordered },
    b: { ttl: ttl(row.b_ttl_min, row.b_ttl_avg_mult10, row.b_ttl_max), reordered: row.b_reordered },
    vlan: row.vlan, inviteRetries: row.max_retransmission_invite, sighup: row.sighup,
    proxies: proxies.map(({ dst }) => [24, 16, 8, 0].map(shift => (dst >>> shift) & 255).join('.')),
    headers,
  }
}
