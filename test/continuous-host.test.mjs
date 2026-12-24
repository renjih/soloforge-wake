import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openHandoff} from '../src/wake.mjs'
import {sqliteStep} from '../tools/fast-connect.mjs'
import {continuousPlan} from '../tools/continuous-plan.mjs'
import {runContinuous} from '../tools/continuous-host.mjs'

// The clock and all remote providers are simulated. The actual host, SQLite
// transactions, protocol, checkpoints and receipt verifier run unchanged.
function scenario(t,{interrupt=[],conflictAt=0,retryAt=0,statusPatch={},delayed={},direct={}}={}){
  const dir=mkdtempSync(join(tmpdir(),'wake30-host-'))
  const path=join(dir,'private.wake.sqlite')
  let time=1800000000000
  const now=()=>time,iso=()=>new Date(time).toISOString()
  const open=()=>openHandoff(path,{now})
  let db=open()
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  const pair={a:'alpha',b:'beta',i:'101',j:'102',w:'room',cid:'duo'}
  const ref={run:'F'.repeat(20),project:'Wake30'}
  const cfg={...ref,pair,anchor:'base',addresses:['a@example.invalid','b@example.invalid'],
    until:'2027-01-15T14:00:00Z'}
  const plan=continuousPlan(cfg),owner={id:'job',thread_id:'thread',prompt:plan.action}
  const roster={workspace_id:pair.w,total_matching:2,truncated:false,
    agents:[[pair.a,pair.i],[pair.b,pair.j]].map(([name,agent_id])=>({
      name,agent_id,is_mine:true,address:name+'@cloud-'+agent_id}))}
  const messages=[{message_id:cfg.anchor,sender:pair.b,mine:false,text:'previous',created_at:iso()}]
  const asks=[],sent=new Map(),events=new Map(),progress=[],slots=new Map(),olderPages=[]
  const watermarks=[],lookups=[],decisions=[],notices=[],visible=new Set()
  const attempts=[],failures=new Map(),priorReads=[],retryClaims=[],operations=[]
  let pending,latest,retryEvidence,broken=false
  function cut(point){
    if(point&&interrupt[0]===point){interrupt.shift();broken=true}
    if(broken)throw Error('offline host interruption')
  }
  function page({agent,limit,before,as}){
    assert.equal(agent,pair.b)
    assert.equal(as,pair.a)
    assert.equal(limit,30)
    const end=before?messages.findIndex(x=>x.message_id===before):messages.length
    assert.ok(end>0)
    const start=Math.max(0,end-limit)
    const rows=messages.slice(start,end)
    if(before)olderPages.push(before)
    return {you:pair.a,conversation_id:pair.cid,messages:structuredClone(rows),
      earlier:start?rows[0].message_id:null,truncated:false}
  }
  async function relay(name,args){
    cut()
    if(Object.keys(direct).length)operations.push({name,at:time})
    if(name==='list_relay_agents')return structuredClone(roster)
    if(name==='read_relay_conversation')return page(args)
    if(name==='get_event'){
      assert.ok(events.has(args.eventId))
      return structuredClone(events.get(args.eventId))
    }
    if(name==='get_recent_events'){
      const n=asks.length
      const e=events.get('event'+n)
      assert.deepEqual(args,{agent:pair.a,since:messages.at(-2).created_at,limit:5})
      assert.equal(db.checkpoint(ref).lookups.at(-1).round,n)
      assert.equal(db.receipts(ref).length,n-1)
      // A second caller obtaining a fresh ticket after the winner committed
      // must still lose, even though it no longer has a stale revision.
      const other=open()
      try{
        const ticket=other.ticket(ref)
        assert.equal(other.reserveLookup(ref,{ticket}).decision,'HOLD')
        assert.deepEqual(other.ticket(ref),ticket)
      }finally{other.close()}
      lookups.push(n)
      cut('lookup:'+n)
      return {refresh:{status:'ok'},events:[{...structuredClone(e),
        timestamp:e.detail.createdAt,text:e.detail.text}]}
    }
    if(name==='get_relay_message_status'){
      assert.equal(args.message_id,messages.at(-1).message_id)
      return {message_id:args.message_id,you:pair.a,deliveries:[
        {agent_id:pair.j,agent_name:pair.b,status:'queued',dead_lettered_at:null,error:null}],...statusPatch}
    }
    assert.equal(name,'send_relay_message')
    const n=asks.length+1
    assert.equal(db.receipts(ref).length,n-1)
    assert.equal(args.text,plan.markers[n-1]+'\n'+(18*2**(n-1)-1))
    assert.equal(args.idempotency_key,'sfw-'+cfg.run+'-ask-'+n)
    assert.equal(args.as,pair.a)
    assert.equal(args.to,pair.b)
    const previous=attempts.filter(x=>x.n===n)
    attempts.push({n,args:structuredClone(args),time})
    const fault=direct[n]
    const fail=fault&&(!previous.length||fault==='twice')
    const diagnostic={operation:'send_direct_message',status:503,code:'unlisted_code',retryAfterMs:2000}
    if(fail){
      failures.set(n,{...diagnostic,at:time,revision:db.ticket(ref).revision,
        key:args.idempotency_key,as:args.as,to:args.to,text:args.text})
      if(fault!=='stored')throw diagnostic
    }
    asks.push(args.text)
    const id='ask'+n
    messages.push({message_id:id,mine:true,sender:pair.a,text:args.text,created_at:iso()})
    if(fail)throw diagnostic
    cut('ask:'+n)
    return {from:pair.a,to:pair.b,to_address:roster.agents[1].address,conversation_id:pair.cid,
      idempotency_key:args.idempotency_key,message_id:id,delivery:'queued_unconfirmed',recipient_agent_id:null,
      recipient_reachability:{reason:'recipient_roster_unverified'},delivery_receipt:{status:'queued'},disposition:'queued'}
  }
  const mail={
    absent(marker){cut();return !sent.has(marker)},
    send(marker){
      cut()
      const n=asks.length
      assert.equal(marker,plan.markers[n-1])
      assert.equal(sent.has(marker),false)
      assert.equal(pending,undefined)
      const filters=plan.slots.filter(s=>s.filter.includes('subject:"'+marker+'"'))
      assert.equal(filters.length,1)
      const slot=filters[0].slot
      slots.set(slot,[...(slots.get(slot)??[]),n])
      const entry={id:'sent'+n,ref:'original'+n,thread:'letter'+n,marker,at:iso()}
      sent.set(marker,entry)
      pending=n
      cut('mail:'+n)
      return entry.id
    },
    findSent(marker){cut();return structuredClone(sent.get(marker)??null)},
    verifySent(marker,id){
      cut()
      const entry=sent.get(marker)
      assert.equal(entry.id,id)
      return structuredClone(entry)
    },
    verifyInbox(entry){
      cut()
      assert.equal(entry.ref,sent.get(entry.marker).ref)
      return {...entry,id:'inbox'+entry.id}
    }
  }
  // A marker triggers one simulated reply. Reading the worker thread cannot
  // create a result or advance the run.
  function reply(){
    const n=pending
    if(!n)return
    pending=undefined
    const value=2*Number(asks[n-1].split('\n')[1])
    const text='SFW1 '+cfg.run+' '+n+' RESULT\n'+value
    const messageId='result'+n,eventId='event'+n
    messages.push({message_id:messageId,mine:false,sender:pair.b,text,created_at:iso()})
    events.set(eventId,{name:'relay.message',eventId,trustedSender:true,
      data:{messageId,from:pair.b,agent:pair.a,conversationId:pair.cid},
      detail:{senderAgentId:pair.j,sender:pair.b,conversationId:pair.cid,text,createdAt:iso()}})
    const call=(tool,args)=>({id:tool+n,type:'mcpToolCall',tool:'agent_relay_in_chatgpt.'+tool,
      status:'completed',arguments:args})
    time+=3000
    const end=Math.floor(time/1000)
    latest={id:'turn'+n,status:'completed',startedAt:end-1,completedAt:end,items:[
      {type:'userMessage',content:[{text:'<codex_automation_message><automation_id>job</automation_id>'+
        plan.action+' Webhook family: mcp_server/event'}]},
      call('use_relay_identity',{name:pair.a}),call('get_event',{eventId}),
      call('list_relay_agents',{status:'all',include_stale:true}),call('read_relay_conversation',{agent:pair.b,limit:10}),
      {type:'agentMessage',phase:'final_answer',text:'SFW ACCEPT '+cfg.run+' '+n+' '+value}]}
    if(n===conflictAt)latest.items.splice(1,0,{type:'agentMessage',phase:'final_answer',text:'SFW BLOCKED'})
    if(n===retryAt){
      latest.startedAt=end-3
      const success=latest.items.at(-2)
      const failed={...structuredClone(success),id:'failed'+n,status:'failed'}
      latest.items.splice(2,0,failed)
      const start=(end-2)*1000
      const attempt=({tool,id,status,arguments:args},at)=>({tool,id,status,arguments:structuredClone(args),
        startedMs:at,completedMs:at+100})
      const diagnostic={operation:'authenticate_agent',status:503,code:'auth_unavailable',retryAfterMs:1000}
      retryEvidence={authenticated:true,complete:true,thread:owner.thread_id,job:owner.id,turnId:latest.id,
        eventId,run:cfg.run,round:n,attempts:[{...attempt(failed,start),diagnostic},attempt(success,start+1200)]}
    }
    cut('result:'+n)
  }
  async function step(x,reader=db,barrier){
    cut()
    if(x.op==='checkpoint')return {result:reader.checkpoint(x.ref),ticket:reader.ticket(x.ref)}
    if(['lookup','retryAsk'].includes(x.op)&&barrier)await barrier()
    const out=await sqliteStep(reader)(x)
    if(x.op==='retryAsk'){
      retryClaims.push(out.result.decision)
      cut('reissued:'+out.result.round)
    }
    if(x.op==='lookup'){
      decisions.push(out.result.decision)
      cut('reserved:'+asks.length)
    }
    if(out.result.decision==='ASK_STORED')cut('stored:'+asks.length)
    if(out.result.decision==='LOCAL_RECEIPT')cut('commit:'+out.result.acceptedRound)
    return out
  }
  function run(resume=false,{evidence=false,signals=false,reader,barrier,keepHidden=false,prior,waitMode}={}){
    if(resume&&!reader){db.close();db=open();broken=false}
    return runContinuous({cfg,plan,owner,peerRoster:roster,step:x=>step(x,reader,barrier),
      relay,mail,inspectRoute:()=>true,now,
      thread:async()=>{
        let turn=latest
        if(delayed[asks.length]&&!visible.has(asks.length))
          turn=delayed[asks.length]==='running'?{...latest,status:'inProgress'}:null
        return {thread:owner.thread_id,turns:turn?[structuredClone(turn)]:[]}
      },
      deliveryWatermark:Object.keys(delayed).length?async()=>{
        const n=asks.length
        watermarks.push(n)
        if(delayed[n]==='missing')return null
        const result=events.get('event'+n).detail.createdAt
        return delayed[n]==='current'?result:new Date(Date.parse(result)-1).toISOString()
      }:undefined,
      notice:async info=>{
        notices.push(info)
        if(!keepHidden)visible.add(info.round)
      },
      readySignal:signals?async({thread,job,round})=>{
        const hint={thread,job,round}
        if(signals==='foreign')return {...hint,job:'unrelated'}
        if(round===2)return null
        if(round!==3)reply()
        return hint
      }:undefined,
      proofForRetry:evidence?async(turnId,round)=>{
        assert.equal(turnId,retryEvidence.turnId)
        assert.equal(round,retryEvidence.round)
        return structuredClone(retryEvidence)
      }:undefined,
      priorSendFailure:prior?async ticket=>{
        priorReads.push(ticket.round)
        const proof=structuredClone(failures.get(ticket.round))
        return typeof prior==='function'?prior(proof,ticket):proof
      }:undefined,
      sleep:async ms=>{
        cut()
        if(ms<=2000&&failures.size){
          cut('wait:'+db.ticket(ref).round)
          if(waitMode==='early')ms--
          if(waitMode==='stale')ms=900001
          if(waitMode==='stop')db.control(ref,'STOP')
        }
        time+=ms
        reply()
      },
      progress:async row=>progress.push(row),resume})
  }
  const checkpoint=()=>db.checkpoint(ref)
  const counts=()=>[asks.length,sent.size,events.size,db.receipts(ref).length]
  // Both owners read the same pre-lookup ticket through independent SQLite
  // connections. Release both at the reservation boundary, before any read.
  async function race(options={}){
    db.close();db=open();broken=false
    const other=open(),gate=Promise.withResolvers()
    let waiting=0
    const barrier=()=>{if(++waiting===2)gate.resolve();return gate.promise}
    try{return await Promise.allSettled([db,other].map(reader=>run(true,{...options,reader,barrier})))}
    finally{other.close()}
  }
  return {run,counts,checkpoint,slots,progress,olderPages,race,lookups,watermarks,notices,decisions,
    attempts,priorReads,retryClaims,operations}
}

