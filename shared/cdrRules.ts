// A bounded subset shared by form validation and MySQL. No groups, alternation,
// lookarounds or backreferences. At most one open-ended and one optional token.
export function validPattern(pattern: string) {
  if (!pattern || pattern.length > 80) return false
  let body = pattern.replace(/^\^/, '').replace(/\$$/, '')
  if (!body) return false
  let open = 0, optional = 0, length = 0
  while (body) {
    const atom = /^(?:[a-zA-Z0-9._@:#% /-]|\\[d.+*?#()]|\[(?:[a-zA-Z0-9+#._]|[0-9]-[0-9]|[a-z]-[a-z]|[A-Z]-[A-Z]){1,16}\])/.exec(body)
    if (!atom) return false
    body = body.slice(atom[0].length)
    const repeat = /^(?:[?*+]|\{([1-9]\d?)\})/.exec(body)
    if (repeat) {
      body = body.slice(repeat[0].length)
      if (repeat[0] === '?') optional++
      else if (!repeat[1]) open++
      else if (Number(repeat[1]) > 32) return false
    }
    length += Number(repeat?.[1] ?? 1)
    if (length > 128 || open > 1 || optional > 1) return false
  }
  // MySQL accepts an escaped #. JavaScript in Unicode mode does not, although # is always literal.
  try { new RegExp(pattern.replaceAll('\\#', '#'), 'u') } catch { return false }
  return true
}

export type MatchRule = { exclude: boolean, regex: boolean, value: string }

export function parseRules(input: string): MatchRule[] | null {
  const tokens = input.split(',')
  if (tokens.length > 12) return null
  const rules: MatchRule[] = []
  for (const token of tokens) {
    const part = token.trim()
    const exclude = part.startsWith('!')
    const value = exclude ? part.slice(1).trim() : part
    if (!value || value.startsWith('!')) return null
    if (value.startsWith('R(')) {
      if (!value.endsWith(')') || !validPattern(value.slice(2, -1))) return null
      rules.push({ exclude, regex: true, value: value.slice(2, -1) })
    } else {
      // Only % is a wildcard. '=' is the explicit LIKE escape character.
      rules.push({ exclude, regex: false, value: value.replace(/[=_]/g, '=$&') })
    }
  }
  return rules
}
