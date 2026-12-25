import type { BatchCall } from '#shared/batchFormat'
import type { CallKey } from '#shared/cdrLinks'
import type { Ref } from 'vue'

export function useCdrSelection(rows: Ref<BatchCall[]>) {
  const chosen = reactive(new Map<string, BatchCall>())
  const keyOf = (row: CallKey) => row.ID + '/' + row.calldate
  const checked = (row: CallKey) => chosen.has(keyOf(row))
  const onPage = computed(() => rows.value.filter(checked).length)
  const allChecked = computed(() => rows.value.length > 0 && onPage.value === rows.value.length)
  const mixed = computed(() => onPage.value > 0 && !allChecked.value)
  let anchor: string | undefined
  function set(row: BatchCall, value: boolean) {
    if (value) chosen.set(keyOf(row), { ID: String(row.ID), calldate: row.calldate, caller: row.caller, called: row.called, callId: row.callId })
    else chosen.delete(keyOf(row))
  }
  function toggle(index: number, event: MouseEvent) {
    const row = rows.value[index]
    if (!row) return
    const start = event.shiftKey ? rows.value.findIndex(r => keyOf(r) === anchor) : -1
    const active = (event.target as HTMLInputElement).checked
    if (start >= 0) {
      for (let i = Math.min(start, index); i <= Math.max(start, index); i++) set(rows.value[i]!, active)
    } else set(row, active)
    anchor = keyOf(row)
  }
  function togglePage() {
    const active = !allChecked.value
    for (const row of rows.value) set(row, active)
    anchor = undefined
  }
  function clearSelection() {
    chosen.clear()
    anchor = undefined
  }
  watch(() => rows.value.map(keyOf).join(','), () => { anchor = undefined })
  return { chosen, checked, allChecked, mixed, toggle, togglePage, clearSelection }
}
