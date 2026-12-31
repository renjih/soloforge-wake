// Only normalized, provider-verified evidence may cross this boundary.
import {check} from '../protocol/sfw1.mjs'
import {millis} from '../shared/time.mjs'
import {advance,assert,key} from './state.mjs'

export function observe(s,now,{e,marker,checkpoint,recordOnly=false}){
  if(s.mode!=='ACTIVE')return {decision:'HOLD'}
  if(checkpoint&&(s.round!==checkpoint.round||s.phase!==checkpoint.phase||
    s.changed!==checkpoint.changed||s.retryAt!==checkpoint.due))return {decision:'SUPERSEDED'}
  if(e.authorized===false){s.mode='AUTH_REQUIRED';s.changed=now;return {decision:'HOLD'}}
  assert(e.trusted===true&&e.complete===true&&e.workspace===s.workspace&&
    (marker?e.source==='GMAIL':['EVENT','RECOVERY'].includes(e.source))&&Array.isArray(e.messages))
  if(marker){
    const {mail:m,pair:p}=marker
    const text='SFW1 '+s.run+' '+s.round+' ASK'
    if(!m)return {decision:s.claims[s.round+'-WORK']||s.claims[s.round+'-ACCEPT']?'ALREADY_RESERVED':'WAIT_WAKE'}
    assert([p.sender,p.inbox].every(x=>typeof x==='string'&&/^[^@\s]+@[^@\s]+$/.test(x))&&
      p.sender.toLowerCase()!==p.inbox.toLowerCase()&&m.authenticated===true&&m.original===true&&
      m.from===p.sender&&m.to===p.inbox&&m.mime==='text/plain'&&m.attachments===0&&
      m.subject===text&&[text,text+'\n',text+'\r\n'].includes(m.body)&&
      millis(m.arrived)>=s.created&&millis(m.arrived)<=now)
  }
  const messages=e.messages.filter(m=>{
    assert(typeof m?.text==='string')
    return m.text.trim().split(/\s+/,2).join(' ')==='SFW1 '+s.run
  })
  const report=check(messages,s.run,s.rounds,s.agents,s.profile)
  const ids=messages.map((m,i)=>{
    const ask=i%2===0
    assert(m.fromId===(ask?s.a:s.b)&&m.toId===(ask?s.b:s.a)&&
      typeof m.message_id==='string'&&m.message_id.length>0&&m.message_id.length<=180&&
      millis(m.created_at)>=s.created&&millis(m.created_at)<=now+60000)
    return m.message_id
  })
  if(e.source==='EVENT'&&(!ids.length||ids.at(-1)!==e.eventMessageId))return {decision:'IGNORE'}
  if(ids.length<s.ids.length||s.ids.some((id,i)=>ids[i]!==id))return {decision:'CONFLICT'}
  const n=s.round
  if(marker&&ids.length!==2*n-1)return {decision:'IGNORE'}
  if(marker)assert(millis(messages.at(-1).created_at)<=millis(marker.mail.arrived)+1000)
  if(ids.length>(2*n))return {decision:'GAP'}
  if(recordOnly&&(ids.length!==2*n||e.actorId!==s.a||!ids.length))return {decision:'NO_RESULT'}
  if(recordOnly)assert(millis(messages.at(-1).created_at)<=now)
  if(ids.length>s.ids.length){
    s.ids=ids;s.changed=now;s.checks=0;s.source=e.source;delete s.retryAt
    s.phase=ids.length===2*n?'WAIT_ACK':'WAIT_DELIVERY'
  }
  if(!ids.length||ids.length===2*n-2)return {decision:'WAIT_SEND'}
  const action=ids.length===2*n?'ACCEPT':'WORK'
  assert(e.actorId===(action==='WORK'?s.b:s.a))
  const k=n+'-'+action
  if(s.claims[k]){
    // A worker must atomically START before doing any work. Only an unstarted
    // grant can be fenced off, never a running operation or an uncertain ACK.
    if(!checkpoint||action!=='WORK'||s.phase!=='CLAIMED'||e.ready!==true||
      s.reclaimedRound===n)return {decision:'ALREADY_RESERVED'}
    s.reclaimedRound=n
  }
  if(e.source==='RECOVERY'&&action==='WORK'&&e.ready!==true)return {decision:'WAIT_WAKE'}
  if(recordOnly){
    // A reserved ACK is held above. Never supersede an external side effect.
    const value=report.rows.at(-1).value
    ;(s.receipts??=[]).push({round:n,value,at:now,source:e.source})
    s.claims[k]='LOCAL'
    advance(s,now)
    return {decision:'LOCAL_RECEIPT',acceptedRound:n,value,cloudAck:false,send:false}
  }
  const token=key()
  s.claims[k]=token;s.changed=now;s.source=e.source;s.checks=0;delete s.retryAt
  s.phase=action==='WORK'?'CLAIMED':'ACK_PENDING'
  return {decision:action,token,round:n,value:report.rows.at(-1).value,
    idempotencyKey:'sfw-'+s.run+'-'+action.toLowerCase()+'-'+n}
}
