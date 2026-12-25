import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { cdrFields, maxSelectedCalls } from '../../../shared/cdr'
import { templateGroups } from '../../../shared/cdrTemplates'
import { exportIpPolicy, ipRewriter } from '../../../shared/ipRewrite'

const options = {
  ipPolicy: exportIpPolicy.optional(),
  language: z.enum(['en', 'ru']).default('ru'),
  columns: z.union([z.literal('all'), z.array(z.enum(cdrFields)).min(1).max(cdrFields.length)
    .refine(fields => new Set(fields).size === fields.length)]),
  format: z.enum(['excel', 'csv']),
  zone: z.string().min(1).max(80).refine(zone => {
    try { new Intl.DateTimeFormat('ru', { timeZone: zone }); return true } catch { return false }
  }),
}
const selection = z.strictObject({
  ...options, scope: z.literal('selected'), keys: selectedKeys,
  filters: z.strictObject({ sort: z.enum(cdrFields), dir: z.enum(['asc', 'desc']) }),
})
const entire = z.strictObject({
  ...options, scope: z.literal('all'),
  filters: z.record(z.string(), z.union([z.string(), z.number()])),
  groups: templateGroups.optional(),
  updated: z.int().min(0).max(253402300798000),
}).refine(v => !v.groups || !['hours', 'from', 'to'].some(key => key in v.filters))

let running = 0
export default defineEventHandler(async event => {
  const body = await readBody(event)
  // Each key adds two SQL parameters. The dialog offers the export by filter instead.
  if (Array.isArray(body?.keys) && body.keys.length > maxSelectedCalls)
    throw createError({ statusCode: 413, statusMessage: 'Too many selected calls' })
  const parsed = z.discriminatedUnion('scope', [selection, entire]).safeParse(body)
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid CSV request' })
  const input = parsed.data
  if (input.scope === 'all') checkDtmf(event, input.filters, input.groups)
  const user = event.context.identity
  const columns = cdrCsvColumns(input.columns,user.nativeActions)
  if(!columns) throw createError({statusCode:403})
  const showDirection = columns==='all' ? user.grants.includes('directories') || !!user.nativeActions?.cdrDirection : columns.includes('direction')
  const filters = await journalFilters(event, input.filters, input.scope === 'all' ? input.groups : undefined, showDirection)
  const rewrite = input.ipPolicy==='hide' ? ipRewriter([]) : undefined
  const db = database()
  // Explicit selection stays stable even when the rolling time window advances.
  const calls = input.scope === 'selected'
    ? selectedCdrRows(db, input.keys, user.scopes)
    : filteredCalls(db, filters, input.updated, input.groups, event.context.identity.scopes, 'rows')
  const encoder = csvEncoder(columns, input.zone, input.format === 'excel', input.language, rewrite, filters.showPrices)
  // Leave two connections available for the interactive UI.
  if (running >= 2) throw createError({ statusCode: 429, statusMessage: 'Export busy' })
  const res = event.node.res
  const query = orderedCalls(calls, filters, event.context.identity.numberMask).compile()
  const read = readLifetime(res)
  const chunks = csvChunks(exportRows(query, read.options.signal), encoder)
  running++
  try {
    // Surface database errors before committing the attachment headers.
    const first = await chunks.next()
    if (res.destroyed || first.done) return
    setResponseHeaders(event, {
      'content-disposition': 'attachment; filename="cdr-' + input.scope + (rewrite ? '-ip.csv"' : '.csv"'),
      'content-type': 'text/csv; charset=utf-8',
      'x-accel-buffering': 'no',
    })
    async function* output() {
      yield first.value
      yield* chunks
    }
    await pipeline(output(), res)
  } catch (error) {
    if (res.destroyed) return
    console.error('CDR export failed', (error as {code?: string}).code)
    if (res.headersSent) res.destroy()
    else throw createError({ statusCode: 503, statusMessage: 'Export unavailable' })
  } finally {
    read.close()
    try { await chunks.return(undefined) }
    finally { running-- }
  }
})
