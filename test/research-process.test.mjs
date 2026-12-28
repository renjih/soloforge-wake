import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {unzipSync} from 'fflate'
import {roundBundle} from '../tools/round-bundle.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {execFile,spawn} from 'node:child_process'
import {once} from 'node:events'
import {acquireHost} from '../tools/study-host.mjs'
import {promisify} from 'node:util'
import {supervise} from '../tools/supervisor.mjs'
import {session} from './member-run.mjs'
import {key} from '../src/runs/state.mjs'
import {sha256} from '../src/research/files.mjs'
import {evaluate} from '../tools/reproduction.mjs'
import {commandFor,finalEvent,privateEnv,verifyQuota,checkCodexQuota} from '../tools/membership.mjs'

const worker=fileURLToPath(new URL('./member-run.mjs',import.meta.url))
function study(t,options) {
  const folder=mkdtempSync(join(tmpdir(),'wake run '))
  const run=key()
  const a=session(folder,{project:'Test',run},options)
  t.after(()=>{a.db.close();rmSync(folder,{recursive:true,force:true})})
  a.open(2)
  const calls=()=>readFileSync(a.ledger,'utf8').trim().split('\n').map(x=>JSON.parse(x).id)
  return {...a,folder,run,calls}
}

test('restart delay grows across empty exits and resets after durable acceptance',async()=>{
  const rounds=[0,0,0,1,1,2,2], delays=[]
  let exits=0
  const result=await supervise({entry:'-e',args:['process.exit(0)'],stdio:'ignore',
    deadline:Date.now()+10000,backoff:10,
    readState(){
      const accepted=rounds[exits++]
      return {mode:accepted===undefined?'COMPLETE':'ACTIVE',revision:exits,counts:{accepted:accepted??3}}
    },
    onRestart:({delay})=>delays.push(delay)})
  assert.equal(result.code,0)
  assert.deepEqual(delays,[10,20,40,10,20,10,20])
  assert.equal(exits,8)
})

for (const fault of ['pre-input','output','marker-loss','received','review','decision','clean-exit']) {
  test('supervisor recovers after process death at '+fault,{timeout:35000},async t=>{
    const a=study(t)
    const failures=[]
    const out=await supervise({entry:worker,args:[a.folder,a.run,fault],deadline:Date.now()+25000,
      readState:()=>a.db.status(),
      backoff:120,stdio:['ignore','ignore','inherit'],onRestart:()=>failures.push(a.db.status())})
    assert.equal(out.code,0)
    assert.equal(failures.length,1)
    assert.equal(readFileSync(join(a.folder,'failure.injected'),'utf8'),fault)
    const interruption=failures[0]
    const capture=['pre-input','output','marker-loss'].includes(fault)
    assert.equal(interruption.phase,capture?'CLAIMED':fault==='received'?'RECEIVED':'PENDING')
    assert.equal(interruption.stage,capture || fault==='received'?'answer':fault==='review'?'reverse':'plan')
    const end=a.db.status()
    assert.equal(end.counts.accepted,2)
    assert.equal(end.counts.crossReviews,2)
    assert.equal(end.counts.pickups,fault==='pre-input'?13:12)
    const calls=a.calls()
    assert.equal(calls.length,12)
    assert.equal(new Set(calls).size,calls.length)
    assert.equal(calls.filter(id=>id.endsWith(':2:answer:1:1')).length,1)
    assert.equal(a.db.audit().jobs.filter(j=>j.result.source==='execution-log').length,12)
  })
}

test('four independent OS processes compete on an existing database without duplicate dispatch',{timeout:45000},async t=>{
  const a=study(t)
  const jobs=Array.from({length:4},()=>promisify(execFile)(process.execPath,[worker,a.folder,a.run],
    {windowsHide:true,timeout:30000}))
  const results=await Promise.allSettled(jobs)
  for (const r of results) if (r.status==='rejected') throw r.reason
  assert.equal(a.db.status().counts.accepted,2)
  assert.equal(a.calls().length,12)
  assert.equal(new Set(a.calls()).size,12)
})

