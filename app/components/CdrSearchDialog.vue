<script setup lang="ts">
const { can, identity } = useAccess()
const masked = !!identity.value?.numberMask
import { callDirections, directionLabels } from '#shared/cdr'
import { dimensions, summaryValue } from '#shared/cdrSummary'
import { SlidersHorizontal, X } from '@lucide/vue'
import { metrics, metricKeys } from '#shared/rtp'
import { advancedSearch, sipMethods, type CdrSearch } from '#shared/cdrSearch'
import { auditConditions } from '#shared/nativeAuditFilter'
import { validNativeReason } from '#shared/nativeAudit'
import { splitHeaderRule } from '#shared/cdrHeaders'

const { t, decimal } = useUiLanguage()
const props = defineProps<{ values: CdrSearch, chart?: boolean }>()
const emit = defineEmits<{ close: [], apply: [values: CdrSearch] }>()
const draft = ref<CdrSearch>({ ...props.values })
const problem = ref('')
const auditMode = computed(() => !props.chart && identity.value?.provider === 'voipmonitor'
  ? identity.value.nativeActions?.auditMode : 0)
const reason = ref('')
const saving = ref(false)
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())
const { allowed:canReadHeaders, names:headers, label:headerLabel, loading:loadingHeaders, failed:headerFailure, load:loadHeaders } = useCdrHeaders(true)
const selectedHeader = computed(() => splitHeaderRule(draft.value.headerRule ?? ''))
function selectHeader(name:string) {
  if (name) draft.value.headerRule = name + ':%'
  else delete draft.value.headerRule
}
const pattern = computed({
  get:() => selectedHeader.value.pattern,
  set:(value:string) => { draft.value.headerRule = selectedHeader.value.name + ':' + value },
})
onMounted(loadHeaders)
const { groups, load, failed, loading, native } = useDirectoryOptions()
function options(kind:string, key:string) {
  return groups.value.filter(g => g.kind === kind && (!g.side || g.side === (key === 'callerDomainGroup' ? 1 : 2)))
}
const directoryPairs = [
  ['Группа номеров','number','callerGroup','calledGroup'],
  ['Группа IP','ip','sourceGroup','destinationGroup'],
  ['Группа доменов','domain','callerDomainGroup','calledDomainGroup'],
  ['User-Agent','ua','uaAGroup','uaBGroup'],
] as const
onMounted(load)
const tabs = [t('Основные'), t('Маски и списки'), can('dtmf') ? t('SIP и DTMF') : 'SIP', 'RTP']
const tab = ref(0)
const pairs = [
  [t('Номер'), 'callerRule', 'calledRule'],
  [t('Домен'), 'domainARule', 'domainBRule'],
  ['SIP IPv4', 'ipARule', 'ipBRule'],
  ['User-Agent', 'uaARule', 'uaBRule'],
] as const
const events = [
  [t('Число запросов'), 'methodMin', 'methodMax'],
  [t('Повторы INVITE'), 'inviteMin', 'inviteMax'],
  [t('Число DTMF'), 'dtmfMin', 'dtmfMax'],
] as const
const drillFields = [...dimensions, 'onlyConnected', 'onlyCdrWithRtp'] as const
function section(key: string) {
  if (key.startsWith('rtp')) return 3
  if (/^(headerRule|method|responseRule|invite|dtmf)/.test(key)) return 2
  return key.endsWith('Rule') ? 1 : 0
}
function count(index: number) {
  return Object.entries(draft.value).filter(([key, value]) => value && section(key) === index).length
}
const sides = [
  [t('Номер'), 'caller', 'called'],
  [t('Домен'), 'callerDomain', 'calledDomain'],
  ['SIP IPv4', 'sourceIp', 'destinationIp'],
  [t('Порт'), 'sourcePort', 'destinationPort'],
  ['User-Agent', 'uaA', 'uaB'],
] as const
const ranges = [
  [t('Длительность'), 'durationMin', 'durationMax'],
  [t('Разговор'), 'talkMin', 'talkMax'],
] as const
function clear() {
  reason.value = ''
  draft.value = {}
  problem.value = ''
}
async function apply() {
  if (saving.value) return
  if (native && draft.value.callDirection==='unknown') {
    tab.value=0
    return
  }
  const values = Object.fromEntries(Object.entries(draft.value).filter(([, value]) => value?.trim()))
  const parsed = advancedSearch.safeParse(values)
  if (parsed.success) {
    if (auditMode.value && Object.keys(values).length) {
      const manual = auditMode.value === 1 ? reason.value.trim() : undefined
      if (manual && !validNativeReason(manual)) {
        problem.value = t('В причине есть символы, которые журнал не поддерживает.')
        return
      }
      saving.value = true
      try {
        await $fetch('/api/calls/filter-audit', {
          method: 'POST', retry: 0, signal: controller.signal,
          body: { filters: masked ? null : auditConditions(values), reason: manual },
        })
      } catch {
        problem.value = t('Не удалось записать применение фильтра в журнал. Повторите попытку.')
        return
      } finally { saving.value = false }
      if (controller.signal.aborted) return
    }
    emit('apply', values)
    return
  }
  const issue = parsed.error.issues[0]!
  const key = issue.path[0] as keyof CdrSearch
  tab.value = section(key)
  await nextTick()
  const metric = key.startsWith('rtp') && metricKeys.find(m => key.includes(m))
  const hint = metric ? t('Диапазон от {min} до {max}, знаков после запятой до {decimals}.', {
    min: metric === 'Mos' ? 1 : 0, max: String(metrics[metric].max).replace('.', decimal.value), decimals: metrics[metric].decimals,
  })
    : key === 'headerRule' ? t('Выберите заголовок и укажите значение или маску.')
    : key === 'dtmfSequence' ? t('Укажите до 32 символов из 0–9, A–D, * и #.')
    : key.startsWith('invite') ? t('Введите число от 0 до 255.')
    : tab.value === 2 && key !== 'responseRule' ? t('Введите число от 0 до 65535.')
    : key.endsWith('Ip') ? t('Введите IPv4, например 192.0.2.1.')
    : key.endsWith('Port') || key === 'sensorId' ? t('Допустимы числа от 1 до 65535.')
    : key === 'sipCode' ? t('Введите код от 100 до 699.')
    : key === 'cdrId' ? t('Укажите положительный целый ID записи.')
    : key.endsWith('Min') || key.endsWith('Max') ? t('Введите целое число секунд от 0 до 16777215.')
    : t('Проверьте значение и его длину.')
  problem.value = t(searchLabels[key]) + '. ' + (issue.code === 'custom' && key !== 'cdrId' ? t(issue.message) : hint)
  document.querySelector<HTMLInputElement>('#advanced-search [name="' + key + '"]')?.focus()
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog" :style="{ width: '610px' }" aria-labelledby="filter-title"
          :pt="{ mask: { class: 'vm-mask' }, footer: { style: 'padding: 0' } }"
          :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }"
          :closable="!saving" :close-on-escape="!saving" @update:visible="emit('close')">
    <template #header>
      <h2 id="filter-title" class="p-dialog-title"><SlidersHorizontal :size="15" />{{ t('Фильтры CDR') }}</h2>
    </template>
    <template #closeicon><X :size="16" /></template>
    <form id="advanced-search" :inert="saving" autocomplete="off" @submit.prevent="apply" @input="problem = ''">
      <div class="tabs" role="group" :aria-label="t('Разделы фильтров')">
        <button v-for="(label, index) in tabs" :key="label" type="button" :aria-pressed="tab === index"
                @click="tab = index; problem = ''">
          {{ label }}<small v-if="count(index)">{{ count(index) }}</small>
        </button>
      </div>
      <section v-show="tab === 0">
        <div v-if="drillFields.some(key => draft[key])" class="drill">
          {{ t('Из сводок') }}
          <template v-for="key in drillFields" :key="key">
            <button v-if="draft[key]" type="button" class="action" :title="t('Убрать условие')"
                    @click="delete draft[key]">{{ t(searchLabels[key]) }}<template v-if="key.startsWith('summary')"> · {{ summaryValue(key, draft[key], t) }}</template> ×</button>
          </template>
        </div>
        <div class="line heading"><span>{{ t('Участники') }}</span><span>{{ t('Откуда · A (From)') }}</span><span>{{ t('Куда · B (To)') }}</span></div>
        <div v-for="[title, a, b] in sides.filter(row => !masked || row[1] === 'sourceIp' || row[1] === 'sourcePort')" :key="a" class="line">
          <span>{{ title }}</span>
          <input v-for="key in [a, b]" :key="key" v-model.trim="draft[key]" class="control" :name="key"
                 :aria-label="t(searchLabels[key])" :maxlength="a === 'uaA' ? 512 : 255"
                 :inputmode="a === 'sourcePort' ? 'numeric' : 'text'">
        </div>
        <div class="line">
          <template v-if="!masked">
            <span>{{ t('Имя A') }}</span>
            <input v-model.trim="draft.callerName" name="callerName" class="control" :aria-label="t('Имя A')" maxlength="255">
          </template>
          <label class="inline-field" :class="{ wide: masked }">{{ t('IP прокси') }}<input v-model.trim="draft.proxyIp" name="proxyIp" class="control" maxlength="15"></label>
        </div>
        <template v-if="can('directories') || (native && (groups.length || failed || loading || identity?.nativeActions?.cdrDirection))">
          <div class="line heading"><span>{{ t('Справочники') }}</span><span>{{ t('Откуда · A') }}</span><span>{{ t('Куда · B') }}</span></div>
          <div v-for="[title, kind, a, b] in directoryPairs" :key="kind" class="line">
            <span>{{ t(title) }}</span>
            <select v-for="key in [a,b]" :key="key" class="control" :name="key" :aria-label="t(searchLabels[key])"
              :value="draft[key] || ''" @change="draft[key]=($event.target as HTMLSelectElement).value">
              <option value="">{{ t(loading ? 'Загрузка…' : options(kind,key).length ? 'Любая' : 'Нет групп') }}</option>
              <option v-if="draft[key] && !options(kind,key).some(g=>g.id===draft[key])" :value="draft[key]" disabled>{{ t('Группа недоступна') }}</option>
              <option v-for="g in options(kind,key)" :key="g.id" :value="g.id">{{ g.name }}</option>
            </select>
          </div>
          <label v-if="!native || identity?.nativeActions?.cdrDirection" class="line">{{ native ? t('Направление по транку') : t('Направление') }}
            <select class="control wide" name="callDirection" :value="draft.callDirection || ''"
              @change="draft.callDirection=callDirections.find(d=>d===($event.target as HTMLSelectElement).value)">
              <option value="">{{ t('Без фильтра') }}</option>
              <option v-if="native && draft.callDirection==='unknown'" value="unknown" disabled>{{ t(directionLabels.unknown) }}</option>
              <option v-for="d in callDirections.filter(d=>!native || d!=='unknown')" :key="d" :value="d">{{ t(directionLabels[d]) }}</option>
            </select>
          </label>
          <p v-if="native && draft.callDirection==='unknown'" class="note">{{ t('Выберите другое направление или снимите фильтр. В штатной базе нет варианта «Не определено».') }}</p>
          <p v-else-if="native && draft.callDirection" class="note">{{ t('Входящие идут с адреса Trunk, исходящие — на него. Между транками подходят оба фильтра. Внутренние не затрагивают транки. Без групп Trunk фильтр не действует.') }}</p>
          <p v-else-if="draft.callDirection" class="note">{{ t('По SIP IP сторон A и B. Входящий — Trunk → Server, исходящий — Server → Trunk. Внутренний — общая группа или оба адреса вне групп.') }}</p>
          <label v-if="!native" class="line">{{ t('Временной интервал') }}
            <select class="control wide" name="timePeriod" :value="draft.timePeriod || ''"
              @change="draft.timePeriod=($event.target as HTMLSelectElement).value">
              <option value="">{{ t(loading ? 'Загрузка…' : 'Без фильтра') }}</option>
              <option v-if="draft.timePeriod && !groups.some(g=>g.id===draft.timePeriod && g.kind==='period')"
                :value="draft.timePeriod" disabled>{{ t('Интервал недоступен') }}</option>
              <option v-for="g in groups.filter(g=>g.kind==='period')" :key="g.id" :value="g.id">{{ g.name }}</option>
            </select>
          </label>
          <p v-if="draft.timePeriod" class="note">{{ t('По времени начала звонка в часовом поясе интервала. Период поиска до 366 дней.') }}</p>
          <p v-if="failed" class="note failed" role="alert">{{ t('Не удалось загрузить справочники.') }}</p>
        </template>
        <div class="heading">{{ t('Диалог и ответ SIP') }}</div>
        <div class="line">
          <span>{{ t('ID записи') }}</span>
          <input v-model.trim="draft.cdrId" name="cdrId" class="control" :aria-label="t('ID записи')" inputmode="numeric" maxlength="20">
          <label class="inline-field">{{ t('ID сенсора') }}<input v-model.trim="draft.sensorId" name="sensorId" class="control" inputmode="numeric" maxlength="5"></label>
        </div>
        <label v-if="!masked" class="line">Call-ID
          <input v-model.trim="draft.callId" name="callId" class="control wide" maxlength="255" :placeholder="t('Точное значение с учётом регистра')">
        </label>
        <div class="line">
          <span>{{ t('Код SIP') }}</span>
          <input v-model.trim="draft.sipCode" name="sipCode" class="control" :aria-label="t('Код SIP')" inputmode="numeric" maxlength="3" placeholder="100–699">
          <label v-if="!masked" class="inline-field">{{ t('Текст SIP') }}<input v-model.trim="draft.sipText" name="sipText" class="control" maxlength="255"></label>
        </div>
        <div class="line heading"><span>{{ t('Время, с') }}</span><span>{{ t('От') }}</span><span>{{ t('До включительно') }}</span></div>
        <div v-for="[title, min, max] in ranges" :key="min" class="line">
          <span>{{ title }}</span>
          <input v-for="key in [min, max]" :key="key" v-model.trim="draft[key]" class="control" :name="key"
                 :aria-label="t(searchLabels[key])" inputmode="numeric" maxlength="8">
        </div>
        <p v-if="masked" class="note">{{ t('Поиск и сортировка по номерам и скрытым полям отключены.') }}</p>
        <p v-else class="note">{{ t('Все заполненные условия действуют одновременно в выбранном периоде. Номер, имя, домен, User-Agent и текст SIP можно указать частично.') }}</p>
      </section>
      <section v-show="tab === 1">
        <div class="line heading"><span>{{ t('Участники') }}</span><span>{{ t('Откуда · A') }}</span><span>{{ t('Куда · B') }}</span></div>
        <label v-if="!masked" class="line">{{ t('Любой номер') }}
          <input v-model.trim="draft.numberRule" name="numberRule" class="control wide" maxlength="255" :placeholder="t('Например, 70%,80%,!7001')">
        </label>
        <div v-for="[title, a, b] in pairs.filter(row => !masked || row[1] === 'ipARule')" :key="a" class="line">
          <span>{{ title }}</span>
          <input v-for="key in [a, b]" :key="key" v-model.trim="draft[key]" class="control" :name="key"
                 :aria-label="t(searchLabels[key])" maxlength="255">
        </div>
        <label v-if="!masked" class="line">{{ t('Имя A') }}<input v-model.trim="draft.nameRule" class="control wide" name="nameRule" maxlength="255"></label>
        <div class="heading">{{ t(masked ? 'Последний ответ SIP' : 'Последний ответ и SIP-заголовки') }}</div>
        <label class="line">{{ t('Код SIP') }}
          <input v-model.trim="draft.codeRule" class="control wide" name="codeRule" placeholder="4%,5%,!487" maxlength="255">
        </label>
        <label v-if="!masked" class="line">Call-ID
          <input v-model.trim="draft.callIdRule" class="control wide" name="callIdRule" maxlength="255" :placeholder="t('С учётом регистра')">
        </label>
        <label v-if="!masked" class="line custom-field">X-VoipMonitor-Custom1
          <input v-model.trim="draft.customRule" class="control wide" name="customRule" maxlength="255">
        </label>
        <div class="note guide">
          <p>{{ t('Совпадение со всей строкой.') }} <b>%</b> {{ t('заменяет любое число символов.') }} <b>001,002</b> {{ t('ищет одно из значений.') }} <b>!001</b> {{ t('исключает его. До 12 значений в поле.') }}</p>
          <p><b>R(^500[0-9]{4}$)</b> {{ t('ищет семь цифр с началом 500. Без групп и альтернатив. Знаки +, * и # вне R() ищутся буквально.') }}</p>
        </div>
      </section>
      <section v-show="tab === 2">
        <template v-if="canReadHeaders">
          <div class="heading">{{ t('Заголовки CDR') }}</div>
          <div class="line header-rule">
            <span>{{ t('Заголовок SIP') }}</span>
            <select class="control" :aria-label="t('Заголовок SIP')" name="headerName" :value="selectedHeader.name"
              @change="selectHeader(($event.target as HTMLSelectElement).value)">
              <option value="">{{ t(loadingHeaders ? 'Загрузка…' : 'Без фильтра') }}</option>
              <option v-if="selectedHeader.name && !headers.includes(selectedHeader.name)" :value="selectedHeader.name" disabled>{{ selectedHeader.name }}</option>
              <option v-for="name in headers" :key="name" :value="name">{{ headerLabel(name) }}</option>
            </select>
            <input v-model="pattern" name="headerRule" :disabled="!selectedHeader.name" maxlength="255" class="control"
              :aria-label="t('Значение или маска')" :placeholder="t('Значение или маска')">
          </div>
          <p v-if="headerFailure" class="note failed" role="alert">{{ t('Не удалось загрузить заголовки CDR.') }}</p>
          <p v-else-if="!loadingHeaders && !headers.length" class="note">{{ t('Нет доступных заголовков CDR.') }}</p>
          <p v-else class="note">{{ t('Знак % означает любое сохранённое значение. Для Call-ID важен регистр.') }}</p>
        </template>
        <div class="heading">{{ t('История SIP') }}</div>
        <label class="line">{{ t('Метод SIP') }}
          <select v-model="draft.method" class="control wide" name="method">
            <option :value="undefined">{{ t('Любой') }}</option>
            <option v-for="method in sipMethods" :key="method" :value="method">{{ method }}</option>
          </select>
        </label>
        <label v-if="!masked" class="line">{{ t('Ответ SIP') }}
          <input v-model.trim="draft.responseRule" class="control wide" name="responseRule" maxlength="255" placeholder="183%,%Busy%,!486%">
        </label>
        <p v-if="!masked" class="note">{{ t('Поиск по полному тексту любого ответа, включая промежуточные. Поддерживаются маски, списки и R().') }}</p>
        <div class="line heading"><span>{{ t('События') }}</span><span>{{ t('От') }}</span><span>{{ t('До включительно') }}</span></div>
        <div v-for="[title, low, high] in events.filter(row => row[1] !== 'dtmfMin' || can('dtmf'))" :key="low" class="line">
          <span>{{ title }}</span>
          <input v-for="key in [low, high]" :key="key" v-model.trim="draft[key]" class="control" :name="key"
                 :aria-label="t(searchLabels[key])" inputmode="numeric" maxlength="5">
        </div>
        <p class="note">{{ t('Без границ выбранный метод должен встретиться хотя бы раз. Для повторов INVITE берётся максимум, записанный сенсором.') }}</p>
        <template v-if="can('dtmf') && !chart">
        <div class="heading">{{ t('Последовательность DTMF') }}</div>
        <label class="line">{{ t('Нажатия') }}
          <input v-model.trim="draft.dtmfSequence" class="control wide" name="dtmfSequence" maxlength="32" type="password"
                 autocomplete="new-password" :placeholder="t('0–9, A–D, * и #')">
        </label>
        <p class="note">{{ t('Ищем подряд идущие нажатия. Считаем только сохранённые события. Ноль в старых звонках может означать, что сбор был выключен.') }}</p>
        </template>
      </section>
      <section v-show="tab === 3">
        <RtpFilters v-model="draft" />
      </section>
    </form>
    <template #footer>
      <div class="footer">
        <label v-if="auditMode === 1" class="audit-note">
          {{ t('Причина поиска (необязательно)') }}
          <textarea v-model="reason" class="control" rows="2" maxlength="512" autocomplete="off" :disabled="saving" @input="problem = ''" />
        </label>
        <p v-if="problem" role="alert" class="failed">{{ problem }}</p>
        <div class="actions" :inert="saving">
          <button class="action" @click="clear">{{ t('Очистить') }}</button>
          <button class="action" @click="emit('close')">{{ t('Отмена') }}</button>
          <button class="action primary" form="advanced-search">{{ t('Применить') }}</button>
        </div>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.drill { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 4px 8px; overflow-wrap: anywhere }
