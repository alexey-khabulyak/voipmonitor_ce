export const resizeEdges = ['n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se'] as const
export type WindowAction = typeof resizeEdges[number] | 'move'
export type WindowSize = { width: number, height: number }
export type WindowBox = WindowSize & { left: number, top: number }

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

// Match the normal dialog margins, even when the viewport is smaller than the minimum.
export function fitCallWindow(box: WindowBox, viewport: WindowSize): WindowBox {
  const width = clamp(box.width, 360, viewport.width - 16)
  const height = clamp(box.height, 280, viewport.height - 24)
  return {
    width, height,
    left: clamp(box.left, 8, viewport.width - width - 8),
    top: clamp(box.top, 12, viewport.height - height - 12),
  }
}

export function changeCallWindow(box: WindowBox, action: WindowAction, dx: number, dy: number, viewport: WindowSize) {
  const { left, top, width, height } = box
  if (action === 'move') return fitCallWindow({ width, height, left: left + dx, top: top + dy }, viewport)

  // Keep the opposite edge fixed during a drag.
  const right = left + width, bottom = top + height
  const x = action.includes('w') ? clamp(left + dx, 8, right - Math.min(width, 360)) : left
  const y = action.includes('n') ? clamp(top + dy, 12, bottom - Math.min(height, 280)) : top
  const endX = action.includes('e') ? clamp(right + dx, 0, viewport.width - 8) : right
  const endY = action.includes('s') ? clamp(bottom + dy, 0, viewport.height - 12) : bottom
  return fitCallWindow({ left: x, top: y, width: endX - x, height: endY - y }, viewport)
}
