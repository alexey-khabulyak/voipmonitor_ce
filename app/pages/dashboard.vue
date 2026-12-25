<script setup lang="ts">
import { Lock, LockOpen, ArrowDown, ArrowUp, Check, ChevronsLeftRight, ChevronsRightLeft, GripVertical, Plus, RefreshCw, Settings2, X } from '@lucide/vue'
import { placePanel, dashboardKey, dashboardRange, defaultDashboard, moveWidget, readDashboard, widgets, widgetNames, type Widget, type Dashboard } from '#shared/dashboard'
import { periodHours } from '#shared/cdrTemplates'
import { defaultQuery, viewFragment } from '#shared/cdrLinks'

import { panelCsv, type PanelRows } from '~/lib/panel-csv'
const { t, locale } = useUiLanguage()
const panels = shallowReactive(new Map<Widget, { csv: PanelRows }>())
function panelRef(id: Widget, el: unknown) {
  if (el) panels.set(id, el as { csv: PanelRows })
  else panels.delete(id)
}
const { zone, zoneLabel, formatTime } = useTimeZone()
useHead(() => ({ title: t('Панель мониторинга') + ' · VoIPmonitor' }))
provideIpAliases()
const { identity, can } = useAccess()
const accountKey = dashboardKey + '.' + (identity.value?.id ?? '')
const storageError = ref(false)
const layout = reactive(defaultDashboard())
try { Object.assign(layout, readDashboard(localStorage.getItem(accountKey) ?? localStorage.getItem(dashboardKey))) }
catch { storageError.value = true }
watch(layout, () => {
  try {
    localStorage.setItem(accountKey, JSON.stringify(layout))
    storageError.value = false
  } catch { storageError.value = true }
})

const filters = reactive<{ hours: number }>({ hours: 'hours' in layout.period ? layout.period.hours : 0 })
const { from, to, selectedPeriod, periodError } = useJournalPeriod(filters, zone)
if ('from' in layout.period) {
  from.value = wallTime(Date.parse(layout.period.from), zone.value)
  to.value = wallTime(Date.parse(layout.period.to), zone.value)
}
const { report, busy, updated, error, load } = useDashboardReport(layout, toRef(filters, 'hours'))
// The layout is saved to this browser at once. A configured chart, grid
// columns, positions and locks cannot be brought back after a reset.
function resetLayout() {
  if (confirm(t('Вернуть исходную раскладку? Настройки и расположение виджетов будут потеряны.')))
    layout.items = defaultDashboard().items
}
function apply() {
  const period = selectedPeriod()
  if (!period) return
  if (period.hours != null) layout.period = { hours: periodHours.parse(period.hours) }
  else {
    if (!dashboardRange.safeParse(period).success) {
      periodError.value = 'Выберите интервал до 31 дня.'
      return
    }
    layout.period = period
  }
  load()
}
const journal = computed(() => report.value && '/calls' + viewFragment({
  ...defaultQuery, hours: undefined, ...report.value.range,
}, []))

