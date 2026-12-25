import type { Ref } from 'vue'
import { changeCallWindow, fitCallWindow, type WindowAction, type WindowBox, type WindowSize } from '~/utils/callWindow'

const key = 'voipmonitor.cdr.window'
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight })

function preferredSize(): WindowSize | undefined {
  try {
    const size = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Number.isFinite(size?.width) && Number.isFinite(size?.height) && size.width > 0 && size.height > 0) return size
  } catch { /* Browser storage is optional. */ }
}

export function useCallWindow(visible: Ref<boolean>, flow: Ref<boolean>) {
  const full = ref(false)
  const box = ref<WindowBox>()
  const screen = ref(viewport())
  // Moving the card only changes its position. The size stays automatic until an edge is dragged.
  const sized = ref(false)
  const custom = computed(() => sized.value)
  const windowStyle = computed(() => {
    if (full.value) return { width: '100vw', height: '100dvh', maxWidth: '100vw', maxHeight: '100dvh', borderRadius: '0' }
    const natural = flow.value ? 1020 : 680
    if (!box.value) return { width: natural + 'px' }
    if (!sized.value) {
      const { left, top, width } = fitCallWindow({ ...box.value, width: natural }, screen.value)
      return { position: 'fixed' as const, left: left + 'px', top: top + 'px', width: width + 'px',
        maxHeight: 'calc(100dvh - ' + (top + 12) + 'px)' }
    }
    const { left, top, width, height } = fitCallWindow(box.value, screen.value)
    return { position: 'fixed' as const, left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' }
  })
  let drag: { id: number, start: WindowBox, x: number, y: number, action: WindowAction } | undefined
  function resized() {
    screen.value = viewport()
    drag = undefined
  }
  watch(visible, (open, _, cleanup) => {
    if (!open) return
    resized()
    full.value = false
    const size = preferredSize()
    box.value = size && { ...size, left: (screen.value.width - size.width) / 2, top: (screen.value.height - size.height) / 2 }
    sized.value = !!size
    window.addEventListener('resize', resized)
    cleanup(() => {
      drag = undefined
      window.removeEventListener('resize', resized)
    })
  }, { immediate: true })

  function save() {
    try {
      if (!box.value || !sized.value) localStorage.removeItem(key)
      else {
        const { width, height } = box.value
        localStorage.setItem(key, JSON.stringify({ width, height }))
      }
    } catch { /* Keep resizing available with storage disabled. */ }
  }
  function reset() {
    full.value = false
    box.value = undefined
    sized.value = false
    save()
  }
  function startDrag(event: PointerEvent, action: WindowAction) {
    if (full.value || event.button !== 0 || !event.isPrimary) return
    const handle = event.currentTarget as HTMLElement
    const start = handle.closest('.call-details')!.getBoundingClientRect()
    handle.setPointerCapture(event.pointerId)
    drag = { start, action, id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  function onDrag(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!dx && !dy && !box.value) return
    box.value = changeCallWindow(drag.start, drag.action, dx, dy, screen.value)
    if (drag.action !== 'move') sized.value = true
  }
  function finishDrag(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return
    if (drag.action !== 'move') save()
    drag = undefined
  }
  function onGripKey(event: KeyboardEvent) {
    const step = event.shiftKey ? 40 : 10
    const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0
    const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0
    if (!dx && !dy) return
    event.preventDefault()
    const { left, top, width, height } = (event.currentTarget as HTMLElement).closest('.call-details')!.getBoundingClientRect()
    box.value = fitCallWindow({ left, top, width: width + dx, height: height + dy }, screen.value)
    sized.value = true
    save()
  }
  return { windowStyle, full, custom, reset, startDrag, onDrag, finishDrag, onGripKey }
}
