// Single ingress for SFW2 round-one results. It records local receipt of a
// verified result only. No subscription, trigger, send, grant or cloud ACK.
import {checkProject} from '../protocol/sfw2.mjs'
import {agentNames} from '../identity/pair.mjs'
import {millis} from '../shared/time.mjs'

const key=x=>typeof x==='string'&&x.length>0&&x.trim()===x&&x.length<=200
const check=x=>{if(!x)throw Error('Unverified intake. Hold dispatch.')}
export const hold=reason=>({decision:'HOLD',reason,send:false,cloudAck:false})
const ignore=reason=>({...hold(reason),decision:'IGNORE'})

// registry and provider are independently provisioned trusted adapter inputs.
// Never take routes, complete, workspace or sender IDs from a DM or email body.
export function resolveResult({registry,provider,event,source,now}){
  check(['EVENT','RECOVERY'].includes(source)&&Array.isArray(registry)&&registry.length>0&&
    registry.length<=100&&provider?.authenticated===true&&provider.complete===true&&
    key(provider.workspace)&&key(provider.conversationId)&&key(provider.receiverId))
  const clock=millis(now)
  check(event?.trustedSender===true&&event.name==='relay.message'&&key(event.eventId)&&
    key(event.data?.messageId)&&event.data.conversationId===provider.conversationId&&
    event.detail?.conversationId===provider.conversationId&&event.detail.sender===event.data.from&&
    key(event.detail.senderAgentId)&&typeof event.detail.text==='string')
  const match=/^SFW2 ([A-Z][A-Z0-9]{3,11}) ([A-F0-9]{20}) 1 RESULT\n34$/.exec(event.detail.text)
  if(!match)return ignore('OUT_OF_SCOPE')
  const [,project,run]=match
  const matches=registry.filter(r=>r.workspace===provider.workspace&&r.conversationId===provider.conversationId&&
    r.project===project&&r.run===run)
  if(!matches.length)return ignore('UNREGISTERED')
  if(matches.length!==1)return hold('CONFLICTING_BINDINGS')
  const route=matches[0]
  check(route.agents!==undefined)
  const agents=agentNames(route.agents)
  check(key(route.a)&&key(route.b)&&route.a!==route.b&&route.a===provider.receiverId&&
    route.b===event.detail.senderAgentId&&agents.chatgpt===event.data.agent&&agents.gemini===event.data.from&&
    key(route.askId)&&key(route.owner)&&typeof route.active==='boolean')
  if(!route.active||clock>=millis(route.until))return hold('INACTIVE')
  if(source==='EVENT'&&provider.thread!==route.owner)return hold('WRONG_THREAD')
  if(source==='RECOVERY'){
    if(!key(route.reviewer)||route.reviewer!==provider.thread)return hold('WRONG_REVIEWER')
    check(millis(route.recoverAfter)>=millis(route.since)&&millis(route.recoverAfter)<millis(route.until))
    if(clock<millis(route.recoverAfter))return hold('EARLY')
  }
  const {messages,inbox,accepted}=provider
  const report=checkProject({project,agents,now,until:route.until,messages,inbox,accepted,complete:true})
  const asks=messages.filter(m=>m.text.startsWith('SFW2 '+project+' ')&&m.text.endsWith(' 1 ASK\n17'))
  const i=asks.findIndex(m=>m.text==='SFW2 '+project+' '+run+' 1 ASK\n17')
  const results=messages.filter(m=>m.message_id===event.data.messageId)
  check(i>=0&&asks[i].message_id===route.askId&&results.length===1&&
    results[0].text===event.detail.text&&results[0].mine===false&&results[0].sender===agents.gemini&&
    millis(results[0].created_at)===millis(event.detail.createdAt)&&
    millis(asks[i].created_at)>=millis(route.since)&&millis(route.since)<millis(route.until))
  if(report.rows[i].state==='ACCEPTED')return ignore('ALREADY_ACCEPTED')
  check(report.rows[i].state==='WAIT_ACCEPT'&&report.rows[i].markerObserved)
  return {decision:'VERIFIED',project,run,source,send:false,cloudAck:false}
}
