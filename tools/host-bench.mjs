// Profile local bookkeeping with a full binary input and the synthetic 30-round study.
import {statSync} from 'node:fs'
import {performance} from 'node:perf_hooks'
import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {fixture,step,simulated} from '../test/research-fixture.mjs'
const rows=[]
const cleanup=[]
const t={after:cb=>cleanup.push(cb)}
const bench=(label,fn)=>async()=>{
  global.gc?.()
  const start=performance.now(),usage=process.cpuUsage()
  const value=await fn()
  const cost=process.cpuUsage(usage)
  rows.push({label,wallMs:Math.round(performance.now()-start),
    cpuMs:Math.round((cost.user+cost.system)/1000),...value})
}
try {
  await bench('20 permission checks, one MiB input',async()=>{
    const f=fixture(t,{files:[{name:'opaque.dat',base64:Buffer.alloc(1048576,19).toString('base64')}]})
    step(f)
    step(f)
    const claim=f.db.take(f.db.offer(),'local')
    assert.equal(claim.request.manifest[0].size,1048576)
    const start=performance.now()
    for(let i=0;i<20;i++) assert.ok(f.db.claimed(claim.ticket,{metadataOnly:true}))
    const permissionMs=performance.now()-start
    const full=f.db.claimed(claim.ticket)
    assert.deepEqual(full.request,claim.request)
    return {permissionMs,bytes:full.request.manifest[0].size}
  })()
  await bench('30 rounds of protocol-only storage',async()=>{
    const f=fixture(t,{cap:30})
    const s=await simulated(f).wake()
    assert.equal(s.counts.accepted,30)
    assert.equal(s.memberEvidence.accepted,0)
    assert.equal(f.db.audit().jobs.length,152)
    const db=new DatabaseSync(f.path,{readOnly:true})
    const hotBytes=db.prepare('SELECT length(cast(entry as blob)) n FROM runs').get().n
    db.close()
    return {hotBytes,dbBytes:statSync(f.path).size}
  })()
  console.log(JSON.stringify({mode:'offline only',platform:process.platform,node:process.version,rows},null,2))
}finally{for(const cb of cleanup)cb()}
