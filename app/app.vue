<script setup lang="ts">
import { CircleUserRound, LogOut, ChevronLeft, ChevronRight, Menu, X } from '@lucide/vue'

const { t, language } = useUiLanguage()

useHead(() => ({ htmlAttrs: { lang: language.value } }))
const { zone, saveZone } = useTimeZone()
const connection = useState('connection', () => 'Подключение')
const { identity, can, visit } = useAccess()
const { load, read, save:savePreference, failure:preferenceError } = usePersonalSettings()
const auditPrompt=provideAuditPrompt()
const ready = ref(false)
const unavailable = ref(false)
const scheduleIdle=useSessionIdle()
const reloginName=ref('')
const external=ref<'remote'|'google'|'microsoft'>()
const oidc=ref<('google'|'microsoft')[]>([])
let sessionProbe:AbortController|undefined
function cancelSessionProbe() {
  sessionProbe?.abort()
  sessionProbe=undefined
}
onBeforeUnmount(cancelSessionProbe)

// A rejected upgrade has no WebSocket close code carrying the HTTP status.
// Check once per disconnect and let the existing reconnect timer handle outages.
async function checkDisconnectedSession() {
  const current=identity.value
  if (!current || changingIdentity.value || sessionProbe) return
  const probe=new AbortController()
  sessionProbe=probe
  const timeout=setTimeout(()=>probe.abort(),5000)
  try {
    const auth=await $fetch('/api/auth',{retry:0,signal:probe.signal,cache:'no-store'})
    if (probe.signal.aborted || identity.value!==current || changingIdentity.value) return
    if (auth.identity===null || (typeof auth.identity?.id==='string' && auth.identity.id!==current.id)) {
      identity.value=null
      reloadSession()
    }
  } catch {
    // A network failure or unavailable auth service does not confirm logout.
  } finally {
    clearTimeout(timeout)
    if (sessionProbe===probe) sessionProbe=undefined
  }
}
useLiveChannel('auth.session', computed(() => !!identity.value), data => {
  if (!data) { void checkDisconnectedSession(); return }
  cancelSessionProbe()
  if (identity.value?.id !== data.id) reloadSession()
  else scheduleIdle(data.idleMs)
})
const collapsed = ref(false)
const width = ref(190)
const mobileOpen = ref(false)
const mobileToggle = ref<HTMLButtonElement>()
const closeButton = ref<HTMLButtonElement>()
const resizing = ref(false)
const route = useRoute()
const router = useRouter()
const allowed = computed(() => visit(route.path.replace(/\/$/, '')))
const logoutFailed = ref(false)
async function logout() {
  try { await accountAction({ action: 'logout' }) } catch { logoutFailed.value = true }
}
onMounted(async () => {
  try {
    const auth = await $fetch('/api/auth', { retry: 0 })
    const user = auth.identity
    if (!user && 'external' in auth) external.value=auth.external
    if (!user && 'oidc' in auth) oidc.value=auth.oidc ?? []
    if (route.path!=='/share') {
      if (user && 'idleMs' in auth) scheduleIdle(auth.idleMs)
      if (!user && 'relogin' in auth && auth.relogin) {
        reloginName.value=auth.relogin.name
        scheduleIdle(auth.relogin.leftMs)
      }
    }
    if(user && route.path!=='/share') {
      await load(user)
      const lang=read('language'), tz=read('timeZone')
      if(lang==='en'||lang==='ru') language.value=lang
      if(tz && timeZones.includes(tz)) zone.value=tz
    }
    identity.value=user
    if (user && route.path === '/' && !can('calls')) await router.replace('/access')
  }
  catch { unavailable.value = true }
  finally { ready.value = true }
})
function confirmClose(event:BeforeUnloadEvent) {
  if(identity.value?.provider!=='voipmonitor' || changingIdentity.value || read('confirmClose')!=='1') return
  event.preventDefault()
  event.returnValue=true
}
onMounted(()=>window.addEventListener('beforeunload',confirmClose))
onBeforeUnmount(()=>window.removeEventListener('beforeunload',confirmClose))
const sizeKey = 'voipmonitor.sidebar'
const clamp = (n: number) => Math.min(360, Math.max(175, n))

function save() {
  try { localStorage.setItem(sizeKey, JSON.stringify({ width: width.value, collapsed: collapsed.value })) }
  catch { /* Storage is optional. */ }
}

function toggle() {
  collapsed.value = !collapsed.value
  save()
}

function resize(event: PointerEvent) {
  if (resizing.value) width.value = clamp(event.clientX - 7)
}

function keyboardResize(delta: number) {
  width.value = clamp(width.value + delta)
  save()
}

async function setMobile(open: boolean) {
  mobileOpen.value = open
  await nextTick()
  if (open) closeButton.value?.focus()
  else mobileToggle.value?.focus()
}

function closeMobile() {
  if (mobileOpen.value) void setMobile(false)
}

watch(() => route.fullPath, closeMobile)

onMounted(() => {
  try {
    const saved = JSON.parse(localStorage.getItem(sizeKey) || '{}')
    if (Number.isFinite(saved?.width)) width.value = clamp(saved.width)
    collapsed.value = saved?.collapsed === true
  } catch { /* Keep the default layout. */ }
  const screen = window.matchMedia('(max-width: 800px)')
  screen.addEventListener('change', closeMobile)
  onBeforeUnmount(() => screen.removeEventListener('change', closeMobile))
})
</script>

