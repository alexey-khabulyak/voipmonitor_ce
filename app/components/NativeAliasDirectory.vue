<script setup lang="ts">
import { ChevronLeft, ChevronRight, Pencil, Plus, RefreshCw, Trash2 } from '@lucide/vue'
import { aliasConflict, aliasNameFits, nativeAliasFields, type NativeAliasRow, type NativeAliases, type NativeAliasChange } from '#shared/nativeAliases'

const { t } = useUiLanguage()
const {data,status,error,refresh} = useFetch<NativeAliases>('/api/native-aliases',{ retry:0, server:false })
const connection = useState<string>('connection')
watchEffect(()=>{
  connection.value = error.value ? 'Ошибка связи' : data.value ? 'На связи' : 'Подключение'
})
const search = ref('')
const page = ref(1)
const busy = ref(false)
const visible = ref(false)
const notice = ref('')
const action = ref<NativeAliasChange['action']>('create')
const heading = computed(()=>t({create:'Добавить алиас',edit:'Изменить алиас',delete:'Удалить алиас'}[action.value]))
const draft = reactive({id:0,revision:'',name:'',ip:'',mask:'',port:'',color:'',sensors:[] as number[]})
const sensors = computed(()=>new Map(data.value?.sensors.map(s=>[s.id,'#'+s.number+(s.name?' · '+s.name:'')])))
function labels(ids:number[]) { return ids.length ? ids.map(id=>sensors.value.get(id)).join(', ') : t('Все сенсоры') }
const matches = computed(()=>{
  const term = search.value.trim().toLowerCase()
  return (data.value?.rows??[]).filter(row=>!term ||
    [row.name,row.ip,String(row.port??''),labels(row.sensors)].some(value=>value.toLowerCase().includes(term)))
})
const pages = computed(()=>Math.max(1,Math.ceil(matches.value.length/30)))
const rows = computed(()=>matches.value.slice(30*(page.value-1),30*page.value))
watch(search,()=>{ page.value=1 })
watch(pages,count=>{ page.value=Math.min(page.value,count) })

function open(mode:NativeAliasChange['action'], row?:NativeAliasRow) {
  if (!data.value?.rights[mode] || busy.value) return
  action.value=mode
  Object.assign(draft,{id:row?.id??0,revision:data.value.revision,name:row?.name??'',ip:row?.ip??'',
    mask:String(row?.mask||''),port:String(row?.port??''),color:row?.color??'',sensors:row?.sensors.slice()??[]})
  notice.value=''
  visible.value=true
}
const route = useRoute()
watch([()=>route.hash,status],([hash,state])=>{
  if (state!=='success' || !hash || visible.value || !data.value) return
  const match=/^#ip-([\d.]+)(?::(\d{1,5}))?$/.exec(hash)
  if (!match) return
  const ip=match[1]!
  const found=data.value.rows.filter(row=>row.ip===ip && (row.mask||32)===32)
  const exact=found.filter(row=>row.port===Number(match[2]))
  const candidates=exact.length ? exact : found.filter(row=>!row.port)
  if (candidates.length===1 && candidates[0]?.supported && data.value.rights.edit) open('edit',candidates[0])
  else if (!candidates.length && data.value.rights.create) { open('create'); draft.ip=ip }
  else search.value=ip
  void navigateTo({path:'/aliases',hash:''},{replace:true})
},{immediate:true})
async function submit() {
  if (!data.value || busy.value) return
  notice.value=''
  const {revision,id}=draft
  let change:NativeAliasChange
  if (action.value==='delete') change={revision,action:'delete',id}
  else {
    const parsed=nativeAliasFields.safeParse({name:draft.name,ip:draft.ip,mask:draft.mask?Number(draft.mask):null,
      port:draft.port?Number(draft.port):null,color:draft.color,sensors:draft.sensors})
    if (!parsed.success) { notice.value='Проверьте имя, IPv4, маску и порт.'; return }
    if (!aliasNameFits(parsed.data.name,data.value.latin1)) { notice.value='Кодировка поля имени не поддерживает эти символы.'; return }
    if (data.value.rows.some(row=>row.id!==id && aliasConflict(row,parsed.data))) {
      notice.value='Такая запись уже есть для выбранных сенсоров.'
      return
    }
    change=action.value==='create' ? {revision,action:'create',data:parsed.data} : {revision,action:'edit',id,data:parsed.data}
  }
  busy.value=true
  try {
    data.value=await $fetch<NativeAliases>('/api/native-aliases',{method:'PUT',body:change,retry:0})
    visible.value=false
    search.value=''
  } catch(e) {
    const code=(e as {statusCode?:number}).statusCode
    if((e as {statusCode?:number}).statusCode===409) {
      const key=draft.id
      const original=key ? data.value?.rows.find(row=>row.id===key) : undefined
      notice.value=await recoverEditor(t,()=>$fetch<NativeAliases>('/api/native-aliases',{retry:0}),latest=>{
        const currentRow=key ? latest.rows.find(row=>row.id===key) : undefined
        return {key,original,currentRow,apply:()=>{ data.value=latest; draft.revision=latest.revision }}
      })
      return
    }
    notice.value=code===413 ? 'Превышен лимит в 1000 алиасов.' : 'Не удалось сохранить изменения.'
  } finally { busy.value=false }
}
</script>

