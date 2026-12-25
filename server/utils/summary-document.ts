import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type { PDFDocument } from '@napi-rs/canvas'
import type { ReportFilters, ReportTable } from '../../shared/reports.ts'
import { wallTime } from '../../shared/wallTime.ts'
import { translate, type UiLanguage } from '../../shared/i18n.ts'

// Nitro rewrites import.meta.url to /_entry.js. The service runs from the
// release root so Node resolves the native binding beside server/index.mjs.
const localRequire = createRequire(resolve('server/index.mjs'))
let canvas: typeof import('@napi-rs/canvas') | undefined
export function reportGraphics() {
  if (!canvas) {
    const lib = localRequire('@napi-rs/canvas') as typeof import('@napi-rs/canvas')
    const path = localRequire.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf')
    if (!lib.GlobalFonts.registerFromPath(path,'ReportSans')) throw new Error('Report font unavailable')
    canvas = lib
  }
  return canvas
}

function escapeHtml(text:string) {
  return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
}

// A plain table of strings with any number of columns: heading line, rows, pages of 48 rows in PDF.
export function tableDocument(format:'html'|'pdf'|'png', title:string, subtitle:string, table:{headings:string[],lines:string[][]}) {
  if (format==='html') {
    const cells=(values:string[],cell:'th'|'td')=>'<tr>'+values.map(value=>'<'+cell+'>'+escapeHtml(value)+'</'+cell+'>').join('')+'</tr>'
    const body='<!doctype html><html lang="en"><meta charset="utf-8"><title>'+escapeHtml(title)+'</title>'+
      '<style>body{font:14px sans-serif;color:#213951;margin:24px}h1{font-size:20px;overflow-wrap:anywhere}'+
      'table{border-collapse:collapse;width:100%}td,th{padding:6px 10px;text-align:right;border-bottom:1px solid #dae2eb}'+
      'td:first-child,th:first-child{text-align:left}thead{background:#e2ebf5}</style>'+
      '<h1>'+escapeHtml(title)+'</h1><p>'+escapeHtml(subtitle)+'</p><table><thead>'+cells(table.headings,'th')+
      '</thead><tbody>'+table.lines.map(row=>cells(row,'td')).join('')+'</tbody></table></html>'
    return {format,contentType:'text/html; charset=utf-8',body}
  }
  const {createCanvas,PDFDocument}=reportGraphics()
  const width=1100, perPage=48, height=(n:number)=>132+n*28
  // The first column holds the label, the rest share what is left.
  const count=table.headings.length, first=count>1 ? Math.max(220,Math.round((width-48)*0.3)) : width-48
  const step=count>1 ? (width-48-first)/(count-1) : 0
  const right=(i:number)=>i ? 24+first+step*i : 24+first
  function page(ctx:ReturnType<PDFDocument['beginPage']>, start:number, rows:number, pages:number) {
    ctx.fillStyle='#fff'
    ctx.fillRect(0,0,width,height(rows))
    ctx.fillStyle='#203a56'
    ctx.font='21px ReportSans'
    ctx.textAlign='left'
    ctx.fillText(title,24,36,width-150)
    ctx.font='14px ReportSans'
    ctx.fillText(subtitle,24,62,width-48)
    ctx.textAlign='right'
    ctx.fillText((1+start/perPage)+' / '+pages,width-24,36)
    const line=(values:string[],y:number,background:string)=>{
      ctx.fillStyle=background
      ctx.fillRect(16,y,width-32,28)
      ctx.fillStyle='#203a56'
      values.forEach((value,i)=>{
        ctx.textAlign=i?'right':'left'
        ctx.fillText(value,i?right(i):24,y+19,(i?step:first)-10)
      })
    }
    line(table.headings,80,'#dce8f4')
    for(let i=0;i<rows;i++) line(table.lines[start+i]!,108+i*28,i%2?'#fff':'#f5f8fb')
  }
  if (format==='png') {
    const image=createCanvas(width,height(table.lines.length))
    page(image.getContext('2d'),0,table.lines.length,1)
    return {format,contentType:'image/png',body:image.toBuffer('image/png')}
  }
  const pdf=new PDFDocument({title})
  const pages=Math.max(1,Math.ceil(table.lines.length/perPage))
  for(let i=0;i<pages;i++) {
    const ctx=pdf.beginPage(width,height(perPage))
    page(ctx,i*perPage,Math.max(0,Math.min(perPage,table.lines.length-i*perPage)),pages)
    pdf.endPage()
  }
  return {format,contentType:'application/pdf',body:pdf.close()}
}

