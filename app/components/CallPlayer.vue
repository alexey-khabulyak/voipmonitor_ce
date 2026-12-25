<script setup lang="ts">
import { Pause, Play, Volume2, VolumeX } from '@lucide/vue'
import { audioTime, skipTarget, type Waveform } from '~/lib/waveform'

const props = defineProps<{ src: string, wav: Blob, order: string }>()
const { t, locale } = useUiLanguage()
const audio = ref<HTMLAudioElement>()
const panel = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const wave = shallowRef<Waveform | null>()
const playing = ref(false)
const failed = ref(false)
const position = ref(0)
const length = ref(0)
const speed = ref(1)
const volume = ref(1)
const muted = ref(false)
const skip = ref(false)
const channel = ref(-1)
const channelError = ref(false)
const stereo = computed(() => wave.value?.peaks.length === 2)
const mapped = computed(() => props.order === 'AB' || props.order === 'BA')
const labels = computed(() => mapped.value ? props.order.split('') : [t('Левый'), t('Правый')])
const options = computed(() => mapped.value && props.order === 'BA' ? [1, 0] : [0, 1])
let worker: Worker | undefined
let observer: ResizeObserver | undefined
let context: AudioContext | undefined
let source: MediaElementAudioSourceNode | undefined
let splitter: ChannelSplitterNode | undefined
let animation = 0

function draw() {
  const el = canvas.value
  if (!el || !wave.value || !el.clientWidth) return
  const { peaks, gaps, seconds } = wave.value
  const ratio = window.devicePixelRatio || 1
  const w = el.width = Math.round(el.clientWidth * ratio)
  const h = el.height = Math.round(el.clientHeight * ratio)
  const ctx = el.getContext('2d')
  if (!ctx) return
  if (skip.value) {
    ctx.fillStyle = '#e5e9f0'
    for (const gap of gaps) ctx.fillRect(gap.start * w / seconds, 0, (gap.end - gap.start) * w / seconds, h)
  }
  // Keep A above B even when the WAV stores the B channel first.
  const sides = stereo.value ? options.value : [0]
  sides.forEach((side, row) => {
    const samples = peaks[side]!
    const center = (row + 0.5) * h / peaks.length
    const radius = h / peaks.length / 2 - 2 * ratio
    ctx.fillStyle = row === 1 ? '#0c846f' : '#2765bd'
    ctx.globalAlpha = channel.value < 0 || channel.value === side ? 1 : 0.22
    for (let x = 0; x < w; x++) {
      let high = 0
      const end = Math.ceil((x + 1) * samples.length / w)
      for (let i = Math.floor(x * samples.length / w); i < end; i++) high = Math.max(high, samples[i] ?? 0)
      const amplitude = Math.max(ratio / 2, Math.sqrt(high / 32768) * radius)
      ctx.fillRect(x, center - amplitude, 1, amplitude * 2)
    }
  })
}
watch([channel, skip], draw)

function analyzed(result: Waveform | null) {
  worker?.terminate()
  worker = undefined
  wave.value = result
  nextTick(() => {
    draw()
    panel.value?.parentElement?.scrollIntoView({ block: 'nearest' })
  })
}

function updateTime() {
  const el = audio.value
  if (!el) return
  if (skip.value && playing.value && !el.seeking && wave.value) {
    const target = skipTarget(wave.value.gaps, el.currentTime)
    if (target != null) el.currentTime = target
  }
  position.value = el.currentTime
}
function tick() {
  updateTime()
  if (playing.value) animation = requestAnimationFrame(tick)
}
function playback(active: boolean) {
  cancelAnimationFrame(animation)
  playing.value = active
  tick()
}
function seek(value: number) {
  if (!audio.value || !length.value) return
  audio.value.currentTime = Math.min(length.value, Math.max(0, value))
  updateTime()
}
function metadata() {
  const el = audio.value!
  length.value = Number.isFinite(el.duration) ? el.duration : 0
  el.playbackRate = speed.value
}
async function toggle() {
  const el = audio.value
  if (!el) return
  if (!el.paused) return el.pause()
  try {
    if (context?.state === 'suspended') await context.resume()
    if (el.ended) el.currentTime = 0
    await el.play()
  } catch {
    // A mobile autoplay restriction still leaves the explicit play button available.
    if (el.error) failed.value = true
  }
}
watch(speed, value => { if (audio.value) audio.value.playbackRate = value })
watch([volume, muted], () => {
  if (!audio.value) return
  audio.value.volume = volume.value
  audio.value.muted = muted.value
})

async function select(index: number) {
  if (!audio.value || index === channel.value) return
  try {
    context ??= new AudioContext()
    if (context.state === 'suspended') await context.resume()
    if (!audio.value) return
    splitter ??= context.createChannelSplitter(2)
    source ??= context.createMediaElementSource(audio.value)
    source.disconnect()
    splitter.disconnect()
    if (index < 0) source.connect(context.destination)
    else {
      source.connect(splitter)
      splitter.connect(context.destination, index)
    }
    channel.value = index
  } catch {
    channelError.value = true
    if (source && context) {
      source.disconnect()
      source.connect(context.destination)
    }
    channel.value = -1
  }
}

