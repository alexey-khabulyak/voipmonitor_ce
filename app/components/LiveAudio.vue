<script setup lang="ts">
import { Headphones, Square, Volume2 } from '@lucide/vue'
import type { LiveCodec, AudioStop, AudioFrame } from '#shared/live'

const props = defineProps<{id:string, codec:LiveCodec}>()
const { t } = useUiLanguage()
const volume = ref(65)
const playing = ref(false)
const pending = ref(false)
const error = ref('')
const ready = computed(() => props.codec === 'PCMA' || props.codec === 'PCMU')
const notices: Record<AudioStop,string> = {
  unavailable:'Не удалось получить звук с сенсора.',
  silent:'Сенсор не передаёт звук. Проверьте RTP.',
  busy:'Достигнут лимит прослушиваний. Повторите позже.',
  disabled:'Прослушивание отключено на сенсоре.',
  unsupported:'Прослушивание доступно только для G.711.',
  ended:'Вызов завершён.', stopped:''
}
let context:AudioContext | undefined
let output:GainNode | undefined
let release:(()=>void) | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let next = 0

function stop(message='') {
  clearTimeout(timer)
  release?.()
  release = undefined
  output?.disconnect()
  output = undefined
  void context?.close().catch(()=>{})
  context = undefined
  pending.value = playing.value = false
  error.value = message
}
function receive(frame:AudioFrame) {
  if ('stop' in frame) { stop(notices[frame.stop]); return }
  if (!context || !output) return
  try {
    const bytes = Uint8Array.from(atob(frame.pcm), c=>c.charCodeAt(0))
    const pcm = new DataView(bytes.buffer)
    const buffer = context.createBuffer(1,bytes.length/2,8000)
    const samples = buffer.getChannelData(0)
    for (let i=0;i<samples.length;i++) samples[i] = pcm.getInt16(i*2,true)/32768
    const clock = context.currentTime
    if (next < clock) next = clock + 0.30
    if (next - clock < 1) {
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(output)
      source.start(next)
      next += buffer.duration
    }
    pending.value = false
    playing.value = true
    clearTimeout(timer)
    timer = setTimeout(()=>stop(notices.silent),10000)
  } catch { stop(notices.unavailable) }
}
async function start() {
  if (pending.value || playing.value || !ready.value) return
  pending.value = true
  error.value = ''
  let ctx:AudioContext | undefined
  try {
    context = ctx = new AudioContext()
    await ctx.resume()
    if (context !== ctx) return
    output = ctx.createGain()
    output.gain.value = volume.value/100
    output.connect(ctx.destination)
    next = 0
    release = requestLiveAudio(props.id,receive)
    timer = setTimeout(()=>stop(notices.unavailable),15000)
  } catch {
    if (context === ctx) stop(notices.unavailable)
  }
}
watch(volume,v => {
  if (output && context) output.gain.setTargetAtTime(v/100, context.currentTime,0.015)
})
watch(()=>props.codec,()=>stop())
onBeforeUnmount(()=>stop())
</script>

<template>
  <div class="live-audio">
    <template v-if="ready">
      <button v-if="pending || playing" class="action" @click="stop()"><Square :size="13"/>{{ t('Остановить') }}</button>
      <button v-else class="action primary" @click="start"><Headphones :size="14"/>{{ t('Слушать вживую') }}</button>
      <span class="codec">G.711 · {{ codec }}</span>
      <label><Volume2 :size="14"/><input type="range" min="0" max="100" v-model.number="volume" :aria-label="t('Громкость')">{{ volume }}%</label>
      <span role="status" v-if="pending || playing" :class="{ answered:playing }">{{ t(pending ? 'Получаем звук…' : 'Идёт прослушивание') }}</span>
      <span role="alert" v-if="error" class="failed">{{ t(error) }}</span>
    </template>
    <span v-else>{{ t(codec === 'no-rtp' ? 'Ожидание RTP для прослушивания.' : notices.unsupported) }}</span>
  </div>
</template>

<style scoped>
.live-audio,label { display:flex; align-items:center; flex-wrap:wrap; gap:5px 10px }
.live-audio { background:var(--ui-toolbar); border-bottom:1px solid var(--ui-line); padding:5px 10px; color:var(--ui-muted) }
label { gap:5px; font-variant-numeric:tabular-nums }
input { width:104px; accent-color:#2161bf }
[role=status] { font-weight:600 }
@media(max-width:500px) { .action { min-height:34px } }
</style>
