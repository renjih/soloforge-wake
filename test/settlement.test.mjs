import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {key} from '../src/runs/state.mjs'
import {quietMs} from '../src/research/settlement.mjs'
import {answerFor,simulated} from './repair-fixture.mjs'
import {parseOriginal} from '../tools/turn-protocol.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {sha256} from '../src/research/files.mjs'

function updated(doc){
  doc.version=key()
  doc.bytes=Buffer.from(doc.correct.toString().replace('A passage to review.','An independently corrected report.'))
}
function audit(f,n=1){
  const s=f.db.audit()
  assert.equal(s.mode,'COMPLETE')
  assert.equal(s.work.accepted.length,n)
  assert.equal(s.guard,undefined)
  const path=join(f.folder,'evidence')
  exportStudy(f.db,path)
  const report=verifyExport(path)
  assert.equal(report.replayedAcceptances,n)
  assert.equal(report.reproducedPrograms,4*n)
  return s
}
const damage=(bytes,{header:h})=>h.stage==='answer'&&h.revision===1?
  Buffer.from(bytes.toString().replace('a=>{','a=>{const bad=2h;')):bytes

test('declared layout tokens retain the long observation window even when the program verifies',async t=>{
  const f=simulated(t,{protocol:2,change(bytes,{header:h}){
    if(h.stage!=='answer')return bytes
    return Buffer.from(bytes.toString().replace(/^(a=>\{.*\})$/m,'\uec03$1\n\uec02'))
  }})
  await f.until(s=>s.stage==='answer')
  const doc=f.current()
  assert.equal(await f.read(),null)
  const p=f.db.pending().staged.preview
  assert(p.editing&&!p.defect)
  f.advance(quietMs(true)-1)
  f.reopen()
  assert.equal(await f.read(),null)
  const end=await f.finish()
  assert.equal(end.recovery.packageRepairs,0)
  const s=audit(f)
  const a=s.jobs.find(j=>j.stage==='answer')
  assert.equal(a.result.original.sha256,sha256(doc.bytes))
  assert(a.offers[0].staged.capture.at-p.at>=75000)
  delete s.log.find(e=>e.job===a.id&&e.event==='FILE_OBSERVED').editing
  delete a.offers[0].staged.preview.editing
  assert.throws(()=>validateLedger(s,reproducible,f.db.bytes),/observation window/)
})

for(const broken of [false,true])test('a '+(broken?'damaged':'valid')+' snapshot waits for the same bytes across restart',async t=>{
  const f=simulated(t,{protocol:2,change:broken?damage:undefined})
  await f.until(s=>s.stage==='answer')
  const doc=f.current(),ticket=f.db.pending().ticket
  assert.equal(await f.read(),null)
  assert.equal(f.db.pending().staged.preview.sha256,sha256(doc.bytes))
  assert.equal(f.db.take(ticket,'early'),null)
  f.advance(quietMs(broken)-1)
  f.reopen()
  assert.equal(await f.read(),null)
  updated(doc)
  f.advance(1)
  assert.equal(await f.read(),null)
  assert.equal(f.db.pending().staged.preview.sha256,sha256(doc.bytes))
  assert.equal(f.db.pending().staged.capture,undefined)
  f.advance(quietMs()-1)
  assert.equal(await f.read(),null)
  const end=await f.finish()
  assert.equal(end.recovery.packageRepairs,0)
  assert.equal(f.sends.length,3)
  const s=audit(f)
  const answer=s.jobs.find(j=>j.stage==='answer')
  assert.equal(answer.result.original.sha256,sha256(doc.bytes))
  assert.equal(s.log.filter(e=>e.job===answer.id&&e.event==='FILE_OBSERVED').length,2)
  s.log.find(e=>e.job===answer.id&&e.event==='FILE_CAPTURED').at--
  assert.throws(()=>validateLedger(s,reproducible))
})

for(const repair of [false,true])test('a late edit cancels a prepared '+(repair?'repair':'review')+' before release',async t=>{
  let changed
  const f=simulated(t,{protocol:2,change:repair?damage:undefined,
    beforeRelease({header:h},docs,db){
      if(changed||!(repair?h.stage==='answer'&&h.revision===2:h.stage==='review'))return
      f.advance(181000)
      changed=[...docs.values()].at(-1)
      assert.equal(db.audit().guard.job.split(':')[2],'answer')
      updated(changed)
    }})
  const result=await f.finish()
  assert.ok(changed)
  assert.equal(result.recovery.packageRepairs,0)
  assert.equal(result.recovery.operatorRevisions,0)
  assert.equal(f.sends.length,3)
  const s=audit(f)
  assert.equal(s.log.filter(e=>e.event==='SOURCE_REOPENED').length,1)
  assert.equal(s.jobs.filter(j=>j.stage==='answer').length,1)
  assert.equal(s.jobs.find(j=>j.stage==='answer').result.original.sha256,sha256(changed.bytes))
  assert.equal(s.jobs.filter(j=>j.stage==='review').length,1)
  const withdrawn=s.log.find(e=>e.event==='SOURCE_REOPENED').withdrawn
  assert(!withdrawn.some(e=>e.type==='sent'||e.type==='marker-dispatch'))
  if(repair)assert(withdrawn.some(e=>e.type==='prepared'))
  s.log=s.log.filter(e=>e.event!=='SOURCE_CONFIRMED')
  assert.throws(()=>validateLedger(s,reproducible),/release fence/)
})

