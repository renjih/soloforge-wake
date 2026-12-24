// Offline only. No network, credentials, mailbox access or live verdicts.
import {spawnSync} from 'node:child_process'
import {readdirSync,readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {loadIncident,verifyIncident} from './incident.mjs'
import {reuseProof} from './reuse.mjs'
import {verifyReturn} from './return-trial.mjs'
import {verifyOmission} from './recovery-trial.mjs'
import {verifyIsolated,verifyLatency,verifyLanes} from './isolated.mjs'
import {auditQuote,quoteEvidence} from './review.mjs'
import {checkProject} from './check-project.mjs'
import {diagnose} from './relay-watch.mjs'
import {projectProof} from './project-proof.mjs'
import {verifyAccept} from './relay-accept.mjs'
import {millis,stats} from './trace.mjs'

const root=new URL('../',import.meta.url)
const read=name=>JSON.parse(readFileSync(new URL('evidence/'+name,root),'utf8'))
const check=value=>{if(!value)throw Error('Mismatch')}
try{
  const tests=readdirSync(new URL('test/',root)).filter(x=>x.endsWith('.test.mjs')).sort()
  check(tests.length>0)
  const result=spawnSync(process.execPath,['--test','--test-concurrency=1',...tests.map(x=>'test/'+x)],
    {cwd:fileURLToPath(root),encoding:'utf8',timeout:120000})
  if(result.status!==0){
    console.error('Local suite failed. Inspect locally with node --test --test-concurrency=1 test/*.test.mjs')
    process.exitCode=1
  }else{
    const {timeline,...isolated}=verifyIsolated(read('relay-isolated.json'))
    check(timeline.length===10&&timeline.at(-1).value===18430)
    const {timeline:rounds4,...latency}=verifyLatency(read('relay-latency.json'))
    check(rounds4.length===4&&rounds4.at(-1).value===286)
    const {timeline:tenSeries,...lanes}=verifyLanes(read('relay-lanes.json'))
    check(tenSeries.length===10&&tenSeries.at(-1).value===18430)
    const review=read('relay-review-20261223.json')
    const quote=quoteEvidence(review.corrected)
    check(review.failed.accepted===null&&review.failed.firstStatus==='failed'&&
      auditQuote(review.failed.input)===review.failed.output)
    const proof=read('relay-v2-replay.json'),verified=verifyAccept(proof)
    const rows=read('relay-v2-20261223.json').fresh.rows
    check(rows.length===10&&verified.length===10&&proof.history.messages.length===20)
    const delays=verified.map((v,i)=>{
      const [a,b]=proof.history.messages.slice(i*2,i*2+2),r=rows[i]
      check(r.n===i+1&&r.n===v.round&&r.value===v.value&&r.ask===a.created_at&&r.result===b.created_at)
      check(r.ack===v.finalAnswerTurnEnd&&r.taskStart===v.taskStart)
      return (millis(r.ack)-millis(r.result))/1000
    })
    const dataset=read('relay-pilot-20261223.json'),p=dataset.replay
    const pilot=projectProof(p)
    const state=checkProject(dataset.observation)
    check(dataset.rows.length===3&&pilot.samples===2&&state.rows.length===3&&
      state.rows[2].state==='WAIT_ACCEPT'&&state.rows[2].overTarget&&!state.canStart&&
      state.rows.slice(0,2).every(x=>x.state==='ACCEPTED'))
    check(JSON.stringify(diagnose(dataset.subscription.redacted))===JSON.stringify(dataset.subscription.diagnosis))
    check(JSON.stringify(p.messages)===JSON.stringify(dataset.observation.messages.slice(0,4))&&
      JSON.stringify(p.inbox)===JSON.stringify(dataset.observation.inbox.slice(0,2)))
    const first=dataset.rows.map((r,i)=>{
      const t=p.turns[i]
      if(i===2){
        const o=dataset.observation
        check(!t&&r.accepted===null&&r.resultToAck===null&&r.started===null&&r.eventMatch===null&&
          r.ask===o.messages[4].created_at&&r.result===o.messages[5].created_at&&r.inbox===o.inbox[2].at&&
          millis(r.ask)<=millis(r.sent)&&millis(r.sent)<=millis(r.inbox)&&
          millis(r.inbox)<=millis(r.firstRelayCall)&&millis(r.firstRelayCall)<=millis(r.geminiSendCall)&&
          millis(r.geminiSendCall)<=millis(r.result))
        return (millis(r.firstRelayCall)-millis(r.inbox))/1000
      }
      check(r.ask===p.messages[2*i].created_at&&r.result===p.messages[2*i+1].created_at&&
        r.inbox===p.inbox[i].at&&millis(r.started)===t.startedAt*1000&&millis(r.accepted)===t.completedAt*1000&&
        r.tools===pilot.toolCalls[i]&&r.eventMatch===true&&
        (millis(r.accepted)-millis(r.ask))/1000===r.elapsed&&
        (millis(r.accepted)-millis(r.result))/1000===r.resultToAck)
      const stages=[r.ask,r.sent,r.inbox,r.firstRelayCall,r.geminiSendCall,r.result,r.started,r.getEventCall,r.accepted].map(millis)
      check(stages.every((x,j)=>!j||x>=stages[j-1]))
      return (stages[3]-stages[2])/1000
    })
    pilot.finishedPairs=pilot.samples
    pilot.seedCount=state.rows.length
    pilot.pendingAckAtCutoff=state.rows.filter(r=>r.state==='WAIT_ACCEPT').length
    pilot.allMailToResultSeconds=stats(state.rows.map(r=>r.mailToResult))
    pilot.inboxToFirstRelayCallSeconds=stats(first)
    const elapsed=(a,b)=>stats(dataset.rows.map(r=>r[b]&&r[a]?(millis(r[b])-millis(r[a]))/1000:null))
    pilot.startToGetEventSeconds=elapsed('started','getEventCall')
    pilot.resultToStartSeconds=elapsed('result','started')
    pilot.askToAckSeconds=elapsed('ask','accepted')
    pilot.independentSeeds=true
    console.log(JSON.stringify({mode:'OFFLINE_REPLAY_ONLY',node:process.version,suiteExit:result.status,
      testFiles:tests.length,rounds:verified.length,finalValue:verified.at(-1).value,
      elapsedSeconds:(millis(rows.at(-1).ack)-millis(rows[0].ask))/1000,resultToAckSeconds:stats(delays),
      pilot,quote,isolated,latency,lanes,reuse:reuseProof(read('relay-reuse.json')),returnTrial:verifyReturn(read('relay-return.json')),omission:verifyOmission(read('relay-omission.json')),incident:verifyIncident(loadIncident()),liveRunVerified:false,independentReproductionVerified:false},null,2))
  }
}catch{
  console.error('Missing or inconsistent local evidence. Live status unknown.')
  process.exitCode=1
}
