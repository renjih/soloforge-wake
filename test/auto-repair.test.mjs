import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {simulated} from './repair-fixture.mjs'
import {key} from '../src/runs/state.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {sha256} from '../src/research/files.mjs'
import {privateResponse} from '../tools/private-response.mjs'
import {fileHistory} from '../tools/file-history.mjs'
import {zipSync} from 'fflate'

const code=a=>a.files.find(x=>x.name.endsWith('main.js'))
test('a signed permission hold during either capability check never creates a research job',async t=>{
  for(const stage of ['hostCheck','peerCheck']){
    const edit=(a,{header})=>{if(header.stage===stage)a.hold='Authentication required'}
    const f=simulated(t,{alterHost:edit,edit})
    const s=await f.finish()
    assert.equal(s.mode,'HOLD')
    assert.equal(s.hold,'Authentication required')
    assert.equal(s.recovery.packageRepairs,0)
    assert.equal(f.sends.length,Number(stage==='peerCheck'))
    assert.equal(s.counts.originalAnswers,0)
    f.db.audit()
  }
})
test('two different structural errors in sealed Markdown are corrected on the same assignment',async t=>{
  const f=simulated(t,{change(bytes,{header}){
    if(header.stage!=='answer')return bytes
    if(header.revision===1)return bytes.subarray(bytes.indexOf('WAKE-BEGIN'))
    if(header.revision===2){
      const [body,tail]=bytes.toString().split('WAKE-BEGIN\n')
      const meta=JSON.parse(tail.split('\n')[0])
      meta.answer.files.push({name:'solution/report.md',text:'A conflicting copy'})
      return Buffer.from(body+'WAKE-BEGIN\n'+JSON.stringify(meta)+'\nWAKE-END')
    }
    return bytes
  }})
  const s=await f.finish()
  accept(s)
  assert.equal(s.recovery.damagedFiles,2)
  assert.equal(s.recovery.packageRepairs,2)
  const messages=f.db.audit().log.filter(x=>x.event==='REPAIR_DUE')
  assert.match(messages[0].reason,/Missing Markdown report/)
  assert.match(messages[1].reason,/Conflicting Markdown reports/)
  verify(f)
})
test('a bound damaged ZIP control can request correction, never from an invalid container or a foreign challenge',()=>{
  const offer=key(),header={stage:'reverse',challenge:key(),autoRepair:true}
  const control=JSON.stringify({final:true,offer,answer:{challenge:header.challenge,hold:'',data:{method:'answer method'},files:[]}})
  const pack=(control,missing=false)=>Buffer.from(zipSync({'wake.json':Buffer.from(control),
    ...(!missing&&{'review/report.md':Buffer.from('Actual report')})}))
  const malformed=control.replace('answer method','invalid "quote"')
  const raw=pack(malformed)
  const read=b=>privateResponse(b,offer,header,true)
  assert.match(read(raw).damage,/Invalid private envelope/)
  assert.equal(read(raw).report,'Actual report')
  assert.match(read(pack(control,true)).damage,/Missing ZIP report/)
  assert(!read(pack(control)).damage)
  assert.throws(()=>read(pack(malformed.replace(header.challenge,key()))))
  assert.throws(()=>read(pack(control.replace(offer,key()))),/Unbound/)
  assert.throws(()=>read(raw.subarray(0,raw.length-2)))
  assert.throws(()=>privateResponse(raw,offer,{...header,autoRepair:false},true))
})
test('a sealed legacy report with unfinished control returns to its author without accepting inferred bytes',async t=>{
  let damaged
  const f=simulated(t,{change(bytes,{header:h},ticket){
    if(h.stage!=='reverse'||h.revision!==1)return bytes
    const text=bytes.toString().replace(/\}\nWAKE-END$/,'\nWAKE-END')
    damaged=Buffer.from(text)
    const read=v=>privateResponse(Buffer.from(v),ticket.offer,h,true)
    assert.equal(read(text.replace(/\nWAKE-END$/,'')),null)
    assert.throws(()=>read(text.replace(h.challenge,key())))
    assert.throws(()=>read(text.replace(ticket.offer,key())))
    assert.throws(()=>read(text.replace('"hold":""','"hold":"blocked"')))
    assert.throws(()=>read(text.replace('\nWAKE-END','\nWAKE-BEGIN\nWAKE-END')))
    assert.throws(()=>read(text.slice(text.indexOf('WAKE-BEGIN'))))
    const control=text.split('WAKE-BEGIN\n')[1].split('\nWAKE-END')[0]
    assert.equal(privateResponse(Buffer.from(control),ticket.offer,h,false),null)
    assert.match(read(text).damage,/Invalid private envelope/)
    return damaged
  }})
  const s=await f.finish()
  accept(s)
  assert.equal(s.recovery.packageRepairs,1)
  const a=f.db.audit(),jobs=a.jobs.filter(j=>j.stage==='reverse')
  assert.equal(jobs.length,2)
  assert.equal(jobs[0].result.original.sha256,sha256(damaged))
  assert.match(jobs[0].result.repair,/Invalid private envelope/)
  assert.equal(a.work.accepted[0].records.reverse,jobs[1].id)
  assert.equal(a.jobs.filter(j=>j.stage==='answer').length,1)
  verify(f)
})
function refer(a,slot,focus){
  a.hold='Confidential reviewer text: do not send this to the blind solver.'
  Object.assign(a.data,{verdict:'revise-'+slot,focus,anchor:'A passage to review.'})
}
test('a wrong count and a missing witness return to the referee before the author receives a valid referral',async t=>{
  const f=simulated(t,{alterHost(a,{header:h}){
    if(h.stage!=='review'||h.revision>3)return
    refer(a,'answer','measurement')
    const value=h.revision===1?13:4
    a.hold+=' Observed count='+value+'.'
    if(h.revision===2)return
    a.files.push({name:'witness/measure.js',text:'rows=>rows.map(row=>row.length)'},
      {name:'witness/claim.json',text:JSON.stringify({index:0,value})})
  }})
  const s=await f.finish()
  accept(s)
  assert.equal(s.recovery.packageRepairs,2)
  assert.equal(s.recovery.targetedRevisions,1)
  const a=f.db.audit()
  const reviews=a.jobs.filter(j=>j.stage==='review')
  assert.equal(reviews.length,4)
  assert.match(reviews[0].result.repair,/disagrees with review measurement/)
  assert.match(reviews[1].result.repair,/Invalid review measurement/)
  const peer=a.jobs.filter(j=>j.stage==='answer')
  assert.equal(peer.length,2)
  assert.equal(peer[1].header.amendment.job,peer[0].id)
  const raw=JSON.stringify(f.requests.get(peer[1].offers[0].id))
  assert(!raw.includes('witness/')&&!raw.includes('count=')&&!raw.includes('Confidential'))
  assert.equal(a.work.accepted[0].records.review,reviews[3].id)
  verify(f)
})
test('a crash at a pending referral resumes once, with the question and blind solution locked',async t=>{
  let exits=0
  const f=simulated(t,{cap:2,beforeRecheck(db){
    assert.equal(db.status().recheckDue,true)
    if(!exits++)throw Error('simulated shutdown')
  },alterHost(a,{header:h}){
    if(h.stage==='review'&&h.round===1&&h.revision===1)refer(a,'plan','accounting')
  }})
  await assert.rejects(f.finish,/simulated shutdown/)
  f.reopen()
  const s=await f.finish()
  assert.equal(s.mode,'COMPLETE')
  assert.equal(s.counts.accepted,2)
  assert.equal(s.recovery.targetedRevisions,1)
  assert.equal(s.recovery.operatorRevisions,0)
  assert.equal(s.recovery.remainingThisRound,6)
  const state=f.db.audit()
  assert.equal(state.jobs.filter(j=>j.stage==='answer').length,2)
  const plans=state.jobs.filter(j=>j.stage==='plan'&&j.round===1)
  assert.equal(plans.length,2)
  assert.deepEqual(plans[1].header.amendment.locked.files,plans[0].result.files.filter(f=>f.name.startsWith('question/')))
  const folder=join(f.folder,'restored')
  exportStudy(f.db,folder)
  assert.equal(verifyExport(folder).replayedAcceptances,2)
  state.log=state.log.filter(x=>x.event!=='AUTO_RECHECK')
  assert.throws(()=>validateLedger(state,reproducible),/recovery action/)
})
test('two different review defects then a decision referral repair the exact dependencies',async t=>{
  const f=simulated(t,{alterHost(a,{header:h}){
    if(h.stage==='review'&&h.revision<=2)refer(a,'answer',h.revision===1?'domain':'accounting')
    if(h.stage==='decide'&&h.revision===1)refer(a,'reverse','evidence')
  }})
  const status=await f.finish()
  accept(status)
  assert.equal(status.recovery.targetedRevisions,3)
  const a=f.db.audit()
  assert.deepEqual(a.jobs.map(j=>j.stage),
    ['hostCheck','peerCheck','plan','answer','review','answer','review','answer','review','reverse','decide','reverse','decide'])
  for(const req of f.requests.values()){
    if(req.header.stage!=='answer'||!req.header.amendment)continue
    assert(!JSON.stringify(req).includes('Confidential reviewer text'))
    assert(req.files.every(file=>/^(plan\/question|inputs|amendment)\//.test(file.name)))
    assert.match(req.header.amendment.reason,/report.md near line 2/)
  }
  assert.equal(a.work.accepted[0].records.reverse,a.jobs.at(-2).id)
  verify(f)
})

test('a recurring dispute, a permission hold or a depleted round cannot be turned into approval',async t=>{
  for(const mode of ['repeat','permission','budget']){
    const f=simulated(t,{alterHost(a,{header:h}){
      if(h.stage==='review'){
        if(mode==='permission'){
          a.hold='Requires operator authentication.'
          a.data.verdict='dispute'
        }else refer(a,mode==='budget'&&h.revision>2?'plan':'answer','proof')
      }
    },edit(a,{header:h}){
      if(mode==='budget'&&h.stage==='answer'&&h.revision<=3)code(a).text='x=>4x'
    }})
    const s=await f.finish()
    assert.equal(s.mode,'HOLD')
    assert.equal(s.counts.accepted,0)
    assert.equal(s.recovery.targetedRevisions,mode==='permission'?0:mode==='repeat'?2:3)
    if(mode==='budget')assert.equal(s.recovery.remainingThisRound,0)
    assert.equal(s.recheckDue,false)
    assert.equal(f.db.autoRecheck(),false)
    assert.equal(f.db.recoverReview(),false)
    f.db.audit()
  }
})
test('one final verified location on changed work is recoverable within the same round budget',async t=>{
  for(const mode of ['resolved','unresolved','no-location']){
    const f=simulated(t,{alterHost(a,{header:h}){
      if(h.stage!=='review'||(h.revision>3&&mode==='resolved'))return
      refer(a,'answer','complexity')
      if(mode==='no-location')a.data.anchor='Passage absent from the proposed correction'
    },edit(a,{header:h}){
      if(h.stage==='answer')a.files.find(x=>x.name.endsWith('report.md')).text+='\nReworked calculation '+h.revision
    }})
    const s=await f.finish()
    assert.equal(s.mode,mode==='resolved'?'COMPLETE':'HOLD')
    assert.equal(s.recovery.targetedRevisions,mode==='no-location'?2:3)
    assert.equal(s.recovery.operatorRevisions,0)
    assert(!f.db.recoverReview())
    if(mode==='resolved')verify(f)
    else assert.equal(s.counts.accepted,0)
    f.db.audit()
  }
})
const broken=bytes=>Buffer.from(bytes.toString().replace('"method":"answer method"','"method":"invalid "inner" text"'))
const accept=s=>{assert.equal(s.mode,'COMPLETE');assert.equal(s.counts.accepted,1);assert.equal(s.recovery.operatorRevisions,0)}
function verify(f){
  const folder=join(f.folder,'export')
  exportStudy(f.db,folder)
  const checked=verifyExport(folder)
  assert.equal(checked.reproducedPrograms,4)
  assert.equal(checked.replayedAcceptances,1)
}
for(const handoff of ['','research-files']){
  test((handoff||'JSON')+' retries consecutive damaged text, syntax and predictions, then resumes both reviews',async t=>{
    const f=simulated(t,{handoff,edit(a,{header:h}){
      if(h.stage!=='answer')return
      if(h.revision===2)code(a).text='rows=>rows.map(a=>5a)'
      if(h.revision===3)code(a).text='rows=>rows.map(()=>0)'
    },change:(bytes,{header:h})=>h.revision===1?broken(bytes):bytes})
    await f.until(s=>s.stage==='answer')
    const bad=f.current().bytes
    assert.equal(await f.read(),null)
    assert.equal(f.db.pending().staged.suspect.sha256,sha256(bad))
    assert.equal(f.db.take(f.db.pending().ticket,'premature'),null)
    assert.equal(fileHistory(f.db.audit()).rows.at(-1).phase,'RECHECKING')
    f.advance(14999)
    f.reopen()
    assert.equal(await f.read(),null)
    assert.equal(f.sends.length,2)
    f.advance(1)
    const response=await f.read()
    assert.match(response.receipt.repair,/Invalid private envelope/)
    const reads=f.reads
    f.current().bytes=Buffer.from('changed after capture')
    f.reopen()
    const replay=await f.read()
    assert.deepEqual(replay.receipt.original.bytes,bad)
    assert.equal(reads,f.reads)
    const s=await f.finish()
    accept(s)
    assert.equal(s.recovery.packageRepairs,3)
    assert.equal(s.recovery.damagedFiles,3)
    assert.equal(s.counts.rawAnswerSubmissions,4)
    assert.equal(s.counts.originalAnswers,1)
    const a=f.db.audit(),answers=a.jobs.filter(j=>j.stage==='answer')
    assert.equal(answers.length,4)
    assert.deepEqual(answers.map(x=>x.header.attempt),[1,1,1,1])
    assert.deepEqual(answers.map(x=>x.header.revision),[1,2,3,4])
    assert.match(answers[2].header.amendment.reason,/line 1, column/)
    assert.match(answers[3].header.amendment.reason,/case 0/)
    assert.equal(new Set(f.sends).size,6)
    assert.equal(a.work.accepted[0].records.answer,answers[3].id)
    const corrections=fileHistory(a).rows.filter(x=>x.nextCorrection)
    assert.equal(corrections.length,3)
    assert(corrections.every(x=>x.phase==='REPAIR'&&x.confirmedAfterMs>=15000&&x.captureToCorrectionMs>=0))
    for(const j of answers)assert(j.files.every(x=>/^(inputs|plan\/question|amendment)\//.test(x.name)))
    verify(f)
    const tampered=structuredClone(a)
    tampered.log.find(x=>x.event==='REPAIR_DUE').sequence=99
    assert.throws(()=>validateLedger(tampered,reproducible),/repair sequence/)
    a.log.find(x=>x.event==='SUSPECT_FILE').sha256=sha256('forged')
    assert.throws(()=>validateLedger(a,reproducible),/suspect/)
  })
}

test('corrected content under a newer revision beats a pending repair even with a stale listing time',async t=>{
  const f=simulated(t,{change:broken})
  await f.until(s=>s.stage==='answer')
  assert.equal(await f.read(),null)
  const item=f.current()
  item.bytes=item.correct
  item.version=key()
  f.advance(15001)
  const s=await f.finish()
  accept(s)
  assert.equal(s.recovery.packageRepairs,0)
  assert.equal(f.sends.length,3)
  verify(f)
})

test('a foreign or ambiguous header, a draft or a shared file cannot authorize a correction',async t=>{
  const f=simulated(t,{handoff:''})
  await f.until(s=>s.stage==='answer')
  const p=f.db.pending(),doc=f.current(),bad=broken(doc.bytes).toString()
  for(const raw of [bad.slice(0,-1),bad.replace(p.ticket.offer,key()),
    bad.replace('"challenge":"','"challenge":"foreign-'),bad.replace('"hold":""','"hold":"stop"'),
    bad.replace('"data":','"offer":"foreign","data":')]){
    doc.bytes=Buffer.from(raw)
    assert.equal(await f.read(),null)
    f.advance(20000)
    assert.equal(await f.read(),null)
    assert.equal(f.db.pending().staged.suspect,undefined)
  }
  doc.bytes=Buffer.from(bad)
  f.shared=true
  await assert.rejects(f.read(),/Unverified/)
  assert.equal(f.sends.length,2)
  assert(!f.db.pending().claimed)
})

test('a persistent package error stops at its own budget and the cutoff wins over a pending repair',async t=>{
  for(const cutoff of [3600000,6000]){
    const f=simulated(t,{cutoff,change:broken})
    const s=await f.finish()
    assert.equal(s.mode,cutoff<15000?'WRAPPED':'HOLD')
    assert.equal(s.counts.accepted,0)
    assert.equal(f.sends.length,cutoff<15000?2:5)
    assert.equal(f.db.offer(),null)
    f.db.audit()
  }
})
