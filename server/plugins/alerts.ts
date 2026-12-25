import { tickNativeAlerts } from '../utils/native-alerts'

export default defineNitroPlugin(app => {
  let checking=false
  async function check() {
    if(checking) return
    checking=true
    try {
      await tickNativeAlerts(database(),Date.now())
    } catch (error) {
      console.error('Alert scheduler unavailable', (error as { code?: string }).code)
    } finally { checking=false }
  }
  const timer = setInterval(check, 15000)
  timer.unref()
  app.hooks.hook('close', () => { clearInterval(timer) })
  void check()
})