test('a second listener attaches to the first, then acquires its OS lock after hard termination',{timeout:15000},async t=>{
  const a=study(t)
  const url=new URL('../tools/study-host.mjs',import.meta.url)
  const script='import {acquireHost} from '+JSON.stringify(url.href)+
    ';const lock=acquireHost(process.argv[1]);process.on("message",()=>lock());process.send(!!lock)'
  const worker=spawn(process.execPath,['--input-type=module','-e',script,a.folder],
    {windowsHide:true,stdio:['ignore','ignore','inherit','ipc']})
  const exit=once(worker,'exit')
  try {
    assert.equal((await once(worker,'message'))[0],true)
    const concurrent=acquireHost(a.folder)
    concurrent?.()
    assert.equal(concurrent,null)
  } finally {
    worker.kill('SIGKILL')
    await exit
  }
  const release=acquireHost(a.folder)
  assert.ok(release)
  try {
    assert.equal((await a.launch()).counts.accepted,2)
    assert.equal(a.calls().length,12)
  } finally {release()}
})

test('recover missing raw code with a bounded amendment, preserve the first package',{timeout:25000},async t=>{
  const a=study(t,{fault:'missing-file'})
  const end=await a.launch()
  assert.equal(end.counts.accepted,2)
  assert.equal(end.counts.originalAnswers,2)
  assert.equal(end.counts.rawAnswerSubmissions,4)
  assert.equal(end.counts.timedStarts,0)
  assert.equal(end.counts.latencyByActor.peer.recovery.unknown,2)
  assert.equal(end.memberEvidence.rawAnswerSubmissions,0)
  const jobs=a.db.audit().jobs
  const first=jobs.filter(j=>j.superseded==='repair')
  assert.equal(first.length,2)
  for (const old of first) {
    const revision=jobs.find(j=>j.header.amendment?.job===old.id)
    assert.equal(revision.round,old.round)
    assert.equal(revision.header.revision,2)
    assert.equal(old.result.files[0].sha256,revision.files.at(-1).sha256)
  }
  const path=join(a.folder,'archive')
  exportStudy(a.db,path)
  assert.equal(verifyExport(path).matchedOriginals,jobs.length)
  // A valid but unrelated original can survive individual file checks.
  // Bind the original to the exact accepted request as well.
  const index=join(path,'manifest.json'),record=join(path,'evidence.json')
  const state=JSON.parse(readFileSync(record))
  const accepted=state.jobs.filter(j=>j.stage==='answer' && !j.superseded)
  accepted[0].result.original=accepted[1].result.original
  writeFileSync(record,JSON.stringify(state))
  const manifest=JSON.parse(readFileSync(index))
  manifest.find(f=>f.name==='evidence.json').sha256=sha256(readFileSync(record))
  writeFileSync(index,JSON.stringify(manifest))
  assert.throws(()=>verifyExport(path),/Foreign final/)
})

test('copied evidence, parameter-only changes and disguised report names require a corrected original',
  {timeout:60000},async t=>{
    for (const fault of ['alias','parameters','report-prefix','copied-review']) {
      const a=study(t,{fault})
      const s=await a.launch()
      const history=a.db.audit()
      const rejected=history.jobs.filter(j=>j.superseded==='repair')
      assert.equal(rejected.length,fault==='parameters'?1:2)
      for (const old of rejected) {
        const corrected=history.jobs.find(j=>j.header.amendment?.job===old.id)
        assert.equal(corrected.header.attempt,old.header.attempt)
        assert.equal(corrected.header.revision,2)
        assert.equal(history.work.accepted[old.round-1].records[old.stage],corrected.id)
        assert.ok(old.result.original && old.result.original.sha256!==corrected.result.original.sha256)
      }
      assert.equal(s.counts.accepted,2)
      assert.equal(s.counts.crossReviews,2)
      assert.equal(s.memberEvidence.accepted,0)
      const target=join(a.folder,'quality')
      exportStudy(a.db,target)
      assert.equal(verifyExport(target).reproducedPrograms,8)
    }
  })