function completed(s){
  const cp=s.checkpoint()
  assert.deepEqual(s.counts(),[30,30,30,30])
  assert.equal(cp.mode,'COMPLETE')
  assert.equal(cp.ids.length,60)
  assert.equal(new Set(cp.ids).size,60)
  assert.deepEqual(cp.receipts.map(r=>r.cloud.eventId),Array.from({length:30},(_,i)=>'event'+(i+1)))
  assert.equal(cp.receipts.at(-1).value,19327352830)
  assert.equal(s.slots.size,10)
  for(let i=1;i<=10;i++)assert.deepEqual(s.slots.get(i),[i,i+10,i+20])
}

test('offline host: one 30-round chain reuses ten monitors and verifies every unique reply',async t=>{
  const s=scenario(t)
  const out=await s.run()
  assert.equal(out.accepted,30)
  assert.equal(out.rows.length,30)
  assert.equal(s.progress.length,30)
  completed(s)
  const again=await s.run(true)
  assert.equal(again.alreadyComplete,true)
  assert.equal(again.rows.length,0)
  completed(s)
})

test('offline host: interruptions reopen SQLite and never replay an ambiguous external write',async t=>{
  const s=scenario(t,{interrupt:['commit:5','stored:12','ask:18','mail:21','result:25']})
  const stages=['ASK_READY','MARKER_READY','ASK_RESERVED','MARKER_RESERVED','WAIT_RESULT']
  const expected=[[5,5,5,5],[12,11,11,11],[18,17,17,17],[21,21,20,20],[25,25,25,24]]
  for(const [i,stage] of stages.entries()){
    await assert.rejects(s.run(i!==0))
    assert.deepEqual(s.counts(),expected[i])
    assert.equal(s.checkpoint().stage,stage)
  }
  assert.equal((await s.run(true)).accepted,30)
  assert.ok(s.olderPages.length>0)
  completed(s)
})

