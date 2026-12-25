import tailwindcss from '@tailwindcss/vite'
import Aura from '@primeuix/themes/aura'

export default defineNuxtConfig({
  compatibilityDate: '2026-01-01',
  ssr: false,
  nitro: { experimental: { websocket: true } },
  devtools: { enabled: false },
  telemetry: false,
  app: { head: { htmlAttrs: { lang: 'en' }, title: 'Call log · VoIPmonitor' } },
  modules: ['@primevue/nuxt-module'],
  primevue: {
    options: { theme: { preset: Aura, options: { darkModeSelector: false } } }
  },
  vite: { plugins: [tailwindcss()] },
  css: ['~/assets/main.css'],
  runtimeConfig: {
    public: { sensorTimezone: 'UTC' },
    trustedProxy: '',
    // Require an explicit NUXT_SITE_HOST for the reverse proxy and LAN preview.
    siteHost: '',
    cdrHeaders: '',
    geoipFile: '/var/lib/voipui/geoip/city.mmdb',
    dbHost: '127.0.0.1', dbPort: 3306, dbName: 'voipmonitor', dbUser: '',
    dbPassword: '', dbCa: '/etc/voipmonitor-ce/mysql-ca.pem', dbTls: 'disabled',
    dbAllowPublicKeyRetrieval: false,
  },
})
