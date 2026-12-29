import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture, simulated, step, execute, receipt} from './research-fixture.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {applyCorrection, describe, packet, verifyPacket} from '../src/research/files.mjs'
import {distribution} from '../src/research/metrics.mjs'
import {key} from '../src/runs/state.mjs'

function ready(f) {
  step(f)
  step(f)
  step(f)
  assert.equal(f.db.status().stage,'answer')
}

test('a wall-clock jump invalidates a local timing sample without losing the claimed turn',async t=>{
  for(const drift of [-100,100]){
    const f=fixture(t)
    const o=f.db.offer()
    const delivered={type:'delivered',id:o.offer,triggerAt:f.now()+drift}
    assert.throws(()=>f.db.signal(o,delivered),/Bad trigger clock/)
    const claim=f.db.take(o,'worker')
    assert(f.db.signal(o,delivered))
    assert.equal(f.db.receive(claim.ticket,receipt(claim,key())),'RECEIVED')
    const end=await simulated(f).wake()
    assert.equal(end.mode,'COMPLETE')
    const s=f.db.audit()
    assert.equal(s.jobs.length,12)
    assert.equal(s.jobs[0].offers[0].triggerAt,undefined)
    assert.equal(s.log.filter(e=>e.event==='TRIGGER_CLOCK_MISMATCH').length,1)
  }
})

test('a false readiness claim switches the initial probe and reuses the working receiver',async t=>{
  const f=fixture(t)
  step(f)
  const attempts=[]
  const driver=simulated(f,{primary:{
    notify(ticket) {
      attempts.push(ticket.job)
      const claim=f.db.take(ticket,'inactive')
      const response=receipt(claim)
      response.data={active:true,subscribed:true}
      f.db.receive(claim.ticket,response)
    },read(){return null}
  }})
  const state=await driver.wake()
  assert.equal(state.mode,'COMPLETE')
  assert.equal(attempts.length,1)
  assert.equal(state.verified.peer.route,'backup')
  assert.equal(state.counts.accepted,2)
  const s=f.db.audit()
  assert.equal(s.jobs.filter(j=>j.stage==='peerCheck').length,2)
  assert.ok(s.jobs.filter(j=>j.stage==='answer').every(j=>j.claim.route==='backup'))
})

test('an offline receiver, failed subscription, dead letter and delivered-but-idle recover the same task',async t=>{
  for (const type of ['offline','configured','dead-letter','delivered','subscribed','event']) {
    const f=fixture(t)
    ready(f)
    let blocked,reads=0
    const driver=simulated(f,{primary:{
      notify(ticket) { blocked=ticket; return {type,id:key(),triggerAt:f.now()} },
      read() { reads++ }
    }})
    let out=await driver.wake()
    if (out.mode !== 'COMPLETE') {
      assert.equal(out.counts.originalAnswers,0)
      assert.equal(out.counts.executions,3)
      assert.equal(out.phase,'OFFERED')
      f.time(20000)
      out=await driver.wake()
      assert.ok(reads)
      // Trigger automatic recovery for subsequent peer turns too.
      while (out.mode==='ACTIVE') {
        f.time(20000)
        out=await driver.wake()
      }
    }
    assert.equal(out.counts.accepted,2)
    assert.equal(out.counts.latency.recovery.samples,4)
    assert.equal(out.counts.latencyByActor.peer.recovery.samples,4)
    assert.equal(out.counts.latencyByActor.host.recovery.samples,0)
    assert.equal(out.counts.timedStarts,12)
    assert.equal(out.memberEvidence.timedStarts,0)
    const job=f.db.audit().jobs.find(x=>x.stage==='answer')
    assert.equal(job.claim.route,'backup')
    assert.equal(job.offers.length,2)
    assert.equal(f.db.take(blocked,'stale'),null)
  }
})

test('unknown delivery reads back the actual worker, unclaimed and provably absent cases separately',async t=>{
  for (const response of ['stored','ambiguous','absent']) {
    const f=fixture(t), {db,now,time}=f
    ready(f)
    const original=db.status().job
    let offered=0,read=0,saved
    const regular={
      notify(n) {execute(db,n,{now,advance:time})},
      read() {}
    }
    const port={
      notify(n) {
        if (n.job!==original) return regular.notify(n)
        offered++
        if (response==='stored') {
          const got=db.take(n,'actual')
          saved=receipt(got)
        }
        throw Error('lost response')
      },
      read() {
        read++
        if (saved) return {receipt:saved}
        if (response==='absent') return {proof:{kind:'undelivered',id:key()}}
      }
    }
    const driver=researchDriver(db,{localA:regular,primary:port,backup:regular},{now})
    let status=await driver.wake()
    if (status.mode!=='COMPLETE') {
      assert.equal(status.job,original)
      time(20001)
      status=await driver.wake()
    }
    assert.equal(status.counts.accepted,2)
    assert.equal(offered,1)
    assert.ok(read>0)
    assert.equal(db.audit().jobs.filter(j=>j.id===original).length,1)
  }
})

