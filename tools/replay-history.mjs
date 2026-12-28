// Source timestamps and counts are observations. All actions after each injected
// breakpoint use explicit offline actors; they are not live subscriber evidence.
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {key} from '../src/runs/state.mjs'
import {applyCorrection,corrections,verifyPacket} from '../src/research/files.mjs'
import {summarizeWeb} from './legacy-evidence.mjs'
import {open,receipt,settings,simulated,step} from '../test/research-fixture.mjs'

function lane(root,cap,deadline,overrides={},probePeer=true) {
  const ref={project:'History',run:key()}
  const path=join(root,ref.run+'.wake.sqlite')
  let clock=0
  const now=()=>clock
  const f={db:open(path,ref,now),now,time:ms=>{clock+=ms},at:at=>{
    assert.ok(clock<=at,'Cannot use future evidence')
    clock=at
  },restart(){f.db.close();f.db=open(path,ref,now)}}
  f.db.start(settings(0,{deadline,cap,...overrides}))
  step(f)
  if (probePeer) step(f)
  return f
}
function original(db,ticket,source='direct') {
  const claim=db.take(ticket,'offline-worker')
  const answer=receipt(claim,key(),source)
  assert.equal(db.receive(claim.ticket,answer),'RECEIVED')
  return {ticket:claim.ticket,answer}
}

function takeoverSlots(history,row,next) {
  return history.slots.filter(([scheduled,started,completed,status])=>status==='completed' &&
    scheduled>=row.answer+history.takeoverAge && started>=row.review+history.takeoverAge &&
    completed<next.plan)
}

async function night(root,history,restoreAt,afterCommit=false) {
  const rows=history.rows.filter(row=>row.lane==='B').slice(0,restoreAt?restoreAt+1:undefined)
  const f=lane(root,rows.length,history.end)
  const after=[]
  let before,first
  async function resume(n) {
    const start=f.now()
    f.restart()
    const interrupted=f.db.status()
    const events=[]
    const end=await simulated(f,{},ticket=>events.push(ticket.job)).wake()
    const s=f.db.audit()
    const jobs=s.jobs.filter(j=>j.round===n+1 && j.stage==='answer')
    assert.equal(jobs.length,1)
    assert.equal(jobs[0].offers.length,1)
    assert.equal(end.counts.accepted,n+1)
    assert.equal(new Set(events).size,events.length)
    assert.equal(end.memberEvidence.accepted,0)
    return {afterRestart:{stage:interrupted.stage,phase:interrupted.phase},automaticallyExecuted:events.length,
      subsequentAnswerJobs:jobs.length,completed:end.counts.accepted,
      syntheticToNextQuestionPickupMs:jobs[0].claim.at-start}
  }
  try {
    for (const row of rows) {
      f.at(row.plan)
      step(f)
      f.at(row.ask)
      const ticket=f.db.offer()
      if (row.n===1) first=ticket
      f.at(row.mail)
      f.db.signal(ticket,{type:'delivered',id:key()})
      assert.equal(f.db.status().counts.originalAnswers,row.n-1)
      f.at(row.answer)
      const saved=original(f.db,ticket)
      if (restoreAt===1 && row.n===1) return await resume(1)
      if (row.n===1) f.restart()
      assert.ok(f.db.process())
      const start=f.db.offer()
      assert.equal(f.db.status().stage,'review')
      const reviewDue=f.now()
      assert.equal(reviewDue,row.answer)
      assert.equal(f.db.receive(saved.ticket,saved.answer),'DUPLICATE')
      if (row.n===2) {
        f.at(rows[0].pushFailed)
        const prior=f.db.status().job
        assert.equal(f.db.signal(first,{type:'dead-letter',id:key()}),false)
        assert.equal(f.db.status().job,prior)
      }
      f.at(row.review)
      original(f.db,start)
      f.db.process()
      if (restoreAt===9 && row.n===9 && !afterCommit) return await resume(9)
      for (const phase of ['reverse','decide']) {
        assert.equal(f.db.status().stage,phase)
        original(f.db,f.db.offer())
        f.db.process()
      }
      if (row.n===9) f.restart()
      const state=f.db.status()
      assert.equal(state.counts.accepted,row.n)
      const next=rows[row.n]
      if (next) {
        assert.equal(state.stage,'plan')
        assert.equal(state.due,row.review)
        assert.equal(f.db.process(),false)
      }
      after.push({n:row.n,reviewDue:reviewDue-row.answer,nextIntentDue:next?state.due-row.review:null})
      if (row.n===9) {
        const missed=takeoverSlots(history,row,next)
        const [scheduled,started,completed]=missed[0]
        if (afterCommit) {
          // Inject an interruption after the new bilateral decision. Reopen
          // at the actual start of the historical task that did not continue.
          f.at(started)
          const result=await resume(9)
          assert.equal(result.afterRestart.stage,'plan')
          assert.ok(f.now()<completed)
          return {...result,syntheticResumptionAt:started,syntheticFinishAt:f.now()}
        }
        before={answerToReview:row.review-row.answer,reviewToPlan:next.plan-row.review,
          planToDispatch:next.ask-next.plan,reviewToDispatch:next.ask-row.review,
          missedSlots:missed.length,scheduledAt:scheduled,startedAt:started,completedAt:completed,
          ageAtStart:started-row.review,takeoverThreshold:history.takeoverAge,
          actualBranchDecision:null}
      }
    }
    const s=f.db.audit()
    assert.equal(s.mode,'COMPLETE')
    const unique=new Set(s.jobs.map(j=>j.id))
    assert.equal(unique.size,s.jobs.length)
    return {before,after,reviewLag:rows[0].review-rows[0].answer,
      offlineCompleted:s.work.accepted.length,routeChecks:s.work.routes.map(x=>x.n),
      nextQuestions:s.jobs.filter(j=>j.round===10 && j.stage==='answer').length}
  } finally {f.db.close()}
}

