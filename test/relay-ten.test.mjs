import {test} from 'node:test'
import assert from 'node:assert/strict'
import worker from '../worker/worker.mjs'
import {sim,dm,post,env} from './sim.mjs'
import {manage} from '../tools/subscription.mjs'

test('relay: ten rounds, duplicate requests and replies, then stop',async()=>{
  const s=sim('relay',{rounds:10})
  for(let n=1;n<=10;n++){
    for(const reverse of [false,true]){
      const event=dm(n,reverse)
      const responses=await Promise.all(Array.from({length:6},()=>post(worker,s,event)))
      assert(responses.every(r=>r.ok))
      assert.equal(s.read().results,reverse?n:n-1)
      assert.equal(s.sent.length,n)
      assert.equal(s.sent.at(-1)[1],'SFW1 LABRUN01 '+n+' ASK')
    }
  }
  assert.equal(s.read().state,'COMPLETE')
  assert.equal(s.api.wakeTick(),'HALTED')
  assert.equal(s.clocks.length,0)
})
test('relay: reject invalid round counts and noncanonical markers',async()=>{
  for(const rounds of [0,11,1.1,'10'])assert.throws(()=>sim('relay',{rounds}),/BAD_CONFIG/)
  const s=sim('relay',{rounds:10})
  for(const n of ['01','0','11','100','+1','1.0']){
    const r=await post(worker,s,dm(n))
    assert.equal(await r.text(),'ignored')
  }
  assert.equal(s.sent.length,0)
})
test('relay: a lost RESULT response can be retried after round advance',async()=>{
  const s=sim('relay',{rounds:10})
  await post(worker,s,dm(1))
  const original=s.testTransport
  s.testTransport=async(...args)=>{await original(...args);throw Error('lost')}
  assert.equal((await post(worker,s,dm(1,true))).status,503)
  s.testTransport=original
  assert((await post(worker,s,dm(1,true))).ok)
  assert.equal(s.read().results,1)
  assert((await post(worker,s,dm(2))).ok)
  assert.equal(s.sent.length,2)
})
test('check ar_ token host before making any request',async()=>{
  await assert.rejects(manage('inspect',{...env,RELAY_TOKEN:'ar_ws_example',
    RELAY_HOST:'cast.agentrelay.com',CALLBACK:'https://example.invalid/relay'},
    ()=>assert.fail()),/armadillo/)
})
