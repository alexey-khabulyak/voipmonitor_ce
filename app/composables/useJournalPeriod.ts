import type { Period } from '#shared/cdrTemplates'

export function useJournalPeriod(filters: { hours: number }, zone: Ref<string>) {
  const from = ref('')
  const to = ref('')
  const periodError = ref('')
  watch(() => filters.hours, hours => {
    periodError.value = ''
    if (hours === 0 && !from.value && !to.value) {
      const now = Date.now()
      from.value = wallTime(now - 86400000, zone.value)
      to.value = wallTime(now + 1000, zone.value)
    }
  })
  watch(zone, (next, previous) => {
    periodError.value = ''
    for (const field of [from, to]) {
      if (!field.value) continue
      try { field.value = wallTime(Date.parse(utcInstant(field.value, previous)), next) }
      catch { field.value = '' }
    }
  })
  function selectedPeriod(): Period | undefined {
    periodError.value = ''
    if (filters.hours) return { hours: filters.hours }
    try {
      const start = utcInstant(from.value, zone.value)
      const end = utcInstant(to.value, zone.value)
      if (start >= end) throw new Error('Конец интервала должен быть позже начала.')
      return { from: start, to: end }
    } catch (e) {
      periodError.value = (e as Error).message
    }
  }
  return { from, to, periodError, selectedPeriod }
}