async function late(root,history) {
  const row=history.rows.find(r=>r.lane==='A')
  const f=lane(root,15,history.end), fresh=lane(root,2,history.end*3)
  try {
    f.at(row.plan)
    step(f)
    f.at(row.ask)
    const n=f.db.offer()
    f.at(row.mail)
    f.db.signal(n,{type:'delivered',id:key()})
    // The pickup timestamp is unknown. Supply an offline claim without measuring it.
    const claim=f.db.take(n,'archive-owner')
    f.at(row.pushFailed)
    f.db.signal(n,{type:'dead-letter',id:key()})
    f.at(history.end)
    assert.equal(f.db.status().mode,'EXPIRED')
    f.at(row.answer)
    fresh.at(row.answer)
    const result=receipt(claim)
    assert.equal(f.db.receive(claim.ticket,result),'ARCHIVED')
    assert.throws(()=>fresh.db.receive(claim.ticket,result))
    assert.equal(f.db.offer(),null)
    const newRun=await simulated(fresh).wake()
    return {lateBy:row.answer-history.end,wait:row.answer-row.ask,
      oldReviewJobs:f.db.audit().jobs.filter(j=>j.stage==='review').length,
      archived:f.db.status().counts.quarantined,newCompleted:newRun.counts.accepted}
  } finally {f.db.close();fresh.db.close()}
}

async function unavailable(root,history,auth,only=false) {
  const f=lane(root,2,history.end,only ? {routes:{host:['localA'],peer:['primary']}}:{})
  try {
    step(f)
    f.at(history.ask)
    const n=f.db.offer()
    f.at(history.mail)
    f.db.signal(n,{type:auth?'auth-required':'delivered',id:key()})
    const observed=f.db.status()
    assert.equal(observed.counts.originalAnswers,0)
    f.at(observed.due)
    f.restart()
    const out=await simulated(f).wake()
    const task=f.db.audit().jobs.find(j=>j.id===n.job)
    assert.equal(task.claim.route,only?'primary':'backup')
    assert.equal(out.counts.accepted,2)
    assert.equal(f.db.take(n,'late'),null)
    return {injected:auth?'verification required':'notification without worker',
      sameJob:task.id===n.job,executions:task.result?1:0,completed:out.counts.accepted,
      recoveredRoute:task.claim.route,recoveredAt:task.claim.at}
  } finally {f.db.close()}
}

