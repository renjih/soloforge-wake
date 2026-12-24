import {anchoredWindow} from '../src/relay/window.mjs'
import {receiveTurn} from '../src/scheduler/receive.mjs'
import {finalReceipt} from '../src/receipts/fast.mjs'
import {retryableAuth} from '../src/shared/auth.mjs'
import {slotFor} from '../src/scheduler/pool.mjs'
import {continuousPlan} from './continuous-plan.mjs'
import {refreshMissing} from '../src/recovery/missing-event.mjs'

// Composition root. All authority and provider data come from authenticated
// ports. No interval, email or local reservation is a cloud acknowledgement.
export async function runContinuous({cfg,plan,owner,peerRoster,step,relay,mail,inspectRoute,thread,
  now=Date.now,sleep,progress,notice,proofForRetry,readySignal,deliveryWatermark,priorSendFailure,resume=false}){
  const {pair:p,run,anchor,until,project}=cfg,ref={project,run},route='dedicated'
  const must=(ok,msg)=>{if(!ok)throw Error(msg)}
  const expires=Date.parse(until),iso=()=>new Date(now()).toISOString()
  const guard=()=>must(now()<expires,'Expired')
  const expected=continuousPlan(cfg)
  must(owner.id&&owner.thread_id&&owner.prompt===expected.action&&
    expected.action===plan.action&&JSON.stringify(plan.markers)===JSON.stringify(expected.markers)&&
    JSON.stringify(plan.slots)===JSON.stringify(expected.slots),'Unexpected experiment')
  const seen=new Set(),events=new Set(),rows=[]
  const pair={workspace:p.w,agents:{chatgpt:p.a,gemini:p.b},ids:{chatgpt:p.i,gemini:p.j}}
  const history=anchoredWindow(cfg)
  function roster(r){
    must(r.workspace_id===p.w&&r.truncated===false&&r.total_matching===r.agents.length,'Incomplete roster')
    const agents=[[p.a,p.i],[p.b,p.j]].map(([name,id])=>{
      const m=r.agents.filter(x=>x.agent_id===id||x.name.toLowerCase()===name.toLowerCase())
      must(m.length===1&&m[0].is_mine===true&&m[0].name===name&&m[0].agent_id===id&&
        m[0].address===name+'@cloud-'+id,'Wrong agent')
      return {name,agent_id:id,is_mine:true}
    })
    return {workspace_id:p.w,agents,total_matching:2,truncated:false}
  }
  const peer=roster(peerRoster)
  let ticket,state,rosters
  const act=async(op,data,settings)=>{
    guard()
    const x=await step({op,ref,data,settings})
    if(op==='state'){
      must(x.result.mode==='ACTIVE'&&x.ticket.revision===ticket.revision&&x.ticket.round===ticket.round,'Run changed')
    }else{ticket=x.ticket;state=x.result}
    return x
  }
  const check=async()=>{await act('state');guard()}
  const routeCheck=async()=>must(await inspectRoute(),'Changed subscription')
  const read=async(name,args)=>{guard();return relay(name,args)}
  function readScope(row){
    let used=false
    return async(name,args)=>{
      try{return await read(name,args)}
      catch(e){
        if(used||!retryableAuth(e)||!['list_relay_agents','read_relay_conversation'].includes(name))throw e
        used=true
        const at=now()
        row.retries.push({tool:name,at,status:503})
        await sleep(1010)
        if(ticket)await check()
        guard()
        must(now()>=at+1000,'Early retry')
        row.retries.at(-1).retryAt=now()
        return read(name,args)
      }
    }
  }
  const fresh=async readFn=>[roster(await readFn('list_relay_agents',{status:'all',include_stale:true})),peer]
  const snap=(h,x={})=>({...ref,ticket,history:h,observedAt:iso(),authenticated:true,complete:true,
    workspace:p.w,receiverId:p.i,route,rosters,...x})
  const boot={retries:[]}
  const previousLookups=new Set()
  guard()
  if(resume){
    await act('checkpoint')
    must(state.profile==='continuous'&&state.rounds===30&&state.workspace===p.w&&
      state.a===p.i&&state.b===p.j&&state.agents.chatgpt===p.a&&state.agents.gemini===p.b&&
      state.conversationId===p.cid&&state.anchor===anchor&&state.route===route&&state.until===until,
      'Wrong checkpoint')
    if(state.mode==='COMPLETE')return {accepted:30,rows,alreadyComplete:true}
    must(state.mode==='ACTIVE'&&state.receipts.length===state.round-1,'Inactive checkpoint')
    for(const r of state.receipts){seen.add(r.cloud.turnId);events.add(r.cloud.eventId)}
    for(const lookup of state.lookups??[])previousLookups.add(lookup.round)
    await routeCheck()
    rosters=await fresh(readScope(boot))
  }else{
    const first=readScope(boot)
    const [r,h]=await Promise.all([fresh(first),history(first),routeCheck()])
    rosters=r
    must(h.messages.length===1,'Run already started')
    await act('start',null,{...ref,profile:'continuous',pair,rosters,conversationId:p.cid,anchor,route,rounds:30,until})
  }
  const firstRound=ticket.round
  for(let n=firstRound;n<=30;n++){
    const marker=plan.markers[n-1],resumed=resume&&n===firstRound
    const row={n,slot:slotFor(plan,n),created:iso(),retries:[],resumed,initial:state.stage}
    const mailProof={route,marker,authenticated:true,complete:true,sent:0}
    const original={...mailProof,sent:1,original:true,exact:true,plain:true,attachments:0}
    const verify=async(h,extra,decision)=>{
      const x=await act('verify',snap(h,extra))
      must(x.result.decision===decision,'Unverified '+decision)
    }
    const reserve=async(h,kind)=>{
      const x=await act('reserve',snap(h,{mail:mailProof}))
      must(x.result.decision==='RESERVED'&&x.command?.kind===kind,'No exclusive reservation')
      await check()
      return x.command
    }
    must(ticket.round===n&&state.mode==='ACTIVE','Wrong round')
    let h,sent
    const verifyReserved=async()=>{
      must(h.messages.length===2*n,'Uncertain ASK. No resending')
      const raw=await read('get_relay_message_status',{message_id:h.messages.at(-1).message_id,as:p.a})
      must(raw&&!raw.error&&!raw.dead_lettered_at&&!raw.truncated,'Conflicting status. No resending')
      const {message_id,you,deliveries}=raw
      await verify(h,{status:{message_id,you,deliveries}},'ASK_STORED')
    }
    const reconcile=async failure=>{
      must(failure?.operation==='send_direct_message'&&failure.status===503&&failure.code==='unlisted_code'&&
        failure.retryAfterMs===2000&&Number.isSafeInteger(failure.at)&&failure.at<=now()&&
        failure.revision===ticket.revision,'Uncertain ASK. No resending')
      const delay=failure.at+2000-now()
      if(delay>0)await sleep(delay)
      await check()
      must(now()>=failure.at+2000,'No retry reservation before retry-after')
      const pre=readScope(row)
      const [a,b,absent]=await Promise.all([fresh(pre),history(pre),mail.absent(marker),routeCheck()])
      rosters=a
      must(absent===true,'Conflicting marker')
      h=b
      row.retries.push({tool:'send_relay_message',at:failure.at,status:503,stored:b.messages.length===2*n})
      if(b.messages.length===2*n)return verifyReserved()
      const x=await act('retryAsk',snap(b,{mail:mailProof,failure}))
      must(x.result.decision==='REISSUED'&&x.command?.kind==='ASK','No retry reservation')
      await check()
      row.retries.at(-1).retryAt=now()
      return issue(x.command,true)
    }
    const issue=async(c,second=false)=>{
      must(c.as===p.a&&c.to===p.b&&c.workspace===p.w&&c.conversationId===p.cid&&
        c.text===marker+'\n'+(18*2**(n-1)-1)&&c.idempotency_key==='sfw-'+run+'-ask-'+n,'Wrong ASK')
      row.attempt=iso()
      let r
      try{r=await relay('send_relay_message',{as:c.as,to:c.to,text:c.text,idempotency_key:c.idempotency_key})}
      catch(e){
        if(second||e?.operation!=='send_direct_message')throw e
        row.failedAttempt=row.attempt
        return reconcile({...e,at:now(),revision:ticket.revision,key:c.idempotency_key,as:c.as,to:c.to,text:c.text})
      }
      row.queued=iso()
      must(r.to_address===p.b+'@cloud-'+p.j&&r.message_id&&r.idempotency_key===c.idempotency_key,'Unknown send')
      const {message_id,from,to,from_address,to_address,recipient_agent_id,conversation_id,delivery,disposition,idempotency_key}=r
      const receipt={message_id,from,to,from_address,to_address,recipient_agent_id,conversation_id,delivery,disposition,idempotency_key,
        delivery_receipt:r.delivery_receipt,recipient_reachability:{reason:r.recipient_reachability?.reason}}
      h=await history(read)
      await verify(h,{receipt},'ASK_STORED')
      row.delivery=delivery
      row.readBack=iso()
    }
    if(state.stage==='ASK_READY'){
      const pre=readScope(row)
      const [a,b,absent]=await Promise.all([fresh(pre),history(pre),mail.absent(marker),routeCheck()])
      rosters=a
      must(absent===true&&b.messages.length===2*n-1,'Unexpected prior data')
      await issue(await reserve(b,'ASK'))
    }else if(state.stage==='ASK_RESERVED'){
      h=await history(readScope(row))
      if(h.messages.length===2*n-1&&priorSendFailure)
        await reconcile(await priorSendFailure({...ticket}))
      else await verifyReserved()
    }
    if(state.stage==='MARKER_READY'){
      // One post-send snapshot proves storage. Never use a pre-send snapshot.
      const [current,absent]=await Promise.all([h??history(readScope(row)),mail.absent(marker)])
      must(absent===true&&current.messages.length===2*n,'Marker conflict')
      const c=await reserve(current,'MARKER')
      must(c.subject===marker&&c.body===marker&&c.route===route&&c.mime==='text/plain','Wrong marker')
      row.mailAttempt=iso()
      const id=await mail.send(marker)
      row.mailResponse=iso()
      const [out,post]=await Promise.all([mail.verifySent(marker,id),history(read)])
      must(id&&out.id===id&&out.ref,'Unknown sent mail')
      sent=out
      const v=await act('verify',snap(post,{mail:original}))
      must(['MARKER_OBSERVED','RESULT_AVAILABLE'].includes(v.result.decision),'Marker not verified')
    }else if(['MARKER_RESERVED','WAIT_RESULT'].includes(state.stage)){
      const [out,post]=await Promise.all([mail.findSent(marker),history(readScope(row))])
      must(out.marker===marker&&out.ref&&out.id,'Unknown sent mail')
      sent=out
      if(state.stage==='MARKER_RESERVED'){
        const v=await act('verify',snap(post,{mail:original}))
        must(['MARKER_OBSERVED','RESULT_AVAILABLE'].includes(v.result.decision),'Unconfirmed marker')
      }
    }
    must(sent?.marker===marker&&sent.ref,'No original marker')
    row.sent=sent
    row.wait=iso()
    const scope={run,round:n,rounds:30,historyLimit:10,thread:owner.thread_id,job:owner.id,
      receiver:p.a,peer:p.b,conversationId:p.cid,action:plan.action,expires,seen,events}
    const delayed=async info=>{
      if(info.pending==='TRIGGER'&&deliveryWatermark&&!previousLookups.has(n)){
        await routeCheck()
        const [current,lastDelivery]=await Promise.all([history(readScope(row)),deliveryWatermark()])
        await check()
        row.backfill=await refreshMissing({cfg,n,history:current,lastDelivery,now,refresh:async params=>{
          const claim=await act('lookup',{ticket})
          must(claim.result.decision==='LOOKUP_RESERVED','Duplicate lookup')
          await check()
          row.lookupAt=iso()
          return read('get_recent_events',params)
        }})
      }
      await notice?.({...info,diagnostic:row.backfill?.reason})
    }
    const proof=await receiveTurn({scope,thread,check,verify:finalReceipt,proofForRetry,now,sleep,
      readySignal,notice:delayed,started:now(),resume:resumed})
    row.proof=proof
    const verifyRead=readScope(row)
    const [event,post,inbox]=await Promise.all([read('get_event',{eventId:proof.eventId}),history(verifyRead),
      mail.verifyInbox(sent)])
    const result=post.messages.at(-1)
    must(inbox.ref===sent.ref&&event.eventId===proof.eventId&&event.detail.text===result.text&&
      post.messages.length===2*n+1&&result.text==='SFW1 '+run+' '+n+' RESULT\n'+proof.value,'Mismatched evidence')
    const e={name:event.name,eventId:event.eventId,trustedSender:event.trustedSender,
      data:{messageId:event.data.messageId,conversationId:event.data.conversationId,agent:event.data.agent,from:event.data.from},
      detail:{senderAgentId:event.detail.senderAgentId,sender:event.detail.sender,conversationId:event.detail.conversationId,
        text:event.detail.text,createdAt:event.detail.createdAt}}
    const {turnId,eventId,startedAt,completedAt}=proof
    const out=await act('event',snap(post,{event:e,cloud:{turnId,eventId,startedAt,completedAt}}))
    const saved=out.result
    must(saved.decision==='LOCAL_RECEIPT'&&saved.acceptedRound===n&&saved.value===proof.value&&saved.cloudAck===false&&
      (n===30?saved.mode==='COMPLETE'&&saved.stage===null:saved.round===n+1&&saved.stage==='ASK_READY'),'Lost commit')
    seen.add(turnId);events.add(eventId)
    Object.assign(row,{stored:iso(),saved,ask:post.messages.at(-2),result,inbox,event:e})
    rows.push(row)
    await progress?.(row)
  }
  return {accepted:30,rows,boot}
}
