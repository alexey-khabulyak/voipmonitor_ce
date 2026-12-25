import { sensorEpoch } from '#shared/sensorTime'

const key = 'voipmonitor.timeZone'
const defaultZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
export const timeZones = [...new Set([defaultZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])]

export function useTimeZone() {
  const { t, locale } = useUiLanguage()
  const zone = useState('timeZone', () => {
    try {
      const saved = localStorage.getItem(key)
      if (saved && timeZones.includes(saved)) return saved
    } catch { /* Storage is optional. */ }
    return defaultZone
  })
  const zoneLabel = computed(() => zone.value === 'Europe/Moscow' ? t('МСК') : zone.value)
  const formatter = (full: boolean) => computed(() => new Intl.DateTimeFormat(locale.value, {
    timeZone: zone.value, timeStyle: 'medium', dateStyle: full ? 'short' : undefined,
  }))
  const time = formatter(false)
  const dateTime = formatter(true)
  function formatTime(value: string | number, full = false) {
    const ms = typeof value === 'string' ? Date.parse(value.replace(' ', 'T') + 'Z') : value
    return Number.isFinite(ms) ? (full ? dateTime : time).value.format(ms) : '—'
  }
  const sensorZone = String(useRuntimeConfig().public.sensorTimezone || 'UTC')
  const sensorTime = (value: string) => sensorEpoch(value, sensorZone)
  function formatSensorTime(value: string | number, full = false) {
    return formatTime(typeof value === 'string' ? sensorTime(value) : value, full)
  }
  function saveZone() {
    try { localStorage.setItem(key, zone.value) } catch { /* Storage is optional. */ }
  }
  return { zone, zoneLabel, formatTime, formatSensorTime, sensorTime, saveZone }
}
