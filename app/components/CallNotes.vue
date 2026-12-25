<script setup lang="ts">
import { Plus, RefreshCw, Pencil, Trash2 } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'
import { callFragment, type CallKey } from '#shared/cdrLinks'

type Note = InternalApi['/api/calls/:id/notes']['get'][number]
const props = defineProps<{ call: CallKey }>()
const emit = defineEmits<{ notes: [key: string, present: boolean] }>()
const { t } = useUiLanguage()
const { formatTime, zoneLabel } = useTimeZone()
const items = shallowRef<Note[]>()
const actions = ref<string[]>([])
const editor = ref<HTMLTextAreaElement>()
const upload = ref<{read:()=>Promise<unknown>}>()
const draft = ref('')
const editing = ref<Note | 'new'>()
const removing = ref<Note>()
useCallEditor(()=>!!editing.value || !!removing.value)
const busy = ref(false)
const error = ref('')
const conflict = ref(false)
const controller = new AbortController()
// Notes that existed when the editor was opened, to recognise a save that was applied without a reply.
let known = new Set<Note['id']>()

function reset() {
  draft.value = ''
  editing.value = removing.value = undefined
  error.value = ''
  conflict.value = false
}
function edit(note: Note | 'new') {
  reset()
  editing.value = note
  known = new Set(items.value?.map(item => item.id))
  draft.value = note === 'new' ? '' : note.body
  nextTick(() => editor.value?.focus())
}
function save() {
  const note = editing.value
  if (conflict.value || !note || !draft.value.trim()) return
  const body = draft.value.trim()
  void request(note === 'new' ? { action: 'create', body }
    : { action: 'edit', id: note.id, revision: note.revision, body })
}

