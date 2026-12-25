import type { DatabaseSync } from 'node:sqlite'

// SQLite passes the operands of "value REGEXP pattern" in reverse order.
export function installRegexp(db: DatabaseSync) {
  db.function('regexp', (pattern, text) => {
    if (text == null) return null
    const source = String(pattern)
    if (!/^\(\?-?i\)/.test(source)) throw new Error('Missing regex case mode')
    return Number(new RegExp(source.replace(/^\(\?-?i\)/, ''), source.startsWith('(?i)') ? 'iu' : 'u').test(String(text)))
  })
}
