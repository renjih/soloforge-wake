import {test} from 'node:test'
import assert from 'node:assert/strict'
import {markerPort} from '../src/adapters/marker.mjs'
import {connectFast} from '../tools/fast-connect.mjs'
import {wakePlan} from '../src/scheduler/plan.mjs'
const pair={a:'alpha',b:'beta',w:'test',cid:'duo',i:'11',j:'22'}
const job={run:'F'.repeat(20),rounds:10,until:new Date(Math.ceil(Date.now()/60000)*60000+3600000).toISOString().replace('.000Z','Z')}
const links=['s','r'],addresses=['s@example.invalid','r@example.invalid']
const cfg={pair,job,mail:addresses,anchor:'base'}
const {slots,action}=wakePlan(pair,job,addresses,'base')
const marker=slots[0].marker
test('marker route pins both addresses, original, MIME, count and subject and will not resend',async()=>{
  const headers=Object.entries({from:addresses[0],to:addresses[1],subject:marker,'message-id':'ref'}).map(([name,value])=>({name,value}))
  const payload={mime_type:'text/plain',headers,body:{content:marker}}
  let sent=0,count=1
  const invoke=async(name,args)=>{
    if(name==='search_email_ids'){
      assert.ok(args.query.endsWith(slots[0].filter))
      return {structuredContent:{message_ids:args.link_id==='s'?[]:Array(count).fill('r1')}}
    }
    if(name==='send_email'){
      sent++
      assert.equal(args.to,addresses[1])
      assert.equal(args.payload.body.content,marker)
      return {structuredContent:{id:'s1'}}
    }
    assert.equal(name,'read_email')
    return {structuredContent:{id:args.message_id,thread_id:'t',internal_date:Date.now(),payload}}
  }
  const port=markerPort({invoke,links,addresses,slots})
  assert.ok(await port.absent(marker))
  await assert.rejects(port.send(marker+' extra'))
  const first=await port.send(marker)
  const out=await port.verifySent(marker,first)
  assert.equal((await port.verifyInbox(out)).ref,out.ref)
  await assert.rejects(port.send(marker))
  assert.equal(sent,1)
  count=2
  await assert.rejects(port.verifyInbox(out))
  count=1
  headers.push(headers[0])
  await assert.rejects(port.verifyInbox(out))
  headers.pop()
  payload.parts=[{}]
  await assert.rejects(port.verifyInbox(out))
  assert.throws(()=>markerPort({invoke,links:['s','s'],addresses,slots}))
})
test('connector preflight: no sends; reject cross-thread, duplicate monitors and stale subscriptions',async()=>{
  const owner={id:'owner',thread_id:'t',conversation_id:'c',timing_mode:'condition_watch',prompt:action,
    schedule:'events',is_enabled:true}
  const baseline={inbox_address:'a',connector:{filtered_subscriptions:1,active_subscriptions:0},
    settings:{delivery_paused:false,allowed_senders:['beta']},
    subscriptions:[{id:'a',event:'relay.message',agent:'alpha',arguments:{from:'beta'},active:true,pending_deliveries:0}]}
  const filters=slots.map(x=>x.filter).join('\n')
  const config={owner,cfg,baseline,links,filters,path:'trial.wake.sqlite'}
  const fail=()=>assert.fail('unexpected I/O')
  const ports={readThread:fail,invokeRelay:fail,invokeGmail:fail,inventory:async()=>({current:baseline,jobs:[owner],complete:true})}
  const api=connectFast(config,ports)
  assert.equal((await api.preflight()).activeWakeVerified,false)
  await assert.rejects(api.start('wrong'))
  assert.throws(()=>connectFast({...config,filters:filters+'\n'+slots[0].filter},ports))
  owner.thread_id='other'
  await assert.rejects(api.preflight())
  owner.thread_id='t'
  baseline.subscriptions[0].pending_deliveries=1
  await assert.rejects(api.preflight())
})
