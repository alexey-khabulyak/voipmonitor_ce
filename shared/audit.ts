import { z } from 'zod'

export const auditActions = {
  fax: 'Скачивание факса в PDF',
  share: 'Обмен CDR по ссылке', webApi:'Внешний API', billing:'Биллинг', deleteCdr:'Удаление записей CDR', purgeAlerts:'Очистка журнала оповещений',
  login: 'Вход', setup: 'Создание администратора', logout: 'Выход', password: 'Смена пароля',
  userAdd: 'Создание пользователя', userEdit: 'Изменение пользователя', userDelete: 'Удаление пользователя',
  groupAdd: 'Создание группы', groupEdit: 'Изменение группы', groupDelete: 'Удаление группы',
  system: 'Изменение системных настроек', directory: 'Управление доступом', sensors: 'Изменение сенсоров', aliases: 'Изменение алиасов',
  directoryUpdate: 'Изменение справочников',
  headerDraft: 'Изменение черновика заголовка CDR',
  headerPublish: 'Публикация заголовков CDR', headerEnable: 'Включение заголовка CDR',
  headerDisable: 'Отключение заголовка CDR', headerRetry: 'Повтор загрузки заголовков CDR',
  headerPending: 'Нет подтверждения загрузки заголовков CDR',
  rulesApply: 'Применение правил захвата', rulesUndo: 'Откат правил захвата',
  rulesReload: 'Загрузка правил захвата', rulesPending: 'Нет подтверждения загрузки правил',
  alerts: 'Настройка оповещений', schedule: 'Настройка расписания', report: 'Формирование отчёта',
  details: 'Детали звонка', dtmf: 'Просмотр времени DTMF', dtmfDigits: 'Просмотр цифр DTMF', dtmfSearch: 'Поиск по DTMF', sip: 'Обмен SIP',
  play: 'Слушать записи', wav: 'Скачать WAV', pcap: 'Скачать PCAP', export: 'Экспорт CDR',
  pcapIp: 'PCAP с заменой IP',
  message: 'Заголовки SIP', note: 'Изменение заметок', ticket: 'Изменение обращений',
  listen: 'Запрос прослушивания', listenEnd: 'Завершение прослушивания',
  pausecall:'Приостановка записи RTP', unpausecall:'Возобновление записи RTP',
  capture: 'Запрос захвата SIP', captureEnd: 'Завершение захвата SIP',
  denied: 'Отказ в доступе', audit: 'Просмотр аудита',
}
export const auditResults = {
  ok: 'Успешно', denied: 'Отказано', failed: 'Ошибка', interrupted: 'Прервано', started: 'Начато',
}
export const auditObjects = {
  user: 'Пользователь', group: 'Группа', calls: 'Звонки (CDR)', registrations: 'SIP-регистрации',
  messages: 'Сообщения SIP', live: 'Активные звонки', sniffer: 'Захват SIP', sensors: 'Сенсоры', capture: 'Правила захвата',
  system: 'Системные настройки', directories: 'Справочники',
  reports: 'Отчёты', alerts: 'Оповещения', aliases: 'Алиасы IP', tickets: 'Обращения',
  access: 'Пользователи и группы', auth: 'Учётная запись', audit: 'Аудит', api: 'API',
}
export type AuditAction = keyof typeof auditActions
export type AuditResult = keyof typeof auditResults
export type AuditObject = keyof typeof auditObjects
export const auditLimit = 50000
export const anonymousAuditLimit = 5000
export const auditPageSize = 25
export type AuditRow = {
  id: number, at: number, actor: string, username: string, ip: string, action: AuditAction,
  object: AuditObject, target: string, result: AuditResult, status: number | null,
}
const integer = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const auditFilters = z.strictObject({
  actor: z.string().trim().max(48).optional(), ip: z.string().trim().max(45).optional(),
  target: z.string().trim().max(64).optional(),
  action: z.enum(Object.keys(auditActions) as AuditAction[]).optional(),
  result: z.enum(Object.keys(auditResults) as AuditResult[]).optional(),
  object: z.enum(Object.keys(auditObjects) as AuditObject[]).optional(),
  from: integer.optional(), to: integer.optional(), before: integer.optional(),
  page: z.coerce.number().int().min(1).max((auditLimit + anonymousAuditLimit) / auditPageSize).default(1),
}).refine(q => q.from === undefined || q.to === undefined || q.from < q.to)
export type AuditFilter = z.infer<typeof auditFilters>
export type AuditPage = { rows: AuditRow[], total: number, before: number, page: number, missed: number }
