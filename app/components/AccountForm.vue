<script setup lang="ts">
import { KeyRound } from '@lucide/vue'
const props=defineProps<{reloginName?:string,external?:'remote'|'google'|'microsoft',oidc?:('google'|'microsoft')[]}>()
const providerNames={remote:'Shibboleth / REMOTE_USER',google:'Google',microsoft:'Microsoft'}
async function directLogin(provider:'google'|'microsoft') {
  error.value=''
  changingIdentity.value=true
  try {
    const result=await $fetch('/api/auth',{method:'POST',body:{action:'oidc',provider},retry:0})
    if (!('url' in result) || !result.url) throw new Error()
    location.assign(result.url)
  } catch {
    changingIdentity.value=false
    error.value='Внешний вход недоступен. Проверьте доступ к профилю.'
  }
}
async function externalLogin() {
  error.value=''
  try { await accountAction({action:'external'}) }
  catch { error.value='Внешний вход недоступен. Проверьте доступ к профилю.' }
}
const { identity } = useAccess()
const { t } = useUiLanguage()
const expired = ref(false)
const change = computed(() => expired.value || (!!identity.value))
const title = computed(() => t(change.value ? 'Сменить пароль' : props.reloginName ? 'Повторный вход' : 'Войти'))
const name = ref(props.reloginName ?? '')
const password = ref('')
const current = ref('')
const repeat = ref('')
// The stock GUI asks for the 2FA code together with the password. Here the field appears once the password is accepted.
const otp = ref('')
const needOtp = ref(false)
const otpField = ref<HTMLInputElement>()
// Required 2FA without a key. The stock GUI opens its setup dialog after sign-in, here the key is stored during sign-in.
const setupKey = ref('')
const error = ref(!identity.value && useRoute().query.signin==='failed' ? 'Внешний вход недоступен. Проверьте доступ к профилю.' : '')
async function quit() {
  error.value=''
  try { await accountAction({action:'logout'}) }
  catch { error.value='Не удалось выйти. Повторите попытку.' }
}
async function submit() {
  if (change.value && password.value !== repeat.value) {
    error.value = 'Пароли не совпадают.'
    return
  }
  error.value = ''
  try {
    const factor:Record<string,unknown> = setupKey.value ? { setup: { key: setupKey.value, code: otp.value.trim() } } :
      needOtp.value ? { otp: otp.value.trim() } : {}
    if (expired.value) await accountAction({ action:'renew', name:name.value.trim(), current:current.value, password:password.value, ...factor })
    else if (change.value) await accountAction({ action: 'password', current: current.value, password: password.value, ...factor })
    else await accountAction({ action: 'login', name: name.value.trim(), password: password.value, ...factor, })
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode
    if (status===428 && !change.value) {
      expired.value=true
      // The form below asks for the current password again, and a code lives for 30 seconds.
      current.value=''
      password.value=''
      otp.value=''
      // The new key has just been stored. The renewal below needs a code of it.
      if (setupKey.value) { setupKey.value=''; needOtp.value=true }
      return
    }
    if (status===426 && !change.value) {
      setupKey.value=newOtpKey()
      otp.value=''
      nextTick(()=>otpField.value?.focus())
      return
    }
    if (status===422) {
      if (setupKey.value) error.value='Код для нового ключа не принят. Проверьте код и время на устройстве.'
      else if (needOtp.value) error.value='Код 2FA не принят. Проверьте код и время на устройстве.'
      if (!setupKey.value) needOtp.value=true
      otp.value=''
      nextTick(()=>otpField.value?.focus())
      return
    }
    error.value = status===400 && change.value ? 'Новый пароль должен отличаться от текущего и соответствовать требованиям администратора.' :
      status === 429 ? 'Слишком много попыток. Повторите через минуту.' :
      status === 503 ? 'Служба входа временно недоступна.' :
      status === 401 ? 'Проверьте учётные данные.' : 'Запрос не выполнен. Обновите страницу.'
  }
}
</script>