const hideMenu = ref(false)
const editing = ref(false)
const dragged = ref<Widget>()
const target = ref<Widget>()
const available = computed(() => widgets.filter(id => (id !== 'register' || can('registrations')) && (id !== 'chart' || can('charts')) && !layout.items.some(item => item.id === id)))
const choice = ref<Widget>()
const pick = computed({
  get: () => choice.value && available.value.includes(choice.value) ? choice.value : available.value[0],
  set: (id: Widget | undefined) => { choice.value = id },
})
const addButton = ref<HTMLButtonElement>()
const board = ref<HTMLElement>()
function focusWidget(id: Widget) {
  nextTick(() => board.value?.querySelector<HTMLElement>('[data-widget="' + id + '"]')?.focus())
}
function add() {
  const id = pick.value
  if (!id) return
  layout.items.push({ id, wide: false })
  focusWidget(id)
}
function remove(index: number) {
  layout.items.splice(index, 1)
  const next = layout.items[index] ?? layout.items.at(-1)
  if (next) focusWidget(next.id)
  else nextTick(() => addButton.value?.focus())
}
function move(id: Widget, index: number) {
  if (!editing.value) return
  moveWidget(layout.items, id, index)
  focusWidget(id)
}
function startDrag(event: DragEvent, id: Widget) {
  if (!editing.value || !event.dataTransfer) return
  dragged.value = id
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', id)
}
function stopDrag() {
  dragged.value = target.value = undefined
}
type Panel = Dashboard['items'][number]
const positioned = computed(() => layout.items.some(item => item.box))
function panelStyle(item: Panel) {
  const box = item.box
  return box ? { gridColumn: box.column + ' / span ' + box.width, gridRow: box.row + ' / span ' + box.height } : undefined
}
function origin(el: HTMLElement) {
  const parent = el.parentElement!
  const step = (parent.clientWidth - 7) / 12
  return { column: 1 + Math.round((el.offsetLeft - 7) / step), row: 1 + Math.round((el.offsetTop - 7) / 39),
    width: Math.round((el.offsetWidth + 7) / step), height: Math.max(4, Math.ceil((el.offsetHeight + 7) / 39)) }
}
function resize(event: PointerEvent, item: Panel) {
  const handle = event.currentTarget as HTMLElement
  const article = handle.closest('article')!
  const base = item.box ?? origin(article)
  const unit = (article.parentElement!.clientWidth - 7) / 12
  handle.setPointerCapture(event.pointerId)
  handle.onpointermove = e => {
    const width = Math.min(13 - base.column, Math.max(3, base.width + Math.round((e.clientX - event.clientX) / unit)))
    const height = Math.min(40, Math.max(4, base.height + Math.round((e.clientY - event.clientY) / 39)))
    placePanel(layout.items, item, { ...base, width, height })
  }
  handle.onlostpointercapture = () => { handle.onpointermove = null }
}
function dropAt(event: DragEvent) {
  const item = layout.items.find(i => i.id === dragged.value)
  const el = event.currentTarget as HTMLElement
  if (item && el.clientWidth > 830) {
    const rect = el.getBoundingClientRect()
    const base = item.box ?? origin(el.querySelector<HTMLElement>('[data-widget="' + item.id + '"]')!)
    placePanel(layout.items, item, { ...base,
      column: Math.min(13 - base.width, Math.max(1, Math.floor((event.clientX - rect.left) / (rect.width / 12)) + 1)),
      row: Math.max(1, Math.floor((event.clientY - rect.top) / 39) + 1) })
  }
  stopDrag()
}
function drop(index: number) {
  if (dragged.value) move(dragged.value, index)
  stopDrag()
}
</script>