test('offline host: one chain survives five interruptions in every round, including the final commit',async t=>{
  const rounds=Array.from({length:30},(_,i)=>i+1)
  const points=['ask','stored','mail','result','commit']
  const interrupt=rounds.flatMap(n=>points.map(point=>point+':'+n))
  const s=scenario(t,{interrupt})
  let resume=false
  for(const n of rounds){
    const stages=['ASK_RESERVED','MARKER_READY','MARKER_RESERVED','WAIT_RESULT',n===30?null:'ASK_READY']
    for(const [i,point] of points.entries()){
      const label=point+':'+n
      assert.equal(interrupt[0],label)
      await assert.rejects(s.run(resume),/offline host interruption/,label)
      resume=true
      const cp=s.checkpoint()
      assert.equal(cp.stage,stages[i],label)
      assert.equal(cp.round,i===4&&n<30?n+1:n,label)
      assert.equal(cp.mode,i===4&&n===30?'COMPLETE':'ACTIVE',label)
      assert.deepEqual(s.counts(),[n,i>=2?n:n-1,i>=3?n:n-1,i===4?n:n-1],label)
      assert.equal(s.attempts.length,n,label)
    }
  }
  assert.deepEqual(interrupt,[])
  const reopened=await s.run(true)
  assert.equal(reopened.alreadyComplete,true)
  assert.equal(reopened.rows.length,0)
  assert.deepEqual(s.attempts.map(a=>a.n),rounds)
  assert.equal(new Set(s.attempts.map(a=>a.args.idempotency_key)).size,30)
  assert.deepEqual(s.checkpoint().reissues,[])
  completed(s)
})

