import { createError,isError } from 'h3'

export function webFileBatch(deadline:number) {
  const missing:string[]=[]
  let total=0,skipped=false
  async function collect(id:string,run:(accept:(chunks:AsyncIterable<Buffer>,missing?:string)=>Promise<void>)=>Promise<unknown>) {
    const part:Buffer[]=[]
    let absent:string|undefined
    try {
      await run(async(chunks,stream)=>{
        absent=stream
        for await(const chunk of chunks) {
          if(Date.now()>=deadline) throw createError({statusCode:504})
          total+=chunk.length
          if(total>64*1024*1024) throw createError({statusCode:413})
          if(chunk.length) part.push(chunk)
        }
      })
    } catch(error) {
      if(!isError(error) || error.statusCode!==404 || part.length) throw error
    }
    if(Date.now()>=deadline) throw createError({statusCode:504})
    if(!part.length) {
      missing.push(id+':all')
      skipped=true
      return
    }
    if(absent) missing.push(id+':'+absent)
    return Buffer.concat(part)
  }
  return {collect,missing,skipped:()=>skipped}
}
