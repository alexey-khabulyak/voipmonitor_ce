export function liveBudget() {
  let start=0,count=0
  return (input:string,now=Date.now())=>{
    if(input.length>16384 || Buffer.byteLength(input)>16384) return false
    if(now-start>=1000 || now<start) {start=now;count=0}
    return ++count<=64
  }
}

export function liveOwner(sessions:Iterable<{userId:string,audio?:unknown,capture?:unknown,accept:ReturnType<typeof liveBudget>}>,id:string) {
  let sockets=0,audio=0,captures=0,accept:ReturnType<typeof liveBudget>|undefined
  for(const entry of sessions) if(entry.userId===id) {
    sockets++
    if(entry.audio) audio++
    if(entry.capture) captures++
    accept=entry.accept
  }
  return {sockets,audio,captures,accept}
}
