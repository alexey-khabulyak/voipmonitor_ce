import { translate, type UiLanguage, type MessageParams } from '#shared/i18n'

const languageKey = 'voipmonitor.language'

export function useUiLanguage() {
  const language = useState<UiLanguage>('ui-language', () => {
    try { return localStorage.getItem(languageKey) === 'ru' ? 'ru' : 'en' }
    catch { return 'en' }
  })
  function saveLanguage() {
    try { localStorage.setItem(languageKey, language.value) } catch { /* Storage is optional. */ }
  }
  const locale = computed(() => language.value === 'ru' ? 'ru-RU' : 'en-GB')
  const decimal = computed(() => language.value === 'ru' ? ',' : '.')
  const t = (message: string, params?: MessageParams) => translate(language.value, message, params)
  return { language, saveLanguage, locale, decimal, t }
}
