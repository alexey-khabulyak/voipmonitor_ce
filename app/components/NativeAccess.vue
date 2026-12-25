<script setup lang="ts">
import { nativeLoginIps } from '#shared/visibility'
import { Trash2, LockOpen, Pencil, Plus, RefreshCw, Users, User } from '@lucide/vue'
import { emptyRestrictions, restrictionColumns, restrictionKeys, restrictionLists, nativeRestrictions } from '#shared/nativeAccess'
import { headerChanges, headerSources, type HeaderChanges, type HeaderSource } from '#shared/nativeHeaderRules'
import { bindingLimit, effectiveSensorCount, sensorBindings, reasonFits, loginKeys, loginFields, type LoginField, type LoginSettings, auditModes, captureOptions, toggleCapture, nativeGrantSections, nativeGrantNames, nativeGrantKeys, nativeChange, type NativeEntry, type NativeUpdate, type NativeDirectory } from '#shared/nativeAccess'

const { t }=useUiLanguage()
const { identity }=useAccess()
const kind=ref<'user'|'group'>('user')
const directory=shallowRef<NativeDirectory>()
const user=computed(()=>kind.value==='user')
const rows=computed(()=>user.value?directory.value?.users:directory.value?.groups)
const rights=computed(()=>directory.value?.rights[kind.value])
const draft=ref<Omit<NativeEntry,'protected'|'id'> & { id?:number, password:string, require2fa:boolean, hasKey:boolean, removeOtp:boolean }>()
const factors={required:'2FA обязательна',enrolled:'2FA подключена',both:'2FA обязательна и подключена'}
const busy=ref(false)
const error=ref('')
const saved=ref(false)
const nameField=ref<HTMLInputElement>()
const controller=new AbortController()
function group(id:number|null) { return directory.value?.groups.find(row=>row.id===id) }
const inherited=computed(()=>draft.value && group(draft.value.group))
const editableStatus=computed(()=>rights.value?.[draft.value?.id?'statusEdit':'statusCreate'])
const showLoginIps=computed(()=>inherited.value ? inherited.value.loginIps!==undefined :
  draft.value?.loginIps!==undefined || editableStatus.value?.loginIps)
const editableRules=computed(()=>rights.value?.[draft.value?.id?'restrictionEdit':'restrictionCreate']??[])
const shownRules=computed(()=>inherited.value ? inherited.value.restrictions : draft.value?.restrictions)
const shownHeaders=computed(()=>(inherited.value??draft.value)?.headerRules)
const editableHeaders=computed(()=>rights.value?.[draft.value?.id?'headerEdit':'headerCreate']??[])
const headerPanel=ref<HTMLDetailsElement>()
const headerLabels={cdr:'Заголовки CDR',message:'Заголовки MESSAGE'} as const
function headerVisible(source:HeaderSource) {
  const rows=shownHeaders.value?.[source]
  return rows===null || (rows!==undefined && !!directory.value?.headerCatalog?.[source]?.length)
}
const rulePanel=ref<HTMLDetailsElement>()
const bindingPanel=ref<{ $el:HTMLDetailsElement }>()
const hidesPassword=computed(()=>inherited.value ? inherited.value.hideChangePassword : draft.value?.hideChangePassword)
const loginHints:Record<LoginField,string>={
  max_bad_login_attempt:'От 1 до {max} попыток до блокировки. Оставьте пустым для общего лимита.',
  password_expiration_days:'От 1 до {max} дней до смены пароля. Оставьте пустым для общего срока.',
  relogin_after_inactivity:'Через 1–{max} мин бездействия потребуется пароль. Пусто — выключено.',
  logout_after_inactivity:'Через 1–{max} мин бездействия сеанс завершится. Пусто — выключено.',
}
const editableLogin=computed(()=>rights.value?.[draft.value?.id?'loginEdit':'loginCreate']??[])
const shownLogin=computed(()=>inherited.value?.login ?? draft.value?.login ?? {})
const visibleFields=computed(()=>loginKeys.filter(k=>shownLogin.value[k]!==undefined ||
  (!inherited.value && !draft.value?.id && editableLogin.value.includes(k))))
