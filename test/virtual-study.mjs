// A deterministic virtual event queue. No waiting, clients, requests, model
// calls or fabricated measurements. Durations are stress inputs, not forecasts.
import assert from 'node:assert/strict'
import {open,settings,receipt} from './research-fixture.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {key} from '../src/runs/state.mjs'

const faults=new Map([
  ['1/peerCheck','configured-only'],['1/answer','offline'],['2/review','authorized-later'],
  ['3/answer','delivered-idle'],['4/reverse','dead-letter'],['5/answer','unknown-after-claim'],
  ['6/answer','stored-without-event'],['7/review','non-execution-proven'],
  ['8/reverse','late-negative'],['9/answer','blocked-send'],['10/decide','missing-route'],
  ['12/answer','duplicate'],['14/reverse','failed-before-claim'],
  ['17/plan','busy-first-pass'],['19/answer','dead-letter-after-start'],
  ['20/reverse','missing-evidence'],['21/review','lost-result-response']
])

export async function drill(serviceMs) {
  let t=0
  const now=()=>t
  const db=open(':memory:',{project:'Stress',run:key()},now)
  const deadline=8*3600000
  const cfg=settings(0,{deadline,cap:30,routes:{host:['a','b'],peer:['c','d']}})
  db.start(cfg)
  const failures=new Map(),started=new Set(),starts=[],revoked=[],unknown=[]
  const schedule=new Map()
  let active,repeated,steps=0,reads=0
  function notify(ticket) {
    const state=db.status()
    const name=state.round+'/'+state.stage
    const kind=faults.get(name)
    const injected=kind && failures.get(kind)
    const fault=injected && (kind!=='busy-first-pass' || state.attempts>2)?null:kind
    if (fault && !injected) failures.set(kind,{job:state.job,firstOffer:ticket.offer,round:state.round,
      incident:kind,at:t})
    const type={'configured-only':'configured','offline':'offline','authorized-later':'auth-required',
      'delivered-idle':'delivered','dead-letter':'dead-letter','busy-first-pass':'unavailable'}[fault]
    if (type || fault==='failed-before-claim') {
      revoked.push(ticket)
      if (fault==='failed-before-claim') throw Error(fault)
      return {type,id:key(),triggerAt:t}
    }
    const triggerAt=t
    const claim=db.take(ticket,key())
    assert.ok(claim)
    if (fault==='non-execution-proven') {
      schedule.set(ticket.offer,{negative:true})
      return null
    }
    assert.ok(!started.has(ticket.job),'Duplicate execution')
    starts.push({job:ticket.job,at:t})
    started.add(ticket.job)
    if (revoked.length) assert.equal(db.take(revoked.shift(),'expired'),null)
    if (repeated) {
      assert.equal(db.receive(repeated.ticket,repeated.receipt),'DUPLICATE')
      repeated=null
    }
    const execution=key()
    assert.equal(db.running(claim.ticket,{id:execution,startedAt:t}),true)
    const delay=state.stage.endsWith('Check') ? 1000 : serviceMs+((started.size*29597)%37000)
    active={offer:ticket.offer,claim,due:t+delay,fault,execution}
    schedule.set(ticket.offer,active)
    if (fault==='unknown-after-claim') throw Error(fault)
    if (fault==='dead-letter-after-start') db.signal(ticket,{type:'dead-letter',id:key()})
    if (fault==='blocked-send') db.signal(ticket,{type:'confirmation',id:key()})
    if (fault==='late-negative') {
      const p=db.pending()
      db.reconcile(p.ticket,{kind:'running',id:key(),worker:p.worker})
      assert.equal(db.reconcile(p.ticket,{kind:'not-started',id:key(),worker:p.worker}),false)
    }
    return {type:'delivered',id:key(),triggerAt}
  }
  function read(pending) {
    reads++
    const row=schedule.get(pending.ticket.offer)
    if (!row) return null
    if (row.negative) return {proof:{kind:'not-started',worker:pending.worker,id:key()}}
    if (t<row.due) return {proof:{kind:'running',id:key()}}
    row.original??=receipt(row.claim,row.execution,row.fault==='blocked-send'?'private-file':'direct')
    if (row.fault==='lost-result-response' && !row.lost) {
      row.lost=true
      throw Error(row.fault)
    }
    if (row.fault==='missing-route') delete row.original.data.route
    if (row.fault==='missing-evidence') row.original.files.pop()
    if (row.fault==='duplicate') repeated={ticket:row.claim.ticket,receipt:row.original}
    active=null
    return {receipt:row.original}
  }
  const port={notify,read}
  const driver=researchDriver(db,{a:port,b:port,c:port,d:port},{now,onError:e=>unknown.push(e.message)})
  try {
    let s
    for (;;) {
      assert.ok(++steps<1500,'No state progress')
      s=await driver.wake()
      if (s.mode!=='ACTIVE') break
      assert.ok(s.due>t,'Busy loop')
      const event=active && !['stored-without-event','blocked-send'].includes(active.fault) &&
        !active.lost && active.due>t ? active.due:Infinity
      t=Math.min(s.due,event)
    }
    assert.equal(failures.size,faults.size)
    assert.deepEqual(unknown,['unknown-after-claim','failed-before-claim','lost-result-response'])
    if (s.mode==='EXPIRED') {
      assert.ok(active)
      t=Math.max(t,active.due)
      const r=receipt(active.claim,active.execution)
      assert.equal(db.receive(active.claim.ticket,r),'ARCHIVED')
      assert.equal(db.process(),false)
      assert.equal(db.offer(),null)
      s=db.status()
    }
    const a=db.audit()
    const accepted=a.work.accepted.length
    const last=a.jobs.at(-1)
    const evidence=[]
    for (const [kind,incident] of failures) {
      const job=a.jobs.find(j=>j.id===incident.job)
      assert.ok(job?.result && accepted>incident.round,'Interrupted or missing successor: '+kind)
      const next=a.jobs.filter(j=>j.round===incident.round+1 && j.stage==='answer' && !j.superseded)
      assert.equal(next.length,1)
      evidence.push({incident:kind,round:incident.round,offers:job.offers.length,
        sameAction:!job.superseded,amendment:job.superseded??null,
        finishedAtMs:job.finished??job.result.received,subsequentRound:incident.round+1})
    }
    for (const j of a.jobs) assert.ok(j.claim.at<deadline && j.result.received<deadline)
    assert.ok(Object.values(s.memberEvidence).every(v=>v===0))
    assert.ok(s.counts.crossReviews>=accepted && s.counts.crossReviews<=accepted+1)
    assert.equal(s.counts.routeChecks,Math.floor(accepted/5))
    const newTasksAfterEnd=starts.filter(x=>x.at>=deadline).length
    const duplicateStarts=starts.length-started.size
    assert.equal(newTasksAfterEnd,0)
    assert.equal(duplicateStarts,0)
    return {mode:s.mode,grantMs:deadline,simulatedTimeAtCloseMs:Math.min(t,deadline),
      lastFinishedActionMs:last.finished,serviceFloorMs:serviceMs,transitions:steps,readbacks:reads,
      attemptedActions:started.size,accepted,routeChecks:s.counts.routeChecks,archive:s.counts.quarantined,
      newTasksAfterEnd,duplicateStarts,memberExecutions:s.memberEvidence.executions,evidence}
  } finally {db.close()}
}

if (import.meta.main) {
  const within=await drill(155000),overrun=await drill(215000)
  assert.equal(within.mode,'COMPLETE')
  assert.equal(within.accepted,30)
  assert.equal(overrun.mode,'EXPIRED')
  assert.equal(overrun.archive,1)
  console.log(JSON.stringify({scope:'Simulated timing and agents only. No live latency measurements.',
    within,overrun},null,2))
}
