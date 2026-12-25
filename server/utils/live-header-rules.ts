import { headerFormula, type HeaderRow } from '../../shared/nativeHeaderRules.ts'

export type LiveHeaders = ReadonlyMap<string,string>
type Predicate = (fields:LiveHeaders) => boolean

// Match the sensor's cEvalFormula::sValue::like. Only the outer '%' characters
// select a mode. In substring mode even '_' is a literal character.
function liveLike(pattern:string) {
  const suffix=pattern.startsWith('%'), prefix=pattern.endsWith('%')
  const term=pattern.slice(suffix?1:0,prefix?-1:undefined).toLowerCase()
  return (value:string) => {
    if (!value || value.length<term.length) return false
    const text=value.toLowerCase()
    if (suffix && prefix) return text.includes(term)
    if (!suffix && !prefix && text.length!==term.length) return false
    const start=suffix ? text.length-term.length : 0
    for (let i=0;i<term.length;i++) {
      if (term[i]!=='_' && term[i]!==text[start+i]) return false
    }
    return true
  }
}

export function liveHeaderRule(rows:HeaderRow[]) {
  const keys=[...new Set(rows.map(row=>row.key))]
  const matches=headerFormula<Predicate>(rows,({key,pattern})=>{
    const like=liveLike(pattern)
    return fields=>like(fields.get(key)!)
  },(items,op)=>op==='and'
    ? fields=>items.every(test=>test(fields))
    : fields=>items.some(test=>test(fields)))
  // An absent or unreadable column is different from a known non-match.
  // It must not be bypassed via another OR clause.
  return (fields?:LiveHeaders) => fields && keys.every(key=>fields.has(key)) ? matches(fields) : undefined
}
