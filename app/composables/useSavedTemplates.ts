import { type SavedTemplate, type TemplateKind, type TemplateList } from '#shared/accountTemplates'

export function useSavedTemplates<T extends SavedTemplate>(kind:TemplateKind) {
  const { identity } = useAccess()
  const account = identity.value?.id ?? ''
  const rights=ref({create:false,edit:false,remove:false})
  const masked = !!identity.value?.numberMask
  const url = kind==='cdr' ? '/api/calls/templates' : '/api/charts/templates'
  const items = shallowRef<T[]>([])
  const pending = ref(false)
  const failure = ref('')
  const invalid = ref(0)
  let revision:number|undefined

  function accept(result:TemplateList<SavedTemplate> & {account:string,masked:boolean}) {
    if(result.account!==account || result.masked!==masked) throw Error('Account changed')
    if(!result.rights) throw Error('Template permissions unavailable')
    rights.value=result.rights
    invalid.value=result.skipped??0
    items.value = result.items as T[]
    revision = result.revision
  }

  async function put(next:T[]) {
    const body = { account,masked,revision,items:next }
    accept(await $fetch(url,{method:'PUT',body,retry:0}))
  }

  async function load() {
    pending.value=true
    failure.value=''
    revision=undefined
    try {
      accept(await $fetch(url,{retry:0}))
    } catch {
      failure.value='Не удалось синхронизировать шаблоны. Обновите страницу.'
    } finally { pending.value=false }
  }

  async function save(next:T[]) {
    if(pending.value) return false
    pending.value=true
    failure.value=''
    try {
        if(revision===undefined) throw Error('Templates not loaded')
        await put(next)
      return true
    } catch(error) {
      const status=(error as {statusCode?:number}).statusCode
      failure.value=status===409?'Шаблоны изменились. Обновите страницу и повторите действие.':
        status===422?(kind==='cdr'?'Шаблон не сохранён. Используйте относительный период, номера, SIP IP, порты или точный код ответа.':'Для общего графика выберите число попыток за час или сутки без фильтров.') :
        status===403?'Недостаточно прав для изменения шаблона.':
        status===413?'Список шаблонов превышает 512 КБ.':'Не удалось сохранить шаблоны. Обновите страницу.'
      return false
    } finally { pending.value=false }
  }
  return { items,pending,failure,invalid,load,save,rights }
}
