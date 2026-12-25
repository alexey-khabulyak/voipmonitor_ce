import { z } from 'zod'

// Only operator-configured addresses for the legacy publisher.
const address=z.tuple([z.ipv4(),z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).pipe(z.int().max(65535))])
export function headerManagers(targets?:string,host?:string,port?:string) {
  const values=targets===undefined?[host+':'+(port||'5029')]:targets.split(',').map(s=>s.trim())
  if(values.length>32 || new Set(values).size!==values.length) throw Error('Invalid header managers')
  return values.map(value=>{
    const [host,port]=address.parse(value.split(':'))
    return {host,port}
  })
}

// One sensor may be named by host, as before. A list holds IPv4 addresses only.
export function captureManagers(targets?:string,host?:string,port?:string) {
  return targets ? headerManagers(targets) : [{host:host!,port:Number(port||5029)}]
}

export async function refreshManagers<T>(managers:T[],refresh:(manager:T)=>Promise<void>) {
  const replies=await Promise.allSettled(managers.map(async m=>refresh(m)))
  if(!replies.length || replies.some(r=>r.status==='rejected')) throw Error('Incomplete header reload')
}