<template>
  <form class="account compact-ui" @submit.prevent="submit">
    <h1><KeyRound :size="16" />{{ title }}</h1>
    <p v-if="expired" class="expiry">{{ name }} · {{ t('Срок действия пароля истёк. Введите текущий пароль и задайте новый.') }}</p>
    <p v-else-if="props.reloginName">{{ t('Сеанс приостановлен из-за бездействия. Введите пароль для продолжения.') }}</p>
    <p v-if="change">{{ t('После смены пароля войдите заново на всех устройствах.') }}</p>
    <label v-if="!change">{{ t('Логин') }}
      <input v-model="name" :readonly="!!props.reloginName" class="control" required maxlength="256" autocomplete="username">
    </label>
    <label v-else>{{ t('Текущий пароль') }}
      <input v-model="current" type="password" required class="control" autocomplete="current-password">
    </label>
    <label>{{ t(change ? 'Новый пароль' : 'Пароль') }}
      <input v-model="password" class="control" type="password" :autocomplete="change ? 'new-password' : 'current-password'" required :minlength="change ? 12 : 1" maxlength="128">
    </label>
    <template v-if="change">
      <small>{{ t('От 12 до 128 символов') }}</small>
      <label>{{ t('Повторите пароль') }}
        <input v-model="repeat" type="password" class="control" required autocomplete="new-password" maxlength="128">
      </label>
    </template>
    <template v-if="setupKey">
      <p>{{ t('Для учётной записи требуется двухфакторная аутентификация.') }} {{ t('Отсканируйте QR-код в приложении 2FA, например Google Authenticator, или введите ключ вручную. Сохраните ключ на случай потери телефона.') }}</p>
      <OtpKey v-model="setupKey" :login="name.trim()" :disabled="changingIdentity" />
      <label>{{ t('Код 2FA для нового ключа') }}
        <input ref="otpField" v-model="otp" class="control" required name="verifycode2fa" inputmode="numeric" autocomplete="off" maxlength="7" pattern="[0-9 ]{6,7}">
      </label>
    </template>
    <label v-else-if="needOtp">{{ t('Код 2FA') }}
      <input ref="otpField" v-model="otp" class="control" required name="code2fa" inputmode="numeric" autocomplete="one-time-code" maxlength="7" pattern="[0-9 ]{6,7}">
    </label>
    <p v-if="needOtp && !setupKey && !error">{{ t('Введите код из приложения 2FA.') }}</p>
    <p v-if="error" class="failed" role="alert">{{ t(error) }}</p>
    <div v-if="props.reloginName || expired" class="relogin-buttons">
      <button type="button" class="action" :disabled="changingIdentity" @click="quit">{{ t('Выйти') }}</button>
      <button type="submit" class="action primary" :disabled="changingIdentity">{{ expired ? title : t('Войти') }}</button>
    </div>
    <button v-else class="action primary" :disabled="changingIdentity">{{ title }}</button>
    <button v-if="props.external && !change" type="button" class="action" :disabled="changingIdentity" @click="externalLogin">
      {{ t('Войти через {provider}',{provider:providerNames[props.external]}) }}
    </button>
    <template v-if="!change">
      <button v-for="provider in props.oidc" :key="provider" type="button" class="action" :disabled="changingIdentity" @click="directLogin(provider)">
        {{ t('Войти через {provider}',{provider:providerNames[provider]}) }}
      </button>
    </template>
  </form>
</template>

<style scoped>
.account { display:grid; gap:10px; padding:16px; max-width:370px; width:100%; background:white; border:1px solid var(--ui-line); border-radius:5px; font-size:12px }
.relogin-buttons { display:flex; gap:6px; justify-content:flex-end }
.account .expiry { overflow-wrap:anywhere }
.account input { min-width:0 }
.account h1 { display:flex; gap:6px; align-items:center; font-size:15px; font-weight:650 }
.account label { display:grid; gap:3px; font-size:12px }
.account p, .account small { color:var(--ui-muted); font-size:12px }
.account p.failed { color:#bb3447 }
.account small { margin-top:-8px }
.account .control, .account .action { height:33px }
</style>