function changeLogin(key:LoginField,event:Event) {
  const input=event.target as HTMLInputElement
  if(draft.value && !inherited.value) draft.value.login[key]=input.value===''?null:input.valueAsNumber
}
const selectedCapture=computed(()=>inherited.value?.captureRules??draft.value?.captureRules??0)
// The stock form offers "Is administrator" for a personal profile and disables its permission boxes.
const mayPromote=computed(()=>user.value && !!rights.value?.[draft.value?.id?'adminEdit':'adminCreate'])
const promoted=computed(()=>!!draft.value?.administrator && !inherited.value)
watch(()=>draft.value?.group,value=>{ if(value!=null && draft.value) draft.value.administrator=false })
const removal=computed(()=>directory.value?.removal)
const adminLimits='Администратором может быть только профиль без группы, ограничений CDR, условий по SIP-заголовкам, привязок сенсоров и ограничивающих флагов оригинального GUI.'
function close() {
  draft.value=undefined
  if(directory.value?.removal) directory.value={...directory.value,removal:undefined}
  error.value=''
  saved.value=false
}
function prepareDelete(row:NativeEntry) {
  if(directory.value) void load({action:'prepareDelete',kind:kind.value,id:row.id,revision:directory.value.revision})
}
function edit(row?:NativeEntry) {
  close()
  const restrictions=row ? row.restrictions : emptyRestrictions
  const headerRules:NativeEntry['headerRules']={}
  for(const source of headerSources) {
    const list=row?.headerRules?.[source]
    headerRules[source]=row ? list?.map(r=>({...r}))??list : []
  }
  draft.value={headerRules,bindings:row ? row.bindings?.map(link=>({...link}))??row.bindings : [],
    restrictions:restrictions ? {...restrictions} : restrictions,loginIps:row?.loginIps,blockedReason:row?.blockedReason??'',hideChangePassword:row?.hideChangePassword,
    passwordExpired:row ? row.passwordExpired : false,login:{...row?.login},id:row?.id,name:row?.name??'',fullName:row ? row.fullName : '',group:row?.group??null,email:row?.email??'',password:'',
    auditMode:row?.auditMode??0,
    captureRules:row?.captureRules??0,
    require2fa:row?.factor==='required' || row?.factor==='both',hasKey:row?.factor==='enrolled' || row?.factor==='both',removeOtp:false,
    enabled:row?.enabled??true,administrator:!!row && user.value && row.group===null && row.administrator,grants:[...row?.grants??[]]}
  nextTick(()=>nameField.value?.focus())
}
async function load(change?:NativeUpdate) {
  if(busy.value) return
  busy.value=true
  error.value=''
  saved.value=false
  const options={signal:controller.signal,retry:0}
  try {
    const next=change ? await $fetch('/api/native-access',{...options,method:'PUT',body:change})
      : await $fetch('/api/native-access',options)
    close()
    directory.value=next
    saved.value=!!change && !next.removal
  } catch(e) {
    const status=(e as {statusCode?:number}).statusCode
    const removing=change && 'action' in change && change.action!=='unblock'
    error.value=removing && status===409?'Связи изменились. Обновите список и проверьте удаление заново.':
      removing && (status===403 || status===503 || status===413)?'Удаление недоступно. Проверьте права и связи в базе данных.':
      status===409?'Проверьте уникальность имени и состав группы. Если список изменился, обновите его.':
      status===403?'Недостаточно прав для этого изменения.':
      status===400?'Проверьте поля и требования к паролю VoIPmonitor.':
      status===422?adminLimits:
      status===424?'Логин пользователя с ключом 2FA изменить не удалось: ключ не читается или новый логин содержит символы вне ASCII. Удалите ключ 2FA в этой же форме.':
      'Запрос не выполнен. Обновите страницу.'
  } finally { busy.value=false }
}
function unblock(row:NativeEntry) {
  if(directory.value?.canUnblock) void load({kind:'user',action:'unblock',id:row.id,revision:directory.value.revision})
}
function save() {
  const d=draft.value
  if(!d || !directory.value) return
  const original=rows.value?.find(r=>r.id===d.id)
  const before=original?.login
  const reason=d.blockedReason??''
  if(reason!==(original?.blockedReason??'') && !reasonFits(reason,!!rights.value?.latin1Reason)) {
    error.value='Кодировка поля в MySQL не поддерживает часть символов в причине блокировки.'
    return
  }
  const fullName=user.value && d.fullName!==undefined && d.fullName!==(original?.fullName??'') ? d.fullName : undefined
  if(fullName!==undefined && !reasonFits(fullName,!!rights.value?.latin1Name)) {
    error.value='Кодировка поля в MySQL не поддерживает часть символов в имени.'
    return
  }
  const loginIps=d.loginIps??''
  const changedIps=!inherited.value && loginIps!==(original?.loginIps??'')
  if(changedIps && !nativeLoginIps.safeParse(loginIps).success) {
    error.value='Укажите IPv4-адреса или сети CIDR через запятую, пробел, точку с запятой или с новой строки.'
    return
  }
  const login:LoginSettings={}
  if(!inherited.value) for(const key of editableLogin.value) {
    const value=d.login[key]
    if(value!==undefined && value!==(before?.[key]??null)) login[key]=value
  }
  const rules=d.restrictions
  const previous=original?.restrictions??emptyRestrictions
  const restrictions=!inherited.value && rules ? Object.fromEntries(restrictionKeys
    .filter(k=>rules[k]!==previous[k]).map(k=>[k,rules[k]])) : undefined
  if(restrictions && !nativeRestrictions.partial().safeParse(restrictions).success) {
    if(rulePanel.value) rulePanel.value.open=true
    error.value='Проверьте ограничения CDR. Введите до 1024 символов в поле. Разделяйте значения запятыми, пробелами, точками с запятой или переносами строк.'
    return
  }
  const bindings=d.bindings && JSON.stringify(d.bindings)!==JSON.stringify(original?.bindings??[]) ? d.bindings : undefined
  if(bindings) {
    const latin1=!!rights.value?.bindings?.latin1
    if(!sensorBindings.safeParse(bindings).success ||
      effectiveSensorCount(bindings,inherited.value?.bindings??[])>bindingLimit ||
      bindings.some(b=>!reasonFits(b.description,latin1))) {
      if(bindingPanel.value) bindingPanel.value.$el.open=true
      error.value='Проверьте кодировку описания и список сенсоров. С учётом группы доступно до 20 разных сенсоров.'
      return
    }
  }
  const headerRules:HeaderChanges={}
  if(!inherited.value) for(const source of headerSources) {
    const list=d.headerRules?.[source]
    if(list && JSON.stringify(list)!==JSON.stringify(original?.headerRules?.[source]??[])) headerRules[source]=list
  }
  if(!headerChanges.safeParse(headerRules).success) {
    if(headerPanel.value) headerPanel.value.open=true
    error.value='Проверьте условия SIP. Укажите заголовок и шаблон до 255 печатных символов ASCII без обратной косой черты.'
    return
  }
  if(promoted.value && (restrictionLists.some(field=>rules?.[field.key].trim()) || d.bindings?.length ||
    headerSources.some(source=>d.headerRules?.[source]?.length))) {
    error.value=adminLimits
    return
  }
  const data=nativeChange.safeParse({
    ...(Object.keys(headerRules).length?{headerRules}:{}),
    ...(bindings?{bindings}:{}),
    ...(restrictions && Object.keys(restrictions).length?{restrictions}:{}),
    ...(changedIps?{loginIps}:{}),
    ...(reason!==(original?.blockedReason??'')?{blockedReason:reason}:{}),
    ...(user.value && d.passwordExpired!==(original?.passwordExpired??false)?{passwordExpired:d.passwordExpired}:{}),
    ...(Object.keys(login).length?{login}:{}),
    kind:kind.value,revision:directory.value.revision,id:d.id,name:d.name,enabled:d.enabled,
    auditMode:inherited.value ? 0 : d.auditMode,
    captureRules:inherited.value ? 0 : d.captureRules,
    grants:inherited.value ? [] : d.grants,
    ...(user.value?{group:d.group,email:d.email?.trim()||null,password:d.password||undefined}:{}),
    ...(fullName!==undefined?{fullName}:{}),
    ...(user.value && d.require2fa!==(original?.factor==='required' || original?.factor==='both')?{require2fa:d.require2fa}:{}),
    ...(user.value && d.removeOtp?{removeOtp:true}:{}),
    ...(user.value?{administrator:promoted.value}:{}),
  })
  if(!data.success){error.value='Проверьте поля и требования к паролю VoIPmonitor.';return}
  if(user.value && original?.group && d.group===null && !confirm(t('Снять группу и применить показанные личные права пользователя?'))) return
  void load(data.data)
}
watch(kind,close)
onMounted(()=>load())
onBeforeUnmount(()=>controller.abort())
</script>

