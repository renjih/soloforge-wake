import {finalReceipt} from '../src/receipts/fast.mjs'
import {continuousProof} from './continuous-proof.mjs'

// Offline projection of private, independently acquired provider records.
// Never log incoming objects, observer links or parser errors. Reject any
// history with extra tool calls rather than selecting a successful excerpt.
function traceFunctions(cfg,trace){
  const pairCalls=(agent,n,rec,askId,resultId)=>{
  const p=cfg.pair,run=cfg.run,isA=agent==="chatgpt",source=trace[agent];if(!source)throw Error("no trace")
  let mid=isA?source.findIndex(x=>x.kind==="tool_call"&&x.tool_name==='get_event'&&x.content.includes(rec.cloud.eventId)&&Date.parse(x.timestamp)>=rec.cloud.startedAt*1000&&Date.parse(x.timestamp)<(rec.cloud.completedAt+1)*1000):source.findIndex(x=>x.kind==='tool_call'&&x.tool_name==='send_relay_message'&&x.content.includes(run+' '+n+' RESULT'))
  if(mid<0)throw Error("missing call "+n+agent)
  let index=mid
  if(isA){while(index>=0&&source[index].tool_name!=='use_relay_identity')index--;if(index>0&&source[index].kind==='tool_result')index--}
  else {index--;while(index>=0&&source[index].tool_name!=='send_relay_message')index--;index++}
  let rows=source.slice(index,isA?undefined:mid+2)
  if(isA){let end=rows.findIndex(x=>Date.parse(x.timestamp)>=(rec.cloud.completedAt+1)*1000);if(end>=0)rows=rows.slice(0,end)}
  const points=[]
  let open=new Map()
  for(let x of rows){
   if(x.kind==='tool_call'){
    if(open.has(x.tool_name))throw Error("duplicate open")
    let a=[x.tool_name,x.timestamp];points.push(a);open.set(x.tool_name,a)
   }else{
    let a=open.get(x.tool_name);if(!a)throw Error("missing call "+x.tool_name);a.push(x.timestamp,x.tool_status);open.delete(x.tool_name)
   }
  }
  if(open.size)throw Error("missing reply")
  if(!isA){
   const a=source[mid];let args=JSON.parse(a.content.slice(a.content.indexOf('{'))),receipt=JSON.parse(source[mid+1].content.split('\n\n')[1]).structuredContent
   if(args.to!==p.a||args.as&&args.as!==p.b||args.text!=='SFW1 '+run+' '+n+' RESULT\n'+rec.value||receipt.message_id!==resultId||receipt.conversation_id!==p.cid||receipt.from!==p.b||receipt.to!==p.a||!rows.some(x=>x.tool_name==='read_relay_conversation'&&x.kind==='tool_result'&&x.content.includes(askId)))throw Error('unbound B '+n)
  }
  return points
  }
  // Shared sessions sometimes truncate the outer payload. Require a fully
  // parseable structuredContent object before using a single event field.
  const validateEvent=(n,rec,resultId)=>{
  let p=cfg.pair,run=cfg.run,raw=trace.chatgpt.filter(x=>x.timestamp>=new Date(rec.cloud.startedAt*1000).toISOString()&&x.timestamp<new Date((rec.cloud.completedAt+1)*1000).toISOString()&&x.tool_name==='get_event'&&x.kind==='tool_result'&&x.tool_status==='ok')
  if(raw.length!==1)throw Error('no receipt trace '+n)
  let content=raw[0].content.split('\n\n')[1],s
  for(let i=content.indexOf('}');i>=0;i=content.indexOf('}',i+1)){try{s=JSON.parse(content.slice(0,i+1)+'}').structuredContent;if(s?.trustedSender!=null)break}catch{}}
  if(!s||s.eventId!==rec.cloud.eventId||s.name!=='relay.message'||s.data.messageId!==resultId||s.data.agent!==p.a||s.data.from!==p.b||s.detail.senderAgentId!==p.j||s.detail.conversationId!==p.cid||s.detail.text!=='SFW1 '+run+' '+n+' RESULT\n'+rec.value||!s.trustedSender)throw Error("wrong event "+n)
  return s.data.messageId}
  return {pairCalls,validateEvent}
}