async function request(change?: { action: string, body?: string, id?: string, revision?: number | string }) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const { signal } = controller
  const call = props.call
  try {
    const url = `/api/calls/${call.ID}/notes` as const
    if(change?.action==='create' && upload.value) {
      try { Object.assign(change,{file:await upload.value.read()}) } catch { return }
    }
    const options = { query: { date: call.calldate }, retry: 0, signal }
    const result = change ? await $fetch.raw<Note[]>(url, { ...options, method: 'POST', body: change }) : await $fetch.raw<Note[]>(url, options)
    if (signal.aborted) return
    const rows = result._data
    if (!rows) throw new Error('Empty note response')
    actions.value = result.headers.get('x-note-actions')?.split(',').filter(Boolean) ?? []
    items.value = rows
    emit('notes', callFragment(call), rows.length > 0)
    if (editing.value && !change) {
      const state = refreshedDraft(editing.value, draft.value.trim(), rows, known)
      if (state === 'saved') reset()
      else if (conflict.value || state === 'conflict') {
        editing.value = 'new'
        conflict.value = false
        known = new Set(rows.map(item => item.id))
        error.value = 'Заметка изменена или удалена. Ваш текст оставлен как новая заметка.'
      }
    } else reset()
  } catch (e) {
    if (signal.aborted) return
    if ((e as { statusCode?: number }).statusCode === 409) {
      if (!change || change.action==='create') {
        error.value = 'Не удалось однозначно определить звонок для заметок.'
        return
      }
      conflict.value = true
    }
    error.value = conflict.value ? removing.value ? 'Заметка изменена или удалена. Обновите список.'
      : 'Заметка изменена или удалена. Обновите список. Черновик останется как новая заметка.'
      : change ? 'Не удалось подтвердить изменение. Проверьте список заметок.' : 'Заметки недоступны.'
  } finally { busy.value = false }
}
void request()
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="notes">
    <div class="bar">
      <strong>{{ t('Заметки') }} · CDR #{{ call.ID }}</strong>
      <span v-if="items && !actions.length">{{ t('Только чтение') }}</span>
      <button class="action" :disabled="busy || !!removing" :aria-label="t('Обновить')" :title="t('Обновить')" @click="request()"><RefreshCw :size="13" /></button>
      <button v-if="actions.includes('create')" class="action primary" :disabled="busy || !items || !!editing || !!removing" @click="edit('new')"><Plus :size="14" />{{ t('Добавить') }}</button>
    </div>
    <div v-if="error" role="alert" class="message failed">{{ t(error) }}
      <button v-if="conflict || !items || editing" class="action" :disabled="busy" @click="request()">{{ t('Обновить') }}</button>
    </div>
    <form v-if="editing" @submit.prevent="save">
      <label for="note-text">{{ editing === 'new' ? t('Новая заметка') : t('Изменить заметку') }}</label>
      <textarea id="note-text" ref="editor" v-model="draft" class="control" required maxlength="2000"
                :disabled="busy" @keydown.ctrl.enter.prevent="save" />
      <NativeAttachment v-if="editing==='new' && actions.includes('attach')" ref="upload" :disabled="busy"/>
      <div class="actions">
        <span>{{ draft.length }} / 2000</span>
        <button type="button" class="action" :disabled="busy" @click="reset">{{ t('Отмена') }}</button>
        <button class="action primary" :disabled="busy || conflict || !draft.trim()">{{ t('Сохранить') }}</button>
      </div>
    </form>
    <div v-if="busy && !items" class="message" role="status">{{ t('Загрузка заметок…') }}</div>
    <div v-if="!items?.length && items && !editing" class="message">{{ t('У этого плеча пока нет заметок.') }}</div>
    <article v-for="note in items" :key="note.id">
      <div class="actions">
        <span>{{ note.updated_at ? formatTime(note.updated_at, true) + ' ' + zoneLabel : '—' }} {{ note.edited ? t('· изменено') : '' }}</span>
        <a v-if="note.file" download class="file" :href="`/api/calls/${call.ID}/note-attachment?date=${encodeURIComponent(call.calldate)}&note=${note.id}`">{{ t('Скачать вложение') }} · <bdi>{{ note.file }}</bdi></a>
        <span v-else-if="note.attachment">{{ t('Есть вложение · только чтение') }}</span>
        <template v-else-if="removing?.id === note.id">
          <strong>{{ t('Удалить заметку?') }}</strong>
          <button class="action" :disabled="busy" @click="reset">{{ t('Отмена') }}</button>
          <button class="action failed" :disabled="busy || conflict" @click="request({ action: 'delete', id: note.id, revision: note.revision })">{{ t('Удалить') }}</button>
        </template>
        <template v-else-if="!editing && !removing">
          <button v-if="actions.includes('edit')" :disabled="busy" :aria-label="t('Изменить')" :title="t('Изменить')" @click="edit(note)"><Pencil :size="13" /></button>
          <button v-if="actions.includes('remove')" :disabled="busy" :aria-label="t('Удалить')" :title="t('Удалить')" @click="removing = note"><Trash2 :size="13" /></button>
        </template>
      </div>
      <p dir="auto">{{ note.body }}</p>
    </article>
  </section>
</template>

<style scoped>
.notes { font-size: 12px }
.file { overflow-wrap: anywhere; min-width: 0; color: #1551ac; text-decoration: underline }
.bar, .actions, .message { display: flex; flex-wrap: wrap; align-items: center; gap: 5px }
.bar, article, form, .message { padding: 6px 10px; border-bottom: 1px solid var(--ui-line) }
.bar { background: var(--ui-toolbar) }
span { margin-right: auto; color: var(--ui-muted) }
.actions button:not(.action) { display: grid; place-items: center; width: 28px; height: 26px; color: var(--ui-label); border-radius: 4px }
.actions button:hover:not(.action) { background: #e7f1ff; color: #1551ac }
.notes textarea { display: block; white-space: pre-wrap; overflow-wrap: anywhere; min-height: 78px; height: 94px; resize: vertical; padding: 6px; margin: 4px 0 }
p { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; margin: 2px 0 5px }
@container call-window (max-width: 520px) {
  .bar span { order: 1; width: 100% }
  .bar strong { margin-right: auto }
  .actions button:not(.action) { width: 34px; height: 34px }
}
</style>
