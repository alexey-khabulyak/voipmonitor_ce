<script setup lang="ts">
const { t } = useUiLanguage()
const { identity, can } = useAccess()
const connection = useState<string>('connection')
const admin = can('users') || can('groups')
const title = computed(() => t(admin ? 'Пользователи и группы' : 'Моя учётная запись'))
useHead(() => ({ title: title.value + ' · VoIPmonitor' }))
onMounted(() => { connection.value = 'На связи' })
</script>

<template>
  <LazyNativeAccess v-if="admin" />
  <section v-else class="compact-ui vm-list access">
    <header class="vm-bar">
      <h1>{{ title }}</h1>
    </header>
    <div class="vm-scroll"><div class="credentials">
      <NativePersonalOptions />
      <p v-if="!identity?.nativeActions?.changePassword" class="vm-bar notice">{{ t('Учётная запись VoIPmonitor. Пароль и права доступа берутся из базы VoIPmonitor. Изменение профиля здесь недоступно.') }}</p>
      <AccountForm v-else />
      <NativeOtpSetup v-if="identity?.nativeActions?.otpSetup" />
    </div></div>
  </section>
</template>

<style scoped>
.credentials { max-width: 46rem; margin: auto; padding: 1rem; }
</style>