<template>
  <main class="compact-ui vm-list native-aliases">
    <header class="vm-bar">
      <h1>{{ t('Алиасы IP') }}</h1>
      <span>{{ matches.length }} / {{ data?.rows.length ?? '—' }}</span>
      <input v-model="search" class="control find" type="search" :aria-label="t('Имя, адрес или порт')" :placeholder="t('Имя, адрес или порт')" />
      <button v-if="data?.rights.create" class="action primary" :disabled="status!=='success'" @click="open('create')"><Plus :size="14" />{{ t('Добавить') }}</button>
      <NativeDirectoryExport v-if="status==='success'" kind="hostname" :rows="matches" />
      <span v-if="data && !Object.values(data.rights).some(Boolean)">{{ t('Только чтение') }}</span>
      <button class="action" :disabled="status==='pending'" :aria-label="t('Обновить')" :title="t('Обновить')" @click="refresh()"><RefreshCw :size="14" /></button>
    </header>
    <div class="vm-scroll">
      <p v-if="error" class="vm-empty" role="alert">{{ t('Не удалось загрузить алиасы IP.') }}</p>
      <p v-else-if="status!=='success'" class="vm-empty" role="status">{{ t('Загрузка…') }}</p>
      <p v-else-if="!rows.length" class="vm-empty" role="status">{{ t('Алиасы не найдены.') }}</p>
      <table v-else :aria-label="t('Алиасы IP')">
        <thead><tr>
          <th>{{ t('Имя') }}</th><th>IPv4</th><th class="narrow">{{ t('Маска') }}</th>
          <th class="narrow">{{ t('Порт') }}</th><th>{{ t('Сенсоры') }}</th><th class="actions">{{ t('Действия') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td><i v-if="row.supported && row.color" :style="{backgroundColor:row.color}" />{{ row.name || '—' }}</td>
            <td data-label="IPv4">{{ row.ip || '—' }}</td>
            <td :data-label="t('Маска')">{{ row.mask || '—' }}</td>
            <td :data-label="t('Порт')">{{ row.port ?? '—' }}</td>
            <td :data-label="t('Сенсоры')">{{ labels(row.sensors) }}</td>
            <td class="actions">
              <template v-if="row.supported">
                <button v-if="data?.rights.edit" class="action" :aria-label="t('Изменить ·')+' '+row.name" :title="t('Изменить')" @click="open('edit',row)"><Pencil :size="13" /></button>
                <button v-if="data?.rights.delete" class="action" :aria-label="t('Удалить ·')+' '+row.name" :title="t('Удалить')" @click="open('delete',row)"><Trash2 :size="13" /></button>
              </template>
              <span v-else>{{ t('Только чтение') }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer v-if="pages>1" class="vm-bar">
      <button class="action" :disabled="page===1" :aria-label="t('Назад')" @click="page--"><ChevronLeft :size="14" /></button>
      {{ t('Страница') }} {{ page }} / {{ pages }}
      <button class="action" :disabled="page===pages" :aria-label="t('Далее')" @click="page++"><ChevronRight :size="14" /></button>
    </footer>
    <Dialog v-model:visible="visible" modal class="compact-ui vm-dialog" :header="heading" :draggable="false"
      :style="{width:'455px'}" :pt="{mask:{class:'vm-mask'}}" :closable="!busy" :close-on-escape="!busy"
      :close-button-props="{'aria-label':t('Закрыть'),severity:'secondary',text:true}">
      <form class="native-editor" @submit.prevent="submit">
        <p v-if="action==='delete'">{{ t('Удалить алиас') }} <strong>{{ draft.name }}</strong> ({{ draft.ip }}) · {{ labels(draft.sensors) }}?</p>
        <template v-else>
          <label>{{ t('Имя') }}<input v-model.trim="draft.name" name="name" class="control" required autofocus maxlength="64" /></label>
          <div class="pair">
            <label>IPv4<input v-model.trim="draft.ip" name="ip" class="control" maxlength="15" required placeholder="192.0.2.1" /></label>
            <label>{{ t('Маска') }}<input v-model="draft.mask" name="mask" class="control" inputmode="numeric" pattern="[0-9]{1,2}" maxlength="2" placeholder="32" /></label>
            <label>{{ t('Порт') }}<input v-model="draft.port" name="port" class="control" inputmode="numeric" pattern="[0-9]{1,5}" maxlength="5" placeholder="5060" /></label>
          </div>
          <div class="color">
            <label>{{ t('Цвет') }}<input :value="draft.color || '#ffffff'" type="color" class="control" @input="draft.color=($event.target as HTMLInputElement).value" /></label>
            <span>{{ draft.color || '—' }}</span>
            <button type="button" class="action" :disabled="!draft.color" @click="draft.color=''">{{ t('Сбросить') }}</button>
          </div>
          <fieldset>
            <legend>{{ t('Сенсоры') }}</legend>
            <label><input type="checkbox" :checked="!draft.sensors.length" :disabled="!draft.sensors.length" @change="draft.sensors=[]" />{{ t('Все сенсоры') }}</label>
            <label v-for="[key,name] in sensors" :key="key"><input v-model="draft.sensors" type="checkbox" :value="key" />{{ name }}</label>
          </fieldset>
        </template>
        <p v-if="notice" role="alert">{{ t(notice) }}</p>
        <div class="buttons">
          <button type="button" class="action" :disabled="busy" @click="visible=false">{{ t('Отмена') }}</button>
          <button class="action primary" :class="{danger:action==='delete'}" :disabled="busy">{{ action==='delete'?t('Удалить'):t('Сохранить') }}</button>
        </div>
      </form>
    </Dialog>
  </main>
</template>

<style scoped>
.native-aliases .find { width:240px; max-width: 100%; margin-left: auto }
.native-aliases td { white-space: normal; overflow-wrap: anywhere }
.native-aliases td:first-child { font-weight: 600; padding-left: 24px; text-indent: -17px }
.native-aliases i { display:inline-block; width:10px; height:10px; border-radius:2px; margin-right:6px; box-shadow:inset 0 0 0 1px #0002 }
.narrow { width:80px }
.actions { width:100px; text-align:right }
.actions button { margin-left:4px; padding:3px 6px }
.native-editor { display:grid; gap:9px; font-size:12px; padding:10px; overflow-wrap:anywhere }
.native-editor label { display:grid; min-width:0; gap:3px }
.native-editor input.control { min-width:0; width:100% }
.native-editor fieldset { border:1px solid var(--ui-line); padding:4px 8px; max-height:165px; overflow:auto; min-width:0 }
.native-editor fieldset label, .color, .color label, .buttons { display:flex; align-items:center; gap:6px }
.native-editor fieldset label { padding:3px 0 }
.native-editor .color input { width:50px }
.native-editor [role=alert] { color:#b82f43 }
.buttons, footer { justify-content:flex-end }
.pair { display:grid; gap:7px; grid-template-columns: minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) }
@container (max-width:890px) {
  .native-aliases .actions { grid-column:2; grid-row:1 }
  .native-aliases .find { width:100%; flex:1 1 155px }
  .native-aliases td:first-child { padding-left: 17px }
}
</style>
