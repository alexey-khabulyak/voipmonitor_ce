export default defineEventHandler(async () => {
  const { sensors, revision } = await readRegistry()
  const rows = await Promise.all(sensors.map(async sensor => {
    let version = ''
    const start = Date.now()
    if (sensor.enabled) {
      try { version = await managerText(managerEndpoint(sensor), 'getversion') } catch { /* show unavailable */ }
    }
    return { ...sensor, version, latency: version ? Date.now() - start : null }
  }))
  return { revision, sensors: rows, updated: Date.now() }
})