test('offline host: contradictory decisions block dispatch even after a fresh process opens the same file',async t=>{
  const s=scenario(t,{conflictAt:16})
  for(const resume of [false,true]){
    await assert.rejects(s.run(resume))
    assert.deepEqual(s.counts(),[16,16,16,15])
    assert.equal(s.checkpoint().round,16)
  }
})

test('offline host: wait for authenticated 503 evidence, then resume the original event exactly once',async t=>{
  const s=scenario(t,{retryAt:7})
  await assert.rejects(s.run(),/Unverified cloud receipt/)
  assert.deepEqual(s.counts(),[7,7,7,6])
  assert.equal(s.checkpoint().stage,'WAIT_RESULT')
  const out=await s.run(true,{evidence:true})
  assert.equal(out.accepted,30)
  assert.equal(out.rows[0].n,7)
  assert.deepEqual(out.rows[0].proof.retry,{tool:'read_relay_conversation',waitMs:1100})
  completed(s)
})

test('offline host: lost ASK response cannot authorize mail from a contradictory or incomplete status',async t=>{
  for(const statusPatch of [{truncated:true},{error:'failed'},{dead_lettered_at:'2027-01-15T08:00:00Z'}]){
    const s=scenario(t,{interrupt:['ask:1'],statusPatch})
    await assert.rejects(s.run())
    await assert.rejects(s.run(true))
    assert.deepEqual(s.counts(),[1,0,0,0])
    assert.equal(s.checkpoint().stage,'ASK_RESERVED')
  }
})