<template>
  <section class="compact-ui vm-list access">
    <header class="vm-bar">
      <h1>{{ t('Пользователи и группы') }}</h1>
      <button class="action" :class="{primary:user}" :aria-pressed="user" :disabled="busy" @click="kind='user'"><User :size="14"/>{{ t('Пользователи') }}</button>
      <button class="action" :class="{primary:!user}" :aria-pressed="!user" :disabled="busy" @click="kind='group'"><Users :size="14"/>{{ t('Группы') }}</button>
      <template v-if="!draft && !removal">
        <button class="action push" :disabled="busy" @click="load()"><RefreshCw :size="14"/>{{ t('Обновить') }}</button>
        <button v-if="rights?.create" class="action primary" :disabled="busy" @click="edit()"><Plus :size="14"/>{{ t(user?'Новый пользователь':'Новая группа') }}</button>
      </template>
    </header>
    <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
    <p v-if="saved" class="vm-bar answered" role="status">{{ t('Сохранено') }}</p>
    <p v-if="rights && !rights.complete" class="vm-bar">{{ t('Не все права доступны для чтения.') }}</p>
    <NativeRemoval v-if="removal && directory" :plan="removal" :directory="directory" :busy="busy" @cancel="close" @confirm="load"/>
    <form v-else-if="draft" class="editor" @submit.prevent="save" @keydown.esc="!busy && close()">
      <div class="vm-scroll">
        <div v-if="user" class="vm-bar form-heading">
          <b>{{ t(draft.id?'Изменение пользователя':'Создание пользователя') }}</b>
          <span><span class="required" aria-hidden="true">*</span> {{ t('Обязательные поля') }}</span>
        </div>
        <fieldset class="fields stacked" :disabled="busy">
          <div class="field">
            <label for="access-name">{{ t(user?'Логин':'Название') }} <span class="required" aria-hidden="true">*</span></label>
            <input id="access-name" ref="nameField" v-model.trim="draft.name" name="name" class="control" required
                   :aria-describedby="user?'username-help':undefined" autocomplete="off" :maxlength="user?256:32">
            <small v-if="user" id="username-help">{{ t('Уникальный логин для входа в WebUI.') }}</small>
          </div>
          <template v-if="user">
            <div v-if="draft.fullName!==undefined && (draft.id || editableStatus?.fullName)" class="field">
              <label for="access-full-name">{{ t('Имя') }} <span v-if="editableStatus?.fullName" class="required" aria-hidden="true">*</span></label>
              <input id="access-full-name" v-model.trim="draft.fullName" name="full_name" class="control" autocomplete="off" maxlength="256"
                     aria-describedby="full-name-help" :required="!!editableStatus?.fullName" :readonly="!editableStatus?.fullName">
              <small id="full-name-help">{{ t(editableStatus?.fullName?'Имя для отображения в списке пользователей.':'Только чтение') }}</small>
            </div>
            <div class="field">
              <label for="access-email">{{ t('Почта') }}</label>
              <input id="access-email" v-model="draft.email" name="email" type="email" class="control" maxlength="254" aria-describedby="email-help">
              <small id="email-help">{{ t('Необязательно. Например, user@example.com.') }}</small>
            </div>
            <div class="field">
              <label for="access-group">{{ t('Группа') }}</label>
              <select id="access-group" v-model="draft.group" name="group" class="control" aria-describedby="group-help">
                <option :value="null">{{ t('Без группы') }}</option>
                <option v-for="row in directory?.groups" :key="row.id" :value="row.id" :disabled="row.protected || !row.enabled">{{ row.name }}</option>
              </select>
              <small id="group-help">{{ t('Пользователь наследует права и параметры входа выбранной группы.') }}</small>
            </div>
            <div class="field">
              <label for="access-password">{{ t(draft.id?'Новый пароль':'Пароль') }} <span v-if="!draft.id" class="required" aria-hidden="true">*</span></label>
              <input id="access-password" v-model="draft.password" class="control" type="password" minlength="12" maxlength="128"
                     autocomplete="new-password" :required="!draft.id" aria-describedby="password-help">
              <small id="password-help">{{ t('От 12 до 128 символов') }}<template v-if="draft.id">. {{ t('Пусто — без изменений') }}</template></small>
            </div>
          </template>
          <div class="field">
            <label for="access-audit">{{ t('Режим аудита') }}</label>
            <select v-if="inherited" id="access-audit" class="control" name="can_audit" :value="inherited.auditMode" disabled>
              <option :value="inherited.auditMode">{{ t(auditModes[inherited.auditMode]) }}</option>
            </select>
            <select v-else id="access-audit" v-model="draft.auditMode" class="control" name="can_audit">
              <option v-for="(label,i) in auditModes" :key="i" :value="i">{{ t(label) }}</option>
            </select>
            <small v-if="inherited">{{ t('Параметры задаются в группе «{name}».',{name:inherited.name}) }}</small>
          </div>
          <div v-if="user && draft.id" class="field">
            <label for="access-key">{{ t('Ключ 2FA') }}</label>
            <select v-if="draft.hasKey" id="access-key" v-model="draft.removeOtp" class="control" name="delete2fa_sec" :disabled="!rights?.otpRemove">
              <option :value="false">{{ t('Оставить') }}</option>
              <option :value="true">{{ t('Удалить текущий ключ') }}</option>
            </select>
            <select v-else id="access-key" class="control" name="missing_sec" disabled><option>{{ t('Не задан') }}</option></select>
          </div>
          <div class="flags">
            <label class="inline"><input v-model="draft.enabled" type="checkbox" name="enabled">{{ t(user?'Учётная запись активна':'Группа активна') }}</label>
            <label v-if="mayPromote" class="inline" :title="t('Администратор может создавать и изменять пользователей и получает все права.')">
              <input v-model="draft.administrator" type="checkbox" name="is_admin" :disabled="!!inherited">{{ t('Администратор') }}
            </label>
            <label v-if="user && (editableStatus?.require2fa || draft.require2fa)" class="inline" :title="t('Требовать 2FA при входе.')">
              <input v-model="draft.require2fa" type="checkbox" name="req_2fa" :disabled="!editableStatus?.require2fa">{{ t('Требовать 2FA') }}
            </label>
            <label v-if="user && draft.passwordExpired!==undefined && (draft.id || editableStatus?.passwordExpired)" class="inline">
              <input v-model="draft.passwordExpired" type="checkbox" name="password_expired"
                     :disabled="!editableStatus?.passwordExpired || (hidesPassword && !draft.passwordExpired)">
              {{ t('Сменить пароль при входе') }}
            </label>
          </div>
          <div v-if="editableStatus?.blockedReason || draft.blockedReason" class="field">
            <label for="access-reason">{{ t('Причина блокировки') }}</label>
            <textarea id="access-reason" v-model="draft.blockedReason" class="control" name="blocked_reason" rows="2" maxlength="1024"
                      :readonly="!editableStatus?.blockedReason" aria-describedby="reason-help" />
            <small id="reason-help">{{ t(user?'Чтобы заблокировать вход, снимите флажок «Учётная запись активна».':'Чтобы заблокировать вход для всей группы, снимите флажок «Группа активна».') }}</small>
          </div>
        </fieldset>
        <template v-if="visibleFields.length || showLoginIps">
          <div class="vm-bar form-heading"><b id="sign-in-heading">{{ t('Параметры входа') }}</b>
            <span v-if="inherited">{{ t('Параметры задаются в группе «{name}».',{name:inherited.name}) }}</span>
          </div>
          <fieldset class="fields stacked login-fields" aria-labelledby="sign-in-heading" :disabled="busy || !!inherited">
            <div v-for="key in visibleFields" :key="key" class="field">
              <label :for="key">{{ t(loginFields[key].label) }}</label>
              <input :id="key" class="control" type="number" min="1" :max="loginFields[key].max" step="1" :name="key"
                     :value="shownLogin[key]??''" :disabled="!editableLogin.includes(key)" :aria-describedby="key+'-help'"
                     :placeholder="t(key==='max_bad_login_attempt'||key==='password_expiration_days'?'Общее значение':'Выкл.')"
                     @input="changeLogin(key,$event)">
              <small :id="key+'-help'">{{ t(loginHints[key],{max:loginFields[key].max}) }}</small>
            </div>
            <div v-if="showLoginIps" class="field">
              <label for="access-ips">{{ t('Разрешённые IP для входа') }}</label>
              <textarea v-if="inherited" id="access-ips" class="control" name="enable_login_ip" :value="inherited.loginIps"
                        :placeholder="t('Без ограничений')" disabled rows="2" aria-describedby="ips-help" />
              <textarea v-else id="access-ips" v-model="draft.loginIps" class="control" name="enable_login_ip" rows="2" maxlength="1024"
                        :placeholder="t('Без ограничений')" spellcheck="false" aria-describedby="ips-help" :readonly="!editableStatus?.loginIps" />
              <small id="ips-help">{{ t('IPv4 или CIDR, через запятую, пробел, точку с запятой или с новой строки') }}</small>
            </div>
          </fieldset>
        </template>
        <NativeSensorBindings v-if="directory?.sensorCatalog && rights?.bindings && draft.bindings"
          ref="bindingPanel" v-model="draft.bindings" :catalog="directory.sensorCatalog" :rights="rights.bindings"
          :inherited="inherited?.bindings" :group-name="inherited?.name" :busy="busy"/>
        <div v-else class="vm-bar hint">{{ t('Привязки сенсоров недоступны для редактирования.') }}</div>
        <details ref="rulePanel" class="cdr-rules">
          <summary class="vm-bar">
            <b>{{ t('Ограничения CDR') }}</b>
            <span v-if="inherited">{{ t('Параметры задаются в группе «{name}».',{name:inherited.name}) }}</span>
            <span v-if="!shownRules">{{ t('Условия недоступны для редактирования.') }}</span>
            <span v-else>{{ t(shownRules.ips || shownRules.numbers || shownRules.domains || shownRules.vlans
              ? shownRules.combine==='any'?'Любое условие (ИЛИ)':'Все условия (И)' : 'Фильтры IP, номеров, доменов и VLAN не заданы') }}</span>
          </summary>
          <fieldset v-if="shownRules" class="vm-bar fields" :disabled="busy || !!inherited">
            <label v-for="field in restrictionLists" :key="field.key" class="rule-list" :title="restrictionColumns[field.key]">
              {{ t(field.label) }}
              <textarea v-model="shownRules[field.key]" class="control" :name="restrictionColumns[field.key]"
                        spellcheck="false" :placeholder="field.example" maxlength="1024" rows="2"
                        :readonly="!editableRules.includes(field.key)"
                        :aria-invalid="!nativeRestrictions.shape[field.key].safeParse(shownRules[field.key]).success" />
            </label>
            <div class="rule-options">
              <label class="inline"><input v-model="shownRules.proxy" type="checkbox" name="ip_with_proxy"
                :disabled="!editableRules.includes('proxy') || !shownRules.ips.trim()">{{ t('Учитывать SIP-прокси') }}</label>
              <label class="inline"><input v-model="shownRules.combine" type="radio" name="ip_number_domain_or" value="all"
                :disabled="!editableRules.includes('combine')">{{ t('Все условия (И)') }}</label>
              <label class="inline"><input v-model="shownRules.combine" type="radio" name="ip_number_domain_or" value="any"
                :disabled="!editableRules.includes('combine')">{{ t('Любое условие (ИЛИ)') }}</label>
            </div>
            <span class="hint">{{ t('До 1024 символов в поле. Разделяйте значения запятыми, пробелами, точками с запятой или переносами строк. В номере и домене % заменяет любую последовательность символов, _ — один символ.') }}</span>
          </fieldset>
        </details>
        <details v-if="headerSources.some(headerVisible)" ref="headerPanel" class="cdr-rules">
          <summary class="vm-bar">
            <b>{{ t('Ограничения по SIP-заголовкам') }}</b>
            <span v-if="inherited">{{ t('Параметры задаются в группе «{name}».',{name:inherited.name}) }}</span>
            <span v-for="source in headerSources.filter(headerVisible)" :key="source">
              {{ source.toUpperCase() }} · {{ shownHeaders?.[source]?.length??'—' }}
            </span>
          </summary>
          <template v-for="source in headerSources.filter(headerVisible)" :key="source">
            <NativeHeaderRules v-if="shownHeaders?.[source] && directory" :label="t(headerLabels[source])"
              :fields="directory.headerCatalog[source]" :disabled="busy || !!inherited || !editableHeaders.includes(source)"
              :model-value="shownHeaders[source]!" @update:model-value="rows=>{ if(draft?.headerRules && !inherited) draft.headerRules[source]=rows }"/>
            <span v-else class="vm-bar failed">{{ t(headerLabels[source]) }} · {{ t('Условия недоступны для редактирования.') }}</span>
          </template>
        </details>
        <div class="vm-bar"><b> {{ t('Права') }}</b>
          <span v-if="inherited">{{ t('Права задаются в группе «{name}».',{name:inherited.name}) }}</span>
          <span v-else-if="promoted">{{ t('У администратора есть все права. Флаги ниже сохраняются, но не применяются.') }}</span>
          <span v-else-if="!user">{{ t('Изменения затронут участников группы.') }}</span>
        </div>
        <div class="vm-bar hint">{{ t('Флаги сохраняются в общей базе. Часть функций доступна только в оригинальном GUI.') }}</div>
        <div class="sections">
          <fieldset v-for="(keys,caption) in nativeGrantSections" :key="caption" class="grants" :disabled="busy || !!inherited || promoted">
            <legend>{{ t(caption) }}</legend>
            <label v-for="key in keys" :key="key" :title="key">
              <input v-if="inherited" type="checkbox" :name="key" :checked="inherited.grants.includes(key)">
              <input v-else v-model="draft.grants" type="checkbox" :name="key" :value="key">
              {{ t(nativeGrantNames[key]) }}
            </label>
          </fieldset>
          <fieldset class="grants" :disabled="busy || !!inherited || promoted">
            <legend>{{ t('Правила захвата') }}</legend>
            <label v-for="option in captureOptions" :key="option.bit" title="can_capture_rules">
              <input type="checkbox" name="can_capture_rules" :value="option.bit"
                     :checked="selectedCapture===1 || !!(selectedCapture & option.bit)"
                     @change="draft.captureRules=toggleCapture(draft.captureRules,option.bit)">
              {{ t(option.label) }}
            </label>
          </fieldset>
        </div>
      </div>
      <footer class="vm-bar">
        <button type="button" class="action push" :disabled="busy" @click="close">{{ t('Отмена') }}</button>
        <button class="action primary" :disabled="busy">{{ t('Сохранить') }}</button>
      </footer>
    </form>
    <div v-else class="vm-scroll">
      <NativePersonalOptions />
      <details v-if="identity?.nativeActions?.changePassword" class="personal-password">
        <summary class="vm-bar">{{ t('Сменить пароль') }}</summary>
        <AccountForm />
      </details>
      <details v-if="identity?.nativeActions?.otpSetup" class="personal-password">
        <summary class="vm-bar">{{ t('Двухфакторная аутентификация (2FA)') }}</summary>
        <NativeOtpSetup />
      </details>
      <p v-if="busy" class="vm-empty">{{ t('Загрузка…') }}</p>
      <p v-else-if="rows && !rows.length" class="vm-empty">{{ t('Нет записей') }}</p>
      <table v-else-if="rows?.length">
        <thead><tr><th>{{ t(user?'Логин':'Название') }}</th><th v-if="user">{{ t('Имя') }}</th><th v-if="user">{{ t('Почта') }}</th><th v-if="user">{{ t('Группа') }}</th>
          <th>{{ t('Статус') }}</th><th>{{ t('Права') }}</th><th>{{ t('Действия') }}</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td :data-label="t(user?'Логин':'Название')" :title="row.name"><span><b>{{ row.name }}</b>
                <small v-if="row.signIn?.length" class="auth-info">{{ row.signIn.join(' · ') }}</small>
              </span>
            </td>
            <td v-if="user" :data-label="t('Имя')" :title="row.fullName??''">{{ row.fullName || '—' }}</td>
            <td v-if="user" :data-label="t('Почта')" :title="row.email??''">{{ row.email || '—' }}</td>
            <td v-if="user" :data-label="t('Группа')">{{ group(row.group)?.name || '—' }}</td>
            <td :data-label="t('Статус')">
              <span>{{ t(row.enabled && group(row.group)?.enabled!==false?'Активна':'Заблокирована') }}
                <small v-if="row.factor" class="auth-info factor" :title="t(row.factor==='required'?'Пользователь настроит 2FA при следующем входе':'При входе в WebUI нужен код 2FA')">{{ t(factors[row.factor]) }}</small>
              </span>
            </td>
            <td :data-label="t('Права')">{{ row.administrator?t('Администратор'):rights?.complete?(row.grants.length+Number(!!row.captureRules))+' / '+(nativeGrantKeys.length+1):'—' }}</td>
            <td :data-label="t('Действия')">
              <span class="row-actions">
                <button v-if="user && directory?.canUnblock && !row.enabled && (!row.protected || row.administrator) && group(row.group)?.enabled!==false"
                        class="action unblock" :disabled="busy" :title="t('Разблокировать пользователя')"
                        :aria-label="t('Разблокировать пользователя')+' '+row.name" @click="unblock(row)"><LockOpen :size="14"/></button>
                <button v-if="rights?.edit && !row.protected" class="action" :disabled="busy" :aria-label="t('Изменить')+' '+row.name" @click="edit(row)"><Pencil :size="14"/></button>
                <button v-if="rights?.remove && !row.protected && (!user || row.name.toLowerCase()!=='admin')" class="action failed"
                        :disabled="busy" :aria-label="t('Удалить')+' '+row.name" :title="t('Удалить')" @click="prepareDelete(row)"><Trash2 :size="14"/></button>
                <span v-if="row.protected || (!rights?.edit && !rights?.remove)">{{ t('Только чтение') }}</span>
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.personal-password summary { cursor:pointer; font-weight:600 }
.push { margin-left:auto }
.auth-info { display:block; font-size:11px; line-height:15px; color:var(--ui-muted); overflow-wrap:anywhere; white-space:normal }
.factor { color:#8d4a08 }
.row-actions { display:flex; align-items:center; gap:4px }
.editor { display:flex; flex-direction:column; flex:1; min-height:0 }
.fields { align-items:end; padding:8px 10px }
.fields label { display:grid; gap:3px; width:215px; max-width:100% }
.fields textarea.control { height:46px; resize:vertical; min-height:34px }
.cdr-rules summary { cursor:pointer }
.cdr-rules summary::before { content:'▸' }
.cdr-rules[open] summary::before { content:'▾' }
.fields .rule-list { flex:1 1 200px; min-width:0 }
.rule-list textarea[aria-invalid=true] { border-color:#bd332a }
.rule-options { display:flex; flex:1 0 100%; gap:4px 16px; flex-wrap:wrap }
.rule-options label { width:auto }
.form-heading { background:var(--ui-heading); overflow-wrap:anywhere }
.form-heading b { color:var(--ui-label) }
.required { display:inline; margin:0; color:#b32024; font-weight:700 }
.stacked { display:grid; grid-template-columns:minmax(0,1fr); gap:5px; border-bottom:1px solid var(--ui-line) }
.field { display:grid; grid-template-columns:166px minmax(210px,310px) minmax(0,1fr); align-items:center; gap:3px 12px }
.stacked .field label { display:block; width:auto; color:var(--ui-label); font-weight:500 }
.field small { color:var(--ui-muted); font-size:12px; line-height:16px; overflow-wrap:anywhere }
.flags { display:flex; flex-wrap:wrap; gap:2px 16px; padding-left:178px }
.flags .inline { width:auto }
@container (max-width:760px) {
  .field { grid-template-columns:166px minmax(0,1fr) }
  .field small { grid-column:2 }
  .stacked { gap:9px }
}
@container (max-width:500px) {
  .field { grid-template-columns:minmax(0,1fr); row-gap:5px }
  .field small { grid-column:1 }
  .flags { padding-left:0 }
}
.fields .control { width:100%; min-width:0 }
fieldset { min-width:0; border:0 }
label { font-size:12px; cursor:pointer }
.fields .inline, .grants label { display:flex; align-items:center; gap:7px; min-height:29px }
input[type=checkbox] { width:14px; height:14px; accent-color:#215cd9; flex:none }
footer { border-top:1px solid var(--ui-line); background:var(--ui-toolbar) }
.hint { color:var(--ui-muted); overflow-wrap:anywhere }
.sections { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(270px,100%),1fr)); gap:8px 12px; padding:8px 10px }
.grants { margin:0; padding:0 }
.grants legend { width:100%; padding:4px 6px; background:var(--ui-heading); font-weight:600; color:var(--ui-label) }
.grants label { border-bottom:1px solid var(--ui-line) }
.grants:disabled { color:var(--ui-muted) }
table { width:100% }
td { overflow:hidden; text-overflow:ellipsis }
@container (max-width:500px) { .fields label { width:100% } }
</style>
