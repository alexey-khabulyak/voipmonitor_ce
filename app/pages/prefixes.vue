<script setup lang="ts">
import { BookOpen, Download, Pencil, Plus, RefreshCw, Search, Trash2, Upload } from '@lucide/vue'
import { buildPrefixLookup, exportPrefixes, importPrefixes, phonePrefix, prefixHeader, prefixKey,
  prefixLimit, previewPrefix, type PhonePrefix, type PrefixList } from '#shared/phonePrefixes'
import { prefixFragment } from '#shared/cdrLinks'

type Row = PrefixList['rows'][number]
const { can } = useAccess()
const { t } = useUiLanguage()
useHead(() => ({title:t('Телефонные префиксы')+' · VoIPmonitor'}))
const connection = useState<string>('connection')
const path = '/api/directories/prefixes'
const data = shallowRef<PrefixList>()
const loading = ref(false)
const search = ref('')
const sample = ref('')
const selected = ref(new Set<string>())
const rows = computed(() => data.value?.rows ?? [])
const links = computed(() => new Map(rows.value.map(row=>[row.id,{
  a:'/calls'+prefixFragment(row,'a'),b:'/calls'+prefixFragment(row,'b'),
}])))
const lookup = computed(() => buildPrefixLookup(rows.value))
const result = computed(() => previewPrefix(sample.value,lookup.value))
const filtered = computed(() => {
  const term=search.value.toLowerCase().trim()
  return rows.value.filter(r=>!term || prefixKey(r).includes(term) || r.name.toLowerCase().includes(term))
    .sort((a,b)=>a.prefix.localeCompare(b.prefix) || a.domain.localeCompare(b.domain))
})
const batch = computed(() => selected.value.size ? rows.value.filter(r=>selected.value.has(r.id)) : filtered.value)

async function load() {
  loading.value=true
  connection.value='Подключение'
  try {
    data.value=await $fetch(path,{retry:0})
    selected.value.clear()
    connection.value='На связи'
  } catch {
    data.value=undefined
    connection.value='Ошибка связи'
  } finally { loading.value=false }
}
onMounted(load)
function download() {
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([exportPrefixes(batch.value)],{type:'text/csv;charset=utf-8'}))
  a.download='phone-prefixes.csv'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
</script>

<template>
  <main class="compact-ui vm-list prefixes">
    <header class="vm-bar">
      <h1>{{ t('Телефонные префиксы') }}</h1>
      <button class="action push" :disabled="loading" @click="load"><RefreshCw :size="14" />{{ t('Обновить') }}</button>
      <button class="action" :disabled="loading || !batch.length" @click="download">
        <Download :size="14" />{{ t('Экспорт CSV') }} · {{ batch.length }}
      </button>
    </header>
    <div class="vm-bar">
      <label class="find"><Search :size="14"/><input v-model="search" class="control" type="search" :aria-label="t('Поиск')"
        :placeholder="t('Префикс, домен или название')"></label>
      <span>{{ t('Найдено') }} · {{ filtered.length }} / {{ rows.length }}</span>
      <button v-if="selected.size" type="button" class="action" @click="selected.clear()">{{ t('Снять отметки') }} · {{ selected.size }}</button>
    </div>
    <div class="vm-bar lookup">
      <label>{{ t('Проверить номер') }}<input v-model.trim="sample" name="sample" class="control" type="search"
        placeholder="+12025550123@pbx.test" maxlength="300" autocomplete="off"></label>
      <output v-if="sample && data" aria-live="polite">
        <template v-if="result.match"><b>{{ result.match.name }}</b> · {{ prefixKey(result.match) }}</template>
        <template v-else>{{ t(result.invalid ? 'Введите номер или номер@домен.' : 'Совпадений не найдено') }}</template>
      </output>
      <span v-else>{{ t('Выбирается самый длинный префикс. При равной длине учитывается домен.') }}</span>
    </div>
    <div class="vm-scroll" :aria-busy="loading">
      <div v-if="loading || !data || !filtered.length" class="vm-empty" role="status">
        <BookOpen :size="20" />
        <h2 :class="{failed:!loading && !data}">{{ t(loading ? 'Загрузка…' : !data ? 'Не удалось загрузить справочники.' :
          rows.length ? 'Ничего не найдено' : 'Префиксов пока нет') }}</h2>
      </div>
      <table v-else :aria-label="t('Телефонные префиксы')">
        <thead><tr>
          <th>{{ t('Префикс') }}</th><th>{{ t('Домен') }}</th><th>{{ t('Название') }}</th>
          <th v-if="can('calls')" class="links">CDR · {{ t('За 24 часа') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="row in filtered" :key="row.id" :class="{chosen:selected.has(row.id)}">
            <td class="vm-name"><label><input v-model="selected" type="checkbox" :value="row.id" :aria-label="prefixKey(row)"> <b>{{ row.prefix }}</b></label></td>
            <td :data-label="t('Домен')">{{ row.domain || t('Любой домен') }}</td>
            <td :data-label="t('Название')">{{ row.name }}</td>
            <td v-if="can('calls')" :data-label="'CDR · '+t('За 24 часа')">
              <div class="tools">
                <NuxtLink v-for="side in (['a','b'] as const)" :key="side" :to="links.get(row.id)![side]" no-prefetch class="action"
                  :aria-label="t(side==='a' ? 'Откуда · A' : 'Куда · B')+' · '+prefixKey(row)"
                  :title="t('Все номера с этим началом')">{{ side.toUpperCase() }}</NuxtLink>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </main>
</template>

<style scoped>
.find,.lookup label,.vm-name label,.tools,.buttons { display:flex; align-items:center; gap:5px; min-width:0 }
.find { width:min(340px,100%) }
.find .control { flex:1; min-width:0 }
.lookup label { flex-wrap:wrap }
.lookup input { width:210px; max-width:100% }
.lookup output,.vm-name b { min-width:0; overflow-wrap:anywhere }
.lookup span,.editor p { color:var(--ui-muted) }
.push { margin-left:auto }
table { width:100% }
td { overflow-wrap:anywhere; white-space:normal }
.chosen td { background:#e9f2ff }
.links { width:135px }
.actions { width:90px }
.tools .action { width:30px; justify-content:center; padding:0 }
.editor,.editor fieldset,.editor label { display:grid; gap:8px; min-width:0 }
.editor { padding:10px; font-size:12px; overflow-wrap:anywhere }
.editor label,.preview { gap:4px }
.editor input { width:100%; min-width:0 }
.editor .failed,.failed { color:#b32238 }
.buttons { justify-content:flex-end }
@container (max-width:890px) { .tools .action { width:35px; height:34px } }
</style>
