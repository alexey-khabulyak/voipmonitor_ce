import { chartPaths, type PlotSeries } from '../../app/lib/chart-series.ts'
import type { PanelRows } from '../../app/lib/panel-csv.ts'
import type { DashboardRange } from '../../shared/dashboard.ts'
import { wallTime } from '../../shared/wallTime.ts'
import { translate, type UiLanguage } from '../../shared/i18n.ts'
import { reportGraphics } from './summary-document.ts'
import type { PanelParams } from './panel-request.ts'

export type PanelPlot = {
  lines:(PlotSeries & {label:string})[], points:{from:number,to:number}[], left?:number, right?:number,
}

export function drawPanel({width,height,dashboard,panel}:PanelParams, language:UiLanguage, zone:string,
                          range:DashboardRange, rows:PanelRows, plot?:PanelPlot) {
  const {createCanvas,Path2D}=reportGraphics()
  const image=createCanvas(width,height)
  const ctx=image.getContext('2d')
  const stamp=(time:number)=>wallTime(time,zone).replace('T',' ')
  const format=new Intl.NumberFormat(language,{maximumFractionDigits:4})
  const text=(s:string,x:number,y:number,limit:number,colour='#203a56',right=false)=>{
    ctx.textAlign=right?'right':'left'
    ctx.fillStyle=colour
    ctx.fillText(s,x,y,limit)
  }
  function rect(x:number,y:number,w:number,h:number,colour:string) {
    ctx.fillStyle=colour
    ctx.fillRect(x,y,w,h)
  }
  rect(0,0,width,height,'#ffffff')
  rect(0,0,width,58,'#eff4fa')
  rect(0,57,width,1,'#c7d5e5')
  ctx.font='16px ReportSans'
  text(panel+'  ·  '+dashboard,14,24,width-28)
  ctx.font='12px ReportSans'
  const from=Date.parse(range.from),to=Date.parse(range.to)
  text(stamp(from)+' – '+stamp(to)+'  ·  '+zone,14,44,width-28,'#46617e')

  function table() {
    const columns=rows[0]!
    const capacity=Math.floor((height-67)/24)-1
    const overflow=rows.length-1>capacity
    const count=overflow?capacity-1:rows.length-1
    const cell=(width-22)/columns.length
    for (let i=0;i<=count;i++) {
      const y=65+i*24
      rect(10,y,width-20,24,!i?'#dae7f6':i%2?'#ffffff':'#f2f6fb')
      rows[i]!.forEach((value,j)=>{
        const str=value==null?'—':typeof value==='number'?format.format(value):value
        text(str,j?11+(j+1)*cell-5:16,y+16,cell-10,'#203a56',j>0)
      })
    }
    if (!count) text(translate(language,'Нет данных'),15,105,width-30)
    if (overflow) text(count+' / '+(rows.length-1),width-15,height-10,width-30,'#49647e',true)
  }

  function chart({lines,points,left,right}:PanelPlot) {
    const cols=Math.min(lines.length,Math.max(1,Math.floor(width/170)))
    const legendRows=Math.min(Math.ceil(lines.length/cols),Math.max(1,Math.floor((height-150)/18)))
    const slot=(width-24)/cols
    lines.slice(0,cols*legendRows).forEach((line,i)=>{
      const x=13+(i%cols)*slot,y=74+Math.floor(i/cols)*18
      rect(x,y-9,10,10,line.colour)
      const more=i+1===cols*legendRows && lines.length>i+1?'  +'+(lines.length-i-1):''
      text(line.label+more,x+15,y,slot-22)
    })
    const x=left?63:14,y=74+legendRows*18,w=width-x-(right?63:14),h=height-y-30
    for (const fraction of [0,0.5,1]) {
      const top=y+(1-fraction)*h
      rect(x,top,w,1,'#d7e2ee')
      if (left) text(format.format(left*fraction),x-7,top+4,50,'#526780',true)
      if (right) text(format.format(right*fraction),x+w+7,top+4,50,'#526780')
    }
    const ticks=Math.max(1,Math.min(6,Math.floor(w/95)))
    for (let i=0;i<=ticks;i++) {
      const value=stamp(from+Math.floor((to-from)*i/ticks))
      const label=to-from>86400000?value.slice(5,16):value.slice(11,16)
      const center=x+w*i/ticks
      const length=Math.min(w/ticks-6,ctx.measureText(label).width)
      text(label,Math.max(x,Math.min(center-length/2,x+w-length)),height-9,length,'#526780')
    }
    const step=w/points.length
    ctx.save()
    ctx.beginPath()
    ctx.rect(x,y-3,w,h+6)
    ctx.clip()
    const bars=lines.filter(line=>line.type==='bar')
    const maximum=(line:PlotSeries)=>(line.axis==='right'?right:left)??1
    const curves=lines.filter(line=>line.type!=='bar').map(line=>({
      line,...chartPaths(line.values,maximum(line),line),
    }))
    const path=(d:string)=>new Path2D(d).transform({a:step,b:0,c:0,d:h/100,e:x,f:y})
    for (const {line,fill} of curves) if (line.filled && fill) {
      ctx.fillStyle=line.colour+'30'
      ctx.fill(path(fill))
    }
    const bw=step*0.82/bars.length
    bars.forEach((line,b)=>line.values.forEach((n,i)=>{
      if (n==null) return
      const size=Math.max(n>0?1:0,Math.min(1,n/maximum(line))*h)
      rect(x+step*(i+0.09)+bw*b,y+h-size,bw,size,line.colour)
    }))
    for (const {line,stroke} of curves) if (stroke) {
      ctx.strokeStyle=line.colour
      ctx.lineWidth=2
      ctx.stroke(path(stroke))
    }
    for (const line of lines) line.values.forEach((n,i)=>{
      if (n==null || !(line.markers || (line.type!=='bar' && line.values[i-1]==null && line.values[i+1]==null))) return
      const center=line.type==='bar'?step*0.09+bw*(bars.indexOf(line)+0.5):step/2
      ctx.beginPath()
      ctx.arc(x+step*i+center,y+h*(1-n/maximum(line)),2.8,0,Math.PI*2)
      ctx.fillStyle=line.colour
      ctx.fill()
    })
    ctx.restore()
  }
  if (plot?.points.length && plot.lines.length) chart(plot)
  else table()
  return image.toBuffer('image/png')
}
