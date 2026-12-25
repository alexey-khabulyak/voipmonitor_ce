import type { Ref } from 'vue'
import type { Identity } from '#shared/access'

type Prompt={activity:number, finish:(reason:string|null)=>void}
const promptKey:InjectionKey<Ref<Prompt|null>>=Symbol('auditPrompt')

export function provideAuditPrompt() {
  const prompt=shallowRef<Prompt|null>(null)
  provide(promptKey,prompt)
  onBeforeUnmount(()=>prompt.value?.finish(null))
  return prompt
}

export function useAuditReason() {
  const {identity}=useAccess()
  const prompt=inject(promptKey)!
  function reason(activity:number,signal?:AbortSignal):Promise<string|null> {
    if(signal?.aborted || prompt.value) return Promise.resolve(null)
    if(!requiresAuditReason(identity.value)) return Promise.resolve('')
    return new Promise(resolve=>{
      const abort=()=>finish(null)
      function finish(value:string|null) {
        signal?.removeEventListener('abort',abort)
        if(prompt.value?.finish===finish) prompt.value=null
        resolve(value)
      }
      prompt.value={activity,finish}
      signal?.addEventListener('abort',abort,{once:true})
    })
  }
  return reason
}
export function auditHeaders(reason:string):Record<string,string> {
  return reason ? {'x-audit-reason':encodeURIComponent(reason)} : {}
}
function requiresAuditReason(identity:Identity|null|undefined) {
  return identity?.provider==='voipmonitor' && identity.nativeActions?.auditMode===1
}