function project({cfg,trace,truth,log,checks,owner:o,plan,monitorReadback}){
  const {pairCalls,validateEvent}=traceFunctions(cfg,trace),p=cfg.pair
  if(!log||!checks||truth.receipts.length!==log.length||log.length!==checks.length)throw Error("incomplete provenance")
  let aliases=new Map(),seq=0
  const alias=(id,kind)=>{if(typeof id!=='string'||!id)throw Error('missing '+kind);if(!aliases.has(id))aliases.set(id,kind+(++seq));return aliases.get(id)}
  const iso=t=>new Date(t).toISOString()
  const rows=log.map((r,i)=>{
   const n=i+1,rec=truth.receipts[i],t=checks[i],z=r.proof
   if(r.n!==n||z.turnId!==t.id||rec.round!==n||rec.source!=="EVENT"||rec.at!==r.saved.changed||r.saved.acceptedRound!==n||r.saved.value!==rec.value||rec.cloud.startedAt!==t.startedAt||rec.cloud.completedAt!==t.completedAt||truth.ids[2*i]!==r.ask.message_id||truth.ids[2*i+1]!==r.result.message_id||z.eventId!==r.event.eventId)throw Error("ledger "+n)
   let q=finalReceipt(t,{thread:o.thread_id,actualThread:o.thread_id,receiver:p.a,peer:p.b,job:o.id,round:n,run:cfg.run,rounds:30,historyLimit:10,action:o.prompt,conversationId:p.cid})
   const pair=src=>pairCalls(src,n,rec,r.ask.message_id,r.result.message_id)
   const worker=pair("chatgpt"),gemini=pair("mcp")
   const historyRole=(m,a)=>m.mine===a&&m.fromId===(a?p.i:p.j)&&m.toId===(a?p.j:p.i)&&m.sender===(a?p.a:p.b)
   const reissued=truth.reissues.some(x=>x.round===n),lookup=truth.lookups.find(x=>x.round===n)
   if(!!lookup!==!!r.lookupAt||r.ask.text!=='SFW1 '+cfg.run+' '+n+' ASK\n'+(18*2**i-1)||r.result.text!=='SFW1 '+cfg.run+' '+n+' RESULT\n'+rec.value||r.event.detail.text!==r.result.text)throw Error("pair "+n)
   return {n,slot:r.slot,askValue:Number(r.ask.text.split('\n')[1]),value:Number(r.result.text.split('\n')[1]),finalValue:q.value,committedValue:rec.value,
   trigger:r.event.name,bound:historyRole(r.ask,true)&&historyRole(r.result,false)&&r.event.detail.senderAgentId===p.j&&r.event.data.agent===p.a,
   trusted:r.event.trustedSender,cloudReadOnly:q.calls.length===worker.length&&q.calls.every(x=>worker.some(y=>y[0]===x.tool)),
   mailVerified:r.inbox.marker===r.sent.marker&&r.sent.marker===plan.markers[i],engineer:r.resumed,path:lookup?'backfill':r.resumed?'restart':r.retries.length||gemini.length>3||worker.length>4?'automatic-retry':'normal',
   askId:alias(r.ask.message_id,'a'),resultId:alias(r.result.message_id,'b'),sentResult:alias(validateEvent(n,rec,truth.ids[2*i+1]),'b'),
   eventMessage:alias(r.event.data.messageId,'b'),original:alias(r.sent.ref,'m'),inboxOriginal:alias(r.inbox.ref,'m'),
   turn:alias(t.id,'t'),savedTurn:alias(rec.cloud.turnId,'t'),event:alias(r.event.eventId,'e'),turnEvent:alias(q.eventId,'e'),savedEvent:alias(rec.cloud.eventId,'e'),
   created:r.created,attempt:r.attempt,ask:r.ask.created_at,readBack:r.readBack,mailAttempt:r.mailAttempt,sent:r.sent.at,inbox:r.inbox.at,result:r.result.created_at,
   started:iso(t.startedAt*1000),ack:iso(t.completedAt*1000),observed:iso(z.observed),committed:iso(rec.at),stored:r.stored,lookup:r.lookupAt??null,reissued,revision:r.saved.revision,delivery:r.delivery,
   retries:r.retries.map(x=>({tool:x.tool,failed:iso(x.at),retry:x.retryAt?iso(x.retryAt):null,status:x.status})),polls:z.polls.map(iso),compactions:z.compactions,worker,gemini}
  })
  return {schema:'wake-continuous-1',route:'relay-gmail-event',target:30,committed:truth.receipts.length,monitors:10,monitorReadback,onlineHost:true,rows}
}

// Retain numeric totals from a separate cold read of all pages and both
// mailboxes. Keep incident narratives and unredacted input outside the ZIP.
export function exportContinuous(input){
  try{
    const data=project(input)
    const {messages,unique,gmail,workerTurns,pageReads,identity,reviewedAt}=input.crossCheck
    if(!Number.isInteger(pageReads)||pageReads<1||!Array.isArray(gmail)||!Number.isFinite(Date.parse(reviewedAt)))throw Error()
    data.crossCheck={messages,unique,gmail:[...gmail],workerTurns,pageReads,identity,reviewedAt}
    continuousProof(data)
    // Reject arbitrary strings even if type-compatible, e.g. provider links
    // in a timing field, an unknown delivery status or injected tool names.
    const words=new Set(['wake-continuous-1','relay-gmail-event','relay.message','restart','normal',
      'backfill','automatic-retry','queued','queued_offline','queued_unconfirmed','ok','error',
      'use_relay_identity','get_event','list_relay_agents','read_relay_conversation','send_relay_message'])
    JSON.stringify(data,(_,x)=>{
      if(typeof x==='string'&&!words.has(x)&&!/^[abmet]\d{1,3}$/.test(x)&&
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(x))throw Error()
      return x
    })
    return data
  }catch{throw Error('Incomplete or unsafe evidence. Keep raw records private.')}
}