test('QuickJS reproduction has no filesystem, network or native process; runaway work is bounded',async()=>{
  assert.deepEqual(await evaluate('()=>[typeof fetch,typeof require,typeof process,typeof std]',[]),
    Array(4).fill('undefined'))
  assert.throws(()=>evaluate('()=>{while(true){}}',[],40),/interrupted/)
  assert.deepEqual(await evaluate('xs=>xs.map(x=>x*x)',[2,3,4]),[4,9,16])
})

test('an isolated discrepancy is rechecked privately, previous blind work survives and reviews are refreshed',{timeout:50000},async t=>{
  for(const fault of ['outlier-answer','outlier-plan','persistent','split']) {
    const a=study(t,{fault})
    const s=await a.launch()
    const state=a.db.audit()
    assert.equal(state.log.filter(x=>x.event==='AUTO_RECHECK').length,fault==='split'?0:1)
    assert.equal(s.recheckDue,false)
    assert.equal(a.db.autoRecheck(),false)
    if (fault==='persistent' || fault==='split') {
      assert.equal(s.mode,'HOLD')
      assert.equal(s.counts.accepted,0)
      assert.equal(a.db.offer(),null)
      continue
    }
    assert.equal(s.mode,'COMPLETE')
    const count=stage=>state.jobs.filter(j=>j.round===1 && j.stage===stage).length
    assert.equal(count('answer'),fault==='outlier-plan'?1:2)
    assert.equal(count('plan'),fault==='outlier-plan'?2:1)
    for (const stage of ['review','reverse','decide']) assert.equal(count(stage),2)
    assert.equal(s.counts.accepted,2)
    const folder=join(a.folder,'audit')
    exportStudy(a.db,folder)
    assert.equal(verifyExport(folder).reproducedPrograms,8)
  }
})

test('one correction per side restores a round without disclosing the host review to the blind solver',{timeout:25000},async t=>{
  const a=study(t,{fault:'two-referrals'})
  const result=await a.launch(),s=a.db.audit()
  assert.equal(result.mode,'COMPLETE')
  assert.equal(result.counts.accepted,2)
  assert.deepEqual(s.log.filter(x=>x.event==='AUTO_RECHECK').map(x=>x.slot),['plan','answer'])
  const jobs=s.jobs.filter(j=>j.round===1)
  assert.deepEqual(jobs.map(j=>j.stage),
    ['hostCheck','peerCheck','plan','answer','review','plan','review','answer','review','reverse','decide'])
  const revised=jobs[7]
  assert.equal(revised.header.amendment.job,jobs[3].id)
  assert(!JSON.stringify(revised.header).includes('Private reviewer notes'))
  assert.deepEqual(revised.files.filter(x=>!x.name.startsWith('amendment/')),jobs[3].files)
  assert.equal(s.work.accepted[0].records.answer,revised.id)
  const folder=join(a.folder,'both')
  exportStudy(a.db,folder)
  assert.equal(verifyExport(folder).reproducedPrograms,8)
})

test('a host review can return its own sealed work for one correction without a new blind task',{timeout:45000},async t=>{
  for(const fault of ['refer','ordinary-hold','repeat-referral']){
    const a=study(t,{fault})
    const result=await a.launch(),s=a.db.audit()
    const referred=fault!=='ordinary-hold'
    const items=[...s.jobs,s.current].filter(j=>j?.round===1)
    assert.equal(s.log.filter(x=>x.event==='AUTO_RECHECK').length,Number(referred))
    assert.equal(items.filter(j=>j.stage==='answer').length,1)
    const plans=items.filter(j=>j.stage==='plan')
    assert.equal(plans.length,1+Number(referred))
    if(referred){
      assert(plans[1].header.amendment.locked)
      assert(plans[1].files.every(f=>!f.name.startsWith('answer/')))
      assert.match(plans[1].header.amendment.reason,/incorrect count/)
    }
    assert.equal(result.mode,fault==='refer'?'COMPLETE':'HOLD')
    assert.equal(result.counts.accepted,fault==='refer'?2:0)
    assert.equal(result.recheckDue,false)
    if(fault==='refer'){
      const path=join(a.folder,'review')
      exportStudy(a.db,path)
      assert.equal(verifyExport(path).reproducedPrograms,8)
    }
  }
})

