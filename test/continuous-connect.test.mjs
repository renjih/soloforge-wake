import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openHandoff} from '../src/wake.mjs'
import {continuousPlan} from '../tools/continuous-plan.mjs'
import {connectContinuous} from '../tools/continuous-connect.mjs'
import {fixture} from './handoff-fixture.mjs'

// Real on-disk SQLite, simulated clock and MCP envelopes. No provider access.
function installation(t){
  const dir=mkdtempSync(join(tmpdir(),'wake30-connect-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'trial.wake.sqlite')
  const f=fixture(t)
  t.mock.method(Date,'now',f.now)
  const pair={a:'alpha',b:'beta',i:'101',j:'102',w:'room',cid:'duo'}
  const ref={run:f.ref.run,project:'Wake30'}
  const cfg={...ref,pair,anchor:'start',addresses:['s@example.invalid','r@example.invalid'],
    until:new Date(Math.ceil(f.now()/60000)*60000+3600000).toISOString().replace('.000Z','Z')}
  const plan=continuousPlan(cfg)
  const job={id:'job',thread_id:'thread',prompt:plan.action}
  const peerRoster=structuredClone(f.settings.rosters[0])
  for(const a of peerRoster.agents)a.address=a.name+'@cloud-'+a.agent_id
  const savedMonitors=plan.slots.map(x=>({...x,active:true}))
  const config={cfg,path,job,peerRoster,savedMonitors,links:['sent','inbox']}
  const permit={confirm:'Wake30',rounds:30,run:cfg.run,resume:false}
  const mail=[],progress=[]
  let event,turn
  const ok=structuredContent=>({structuredContent})
  const ports={
    inspectRoute:async()=>true,
    thread:async()=>({thread:job.thread_id,turns:[turn]}),
    async invokeRelay(name,args){
      if(name==='list_relay_agents')return ok(peerRoster)
      if(name==='get_event'){
        assert.equal(args.eventId,event.eventId)
        return ok(event)
      }
      if(name==='read_relay_conversation'){
        const {messages}=f.input().history
        const end=args.before?messages.findIndex(m=>m.message_id===args.before):messages.length
        const page=messages.slice(Math.max(0,end-args.limit),end)
        return ok({you:pair.a,conversation_id:pair.cid,messages:page,earlier:page[0].message_id})
      }
      assert.equal(name,'send_relay_message')
      await f.ports.sendAsk({...args,conversationId:pair.cid})
      return ok(f.input().receipt)
    },
    async invokeGmail(name,args){
      if(name==='search_email_ids'){
        const i=mail.findIndex(m=>args.query.endsWith('subject:"'+m+'"'))
        return ok({message_ids:i<0?[]:[args.link_id+i]})
      }
      if(name==='send_email'){
        assert.equal(args.link_id,'sent')
        assert.equal(args.to,cfg.addresses[1])
        assert.equal(args.subject,plan.markers[mail.length])
        assert.equal(args.payload.body.content,args.subject)
        mail.push(args.subject)
        // Delivery succeeded but the connector response was lost.
        return mail.length===18?{isError:true}:ok({id:'sent'+(mail.length-1)})
      }
      assert.equal(name,'read_email')
      const i=Number(args.message_id.slice(args.link_id.length))
      const headers=Object.entries({from:cfg.addresses[0],to:cfg.addresses[1],subject:mail[i],
        'message-id':'original'+i}).map(([name,value])=>({name,value}))
      return ok({id:args.message_id,thread_id:'letter'+i,internal_date:f.now(),
        payload:{mime_type:'text/plain',headers,body:{content:mail[i]}}})
    },
    async readySignal({thread,job:owner,round}){
      assert.equal(mail.length,round)
      event=f.reply().event
      f.step(2000)
      const completedAt=Math.floor(f.now()/1000)
      const call=(name,args)=>({type:'mcpToolCall',tool:'agent_relay_in_chatgpt.'+name,
        status:'completed',arguments:args})
      turn={id:'turn'+round,status:'completed',startedAt:completedAt-1,completedAt,items:[
        {type:'userMessage',content:[{text:'<codex_automation_message><automation_id>job</automation_id>'+
          job.prompt+' Webhook family: mcp_server/event'}]},
        call('use_relay_identity',{name:pair.a}),call('get_event',{eventId:event.eventId}),
        call('list_relay_agents',{status:'all',include_stale:true}),
        call('read_relay_conversation',{agent:pair.b,limit:10}),
        {type:'agentMessage',phase:'final_answer',text:'SFW ACCEPT '+ref.run+' '+round+' '+event.detail.text.split('\n')[1]}]}
      return {thread,job:owner,round}
    },
    progress:row=>progress.push(row.n)
  }
  function checkpoint(){
    const db=openHandoff(path)
    try{return db.checkpoint(ref)}finally{db.close()}
  }
  return {config,permit,ports,checkpoint,mail,progress,asks:f.writes}
}

test('offline connector: one explicit launch, lost mail response, reopen and finish 30 via raw MCP envelopes',async t=>{
  const {config,ports,permit,mail,asks,progress,checkpoint}=installation(t)
  const app=connectContinuous(config,ports)
  assert.equal((await app.preflight()).activeWakeVerified,false)
  assert.equal(existsSync(config.path),false)
  await assert.rejects(app.start(permit),/Unknown mail outcome/)
  assert.equal(checkpoint().stage,'MARKER_RESERVED')
  assert.equal(checkpoint().round,18)
  assert.deepEqual([asks.length,mail.length,progress.length],[18,18,17])
  await assert.rejects(app.start(permit),/Confirm/)
  const resume={...permit,resume:true}
  const out=await connectContinuous(config,ports).start(resume)
  assert.equal(out.accepted,30)
  assert.equal(out.rows[0].n,18)
  assert.deepEqual(progress,Array.from({length:30},(_,i)=>i+1))
  assert.equal(checkpoint().mode,'COMPLETE')
  assert.equal((await connectContinuous(config,ports).start(resume)).alreadyComplete,true)
  assert.deepEqual([asks.length,mail.length,checkpoint().receipts.length],[30,30,30])
})

test('offline connector: scope, monitoring, host ports and launch consent fail closed before I/O',async t=>{
  const {config,ports,permit}=installation(t)
  const fail=()=>assert.fail('unexpected provider access')
  const off={...ports,inspectRoute:fail,invokeRelay:fail,invokeGmail:fail}
  const {cfg,job,savedMonitors}=config
  for(const patch of [
    {cfg:{...cfg,project:'other'}},{path:':memory:'},{links:['same','same']},
    {job:{...job,prompt:'wrong'}},{job:{...job,is_enabled:false}},
    {savedMonitors:savedMonitors.slice(0,9)},
    {savedMonitors:savedMonitors.concat(savedMonitors[0])},
    {savedMonitors:[{...savedMonitors[0],rounds:[1,11]},...savedMonitors.slice(1)]},
    {savedMonitors:[{...savedMonitors[0],active:false},...savedMonitors.slice(1)]}
  ])assert.throws(()=>connectContinuous({...config,...patch},off))
  assert.throws(()=>connectContinuous(config,{...off,thread:null}))
  assert.throws(()=>connectContinuous(config,{...off,proofForRetry:{}}))
  const app=connectContinuous(config,off)
  for(const patch of [{confirm:true},{rounds:10},{run:'other'},{resume:undefined},{resume:'yes'}])
    await assert.rejects(app.start({...permit,...patch}),/Confirm/)
  await assert.rejects(app.start({...permit,resume:true}),/Missing checkpoint/)
  assert.equal(existsSync(config.path),false)
})

test('offline connector: route must be affirmative and rechecked, changed roster cannot release writes',async t=>{
  const {config,ports,permit,asks,mail}=installation(t)
  let active=true
  const app=connectContinuous(config,{...ports,inspectRoute:()=>active})
  assert.equal((await app.preflight()).routeMatched,true)
  active={active:true}
  await assert.rejects(app.preflight(),/Unverified route/)
  await assert.rejects(app.start(permit),/Changed subscription/)
  config.peerRoster.agents[1].is_mine=false
  await assert.rejects(connectContinuous(config,ports).start(permit),/Wrong agent/)
  assert.deepEqual([asks.length,mail.length],[0,0])
})

test('offline connector: concurrent stop supersedes an in-flight ASK and resume never reopens it',async t=>{
  const {config,ports,permit,asks,mail,checkpoint}=installation(t)
  const invokeRelay=async(name,args)=>{
    const result=await ports.invokeRelay(name,args)
    if(name==='send_relay_message'){
      const other=openHandoff(config.path)
      try{other.control(config.cfg,'STOP')}finally{other.close()}
    }
    return result
  }
  await assert.rejects(connectContinuous(config,{...ports,invokeRelay}).start(permit),/Unverified ASK_STORED/)
  assert.equal(checkpoint().mode,'STOPPED')
  await assert.rejects(connectContinuous(config,ports).start({...permit,resume:true}),/Inactive checkpoint/)
  assert.deepEqual([asks.length,mail.length,checkpoint().receipts.length],[1,0,0])
})
