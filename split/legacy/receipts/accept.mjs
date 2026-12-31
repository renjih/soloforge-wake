// No dispatch or mailbox dependency. History and event must already be authenticated.
import {observe} from '../runs/observe.mjs'
import {millis} from '../shared/time.mjs'

const validId=id=>typeof id==='string'&&id.length>0&&id.length<=180&&!/\s/.test(id)

// The trusted host verifies the actual turn before supplying these fields.
// Bind them to this result, never infer a completed turn from a Relay event.
function bindCloud(s,event,cloud,result,observedAt,now){
  const {turnId,eventId,startedAt,completedAt}=cloud??{}
  const prior=s.receipts??[]
  if(!event||!validId(turnId)||!validId(eventId)||eventId!==event.eventId||
     !Number.isSafeInteger(startedAt)||!Number.isSafeInteger(completedAt)||
     startedAt<=0||completedAt<startedAt||
     startedAt<Math.floor(millis(result.created_at)/1000)||
     completedAt>Math.floor(Math.min(millis(observedAt),now)/1000)||
     prior.length!==s.round-1||
     (prior.length&&(startedAt<prior.at(-1).cloud.completedAt||completedAt<=prior.at(-1).cloud.completedAt))||
     prior.some(r=>r.cloud.eventId===eventId||r.cloud.turnId===turnId))
    throw Error('Missing, inconsistent or duplicate cloud receipt')
  return {turnId,eventId,startedAt,completedAt}
}

export function accept(s,now,rows,event,cloud,observedAt){
  if(!['MARKER_READY','MARKER_RESERVED','WAIT_RESULT'].includes(s.outbox?.stage)||
    rows.length!==s.round*2)return {decision:'NO_RESULT'}
  const result=rows.at(-1)
  if(event&&(event.name!=='relay.message'||event.trustedSender!==true||
    typeof event.eventId!=='string'||!event.eventId.trim()||
    event.data?.messageId!==result.message_id||event.data.conversationId!==s.conversationId||
    event.data.agent!==s.agents.chatgpt||event.data.from!==s.agents.gemini||
    event.detail?.senderAgentId!==s.b||event.detail.sender!==s.agents.gemini||
    event.detail.conversationId!==s.conversationId||event.detail.text!==result.text||
    millis(event.detail.createdAt)!==millis(result.created_at)))return {decision:'IGNORE'}
  const e={messages:rows,source:event?'EVENT':'RECOVERY',eventMessageId:result.message_id,
    workspace:s.workspace,actorId:s.a,complete:true,trusted:true}
  const proof=s.profile==='continuous'?bindCloud(s,event,cloud,result,observedAt,now):null
  const receipt=observe(s,now,{e,recordOnly:true})
  if(proof&&receipt.decision==='LOCAL_RECEIPT')s.receipts.at(-1).cloud=proof
  return receipt
}