test('incomplete edits reset maturity and a service failure never approves stale bytes',async t=>{
  const f=simulated(t,{protocol:2})
  await f.until(s=>s.stage==='answer')
  const item=f.current()
  await f.read()
  f.advance(quietMs())
  item.bytes=Buffer.from('draft')
  item.version=key()
  assert.equal(await f.read(),null)
  assert(!f.db.pending().staged.preview)
  f.shared=true
  updated(item)
  await assert.rejects(f.read,/Unverified/)
  f.shared=false
  assert.equal(await f.read(),null)
  await f.finish()
  audit(f)
})

test('a deadline that falls in the quiet interval never releases a draft',async t=>{
  const f=simulated(t,{protocol:2,cutoff:50000})
  const result=await f.finish()
  assert.equal(result.mode,'WRAPPED')
  assert.equal(result.counts.accepted,0)
  assert.equal(f.sends.length,2)
  assert.equal(f.db.audit().current.stage,'answer')
})

test('a closed notice without a send cannot substitute for the final captured file',async t=>{
  const f=simulated(t,{protocol:2})
  const db=f.db
  const {request,ticket}=db.take(db.offer(),'fixture')
  const raw=JSON.stringify(answerFor(request))
  const r=parseOriginal(request,{source:'execution-log',id:key(),execution:key(),raw})
  assert.equal(db.receive(ticket,{...r,original:{bytes:Buffer.from(raw)}}),'RECEIVED')
  db.process()
  const first=db.offer()
  assert(db.signal(first,{type:'offline',id:key()}))
  assert.equal(db.take(first,'stale'),null)
  await f.finish()
  const s=audit(f)
  const peer=s.jobs.find(j=>j.stage==='peerCheck')
  assert.equal(peer.offers.length,2)
  assert.equal(peer.offers[0].staged,undefined)
  assert.equal(peer.offers[1].staged.capture.sha256,peer.result.original.sha256)
  assert.equal(f.sends.length,3)
})

test('a failed owner check at release recovers without starting an unconfirmed review',async t=>{
  const errors=[]
  let attempts=0
  const f=simulated(t,{protocol:2,onError:e=>errors.push(e.message),beforeRelease({header:h}){
    if(h.stage==='review')f.shared=++attempts===1
  }})
  await f.until(s=>s.stage==='review'&&errors.length)
  assert.equal([...f.requests.values()].filter(r=>r.header.stage==='review').length,0)
  assert.equal(f.db.audit().guard.job.split(':')[2],'answer')
  f.shared=false
  f.reopen()
  await f.finish()
  assert.equal(attempts,2)
  assert.deepEqual(errors,['Unverified private document'])
  const review=audit(f).jobs.find(j=>j.stage==='review')
  assert.equal(review.offers[0].closed,'undelivered')
  assert.equal(review.offers[1].id,review.claim.offer)
  assert.equal(f.sends.length,3)
})

test('the single-amendment option still checks the source and every withheld result',async t=>{
  const f=simulated(t,{protocol:2,autoRepair:false,change:damage})
  await f.finish()
  const s=audit(f)
  assert.equal(s.log.filter(e=>e.event==='SOURCE_CONFIRMED').length,4)
  assert.equal(s.log.filter(e=>e.event==='REPAIR_DUE').length,1)
  assert.equal(f.sends.length,4)
})

test('source proof is bound to the next actual release, not just a matching timestamp',async t=>{
  const f=simulated(t,{protocol:2})
  await f.finish()
  const s=audit(f)
  const i=s.log.findIndex(e=>e.event==='SOURCE_CONFIRMED')
  const a=s.log[i]
  const j=s.jobs.find(x=>x.id===a.parent)
  const preview=j.offers[0].staged.preview
  preview.size++
  assert.throws(()=>validateLedger(s,reproducible),/Wrong provisional/)
  preview.size--
  s.log[i]={...a,job:j.id,offer:j.claim.offer,at:j.claim.at}
  assert.throws(()=>validateLedger(s,reproducible),/Unbound source/)
  s.log[i]=s.log[i+1]
  s.log[i+1]=a
  assert.throws(()=>validateLedger(s,reproducible),/release fence/)
})

test('the single-amendment option cannot launch a repair in wrap-up time',async t=>{
  const f=simulated(t,{protocol:2,autoRepair:false,cutoff:181000,edit(a,{header:h}){
    if(h.stage==='reverse')a.files.find(f=>f.name.endsWith('main.js')).text='v=>2h'
  }})
  const atReview=await f.until(s=>s.stage==='reverse')
  f.advance(atReview.cutoff-f.now()-quietMs(true)+2000)
  assert.equal(await f.read(),null)
  const end=await f.finish()
  assert.equal(end.mode,'HOLD')
  assert(f.now()>=end.cutoff&&f.now()<end.deadline)
  assert.equal(f.sends.length,3)
  assert.equal(f.db.audit().log.filter(e=>e.event==='REPAIR_DUE').length,0)
})
