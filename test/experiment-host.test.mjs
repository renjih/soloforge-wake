import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openHandoff} from '../src/wake.mjs'
import {sqliteStep} from '../tools/fast-connect.mjs'
import {experiment} from '../tools/experiment-host.mjs'
import {wakePlan} from '../src/scheduler/plan.mjs'
import {runSchedule} from '../src/scheduler/driver.mjs'
import {awaitReceipt} from '../src/scheduler/observe.mjs'
import {finalReceipt} from '../src/receipts/fast.mjs'
import {retryableAuth} from '../src/recovery/auth.mjs'

// Simulated connectors + real SQLite. No network or provider accounts.
function rig(t,fault=''){
  let time=1800000000000,n=0,attempts=0,writes=0,mailWrites=0,event
  const clock=()=>time,iso=()=>new Date(time).toISOString()
  const db=openHandoff(':memory:',{now:clock})
  t.after(()=>db.close())
  const pair={a:'alpha',b:'beta',i:'101',j:'102',w:'test',cid:'duo'}
  const run='E'.repeat(20),job={run,rounds:10,until:'2027-01-15T08:30:00Z'}
  const cfg={pair,job,anchor:'start'},plan=wakePlan(pair,job,['a@example.invalid','b@example.invalid'],cfg.anchor)
  const ref={run,project:'WakeFast'}
  const roster={workspace_id:pair.w,total_matching:2,truncated:false,agents:['alpha','beta'].map((name,i)=>
    ({name,is_mine:true,agent_id:String(i+101),address:name+'@cloud-'+(i+101)}))}
  const messages=[{message_id:'start',text:'prior'}]
  const owner={thread_id:'t',id:'example'}
  const step=sqliteStep(db)
  const fail=()=>{throw {operation:'authenticate_agent',status:503,code:'auth_unavailable',retryAfterMs:1000}}
  const relay=async(name,args)=>{
    if(name==='list_relay_agents'){
      attempts++
      if(attempts===2&&fault==='one'||attempts>=2&&fault==='two')fail()
      return roster
    }
    if(name==='read_relay_conversation')return {you:pair.a,conversation_id:pair.cid,messages}
    if(name==='get_event')return event
    assert.equal(name,'send_relay_message')
    writes++
    const id='ask'+(++n)
    messages.push({message_id:id,mine:true,text:args.text,created_at:iso(),sender:pair.a})
    if(fault==='write')fail()
    return {from:pair.a,to:pair.b,to_address:roster.agents[1].address,conversation_id:pair.cid,
      idempotency_key:args.idempotency_key,message_id:id,delivery:'queued_unconfirmed',recipient_agent_id:null,
      recipient_reachability:{reason:'recipient_roster_unverified'},delivery_receipt:{status:'queued'},disposition:'queued'}
  }
  const mail={absent:()=>true,send:()=>String(++mailWrites),verifySent:(marker,id)=>({id,marker,ref:'ref'+id}),verifyInbox:x=>x}
  let terminal
  const thread=()=>{
    if(terminal)return terminal
    const value=Number(messages.at(-1).text.split('\n')[1])*2
    const text='SFW1 '+run+' '+n+' RESULT\n'+value
    messages.push({message_id:'result'+n,mine:false,sender:pair.b,text,created_at:iso()})
    event={name:'relay.message',eventId:'event'+n,trustedSender:true,
      data:{messageId:'result'+n,from:pair.b,agent:pair.a,conversationId:pair.cid},
      detail:{senderAgentId:pair.j,sender:pair.b,conversationId:pair.cid,text,createdAt:iso()}}
    time+=3000
    const call=(tool,args)=>({type:'mcpToolCall',tool:'agent_relay_in_chatgpt.'+tool,status:'completed',arguments:args})
    const end=Math.floor(time/1000)
    const snapshot={thread:'t',turns:[{id:'turn'+n,status:'completed',startedAt:end-1,completedAt:end,items:[
      {type:'userMessage',content:[{text:'<codex_automation_message><automation_id>example</automation_id>'+plan.action+' Webhook family: mcp_server/event'}]},
      call('use_relay_identity',{name:pair.a}),call('get_event',{eventId:event.eventId}),
      call('list_relay_agents',{status:'all',include_stale:true}),call('read_relay_conversation',{agent:pair.b,limit:30}),
      {type:'agentMessage',phase:'final_answer',text:'SFW ACCEPT '+run+' '+n+' '+value}]}]}
    if(n===10){
      terminal=snapshot
      terminal.turns[0].items.splice(-1,0,{type:'contextCompaction',id:'meta'})
    }
    return snapshot
  }
  const create=(verify=finalReceipt)=>experiment({cfg,plan,owner,peerRoster:roster,step,relay,mail,inspectRoute:()=>true,thread,
    awaitReceipt,finalReceipt:verify,retryableAuth,clock,sleep:async ms=>{time+=ms},progress:()=>{}})
  const host=create((turn,scope)=>{
    if(fault==='last'&&scope.round===10)throw Error('rejected')
    return finalReceipt(turn,scope)
  })
  return {host,create,ticket:()=>db.ticket(ref),run:async()=>{await host.init();return runSchedule(host)},
    counts:()=>[writes,mailWrites,db.receipts(ref).length],attempts:()=>attempts}
}
test('offline host: ten event turns with one pre-write authentication recovery',async t=>{
  const r=rig(t,'one')
  assert.equal((await r.run()).accepted,10)
  assert.deepEqual(r.counts(),[10,10,10])
  assert.equal(r.attempts(),12)
  assert.equal(r.host.log.flatMap(x=>x.failures).length,1)
})
test('offline host: rejected final can be reconciled once by a new reader without any send',async t=>{
  const r=rig(t,'last')
  await assert.rejects(r.run(),/rejected/)
  assert.deepEqual(r.counts(),[10,10,9])
  const sent=r.host.log.at(-1).mail,failedTicket=r.ticket()
  await assert.rejects(r.create().reconcileFinal({sent,failedTicket:{...failedTicket,revision:1}}))
  await assert.rejects(r.create().reconcileFinal({sent:{...sent,ref:'foreign'},failedTicket}))
  assert.equal((await r.create().reconcileFinal({sent,failedTicket})).mode,'COMPLETE')
  await assert.rejects(r.create().reconcileFinal({sent,failedTicket}))
  assert.deepEqual(r.counts(),[10,10,10])
})
test('offline host: second 503 blocks and uncertain write is never retried',async t=>{
  const a=rig(t,'two'),b=rig(t,'write')
  await assert.rejects(a.run())
  assert.equal(a.attempts(),3)
  assert.deepEqual(a.counts(),[0,0,0])
  await assert.rejects(b.run())
  assert.deepEqual(b.counts(),[1,0,0])
})