test('the full binary, long document, sources, measured logs and both reviews survive the OS handoff and ZIP',{timeout:45000},async t=>{
  const a=study(t,{fault:'binary'})
  const state=await a.launch()
  assert.equal(state.counts.accepted,2)
  const path=join(a.folder,'round.zip')
  const zip=roundBundle(a.db,1,path)
  assert.equal(roundBundle(a.db,1,path,true).sha256,zip.sha256)
  const body=readFileSync(path)
  const files=unzipSync(body)
  const name='answer/solution/data/full-sample.bin'
  const sample=Buffer.from(files['answer/files/solution/data/full-sample.bin'])
  assert.equal(sample.length,1048576)
  assert.ok(sample.every((v,i)=>v===(i*31+1)%256))
  const text=Buffer.from(files['answer/files/solution/notes.md']).toString()
  assert.equal(text,'Complete report attachment.\r\n'.repeat(12000))
  for (const stage of ['review','reverse','decide']) {
    const handoff=JSON.parse(Buffer.from(files[stage+'/handoff.json']))
    assert.ok(handoff.manifest.some(f=>f.name===name && f.size===sample.length))
  }
  for (const stage of ['plan','answer','review','reverse']) {
    const base=stage+'/files/'+(['plan','answer'].includes(stage)?'solution':'review')
    assert.ok(files[base+'/source/main.js'] && files[base+'/log/wake-verification.json'])
  }
  assert.throws(()=>roundBundle(a.db,1,path),/EEXIST/)
  body[100]^=1
  writeFileSync(path,body)
  assert.throws(()=>roundBundle(a.db,1,path,true),/differs/)
})

test('member commands stay on non-interactive subscription clients, never use approval bypasses',()=>{
  const cfg={model:'gemini-example',client:'agy'}
  const agy=commandFor(cfg,'schema','example')
  const codex=commandFor({client:'codex'},'schema','example')
  assert.equal(JSON.parse(agy.args[agy.args.indexOf('--settings')+1]).useG1Credits,false)
  assert.equal(codex.args[codex.args.indexOf('--sandbox')+1],'read-only')
  assert.ok(codex.args.includes('forced_login_method="chatgpt"'))
  assert.equal(agy.args.includes('--sandbox'),true)
  assert.ok(![...agy.args,...codex.args].join(' ').includes('dangerously'))
  assert.deepEqual(privateEnv({OPENAI_API_KEY:'billing',GEMINI_API_KEY:'billing',PATH:'bin',SECRET:'private'}),{PATH:'bin'})
  assert.throws(()=>verifyQuota({status:'SUCCESS',command:{name:'usage',data:{groups:[]}}},'',''))
  const limits={limitId:'codex',planType:'plus',primary:{usedPercent:10},secondary:{usedPercent:55}}
  checkCodexQuota({rateLimits:limits})
  for(const patch of [{planType:'enterprise_cbp_usage_based'},{planType:'unknown'},{primary:null},
    {secondary:{usedPercent:100}},{rateLimitReachedType:'limit_reached'}])
    assert.throws(()=>checkCodexQuota({rateLimits:limits,rateLimitsByLimitId:{codex:{...limits,...patch}}}))
  assert.equal(finalEvent('codex','{"type":"item.completed","item":{"type":"agent_message","text":"draft"}}'),null)
  assert.equal(finalEvent('agy','{"event":"result","result":{"status":"ERROR","response":"card"}}'),null)
})
