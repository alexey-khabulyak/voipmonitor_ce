import type { CallKey } from './cdrLinks.ts'

export const ticketStatuses = { new: 'Новое', progress: 'В работе', resolved: 'Решено', closed: 'Закрыто' } as const
export const ticketPriorities = { low: 'Низкий', normal: 'Обычный', high: 'Высокий', urgent: 'Срочный' } as const
export type TicketStatus = keyof typeof ticketStatuses
export type TicketPriority = keyof typeof ticketPriorities
export interface TicketFields {
  title: string
  description: string
  status: TicketStatus
  priority: TicketPriority
}
export type TicketUser = { id: string, name: string }
export type TicketEvent = {
  actor?: TicketUser
  // Absent for older events and unrelated changes. An explicit null clears the assignment.
  assignment?: { user: TicketUser | null }
} & (
  | { action: 'create', fields: TicketFields, call?: CallKey }
  | { action: 'update', fields: Partial<TicketFields> }
  | { action: 'comment', body: string }
  | { action: 'link' | 'unlink', call: CallKey }
)

export function ticketChanges(old: TicketFields, next: TicketFields): Partial<TicketFields> {
  const keys = ['title', 'description', 'priority', 'status'] as const
  return Object.fromEntries(keys.filter(k => old[k] !== next[k]).map(k => [k, next[k]]))
}
