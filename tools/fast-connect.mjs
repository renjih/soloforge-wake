// In-process embedding for a connector-capable host. The desktop trial used
// the same experiment/driver with a separate SQLite process per step.
import {openHandoff} from '../src/wake.mjs'
import {runSchedule} from '../src/scheduler/driver.mjs'
import {onCompletion} from '../src/scheduler/signal.mjs'
import {awaitReceipt} from '../src/scheduler/observe.mjs'
import {wakePlan} from '../src/scheduler/plan.mjs'
import {finalReceipt} from '../src/receipts/fast.mjs'
import {checkBinding} from '../src/diagnostics/route.mjs'
import {retryableAuth} from '../src/recovery/auth.mjs'
import {relayPort} from '../src/adapters/relay-port.mjs'
import {markerPort} from '../src/adapters/marker.mjs'
import {auditFilters} from '../src/setup/rules.mjs'
import {experiment} from './experiment-host.mjs'
import {setTimeout as delay} from 'node:timers/promises'

export function sqliteStep(api){
  return async({op,ref,data,settings})=>{
    let result,command
    if(op==='state')result=api.status(ref)
    else if(op==='start')result=api.start(settings)
    else if(op==='reserve'){
      const handoff=c=>{command=c}
      result=await api.dispatch(ref,{inspect:()=>data,sendAsk:handoff,sendMarker:handoff})
      if(command)result={...result,decision:'RESERVED',attempted:false}
    }else if(op==='verify')result=api.verify(ref,data)
    else if(op==='event')result=api.event(ref,data)
    else if(op==='lookup')result=api.reserveLookup(ref,data)
    else if(op==='retryAsk'){
      const out=api.retryAsk(ref,data)
      ;({command,...result}=out)
    }
    else throw Error('Unexpected operation')
    return {result,command,ticket:api.ticket(ref)}
  }
}
export function connectFast(config,ports){
  const {cfg,path,owner,baseline,peerRoster,links,filters}=structuredClone(config)
  const {job,pair,mail:addresses,anchor}=cfg
  const plan=wakePlan(pair,job,addresses,anchor)
  if(!owner?.id||!owner.thread_id||owner.prompt!==plan.action||!owner.conversation_id||
    !auditFilters(plan.slots.map(x=>x.filter),filters).ok||!path?.endsWith('.wake.sqlite'))
    throw Error('Unverified installation')
  const agents={chatgpt:pair.a,gemini:pair.b}
  const {invokeRelay,invokeGmail,inventory,readThread,onCommit}=ports
  if([invokeRelay,invokeGmail,inventory,readThread].some(f=>typeof f!=='function'))throw Error('Missing host port')
  const relay=relayPort(invokeRelay)
  const mail=markerPort({invoke:invokeGmail,links,addresses,slots:plan.slots})
  const inspectRoute=async()=>{
    const {current,jobs,complete,verifiedOwners}=await inventory()
    const decision=checkBinding({agents,baseline,current,jobBefore:owner,jobs,complete,verifiedOwners})
    return decision.decision==='VERIFY_BINDING'&&current.inbox_address===baseline.inbox_address&&
      !!baseline.inbox_address&&jobs.some(x=>x.id===owner.id&&x.conversation_id===owner.conversation_id)
  }
  const thread=async()=>{
    const x=await readThread({threadId:owner.thread_id,turnLimit:2,includeOutputs:false,maxOutputCharsPerItem:6000})
    return {thread:x.thread.id,turns:x.turns}
  }
  const preflight=async()=>{
    if(!(Date.now()<Date.parse(job.until))||!await inspectRoute())throw Error('Closed route')
    return {routeMatched:true,activeWakeVerified:false,rounds:10}
  }
  let started=false
  return Object.freeze({preflight,async start(run){
    if(started||run!==job.run)throw Error('Wrong or previously attempted run')
    started=true
    await preflight()
    const db=openHandoff(path)
    try{
      const scope={project:'WakeFast',run}
      const check=()=>{
        const s=db.status(scope)
        if(s.mode!=='ACTIVE'||!['ASK_RESERVED','MARKER_RESERVED'].includes(s.stage))
          throw Error('Dispatch stopped')
      }
      const host=experiment({cfg,plan,owner,peerRoster,step:sqliteStep(db),
        relay:(name,args)=>{if(name==='send_relay_message')check();return relay(name,args)},
        mail:{...mail,send:marker=>{check();return mail.send(marker)}},inspectRoute,thread,
        awaitReceipt:ports.waitForFinal?onCompletion(ports.waitForFinal):awaitReceipt,finalReceipt,retryableAuth,sleep:delay,
        progress:async n=>onCommit?.({round:n,mode:db.status(scope).mode})})
      await host.init()
      return await runSchedule(host)
    }finally{db.close()}
  }})
}
