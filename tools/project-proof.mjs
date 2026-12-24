// Private, scoped evidence from the authenticated providers only. No network.
import {checkProject} from './check-project.mjs'
import {checkCalls} from './relay-accept.mjs'
import {millis,stats} from './trace.mjs'
const check=x=>{if(!x)throw Error('Inconsistent pilot evidence')}
const key=x=>typeof x==='string'&&x.trim()!==''&&x.trim()===x
export function projectProof({project,agents,until,now,messages,complete,inbox,peerId,conversationId,
  automationId,threadId,boundThreadId,turns,events,named=false,parallelVerification=false}){
  check(typeof named==='boolean'&&typeof parallelVerification==='boolean'&&(!parallelVerification||named))
  check([peerId,conversationId,automationId,threadId].every(key)&&threadId===boundThreadId&&
    /^[A-Za-z0-9_-]+$/.test(automationId)&&turns.length>0&&turns.length<=3&&
    turns.length===events.length&&turns.length===inbox.length&&messages.length===turns.length*2)
  const seen=new Set(),accepted=turns.map((t,i)=>{
    check(key(t.id)&&!seen.has(t.id)&&t.status==='completed'&&!t.error&&
      Number.isSafeInteger(t.startedAt)&&Number.isSafeInteger(t.completedAt)&&t.startedAt<=t.completedAt)
    seen.add(t.id)
    const result=messages[2*i+1],run=result.text.split(' ')[2]
    const head=t.items[0],tail=t.items.at(-1),body=head.content?.[0]?.text
    check(head.type==='userMessage'&&body.startsWith('<codex_automation_message>')&&
      body.includes('<automation_id>'+automationId+'</automation_id>')&&
      body.includes('Webhook family: mcp_server/event')&&body.split(/[^A-Z0-9_-]+/).includes(project)&&
      tail.type==='agentMessage'&&tail.phase==='final_answer'&&
      tail.text.trim()==='SFW2 '+project+' '+run+' ACCEPT 1 34'&&t.startedAt*1000>=millis(result.created_at))
    const calls=checkCalls(t.items.slice(1,-1),{agents,named,parallelVerification,history:{conversation_id:conversationId}},true)
    const [request,read,list]=calls.map(x=>x.arguments)
    check(read.agent===agents.gemini&&read.limit===30&&list.status==='all'&&list.include_stale===true)
    const e=events.find(x=>x.eventId===request.eventId)
    check(e?.name==='relay.message'&&e.trustedSender===true&&e.data.conversationId===conversationId&&
      e.data.from===agents.gemini&&e.data.agent===agents.chatgpt&&e.data.messageId===result.message_id&&
      e.detail.text===result.text&&e.detail.senderAgentId===peerId&&
      (e.detail.conversationId===undefined||e.detail.conversationId===conversationId)&&
      (e.detail.sender===undefined||e.detail.sender===agents.gemini))
    if(named)check(e.detail.conversationId===conversationId&&e.detail.sender===agents.gemini&&
      e.detail.createdAt===result.created_at&&e.timestamp===result.created_at)
    return {run,messageId:result.message_id,at:new Date(t.completedAt*1000).toISOString(),eventId:e.eventId,verified:true}
  })
  const p=checkProject({project,agents,until,now,messages,complete,inbox,accepted})
  check(p.rows.every(r=>r.state==='ACCEPTED'&&r.markerObserved))
  return {samples:p.rows.length,mailToResultSeconds:stats(p.rows.map(r=>r.mailToResult)),
    resultToAckSeconds:stats(p.rows.map(r=>r.resultToAck)),toolCalls:turns.map(x=>x.items.length-2)}
}
