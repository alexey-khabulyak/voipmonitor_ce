import type { PreferenceKey, Preferences } from '#shared/preferences'
import type { Identity } from '#shared/access'
import type { JournalColumn } from '~/utils/cdrColumns'

type PersonalSettings = {
  read:(key:PreferenceKey)=>string|null
  save:(key:PreferenceKey,value:string)=>void
  readOnly:(key:PreferenceKey)=>boolean
}
const personalKey:InjectionKey<PersonalSettings> = Symbol('personalSettings')

export function usePersonalSettings() {
  const failure = ref('')
  const unavailable = 'Личные настройки недоступны. Обновите страницу.'
  let profile:Preferences|undefined
  const queues = new Map<PreferenceKey,Promise<void>>()
  const values = new Map<PreferenceKey,string>()

  async function load(user:Identity) {
    if(!user.id || user.pending) return
    try {
      const result=await $fetch<Preferences>('/api/preferences',{retry:0,timeout:5000})
      if(result.account!==user.id || result.masked!==!!user.numberMask) throw Error()
      profile=result
    } catch { failure.value=unavailable }
  }

  function read(key:PreferenceKey) {
    return values.get(key) ?? profile?.settings[key]?.value ?? null
  }
  function save(key:PreferenceKey,value:string) {
    values.set(key,value)
    const setting=profile?.settings[key]
    if(!setting || setting.readOnly) {
      failure.value='Изменение действует только в этой вкладке.'
      return
    }
    if(!profile || !setting) { failure.value=unavailable; return }
    const {account,masked}=profile
    // A rapid second change must use the revision returned by the first one.
    const queued=queues.get(key) ?? Promise.resolve()
    queues.set(key,queued.then(async()=>{
      if(setting.value===value) return
      const result=await $fetch<Preferences>('/api/preferences',{
        method:'PUT',body:{account,masked,key,value,revision:setting.revision},
        retry:0,timeout:5000,keepalive:true,
      })
      const saved=result.settings[key]
      if(result.account!==account || result.masked!==masked || !saved) throw Error()
      if(saved.value!==value) failure.value='Часть настроек колонок действует только в этой вкладке.'
      Object.assign(setting,saved)
    }).catch(error=>{
      failure.value=error?.statusCode===409
        ? 'Настройка изменилась в другом окне. Обновите страницу и повторите действие.'
        : 'Не удалось сохранить личные настройки. Обновите страницу.'
    }))
  }
  provide(personalKey,{read,save,readOnly:key=>profile?.settings[key]?.readOnly!==false})
  return {load,read,save,failure}
}

export function useProfileSettings() { return inject(personalKey)! }

export function usePersonalColumns<T extends JournalColumn>(
  key:'cdrColumns'|'liveColumns', legacyKey:string, defaults:()=>T[],
) {
  const personal=inject(personalKey)!
  const raw=personal.read(key)
  const columns=shallowRef(restoreColumns(raw,defaults()))
  watch(columns,value=>{
    const data=columnSettings(value)
    personal.save(key,data)
  })
  return columns
}