// Start without a receiver proof, on one authorized route. Preserve the
// observed window and the first marker times. No service is assumed to exist
// in the negative control. The other branch injects a late return to service.
async function coldStart(root,history,availableAt) {
  const f=lane(root,2,history.end,{routes:{host:['localA'],peer:['primary']}},false)
  const job=f.db.status().job,missed=[]
  let reopened=false
  try {
    f.at(history.ask)
    const missing={
      notify(ticket) {
        assert.equal(ticket.job,job)
        if (!missed.length) f.at(history.mail)
        missed.push(ticket)
        return {type:'delivered',id:key()}
      },
      read(){return null}
    }
    let result
    do {
      const ready=availableAt!==null && f.now()>=availableAt
      result=await simulated(f,ready?{}:{primary:missing}).wake()
      if (result.mode!=='ACTIVE') break
      assert.ok(result.due>f.now() && result.due<=history.end)
      assert.equal(result.stage,'peerCheck')
      assert.equal(result.counts.accepted,0)
      f.at(result.due)
      if (!reopened && f.now()>=history.end/4) {
        f.restart()
        assert.equal(f.db.status().job,job)
        reopened=true
      }
    } while (true)
    assert.ok(reopened && missed.length>1)
    const ledger=f.db.audit()
    const probe=ledger.jobs.find(j=>j.stage==='peerCheck')
    const starts=ledger.jobs.filter(j=>j.stage==='answer')
    assert.equal(result.memberEvidence.executions,0)
    assert.equal(result.mode,availableAt===null?'EXPIRED':'COMPLETE')
    assert.equal(starts.length,availableAt===null?0:2)
    if (probe) {
      assert.equal(probe.id,job)
      assert.equal(probe.offers.length,missed.length+1)
      assert.ok(starts.every(j=>j.claim.at>probe.finished))
      assert.equal(result.counts.accepted,2)
    }
    for (const old of missed) assert.equal(f.db.take(old,'stale'),null)
    return {syntheticServiceReturnAt:availableAt,firstProbePickup:probe?.claim.at??null,
      mode:result.mode,deliveredWithoutPickup:missed.length,originalProbeRetained:reopened,
      researchAnswerJobs:starts.length,completeRounds:result.counts.accepted,until:history.end}
  } finally {f.db.close()}
}

async function twinDeadLetters(root,history) {
  const cases=[]
  for (const row of history.rows.filter(r=>r.n===1)) {
    const f=lane(root,2,history.end)
    try {
      f.at(row.plan)
      step(f)
      f.at(row.ask)
      const t=f.db.offer()
      f.at(row.mail)
      f.db.signal(t,{type:'delivered',id:key()})
      const hadOriginal=row.answer<row.pushFailed
      if (hadOriginal) {
        f.at(row.answer)
        original(f.db,t)
        f.at(row.review)
        f.db.process()
        step(f)
      }
      f.at(row.pushFailed)
      const changed=f.db.signal(t,{type:'dead-letter',id:key()})
      assert.equal(changed,!hadOriginal)
      const state=f.db.status()
      f.restart()
      const end=await simulated(f).wake()
      const rows=f.db.audit().jobs.filter(j=>j.id===t.job)
      assert.equal(rows.length,1)
      assert.equal(rows[0].offers.length,hadOriginal?1:2)
      assert.equal(end.counts.accepted,2)
      cases.push({lane:row.lane,observedDeadLetterAt:row.pushFailed,answerAlreadyRecorded:hadOriginal,
        staleEvidenceIgnored:!changed,stageAtRecovery:state.stage,notices:rows[0].offers.length,
        executedOn:rows[0].claim.route,originalJobs:rows.length,completed:end.counts.accepted})
    } finally {f.db.close()}
  }
  return cases
}

