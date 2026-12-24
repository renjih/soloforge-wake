// Pure checks for normalized, authenticated adapter snapshots. No cloud calls.
// A mail route is an opaque installation alias for one verified mailbox pair.
import {verifyPair} from '../identity/pair.mjs'
import {check,limits} from '../protocol/sfw1.mjs'
import {millis} from '../shared/time.mjs'

function requireMatch(ok){if(!ok)throw Error('Unverified handoff snapshot')}
export function pairOf(s){
  return {workspace:s.workspace,agents:s.agents,ids:{chatgpt:s.a,gemini:s.b}}
}
export function validateSnapshot(s,x,now){
  requireMatch(x?.authenticated===true&&x.complete===true&&x.workspace===s.workspace&&
    x.receiverId===s.a&&x.route===s.route&&x.run===s.run&&x.project===s.project)
  if(s.profile==='continuous'){
    requireMatch(x.ticket?.run===s.run&&x.ticket.project===s.project&&
      x.ticket.round===s.round&&x.ticket.revision===s.revision)
  }
  const at=millis(x.observedAt)
  requireMatch(at<=now&&at>=s.changed&&now-at<=60000)
  verifyPair(pairOf(s),x.rosters)
  const h=x.history
  requireMatch(h?.conversation_id===s.conversationId&&h.you===s.agents.chatgpt&&
    !h.other_conversation_id&&!h.truncated&&Array.isArray(h.messages)&&h.messages.length<=limits(s.profile).history)
  const ids=new Set(h.messages.map(m=>m.message_id))
  requireMatch(ids.size===h.messages.length&&ids.has(s.anchor))
  const start=h.messages.findIndex(m=>m.message_id===s.anchor)+1
  requireMatch(h.messages.slice(0,start).every(m=>typeof m.text==='string'&&!m.text.includes(s.run)))
  const rows=h.messages.slice(start)
  const verified=check(rows,s.run,s.rounds,s.agents,s.profile)
  requireMatch(verified.rows.length===rows.length&&s.ids.every((id,i)=>rows[i]?.message_id===id))
  for(const [i,m] of rows.entries()){
    const ask=i%2===0
    requireMatch(m.thread_id==null&&m.mine===ask&&m.message_id.length<=180&&
      m.fromId===(ask?s.a:s.b)&&m.toId===(ask?s.b:s.a)&&
      millis(m.created_at)>=s.created&&millis(m.created_at)<=at)
  }
  return rows
}
export function markerCount(s,x,marker){
  const m=x.mail
  requireMatch(m?.route===s.route&&m.authenticated===true&&m.complete===true&&
    m.marker===marker&&[0,1].includes(m.sent)&&
    (!m.sent||(m.original===true&&m.exact===true&&m.plain===true&&m.attachments===0)))
  return m.sent
}
