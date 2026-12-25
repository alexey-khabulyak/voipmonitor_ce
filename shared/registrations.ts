export const registrationFields = {
  number: 'Номер', username: 'Логин', domain: 'Домен',
  source: 'Источник', registrar: 'Регистратор', agent: 'User-Agent',
} as const
export const registrationKeys = Object.keys(registrationFields) as (keyof typeof registrationFields)[]
export const registrationSort = ['time','subscriber','source','registrar','state','value','agent','sensor'] as const
export type RegistrationSort = typeof registrationSort[number]
export const registrationStates = {
  active: { current: 'Активна', due: 'Нет продления' },
  history: { 1: 'Зарегистрирована', 2: 'Ошибка', 3: 'Ответ 2xx', 4: 'Много запросов', 5: 'Истекла', 6: 'Снята' },
  failed: { 2: 'Ошибка' },
} as const
export type RegistrationView = keyof typeof registrationStates
export type RegistrationTab = 'overview' | 'history' | 'failed' | 'calls'
export type RegistrationSip = {
  fromNumber: string, fromDomain: string, fromName: string, toNumber: string,
  contactNumber: string, contactDomain: string, realm: string
}
export type RegistrationEvent = {
  id: string, time: string, state: number, expires: number | null, counter: number | null, agent?: string, source: string
}
export type RegistrationCall = {
  ID: string, calldate: string, caller: string | null, called: string | null,
  lastSIPresponseNum: number | null, duration: number | null, endpoint: number
}
export type RegistrationTechnical = {
  source: string, registrar: string, state: number, counter: number | null,
  expires: number | null, expiresAt: number | null, remaining: number | null
}
export type RegistrationDetails = RegistrationRelated & {
  capture: 'saved' | 'missing' | 'expired' | 'unsupported'
  sip: RegistrationSip
}
export type RegistrationRelated = {
  from: number
  to: number
  events: RegistrationEvent[]
  calls: RegistrationCall[]
  incomplete: boolean
  more: boolean
}
export function sipAddress(user?: string, domain?: string) {
  return user ? user + (domain ? '@' + domain : '') : domain ? '@' + domain : '—'
}
export type RegistrationConditions = Partial<Record<keyof typeof registrationFields | 'state' | 'sensorId' | 'minAttempts', string>>
