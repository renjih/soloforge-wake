// End-to-end local load rehearsal. Real OS clients, an actual forced exit and
// real isolated program checks. All research content comes from test fixtures.
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {session} from '../test/member-run.mjs'
import {key} from '../src/runs/state.mjs'
import {distribution} from '../src/research/metrics.mjs'
import {supervise} from './supervisor.mjs'
import {exportStudy} from './export-study.mjs'
import {verifyExport} from './verify-export.mjs'
import {roundBundle} from './round-bundle.mjs'

export async function rehearse(output) {
  if (output) mkdirSync(output,{mode:0o700})
  const root=mkdtempSync(join(tmpdir(),'wake load '))
  const run=key()
  const a=session(root,{project:'Test',run})
  const started=Date.now(),restarts=[]
  try {
    a.open(30)
    const worker=fileURLToPath(new URL('../test/member-run.mjs',import.meta.url))
    const end=await supervise({entry:worker,args:[root,run,'decision'],stdio:['ignore','ignore','inherit'],
      deadline:Date.now()+600000,readState:()=>a.db.status(),
      onRestart:({code,reason})=>{
        const {round,stage,phase,counts}=a.db.status()
        restarts.push({code,reason,round,stage,phase,accepted:counts.accepted,at:Date.now()})
      }})
    const completed=Date.now(),status=a.db.status()
    assert.equal(end.code,0)
    assert.equal(restarts.length,1)
    assert.equal(restarts[0].stage,'plan')
    assert.equal(restarts[0].round,2)
    assert.equal(restarts[0].accepted,1)
    assert.equal(readFileSync(join(root,'failure.injected'),'utf8'),'decision')
    assert.equal(status.mode,'COMPLETE')
    const ledger=readFileSync(a.ledger,'utf8').trim().split('\n').map(s=>JSON.parse(s))
    const s=a.db.audit()
    assert.equal(ledger.length,152)
    assert.deepEqual(ledger.map(x=>x.id),s.jobs.map(j=>j.id))
    assert.equal(new Set(ledger.map(x=>x.id)).size,152)
    assert.equal(new Set(ledger.map(x=>x.execution)).size,152)
    assert.ok(s.jobs.every((j,i)=>j.result?.execution===ledger[i].execution && j.result.original &&
      j.offers.length===1 && j.claim.at<s.deadline && j.finished<s.deadline))
    const {counts,memberEvidence}=status
    for (const name of ['independent','originalAnswers','crossReviews','accepted']) assert.equal(counts[name],30)
    assert.ok(Object.values(memberEvidence).every(x=>x===0))
    const lags=(stage,prior)=>s.jobs.flatMap((j,i)=>j.stage===stage && s.jobs[i-1]?.stage===prior?
      [j.claim.at-(stage==='review'?s.jobs[i-1].result.received:s.jobs[i-1].finished)]:[])
    const reviews=lags('review','answer'),continuations=lags('plan','decide')
    assert.equal(reviews.length,30)
    assert.equal(continuations.length,29)
    const entries=s.jobs.map((j,i)=>{
      const trigger=j.offers[0].triggerAt, entry=ledger[i].enteredAt
      assert.ok(Number.isSafeInteger(trigger) && Number.isSafeInteger(entry) && entry>=trigger)
      return {round:j.round,stage:j.stage,actor:j.actor,
        afterRestart:j.round===restarts[0].round && j.stage===restarts[0].stage,
        triggerMs:trigger-started,entryMs:entry-started,lagMs:entry-trigger}
    })
    const dispatch=after=>distribution(entries.filter(x=>x.afterRestart===after).map(x=>x.lagMs))
    assert.equal(dispatch(true).samples,1)
    const folder=join(root,'export')
    exportStudy(a.db,folder)
    const audit=verifyExport(folder)
    assert.equal(audit.replayedAcceptances,30)
    assert.equal(audit.matchedOriginals,ledger.length)
    assert.deepEqual(audit.routeRounds,[5,10,15,20,25,30])
    assert.equal(audit.reproducedPrograms,120)
    const corrupt=join(folder,'objects',s.jobs[0].result.original.sha256)
    writeFileSync(corrupt,'Tamper detection test')
    assert.throws(()=>verifyExport(folder),/changed/)
    const verificationMs=Date.now()-completed
    let bundle
    if (output) {
      const copy=join(output,'export')
      exportStudy(a.db,copy)
      assert.deepEqual(verifyExport(copy),audit)
      bundle=roundBundle(a.db,5,join(output,'round-05.zip'))
    }
    return {
      mode:'OFFLINE ONLY: executable test doubles, no provider turns or messages',
      durationMs:completed-started,verificationMs,bundle,
      simulatedGrantMs:s.deadline-s.created,realEightHourRun:false,
      process:{runs:ledger.length,duplicates:ledger.length-new Set(ledger.map(x=>x.id)).size,
        forcedExitAfterAcceptance:restarts[0].accepted,automaticRestarts:restarts.length,
        restartToNextPickupMs:s.jobs.find(j=>j.round===2).claim.at-restarts[0].at},
      protocol:counts,memberEvidence,
      localProcessEntryOnly:{description:'Dispatch to executable test double entry before reading input. Excludes earlier supervisor downtime and all research.',
        normal:dispatch(false),afterRestart:dispatch(true),unanswered:ledger.length-entries.length,entries},
      localFlowOnly:{receiptToReviewPickup:distribution(reviews),
        acceptedToNextPlanPickupNormal:distribution(continuations.slice(1)),
        acceptedToNextPlanPickupAfterCrash:distribution(continuations.slice(0,1))},
      pureProviderWake:{normal:null,recovery:null,unanswered:null},modelTurns:0,
      evidence:{...audit,tamperDetected:true,dbBytes:statSync(join(root,'run.wake.sqlite')).size}}
  } finally {
    a.db.close()
    rmSync(root,{recursive:true,force:true,maxRetries:3})
  }
}
if (import.meta.main) {
  const args=process.argv.slice(2)
  assert.ok(!args.length || (args.length===2 && args[0]==='--save' && args[1]),'Use --save NEW_FOLDER')
  console.log(JSON.stringify(await rehearse(args[1]),null,2))
}