test('offline host: notification skips initial wait only with proof; missing or early hints still await real records',async t=>{
  const s=scenario(t)
  const out=await s.run(false,{signals:true})
  // Round 2 misses the hint. Round 3 has an early hint and still sees round 2
  // until the next clock advance. Neither path can reuse a previous receipt.
  assert.deepEqual(out.rows.slice(0,4).map(r=>r.proof.polls.length),[1,2,2,1])
  completed(s)
  const unrelated=scenario(t)
  await assert.rejects(unrelated.run(false,{signals:'foreign'}),/Wrong signal scope/)
  assert.deepEqual(unrelated.counts(),[1,1,0,0])
})

test('offline host: only stale delivery triggers one scoped lookup and the worker turn is still required',async t=>{
  const s=scenario(t,{delayed:{3:'current',8:'missing',10:'running',17:'stale',30:'stale'}})
  const {rows}=await s.run()
  assert.deepEqual(s.watermarks,[3,8,17,30])
  assert.deepEqual(s.lookups,[17,30])
  assert.equal(s.notices[2].pending,'FINAL')
  assert.deepEqual(s.notices.map(x=>x.diagnostic),['DELIVERY_CURRENT','NO_WATERMARK',undefined,'EVENT_FOUND','EVENT_FOUND'])
  assert.deepEqual(s.checkpoint().lookups.map(x=>x.round),[17,30])
  for(const n of [17,30]){
    const row=rows[n-1]
    assert.deepEqual(row.backfill,{round:n,reason:'EVENT_FOUND',refreshed:true})
    assert.ok(Date.parse(row.lookupAt)<row.proof.observed)
    assert.equal(row.saved.acceptedRound,n)
  }
  completed(s)
})

