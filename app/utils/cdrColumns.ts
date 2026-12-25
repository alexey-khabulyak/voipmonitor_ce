import { cdrFields, simpleCdrFields, specs } from '../../shared/cdr.ts'
import type { Identity } from '../../shared/access.ts'
import { maskedColumn } from '../../shared/cdrMask.ts'

export function cdrColumnsFor(user?:Identity|null) {
  const available=defaultColumns(!!user?.nativeActions?.billingPrices).filter(c => (!user?.numberMask || !maskedColumn(c.key)) &&
    (c.key!=='direction' || user?.grants.includes('directories') || user?.nativeActions?.cdrDirection) &&
    (c.key!=='lastSIPresponseNum' || !user?.nativeActions?.connectedOnly))
  if(!user?.nativeActions?.simpleCdr) return available
  const order=simpleCdrFields
  return available.filter(c=>order.includes(c.key)).sort((a,b)=>order.indexOf(a.key)-order.indexOf(b.key))
}

export function defaultColumns(prices=false) {
  return cdrFields.filter(k=>prices || k!=='price').map(key => {
    const [label, css, width, hidden] = specs[key]
    return { key, label, css, width, visible: !hidden }
  })
}
export type CdrColumn = ReturnType<typeof defaultColumns>[number]

export type JournalColumn = { key:string, label:string, width:number, visible:boolean }

// With fixed table layout, equally sized auto columns share the remaining space.
// Prefer subscriber numbers and keep manually adjusted widths when possible.
export function columnLayout(visible: CdrColumn[]) {
  return journalLayout(visible,defaultColumns(true))
}
export function journalLayout<T extends JournalColumn>(visible: T[], defaults: T[]) {
  const unchanged = visible.filter(c => c.width === defaults.find(d => d.key === c.key)?.width)
  const numbers = unchanged.filter(c => c.key === 'caller' || c.key === 'called')
  const candidates = numbers.length ? numbers : unchanged.length ? unchanged : visible
  const widest = Math.max(...candidates.map(c => c.width))
  return {
    minimum: visible.reduce((sum, c) => sum + c.width, 0),
    flexible: new Set(candidates.filter(c => c.width === widest).map(c => c.key)),
  }
}

export function parseColumns(raw: string | null) {
  return restoreColumns(raw,defaultColumns())
}
export function restoreColumns<T extends JournalColumn>(raw: string | null, defaults: T[]) {
  if (!raw) return defaults
  try {
    const list = JSON.parse(raw)
    if (!Array.isArray(list)) return defaults
    const columns: T[] = []
    for (const item of list) {
      const col = defaults.find(c => c.key === item?.key)
      if (!col || columns.some(c => c.key === col.key)) continue
      const { visible, width } = item
      if (typeof visible !== 'boolean' || !Number.isInteger(width) || width < 50 || width > 600) return defaults
      columns.push({ ...col, width, visible })
    }
    // Saved CDR layouts from before the optional direction column retain widths and order.
    const destination = columns.findIndex(c => c.key === 'destination')
    const direction = defaults.find(c => c.key === 'direction' && !c.visible)
    if (destination>=0 && direction && columns.length === defaults.length-1 && !columns.some(c => c.key === 'direction'))
      columns.splice(destination+1,0,direction)
    if (columns.length === defaults.length && columns.some(c => c.visible)) return columns
  } catch { /* Invalid storage. */ }
  return defaults
}

export function columnSettings(columns: JournalColumn[]) {
  return JSON.stringify(columns.map(({ key, visible, width }) => ({ key, visible, width })))
}
