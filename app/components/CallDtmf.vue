<script setup lang="ts">

import { Eye, EyeOff } from '@lucide/vue'

const { can } = useAccess()
const { t, locale } = useUiLanguage()
const props = defineProps<{ id: string, date: string }>()
const { data, status, execute, clear } = useFetch(`/api/calls/${props.id}/dtmf`, {
  query: { date: props.date }, retry: 0,
})
// Keep revealed events out of Nuxt's shared fetch cache.
const revealed = shallowRef<{ offset: number | null, digit: string | null }[]>()
const events = computed(() => revealed.value ?? data.value?.offsets.map(offset => ({ offset, digit: null })) ?? [])
const pending = shallowRef<AbortController>()
const failed = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined

function hide() {
  pending.value?.abort()
  pending.value = undefined
  clearTimeout(timer)
  revealed.value = undefined
  failed.value = false
}
async function toggle() {
  if (pending.value || revealed.value) return hide()
  if (!can('dtmfDigits') || document.hidden) return
  const controller = new AbortController()
  pending.value = controller
  failed.value = false
  try {
    const result = await $fetch(`/api/calls/${props.id}/dtmf-digits`, {
      method: 'POST', query: { date: props.date }, body: {}, signal: controller.signal, retry: 0,
    })
    if (controller.signal.aborted || document.hidden || !can('dtmfDigits')) return
    revealed.value = result.events
    timer = setTimeout(hide, 30000)
  } catch {
    if (!controller.signal.aborted) failed.value = true
  } finally {
    if (pending.value === controller) pending.value = undefined
  }
}
function onVisibility() {
  if (document.hidden) hide()
}
watch(() => can('dtmfDigits'), hide)
onMounted(() => document.addEventListener('visibilitychange', onVisibility))
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  hide()
  clear()
})
const seconds = computed(() => new Intl.NumberFormat(locale.value, { minimumFractionDigits: 3, maximumFractionDigits: 3 }))
</script>

<template>
  <section class="dtmf" :aria-label="t('События DTMF')">
    <strong>DTMF<span v-if="data"> · {{ events.length }}</span></strong>
    <div v-if="status === 'error'" role="alert">
      {{ t('Не удалось загрузить DTMF.') }} <button class="action" @click="execute()">{{ t('Повторить') }}</button>
    </div>
    <span v-else-if="!data" role="status">{{ t('Загрузка событий…') }}</span>
    <span v-else-if="!data.offsets.length">{{ t('Нет сохранённых событий') }}</span>
    <div v-else>
      <div class="toolbar">
        <span>{{ t(revealed ? 'Цифра и секунды от начала вызова' : 'Секунды от начала вызова · цифры скрыты') }}</span>
        <button v-if="can('dtmfDigits')" type="button" class="action" @click="toggle">
          <EyeOff v-if="revealed || pending" :size="14" /><Eye v-else :size="14" />
          {{ t(pending ? 'Отменить запрос' : revealed ? 'Скрыть цифры' : 'Показать цифры') }}
        </button>
      </div>
      <span v-if="pending" role="status">{{ t('Загрузка…') }}</span>
      <span v-else-if="failed" role="alert">{{ t('Не удалось показать цифры DTMF.') }}</span>
      <span v-else-if="revealed && !events.length" role="status">{{ t('Нет сохранённых событий') }}</span>
      <ol :aria-label="t(revealed ? 'Цифра и секунды от начала вызова' : 'Время нажатий в секундах')" tabindex="0">
        <li v-for="({ offset, digit }, index) in events" :key="index">
          <b v-if="revealed">{{ digit ?? '—' }}</b>
          {{ offset == null ? '—' : seconds.format(offset) }}
        </li>
      </ol>
      <small v-if="can('dtmfDigits')">{{ t('Просмотр попадёт в аудит. Цифры скроются через 30 с.') }}</small>
    </div>
  </section>
</template>

<style scoped>
.dtmf { display: grid; grid-template-columns: 23% minmax(0, 1fr); font-size: 12px; border-bottom: 1px solid var(--ui-line) }
.dtmf > * { padding: 5px 10px; overflow-wrap: anywhere }
strong { font-weight: 600; background: var(--ui-toolbar); border-right: 1px solid var(--ui-line) }
span { color: var(--ui-muted) }
strong span { color: #1551ac }
ol { display: flex; flex-wrap: wrap; list-style: none; gap: 2px 10px; margin-top: 3px; padding: 0; max-height: 84px; overflow: auto }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px }
.toolbar .action { min-height: 24px; padding: 2px 6px }
li { display: inline-flex; gap: 4px; align-items: center; font-weight: 500; white-space: nowrap }
li b { text-align: center; min-width: 18px; color: #1551ac; background: var(--ui-heading); line-height: 18px }
small { display: block; color: var(--ui-muted); font-size: 11px; margin-top: 3px }
[role=alert] { color: #bb3447 }
@container call-window (max-width: 500px) { .dtmf > * { padding-inline: 6px } }
</style>
