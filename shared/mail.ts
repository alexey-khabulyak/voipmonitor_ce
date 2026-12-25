import { z } from 'zod'

export const nativeRecipients = z.array(z.email().max(254)).refine(items=>items.join(',').length<=65535)
  .refine(items => new Set(items.map(item => item.toLowerCase())).size === items.length)

export const mailRecipients = nativeRecipients.max(10)

export const mailFields = {
  recipients: mailRecipients.default([]),
  mailLanguage: z.enum(['en', 'ru']).default('en'),
}

export const deliveryLabels = {
  queued: 'В очереди', sending: 'Отправляется', accepted: 'Принято SMTP', temporary: 'Временный сбой',
  rejected: 'Отклонено SMTP', unavailable: 'Почта недоступна', unknown: 'Результат неизвестен',
  cancelled: 'Рассылка отменена', failed: 'Ошибка отправки',
} as const
export type DeliveryResult = { status: Exclude<keyof typeof deliveryLabels, 'queued' | 'sending' | 'cancelled'>, code?: number }
export type MailDelivery = {
  recipient: string, next?: number, cancelled?: boolean,
  attempts: ((DeliveryResult | { status: 'sending', code?: never }) & { at: number })[],
}
export function deliveryStatus(item: MailDelivery) {
  return item.cancelled ? 'cancelled' : item.attempts.at(-1)?.status ?? 'queued'
}
