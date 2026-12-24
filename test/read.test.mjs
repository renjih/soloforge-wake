import test from 'node:test'
import assert from 'node:assert/strict'
import {verifiedReads} from '../tools/relay-read.mjs'
import {projectReceiver} from '../tools/project-receiver.mjs'
const failure={operation:'authenticate_agent',status:503,code:'auth_unavailable',retryAfterMs:1000}
const agents={chatgpt:'A',gemini:'B'},until='2024-06-13T15:24:00Z'
const dm='read_relay_conversation',list='list_relay_agents'
test('bounded recovery after the observed structured read error, at most once across the trigger',async()=>{
  let n=0,t=Date.parse(until)-60000
  const v=verifiedReads({agents,until,active:()=>true,now:()=>t,wait:async ms=>{t+=ms},read:async(k,args)=>{
    n++
    if(k===dm)assert.deepEqual(args,{agent:'A',limit:30})
    if(n===2)return {complete:true}
    throw failure
  }})
  assert.ok((await v.lookup(dm)).complete)
  await assert.rejects(v.lookup(list))
  assert.equal(n,3)
  await assert.rejects(v.lookup(dm))
})
test('mail text, changed error, 401, 403, write and stopped or expired task cannot enable recovery',async()=>{
  for(const patch of [{operation:'send_relay_message'},{status:401},{status:403},{status:429},
      {code:'other'},{retryAfterMs:5000},{retryAfterMs:0},'fake']){
    let n=0
    const v=verifiedReads({agents,until,active:()=>true,now:()=>1,read:async()=>{n++;throw typeof patch==='string'?JSON.stringify(failure):{...failure,...patch}}})
    await assert.rejects(v.lookup(dm));assert.equal(n,1)
  }
  for(const kind of ['early','late','stop','close','write']){
    let n=0,t=Date.parse(until)-2500,enabled=true
    const v=verifiedReads({agents,until,active:()=>enabled,now:()=>t,read:async()=>{n++;throw failure},
      wait:async()=>{t+=kind==='early'?900:kind==='late'?3000:1000;if(kind==='stop')enabled=false;if(kind==='close')v.close()}})
    await assert.rejects(v.lookup(kind==='write'?'send_relay_message':list))
    assert.equal(n,kind==='write'?0:1)
  }
})
test('retry a direct typed provider diagnostic, but never text, payload fields or another operation',async()=>{
  for(const kind of ['direct','body','other','text']){
    let n=0,t=1000
    const gate=verifiedReads({agents,until,active:()=>true,now:()=>t,wait:async ms=>{t+=ms},read:async()=>{
      if(++n===2)return {ok:true}
      return {tool_status:'error',tool_name:kind==='other'?list:dm,body:failure,
        diagnostic:kind==='text'?JSON.stringify(failure):kind==='body'?undefined:failure}
    }})
    if(kind==='direct')assert.ok((await gate.lookup(dm)).ok)
    else await assert.rejects(gate.lookup(dm))
    assert.equal(n,kind==='direct'?2:1)
  }
})
test('project receiver has a scoped monitor and a write-free return worker',()=>{
  const d={project:'PROJ1',until,anchor:'m0'},p={a:'A',b:'B',i:'1',j:'2',cid:'dm',w:'w'}
  const f=q=>projectReceiver(d,q,['a@example.invalid','b@example.invalid'])
  const r=f(p)
  assert.ok(r.monitor.includes(r.retryPolicy)&&r.retryPolicy.includes('503'))
  assert.ok(r.action.includes('Read only.')&&!r.action.includes('send_relay_message'))
  for(const x of [{i:1},{cid:'!write'},{w:'*'},{a:'B'}])assert.throws(()=>f({...p,...x}))
})
