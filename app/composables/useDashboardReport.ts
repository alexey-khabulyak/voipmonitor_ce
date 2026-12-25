import type { InternalApi } from 'nitropack/types'
import { dashboardWindow, type Dashboard } from '#shared/dashboard'

export type DashboardReport = InternalApi['/api/calls/dashboard']['post']

export function useDashboardReport(layout: Dashboard, hours: Ref<number>) {
  const { zone } = useTimeZone()
  const report = shallowRef<DashboardReport>()
  const connection = useState<string>('connection')
  const busy = ref(false)
  const error = ref('')
  const updated = ref<number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: AbortController | undefined

  function schedule() {
    clearTimeout(timer)
    if (busy.value || document.hidden || !hours.value || !layout.refresh || !layout.items.length) return
    timer = setTimeout(() => load(true), layout.refresh * 1000)
  }

  async function load(automatic = false) {
    clearTimeout(timer)
    pending?.abort()
    const controller = new AbortController()
    pending = controller
    if (!automatic) {
      report.value = undefined
      updated.value = undefined
      error.value = ''
      connection.value = 'Подключение'
    }
    const body = { ...dashboardWindow(layout.period, Date.now()), zone:zone.value }
    busy.value = true
    try {
      const result = await $fetch('/api/calls/dashboard', { method: 'POST', body, signal: controller.signal })
      if (controller.signal.aborted) return
      report.value = result
      updated.value = Date.now()
      error.value = ''
      connection.value = 'БД на связи'
    } catch (e) {
      if (controller.signal.aborted) return
      const limit = (e as { statusCode?: number }).statusCode === 413
      connection.value = limit ? 'БД на связи' : 'БД недоступна'
      error.value = limit ? 'Слишком много групп или значений. Сократите интервал или уточните фильтры.'
        : 'Не удалось обновить панель. Повторите запрос.'
    } finally {
      if (!controller.signal.aborted) {
        busy.value = false
        schedule()
      }
    }
  }

  function visibility() {
    if (!document.hidden && hours.value && layout.refresh && layout.items.length && !busy.value &&
        (!updated.value || Date.now() - updated.value >= layout.refresh * 1000)) load(true)
    else schedule()
  }
  watch(zone, () => load())
  watch([hours, () => layout.refresh, () => layout.items.length], schedule)
  onMounted(() => {
    document.addEventListener('visibilitychange', visibility)
    load()
  })
  onBeforeUnmount(() => {
    clearTimeout(timer)
    pending?.abort()
    document.removeEventListener('visibilitychange', visibility)
  })
  return { report, busy, updated, error, load }
}
