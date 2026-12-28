// A research ZIP is data, never an installation. Check the central and local
// headers, declared and actual size, CRC and all names before exposing any files.
// Only stored and deflated entries in a single classic ZIP are supported.
import {inflateRawSync,crc32} from 'node:zlib'
import {describe,requireThat as check} from '../src/research/files.mjs'

export const zipLimit=128*1024*1024
const decoder=new TextDecoder('utf8',{fatal:true,ignoreBOM:true})
export function unpack(input,{limit=zipLimit}={}){
  const b=Buffer.isBuffer(input)?input:Buffer.from(input)
  check(b.length>=22&&b.length<=zipLimit&&limit>0&&limit<=zipLimit,'Invalid ZIP size')
  const u16=i=>b.readUInt16LE(i),u32=i=>b.readUInt32LE(i)
  let end=b.length-22
  while(end>=Math.max(0,b.length-65557)&&u32(end)!==0x06054b50)end--
  check(end>=0&&u32(end)===0x06054b50&&end+22+u16(end+20)===b.length&&
    !u32(end+4)&&u16(end+8)===u16(end+10),'Missing single ZIP directory')
  const count=u16(end+10),start=u32(end+16)
  check(count>0&&count<=4096&&start+u32(end+12)===end,'Invalid ZIP directory')
  let p=start,total=0
  const entries=[],seen=new Set(),ranges=[]
  for(let i=0;i<count;i++){
    check(p+46<=end&&u32(p)===0x02014b50,'Bad ZIP entry')
    const nameSize=u16(p+28),flags=u16(p+8),method=u16(p+10),crc=u32(p+16)
    const packed=u32(p+20),size=u32(p+24),off=u32(p+42)
    const next=p+46+nameSize+u16(p+30)+u16(p+32)
    check(next<=end&&nameSize>0&&nameSize<=1024&&!u16(p+34)&&!(flags&~0x80e)&&
      (method===0||method===8),'Unsupported ZIP entry')
    const label=b.subarray(p+46,p+46+nameSize)
    const name=decoder.decode(label)
    const directory=name.endsWith('/')
    const type=(u32(p+38)>>>16)&0xf000
    check(!type||type===(directory?0x4000:0x8000),'Non-file ZIP entry')
    const logical=directory?name.slice(0,-1):name
    describe([{name:logical,text:''}])
    check(!seen.has(logical.toLowerCase()),'Duplicate ZIP name')
    seen.add(logical.toLowerCase())
    check(off+30<=start&&u32(off)===0x04034b50&&u16(off+6)===flags&&u16(off+8)===method&&
      u16(off+26)===nameSize&&label.equals(b.subarray(off+30,off+30+nameSize)),
      'Different local ZIP header')
    const head=off+30+nameSize+u16(off+28),tail=head+packed
    check(tail<=start&&(method!==0||packed===size)&&(!directory||!size),'ZIP extent mismatch')
    let boundary=tail
    if(flags&8){
      const descriptor=tail+(u32(tail)===0x08074b50?4:0)
      boundary=descriptor+12
      check(boundary<=start&&u32(descriptor)===crc&&u32(descriptor+4)===packed&&
        u32(descriptor+8)===size,'Invalid ZIP descriptor')
    }else check(u32(off+14)===crc&&u32(off+18)===packed&&u32(off+22)===size,'Different local ZIP sizes')
    ranges.push([off,boundary])
    total+=size
    check(total<=limit,'Expanded ZIP exceeds limit')
    entries.push({name,directory,crc,method,size,head,tail})
    p=next
  }
  ranges.sort((a,b)=>a[0]-b[0])
  check(p===end&&ranges.every(([off],i)=>off===(i?ranges[i-1][1]:0))&&
    ranges.at(-1)[1]===start,'Overlapping or unindexed ZIP data')
  const files=[]
  for(const e of entries){
    const chunk=b.subarray(e.head,e.tail)
    const raw=e.method===0?chunk:inflateRawSync(chunk,{maxOutputLength:Math.max(e.size,1)})
    check(raw.length===e.size&&crc32(raw)===e.crc,'ZIP integrity failure')
    if(e.directory)continue
    const text=raw.toString('utf8')
    files.push({name:e.name,...(Buffer.from(text).equals(raw)&&!text.includes('\0')?
      {text}:{base64:raw.toString('base64')})})
  }
  check(files.length>0,'Empty ZIP')
  describe(files)
  return files
}
