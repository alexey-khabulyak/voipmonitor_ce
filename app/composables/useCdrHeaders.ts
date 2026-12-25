import type { HeaderOption } from '#shared/cdrHeaders'

export function useCdrHeaders(catalog = false) {
  const { t } = useUiLanguage()
  const { can } = useAccess()
  const allowed = can('directories') && can('calls') && can('details')
  const options = ref<HeaderOption[]>([])
  const names = computed(()=>options.value.map(o=>o.name))
  const label = (name:string) => options.value.find(o=>o.name===name)?.active === false
    ? name+' · '+t('Сбор отключён') : name
  const loading = ref(false)
  const failed = ref(false)
  async function load() {
    if (!allowed || loading.value) return
    loading.value = true
    failed.value = false
    try {
      const rows = await $fetch('/api/directories/headers',{ query:catalog ? {catalog:1} : {},retry:0 })
      options.value = rows.map(o=>typeof o === 'string' ? {name:o} : o)
    } catch {
      options.value = []
      failed.value = true
    } finally { loading.value = false }
  }
  return { allowed,names,label,loading,failed,load }
}