test('a slow authorized monitor can claim during backoff or after an unavailable fallback',async t=>{
  for(const alternate of [false,true]){
    const f=fixture(t,{routes:{host:['localA'],peer:alternate?['primary','backup']:['primary']}})
    ready(f)
    const first=f.db.status().job
    const notices=[]
    const driver=simulated(f,{
      primary:{
        notify(ticket) {
          if(ticket.job!==first) return void execute(f.db,ticket,{now:f.now,advance:f.time})
          notices.push(ticket)
          return {type:'delivered',id:key()}
        },read(){return null}
      },
      backup:{notify:()=>({type:'offline',id:key()}),read:()=>null}
    })
    await driver.wake()
    f.time(20000)
    const delayed=await driver.wake()
    if(alternate) {
      f.time(delayed.due-f.now())
      await driver.wake()
      assert.equal(notices.length,2)
      assert.equal(f.db.take(notices[0],'stale'),null)
      f.time(35000)
    } else {
      assert.equal(f.db.pending().replaceable,true)
      assert.equal(delayed.due-f.now(),20000)
      f.time(15000)
    }
    const claim=f.db.take(notices.at(-1),'slow-worker')
    assert.ok(claim)
    f.db.receive(claim.ticket,receipt(claim))
    assert.equal((await driver.wake()).counts.accepted,2)
    assert.equal(f.db.audit().jobs.filter(j=>j.id===first).length,1)
  }
})

test('confirmation previews are rejected, a private original wakes review even if the event is missing',async t=>{
  const f=fixture(t), {db}=f
  ready(f)
  const n=db.offer(), claimed=db.take(n,'app')
  db.signal(n,{type:'confirmation',id:key()})
  const original=receipt(claimed,key(),'private-file')
  assert.throws(()=>db.receive(claimed.ticket,{...original,source:'preview'}))
  assert.throws(()=>db.receive(claimed.ticket,{...original,final:false}))
  assert.equal(db.status().counts.originalAnswers,0)
  const driver=simulated(f,{primary:{
    read:()=>({receipt:original}),
    notify:ticket=>{execute(db,ticket,{now:f.now,advance:f.time})}
  }})
  const status=await driver.wake()
  assert.equal(status.counts.accepted,2)
  assert.equal(status.counts.latency.normal.unknown,1)
  assert.equal(db.audit().jobs[3].result.source,'private-file')
})

test('out-of-order, repeated, mismatched, and competing completions never duplicate the next action',async t=>{
  const f=fixture(t),{db}=f
  ready(f)
  const n=db.offer(), claim=db.take(n,'worker')
  const r=receipt(claim)
  assert.throws(()=>db.receive(claim.ticket,{...r,challenge:key()}))
  assert.equal(db.take(n,'race'),null)
  assert.equal(db.receive(claim.ticket,r),'RECEIVED')
  assert.equal(db.receive(claim.ticket,{...r,id:key()}),'DUPLICATE')
  assert.equal(db.running(claim.ticket,{id:r.execution} ),false)
  assert.equal(db.process(),true)
  assert.equal(db.receive(claim.ticket,{...r,id:key(),data:{...r.data,conclusion:'changed'}}),'ARCHIVED')
  assert.equal(db.process(),false)
  assert.equal(db.status().stage,'review')
  assert.equal(db.signal(n,{type:'dead-letter',id:key()}),false)
  const result=await simulated(f).wake()
  assert.equal(result.counts.accepted,2)
  assert.equal(result.counts.quarantined,1)
  assert.equal(db.audit().jobs.length,12)
})

test('last authorized instant, inbox archive, stop, pause and a result arriving in a different project',async t=>{
  const old=fixture(t), fresh=fixture(t)
  ready(old)
  const take=old.db.take(old.db.offer(),'worker')
  const original=receipt(take)
  old.time(28800000)
  assert.equal(old.db.receive(take.ticket,original),'ARCHIVED')
  assert.equal(old.db.receive(take.ticket,original),'DUPLICATE')
  assert.equal(old.db.status().mode,'EXPIRED')
  assert.equal(old.db.status().counts.accepted,0)
  assert.equal(old.db.control('resume'),'EXPIRED')
  assert.equal(old.db.offer(),null)
  assert.throws(()=>fresh.db.receive(take.ticket,original))
  ready(fresh)
  const other=fresh.db.take(fresh.db.offer(),'different')
  fresh.db.control('pause')
  fresh.db.receive(other.ticket,receipt(other))
  assert.equal(fresh.db.process(),false)
  assert.equal(fresh.db.control('resume'),'ACTIVE')
  assert.equal((await simulated(fresh).wake()).counts.accepted,2)
  const stopped=fixture(t)
  const issued=stopped.db.offer()
  stopped.db.control('stop')
  assert.equal(stopped.db.take(issued,'stale'),null)
  assert.equal(stopped.db.control('resume'),'STOPPED')
})

