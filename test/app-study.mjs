// Resident host integration. Every provider in this file is an offline fixture.
// Only loopback HTTP, local files and Node.js child processes are used.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {key} from '../src/runs/state.mjs'
import {openResearch} from '../src/wake.mjs'
import {host} from '../tools/study-host.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {supervise} from '../tools/supervisor.mjs'
import {localWorkspace,loopbackWorkspace} from './workspace-fixture.mjs'
import {settings,example} from './research-fixture.mjs'
import {compute} from './peer-workloads.mjs'

const crashes=[3,8,13,18,23,28]
const omissions=[2,12,22]
const corruptions=[7,17,27]
const routeRounds=[5,10,15,20,25,30]

const self=fileURLToPath(import.meta.url)
const proxy=run=>'local-fixture-'+run+run
const open=(root,run)=>openResearch(join(root,'app.wake.sqlite'),{project:'Simulated',run},{policy:reproducible})
const mock=fileURLToPath(new URL('./fake-member.mjs',import.meta.url))

async function worker(root,run,webPort,proxyPort) {
  const db=open(root,run)
  const config={root,stateFile:join(root,'changed'),clients:[{client:'codex'},
    {client:'gemini-app',port:Number(proxyPort),syncedFolder:root,
      origin:'https://proxy.invalid',driveWebhook:'https://proxy.invalid/drive'}]}
  const offline={fixture:true,google:loopbackWorkspace(Number(webPort)),proxySecret:proxy(run),
    inspect:()=>({eligible:true}),command:(_spec,_file,stdin)=>({
      file:process.execPath,args:[mock,'codex',join(root,'ledger')],stdin
    })}
  try {
    const s=await host(config,db,{offline,onState(s) {
      const mark=join(root,'killed-'+s.round)
      if (crashes.includes(s.round) && s.stage==='answer' && s.phase==='CLAIMED' && !existsSync(mark)) {
        writeFileSync(mark,s.job,{flag:'wx'})
        process.kill(process.pid,'SIGKILL')
      }
    }})
    assert.equal(s.mode,'COMPLETE')
  } finally {db.close()}
}