test('offline host: lookup never signs a receipt and reopening cannot repeat it after a crash or timeout',async t=>{
  for(const point of ['reserved:16','lookup:16',null]){
    const s=scenario(t,{interrupt:point?[point]:[],delayed:{16:'stale'}})
    await assert.rejects(s.run(false,{keepHidden:true}),point?/lookup unavailable/:/No verifiable final/)
    assert.deepEqual(s.counts(),[16,16,16,15])
    assert.equal(s.checkpoint().stage,'WAIT_RESULT')
    const prior=s.checkpoint().lookups
    assert.deepEqual(prior.map(x=>x.round),[16])
    const out=await s.run(true)
    assert.equal(out.rows[0].n,16)
    assert.equal(out.rows[0].backfill,undefined)
    assert.deepEqual(s.watermarks,[16])
    assert.deepEqual(s.lookups,point==='reserved:16'?[]:[16])
    assert.deepEqual(s.decisions,['LOOKUP_RESERVED'])
    assert.deepEqual(s.checkpoint().lookups,prior)
    completed(s)
  }
})

test('offline host: simultaneous resumptions contend on SQLite before either can refresh a missing event',async t=>{
  const s=scenario(t,{interrupt:['result:19'],delayed:{19:'stale'}})
  await assert.rejects(s.run(),/offline host interruption/)
  const results=await s.race()
  assert.deepEqual(results.map(r=>r.status).sort(),['fulfilled','rejected'])
  assert.match(results.find(r=>r.status==='rejected').reason.message,/lookup unavailable/)
  assert.deepEqual(s.decisions.sort(),['LOOKUP_RESERVED','SUPERSEDED'])
  assert.deepEqual(s.watermarks,[19,19])
  assert.deepEqual(s.lookups,[19])
  assert.deepEqual(s.checkpoint().lookups.map(x=>x.round),[19])
  completed(s)
})

test('offline direct 503: wait two seconds, reread, verify a stored ASK or reuse exactly the same command once',async t=>{
  const s=scenario(t,{direct:{3:'stored',7:'absent',17:'stored',29:'absent'}})
  const {rows}=await s.run()
  completed(s)
  assert.equal(s.attempts.length,32)
  assert.deepEqual(s.checkpoint().reissues.map(x=>x.round),[7,29])
  for(const n of [3,7,17,29]){
    const stored=n===3||n===17
    const attempts=s.attempts.filter(x=>x.n===n)
    const {retries,failedAttempt}=rows[n-1]
    assert.equal(attempts.length,stored?1:2)
    assert.equal(retries.length,1)
    const [record]=retries
    assert.equal(record.tool,'send_relay_message')
    assert.equal(record.stored,stored)
    assert.equal(record.at,Date.parse(failedAttempt))
    const after=s.operations.filter(x=>x.at>record.at)
    const boundary=after.findIndex(x=>['send_relay_message','get_relay_message_status'].includes(x.name))
    assert.equal(after[0].at,record.at+2000)
    const checks=after.slice(0,boundary).map(x=>x.name)
    assert.ok(checks.includes('list_relay_agents')&&checks.includes('read_relay_conversation'))
    assert.equal(after[boundary].name,stored?'get_relay_message_status':'send_relay_message')
    if(stored)assert.equal(record.retryAt,undefined)
    else {
      assert.deepEqual(attempts[0].args,attempts[1].args)
      assert.equal(attempts[1].time,record.at+2000)
      assert.equal(record.retryAt,attempts[1].time)
    }
  }
})