onMounted(() => {
  void toggle()
  observer = new ResizeObserver(draw)
  observer.observe(canvas.value!)
  try {
    worker = new Worker(new URL('../workers/audio.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => analyzed(data)
    worker.onerror = () => analyzed(null)
    worker.postMessage(props.wav)
  } catch { analyzed(null) }
})
onBeforeUnmount(() => {
  worker?.terminate()
  observer?.disconnect()
  cancelAnimationFrame(animation)
  audio.value?.pause()
  source?.disconnect()
  splitter?.disconnect()
  void context?.close()
})
</script>

<template>
  <div ref="panel" class="player" role="group" :aria-label="t('Запись разговора')">
    <audio ref="audio" :src="src" @play="playback(true)" @pause="playback(false)" @timeupdate="updateTime"
           @durationchange="metadata" @error="failed = true" />
    <div v-if="failed" class="failed" role="alert">{{ t('Не удалось воспроизвести WAV в браузере.') }}</div>
    <template v-else>
      <div class="transport">
        <button class="action primary play" :aria-label="playing ? t('Пауза') : t('Слушать')" @click="toggle">
          <Pause v-if="playing" :size="14" /><Play v-else :size="14" />
        </button>
        <span class="time">{{ audioTime(position) }} <span>/ {{ audioTime(length) }}</span></span>
        <select v-model="speed" class="control rate" :aria-label="t('Скорость воспроизведения')" :title="t('Скорость воспроизведения')">
          <option v-for="r in [0.5, 0.75, 1, 1.25, 1.5, 2]" :key="r" :value="r">{{ r.toLocaleString(locale) }}×</option>
        </select>
        <div class="volume">
          <button :aria-label="muted ? t('Включить звук') : t('Выключить звук')" @click="muted = !muted">
            <VolumeX v-if="muted || !volume" :size="15" /><Volume2 v-else :size="15" />
          </button>
          <input v-model.number="volume" :aria-label="t('Громкость')" type="range" min="0" max="1" step="0.01" @input="muted = false">
        </div>
      </div>
      <div class="strip">
        <div v-if="stereo" class="labels" aria-hidden="true">
          <span v-for="side in options" :key="side">{{ labels[side] }}</span>
        </div>
        <div class="timeline" :class="{ single: !stereo, plain: !wave }">
          <canvas ref="canvas" aria-hidden="true" />
          <div class="elapsed" :style="{ width: (length ? position / length * 100 : 0) + '%' }" />
          <input type="range" min="0" :max="length" step="0.01" :value="position" :disabled="!length"
                 :aria-label="t('Позиция в записи')" :aria-valuetext="audioTime(position)"
                 @input="seek(($event.target as HTMLInputElement).valueAsNumber)"
                 @keydown.left.prevent="seek(position - 1)" @keydown.right.prevent="seek(position + 1)">
        </div>
      </div>
      <div v-if="wave" class="options">
        <div v-if="stereo && !channelError" class="channels" role="group" :aria-label="t('Каналы записи')">
          <button :aria-pressed="channel < 0" @click="select(-1)">{{ t('Оба') }}</button>
          <button v-for="side in options" :key="side" :aria-pressed="channel === side" @click="select(side)">{{ labels[side] }}</button>
        </div>
        <span v-else>{{ channelError ? t('Разделение каналов недоступно') : t('Моно') }}</span>
        <label :title="t('Паузы от 0,8 с одновременно во всех каналах')">
          <input v-model="skip" type="checkbox" :disabled="!wave.gaps.length"> {{ t('Пропускать тишину') }}
        </label>
      </div>
      <div v-else role="status">{{ wave === null ? t('Анализ доступен для моно и стерео WAV PCM 16 бит.') : t('Анализ записи…') }}</div>
    </template>
  </div>
</template>

<style scoped>
.player { flex: 1 0 100%; min-width: 0; order: 1; background: white; border: 1px solid var(--ui-line); padding: 6px 8px; font-size: 12px; color: var(--ui-muted) }
.transport, .volume, .options, .channels, label, .strip { display: flex; align-items: center }
.transport, .options { gap: 5px 8px; flex-wrap: wrap }
.player .play, .volume button { width: 28px; height: 28px; padding: 0; display: grid; place-content: center; flex: none }
.volume { margin-left: auto }
.volume input { width: 74px; height: 22px }
input { accent-color: #215cd9; cursor: pointer }
.time { color: #17243b; font-weight: 600 }
.time span { font-weight: 400; color: var(--ui-muted) }
.player .rate { width: auto; padding: 0 4px }
.strip { margin: 6px 0; background: #f7f9fc; border: 1px solid var(--ui-line) }
.labels { display: grid; font-size: 11px; color: var(--ui-label); padding: 0 6px; text-align: center; line-height: 31px }
.timeline { position: relative; flex: 1; min-width: 0; height: 62px }
.timeline.single { height: 42px }
.timeline.plain { height: 20px }
.timeline > * { position: absolute; inset: 0; height: 100%; width: 100% }
.elapsed { border-right: 2px solid #1346aa; background: #2a6aed14 }
.timeline input { opacity: 0; margin: 0; cursor: crosshair }
.timeline:focus-within { outline: 2px solid #75a8ff; outline-offset: 0 }
.channels { border: 1px solid var(--ui-line); border-radius: 4px }
.channels button { padding: 0 8px; height: 24px; min-width: 30px }
.channels button + button { border-left: 1px solid var(--ui-line) }
.channels button:hover, .volume button:hover { background: var(--ui-toolbar) }
.channels button[aria-pressed=true] { background: #e4efff; color: #164dbd; font-weight: 600 }
label { margin-left: auto; font-size: inherit; gap: 5px; font-weight: 500; cursor: pointer }
label:has(:disabled) { color: var(--ui-muted); opacity: .8 }
@container call-window (max-width: 520px) {
  .player { padding: 5px }
  .player .play, .player .rate, .volume button { height: 34px }
  .player .play, .volume button { width: 34px }
  .channels button { min-width: 34px; height: 32px }
  .transport, .options { gap: 4px }
  .volume input { width: 52px }
  label { min-height: 32px }
}
@container call-window (max-width: 355px) {
  .volume input { width: 36px }
}
</style>
