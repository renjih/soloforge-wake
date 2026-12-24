// Offline corroboration for the named 10-round experiment. Retain queue status
// separately from actual work. Never substitute the next ASK for acceptance.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {verifyAccept} from './relay-accept.mjs'
import {checkQueue} from './relay-history.mjs'
import {millis,stats} from './trace.mjs'
const requireValue=v=>{if(!v)throw Error('Isolated chain mismatch')}
export function verifyIsolated(d){
  requireValue(d.rounds===10&&d.parallelVerification===undefined)
  return verifyChain(d)
}
export function verifyLatency(d){
  requireValue(d.rounds===4&&d.parallelVerification===true)
  const result=verifyChain(d)
  // Archived message-status snapshots can be queued even after execution.
  requireValue(d.providerStatus.length===4&&d.providerStatus.every((s,i)=>{
    const q=s.deliveries[0]
    return s.round===i+1&&s.confirmation==='available'&&s.evidence.model_read==='unverified'&&
      s.evidence.semantic_response==='unverified'&&s.deliveries.length===1&&q.state==='queued'&&
      q.status==='queued'&&Math.abs(millis(q.created_at)-millis(result.timeline[i].ask))<=1000&&
      ['delivered_at','accepted_at','acked_at','replied_at','read_at'].every(k=>q[k]===null)
  }))
  return timedChain(d,result,'OFFLINE_LATENCY_REPLAY')
}
export function verifyLanes(d){
  requireValue(d.rounds===10&&d.parallelVerification===true&&d.named===true&&
    d.observation?.manualInterventions===0&&d.observation?.scheduledRecoveries===0&&
    d.observation?.oneSeed===true&&d.observation?.routeUnchanged===true&&
    d.observation?.matchedFilters===8&&d.observation?.matchedPlans===8&&
    d.observation?.mails===10&&d.observation?.readErrors===0)
  const result=verifyChain(d)
  const seen=new Map(),reuses=[]
  for(const [i,r] of d.rows.entries()){
    requireValue(r.slot===(i%8)+1&&r.geminiCalls.length===3&&
      r.geminiCalls.filter(([key])=>key==='list_relay_agents').length===1&&
      r.geminiCalls.filter(([key])=>key==='read_relay_conversation').length===1)
    const s=result.timeline[i],prev=seen.get(r.slot)
    if(prev)reuses.push({slot:r.slot,first:prev.n,second:s.n,
      mailGap:(millis(s.mail)-millis(prev.mail))/1000,
      callGap:(millis(s.firstGemini)-millis(prev.firstGemini))/1000,
      mailToFirstCall:s.mailToFirstCall,mailToResult:s.mailToResult})
    seen.set(r.slot,s)
  }
  requireValue(seen.size===8&&reuses.length===2)
  return {...timedChain(d,result,'OFFLINE_LANE_REPLAY'),reuses,
    fresh:stats(result.timeline.slice(0,8).map(x=>x.mailToResult)),
    reused:stats(reuses.map(x=>x.mailToResult)),automatic503RecoveryVerified:false}
}
function timedChain(d,result,mode){
  const timing=d.rows.map((r,i)=>{
    requireValue(r.actualWebhook===null&&r.modelStart===null&&r.modelEnd===null)
    const v=result.timeline[i],w=r.windows
    const names=['use_relay_identity','get_event','read_relay_conversation','list_relay_agents']
    requireValue(w.length===4&&w.every(([k,a,b],j)=>k===names[j]&&millis(a)<=millis(b)&&
      millis(a)>=millis(v.work)&&millis(b)<=millis(v.ack)+999&&(!j||millis(a)>=millis(r.bindReturn))))
    requireValue(r.bindReturn===w[0][2]&&r.getCall===w[1][1]&&r.getReturn===w[1][2])
    const reads=w.slice(1).map(([,a,b])=>[millis(a),millis(b)])
    const peak=Math.max(...reads.map(([s])=>reads.filter(([a,b])=>a<=s&&b>s).length))
    const ready=Math.max(...reads.map(([,b])=>b))
    const next=result.timeline[i+1]?.ask
    requireValue(!next||millis(next)+999>=ready)
    return {n:i+1,peak,readsReturned:new Date(ready).toISOString(),
      resultToReads:(ready-millis(v.result))/1000,readsToFinal:(millis(v.ack)-ready)/1000,
      resultToNext:next?(millis(next)-millis(v.result))/1000:null}
  })
  return {...result,mode,timing,
    readsReturned:stats(timing.map(t=>t.resultToReads)),readsToFinal:stats(timing.map(t=>t.readsToFinal))}
}
function verifyChain(d){
  const {agents:a,history:h,rows,resultReceipts,turns}=d
  requireValue(d.named===true&&d.strictQueue===true&&rows.length===d.rounds&&
    resultReceipts.length===d.rounds&&h.messages.length===2*d.rounds&&d.receiverId!==d.peerId&&
    [d.receiverId,d.peerId].every(x=>typeof x==='string'&&/^[1-9]\d*$/.test(x)))
  const accepted=verifyAccept(d)
  const timeline=rows.map((r,i)=>{
    const n=i+1,t=turns[i],v=accepted[i]
    const [ask,result]=h.messages.slice(i*2,i*2+2)
    const response=resultReceipts[i]
    checkQueue(response,{from:a.gemini,to:a.chatgpt,peerId:d.receiverId,conversationId:h.conversation_id})
    requireValue(response.message_id===result.message_id&&r.n===n&&r.originalMatched===true)
    const g=r.geminiCalls
    requireValue(g.length>=2&&g.length<=4&&g.every(([k])=>
      ['list_relay_agents','read_relay_conversation','send_relay_message'].includes(k))&&
      g.filter(([k])=>k==='send_relay_message').length===1&&g.at(-1)[0]==='send_relay_message'&&
      g.some(([k])=>k==='read_relay_conversation')&&g.at(-1)[1]===r.sendAttempt)
    const ops=t.items.filter(c=>c.type==='mcpToolCall')
    const roster=ops.find(c=>c.tool.endsWith('.list_relay_agents')).arguments
    requireValue(roster.status==='all'&&roster.include_stale===true&&
      ops.filter(c=>c.tool.endsWith('.read_relay_conversation')).every(c=>
      c.arguments.limit===30&&c.arguments.agent===a.gemini))
    if(n!==d.rounds){
      const query=ops[4].arguments.query
      requireValue(query==='in:sent to:'+d.inbox+' subject:"SFW1 '+d.run+' '+(n+1)+' ASK"')
      const sent=millis(rows[i+1].mailSent)
      requireValue(sent>=millis(r.getReturn)&&sent<=t.completedAt*1000+999)
    }
    const ts=[ask.created_at,r.mailSent,r.mailInbox,...g.map(x=>x[1]),result.created_at,
      v.taskStart,r.bindReturn,r.getCall,r.getReturn,v.finalAnswerTurnEnd].map(millis)
    requireValue(ts.every((x,j)=>x<millis(d.until)&&(!j||x>=ts[j-1])))
    const delta=(x,y)=>(millis(y)-millis(x))/1000
    return {n,value:v.value,ask:ask.created_at,mail:r.mailInbox,firstGemini:g[0][1],result:result.created_at,
      work:v.taskStart,get:r.getReturn,ack:v.finalAnswerTurnEnd,tools:v.toolCalls+g.length,
      askToMail:delta(ask.created_at,r.mailSent),mailTransit:delta(r.mailSent,r.mailInbox),
      mailToFirstCall:delta(r.mailInbox,g[0][1]),mailToResult:delta(r.mailInbox,result.created_at),
      askToResult:delta(ask.created_at,result.created_at),resultToWork:delta(result.created_at,v.taskStart),
      resultToEventRead:delta(result.created_at,r.getReturn),workToAck:delta(v.taskStart,v.finalAnswerTurnEnd),
      resultToAck:delta(result.created_at,v.finalAnswerTurnEnd),elapsed:delta(ask.created_at,v.finalAnswerTurnEnd)}
  })
  const fields=['askToMail','mailTransit','mailToFirstCall','mailToResult','askToResult','resultToWork',
    'resultToEventRead','workToAck','resultToAck','elapsed']
  return {mode:'OFFLINE_NAMED_REPLAY',timeline,rounds:timeline.length,
    firstAskToLastAck:(millis(timeline.at(-1).ack)-millis(timeline[0].ask))/1000,
    aggregate:Object.fromEntries(fields.map(k=>[k,stats(timeline.map(r=>r[k]))])),
    readWithin60:timeline.filter(x=>x.resultToEventRead<=60).length,
    ackWithin60:timeline.filter(x=>x.resultToAck<=60).length,
    calls:timeline.reduce((s,x)=>s+x.tools,0),emails:rows.length,
    modelTime:null,communicationOnly:null,liveRunVerified:false}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(verifyIsolated(JSON.parse(readFileSync(new URL('../evidence/relay-isolated.json',import.meta.url),'utf8'))),null,2))}
  catch{console.error('Missing or inconsistent isolated evidence.');process.exitCode=1}
}
