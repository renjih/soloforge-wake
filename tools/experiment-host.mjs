// Host interface for the bounded test. Inputs are supplied by authenticated
// connectors, never by an email. Local SQLite is behind the step() IPC port.
// Passing a write port is an explicit installation choice.
export function experiment({cfg,plan,owner,peerRoster,step,relay,mail,inspectRoute,thread,
  awaitReceipt,finalReceipt,retryableAuth,clock=Date.now,sleep,progress}){
  const {pair:p,job,anchor}=cfg
  const {run,until}=job
  const ref={run,project:'WakeFast'}
  const untilMs=Date.parse(until)
  const route='dedicated'
  const pair={workspace:p.w,agents:{chatgpt:p.a,gemini:p.b},ids:{chatgpt:p.i,gemini:p.j}}
  const log=[],seen=new Set(),seenEvents=new Set()
  const utc=()=>new Date(clock()).toISOString()
  const must=(ok,msg)=>{if(!ok)throw Error(msg)}
  let ticket,row,baseline,tries=0
  const validate=()=>must(clock()<untilMs,'Expired')
  function compactRoster(r){
    must(r.workspace_id===p.w&&!r.truncated&&r.total_matching===r.agents.length,'Roster incomplete')
    const agents=[[p.a,p.i],[p.b,p.j]].map(([name,id])=>{
      const m=r.agents.filter(a=>a.agent_id===id||a.name.toLowerCase()===name.toLowerCase())
      must(m.length===1&&m[0].name===name&&m[0].agent_id===id&&m[0].is_mine===true&&m[0].address===name+'@cloud-'+id,'Wrong owner')
      return {name,agent_id:id,is_mine:true}
    })
    return {workspace_id:p.w,total_matching:agents.length,agents,truncated:false}
  }
  async function read(tool,args,retry=false){
    validate()
    try{return await relay(tool,args)}catch(err){
      if(!retry||tries||!retryableAuth(err)||!['read_relay_conversation','list_relay_agents'].includes(tool))throw err
      tries++
      const start=clock()
      row.failures.push({tool,at:utc(),status:503})
      await sleep(1010)
      validate()
      must(clock()>=start+1000,'Retry too early')
      await check(row.round)
      return relay(tool,args)
    }
  }
  const roster=async()=>compactRoster(await read('list_relay_agents',{status:'all',include_stale:true},!!row))
  async function history(retry=false){
    const h=await read('read_relay_conversation',{agent:p.b,as:p.a,limit:30},retry)
    const i=h.messages.findIndex(m=>m.message_id===anchor)
    must(i>=0&&h.conversation_id===p.cid&&h.you===p.a&&!h.other_conversation_id&&!h.truncated&&
      !h.messages.slice(0,i+1).some(m=>m.text.includes(run)),'Missing anchor')
    const messages=h.messages.slice(i+1).map(m=>{
      const ask=m.sender===p.a
      must(m.mine===ask&&(ask||m.sender===p.b)&&!m.thread_id&&m.text.startsWith('SFW1 '+run+' '),'Foreign data')
      return {message_id:m.message_id,text:m.text,created_at:m.created_at,mine:m.mine,sender:m.sender,
        fromId:ask?p.i:p.j,toId:ask?p.j:p.i}
    })
    return {conversation_id:h.conversation_id,you:h.you,messages:[{message_id:anchor,text:'[anchor]'},...messages]}
  }
  const action=async(op,data,settings)=>{
    validate()
    const out=await step({op,ref,data,settings})
    if(op!=='state')ticket=out.ticket
    return out
  }
  const active=async n=>{
    const state=await action('state')
    must(state.result.mode==='ACTIVE'&&state.ticket.round===n&&state.ticket.revision===ticket.revision,'Run paused, stopped or changed')
  }
  async function check(n){validate();await active(n)}
  async function init(){
    validate()
    must(plan.slots.length===10&&job.rounds===10&&typeof owner.thread_id==='string','Scope')
    must(await inspectRoute(),'Route not ready')
    const [a,h]=await Promise.all([roster(),history()])
    must(h.messages.length===1,'Preexisting messages')
    baseline=[a,compactRoster(peerRoster)]
    const s=await action('start',null,{...ref,pair,rosters:baseline,conversationId:p.cid,anchor,route,rounds:10,until})
    must(s.result.stage==='ASK_READY','Initial state')
  }
  const snapshot=(h,extra={})=>({...ref,ticket,history:h,observedAt:utc(),authenticated:true,complete:true,
    workspace:p.w,receiverId:p.i,route,rosters:baseline,...extra})
  async function dispatch(n,kind){
    const marker=plan.slots[n-1].marker
    if(kind==='ASK'){
      tries=0
      row={round:n,started:utc(),failures:[]}
      log.push(row)
      must(await inspectRoute(),'Changed route')
      const [a,h]=await Promise.all([roster(),history(true)])
      baseline=[a,baseline[1]]
      must(h.messages.length===2*n-1,'Unexpected ASK history')
      row.before=h
    }
    const h=kind==='ASK'?row.before:await history()
    const mailStatus=await mail.absent(marker)
    must(mailStatus===true,'Pre-existing marker')
    const mailProof={route,marker,authenticated:true,complete:true,sent:0}
    const res=await action('reserve',snapshot(h,{mail:mailProof})),c=res.command
    must(res.result.decision==='RESERVED'&&c?.kind===kind,'Reservation denied')
    await check(n)
    if(kind==='ASK'){
      must(c.as===p.a&&c.to===p.b&&c.workspace===p.w&&c.conversationId===p.cid&&
        c.text===marker+'\n'+(18*2**(n-1)-1)&&c.idempotency_key==='sfw-'+run+'-ask-'+n,'Unexpected ASK')
      row.askAttempt=utc()
      const r=await relay('send_relay_message',{as:p.a,to:p.b,text:c.text,idempotency_key:c.idempotency_key})
      row.askResponse=utc()
      must(r.from===p.a&&r.to===p.b&&r.to_address===p.b+'@cloud-'+p.j&&r.conversation_id===p.cid&&
        r.idempotency_key===c.idempotency_key&&r.message_id,'Unverified queue receipt')
      const {message_id,from,to,from_address,to_address,recipient_agent_id,conversation_id,delivery,disposition,idempotency_key}=r
      const receipt={message_id,from,to,from_address,to_address,recipient_agent_id,conversation_id,delivery,disposition,idempotency_key,
        delivery_receipt:r.delivery_receipt,recipient_reachability:{reason:r.recipient_reachability?.reason}}
      const actual=await history()
      const saved=await action('verify',snapshot(actual,{receipt}))
      must(saved.result.decision==='ASK_STORED','ASK readback')
      row.ask=actual.messages.at(-1);row.delivery=delivery;row.askVerified=utc()
      delete row.before
    }else{
      must(c.route===route&&c.subject===marker&&c.body===marker&&c.mime==='text/plain','Unexpected marker')
      row.mailAttempt=utc()
      const mailId=await mail.send(marker)
      row.mailResponse=utc()
      const sent=await mail.verifySent(marker,mailId)
      must(sent.id===mailId&&sent.ref,'Unknown mail')
      row.mail=sent
      // Use a fresh history after the write. A returned result is handled by
      // the event path and cannot cause a second write.
      const post=await history()
      const saved=await action('verify',snapshot(post,{mail:{...mailProof,sent:1,original:true,exact:true,plain:true,attachments:0}}))
      must(['MARKER_OBSERVED','RESULT_AVAILABLE'].includes(saved.result.decision),'Marker readback')
      row.mailVerified=utc()
    }
  }
  async function awaitFinal(n){
    const scope={run,round:n,thread:owner.thread_id,job:owner.id,receiver:p.a,peer:p.b,
      conversationId:p.cid,action:plan.action,seen,seenEvents}
    const proof=await awaitReceipt({readTurns:thread,scope,verify:finalReceipt,check:()=>check(n),now:clock,sleep})
    row.proof=proof
    return proof
  }
  async function record(n,proof){
    const [event,h,inbox]=await Promise.all([read('get_event',{eventId:proof.eventId}),history(),mail.verifyInbox(row.mail)])
    const m=h.messages.at(-1)
    must(inbox.ref===row.mail.ref&&event.eventId===proof.eventId&&h.messages.length===2*n+1&&
      m.text==='SFW1 '+run+' '+n+' RESULT\n'+proof.value&&Date.parse(m.created_at)<=proof.startedAt*1000&&
      proof.completedAt*1000<=clock()+1000,'Invalid result')
    const e={name:event.name,eventId:event.eventId,trustedSender:event.trustedSender,
      data:{messageId:event.data.messageId,conversationId:event.data.conversationId,agent:event.data.agent,from:event.data.from},
      detail:{senderAgentId:event.detail.senderAgentId,sender:event.detail.sender,conversationId:event.detail.conversationId,
        text:event.detail.text,createdAt:event.detail.createdAt}}
    must(e.detail.text===m.text,'Event text mismatch')
    row.event=e;row.result=m;row.inbox=inbox
    const x=await action('event',snapshot(h,{event:e}))
    row.stored=utc()
    row.committed=x.result
    return x.result
  }
  // Read-only provider reconciliation after a rejected terminal turn. No
  // dispatch, no synthetic event, no replay of an earlier external operation.
  async function reconcileFinal({sent,failedTicket}){
    validate()
    const n=job.rounds
    must(n===10&&sent?.marker===plan.slots[n-1].marker&&sent.id&&sent.ref&&
      await inspectRoute(),'Wrong recovery scope')
    const state=await action('state')
    must(state.result.mode==='ACTIVE'&&state.result.stage==='WAIT_RESULT'&&state.ticket.round===n&&
      ['project','run','round','revision'].every(k=>failedTicket?.[k]===state.ticket[k]),'Closed checkpoint')
    ticket=state.ticket
    baseline=[await roster(),compactRoster(peerRoster)]
    const response=await thread()
    const turns=response.turns.filter(t=>t.items?.some(x=>x.type==='agentMessage'&&x.phase==='final_answer'&&
      x.text?.trim().startsWith('SFW ACCEPT '+run+' '+n+' ')))
    must(response.thread===owner.thread_id&&turns.length===1&&turns[0].id===response.turns[0].id,'No unique terminal turn')
    const proof=finalReceipt(turns[0],{run,round:n,thread:owner.thread_id,actualThread:response.thread,
      job:owner.id,receiver:p.a,peer:p.b,conversationId:p.cid,action:plan.action})
    const mailRead=await mail.verifySent(sent.marker,sent.id)
    must(mailRead.ref===sent.ref,'Wrong sent original')
    row={round:n,mail:mailRead,proof:{...proof,observedAt:clock(),reads:1},failures:[],reconciled:true}
    log.push(row)
    await check(n)
    return record(n,proof)
  }
  return {init,check,dispatch,awaitFinal,record,reconcileFinal,log,progress:n=>progress(n,log)}
}
