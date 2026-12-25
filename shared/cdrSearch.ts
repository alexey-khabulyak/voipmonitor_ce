import { z } from 'zod'
import { callDirections } from './cdr.ts'
import { codecIds, endpointKeys, metrics, metricKeys, rtpSides } from './rtp.ts'
import { validHeaderRule } from './cdrHeaders.ts'
import { parseRules } from './cdrRules.ts'

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u)
const digits = (min: number, max: number) => z.string().regex(/^\d{1,8}$/).transform(Number)
  .pipe(z.int().min(min).max(max))
const port = digits(1, 65535)
const seconds = digits(0, 16777215)
const ip = z.ipv4()
const cdrId = z.string().regex(/^[1-9]\d{0,19}$/).refine(v => v.length < 20 || v <= '18446744073709551615')

export const sipMethods = ['INVITE','ACK','BYE','CANCEL','INFO','UPDATE','PRACK','REFER','NOTIFY',
  'OPTIONS','MESSAGE','SUBSCRIBE','REGISTER','PUBLISH'] as const
const rule = text(255).refine(v => !!parseRules(v), 'Проверьте список или выражение R(). До 12 значений.')
const count = digits(0, 65535)
const repeats = digits(0, 255)

// Compare integers in the sensor's units, without rounding the user's thresholds.
function scaled(key: keyof typeof metrics) {
  const { decimals, max } = metrics[key]
  const syntax = new RegExp('^[0-9]{1,7}([.,][0-9]{1,' + decimals + '})?$')
  return z.string().regex(syntax).transform(v => Math.round(Number(v.replace(',', '.')) * 10 ** decimals))
    .pipe(z.int().min(key === 'Mos' ? 10 : 0).max(Math.round(max * 10 ** decimals)))
}

const numberGroup = z.union([z.uuid(), z.string().regex(/^gui:number:[1-9]\d{0,9}$/)])
const domainGroup = z.union([z.uuid(), z.string().regex(/^gui:domain:[1-9]\d{0,9}$/)])
const ipGroup = z.union([z.uuid(), z.string().regex(/^gui:ip:[1-9]\d{0,9}$/)])
const uaGroup = z.union([z.uuid(), z.string().regex(/^gui:ua:[1-9]\d{0,9}$/)])
const stream = z.enum(['present', 'absent'])
const codec = text(20).refine(v => !!codecIds(v), 'Выберите кодек или укажите ID сенсорного кодека от 0 до 65535.')
const mos = scaled('Mos'), loss = scaled('Loss'), jitter = scaled('Jitter'), peak = scaled('Peak')
const streamFields = {
  rtpA: stream, rtpASrcIp: ip, rtpADstIp: ip, rtpASrcPort: port, rtpADstPort: port, rtpACodec: codec,
  rtpAMosMin: mos, rtpAMosMax: mos, rtpALossMin: loss, rtpALossMax: loss,
  rtpAJitterMin: jitter, rtpAJitterMax: jitter, rtpAPeakMin: peak, rtpAPeakMax: peak,
  rtpB: stream, rtpBSrcIp: ip, rtpBDstIp: ip, rtpBSrcPort: port, rtpBDstPort: port, rtpBCodec: codec,
  rtpBMosMin: mos, rtpBMosMax: mos, rtpBLossMin: loss, rtpBLossMax: loss,
  rtpBJitterMin: jitter, rtpBJitterMax: jitter, rtpBPeakMin: peak, rtpBPeakMax: peak,
}

export const reportConditions = {
  onlyConnected: z.literal('1').optional(),
  onlyCdrWithRtp: z.literal('1').optional(),
}

export const searchFields = z.object({
  ...reportConditions,
  ...streamFields,
  summarySip: z.union([z.literal('missing'), z.string().regex(/^\d{1,5}$/).refine(v => Number(v) <= 65535)]),
  summaryCodec: z.union([z.literal('missing'), z.string().regex(/^\d{1,10}$/).refine(v => Number(v) <= 2147483647)]),
  summaryIpA: z.union([ip, z.literal('missing')]), summaryIpB: z.union([ip, z.literal('missing')]),
  summaryGroupA: text(65), summaryGroupB: text(65),
  callerGroup:numberGroup, calledGroup:numberGroup, sourceGroup:ipGroup, destinationGroup:ipGroup,
  callerDomainGroup:domainGroup, calledDomainGroup:domainGroup,
  uaAGroup:uaGroup, uaBGroup:uaGroup,
  timePeriod:z.uuid(), callDirection:z.enum(callDirections),
  caller: text(255), called: text(255), callerName: text(255),
  callerDomain: text(255), calledDomain: text(255),
  sourceIp: ip, destinationIp: ip, sourcePort: port, destinationPort: port, proxyIp: ip,
  uaA: text(512), uaB: text(512),
  cdrId, callId: text(255), sensorId: port,
  sipCode: z.string().regex(/^[1-6]\d{2}$/).transform(Number), sipText: text(255),
  numberRule: rule, callerRule: rule, calledRule: rule, nameRule: rule,
  domainARule: rule, domainBRule: rule, ipARule: rule, ipBRule: rule, uaARule: rule, uaBRule: rule,
  headerRule:text(308).refine(validHeaderRule,'Выберите заголовок и укажите значение или маску.'),
  codeRule: rule, callIdRule: rule, customRule: rule,
  method: z.enum(sipMethods), methodMin: count, methodMax: count, responseRule: rule,
  inviteMin: repeats, inviteMax: repeats, dtmfMin: count, dtmfMax: count,
  dtmfSequence: z.string().regex(/^[0-9A-D*#]{1,32}$/),
  durationMin: seconds, durationMax: seconds, talkMin: seconds, talkMax: seconds,
}).partial()

export type CdrSearch = z.input<typeof searchFields>

export function checkRanges(values: z.output<typeof searchFields>, ctx: z.RefinementCtx) {
  for (const side of rtpSides) {
    let constrained = endpointKeys.some(key => values[`${side}${key}`] != null)
    for (const metric of metricKeys) {
      const min = values[`${side}${metric}Min`], max = values[`${side}${metric}Max`]
      if (min != null || max != null) constrained = true
      if (min != null && max != null && min > max)
        ctx.addIssue({ code: 'custom', path: [`${side}${metric}Max`], message: 'Верхняя граница меньше нижней.' })
    }
    if (values[side] === 'absent' && constrained)
      ctx.addIssue({ code: 'custom', path: [side], message: 'Снимите ограничения потока или выберите «Есть».' })
  }
  if (!values.method && (values.methodMin != null || values.methodMax != null)) {
    ctx.addIssue({ code: 'custom', path: ['method'], message: 'Выберите метод для подсчёта запросов.' })
  }
  for (const [low, high] of [
    ['durationMin', 'durationMax'], ['talkMin', 'talkMax'], ['methodMin', 'methodMax'],
    ['inviteMin', 'inviteMax'], ['dtmfMin', 'dtmfMax'],
  ] as const) {
    if (values[low] != null && values[high] != null && values[low] > values[high]) {
      ctx.addIssue({ code: 'custom', path: [high], message: 'Верхняя граница меньше нижней.' })
    }
  }
}

export const advancedSearch = searchFields.superRefine(checkRanges)
