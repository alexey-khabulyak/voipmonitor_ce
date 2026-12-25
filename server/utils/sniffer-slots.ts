import { sql, type QueryExecutorProvider } from 'kysely'

// UIDs also identify filters owned by other GUIs. A visible table alone is
// never permission to start a capture in that slot.
export function snifferUids(config = '') {
  const values = config.split(',').map(s=>s.trim())
  if (values.length > 2 || values.some(s=>!/^\d{1,10}$/.test(s) || s.startsWith('0') || Number(s)>2147483647)) return []
  return [...new Set(values.map(Number))]
}

const tableName = (uid:number) => 'livepacket_'+uid

// 'ready' has the three columns the reader needs. 'foreign' exists without them and is never touched.
async function slotTables(db:QueryExecutorProvider, uids:readonly number[]) {
  const names = uids.map(tableName)
  const { rows } = await sql<{name:string,readable:number}>`
    select table_name as name, sum(find_in_set('select',lower(privileges))>0 and (
        (column_name='id' and data_type in ('int','bigint') and extra like '%auto_increment%')
        or (column_name='id_sensor' and data_type in ('smallint','mediumint','int','bigint'))
        or (column_name='data' and data_type in ('blob','mediumblob','longblob','varbinary')))) as readable
    from information_schema.columns
    where table_schema=database() and table_name in (${sql.join(names)})
    group by table_name`.execute(db)
  return uids.map((_,i)=>{
    const row = rows.find(row=>row.name===names[i])
    return !row ? 'missing' as const : Number(row.readable)===3 ? 'ready' as const : 'foreign' as const
  })
}

// A reserved UID without a table still counts. The table appears on the first capture, as in the original GUI.
export async function snifferSlots(db:QueryExecutorProvider, config?:string) {
  const uids = snifferUids(config)
  if (!uids.length) return []
  const tables = await slotTables(db,uids)
  return uids.filter((_,i)=>tables[i]!=='foreign')
}

const denied = (error:unknown) => [1044,1142].includes((error as {errno?:number})?.errno ?? 0)

// The definition GUI 2026.9.2 gives livepacket_<user id> on a schema with numeric IPv4 columns.
// The sensor fills every column, so no other variant is created here.
export function livepacketTable(uid:number) {
  return sql`create table if not exists ${sql.table(tableName(uid))} (
    id int unsigned not null auto_increment,
    id_sensor int unsigned default null,
    sipcallerip int unsigned not null,
    sipcalledip int unsigned not null,
    sport smallint unsigned not null,
    dport smallint unsigned not null,
    istcp tinyint unsigned not null,
    created_at timestamp not null default current_timestamp on update current_timestamp,
    microseconds int unsigned not null,
    callid varchar(255) not null,
    description varchar(1024) default null,
    data varbinary(10000) not null,
    vlan smallint unsigned default null,
    primary key (id),
    key created_at (created_at, microseconds)
  ) engine=InnoDB default charset=latin1 row_format=compressed`
}

// Runs for a free reserved slot before each capture. Returns false when the slot has no usable table.
export async function prepareSlot(db:QueryExecutorProvider, uid:number) {
  let [table] = await slotTables(db,[uid])
  if (table === 'missing') {
    const { rows } = await sql<{type:string}>`
      select column_type as type from information_schema.columns
      where table_schema=database() and table_name='cdr' and column_name in ('sipcallerip','sipcalledip')`.execute(db)
    if (rows.length !== 2 || rows.some(row=>!/^int(\(\d+\))? unsigned$/i.test(row.type))) return false
    try { await livepacketTable(uid).execute(db) }
    catch (error) { if (denied(error)) return false; throw error }
    ;[table] = await slotTables(db,[uid])
  }
  if (table !== 'ready') return false
  // Packets stay after a capture. The original GUI drops them with its clear action.
  // The sensor watches the table size against livesniffer_tablesize_max_mb.
  try { await sql`truncate table ${sql.table(tableName(uid))}`.execute(db) }
  catch (error) { if (!denied(error)) throw error }
  return true
}
