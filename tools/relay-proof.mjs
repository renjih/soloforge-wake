// Offline only. Supply already authenticated, scoped structuredContent snapshots.
// Never print event IDs, mailboxes, participant IDs, observer links or message text.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {checkQueue} from './relay-history.mjs'
import {check} from './check-relay.mjs'
import {millis} from './trace.mjs'
const valid=x=>typeof x==='string'&&x.length>0&&x.trim()===x
const requireThat=x=>{if(!x)throw Error('Evidence mismatch')}
export function matchProof({run,rounds,history,events,receipts,peerId,agents,strictQueue=false}){
  requireThat(valid(peerId)&&Number.isInteger(rounds)&&valid(history?.conversation_id)&&
    Array.isArray(history.messages)&&Array.isArray(events)&&Array.isArray(receipts))
  const messages=history.messages.filter(m=>{
    requireThat(typeof m?.text==='string')
    return m.text.trim().split(/\s+/,2).join(' ')==='SFW1 '+run
  })
  requireThat(check(messages,run,rounds,agents).transcriptComplete&&events.length===rounds&&receipts.length===rounds)
  const seen=new Set(),rows=[]
  for(let i=0;i<rounds;i++){
    const a=messages[2*i],b=messages[2*i+1]
    const matches=events.filter(x=>x?.data?.messageId===b.message_id)
    const sent=receipts.filter(r=>r?.message_id===a.message_id)
    requireThat(a.mine===true&&b.mine===false&&matches.length===1&&sent.length===1)
    const e=matches[0],r=sent[0]
    if(strictQueue===true){
      checkQueue(r,{from:a.sender,to:b.sender,peerId,conversationId:history.conversation_id})
      requireThat(history.you===a.sender&&!history.truncated&&!history.earlier&&!history.other_conversation_id&&
        e.detail?.sender===b.sender&&e.detail.conversationId===history.conversation_id&&
        millis(e.detail.createdAt)===millis(b.created_at))
    }else if(r.recipient_agent_id!==undefined)requireThat(r.recipient_agent_id===peerId)
    for(const [value,expected] of [[r.from,a.sender],[r.to,b.sender],
      [e.detail?.sender,b.sender],[e.detail?.conversationId,history.conversation_id]])
      if(value!==undefined)requireThat(value===expected)
    requireThat(valid(e.eventId)&&!seen.has(e.eventId)&&e.name==='relay.message'&&e.trustedSender===true&&
      e.data.from===b.sender&&e.data.agent===a.sender&&e.data.conversationId===history.conversation_id&&
      e.detail?.senderAgentId===peerId&&e.detail.text===b.text&&r.conversation_id===history.conversation_id)
    seen.add(e.eventId)
    millis(e.timestamp)
    rows.push({round:i+1,ask:a.created_at,result:b.created_at,eventTimestamp:e.timestamp,
      sourceTimestamped:e.detail.sourceTimestamped===true,
      enqueue:['queued_unconfirmed','queued_offline','queued'].includes(r.delivery)?r.delivery:'unknown',
      queuedUnconfirmed:['queued_unconfirmed','queued_offline','queued'].includes(r.delivery)?true:null,
      trustedMatch:true,deliveredAt:null,acceptedAt:null})
  }
  return {matched:rows.length,rows,unattended:null}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(matchProof(JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))),null,2))}
  catch{console.error('Evidence mismatch or incomplete input. No automatic pass.');process.exitCode=1}
}
