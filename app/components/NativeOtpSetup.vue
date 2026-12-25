<script setup lang="ts">
import { ShieldCheck } from '@lucide/vue'
// Stock GUI: User Settings → Change User Auth → Set / Change Two Factor Authentication (2FA).
const { identity }=useAccess()
const { t }=useUiLanguage()
const enrolled=computed(()=>identity.value?.nativeActions?.otpSetup==='change')
const current=ref('')
const currentCode=ref('')
const key=ref(newOtpKey())
const code=ref('')
const error=ref('')
async function submit() {
  error.value=''
  try {
    await accountAction({action:'otp',current:current.value,key:key.value,code:code.value.trim(),
      ...(enrolled.value ? {otp:currentCode.value.trim()} : {})})
  } catch(e) {
    const status=(e as {statusCode?:number}).statusCode
    error.value=status===401 ? 'Проверьте текущий пароль.' :
      status===422 ? 'Текущий код 2FA не принят. Проверьте код и время на устройстве.' :
      status===409 ? 'Код для нового ключа не принят. Проверьте код и время на устройстве.' :
      status===429 ? 'Слишком много попыток. Повторите через минуту.' :
      status===503 ? 'Служба входа временно недоступна.' :
      status===403 ? 'Недостаточно прав для этого изменения.' : 'Запрос не выполнен. Обновите страницу.'
  }
}
</script>

<template>
  <form class="otp-setup compact-ui" @submit.prevent="submit">
    <h1><ShieldCheck :size="16" />{{ t(enrolled ? 'Сменить ключ 2FA' : 'Настроить 2FA') }}</h1>
    <p>{{ t('Отсканируйте QR-код в приложении 2FA, например Google Authenticator, или введите ключ вручную. Сохраните ключ на случай потери телефона.') }}</p>
    <OtpKey v-model="key" :login="identity?.name ?? ''" :disabled="changingIdentity" />
    <label>{{ t('Текущий пароль') }}
      <input v-model="current" type="password" required class="control" autocomplete="current-password" maxlength="128">
    </label>
    <label v-if="enrolled">{{ t('Текущий код 2FA') }}
      <input v-model="currentCode" class="control" required name="code2fa" inputmode="numeric" autocomplete="one-time-code" maxlength="7" pattern="[0-9 ]{6,7}">
    </label>
    <label>{{ t('Код 2FA для нового ключа') }}
      <input v-model="code" class="control" required name="verifycode2fa" inputmode="numeric" autocomplete="off" maxlength="7" pattern="[0-9 ]{6,7}">
    </label>
    <p>{{ t('После сохранения войдите заново на всех устройствах. При входе потребуется код нового ключа.') }}</p>
    <p v-if="error" class="failed" role="alert">{{ t(error) }}</p>
    <button class="action primary" :disabled="changingIdentity">{{ t('Сохранить') }}</button>
  </form>
</template>

<style scoped>
.otp-setup { display:grid; gap:10px; padding:16px; max-width:370px; width:100%; background:white; border:1px solid var(--ui-line); border-radius:5px; font-size:12px }
.otp-setup h1 { display:flex; gap:6px; align-items:center; font-size:15px; font-weight:650 }
.otp-setup label { display:grid; gap:3px; font-size:12px }
.otp-setup p { color:var(--ui-muted); font-size:12px }
.otp-setup p.failed { color:#bb3447 }
.otp-setup input { min-width:0 }
.otp-setup .control, .otp-setup > .action { height:33px }
</style>
