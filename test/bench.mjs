import worker from '../worker/worker.mjs'
import {sim,dm,post} from './sim.mjs'
import {stats} from '../tools/trace.mjs'
import assert from 'node:assert/strict'
const samples=[]
for(let batch=0;batch<3;batch++){
  const s=sim('relay',{rounds:10})
  for(let n=1;n<=10;n++){
    const start=performance.now()
    for(const reverse of [false,true])assert((await post(worker,s,dm(n,reverse))).ok)
    samples.push(Number((performance.now()-start).toFixed(3)))
    assert.equal(s.read().results,n)
    assert.equal(s.sent.length,n)
  }
  assert.equal(s.read().state,'COMPLETE')
}
console.log(JSON.stringify({mode:'simulation',node:process.version,unit:'ms',batches:3,perPair:stats(samples),samples}))
