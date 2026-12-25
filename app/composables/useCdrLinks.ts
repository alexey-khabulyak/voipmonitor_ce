import { maskedFiltersAllowed } from '#shared/cdrMask'
import { callFragment, defaultQuery, initialJournalQuery, parseJournalLink, viewFragment,
  type CallKey, type JournalQuery, type JournalLink } from '#shared/cdrLinks'
import { type CdrTemplate, type TemplateValues } from '#shared/cdrTemplates'
import type { CallRecord } from '~/utils/cdr'

function resolveGroups(local: CdrTemplate[], t: (key: string) => string, groups: TemplateValues[] = []): CdrTemplate[] {
  if (!groups.length) return []
  const names = new Set<string>()
  return groups.map((values, i) => {
    const saved = local.find(t => JSON.stringify(t.values) === JSON.stringify(values) && !names.has(t.name))
    let name = saved?.name ?? t('Условие') + ' ' + (i + 1)
    while (names.has(name)) name += ' ·'
    names.add(name)
    return { name, values }
  })
}

export function useCdrLinks(restoreForm: (query: JournalQuery) => void, defaultStart?: () => string | undefined) {
  const { t, language } = useUiLanguage()
  const { identity, can } = useAccess()
  const catalog = useSavedTemplates<CdrTemplate>('cdr')
  const router = useRouter()
  const route = router.currentRoute
  const query = ref<JournalQuery>({ ...defaultQuery })
  const combined = ref<CdrTemplate[]>([])
  watch(language, () => {
    if (combined.value.length) combined.value = resolveGroups(catalog.items.value, t, combined.value.map(group => group.values))
  })
  const selected = ref<CallRecord>()
  const visible = ref(false)
  const pending = ref(false)
  const notice = ref('')
  const omitted = ref(false)
  const viewHash = computed(() => viewFragment(query.value, combined.value.map(t => t.values), omitted.value, !!defaultStart))
  let activeHash: string | undefined
  let clicked: CallRecord | undefined
  let controller: AbortController | undefined
  onBeforeUnmount(() => controller?.abort())

  let repairing:string|undefined
  function restore(link: JournalLink | null) {
    // Replace a broken history entry before the next CDR overlay is pushed.
    // The correction itself must not reset the draft or clear the notice.
    if(repairing!==undefined && route.value.hash===repairing && link && !link.call) {
      repairing=undefined
      return
    }
    repairing=undefined
    notice.value = link ? '' : 'Некорректная ссылка CDR. Открыт журнал за 24 часа.'
    if (identity.value?.numberMask && link && !maskedFiltersAllowed(link.query, link.groups)) {
      link = null
      notice.value = 'Фильтры ссылки недоступны при маскировании. Открыт журнал за 24 часа.'
    }
    if (link && !link.viewHash && defaultStart) {
      const query=initialJournalQuery(defaultStart())
      link={...link,query,viewHash:viewFragment(query,[],false,true)}
    }
    if (!link || link.viewHash !== activeHash) {
      query.value = link?.query ?? { ...defaultQuery }
      combined.value = resolveGroups(catalog.items.value, t, link?.groups)
      if (combined.value.length) {
        const snapshot = combined.value
        void catalog.load().then(() => {
          if (combined.value !== snapshot) return
          const named = resolveGroups(catalog.items.value, t, snapshot.map(group => group.values))
          for (const [i, group] of snapshot.entries()) group.name = named[i]!.name
        })
      }
      omitted.value = !!link?.omitted
      restoreForm(query.value)
      activeHash = viewHash.value
    }
    if(!link) {
      repairing=viewHash.value
      void router.replace({path:route.value.path,query:route.value.query,hash:repairing,state:{cdrOverlay:false}})
    }
    void showRecord(link?.call)
  }

  async function showRecord(key?: CallKey) {
    controller?.abort()
    pending.value = false
    const row = clicked
    clicked = undefined
    if (!key || !can('details')) { visible.value = false; return }
    if (row && String(row.ID) === key.ID && row.calldate === key.calldate) {
      selected.value = row
      visible.value = true
      return
    }
    pending.value = true
    controller = new AbortController()
    const { signal } = controller
    try {
      const record = await $fetch(`/api/calls/${key.ID}/record`, {
        query: { date: key.calldate }, signal, retry: 0,
      })
      if (signal.aborted) return
      selected.value = record
      visible.value = true
    } catch (error) {
      if (signal.aborted) return
      visible.value = false
      const code = (error as { statusCode?: number }).statusCode
      notice.value = code === 404 ? 'Звонок не найден.' : code === 403 ?
        'Нет доступа к звонку.' : 'Не удалось загрузить звонок. Обновите страницу.'
    } finally {
      if (!signal.aborted) pending.value = false
    }
  }

  restore(parseJournalLink(route.value.hash))
  watch(route, next => {
    if (next.path !== '/' && next.path !== '/calls') return
    restore(parseJournalLink(next.hash))
  })
  // Only applied changes create history entries. Opening/closing a record
  // with the same view keeps drafts, in-memory DTMF and table scroll intact.
  watch(viewHash, hash => {
    if (hash === activeHash) return
    activeHash = hash
    void router.push({ path: route.value.path, hash })
  })
  function openCall(row: CallRecord) {
    clicked = row
    const hash = callFragment(row, viewHash.value)
    // The address already names this call when a link to it failed to load. A push to the
    // same address is ignored by the router, so open the clicked row directly.
    if (route.value.hash === hash) {
      notice.value = ''
      void showRecord({ ID: String(row.ID), calldate: row.calldate })
      return
    }
    void router.push({ path: route.value.path, hash, state: { cdrOverlay: true } })
  }
  function closeCall() {
    controller?.abort()
    pending.value=false
    visible.value = false
    if (window.history.state?.cdrOverlay) router.back()
    else void router.replace({ path: route.value.path, hash: viewHash.value })
  }
  // A correction the user did not ask for must not add a history entry,
  // or the Back button would return to the corrected state and bounce forward again.
  function amendQuery(next: JournalQuery) {
    query.value = next
    activeHash = viewHash.value
    void router.replace({ path: route.value.path, hash: activeHash })
  }
  function clearNotice() {
    notice.value = ''
    omitted.value = false
    activeHash = viewHash.value
    void router.replace({ path: route.value.path, hash: viewHash.value })
  }
  return { query, combined, selected, visible, pending, notice, omitted, viewHash, openCall, closeCall, clearNotice, amendQuery }
}
