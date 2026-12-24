import test from 'node:test'
import assert from 'node:assert/strict'
import {loopbackTrial} from './transient.mjs'
import {verifiedReads} from '../tools/relay-read.mjs'
test('simulated HTTP 503, two separate clients, real timers, coalesced reads and no writes',async()=>{
  const v=await loopbackTrial()
  assert.equal(v.evidence.length,2)
  assert.equal(v.live503Verified,false)
  assert.equal(v.sends,0)
})
test('a concurrent success must not leak through after a stop during backoff',async()=>{
  const c=new AbortController()
  let count=0
  const v=verifiedReads({role:'chatgpt',agents:{chatgpt:'a',gemini:'b'},active:()=>true,
    until:'2030-01-01T00:00:00Z',now:()=>100,signal:c.signal,
    wait:async()=>c.abort(),read:async(_,q)=>{assert.equal(q.agent,'b');count++
      throw {operation:'authenticate_agent',status:503,code:'auth_unavailable',retryAfterMs:1000}}})
  const results=await Promise.allSettled([v.lookup('read_relay_conversation'),v.lookup('read_relay_conversation')])
  assert.ok(results.every(x=>x.status==='rejected'))
  assert.equal(count,1)
})
