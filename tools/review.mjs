// Fixed quote format. Do not turn content into instructions or evaluate strings.
import {millis} from './trace.mjs'
import {checkCalls} from './relay-accept.mjs'
import {agentNames} from './relay-rules.mjs'
const check=v=>{if(!v)throw Error('Unverified quote review')}
const key=x=>typeof x==='string'&&x.trim()===x&&x!==''

export function auditQuote(q){
  const m=/^QTY ([1-9]\d{0,3}) UNIT ([1-9]\d{0,3}) FIXED ([1-9]\d{0,3}) CAP ([1-9]\d{0,3})$/.exec(q)
  check(m&&typeof q==='string'&&m[0]===q)
  const [qty,unit,fixed,cap]=m.slice(1).map(Number)
  const total=qty*unit+fixed,over=Math.max(0,total-cap)
  return 'TOTAL '+total+' OVER '+over+' DECISION '+(over?'REVISE':'PASS')
}

export function quoteEvidence({agents,peerId,run,until,history,mail,event,automationId,threadId,boundThreadId,turn,named=false}){
  const pair=agentNames(agents),end=millis(until)
  check(agents&&key(peerId)&&key(run)&&/^[A-F0-9]{20}$/.test(run)&&
    key(history.conversation_id)&&history.you===pair.chatgpt&&!history.earlier&&
    !history.other_conversation_id&&!history.truncated&&history.messages.length===2)
  const [a,b]=history.messages,header='SFW3 '+run
  const q=header+' ASK'
  check(a.mine===true&&a.sender===pair.chatgpt&&b.mine===false&&b.sender===pair.gemini&&
    key(a.message_id)&&key(b.message_id)&&a.message_id!==b.message_id&&a.text.startsWith(q+'\n'))
  const answer=auditQuote(a.text.slice(q.length+1))
  check(b.text===header+' RESULT\n'+answer&&mail.marker===q&&mail.plainOriginal===true&&
    mail.exactEndpoints===true&&mail.sentCount===1&&mail.inboxCount===1)
  check(key(event.eventId)&&event.trustedSender===true&&event.name==='relay.message'&&
    event.data.messageId===b.message_id&&event.data.conversationId===history.conversation_id&&
    event.data.agent===a.sender&&event.data.from===b.sender&&event.detail.senderAgentId===peerId&&
    event.detail.text===b.text&&event.detail.sender===b.sender&&
    event.detail.conversationId===history.conversation_id&&millis(event.detail.createdAt)===millis(b.created_at))
  const head=turn.items[0],tail=turn.items.at(-1),body=head.content?.[0]?.text
  check(key(automationId)&&key(threadId)&&threadId===boundThreadId&&turn.status==='completed'&&!turn.error&&
    Number.isSafeInteger(turn.startedAt)&&Number.isSafeInteger(turn.completedAt)&&head.type==='userMessage'&&
    body.startsWith('<codex_automation_message>')&&body.includes('<automation_id>'+automationId+'</automation_id>')&&
    body.includes('Webhook family: mcp_server/event')&&body.split(/[^a-zA-Z0-9_-]+/).includes(run)&&
    tail.type==='agentMessage'&&tail.phase==='final_answer'&&tail.text.trim()==='SFW3 ACCEPT '+run+' '+answer)
  const ops=turn.items.slice(1,-1)
  const [get,read,list]=checkCalls(ops,{agents,history,named},true)
  check(ops.length===(named?4:3)&&get.arguments.eventId===event.eventId&&read.arguments.agent===pair.gemini&&
    read.arguments.limit===30&&list.arguments.status==='all'&&list.arguments.include_stale===true)
  const times=[a.created_at,mail.sent,mail.inbox,b.created_at].map(millis)
  times.push(turn.startedAt*1000,turn.completedAt*1000)
  check(times.every((v,i)=>v<end&&(!i||v>=times[i-1])))
  return {answer,askToResult:(times[3]-times[0])/1000,inboxToResult:(times[3]-times[2])/1000,
    resultToStart:(times[4]-times[3])/1000,resultToAck:(times[5]-times[3])/1000,
    elapsed:(times[5]-times[0])/1000,toolCalls:turn.items.length-2,unattended:null}
}
