import {header, frame, words} from './media-fixtures.ts'

// A synthetic ITU ISUP conversation over a single SCTP DATA chunk per frame.
const messages=[
  '010000000a03020a0803108967452301000a08031321436587092100',
  '06140000','0900','0c0200028090','10'
]

function packet(start:number,hex:string,i:number) {
  const reverse=i===1||i===2||i===4
  const isup=Buffer.concat([Buffer.from([42,0]),Buffer.from(hex,'hex')])
  const m3ua=Buffer.alloc(24+Math.ceil(isup.length/4)*4)
  m3ua.writeUInt32BE(0x01000101)
  m3ua.writeUInt32BE(m3ua.length,4)
  m3ua.writeUInt16BE(0x210,8)
  m3ua.writeUInt16BE(16+isup.length,10)
  words(reverse?2:1,reverse?1:2).copy(m3ua,12)
  m3ua[20]=5
  isup.copy(m3ua,24)
  const sctp=Buffer.alloc(28)
  sctp.writeUInt16BE(2905)
  sctp.writeUInt16BE(2905,2)
  sctp.writeUInt32BE(100,4)
  sctp[13]=3
  sctp.writeUInt16BE(m3ua.length+16,14)
  sctp.writeUInt32BE(101+i,16)
  sctp.writeUInt16BE(1,20)
  sctp.writeUInt16BE(i,22)
  sctp.writeUInt32BE(3,24)
  const body=Buffer.concat([sctp,m3ua])
  let crc=-1
  for (const byte of body) {
    crc^=byte
    for(let n=0;n<8;n++) crc=(crc>>>1)^((crc&1)?0x82f63b78:0)
  }
  body.writeUInt32LE(~crc>>>0,8)
  const eth=Buffer.from('0011223344556655443322110800450000000001000040840000c0000201c0000202','hex')
  if(reverse) words(0xc0000202,0xc0000201).copy(eth,26)
  eth.writeUInt16BE(body.length+20,16)
  let sum=0
  for(let n=14;n<34;n+=2) sum+=eth.readUInt16BE(n)
  while(sum>65535) sum=(sum&65535)+(sum>>>16)
  eth.writeUInt16BE(65535-sum,24)
  const data=Buffer.concat([eth,body])
  return frame(0,data,data.length,start+[0,1,2,12,13][i]!)
}
export function isupCapture(start=Math.floor(Date.now()/1000)-120) {
  return Buffer.concat([header,...messages.map((msg,i)=>packet(start,msg,i))])
}
