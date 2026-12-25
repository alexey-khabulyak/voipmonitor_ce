import { Invalid,TooLarge,Unsupported } from './capture.ts'

// ITU-T T.4 tables 2, 3 and 3b. A leading sentinel bit keeps zero-prefixed
// codes unique. Indices 0..63 terminate a run, the rest represent 64*n pels.
function runs(codes:number[]) {
  return new Map(codes.map((code,i)=>[code,i<64?i:(i-63)*64]))
}
const white=runs([
  309,71,23,24,27,28,30,31,51,52,39,40,
  72,67,116,117,106,107,167,140,136,151,131,132,
  168,171,147,164,152,258,259,282,283,274,275,276,
  277,278,279,296,297,298,299,300,301,260,261,266,
  267,338,339,340,341,292,293,344,345,346,347,330,
  331,306,307,308,59,50,87,183,310,311,356,357,
  360,359,716,717,722,723,724,725,726,727,728,729,
  730,731,664,665,666,88,667,2056,2060,2061,4114,4115,
  4116,4117,4118,4119,4124,4125,4126,4127
])
const black=runs([
  1079,10,7,6,11,19,18,35,69,68,132,133,
  135,260,263,536,1047,1048,1032,2151,2152,2156,2103,2088,
  2071,2072,4298,4299,4300,4301,4200,4201,4202,4203,4306,4307,
  4308,4309,4310,4311,4204,4205,4314,4315,4180,4181,4182,4183,
  4196,4197,4178,4179,4132,4151,4152,4135,4136,4184,4185,4139,
  4140,4186,4198,4199,1039,4296,4297,4187,4147,4148,4149,8300,
  8301,8266,8267,8268,8269,8306,8307,8308,8309,8310,8311,8274,
  8275,8276,8277,8282,8283,8292,8293,2056,2060,2061,4114,4115,
  4116,4117,4118,4119,4124,4125,4126,4127
])
const vertical=new Map([[3,0],[11,1],[10,-1],[67,2],[66,-2],[131,3],[130,-3]])
const widths=[1728,2048,2432,3456,4096,4864]

class Bits {
  pos=0
  data:Buffer
  constructor(data:Buffer) { this.data=data }
  bit() {
    if(this.pos>=this.data.length*8) throw new Invalid('Truncated fax')
    const p=this.pos++
    return (this.data[p>>3]!>>(7-(p&7)))&1
  }
  eol(noiseLimit=0) {
    const start=this.pos
    let count=0
    while(true) {
      if(!this.bit()) { count++; continue }
      if(count>=11) return
      if(this.pos-start>noiseLimit) throw new Invalid('Invalid scan line')
      count=0
    }
  }
  run(dark:boolean) {
    const table=dark?black:white
    let size=0
    for (;;) {
      let code=1
      while (!table.has(code)) {
        code=2*code+this.bit()
        if (code>=16384) throw new Invalid('Bad run')
      }
      const length=table.get(code)!
      size+=length
      if (size>4864) throw new Invalid()
      if (length<64) return size
    }
  }
}

function scan(bits:Bits,width:number,ref:number[],twoD:boolean) {
  const edges:number[]=[]
  let x=0, b=0
  function move(next:number,change=true) {
    if (next<x || next>width || edges.length>width+2) throw new Invalid('Bad edge')
    x=next
    if(change) edges.push(x)
  }
  while (x<width) {
    const dark=!!(edges.length%2)
    if (!twoD) {move(x+bits.run(dark)); continue}
    // T.4 table 4. b1 is the next opposite-colour transition on the reference line.
    while(b<ref.length && ref[b]!<=x && (x>0 || edges.length)) b++
    const i=b+Number(!!(b%2)!==dark)
    const b1=ref[i]??width
    let code=1
    while (!vertical.has(code) && code!==9 && code!==17) {
      code=code*2+bits.bit()
      if (code>=256) throw new Unsupported('Unsupported 2D code')
    }
    if (code===17) {
      const b2=ref[i+1]??width
      if (b2<=x) throw new Invalid()
      move(b2,false)
    } else if (code===9) {
      move(x+bits.run(dark))
      move(x+bits.run(!dark))
    } else move(b1+vertical.get(code)!)
  }
  return edges
}

export function decodeT4(data:Buffer) {
  const bits=new Bits(data)
  // A gateway can leave a run of mark bits before the first EOL.
  if(data[0]===0x7f || data[0]===0xff) {
    bits.pos=data[0]===0x7f?1:0
    while(bits.bit()) if(bits.pos>4096) throw new Invalid('Missing first scan line')
    bits.pos--
  }
  bits.eol()
  const start=bits.pos
  // Distinguish MH and MR from the mandatory first one-dimensional line.
  for(const mr of [false,true]) {
    bits.pos=start
    if(mr && !bits.bit()) continue
    let width=0
    try {
      let dark=false
      for(let n=0;n<4866;n++) {
        width+=bits.run(dark)
        dark=!dark
        if(width>4864) throw new Invalid()
        if(!widths.includes(width)) continue
        const save=bits.pos
        try { bits.eol(); break } catch { bits.pos=save }
      }
    } catch { continue }
    if(!widths.includes(width)) continue
    bits.pos=start
    const lines:Buffer[]=[]
    let ref:number[]=[]
    while(true) {
      const twoD=mr && !bits.bit()
      const pos=bits.pos
      let zeros=0
      while(!bits.bit()) zeros++
      if(zeros>=11) {
        // First EOL was consumed after the last row, second immediately above.
        for(let i=0;i<4;i++) {
          if(mr && !bits.bit()) throw new Invalid()
          bits.eol()
        }
        if(!lines.length) throw new Invalid()
        return {width,height:lines.length,pixels:Buffer.concat(lines)}
      }
      if(lines.length>=12000) throw new TooLarge()
      bits.pos=pos
      ref=scan(bits,width,ref,twoD)
      // Only after decoding the full row can we skip stray bits in its fill.
      // Width detection, incomplete rows and the six RTC markers stay strict.
      bits.eol(128)
      const line=Buffer.alloc(width/8)
      for(let j=1;j<ref.length;j+=2) {
        for(let x=ref[j-1]!;x<ref[j]!;x++) line[x>>3]=line[x>>3]! | (128>>(x&7))
      }
      lines.push(line)
    }
  }
  throw new Unsupported('Unsupported T.4 scan line')
}