test('mistyped hash and missing or altered bytes are separated from a legitimate correction',async t=>{
  const f=fixture(t), {db}=f
  ready(f)
  const n=db.offer(), msg=key()
  db.signal(n,{type:'delivered',id:msg})
  const claim=db.take(n,'peer')
  const {manifest}=claim.request
  const declared=structuredClone(manifest)
  declared[0].sha256='a'.repeat(64)
  assert.throws(()=>verifyPacket({...claim.request,manifest:declared}))
  const result=receipt(claim)
  const altered=structuredClone(result)
  altered.files[0].sha256='1'.repeat(64)
  assert.throws(()=>db.receive(claim.ticket,altered))
  const correction={job:n.job,message:msg,declared}
  assert.throws(()=>db.correct({...correction,message:'different'}))
  const fix=db.correct(correction)
  assert.equal(fix.changes[0].now,manifest[0].sha256)
  const observed={...claim.request,manifest:declared}
  assert.equal(applyCorrection(observed,msg,fix).digest,claim.request.digest)
  assert.throws(()=>applyCorrection({...observed,files:observed.files.slice(1)},msg,fix))
  assert.throws(()=>applyCorrection(observed,msg,{...fix,manifest:declared}))
  const restored=db.restore(claim.ticket,correction)
  assert.deepEqual(restored.request,claim.request)
  assert.deepEqual(restored.correction,fix)
  assert.throws(()=>db.restore({...claim.ticket,token:key()},correction))
  assert.equal(db.correct(correction),null)
  assert.equal(db.status().counts.accepted,0)
  assert.equal(db.status().job,n.job)
  assert.equal(db.receive(claim.ticket,result),'RECEIVED')
  const finished=await simulated(f).wake()
  assert.equal(finished.counts.corrections,1)
  assert.equal(finished.counts.accepted,2)
  assert.equal(finished.counts.originalAnswers,2)
  assert.throws(()=>db.restore(claim.ticket,correction))
  assert.equal(db.audit().corrections.length,1)
})

test('blind input has no host solution, later reviews require both packages',async t=>{
  const f=fixture(t)
  ready(f)
  const answer=step(f)
  const body=JSON.stringify(answer.claim.request)
  assert.deepEqual(answer.claim.request.files.map(f=>f.name),['inputs/input.csv','plan/question/task.md'])
  assert.ok(!body.includes('Offline specimen conclusion'))
  assert.equal(answer.claim.request.header.details.plan,undefined)
  const review=step(f)
  for (const name of ['plan/solution/report.md','answer/solution/report.md'])
    assert.ok(review.claim.request.files.some(file=>file.name===name))
  const reverse=step(f)
  assert.ok(reverse.claim.request.files.some(file=>file.name==='review/review/log/example.txt'))
  assert.equal(f.db.status().counts.accepted,0)
  assert.equal(f.db.status().counts.crossReviews,1)
  assert.equal((await simulated(f).wake()).counts.accepted,2)
})

test('revision and explicitly authorized rerun stay on the same round and cannot consume a stale ticket',async t=>{
  for (const kind of ['revision','rerun']) {
    const f=fixture(t), {db}=f
    ready(f)
    const {claim,response}=step(f,{edit:r=>{r.data={hold:'Missing experiment log'}}})
    assert.equal(db.status().mode,'HOLD')
    assert.equal(db.offer(),null)
    const job=db.revise({job:claim.ticket.job,kind,reason:'Resolved missing evidence'})
    assert.equal(job.split(':').slice(-2).join(':'),kind==='revision'?'1:2':'2:1')
    assert.equal(db.receive(claim.ticket,response),'DUPLICATE')
    const out=await simulated(f).wake()
    assert.equal(out.counts.originalAnswers,2)
    assert.equal(out.counts.accepted,2)
    assert.equal(db.audit().jobs.length,13)
  }
})

test('lossless binary transfer and safe filenames',()=>{
  const data=Buffer.alloc(1024*1024,0xff).toString('base64')
  const p=packet({key:key()},[{name:'machine/input.bin',base64:data},{name:'utf8.txt',text:'alpha\r\nbeta\n'}])
  assert.equal(verifyPacket(p).manifest[0].size,1024*1024)
  assert.throws(()=>verifyPacket({...p,files:p.files.slice(0,1)}))
  for (const name of ['CON','../file','bad./next','abs\\x','t:stream','/file','a//b'])
    assert.throws(()=>describe([{name,text:'bad'}]))
  assert.throws(()=>describe([{name:'A',text:'a'},{name:'a',text:'a'}]))
  assert.deepEqual(distribution([99,4,1,7]),{samples:4,medianMs:5.5,p95Ms:99,maxMs:99})
})
