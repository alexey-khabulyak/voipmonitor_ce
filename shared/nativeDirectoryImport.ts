import { z } from 'zod'
import { codebookData, type CodebookKind } from './nativeCodebooks.ts'
import { directoryCsvColumns } from './nativeDirectoryCsv.ts'

export const csvFileLimit=512*1024
export const directoryImport=z.strictObject({
  revision:z.string().regex(/^[a-f0-9]{64}$/),
  csv:z.string().min(1).max(csvFileLimit),
})
export type DirectoryImport=z.infer<typeof directoryImport>

function invalid():never { throw new Error('Invalid directory CSV') }

// Parse exactly the GUI's semicolon dialect. Quoted cells may span lines.
// Excel's signed number literal is the only expression allowed here.
export function directoryRows(kind:CodebookKind, input:string) {
  if (input.length>csvFileLimit || new TextEncoder().encode(input).length>csvFileLimit) invalid()
  const columns=directoryCsvColumns[kind]
  const text=input.replace(/^\uFEFF/,'')
  const header=/^sep=;\r?\n([^\r\n]+)\r?\n/.exec(text)
  if (!header || header[1]!==columns.join(';')) invalid()
  const rows:string[][]=[]
  let pos=header[0].length
  while (pos<text.length) {
    if (text.startsWith('\r\n',pos)) { pos+=2; continue }
    if (text[pos]==='\n') { pos++; continue }
    const row:string[]=[]
    for (let i=0;i<columns.length;i++) {
      if (i && text[pos++]!==';') invalid()
      let value=''
      if (text[pos]==='"') {
        pos++
        while (true) {
          const end=text.indexOf('"',pos)
          if (end<0) invalid()
          value+=text.slice(pos,end)
          pos=end+1
          if (text[pos]!=='"') break
          value+='"'
          pos++
        }
      } else {
        const start=pos
        while (pos<text.length && !';\r\n'.includes(text[pos]!)) pos++
        value=text.slice(start,pos)
        if (/^="[+-]\d+"$/.test(value)) value=value.slice(2,-1)
        else if (value.includes('"')) invalid()
      }
      // A leading apostrophe inserted by formula protection is ambiguous.
      if (/^'?[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(value) && !/^(?:[+-]\d+|\+\d+%)$/.test(value)) invalid()
      row.push(value)
    }
    if (pos<text.length) {
      if (text[pos]==='\r') pos++
      if (text[pos++]!=='\n') invalid()
    }
    rows.push(row)
    if (rows.length>500) invalid()
  }
  if (!rows.length) invalid()
  return rows
}

function flag(value:string|undefined) {
  if (value==='1') return true
  if (value==='0' || value==='') return false
  invalid()
}

function key(value:string|undefined) {
  if (!value || !/^[1-9]\d{0,9}$/.test(value) || Number(value)>2147483647) invalid()
  return Number(value)
}

export function codebookRows(kind:CodebookKind, csv:string) {
  const ids=new Set<number>()
  const names=new Set<string>()
  return directoryRows(kind,csv).map(row=>{
    const [raw,name,members]=row
    const id=raw===''?undefined:key(raw)
    const note=row.at(-1)
    if (kind==='domain' && !/^[012]?$/.test(row[3]!)) invalid()
    const parsed=codebookData.safeParse({kind,name,members,note,
      ...(kind==='ip'?{trunk:flag(row[3]),server:flag(row[4]),sipHistory:flag(row[5])}
        :kind==='domain'?{side:Number(row[3])}:{})})
    if (!parsed.success || parsed.data.name!==name || parsed.data.members!==members ||
        (id && ids.has(id)) || names.has(parsed.data.name.toLowerCase())) invalid()
    if (id) ids.add(id)
    names.add(parsed.data.name.toLowerCase())
    return {id,data:parsed.data}
  })
}
