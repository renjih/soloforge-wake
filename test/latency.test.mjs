import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {verifyLatency,verifyIsolated} from '../tools/isolated.mjs'
import {latencyPlan} from '../tools/latency-plan.mjs'
const read=()=>JSON.parse(readFileSync(new URL('../evidence/relay-latency.json',import.meta.url),'utf8'))
test('isolated monitor plan pins strings, scope and mail and rejects injection or alias collision',()=>{
  const p={a:'alpha',b:'beta',i:'101',j:'102',cid:'duo',w:'ws'}
  const f=(arg={},d=read(),to=d.inbox)=>latencyPlan({...p,...arg},d,[d.sender,to],'cursor')
  const plan=f()
  assert.equal(plan.monitor.split('\n').length,5)
  assert.ok(plan.action.includes('name="alpha"')&&plan.action.includes('agent="beta"'))
  for(const x of [{i:101},{a:'BETA'},{a:undefined},{j:p.i},{w:'foo\nbar'},{cid:'*'}])assert.throws(()=>f(x))
  assert.throws(()=>f({},read(),read().sender))
  assert.throws(()=>f({},{...read(),rounds:10}))
})
test('separate work, reads, dispatch and final acceptance in four archived turns',()=>{
  const d=read(),v=verifyLatency(d)
  assert.equal(v.liveRunVerified,false)
  assert.deepEqual(v.timeline.map(r=>r.resultToAck),[107,114,123,122])
  assert.deepEqual(v.timing.map(r=>r.peak),[2,1,2,1])
  assert.deepEqual(v.timing.map(r=>r.resultToNext),[84,91,100,null])
  assert.equal(v.readWithin60,0)
  assert.equal(v.ackWithin60,0)
  assert.equal(v.firstAskToLastAck,616)
  assert.throws(()=>verifyIsolated(d))
})
test('no false receipt from reordered writes, stale queue, missing check, wrong thread or forged model time',()=>{
  for(const edit of [
    d=>d.turns[0].items.splice(2,0,...d.turns[0].items.splice(5,1)),
    d=>d.rows[2].windows[1][2]=d.rows[0].getReturn,
    d=>d.rows[3].windows.pop(),d=>d.rows[0].modelEnd=d.rows[0].getReturn,
    d=>d.providerStatus[2].deliveries[0].read_at=d.rows[2].getCall,
    d=>d.providerStatus.reverse(),d=>d.threadId='no',d=>d.events[3].trustedSender=false,
    d=>d.turns[3].items.at(-1).text='queued',d=>d.rows[2].mailInbox=d.rows[0].mailInbox,
    d=>d.turns[1].items[1].arguments.name='other',d=>d.rows[3].windows[3][1]=d.rows[3].mailSent,
    d=>d.parallelVerification=false,d=>d.turns[0].items[2].tool=d.turns[0].items[3].tool
  ]){const d=read();edit(d);assert.throws(()=>verifyLatency(d))}
})
