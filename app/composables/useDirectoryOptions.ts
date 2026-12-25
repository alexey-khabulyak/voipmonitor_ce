import { directoryFields, groupSource, type DirectoryField, type DirectoryGroup } from '#shared/directories'

type DirectoryOption = DirectoryGroup & { side?: number }

export function useDirectoryOptions() {
  const { identity } = useAccess()
  const { t } = useUiLanguage()
  const source = groupSource(identity.value)
  const native = source === 'native'
  const groups = useState<DirectoryOption[]>('directory-options-' + identity.value?.id, () => [])
  const failed = ref(false)
  const loading = ref(false)
  async function load() {
    if (!source || loading.value) return
    failed.value = false
    loading.value = true
    try {
      const result = await $fetch('/api/calls/codebooks',{retry:0})
      groups.value = result.rows.sort((a,b) => a.name.localeCompare(b.name))
    } catch { groups.value = []; failed.value = true }
    finally { loading.value = false }
  }
  function groupLabel(key:string,id:string) {
    if (!Object.hasOwn(directoryFields,key)) return
    return groups.value.find(row => row.id === id && row.kind === directoryFields[key as DirectoryField])?.name
      ?? t(loading.value ? 'Загрузка…' : 'Группа недоступна')
  }
  return { groups, load, failed, loading, groupLabel, native }
}
