type Cell = string | number | null | undefined
export type PanelRows = Cell[][]
export function panelCsv(rows: PanelRows, locale: string) {
  const russian = locale === 'ru' || locale === 'ru-RU'
  function quote(cell: Cell) {
    let value = String(cell ?? '')
    if (typeof cell === 'number' && russian) value = value.replace('.', ',')
    if (typeof cell === 'string' && /^[\s\uFEFF]*[=+@-]/u.test(value)) value = "'" + value
    return '"' + value.replaceAll('"', '""') + '"'
  }
  return '\uFEFF' + rows.map(row => row.map(quote).join(russian ? ';' : ',')).join('\r\n') + '\r\n'
}