<template>
  <section class="compact-ui vm-list dashboard" :class="{ expanded: hideMenu }">
    <header class="vm-bar">
      <h1>{{ t('Панель мониторинга') }}</h1>
      <CdrJournalLink v-if="report" class="range" :href="journal" arrow :link-title="t('Открыть CDR в новой вкладке')">
        {{ formatTime(Date.parse(report.range.from), true) }} – {{ formatTime(Date.parse(report.range.to), true) }} {{ zoneLabel }}
      </CdrJournalLink>
      <button class="action menu-mode" :aria-pressed="hideMenu" @click="hideMenu = !hideMenu">
        {{ hideMenu ? t('Показать меню') : t('Скрыть меню') }}
      </button>
      <button class="action edit" :class="{ primary: editing }" :aria-pressed="editing" @click="editing = !editing; stopDrag()">
        <Check v-if="editing" :size="14" /><Settings2 v-else :size="14" />
        {{ editing ? t('Готово') : t('Настроить') }}
      </button>
    </header>
    <form class="vm-bar" @submit.prevent="apply" @input="periodError = ''">
      <select v-model="filters.hours" class="control period" :aria-label="t('Период')" @change="filters.hours && apply()">
        <option :value="1">{{ t('Последний час') }}</option><option :value="24">{{ t('За 24 часа') }}</option>
        <option :value="168">{{ t('За 7 дней') }}</option><option :value="720">{{ t('За 30 дней') }}</option>
        <option :value="0">{{ t('Интервал…') }}</option>
      </select>
      <template v-if="!filters.hours">
        <label>{{ t('С') }} <input v-model="from" required class="control" type="datetime-local" step="1"></label>
        <label>{{ t('До') }} <input v-model="to" required class="control" type="datetime-local" step="1"></label>
        {{ zoneLabel }} {{ t('· конец не включён') }}
      </template>
      <button class="action primary" :disabled="busy"><RefreshCw :size="13" />{{ filters.hours ? t('Обновить') : t('Применить') }}</button>
      <label v-if="filters.hours">{{ t('Автообновление') }}
        <select v-model="layout.refresh" class="control refresh">
          <option :value="0">{{ t('Выкл.') }}</option><option :value="60">1 {{ t('мин') }}</option><option :value="300">5 {{ t('мин') }}</option>
        </select>
      </label>
      <span class="status" role="status" v-if="busy">{{ t('Загрузка…') }}</span>
      <span class="status" v-else-if="updated">{{ t('Обновлено в') }} {{ formatTime(updated) }} {{ zoneLabel }}</span>
    </form>
    <div v-if="editing" class="vm-bar tools">
      <template v-if="available.length">
        <select v-model="pick" class="control" :aria-label="t('Виджет')">
          <option v-for="id in available" :key="id" :value="id">{{ t(widgetNames[id]) }}</option>
        </select>
        <button ref="addButton" class="action" @click="add"><Plus :size="14" />{{ t('Добавить виджет') }}</button>
      </template>
      <span>{{ t('Перетащите заголовок или используйте стрелки. Изменения сохраняются в этом браузере.') }}</span>
      <button class="action restore" @click="resetLayout">{{ t('Исходная раскладка') }}</button>
    </div>
    <p v-if="storageError" class="vm-bar failed" role="alert">{{ t('Браузер не позволяет сохранить настройки панели.') }}</p>
    <p v-if="periodError || error" class="vm-bar failed" role="alert">
      {{ t(periodError || error) }} {{ error && report ? t('Показаны данные последнего успешного обновления.') : '' }}
    </p>
    <div ref="board" class="vm-scroll" :aria-busy="busy">
      <div v-if="!layout.items.length" class="vm-empty">
        <p>{{ t('Нет виджетов') }}</p>
        <button v-if="!editing" class="action" @click="editing = true">{{ t('Добавить виджет') }}</button>
      </div>
      <div v-else class="grid-board" :class="{ editing, positioned }" @dragover.prevent @drop.prevent="dropAt">
        <article v-for="(item, index) of layout.items" :key="item.id" :data-widget="item.id"
          :style="panelStyle(item)" :class="{ wide: item.wide, moving: dragged === item.id, target: target === item.id }"
          :tabindex="editing ? 0 : -1" :aria-label="t(widgetNames[item.id]) + ' · ' + (index + 1) + ' / ' + layout.items.length"
          @keydown.up.self.prevent="move(item.id, index - 1)" @keydown.down.self.prevent="move(item.id, index + 1)"
          @dragover.prevent="dragged && (target = item.id)" @drop.prevent.stop="drop(index)">
          <header :draggable="editing && !item.locked" @dragstart="startDrag($event, item.id)" @dragend="stopDrag">
            <GripVertical v-if="editing" :size="14" />
            <h2>{{ t(widgetNames[item.id]) }}</h2>
            <div v-if="editing" class="actions">
              <button :aria-pressed="!!item.locked" :title="t('Закрепить виджет')" :aria-label="t('Закрепить виджет')" @click="item.locked = !item.locked">
                <Lock v-if="item.locked" /><LockOpen v-else />
              </button>
              <template v-if="!item.locked">
              <button :disabled="!index" :title="t('Переместить раньше')" :aria-label="t('Переместить раньше')" @click="move(item.id, index - 1)"><ArrowUp /></button>
              <button :disabled="index === layout.items.length - 1" :title="t('Переместить позже')" :aria-label="t('Переместить позже')" @click="move(item.id, index + 1)"><ArrowDown /></button>
              <button :title="item.wide ? t('Обычная ширина') : t('Во всю ширину')" :aria-label="item.wide ? t('Обычная ширина') : t('Во всю ширину')" @click="item.box = undefined; item.wide = !item.wide">
                <ChevronsRightLeft v-if="item.wide" /><ChevronsLeftRight v-else />
              </button>
              <button :title="t('Убрать виджет')" :aria-label="t('Убрать виджет')" @click="remove(index)"><X /></button>
              </template>
            </div>
          </header>
          <DashboardRegisters :ref="el => panelRef(item.id, el)" v-if="item.id === 'register' && report && can('registrations')" v-model="item.states" :range="report.range"
                              :editing="editing" :updated="updated" />
          <DashboardGrid :ref="el => panelRef(item.id, el)" v-else-if="item.id === 'grid' && report" v-model="item.grid" :range="report.range"
                         :editing="editing" :updated="updated" />
          <PanelChart :ref="el => panelRef(item.id, el)" v-else-if="item.id === 'chart' && report && can('charts')" v-model="item.series" :range="report.range"
                      :editing="editing" :updated="updated" />
          <DashboardWidget :ref="el => panelRef(item.id, el)" v-else-if="report && item.id !== 'chart' && item.id !== 'register'" v-model:metric="layout.metric" :id="item.id" :data="report" />
          <div v-else class="vm-empty">{{ busy ? t('Загрузка…') : t('Нет данных') }}</div>
          <span v-if="editing && !item.locked" class="resize" :title="t('Изменить размер виджета')" @pointerdown.prevent="resize($event, item)" />
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped>
.dashboard { overflow: auto; container-name: board }
@media (min-width: 861px) {
  :global(.workspace:has(.dashboard.expanded) > :is(.sidebar, .splitter, .folded-menu)) { display: none }
  :global(.workspace:has(.dashboard.expanded) > .page-area) { grid-column: 1 / -1 }
}
@media (max-width: 860px) { .menu-mode { display: none } }
.dashboard .vm-scroll { min-height: 150px; background: #f2f5f8 }
.dashboard .control { width: auto }
.dashboard label, article header, .actions { display: flex; align-items: center; gap: 5px; font-size: 12px }
.dashboard .failed { color: #b82f43 }
.range { overflow-wrap: anywhere }
a.range { color: #155ba8 }
a.range:hover { text-decoration: underline }
.edit, .status, .restore { margin-left: auto }
.grid-board { position: relative; display: grid; gap: 7px; padding: 7px; grid-template-columns: repeat(2, minmax(0, 1fr)); align-content: start }
article { position: relative; min-width: 0; background: white; border: 1px solid #cbd6e2; display: flex; flex-direction: column; container-type: inline-size }
article.wide { grid-column: 1 / -1 }
article header { flex-wrap: wrap; background: var(--ui-heading); padding: 2px 8px; min-height: 29px; border-bottom: 1px solid var(--ui-line); color: var(--ui-label) }
h2 { font-size: 13px; font-weight: 650; color: #223b59 }
.grid-board.editing { padding-bottom: 160px }
.editing header { cursor: grab; user-select: none }
.moving { opacity: .6 }
.target, .editing article:focus-visible { outline: 2px solid #3882cd; outline-offset: -1px }
.csv { margin-left: auto; font-size: 11px; color: #155ba8; padding: 3px 6px }
.csv:hover { text-decoration: underline }
.actions { margin-left: auto; flex-wrap: wrap; gap: 2px }
.actions button { display: grid; place-items: center; width: 25px; height: 24px; border-radius: 3px }
.actions svg { width: 15px; height: 15px }
.actions button:hover:not(:disabled) { background: #d4e5f7 }
@container board (min-width: 1500px) { .grid-board { grid-template-columns: repeat(3, minmax(0, 1fr)) } }
.resize { position: absolute; right: 0; bottom: 0; width: 15px; height: 15px; cursor: nwse-resize; touch-action: none;
  background: repeating-linear-gradient(135deg, transparent 0 3px,#6890b7 3px 4px); clip-path: polygon(100% 0,100% 100%,0 100%) }
@container board (min-width: 841px) {
  .grid-board.positioned { grid-template-columns: repeat(12,minmax(0,1fr)); grid-auto-rows: 32px; min-height: 100% }
  .positioned article { grid-column: span 6; grid-row: span 7; overflow: auto }
  .positioned article.wide { grid-column: span 12 }
}
@container board (max-width: 840px) {
  .grid-board article { grid-area: auto !important }
  .resize { display: none }
  .grid-board { grid-template-columns: minmax(0, 1fr); gap: 5px; padding: 4px }
  .range { order: 1; flex-basis: 100% }
  .actions button { height: 31px; width: 29px }
}
</style>