.tabs { display: flex; position: sticky; top: 0; z-index: 1; background: white; border-bottom: 1px solid var(--ui-line) }
.tabs button { padding: 7px 12px; border-bottom: 2px solid transparent; font-weight: 600 }
.tabs button[aria-pressed=true] { border-color: #215cd9; color: #1551ac; background: #f2f7ff }
.tabs button:hover { color: #215cd9 }
.tabs button:focus-visible { outline-offset: -3px }
.tabs small { margin-left: 4px; color: #1551ac; font-size: 11px }
.guide p { margin-top: 5px }
.custom-field { overflow-wrap: anywhere }
h2, .actions, .inline-field { display: flex; align-items: center; gap: 6px }
.line { display: grid; grid-template-columns: 102px repeat(2, minmax(0, 1fr)); gap: 8px; align-items: center; padding: 3px 10px }
form, form label { font-size: 12px; color: var(--ui-label); font-weight: 500 }
.inline-field { white-space: nowrap; min-width: 0 }
form .control { min-width: 0; width: 100%; font-weight: 400; color: #17243b; padding-inline: 6px }
.wide { grid-column: span 2 }
.heading { padding: 5px 10px; background: var(--ui-heading); border-block: 1px solid var(--ui-line); font-weight: 600; margin-block: 4px }
.heading:first-child { margin-top: 0; border-top: 0 }
.footer { width: 100%; padding: 7px 10px; background: var(--ui-toolbar); border-top: 1px solid var(--ui-line) }
.audit-note { display: grid; gap: 3px; margin-bottom: 6px; font-size: 12px; color: var(--ui-label) }
.audit-note textarea { height: auto; min-width: 0; resize: vertical; padding: 4px 6px }
.footer p { margin-bottom: 6px; font-size: 12px }
.actions button:first-child { margin-right: auto }
.note { padding: 5px 10px 8px; font-weight: 400; color: var(--ui-muted) }
@media (max-width: 510px) {
  .tabs button { padding: 7px 4px; flex: auto; font-size: 11px }
  .tabs small { font-size: 10px; margin-left: 2px }
  .tabs { flex-wrap: wrap }
  .line { grid-template-columns: 80px repeat(2, minmax(0, 1fr)); gap: 5px; padding-inline: 6px }
  .line:has(.inline-field) > input { grid-column: span 2 }
  .header-rule select, .header-rule input { grid-column: 2 / -1 }
  .inline-field { display: grid; grid-template-columns: 80px minmax(0, 1fr); grid-column: 1 / -1; gap: 5px }
  form .control { height: 33px }
  form, form label { font-size: 11.5px }
}
</style>
