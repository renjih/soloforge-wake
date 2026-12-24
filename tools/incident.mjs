// Recheck redacted incident evidence. This program never connects to a service.
// Local test bindings below are examples and were not active during the incident.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {millis} from './trace.mjs'
import {ResultInbox} from './relay-intake.mjs'
const read=file=>JSON.parse(readFileSync(new URL('../evidence/'+file,import.meta.url),'utf8'))
const check=x=>{if(!x)throw Error('Incident evidence mismatch')}
export function loadIncident(){
  return {incident:read('relay-recovery-20261223.json'),pilot:read('relay-pilot-20261223.json')}
}
export function rehearsal({incident,pilot}){
  const o=pilot.observation
  const registry=[{workspace:'example',conversationId:'dm',owner:'wake',reviewer:'review',
    project:o.project,run:o.inbox.at(-1).run,agents:o.agents,a:'101',b:'100',active:true,
    since:o.messages[4].created_at,askId:o.messages[4].message_id,until:o.until,
    recoverAfter:o.now}]
  return {registry,provider:{authenticated:true,complete:o.complete,workspace:'example',
    conversationId:'dm',receiverId:'101',thread:'review',messages:o.messages,inbox:o.inbox,
    accepted:o.accepted},source:'RECOVERY',now:incident.recovery.started,event:incident.originalEvent}
}
export function verifyIncident(data){
  const {incident:v,pilot}=data,{misroute:m,recovery:r}=v,obs=pilot.observation
  const stamp=x=>millis(x),delta=(a,b)=>(stamp(b)-stamp(a))/1000
  check(obs.messages.length===6&&obs.accepted.length===2&&r.prearmed===false&&
    r.originalThreadAccepted===false&&m.sameEvent&&m.otherThread&&m.otherJob&&m.toolMatch&&
    !m.exactAcceptance&&m.status==='completed'&&m.tools.length===1&&m.tools[0]==='get_event'&&
    r.status==='completed'&&r.output==='SFW2 RECOVERED '+obs.inbox[2].run+' 1 34')
  const result=obs.messages[5].created_at
  const chain=[result,m.started,m.completed,obs.now,r.enrolledAt,r.started]
  const tools=r.toolWindow.map(x=>{chain.push(x.started,x.ended);return x.name})
  check(tools.join(' ')==='get_recent_events list_relay_agents get_recent_events get_event read_relay_conversation')
  chain.push(r.finished,v.observed)
  check(chain.every((x,i)=>!i||stamp(x)>=stamp(chain[i-1]))&&stamp(r.planned)>stamp(r.enrolledAt))
  const base=rehearsal(data),db=new ResultInbox(':memory:')
  try{
    const foreign=db.receive({...base,source:'EVENT',provider:{...base.provider,thread:'foreign'}})
    const early=db.receive({...base,now:m.completed})
    const receipt=db.receive(base)
    const late=db.receive({...base,source:'EVENT',provider:{...base.provider,thread:'wake'}})
    check(foreign.reason==='WRONG_THREAD'&&early.reason==='EARLY'&&receipt.decision==='RECORDED'&&
      late.decision==='DUPLICATE'&&!receipt.cloudAck)
    return {mode:'OFFLINE_INCIDENT_REPLAY',wrongThreadDelaySeconds:delta(result,m.started),
      startMinusScheduledSeconds:delta(r.planned,r.started),recoveryRuntimeSeconds:delta(r.started,r.finished),
      resultToRecoverySeconds:delta(result,r.finished),operatorInitiated:true,normalAck:false,
      automaticRecoveryProven:false,rehearsalOnly:[foreign.reason,early.reason,receipt.decision,late.decision]}
  }finally{db.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(verifyIncident(loadIncident()),null,2))}
  catch{console.error('Cannot verify the incident. Hold.');process.exitCode=1}
}
