<script setup lang="ts">
import { X } from '@lucide/vue'
const props=defineProps<{ report:{id:number,name:string|null,subject?:string|null} }>()
const emit=defineEmits<{close:[]}>()
const {t}=useUiLanguage()
const dialog=ref<HTMLDialogElement>()
const body=ref<HTMLDivElement>()
const loading=ref(true)
const failed=ref(false)
const controller=new AbortController()
onBeforeUnmount(()=>controller.abort())

// Parse into an inert template. Recreate only text and table structure, never
// transfer external URLs, attributes, scripts or styles from archived mail.
function display(html:string) {
  const source=document.createElement('template')
  source.innerHTML=html
  const allowed=new Set('p br div span b strong em i h1 h2 h3 h4 ol ul li table thead tbody tfoot tr td th caption pre hr'.split(' '))
  const skip=new Set(['style','script','noscript','iframe','object','form','svg','math','template','title'])
  const result=document.createDocumentFragment()
  let count=0,images=0
  function append(el:Node,target:Node,depth:number) {
    if (++count>250000 || depth>60) throw new RangeError()
    if (el.nodeType===Node.TEXT_NODE) target.appendChild(document.createTextNode(el.textContent || ''))
    if (!(el instanceof Element) || skip.has(el.localName)) return
    if (el.localName==='img') {
      if (++images>20) return
      // Only a locally embedded PNG. Never reuse arbitrary URLs or attributes.
      const src=el.getAttribute('src') || ''
      const payload=src.slice('data:image/png;base64,'.length)
      if (payload.length>=32 && payload.length%4===0 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(src)) {
        const bytes=Uint8Array.from(atob(payload.slice(0,32)),ch=>ch.charCodeAt(0))
        const header=new DataView(bytes.buffer)
        if (header.getUint32(12)!==0x49484452 || header.getUint32(16)>2048 || header.getUint32(20)>1200) return
        const image=document.createElement('img')
        image.alt=el.getAttribute('alt') || ''
        image.style.maxWidth='100%'
        image.src=src
        target.appendChild(image)
      }
      return
    }
    const next=allowed.has(el.localName) ? target.appendChild(document.createElement(el.localName)) : target
    for (const child of el.childNodes) append(child,next,depth+1)
  }
  for(const node of source.content.childNodes) append(node,result,0)
  if (!result.textContent?.trim() && !result.querySelector('img')) throw new Error()
  body.value?.replaceChildren(result)
}
onMounted(async()=>{
  dialog.value?.showModal()
  try {
    const data=await $fetch<{content:string}>('/api/native-report-archive',{
      query:{id:props.report.id},cache:'no-store',retry:0,signal:controller.signal,
    })
    if (!controller.signal.aborted) display(data.content)
  } catch { failed.value=true }
  finally { loading.value=false }
})
</script>

<template>
  <dialog ref="dialog" class="report-archive" aria-labelledby="archive-title" @cancel.prevent="emit('close')">
    <header>
      <strong id="archive-title">{{ report.subject || report.name || t('Отправленные отчёты') }}</strong>
      <button class="action" :aria-label="t('Закрыть')" @click="emit('close')"><X :size="15" /></button>
    </header>
    <p v-if="loading" role="status">{{ t('Загрузка…') }}</p>
    <p v-if="failed" role="alert">{{ t('Не удалось открыть сохранённый отчёт.') }}</p>
    <div ref="body" class="archive-body" />
  </dialog>
</template>

<style scoped>
.report-archive { padding: 0; width: min(940px,96vw); max-width: 96vw; max-height: 92dvh; margin: auto; border: 1px solid var(--ui-line); color: inherit; border-radius: 5px; box-shadow: 0 10px 40px #10274933; font-size: 12px }
.report-archive[open] { display: flex; flex-direction: column }
.report-archive::backdrop { background: #15294340 }
header { display: flex; flex: none; justify-content: space-between; align-items: center; gap: 6px; padding: 6px 9px; background: var(--ui-toolbar); border-bottom: 1px solid var(--ui-line) }
strong { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
p { margin: 10px }
.archive-body { padding: 10px; min-height: 0; overflow: auto; overflow-wrap: anywhere }
.archive-body :deep(table) { border-collapse: collapse; width: 100%; font-size: 12px }
.archive-body :deep(:is(td,th)) { border: 1px solid var(--ui-line); text-align: left; padding: 4px 6px; white-space: nowrap }
.archive-body :deep(th) { background: var(--ui-toolbar) }
.archive-body :deep(:is(h1,h2,h3,h4)) { font-size: 14px; margin: 6px 0 }
</style>
