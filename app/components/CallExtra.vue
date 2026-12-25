<script setup lang="ts">
const { t, locale } = useUiLanguage()
const { identity } = useAccess()
const props = defineProps<{ id: string, date: string }>()
const { data, status, execute, clear } = useFetch(`/api/calls/${props.id}/extra`, {
  query: { date: props.date }, immediate: false, retry: 0,
})
onBeforeUnmount(() => clear())
// A queued toggle may arrive after closing the dialog. The template ref is then null.
const panel = ref<HTMLDetailsElement>()
function toggle() {
  if (panel.value?.open && status.value === 'idle') void execute()
}

function ttl(value: NonNullable<typeof data.value>['ttl']) {
  if (!value) return '—'
  return [value.min, value.average, value.max].map(n => n?.toLocaleString(locale.value) ?? '—').join(' / ')
}
const media = computed(() => data.value && [data.value.a, data.value.b].some(s => s.ttl || s.reordered != null))
</script>

<template>
  <details ref="panel" class="extra" @toggle="toggle">
    <summary>{{ t('Дополнительные поля CDR') }}</summary>
    <p v-if="status === 'error'" role="alert">
      {{ t('Не удалось загрузить дополнительные поля.') }} <button class="action" @click="execute()">{{ t('Повторить') }}</button>
    </p>
    <p v-else-if="!data" role="status">{{ t('Загрузка полей…') }}</p>
    <template v-else>
      <dl class="metrics">
        <div><dt>TTL · {{ t('мин. / ср. / макс.') }}</dt><dd>{{ ttl(data.ttl) }}</dd></div>
        <div><dt>{{ t('Повторы INVITE, макс.') }}</dt><dd>{{ data.inviteRetries ?? '—' }}</dd></div>
        <div><dt>VLAN</dt><dd>{{ data.vlan ?? '—' }}</dd></div>
        <div><dt>{{ t('Флаг SIGHUP') }}</dt><dd :class="{ failed: data.sighup }">{{ data.sighup ?? '—' }}</dd></div>
      </dl>
      <table v-if="media" :aria-label="t('Статистика RTP по сторонам')">
        <thead><tr><th>RTP</th><th>{{ t('Откуда · A') }}</th><th>{{ t('Куда · B') }}</th></tr></thead>
        <tbody>
          <tr><th scope="row">TTL · {{ t('мин. / ср. / макс.') }}</th><td>{{ ttl(data.a.ttl) }}</td><td>{{ ttl(data.b.ttl) }}</td></tr>
          <tr><th scope="row">{{ t('Пакеты вне порядка') }}</th><td>{{ data.a.reordered ?? '—' }}</td><td>{{ data.b.reordered ?? '—' }}</td></tr>
        </tbody>
      </table>
      <dl class="fields">
        <div v-if="data.proxies.length">
          <dt>{{ t('IP прокси') }}</dt>
          <dd class="hosts">
            <template v-for="address in data.proxies" :key="address">
              <span v-if="identity?.numberMask">{{ address }}</span>
              <HostAddress v-else :address="address" />
            </template>
          </dd>
        </div>
        <template v-if="!identity?.numberMask">
          <div v-for="header in data.headers" :key="header.name">
            <dt>{{ header.name }}<small v-if="header.active === false">{{ t('Сбор отключён') }}</small></dt>
            <dd>{{ header.value }}</dd>
          </div>
        </template>
      </dl>
    </template>
  </details>
</template>

<style scoped>
.extra { border-bottom: 1px solid var(--ui-line); font-size: 12px; overflow-wrap: anywhere }
summary { cursor: pointer; color: #1551ac; padding: 5px 10px; font-weight: 600 }
summary:hover { background: var(--ui-toolbar) }
summary:focus-visible { outline: 2px solid #75a8ff; outline-offset: -2px }
p, .metrics { padding: 5px 10px }
.metrics { display: grid; grid-template-columns: 1.4fr 1.35fr .7fr 1fr; gap: 5px }
dt, p, tbody th { color: var(--ui-muted) }
.metrics dd { font-weight: 600 }
table { table-layout: fixed; font-size: inherit; white-space: normal }
th, td, .fields dt, .fields dd { font-size: inherit; border: 0; border-top: 1px solid var(--ui-line); padding: 3px 10px }
th { background: var(--ui-heading); color: var(--ui-label) }
th:first-child { width: 30% }
tbody th, .fields dt { font-weight: 500; background: var(--ui-toolbar); border-right: 1px solid var(--ui-line) }
.fields div { display: grid; grid-template-columns: 30% minmax(0, 1fr) }
.hosts { display: flex; flex-wrap: wrap; gap: 2px 12px }
.fields dd:not(.hosts) { user-select: all }
.fields small { display: block; font-size: 11px }
@container call-window (max-width: 520px) {
  summary { padding-block: 8px }
  .metrics { grid-template-columns: 1fr 1fr }
  th, td, .fields dt, .fields dd, .metrics { padding-inline: 6px }
}
</style>
