export default defineEventHandler(async event => {
  const allowed = visibleSensors(event.context.identity.scopes)
  const sensors = (await readRegistry()).sensors.filter(s => s.enabled && allowed(s.id))
  const slots = await snifferSlots(database(),process.env.VOIPUI_SNIFFER_UIDS)
  return { available:!!slots.length, sensors: await Promise.all(sensors.map(async sensor => {
    const version = await managerText(managerEndpoint(sensor), 'getversion').catch(() => '')
    return { id: sensor.id, name: sensor.name, enabled: true, version }
  })) }
})
