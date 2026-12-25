import { z } from 'zod'
import type { RtcpCapture } from '../../shared/rtcp.ts'
import type { QualityCapture } from '../../shared/quality.ts'

// The worker reads a raw capture. Keep only the technical fields used by the
// charts, even if it later returns additional packet or stream metadata.
const port = z.int().min(0).max(65535)
const endpoints = { source: z.ipv4(), destination: z.ipv4(), sport: port, dport: port }
const report = z.object({
  ...endpoints, time: z.int(), type: z.enum(['SR','RR']), sender: z.int(), sent: z.int().nullable(),
  block: z.object({
    ssrc: z.int(), fraction: z.int(), lost: z.int(), sequence: z.int(), jitter: z.int(), delay: z.int().nullable(),
  }).nullable(),
})
const stream = z.object({
  ...endpoints, direction: z.literal([4,8]), ssrc: z.int(), payload: z.int().nullable(),
  samples: z.array(z.object({
    second: z.int(), resets: z.int(), received: z.int(), lost: z.int(),
    jitter: z.number().nullable(), variation: z.number().nullable(),
  })),
})
const rtcp = z.object({
  reports: z.array(report), skipped: z.int(), limited: z.boolean(), partial: z.boolean(),
}) satisfies z.ZodType<RtcpCapture>
const quality = rtcp.extend({ streams: z.array(stream) }) satisfies z.ZodType<QualityCapture>

export function mediaMetrics(kind: 'rtcp' | 'quality', data: unknown) {
  const result = (kind === 'rtcp' ? rtcp : quality).safeParse(data)
  if (!result.success) throw new Error('Invalid media metrics')
  return result.data
}