async function documents(root,d) {
  const f=lane(root,3,28800000)
  const at=name=>d.events.find(e=>e.name===name).at
  try {
    step(f)
    step(f)
    step(f)
    step(f)
    step(f)
    step(f)
    const pickup=f.db.offer()
    f.at(at('R02-DOC'))
    f.db.signal(pickup,{type:'delivered',id:key()})
    const claim=f.db.take(pickup,'peer')
    f.db.signal(pickup,{type:'confirmation',id:key()})
    f.at(at('R02-ANSWER'))
    const raw=receipt(claim,key(),'private-file')
    assert.throws(()=>f.db.receive(claim.ticket,{...raw,source:'preview'}))
    f.db.receive(claim.ticket,raw)
    f.restart()
    f.db.process()
    step(f)
    const reverse=f.db.offer()
    f.at(at('R02-CROSSREVIEW'))
    f.db.signal(reverse,{type:'confirmation',id:key()})
    f.at(at('R02-REVIEW'))
    original(f.db,reverse,'private-file')
    f.db.process()
    const status=await simulated(f).wake()
    assert.equal(status.counts.accepted,3)
    const delta=corrections(d.hashes.map((h,i)=>({name:'member-'+i,sha256:h.declared})),
      d.hashes.map((h,i)=>({name:'member-'+i,sha256:h.corrected})))
    assert.equal(delta.length,3)
    assert.equal(d.questionOnDisk,d.hashes[0].corrected)
    assert.equal(d.reviewOnDisk,d.reviewDeclared)
    assert.equal(d.events.at(-1).name,'R03-HOLD')
    return {filesPrecedingMail:d.publishedBeforeMail.filter(x=>x.fileAt<x.mailAt).length,
      matchedPairs:d.events.filter(x=>x.copies===2).length,originalsRead:2,
      observedHoldAfter:at('R03-HOLD')-at('R03-CORRECTION'),
      metadataDifferences:delta.length,offlineNextAccepted:status.counts.accepted}
  } finally {f.db.close()}
}

async function restoreManifest(root,observations) {
  const f=lane(root,2,28800000)
  try {
    step(f,{edit:reply=>reply.files.push(
      {name:'question/input.bin',base64:Buffer.from([0,254,255,10,13]).toString('base64')},
      {name:'question/conditions.csv',text:'case,value\ncontrol,1\n'})})
    const n=f.db.offer(),message=key()
    f.db.signal(n,{type:'delivered',id:message})
    const claim=f.db.take(n,'private-receiver')
    const declared=claim.request.manifest.map((m,i)=>({...m,sha256:observations[i]?.declared??m.sha256}))
    const observed={...claim.request,manifest:declared}
    assert.throws(()=>verifyPacket(observed))
    f.restart()
    const {request,correction}=f.db.restore(claim.ticket,{message,declared})
    assert.equal(correction.changes.length,3)
    assert.deepEqual(request,applyCorrection(observed,message,correction))
    const missing={...observed,files:observed.files.slice(2)}
    assert.throws(()=>applyCorrection(missing,message,correction))
    const again=f.db.restore(claim.ticket,{message,declared})
    assert.deepEqual(again.request,claim.request)
    assert.equal(f.db.status().counts.accepted,0)
    f.db.receive(claim.ticket,receipt({request:again.request}))
    const end=await simulated(f).wake()
    const jobs=f.db.audit().jobs.filter(j=>j.id===n.job)
    assert.equal(jobs.length,1)
    assert.equal(jobs[0].offers.length,1)
    assert.equal(end.counts.accepted,2)
    assert.equal(end.counts.corrections,1)
    return {scope:'actual erroneous hash strings on synthetic local files',
      issuedCorrections:end.counts.corrections,correctedEntries:correction.changes.length,
      missingFilesRestored:again.request.files.length-missing.files.length,
      originalDispatches:jobs.length,completed:end.counts.accepted}
  } finally {f.db.close()}
}

function stoppedTrial(root) {
  const {partial}=JSON.parse(readFileSync(new URL('../evidence/recovery/thread-start.json',import.meta.url),'utf8'))
  const start=1000
  const f=lane(root,11,28800000)
  try {
    for (const [n,result,,ack] of partial.rows) {
      step(f)
      const ask=f.db.offer()
      f.at(start+result)
      original(f.db,ask)
      if (n===10) break
      f.db.process()
      f.at(start+ack)
      step(f)
      step(f)
      step(f)
    }
    assert.equal(f.db.status().phase,'RECEIVED')
    f.at(start+partial.stopOffset)
    f.db.control('stop')
    f.restart()
    f.at(start+partial.stopOffset+partial.unclosed.afterStopMs)
    assert.equal(f.db.process(),false)
    assert.equal(f.db.offer(),null)
    const s=f.db.audit()
    assert.equal(s.mode,'STOPPED')
    assert.equal(s.current.round,10)
    assert.ok(s.current.result)
    return {olderTrialDispatchAfterStopMs:partial.unclosed.afterStopMs,
      offline:{retainedOriginal:true,postStopDispatches:0,mode:s.mode}}
  } finally {f.db.close()}
}

