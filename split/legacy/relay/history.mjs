// An adapter supplies read_relay_conversation and authenticated roster snapshots.
// Never perform a write here. A matching readback establishes storage only.
import {agentNames,verifyPair} from '../identity/pair.mjs'
import {millis} from '../shared/time.mjs'
import {limits} from '../protocol/sfw1.mjs'
const guard=v=>{if(!v)throw Error('Incomplete or conflicting Relay evidence')}
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0

export async function historyWindow({read,agents,conversationId,anchorId,maxPages=8}){
  const {chatgpt:as,gemini:agent}=agentNames(agents)
  guard(id(conversationId)&&Number.isInteger(maxPages)&&maxPages>=1&&maxPages<=32&&
    (anchorId===undefined||id(anchorId)))
  const seen=new Set(),cursors=new Set()
  let before,all=[]
  for(let i=0;i<maxPages;i++){
    const page=await read({agent,as,limit:30,...(before?{before,conversation_id:conversationId}:{})})
    guard(page?.you===as&&page.conversation_id===conversationId&&!page.other_conversation_id&&
      !page.truncated&&Array.isArray(page.messages)&&page.messages.length<=30)
    for(const m of page.messages){
      guard(id(m.message_id)&&!seen.has(m.message_id)&&typeof m.text==='string'&&
        ((m.sender===as&&m.mine===true)||(m.sender===agent&&m.mine===false)))
      seen.add(m.message_id)
    }
    all=page.messages.concat(all)
    let last=-Infinity
    for(const m of all){const t=millis(m.created_at);guard(t>=last);last=t}
    if(anchorId&&seen.has(anchorId))return {messages:all.slice(all.findIndex(m=>m.message_id===anchorId)+1),pages:i+1}
    if(page.earlier==null||page.earlier===false){
      guard(!anchorId)
      return {messages:all,pages:i+1}
    }
    guard(page.messages.length&&id(page.earlier)&&!cursors.has(page.earlier))
    cursors.add(page.earlier)
    before=page.earlier
  }
  throw Error('History page budget exhausted')
}

export function checkQueue(r,{from:a,to:b,peerId,conversationId}){
  guard([a,b,peerId].every(id)&&a!==b)
  guard(id(conversationId)&&id(r?.message_id)&&r.from===a&&r.to===b&&r.conversation_id===conversationId&&
    r.disposition==='queued'&&['queued_offline','queued_unconfirmed','queued'].includes(r.delivery) )
  const d=r.delivery_receipt
  guard(d?.status==='queued'&&d.error==null&&!d.dead_lettered_at&&
    (d.agent_id==null||d.agent_id===peerId)&&(d.agent_name==null||d.agent_name===b))
  const missing=r.recipient_agent_id===null
  guard(missing?r.recipient_reachability?.reason==='recipient_roster_unverified'&&
    r.delivery==='queued_unconfirmed'&&d.agent_id==null:r.recipient_agent_id===peerId)
  return {missing}
}

// Read-only fallback when a send returned no receipt. The caller has already
// validated the entire anchored transcript and the current reservation.
export function verifyStoredStatus(status,s,latest){
  guard(s.profile==='continuous'&&s.outbox?.stage==='ASK_RESERVED'&&s.outbox.round===s.round&&
    latest.mine===true&&latest.sender===s.agents.chatgpt&&
    Math.floor(millis(latest.created_at)/1000)>=Math.floor(s.outbox.since/1000)&&
    status?.you===s.agents.chatgpt&&status.message_id===latest.message_id&&
    status.error==null&&status.dead_lettered_at==null&&!status.truncated&&
    Array.isArray(status.deliveries)&&status.deliveries.length===1)
  const [d]=status.deliveries
  guard(d?.agent_id===s.b&&d.agent_name===s.agents.gemini&&
    ['queued','delivered'].includes(d.status)&&d.error==null&&d.dead_lettered_at==null)
  return latest.message_id
}


// SFW1 bounded chain. Only a fresh, authenticated history read after the send
// can authorize the marker. This function cannot send or retry anything.
export function verifyLaneReadback({pair,rosters,conversationId,anchor,history,receipt,run,n,profile}){
  verifyPair(pair,rosters)
  const {chatgpt:a,gemini:b}=agentNames(pair.agents)
  const bound=limits(profile)
  guard(typeof run==='string'&&/^[A-F0-9]{20}$/.test(run)&&Number.isInteger(n)&&n>=1&&n<=bound.rounds)
  const {missing}=checkQueue(receipt,{from:a,to:b,peerId:pair.ids.gemini,conversationId})
  const addr=b+'@cloud-'+pair.ids.gemini
  guard(receipt.idempotency_key==='sfw-'+run+'-ask-'+n&&
    (!missing||receipt.to_address===addr)&&
    (receipt.to_address==null||receipt.to_address===addr)&&
    (receipt.from_address==null||receipt.from_address===a+'@cloud-'+pair.ids.chatgpt))
  guard(id(anchor)&&history?.you===a&&history.conversation_id===conversationId&&
    !history.other_conversation_id&&!history.truncated&&Array.isArray(history.messages))
  const all=history.messages,keys=new Set(all.map(m=>m.message_id))
  guard(all.length<=bound.history&&all.every(m=>id(m.message_id))&&keys.size===all.length&&keys.has(anchor))
  const start=all.findIndex(m=>m.message_id===anchor)+1
  guard(all.slice(0,start).every(m=>typeof m.text==='string'&&!m.text.includes(run)))
  const rows=all.slice(start)
  guard(rows.length===n*2-1&&rows.at(-1).message_id===receipt.message_id)
  let value=17
  for(const [i,m] of rows.entries()){
    const ask=i%2===0
    const header='SFW1 '+run+' '+(1+Math.floor(i/2))+(ask?' ASK':' RESULT')
    guard(m.sender===(ask?a:b)&&m.mine===ask&&m.thread_id==null&&m.text===header+'\n'+value)
    value=ask?value*2:value+1
  }
  return {stored:true,recipientField:missing?'missing-cross-checked':'matched',delivered:null,accepted:null}
}

export function confirmStoredAsk({pair,rosters,conversationId,seed,receipt:r,messages}){
  verifyPair(pair,rosters)
  const {chatgpt:a,gemini:b}=agentNames(pair.agents)
  const {missing}=checkQueue(r,{from:a,to:b,peerId:pair.ids.gemini,conversationId})
  guard(id(seed?.key)&&seed.key===r.idempotency_key&&Array.isArray(messages))
  const marker=seed.mail
  guard(typeof marker==='string'&&/^SFW2 [A-Z][A-Z0-9]{3,11} [A-F0-9]{20} 1 ASK$/.test(marker)&&
    seed.text===marker+'\n17'&&seed.key==='sfw2-'+marker.split(' ').slice(1).join('-'))
  const run=marker.split(' ')[2]
  const rows=messages.filter(m=>m.message_id===r.message_id||m.text.includes(run))
  guard(rows.length===1&&rows[0].message_id===r.message_id&&rows[0].text===seed.text&&
    rows[0].mine===true&&rows[0].sender===a)
  return {stored:true,recipientField:missing?'missing-cross-checked':'matched',delivered:null,accepted:null}
}
