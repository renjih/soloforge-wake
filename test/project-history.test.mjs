import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {simulated} from './repair-fixture.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {researchNames} from '../tools/research-files.mjs'
import {key} from '../src/runs/state.mjs'
import {roundFiles} from '../tools/round-files.mjs'

test('a fifth project round spans grants, rejects a different project and retains independent routing',async t=>{
  let history
  for(const cap of [2,2,1,1]){
    const f=simulated(t,{protocol:2,cap,history})
    const end=await f.finish()
    assert.equal(end.mode,'COMPLETE')
    const count=(history?.accepted.length??0)+cap
    const s=f.db.audit()
    if(count===5){
      assert.equal(end.counts.routeChecks,1)
      const reverse=s.jobs.find(j=>j.stage==='reverse')
      const decide=s.jobs.find(j=>j.stage==='decide')
      assert.equal(reverse.header.projectRound,5)
      assert.equal(reverse.header.details.group.length,4)
      assert.equal(decide.header.details.group.length,4)
      assert.match(researchNames({job:reverse.id,project:s.project,run:s.run,projectRound:5})[0],/-R05-/)
      assert(roundFiles(f.db,f.folder,1).verified)
      assert.equal(s.work.routes[0].projectRound,5)
      assert(s.work.routes[0].host.response)
    }else assert.equal(end.counts.routeChecks,0)
    if(count===6)assert.equal(s.jobs.find(j=>j.stage==='plan').header.details.route.n,5)
    const folder=join(f.folder,'history')
    exportStudy(f.db,folder)
    const continuation={project:s.project,environment:'offline',run:key()}
    assert.throws(()=>verifyExport(folder,{continuation:{...continuation,project:'Other'}}),/closed/)
    assert.throws(()=>verifyExport(folder,{continuation:{...continuation,environment:'member'}}),/closed/)
    history=verifyExport(folder,{continuation})
    assert.equal(history.accepted.length,count)
    assert.equal(history.routes.length,Math.floor(count/5))
    assert(!JSON.stringify(history).includes('holdout.json'))
  }
})