export async function replay() {
  const h=JSON.parse(readFileSync(new URL('../evidence/recovery/history.json',import.meta.url),'utf8'))
  const folder=mkdtempSync(join(tmpdir(),'wake replay '))
  try {
    const n=await night(folder,h.night)
    const afterAnswer=await night(folder,h.night,1)
    const afterReview=await night(folder,h.night,9)
    const takeover=await night(folder,h.night,9,true)
    const twin=await twinDeadLetters(folder,h.night)
    const delayed=await late(folder,h.night)
    const recovered=await unavailable(folder,h.offline,false)
    const noService=await coldStart(folder,h.offline,null)
    const lateService=await coldStart(folder,h.offline,h.offline.end/2)
    // W09 has no original event clock. Do not borrow the unrelated W01 clock.
    const synthetic={ask:100,mail:101,end:28800000}
    const auth=await unavailable(folder,synthetic,true)
    const reconnected=await unavailable(folder,synthetic,true,true)
    const doc=await documents(folder,h.documents)
    const historicalRead=h.documents.priorReadOnlyChecks
    assert.ok(historicalRead.length===2 && historicalRead.every(r=>r.matchedDocument &&
      r.createdSame && r.modifiedSame && r.revisionObserved && r.nonemptyParagraphs>0 && !r.contentRetained))
    const restored=await restoreManifest(folder,h.documents.hashes)
    const stopped=stoppedTrial(folder)
    const web=h.web.map(w=>summarizeWeb(w.items))
    const [a,b]=h.night.rows
    assert.ok(a.pushFailed===b.pushFailed && b.answer<b.pushFailed && a.answer>a.pushFailed)
    assert.equal(n.nextQuestions,1)
    assert.equal(n.before.missedSlots,1)
    assert.deepEqual(n.routeChecks,[5,10,15])
    assert.equal(web[0].characters,1604)
    return {mode:'historical observations with explicitly simulated recovery',unit:'ms',
      liveExecutions:0,liveLatency:null,
      W01:{before:h.offline,offline:recovered,offlineStartup:{noService,lateService}},
      W02:{before:{deadLetters:2,replyBeforeDeadLetter:b.pushFailed-b.answer},
        offline:{assumption:'Only the unobserved lane uses a simulated unclaimed ticket',twin}},
      W03:{before:{askToAnswer:delayed.wait,card:h.night.approvalCard,
        reportedConfirmations:h.documents.r2Confirmations},historicalRead,offline:{privateOriginals:doc.originalsRead,
        subsequentRound:doc.offlineNextAccepted}},
      W04:{before:{reviewDelay:n.reviewLag},offline:{reviewIntentDelay:n.after[0].reviewDue,
        continuation:n.offlineCompleted,branch:afterAnswer}},
      W05:{before:n.before,offline:{nextIntentDelay:n.after[8].nextIntentDue,
        successorDispatches:n.nextQuestions,continuation:n.offlineCompleted,branch:afterReview}},
      W06:{before:{...h.documents.monitor,matchedPairs:doc.matchedPairs},offline:{eventRequired:false,
        recoveredThrough:doc.offlineNextAccepted}},
      W07:{before:{lateBy:delayed.lateBy},offline:delayed,additionalStopCase:stopped},
      W08:{before:{incorrect:doc.metadataDifferences,missing:h.documents.missingForReverse,
        holdAfterCorrection:doc.observedHoldAfter},offline:{computedMetadataDeltas:doc.metadataDifferences,
        originalBytesAvailableForAllThree:false,transfer:restored}},
      W09:{before:h.challenge,offline:{...auth,reconnected,clock:'synthetic, no event times observed'}},
      W10:{before:{oldAccepted:web[0].oldAccepted,answerCharacters:web[0].characters},offline:web.slice(0,2)},
      W11:{before:h.web.slice(2).map(w=>w.due),offline:{old:web.slice(2),completed:n.offlineCompleted}},
      W12:{before:{missedCompletedSlots:n.before.missedSlots,ageAtStart:n.before.ageAtStart,
        takeoverThreshold:n.before.takeoverThreshold,actualBranchDecision:null},offline:{takeover,allTransitions:n.after,
        routeCheckpoints:n.routeChecks,completed:n.offlineCompleted}}}
  } finally {rmSync(folder,{recursive:true,force:true})}
}

if (import.meta.main)
  console.log(JSON.stringify(await replay(),null,2))
