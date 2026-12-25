import { registrationVisibility } from '../utils/visibility'

export default defineEventHandler(async event => {
  const parsed = registrationFilters.safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid registration filters' })
  const q = parsed.data
  const { view, page } = q
  const size = 25
  const updated = Date.now()
  const { scopes, numberMask } = event.context.identity
  if (numberMask && !maskedRegistrationFiltersAllowed(q))
    throw createError({ statusCode: 403, statusMessage: 'Filter unavailable with number masking' })
  try {
    if (view === 'active') {
      const snapshot = await activeRegisters(scopes)
      const { rows, unavailable, sensors } = snapshot
      const revision = historyDigest(registrationVersion(snapshot,updated))
      const matches = filterActive(rows, q, updated)
      return { view, updated, revision, unavailable, sensors, total: matches.length, size, rows: matches.slice((page - 1) * size, page * size) }
    }

    const db = database()
    const query = registrationSql(q, updated, size, scopes)
    const [stats, items] = await Promise.all([query.count.execute(db), query.rows.execute(db)])
    let sensors: { id: number, name: string }[] = []
    // History stays available without a local Manager registry (e.g. Windows preview).
    const { sensor } = registrationVisibility(scopes)
    try { sensors = (await readRegistry()).sensors.filter(s => sensor(s.id)).map(({ id, name }) => ({ id, name })) } catch {}
    const rows = items.rows.map(row => ({
      ...(numberMask ? maskedRegistration(row, numberMask) : row), state: Number(row.state), remaining: null,
      sensor: sensors.find(item => item.id === row.sensorId)?.name,
    }))
    return { view, updated, unavailable: [] as string[], sensors, total: Number(stats.rows[0]?.total ?? 0), size, rows }
  } catch (error) {
    console.error('Registration query failed', view, (error as {code?: string}).code)
    throw createError({ statusCode: 503, statusMessage: 'Registrations unavailable' })
  }
})
