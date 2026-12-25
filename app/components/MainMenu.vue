<script setup lang="ts">
import { ClipboardList, Users, Bell, FileChartColumn, Network, LayoutDashboard, ChartNoAxesColumn, ChartLine, MessagesSquare, Radio, FileDigit, PhoneCall, Ticket, ListChecks, ListFilter, Wrench, ChevronRight, BookOpen } from '@lucide/vue'

const { t } = useUiLanguage()
defineEmits<{ navigate: [] }>()
const route = useRoute()
const { identity, can, visit } = useAccess()
const ss7=ref(false)
onMounted(async()=>{
  if (visit('/ss7')) ss7.value=await $fetch('/api/ss7',{query:{check:1},retry:0}).then(r=>r.enabled).catch(()=>false)
})
const branches = [
  {
    key: 'registrations', label: 'SIP-регистрации', icon: ListChecks,
    children: [
      { label: 'Активные', to: '/registrations', view: 'active' },
      { label: 'Ошибки', to: '/registrations?view=failed', view: 'failed' },
      { label: 'История', to: '/registrations?view=history', view: 'history' }
    ]
  },
  {
    key: 'aliases', label: 'Инструменты', icon: BookOpen,
    children: [{ label: 'Алиасы IP', to: '/aliases', view: null },
      { label: 'Поиск GeoIP', to: '/geoip', view: null },
      { label: 'Импорт PCAP', to: '/pcap-import', view: null },
      { label: 'Одновременные звонки', to: '/concurrent', view: null },
      { label: 'Диагностика', to: '/diagnostics', view: null },
      { label: 'Телефонные префиксы', to: '/prefixes', view: null },
      { label: 'Справочники', to: '/directories', view: null }]
  },
  {
    key: 'sensors', label: 'Настройки', icon: Wrench,
    children: [
      { label: 'Сенсоры', to: '/sensors', view: null },
      { label: 'Биллинг', to: '/billing', view: null },
      { label: 'Планировщик', to: '/scheduler', view: null },
      { label: 'Хранилище WebUI', to: '/storage', view: null },
      { label: 'Правила захвата', to: '/capture', view: null },
      { label: 'Заголовки CDR', to: '/cdr-headers', view: null }]
  }
] as const
const expanded = reactive({ registrations: true, aliases: true, sensors: true })
const current = computed(() => route.path.replace(/\/$/, ''))
const activeView = computed(() => route.query.view === 'failed' || route.query.view === 'history'
  ? route.query.view : 'active')

watch(() => route.fullPath, () => {
  for (const { key, children } of branches) {
    if (children.some(child => child.to.split('?')[0] === current.value)) expanded[key] = true
  }
})
</script>

<template>
  <nav class="menu-tree" :aria-label="t('Разделы')">
    <NuxtLink v-if="visit('/calls')" to="/calls" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <FileDigit class="file-icon" />{{ t('Звонки (CDR)') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/summary')" to="/summary" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <ChartNoAxesColumn class="file-icon" />{{ t('Сводка CDR') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/charts')" to="/charts" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <ChartLine class="file-icon" />{{ t('Графики и RTP') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/dashboard')" to="/dashboard" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <LayoutDashboard class="file-icon" />{{ t('Панель мониторинга') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/network')" to="/network" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <Network class="file-icon" />{{ t('Карта сети') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/reports')" to="/reports" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <FileChartColumn class="file-icon" />{{ t('Отчёты') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/alerts')" to="/alerts" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <Bell class="file-icon" />{{ t('Оповещения') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/live')" to="/live" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <PhoneCall class="register-icon" />{{ t('Активные звонки') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/sniffer')" to="/sniffer" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <Radio class="register-icon" />{{ t('Захват SIP') }}
    </NuxtLink>
    <NuxtLink v-if="visit('/messages')" to="/messages" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <MessagesSquare class="register-icon" />{{ t('Сообщения SIP') }}
    </NuxtLink>
    <NuxtLink v-if="ss7 && visit('/ss7')" to="/ss7" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <Network class="register-icon" />SS7 / ISUP
    </NuxtLink>
    <NuxtLink v-if="visit('/tickets')" to="/tickets" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <Ticket class="file-icon" />{{ t('Обращения') }}
    </NuxtLink>
    <div v-for="group in branches.filter(g => g.children.some(c => visit(c.to.split('?')[0]!)))" :key="group.key">
      <button type="button" class="tree-row branch" :aria-expanded="expanded[group.key]"
              :aria-controls="'group-' + group.key"
              :class="{ 'nav-selected': !expanded[group.key] && group.children.some(c => current === c.to.split('?')[0]) }"
              @click="expanded[group.key] = !expanded[group.key]">
        <ChevronRight class="branch-marker" />
        <component :is="group.icon" :class="group.key === 'sensors' ? 'settings-icon' : 'register-icon'" />
        {{ t(group.label) }}
      </button>
      <div v-show="expanded[group.key]" :id="'group-' + group.key" class="branch-items">
        <NuxtLink v-for="child in group.children.filter(c => visit(c.to.split('?')[0]!))" :key="child.to" v-slot="{ href, navigate }" custom :to="child.to">
          <a :href="href ?? child.to" class="tree-row leaf"
             :aria-current="current === child.to.split('?')[0] && (!child.view || child.view === activeView) ? 'page' : undefined"
             @click="navigate($event); $emit('navigate')">
            <ListFilter class="item-icon" />{{ t(child.label) }}
          </a>
        </NuxtLink>
      </div>
    </div>
    <NuxtLink to="/access" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <Users class="settings-icon" />{{ t(identity?.pending || can('users') || can('groups') ? 'Пользователи и группы' : 'Моя учётная запись') }}
    </NuxtLink>
    <NuxtLink v-if="can('audit')" to="/audit" class="tree-row leaf" active-class="nav-selected" @click="$emit('navigate')">
      <ClipboardList class="settings-icon" />{{ t('Аудит') }}
    </NuxtLink>
  </nav>
</template>