export function summaryDocument(format:'html'|'pdf'|'png', title:string, filters:ReportFilters, table:ReportTable,
                                language:UiLanguage, zone:string) {
  const stamp=(date:string)=>wallTime(Date.parse(date),zone).replace('T',' ')
  const sip=filters.sip==='all'?translate(language,'Все ответы SIP'):'SIP '+filters.sip+'xx'
  const period=stamp(filters.from)+' – '+stamp(filters.to)+' ('+zone+') · '+sip
  const number=new Intl.NumberFormat(language,{maximumFractionDigits:2})
  const rows=table.rows.map(row=>row.values.map(v=>typeof v==='number'?number.format(v):v??'—'))
  if (format==='html') {
    const cells=(values:string[],cell:'th'|'td')=>'<tr>'+values.map(value=>
      '<'+cell+'>'+escapeHtml(value)+'</'+cell+'>').join('')+'</tr>'
    const body='<!doctype html><html lang="'+language+'"><meta charset="utf-8"><title>'+escapeHtml(title)+'</title>'+
      '<style>body{font:14px sans-serif;color:#213951;margin:24px}h1{font-size:20px;overflow-wrap:anywhere}'+
      'table{border-collapse:collapse;width:100%}td,th{padding:6px 10px;text-align:right;border-bottom:1px solid #dae2eb}'+
      'td:first-child,th:first-child{text-align:left}thead{background:#e2ebf5}tbody tr:first-child{background:#f3f7fb;font-weight:bold}</style>'+
      '<h1>'+escapeHtml(title)+'</h1><p>'+escapeHtml(period)+'</p><table><thead>'+cells(table.columns,'th')+
      '</thead><tbody>'+rows.map(row=>cells(row,'td')).join('')+'</tbody></table></html>'
    return {format,contentType:'text/html; charset=utf-8',body}
  }
  const {createCanvas,PDFDocument}=reportGraphics()
  const width=1100, perPage=48, height=(n:number)=>132+n*28
  function page(ctx:ReturnType<PDFDocument['beginPage']>, start:number, count:number, pages:number) {
    ctx.fillStyle='#fff'
    ctx.fillRect(0,0,width,height(count))
    ctx.fillStyle='#203a56'
    ctx.font='21px ReportSans'
    ctx.fillText(title,24,36,width-150)
    ctx.font='14px ReportSans'
    ctx.fillText(period,24,62)
    ctx.textAlign='right'
    ctx.fillText((1+start/perPage)+' / '+pages,width-24,36)
    const edges=[24,221,350,490,620,755,890,width-24]
    function line(values:string[],y:number,background:string) {
      ctx.fillStyle=background
      ctx.fillRect(16,y,width-32,28)
      ctx.fillStyle='#203a56'
      values.forEach((value,i)=>{
        ctx.textAlign=i?'right':'left'
        ctx.fillText(value,i?edges[i+1]!:edges[0]!,y+19,edges[i+1]!-edges[i]!-10)
      })
    }
    line(table.columns,80,'#dce8f4')
    for(let i=0;i<count;i++) line(rows[start+i]!,108+i*28,start+i===0?'#eaf2fc':i%2?'#fff':'#f5f8fb')
  }
  if (format==='png') {
    const image=createCanvas(width,height(rows.length))
    page(image.getContext('2d'),0,rows.length,1)
    return {format,contentType:'image/png',body:image.toBuffer('image/png')}
  }
  const pdf=new PDFDocument({title})
  const pages=Math.ceil(rows.length/perPage)
  for(let i=0;i<pages;i++) {
    const ctx=pdf.beginPage(width,height(perPage))
    page(ctx,i*perPage,Math.min(perPage,rows.length-i*perPage),pages)
    pdf.endPage()
  }
  return {format,contentType:'application/pdf',body:pdf.close()}
}
