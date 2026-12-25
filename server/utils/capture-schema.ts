import { captureOptionsByColumn, captureRule, nativeRule, type CaptureFeatures,
  type CaptureRule, type RuleKind } from '../../shared/capture.ts'
import { dotted } from '../../shared/ipRanges.ts'

const required = {
  ip:['ip','mask'], number:['prefix','fixed_len'], domain:['domain'],
  header:['header','content','content_type'],
}

export function captureColumns(kind:RuleKind, columns:string[]) {
  if (!['id','enabled',...required[kind]].every(key=>columns.includes(key))) return []
  const actions = captureOptionsByColumn.filter(key=>columns.includes(key))
  if (!actions.length) return []
  return kind!=='header' && columns.includes('direction') ? [...actions,'direction' as const] : actions
}

export function supportedRule(rule:CaptureRule, features:CaptureFeatures) {
  const keys = features[rule.kind] ?? []
  return keys.length>0 && (rule.kind==='header' || !rule.direction || keys.includes('direction'))
    && captureOptionsByColumn.every(key=>rule[key]===null || keys.includes(key))
}

// Omit unavailable columns even when the editor sent its neutral defaults.
export function captureRows(rules:CaptureRule[], kind:RuleKind, features:CaptureFeatures) {
  return rules.filter(rule=>rule.kind===kind).map((rule,i)=>{
    if (!supportedRule(rule,features)) throw new Error('Unsupported capture action')
    const row:Record<string,string|number|null> = nativeRule(rule,i+1)
    for (const key of [...captureOptionsByColumn,'direction' as const])
      if (!features[kind]?.includes(key)) delete row[key]
    return row
  })
}

type Row = Record<string,unknown>
export function sameCaptureRows(rows:Row[], expected:Row[]) {
  return rows.length===expected.length && rows.every((row,i)=>{
    const target=expected[i]!
    return Object.entries(target).every(([key,v])=>row[key]===v)
      && Object.entries(row).every(([key,v])=>Object.hasOwn(target,key) || v===null)
  })
}

// For independent rules only expose fields the editor knows how to display.
// Never turn this projection into a replacement list.
export function previewCapture(kind:RuleKind, row:Row) {
  const value = kind==='ip' ? (typeof row.ip==='number' ? dotted(row.ip)+'/'+row.mask : null)
    : kind==='number' ? row.prefix : kind==='domain' ? row.domain : row.content
  const result=captureRule.safeParse({
    kind, value, enabled:row.enabled===1, sip:row.sip??null, rtp:row.rtp??null,
    wav:row.wav??null, skip:row.skip??null,
    ...(kind==='header' ? { header:row.header, mode:row.content_type } : { direction:row.direction??0 }),
  })
  return result.success ? result.data : undefined
}
