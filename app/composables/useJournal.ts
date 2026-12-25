import type { JournalUpdate } from '../../shared/live.ts'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'

type Source<T> = {
  data: Ref<T | null | undefined>, error: Ref<unknown>, status: Ref<string>
  refresh: (options: { dedupe: 'defer' }) => Promise<void>
}

// Nuxt retains the last response while a new query loads, then clears it on a failed poll.
// Only rows belonging to the current query can be displayed or opened.
export function journalResult<T>(data: Ref<T | null | undefined>, key: Ref<string>) {
  const kept = shallowRef<{ key: string, data: T }>()
  watch(data, value => {
    if (value != null) kept.value = { key: key.value, data: value }
  }, { immediate: true, flush: 'sync' })
  return computed(() => kept.value?.key === key.value ? kept.value.data : null)
}

export function useJournal<T>(source: Source<T>, request: () => unknown, paused: () => boolean,
  push?: { channel: JournalUpdate['channel'], enabled: () => boolean, revision: (page:T) => string | undefined,
    refreshIn?: (page:T) => number | null }) {
  const { data, error, status, refresh } = source
  const loading = computed(() => status.value === 'pending')
  const autoRefresh = ref(true)
  const backgroundRefresh = ref(false)
  const busy = computed(() => loading.value && !backgroundRefresh.value)
  const key = computed(() => JSON.stringify(request()))
  const result = journalResult(data, key)
  const stale = computed(() => !!error.value && result.value != null)
  // A filter, sort or page change replaces a running poll, and the poll then waits for that
  // request. Without this reset the new load would count as a background one.
  watch(key, () => { backgroundRefresh.value = false }, { flush: 'sync' })
  async function poll() {
    if (!autoRefresh.value || document.hidden || paused() || loading.value) return
    backgroundRefresh.value = true
    try {
      await refresh({ dedupe: 'defer' })
    } finally {
      backgroundRefresh.value = false
    }
  }
  const foreground = ref(false)
  const subscribed = computed(() => !!push && push.enabled() && foreground.value && autoRefresh.value && !paused())
  const connected = ref(false)
  let pending: JournalUpdate | undefined
  let expiresAt = Infinity
  if (push?.refreshIn) watch(result, page => {
    const delay = page && push.refreshIn?.(page)
    expiresAt = delay == null ? Infinity : Date.now() + delay
  }, { immediate:true, flush:'sync' })
  function notify(update: JournalUpdate | null) {
    connected.value = !!update?.available
    pending = undefined
    if (!subscribed.value || !update?.available) return
    if (loading.value) pending = update
    else if (error.value || Date.now() >= expiresAt || !result.value || push?.revision(result.value) !== update.revision) void poll()
  }
  if (push) {
    useLiveChannel(push.channel,subscribed,notify)
    watch(subscribed, enabled => { if (!enabled) notify(null) }, { flush:'sync' })
    watch(loading, loading => {
      if (!loading && pending) notify(pending)
    }, { flush:'post' })
  }
  // HTTP remains available when the socket or the last page request failed.
  function fallback() {
    if (!connected.value || error.value || Date.now() >= expiresAt) void poll()
  }
  function visibility() {
    foreground.value = !document.hidden
    if (foreground.value && !subscribed.value) void poll()
  }
  let pollTimer: number
  onMounted(() => {
    foreground.value = !document.hidden
    pollTimer = window.setInterval(fallback, 5000)
    document.addEventListener('visibilitychange', visibility)
  })
  onBeforeUnmount(() => {
    window.clearInterval(pollTimer)
    document.removeEventListener('visibilitychange', visibility)
  })
  watch(autoRefresh, enabled => { if (enabled && !subscribed.value) void poll() })
  return { result, stale, loading, busy, autoRefresh, subscribed }
}
