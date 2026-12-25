// Sensor IDs from sniffer/codecs.h, independent of dynamic SDP payload types.
export const codecFamilies: Record<string, number[]> = {
  PCMU: [0], PCMA: [8], Opus: [311,312,313,314,315,316], 'G.722': [9], 'G.729': [18],
  GSM: [3], 'G.723': [4], iLBC: [97], Speex: [98], CLEARMODE: [100],
  SILK: [301,302,303,304,305], iSAC: [306,307,308], AMR: [320], 'AMR-WB': [321],
  'G.722.1': [331,332,333,334,335,336], 'X-Opus': [337,338,339,340,341,342],
  'VX-Opus': [343,344,345,346,347,348], 'MP4A-LATM': [349,350],
  'G.726': [351,352,353,354], 'AAL2-G.726': [355,356,357,358], EVS: [359], 'T.38': [1000],
}

export function codecIds(value: string) {
  if (/^\d{1,5}$/.test(value) && Number(value) <= 65535) return [Number(value)]
  return Object.entries(codecFamilies).find(([name]) => name.toLowerCase() === value.toLowerCase())?.[1]
}

export const rtpSides = ['rtpA', 'rtpB'] as const
export type RtpSide = typeof rtpSides[number]
export const directions = { rtpA: 'A → B', rtpB: 'B → A' }
export const metrics = {
  Mos: { label: 'MOS', unit: '', decimals: 1, max: 5 },
  Loss: { label: 'Потери', unit: '%', decimals: 3, max: 100 },
  Jitter: { label: 'Джиттер ср.', unit: 'мс', decimals: 1, max: 1677721.5 },
  Peak: { label: 'Джиттер макс.', unit: 'мс', decimals: 1, max: 6553.5 },
} as const
export const metricKeys = Object.keys(metrics) as (keyof typeof metrics)[]
export const rtpFields = {
  SrcIp: 'IP источника', SrcPort: 'Порт ист.', DstIp: 'IP назначения', DstPort: 'Порт назн.', Codec: 'Кодек',
} as const
export const endpointKeys = Object.keys(rtpFields) as (keyof typeof rtpFields)[]
