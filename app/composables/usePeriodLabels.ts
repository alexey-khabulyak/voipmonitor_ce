import type { TimePeriod } from '#shared/timePeriods'

export const calendarFields = [
  { key:'weekday', title:'День недели', max:7 },
  { key:'monthDay', title:'Число месяца', max:31 },
  { key:'month', title:'Месяц', max:12 },
] as const

export function usePeriodLabels() {
  const { t,locale } = useUiLanguage()
  const labels = computed(()=>{
    const weekday = new Intl.DateTimeFormat(locale.value,{ weekday:'short',timeZone:'UTC' })
    const month = new Intl.DateTimeFormat(locale.value,{ month:'short',timeZone:'UTC' })
    return {
      weekday:Array.from({length:7},(_,i)=>weekday.format(Date.UTC(2024,0,1+i))),
      month:Array.from({length:12},(_,i)=>month.format(Date.UTC(2024,i,1))),
      monthDay:Array.from({length:31},(_,i)=>String(i+1)),
    }
  })
  function describe(period:TimePeriod) {
    const parts = [period.clock ? period.clock.join('–') : t('Весь день')]
    for (const {key} of calendarFields) {
      const pair = period[key]
      if (!pair) continue
      const names = labels.value[key]
      const text = pair[0]===pair[1] ? names[pair[0]-1]! : pair.map(n=>names[n-1]).join('–')
      parts.push(key==='monthDay' ? t('Число месяца')+' '+text : text)
    }
    return [...parts,period.zone].join(' · ')
  }
  return { labels,describe }
}
