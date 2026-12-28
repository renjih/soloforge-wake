import assert from 'node:assert/strict'
import test from 'node:test'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {settings} from './research-fixture.mjs'
import {open} from './file-worker.mjs'
import {key} from '../src/runs/state.mjs'
import {supervise} from '../tools/supervisor.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {collectRounds,finishCollections} from '../tools/round-files.mjs'

test('recover ZIP before read and accepted round before next plan, without repeated dispatch',async t=>{
  const root=mkdtempSync(join(tmpdir(),'file drill ')),run=key(),db=open(root,run)
  t.after(()=>{db.close();rmSync(root,{force:true,recursive:true})})
  const deadline=Date.now()+65000
  db.start(settings(Date.now(),{deadline,cap:2,autoRepair:true,pickupMs:430,recoveryMs:360,
    routes:{host:['codex'],peer:['gemini-email']}}))
  const codes=[]
  const final=await supervise({entry:fileURLToPath(new URL('./file-worker.mjs',import.meta.url)),deadline,
    args:[root,run],readState:()=>db.status(),backoff:80,onRestart:({code})=>{
      codes.push(code)
      if(code!==75||codes.length>4)throw Error('Unexpected child exit '+code)
    }})
  const events=file=>readFileSync(join(root,file),'utf8').trim().split('\n').map(s=>JSON.parse(s))
  const actions=events('actions'),ledger=events('ledger')
  const deliveries=actions.filter(x=>x.job),jobs=db.audit().jobs
  assert.deepEqual(codes,[75,75,75,75])
  assert.deepEqual(actions.filter(x=>x.phase),[
    {phase:'after-save',stage:'answer',accepted:0},
    {phase:'after-accept',stage:'plan',accepted:1},
    {phase:'after-suspect',stage:'answer',accepted:1},
    {phase:'after-capture',stage:'answer',accepted:1},
    {phase:'after-complete',stage:null,accepted:2}])
  assert.equal(final.code,75)
  assert.equal(existsSync(join(root,'rounds','R02')),false)
  const config={root,clients:[{handoff:'research-files'}]}
  assert.equal(finishCollections(config,db).roundFiles.length,2)
  assert.equal(db.status().mode,'COMPLETE')
  assert.equal(db.status().counts.accepted,2)
  assert.equal(deliveries.length,6) // capability, two pairs, one real missing-file repair in the fixture
  assert.equal(new Set(deliveries.map(x=>x.job)).size,6)
  for(const d of deliveries)assert.equal(jobs.find(j=>j.id===d.job).result.original.sha256,d.sha256)
  assert.equal(ledger.filter(x=>x.id.includes(':2:plan:')).length,1)
  assert.equal(ledger.length,7)
  const s=db.audit()
  assert.equal(s.log.filter(x=>x.event==='SUSPECT_FILE').length,1)
  assert.equal(s.log.filter(x=>x.event==='FILE_CAPTURED').length,6)
  assert.equal(db.status().recovery.operatorRevisions,0)
  assert.equal(s.log.filter(x=>x.type==='verified-file').length,6)
  assert.equal(s.log.filter(x=>x.event==='REPAIR_DUE').length,1)
  assert.equal(s.log.filter(x=>x.event==='ACCEPTED').length,2)
  const path=join(root,'export')
  exportStudy(db,path)
  const summary=verifyExport(path)
  assert.equal(summary.reproducedPrograms,8)
  assert.equal(summary.replayedAcceptances,2)
  assert.equal(collectRounds(db,root).length,2)
  const closure=join(root,'rounds','R02','Fixture-R02-Closure-v01.md')
  writeFileSync(closure,'changed')
  assert.equal(finishCollections(config,db).collectionPending,true)
  assert.throws(()=>collectRounds(db,root),/Changed round output/)
})
