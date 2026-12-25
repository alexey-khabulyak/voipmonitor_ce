import { createError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { CodebookKind } from '../../shared/nativeCodebooks.ts'
import type { Schema } from './db.ts'

// GUI 2026.9.2.901. Check even the two ON DELETE CASCADE tables explicitly.
// Never derive SQL identifiers from request arguments or a saved configuration.
const direct = {
  ip: {
    alerts:['cb_ip_groups_id','cb_rtp_ip_groups_id'],
    daily_reports:['cb_ip_groups_id','cb_rtp_ip_groups_id','cb_pmd_proxy_ip_groups_id'],
    alerts_groups:['ip_group_id'],alerts_groups_last:['ip_group_id'],alerts_groups_mute:['ip_group_id'],
    options_qualify_groups:['ip_group_id'],send_call_info_groups:['ip_group_id'],
    customer_country_prefix_groups:['ip_group_id'],customer_country_prefix_sensors_groups:['ip_group_id'],
  },
  number: {
    alerts:['cb_number_groups_id'],daily_reports:['cb_number_groups_id'],
    alerts_groups:['number_group_id'],alerts_groups_last:['number_group_id'],alerts_groups_mute:['number_group_id'],
    options_qualify_groups:['number_group_id'],send_call_info_groups:['number_group_id'],
  },
  domain: {
    alerts_groups:['domain_group_id'],options_qualify_groups:['domain_group_id'],send_call_info_groups:['domain_group_id'],
  },
  ua: {alerts_groups:['ua_group_id']},
} satisfies Record<CodebookKind,Record<string,string[]>>

const configs = {
  custom_config:['config'],
  alerts:['config_filter_cdr','config_filter_cdr_2','config_filter_message','config_filter_message_2','config_filter_register'],
  alerts_reg_filters:['config_filter_register'],
  daily_reports:['config_filter_cdr','config_filter_message','cdr_trends_comp_chart_config'],
  daily_reports_charts:['config_chart'],daily_reports_cdr_trends_3d_charts:['config_chart'],
  crontab:['config_filter_cdr','config_filter_message','config_filter_reg'],
  custom_cleaning:['config_filter_cdr','config_filter_message'],
  cdr_charts:['config_chart'],
}

type ReferenceKey={localSchema:number|string,source:string,field:string,target:string}

export function knownCodebookKey(kind:CodebookKind,row:ReferenceKey) {
  // mysql2 with bigNumberStrings can return comparison results as "1".
  const known:Record<string,string[]>=direct[kind]
  return (row.localSchema===1 || row.localSchema==='1') && row.target==='id' &&
    Object.hasOwn(known,row.source) && !!known[row.source]?.includes(row.field)
}

export async function canDeleteCodebook(db:Kysely<Schema>,kind:CodebookKind) {
  const name='cb_'+kind+'_groups'
  const mine=sql`grantee=concat(quote(substring_index(current_user(),'@',1)),'@',quote(substring_index(current_user(),'@',-1)))`
  const rights=await sql`select 1 from information_schema.table_privileges
      where table_schema=database() and table_name=${name} and privilege_type='DELETE' and ${mine}
    union all select 1 from information_schema.schema_privileges
      where table_schema=database() and privilege_type='DELETE' and ${mine}
    union all select 1 from information_schema.user_privileges where privilege_type='DELETE' and ${mine}`.execute(db)
  if (!rights.rows.length) return false
  const required=new Set<string>()
  const tables=new Set<string>()
  for (const [table,fields] of [...Object.entries(direct[kind]),...Object.entries(configs)]) {
    tables.add(table)
    for (const field of fields) required.add(table+'.'+field)
    if (Object.hasOwn(configs,table)) required.add(table+'.id')
  }
  const sources=await sql<{field:string}>`select concat(c.table_name,'.',c.column_name) as field
    from information_schema.columns c join information_schema.tables t
      on t.table_schema=c.table_schema and t.table_name=c.table_name
    where c.table_schema=database() and c.table_name in (${sql.join([...tables])})
      and t.engine='InnoDB' and find_in_set('select',c.privileges)>0`.execute(db)
  for (const row of sources.rows) required.delete(row.field)
  if (required.size) return false
  const keys=await sql<ReferenceKey>`select table_schema=database() as localSchema,
      table_name as source,column_name as field,referenced_column_name as target
    from information_schema.key_column_usage where referenced_table_schema=database()
      and referenced_table_name=${name}`.execute(db)
  return keys.rows.every(row=>knownCodebookKey(kind,row))
}

function stop(statusCode:number):never {
  throw createError({statusCode,statusMessage:'Group deletion unavailable'})
}

// Keep filtering server-side. Do not disclose private report or template names.
// Recognize ordinary CDR keys; unknown group fields conservatively match any kind.
function groupType(key:string):CodebookKind|undefined {
  if (/^(?:caller|called|callerd|number|(?:from|to|contact)_num)_group_id$/.test(key)) return 'number'
  if (/^(?:caller|called|callerd|from|to|contact)_domain_group_id$/.test(key)) return 'domain'
  if (/^(?:(?:caller|called|callerd)_agent|(?:a|b|ab)_ua|ua)_group_id$/.test(key)) return 'ua'
  if (/^(?:sipcall(?:er|ed|erd)ip|(?:a|b|ab)_saddr|ip|srcip|dstip)_group_id$/.test(key)) return 'ip'
}

export function codebookReferenced(text:string|null,kind:CodebookKind,id:number):boolean {
  if (!text?.trim()) return false
  const token=new RegExp('(^|[^0-9])0*'+id+'([^0-9]|$)')
  function visit(value:unknown,depth:number):boolean {
    if (depth>24) stop(413)
    if (typeof value==='string') {
      if (/^\s*[[{]/.test(value)) return visit(JSON.parse(value),depth+1)
      return /group/i.test(value) && token.test(value)
    }
    if (!value || typeof value!=='object') return false
    return Object.entries(value).some(([key,field])=>{
      if (/group/i.test(key)) {
        const type=groupType(key.toLowerCase())
        if ((!type || type===kind) && token.test(JSON.stringify(field))) return true
      }
      return visit(field,depth+1)
    })
  }
  return visit(JSON.parse(text),0)
}

export async function ensureUnused(db:Kysely<Schema>,kind:CodebookKind,id:number) {
  for (const [table,fields] of Object.entries(direct[kind])) {
    const tests=fields.map((field:string)=>sql`${sql.ref(field)}=${id}`)
    const found=await sql`select 1 from ${sql.table(table)} where ${sql.join(tests,sql` or `)} limit 1 lock in share mode`.execute(db)
    if (found.rows.length) stop(422)
  }
  // With REPEATABLE READ the locking reads cover the last gap, including on
  // empty tables. Refuse an incomplete scan instead of dropping a reference.
  let remaining=4*1024*1024
  for (const [table,fields] of Object.entries(configs)) {
    const size=sql.join(fields.map(field=>sql`coalesce(octet_length(${sql.ref(field)}),0)`),sql` + `)
    const values=sql.join(fields.map(field=>sql`if(${size}<=131072,${sql.ref(field)},null) as ${sql.ref(field)}`))
    for (let offset=0; ;offset+=32) {
      const result=await sql<Record<string,string|null>&{bytes:string|number}>`select ${size} as bytes,${values}
        from ${sql.table(table)} order by id limit 32 offset ${offset} lock in share mode`.execute(db)
      if (offset+result.rows.length>1024) stop(413)
      for (const row of result.rows) {
        remaining-=Number(row.bytes)
        if (remaining<0 || Number(row.bytes)>131072) stop(413)
        if (fields.some(field=>codebookReferenced(row[field]??null,kind,id))) stop(422)
      }
      if (result.rows.length<32) break
    }
  }
}
