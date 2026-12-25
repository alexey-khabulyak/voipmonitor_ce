// Date inputs contain local wall time. Date range inputs to the WebUI API use UTC. File keys retain sensor time.
const formatters = new Map<string, Intl.DateTimeFormat>()
export function wallTime(ms: number, zone: string) {
  let formatter = formatters.get(zone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    })
    formatters.set(zone, formatter)
  }
  const p = Object.fromEntries(formatter.formatToParts(ms).map(part => [part.type, part.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`
}

export function utcInstant(value: string, zone: string) {
  const local = value.length === 16 ? value + ':00' : value
  const base = Date.parse(local + 'Z')
  if (!Number.isFinite(base) || new Date(base).toISOString().slice(0, 19) !== local)
    throw new Error('Проверьте дату и время.')
  // Sample both sides of a clock change, then require exactly one round trip.
  const matches = new Set<number>()
  for (const ms of [base - 86400000, base, base + 86400000]) {
    const offset = Date.parse(wallTime(ms, zone) + 'Z') - ms
    if (wallTime(base - offset, zone) === local) matches.add(base - offset)
  }
  if (!matches.size) throw new Error('Такого времени в выбранном часовом поясе нет.')
  if (matches.size > 1) throw new Error('При переводе часов это время повторяется. Укажите интервал в UTC.')
  return new Date([...matches][0]!).toISOString().replace('.000Z', 'Z')
}