<template>
  <NuxtPage v-if="route.path === '/share'" />
  <main v-else-if="!identity" class="signin compact-ui">
    <div><strong>VoIPmonitor</strong><LanguageSelect /></div>
    <p v-if="unavailable" class="failed">{{ t('Сервис входа недоступен. Обновите страницу.') }}</p>
    <AccountForm v-else-if="ready" :relogin-name="reloginName" :external="external" :oidc="oidc" />
    <p v-else>{{ t('Подключение') }}</p>
  </main>
  <div v-else class="workspace" :class="{ collapsed, resizing, 'menu-open': mobileOpen }"
       :style="{ '--menu-width': width + 'px' }" @keydown.esc="closeMobile">
    <header class="topbar" :inert="mobileOpen">
      <button ref="mobileToggle" type="button" class="mobile-control" :aria-label="t('Открыть меню')"
              aria-controls="navigation" :aria-expanded="mobileOpen" @click="setMobile(true)"><Menu :size="19" /></button>
      <span class="brand">VoIPmonitor</span>
      <label class="timezone">
        <span>{{ t('Часовой пояс') }}</span>
        <select v-model="zone" :aria-label="t('Часовой пояс')" :title="zone" @change="identity.id ? savePreference('timeZone',zone) : saveZone()">
          <option v-for="name in timeZones" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <LanguageSelect :personal="!!identity.id" @save="savePreference('language',$event)" />
      <NuxtLink class="account-link" to="/access" :title="identity.name">
        <CircleUserRound :size="15" /><span>{{ identity.name }}</span>
      </NuxtLink>
      <button class="signout" :aria-label="t('Выйти')" :title="t('Выйти')" @click="logout"><LogOut :size="15" /></button>
      <span class="connection" role="status">
        <span class="indicator" :class="['Подключение','Пауза','Переподключение','Готов к запуску'].includes(connection) ? 'waiting' :
          ['БД на связи', 'Сенсор на связи', 'Сенсоры на связи', 'На связи'].includes(connection) ? 'online' : 'offline'" />{{ t(connection) }}
      </span>
    </header>
    <div v-if="mobileOpen" class="menu-mask" @click="closeMobile" />
    <aside id="navigation" class="sidebar" :aria-label="t('Главное меню')">
      <div class="menu-heading">
        {{ t('Главное меню') }}
        <button ref="closeButton" type="button" class="mobile-control" :aria-label="t('Закрыть меню')"
                @click="closeMobile"><X :size="18" /></button>
      </div>
      <MainMenu @navigate="closeMobile" />
    </aside>
    <button v-if="collapsed" class="folded-menu" type="button" :aria-label="t('Развернуть меню')"
            aria-controls="navigation" aria-expanded="false" @click="toggle">
      <ChevronRight :size="14" /> {{ t('Главное меню') }}
    </button>
    <div v-else class="splitter">
      <div role="separator" :aria-label="t('Ширина меню')" aria-orientation="vertical" tabindex="0"
           :aria-valuenow="width" aria-valuemin="175" aria-valuemax="360"
           @keydown.left.prevent="keyboardResize(-10)" @keydown.right.prevent="keyboardResize(10)"
           @pointerdown="($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId); resizing = true"
           @pointermove="resize" @lostpointercapture="resizing = false; save()" />
      <button type="button" :aria-label="t('Свернуть меню')" aria-controls="navigation" aria-expanded="true"
              :title="t('Свернуть меню')" @click="toggle"><ChevronLeft :size="11" /></button>
    </div>
    <div class="page-area" :inert="mobileOpen">
      <p v-if="preferenceError" role="alert" class="logout-error">{{ t(preferenceError) }}</p>
      <p v-if="logoutFailed" role="alert" class="logout-error">{{ t('Не удалось выйти. Повторите попытку.') }}</p>
      <AuditReason v-if="auditPrompt" :activity="auditPrompt.activity" @finish="auditPrompt?.finish($event)" />
      <NuxtPage v-if="allowed" />
      <div v-else class="compact-ui vm-list"><p class="vm-empty">{{ t('Нет доступа к разделу. Выберите доступный пункт меню.') }}</p></div>
    </div>
  </div>
</template>

<style scoped>
.signin { min-height:100dvh; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:14px; gap:12px; font-size:13px }
.signin > div { max-width:370px; width:100%; display:flex; align-items:center; justify-content:space-between; font-size:17px }
.signin .language { font-size:12px }
.account-link, .signout { display:inline-flex; gap:4px; padding:4px; align-items:center; margin-left:5px }
.account-link span { max-width:98px; text-overflow:ellipsis; overflow:hidden; white-space:nowrap }
.logout-error { padding:5px; background:#fff0ee; color:#b32032; font-size:12px }
@media(max-width:970px) { .account-link span, .topbar:has(.signout) .timezone span { display:none } }
@media(max-width:800px) {
  .account-link,.signout { padding:6px; margin:0 }
  .topbar:has(.signout) .brand { display:none }
  .topbar:has(.signout) .connection { font-size:0; gap:0 }
}
@media(max-width:390px) {
  .topbar:has(.signout) .account-link { display:none }
  .topbar:has(.signout) .timezone select { width:68px }
}
</style>
