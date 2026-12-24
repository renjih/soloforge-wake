import test from 'node:test'
import assert from 'node:assert/strict'
import {verifiedReads} from '../tools/relay-read.mjs'
const opts={role:'chatgpt',agents:{chatgpt:'a',gemini:'b'},active:()=>true,
  until:'2030-01-01T00:00:00Z',now:()=>100,requestMs:20}
const tool='read_relay_conversation'
test('stalled transport closes both duplicate waiters, no late 503 retries',{timeout:2500},async()=>{
  let fail,signal,n=0
  const gate=verifiedReads({...opts,read:(_t,_a,s)=>{n++;signal=s;return new Promise((_,r)=>{fail=r})}})
  const both=await Promise.allSettled([gate.lookup(tool),gate.lookup(tool)])
  assert.ok(both.every(x=>x.status==='rejected'))
  assert.ok(signal.aborted)
  fail({operation:'authenticate_agent',status:503,code:'auth_unavailable',retryAfterMs:1000})
  await assert.rejects(gate.lookup(tool))
  assert.equal(n,1)
})
test('explicit stop interrupts even a non-cooperative read or backoff',{timeout:2000},async()=>{
  for(const mode of ['read','wait','external']){
    const c=new AbortController()
    let entered
    const start=new Promise(resolve=>{entered=resolve})
    const hang=()=>{entered();return new Promise(()=>{})}
    const v=verifiedReads({...opts,signal:c.signal,requestMs:5000,wait:hang,read:async()=>{
      if(mode==='wait')throw {operation:'authenticate_agent',status:503,code:'auth_unavailable',retryAfterMs:1000}
      return hang()
    }})
    const x=v.lookup(tool)
    await start
    if(mode==='external')c.abort()
    else v.close()
    await assert.rejects(x)
  }
  for(const requestMs of [0,1.1,NaN,120001])assert.throws(()=>verifiedReads({...opts,requestMs,read:async()=>({})}))
})