test('offline direct 503: reopening different rounds uses only a matching failure if the ASK is absent',async t=>{
  const s=scenario(t,{direct:{5:'absent',18:'stored',30:'absent'},interrupt:['wait:5','wait:18','wait:30']})
  for(const n of [5,18,30]){
    await assert.rejects(s.run(n!==5,{prior:true}),/offline host interruption/)
    assert.equal(s.checkpoint().stage,'ASK_RESERVED')
    assert.equal(s.checkpoint().round,n)
    assert.deepEqual(s.counts(),[n===18?n:n-1,n-1,n-1,n-1])
  }
  const out=await s.run(true,{prior:true})
  assert.equal(out.rows[0].n,30)
  assert.deepEqual(s.priorReads,[5,30])
  assert.deepEqual(s.checkpoint().reissues.map(x=>x.round),[5,30])
  assert.equal(s.attempts.length,32)
  completed(s)
})

test('offline direct 503: missing, mismatched, stale and premature evidence cannot release an ASK',async t=>{
  const s=scenario(t,{direct:{1:'absent'},interrupt:['wait:1']})
  await assert.rejects(s.run(),/offline host interruption/)
  await assert.rejects(s.run(true),/Uncertain ASK/)
  await assert.rejects(s.run(true,{prior:()=>null}),/Uncertain ASK/)
  await assert.rejects(s.run(true,{prior:true,waitMode:'early'}),/No retry reservation/)
  const {since}=s.checkpoint()
  for(const patch of [{operation:'authenticate_agent'},{status:502},{code:'auth_unavailable'},
    {revision:999},{at:since+5000},{at:since-1},{retryAfterMs:1000},{key:'wrong'},
    {text:'different request'},{as:'wrong'},{to:'wrong'}]){
    await assert.rejects(s.run(true,{prior:f=>({...f,...patch})}),/Uncertain ASK|No retry reservation/)
  }
  assert.equal(s.attempts.length,1)
  assert.deepEqual(s.checkpoint().reissues,[])
  assert.deepEqual(s.counts(),[0,0,0,0])
  for(const waitMode of ['stale','stop']){
    const x=scenario(t,{direct:{1:'absent'}})
    await assert.rejects(x.run(false,{waitMode}),/No retry reservation|Run changed/)
    assert.equal(x.attempts.length,1)
    assert.deepEqual(x.counts(),[0,0,0,0])
  }
})

test('offline direct 503: a second failure or crash after reservation forbids any further replay',async t=>{
  for(const interrupt of [[],['reissued:6']]){
    const crash=interrupt.length>0
    const s=scenario(t,{direct:{6:'twice'},interrupt})
    await assert.rejects(s.run(),e=>crash?e.message==='offline host interruption':e.operation==='send_direct_message')
    const prior=s.checkpoint()
    assert.deepEqual(prior.reissues.map(x=>x.round),[6])
    await assert.rejects(s.run(true,{prior:true}),/Uncertain ASK|No retry reservation/)
    assert.equal(s.attempts.filter(a=>a.n===6).length,crash?1:2)
    assert.deepEqual(s.counts(),[5,5,5,5])
    assert.deepEqual(s.checkpoint().reissues,prior.reissues)
    assert.equal(s.checkpoint().revision,prior.revision)
  }
})

test('offline direct 503: two restarting hosts compete for a single same-key retry',async t=>{
  const s=scenario(t,{direct:{19:'absent'},interrupt:['wait:19']})
  await assert.rejects(s.run(),/offline host interruption/)
  const results=await s.race({prior:true})
  assert.deepEqual(results.map(x=>x.status).sort(),['fulfilled','rejected'])
  assert.match(results.find(x=>x.status==='rejected').reason.message,/No retry reservation/)
  assert.deepEqual(s.retryClaims.sort(),['REISSUED','SUPERSEDED'])
  assert.deepEqual(s.checkpoint().reissues.map(x=>x.round),[19])
  const attempts=s.attempts.filter(x=>x.n===19)
  assert.equal(attempts.length,2)
  assert.deepEqual(attempts[0].args,attempts[1].args)
  completed(s)
})