export function peer(request,questions) {
  const {header,files}=request
  const {challenge,stage,round}=header
  const answer={challenge,hold:'',data:{},files:[]}
  if (stage==='peerCheck') return answer
  if (stage==='answer') assert.ok(files.every(f=>/^(?:inputs|plan\/question|amendment)\//.test(f.name)))
  else {
    assert.equal(stage,'reverse')
    for (const part of ['plan','answer','review'])
      assert.ok(files.some(f=>f.name.startsWith(part+'/') && f.name.endsWith('/log/wake-verification.json')))
  }
  answer.data=example(header).data
  const {fn,expected,label}=compute(files)
  if (stage==='answer' && !header.amendment) {
    assert.ok(!questions.has(label),'Public challenge repeated')
    questions.add(label)
  } else assert.ok(questions.has(label))
  const base=stage==='answer'?'solution/':'review/'
  answer.files=[
    {name:base+'report.md',text:'Offline peer artifact for '+header.id},
    {name:base+'data/expected.json',text:JSON.stringify(expected)},
    {name:base+'source/main.js',text:stage==='answer'?'a=>a.map('+fn+')':'a=>Array.from(a,'+fn+')'}
  ]
  if (stage==='answer' && !header.amendment) {
    if (omissions.includes(round)) answer.files.pop()
    if (corruptions.includes(round)) answer.files[1].text=JSON.stringify(expected.map(x=>x+1))
  }
  if (stage==='answer' && header.amendment) {
    assert.equal(header.amendment.kind,'repair')
    assert.ok(files.some(f=>f.name==='amendment/original.json'))
  }
  return answer
}

export async function appDrill({defaults=false,long=false,output}={}) {
  const cap=long?30:6
  const inRun=n=>n<=cap
  const expectedRepairs=[...omissions,...corruptions].filter(inRun).sort((a,b)=>a-b)
  const repairCount=expectedRepairs.length
  const hostActions=3*cap+1,peerActions=2*cap+1+repairCount
  const supervisorBackoffMs=defaults?1000:130
  const root=mkdtempSync(join(tmpdir(),'wake loopback '))
  const run=key(),db=open(root,run)
  const cleanup=[],pending=[],errors=[],restarts=[]
  const stop=new AbortController()
  try {
    const {port,state,save}=await localWorkspace({after:f=>cleanup.push(f)},Date.now())
    const listener=createServer().listen(0,'127.0.0.1')
    await once(listener,'listening')
    const gateway=listener.address().port
    await new Promise(done=>listener.close(done))
    const call=async(path,body,headers={})=>{
      const res=await fetch('http://127.0.0.1:'+gateway+path,{method:'POST',signal:AbortSignal.timeout(4000),
        headers:{Authorization:'Bearer '+proxy(run),'Content-Type':'application/json',...headers},
        body:body && JSON.stringify(body)})
      assert.ok(res.ok)
      return body ? (await res.json()).result:res.status
    }
    const drive=(channel,sequence)=>call('/drive',null,{
      'X-Goog-Channel-Id':channel.id,'X-Goog-Channel-Token':channel.token,
      'X-Goog-Resource-Id':channel.resourceId,
      'X-Goog-Resource-State':sequence===1?'sync':'change','X-Goog-Message-Number':String(sequence)})
    state.dropWatch=true
    state.onWatch=channel=>drive(channel,1).catch(e=>{errors.push(e);stop.abort()})
    const pickup=(offer,execution)=>call('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'wake_pickup',arguments:{offer,execution}}})
    const offers=[],calls=[],silentReads=[],questions=new Set(),savedDuringExit=new Map()
    const start=Date.now()
    let silent,stored
    state.onList=q=>{
      if (silent && q.includes(silent)) silentReads.push(Date.now()-start)
    }
    let delayed
    const commit=(offer,answer,native)=>{
      const f=save(offer,answer,{createdTime:new Date().toISOString()})
      if (native) {f.mimeType='application/vnd.google-apps.document';delete f.sha256Checksum}
      return f
    }
    async function onMail(text) {
      assert.match(text,/^SFW3 PICKUP [A-F0-9]{20}$/)
      const offer=text.split(' ').at(-1)
      offers.push(offer)
      // The first marker is delivered with no invocation. The second send
      // succeeds but its HTTP reply is lost. No repeated send is allowed.
      if (offers.length===1) return
      if (offers.length===2) assert.equal((await pickup(offers[0],key())).isError,true)
      const taken=await pickup(offer,key())
      assert.equal(taken.isError,false)
      const request=JSON.parse(taken.content[0].text.split('\nRequest ')[1])
      const {id,stage,round}=request.header
      assert.ok(!calls.includes(id))
      calls.push(id)
      const answer=peer(request,questions)
      if (crashes.includes(round) && stage==='answer') {
        delayed=()=>{
          const file=commit(offer,answer)
          savedDuringExit.set(round,{offer,id:file.id,storedAt:Date.now()})
        }
        return
      }
      if (round===1 && stage==='answer') {
        silent=offer
        // Persist the result after the pickup-triggered read. Send no hint.
        if (defaults) await delay(1500)
        stored=Date.now()-start
      }
      const file=commit(offer,answer,round%5===4)
      if (round===1 && stage==='answer') return
      if (stage==='reverse') writeFileSync(join(root,file.name),file.id,{flag:'wx'})
      else if (stage==='answer' && round>=4) {
        const n=round*100+10*request.header.revision
        for (const number of [n,n,n-1]) assert.equal(await drive(state.watches[0],number),204)
      }
      else {
        assert.equal(await call('/changed'),202)
        assert.equal(await call('/changed'),202)
      }
    }
    state.onMarker=text=>{
      state.drop=state.sends===2
      pending.push(onMail(text).catch(e=>{errors.push(e);stop.abort()}))
    }
    const deadline=Date.now()+(defaults?600000:180000)
    db.start(settings(Date.now(),{cap,deadline,routes:{host:['codex'],peer:['gemini-app']},
      ...(!defaults && {pickupMs:400,recoveryMs:400})}))
    const end=await supervise({entry:self,args:['--worker',root,run,String(port),String(gateway)],
      stdio:['ignore','ignore','inherit'],signal:stop.signal,deadline,...(!defaults && {backoff:130}),
      readState:()=>db.status(),
      onRestart:({code,reason,delay})=>{
        const {phase,stage,job,round,counts}=db.status()
        assert.equal(phase,'CLAIMED')
        assert.equal(stage,'answer')
        assert.equal(counts.accepted,round-1)
        assert.equal(readFileSync(join(root,'killed-'+round),'utf8'),job)
        assert.ok((code!==0 && code!==null) || reason==='SIGKILL')
        restarts.push({phase,stage,round,accepted:counts.accepted,job,code,reason,delay,at:Date.now()})
        assert.ok(delayed,'Expected a pending peer response')
        delayed()
        delayed=null
      }})
    await Promise.all(pending)
    if (errors.length) throw errors[0]
    assert.equal(end.code,0)
    assert.deepEqual(restarts.map(x=>x.round),crashes.filter(inRun))
    assert.deepEqual([...savedDuringExit.keys()],crashes.filter(inRun))
    assert.equal(questions.size,cap)
    assert.ok(restarts.every(x=>x.delay===supervisorBackoffMs))
    const terminalAt=Date.now()
    const history=db.audit()
    const documents=history.jobs.filter(j=>j.actor==='peer')
    assert.deepEqual(calls,documents.map(j=>j.id))
    assert.equal(state.sends,peerActions+1)
    assert.equal(state.watches.length,1)
    assert.equal(state.watches[0].address,'https://proxy.invalid/drive')
    assert.equal(Number(state.watches[0].expiration),deadline)
    assert.deepEqual(state.closed,[{id:history.watch.id,resourceId:'test-resource'}])
    assert.equal(history.watch.events,long?27:3)
    assert.equal(history.watch.ack,undefined)
    assert.ok(history.watch.sync && history.watch.stopped)
    assert.equal(db.status().counts.observations.subscribed,1)
    assert.ok(!JSON.stringify(history).includes(state.watches[0].token))
    assert.equal(new Set(offers).size,peerActions+1)
    assert.equal(documents.length,peerActions)
    const repairs=documents.filter(j=>j.superseded==='repair').length
    const missed=documents.flatMap(j=>j.offers).filter(o=>o.closed==='not-picked').length
    const lost=history.log.filter(e=>e.event==='SIGNAL' && e.type==='unknown').length
    assert.equal(repairs,repairCount)
    assert.deepEqual(documents.filter(j=>j.superseded==='repair').map(j=>j.round),expectedRepairs)
    for (const j of documents.filter(j=>j.superseded==='repair')) {
      assert.match(j.result.repair,omissions.includes(j.round)?/^Incomplete file/:/^Reproduction disagrees/)
      const next=documents[documents.indexOf(j)+1]
      assert.equal(next.header.amendment.job,j.id)
      assert.deepEqual(next.header.amendment.original,j.result.files[0])
      assert.equal(next.files.find(f=>f.name==='amendment/original.json').sha256,j.result.files[0].sha256)
      assert.equal(next.header.amendment.reason,j.result.repair)
      assert.equal(next.header.attempt,j.header.attempt)
      assert.equal(next.header.revision,j.header.revision+1)
      assert.ok(!next.superseded && next.result)
    }
    assert.equal(missed,1)
    assert.equal(lost,1)
    const {markerToPickup,latency}=db.status().counts
    assert.equal(markerToPickup.normal.samples+markerToPickup.recovery.samples,documents.length)
    assert.equal(markerToPickup.normal.unanswered,1)
    assert.equal(markerToPickup.recovery.unanswered,0)
    assert.equal(markerToPickup.recovery.samples,repairCount+1)
    assert.equal(latency.normal.samples+latency.recovery.samples,0)
    const counts=db.status().counts
    assert.equal(counts.latencyByActor.peer.normal.unanswered,1)
    assert.equal(counts.latencyByActor.host.normal.unknown,hostActions)
    assert.equal(counts.latencyByActor.peer.recovery.unknown,repairCount+1)
    assert.equal(counts.timedStarts,0)
    assert.equal(counts.rawAnswerSubmissions,cap+repairCount)
    assert.equal(counts.originalAnswers,cap)
    assert.equal(counts.pickups,hostActions+peerActions)
    assert.equal(counts.results,hostActions+peerActions)
    assert.equal(counts.crossReviews,cap)
    assert.equal(counts.independent,cap)
    assert.equal(counts.accepted,cap)
    assert.equal(counts.quarantined,0)
    const unique=(round,stage)=>{
      const entries=history.jobs.filter(j=>j.round===round && j.stage===stage && !j.superseded)
      assert.equal(entries.length,1)
      assert.ok(entries[0].finished)
      return entries[0]
    }
    const timeline=Array.from({length:cap},(_,i)=>{
      const round=i+1
      const [plan,answer,review,reverse,decision]=['plan','answer','review','reverse','decide'].map(k=>unique(round,k))
      const next=round<cap?unique(round+1,'plan'):null
      if (next) assert.equal(next.created,decision.finished)
      assert.ok(review.claim.at>=answer.result.received)
      assert.ok(reverse.claim.at>=review.finished)
      assert.ok(decision.claim.at>=reverse.finished)
      return {round,planAt:plan.claim.at,answerAt:answer.result.received,reviewAt:review.claim.at,
        reverseAt:reverse.claim.at,acceptedAt:decision.finished,nextAt:next?.claim.at??null,
        answerToReviewMs:review.claim.at-answer.result.received,
        acceptanceToNextMs:next?next.claim.at-decision.finished:null}
    })
    for (const item of restarts) {
      const {round,job,at}=item
      const answer=unique(round,'answer'),next=unique(round+1,'answer')
      assert.equal(documents.filter(j=>j.round===round && j.stage==='answer').length,1)
      assert.equal(answer.id,job)
      const {offer,id,storedAt}=savedDuringExit.get(round)
      assert.equal(answer.claim.offer,offer)
      assert.equal(answer.result.id,id)
      assert.ok(answer.claim.at<=at && at<=storedAt && storedAt<=answer.result.received)
      const review=unique(round,'review')
      Object.assign(item,{offer,id,storedAt,receivedAt:answer.result.received,reviewAt:review.claim.at,
        restoredToReviewMs:review.claim.at-storedAt,nextAnswer:next.id,nextAnswerAt:next.result.received,
        nextRoundAcceptedAt:unique(round+1,'decide').finished})
    }
    for (const j of documents) {
      const source=state.documents.find(file=>file.id===j.result.id)
      assert.equal(j.result.source,'private-file')
      assert.deepEqual(db.bytes(j.result.original.sha256),source.bytes)
    }
    const ledger=readFileSync(join(root,'ledger'),'utf8').trim().split('\n').map(x=>JSON.parse(x).id)
    assert.deepEqual(ledger,history.jobs.filter(j=>j.actor==='host').map(j=>j.id))
    assert.equal(ledger.length,hostActions)
    const target=output??join(root,'snapshot')
    exportStudy(db,target)
    const audit=verifyExport(target)
    assert.equal(audit.replayedAcceptances,cap)
    assert.equal(audit.matchedOriginals,ledger.length+documents.length)
    assert.equal(audit.reproducedPrograms,4*cap)
    assert.deepEqual(audit.routeRounds,routeRounds.filter(inRun))
    assert.ok(Object.values(db.status().memberEvidence).every(v=>v===0))
    const [first,replacement]=documents[0].offers
    const silentJob=documents.find(j=>j.claim.offer===silent)
    const timings={supervisorBackoffMs,start,terminalAt,elapsedMs:terminalAt-start,
      exportAndAssertionsMs:Date.now()-terminalAt,pickupMs:history.pickupMs,recoveryMs:history.recoveryMs,
      firstNoticeToReplacementMs:replacement.created-first.created,
      silentClaimAtMs:silentJob.claim.at-start,storedAtMs:stored,privateReadAtMs:silentReads,
      savedToRecoveryMs:silentJob.result.received-start-stored,
      recoveryToReviewPickupMs:history.jobs.find(j=>j.stage==='review').claim.at-silentJob.result.received}
    if (defaults) {
      assert.ok(timings.firstNoticeToReplacementMs>=history.pickupMs)
      assert.ok(timings.savedToRecoveryMs>0 && silentReads.some(at=>at>=stored))
      assert.ok(silentReads.length<=3)
    }
    return {scope:'Loopback and executable doubles only. No provider calls.',markers:state.sends,
      timings,markerToPickup,protocol:counts,
      nonResponsive:missed,ambiguousSend:lost,restarts,hostProcesses:ledger.length,privateOriginals:documents.length,
      timeline,repairs:{missingSource:omissions.filter(inRun),invalidPrediction:corruptions.filter(inRun),total:repairs},
      duplicateJobs:calls.length-new Set(calls).size,
      changeChannel:{subscriptions:state.watches.length,stopped:state.closed.length,
        events:history.watch.events,ack:!!history.watch.ack,sync:!!history.watch.sync},
      memberEvidence:db.status().memberEvidence,...audit}
  } finally {
    db.close()
    for (const release of cleanup) release()
    rmSync(root,{recursive:true,force:true,maxRetries:3})
  }
}
if (import.meta.main) {
  if (process.argv[2]==='--worker') await worker(...process.argv.slice(3))
  else {
    const args=process.argv.slice(2),defaults=args[0]==='--defaults'
    if (defaults) args.shift()
    const long=args[0]==='--long'
    if (long) args.shift()
    assert.ok(!args.length || (args.length===2 && args[0]==='--save' && args[1]),'Use [--defaults] [--long] [--save NEW_FOLDER]')
    console.log(JSON.stringify(await appDrill({defaults,long,output:args[1]}),null,2))
  }
}
