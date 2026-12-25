export default defineEventHandler(async event => {
  const key = registrationKey.safeParse(getQuery(event))
  if (!key.success) throw createError({ statusCode:400, statusMessage:'Invalid registration key' })
  const q = key.data
  const row = await readRegistration(event, q)
  if (!('file' in row)) throw createError({ statusCode:403 })
  const file = row.file
  if (file.status !== 'saved') throw createError({ statusCode:404, statusMessage:'No REGISTER capture' })
  const sensor = await archiveSensor(q.sensorId ?? null)
  if (!sensor) throw createError({ statusCode:503, statusMessage:'Sensor unavailable' })

  return withSensorExport(event, async (folder, signal) => {
    const stdout = await sensorSipFile(managerEndpoint(sensor),file,'REG',folder,signal)
    const scoped = event.context.identity.scopes?.length
    if (!matchesRegistration(stdout, file.stem, row, scoped ? row.sip : undefined)) throw createError({ statusCode:422, statusMessage:'Invalid REGISTER capture' })
    setResponseHeaders(event, {
      'content-type':'application/vnd.tcpdump.pcap',
      'content-disposition':'attachment; filename="register-' + q.view + '-' + q.id + '.pcap"',
    })
    return stdout
  })
})
