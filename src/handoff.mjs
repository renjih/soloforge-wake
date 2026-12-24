// Optional SFW1 composition root. Runtime dependencies are supplied once.
// Each operation uses a short synchronous transaction. The provider runs outside it.
import {begin,control,summary,transition} from './runs/state.mjs'
import {verifyPair} from './identity/pair.mjs'
import {pending,actionFor} from './dispatch/outbox.mjs'
import {dispatchStep} from './dispatch/step.mjs'
import {reissueAsk} from './dispatch/reissue.mjs'
import {validateSnapshot} from './relay/snapshot.mjs'
import {accept} from './receipts/accept.mjs'

export const owner='handoff-v1'
const identifier=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,90}$/.test(x)
const view=s=>({stage:s.outbox?.stage??null,revision:s.revision,cloudAck:false,send:false})
const snapshot=s=>({project:s.project,run:s.run,round:s.round,revision:s.revision})

export function handoff({store,now=Date.now}){
  const status=ref=>{
    const s=store.get(ref)
    return {...summary(s,now()),...view(s)}
  }
  function start({project,pair,rosters,conversationId,anchor,route,rounds,until,run,profile}){
    verifyPair(pair,rosters)
    if(!pair.agents||![conversationId,anchor,route].every(identifier)||
       (run!==undefined&&(typeof run!=='string'||!/^[A-F0-9]{20}$/.test(run))))
      throw Error('Invalid handoff configuration')
    const s=begin(now(),{project,workspace:pair.workspace,a:pair.ids.chatgpt,b:pair.ids.gemini,
      agents:pair.agents,rounds,until,run},profile)
    Object.assign(s,{owner,conversationId,anchor,route,revision:0,outbox:pending(1)})
    store.create(s)
    return status(s)
  }
  // A snapshot taken before a pause/resume, another confirmation or another
  // writer's reservation can never authorize a subsequent operation.
  function change(ref,ticket,fn){
    return store.update(ref,s=>transition(s,now(),(s,t)=>{
      if(ticket&&(s.revision!==ticket.revision||s.round!==ticket.round||
          s.project!==ticket.project||s.run!==ticket.run))return {...view(s),decision:'SUPERSEDED'}
      if(ticket&&s.mode!=='ACTIVE')return {...view(s),decision:'HOLD'}
      const result=fn(s,t)
      if(['CONTROL','RESERVED','LOCAL_RECEIPT','ASK_STORED','MARKER_OBSERVED','LOOKUP_RESERVED','REISSUED'].includes(result.decision))
        s.revision++
      return {...view(s),...result}
    }))
  }
  function ticket(ref){return snapshot(store.get(ref))}
  // One detached SQLite read, including both the reservation and its proof
  // history. A checkpoint does not authorize replaying a reserved command.
  function checkpoint(ref){
    const s=store.get(ref)
    return {...summary(s,now()),...view(s),profile:s.profile??null,rounds:s.rounds,
      until:s.until,created:s.created,workspace:s.workspace,agents:s.agents,a:s.a,b:s.b,
      conversationId:s.conversationId,anchor:s.anchor,route:s.route,
      since:s.outbox?.since??null,ids:s.ids,receipts:s.receipts??[],lookups:s.lookups??[],reissues:s.reissues??[]}
  }
  // One diagnostic backfill at most, even when a second host wakes at the
  // same time or the process dies before the provider returns.
  function reserveLookup(ref,input){
    if(!input?.ticket)throw Error('Missing lookup ticket')
    return change(ref,input.ticket,(s,t)=>{
      if(s.profile!=='continuous'||s.outbox?.stage!=='WAIT_RESULT'||
        s.lookups?.some(x=>x.round===s.round))return {decision:'HOLD'}
      ;(s.lookups??=[]).push({round:s.round,at:t})
      s.changed=t
      return {decision:'LOOKUP_RESERVED'}
    })
  }
  function receive(ref,input,recovery){
    if(!input?.ticket||(!recovery&&!input.event)||(recovery&&input.event))throw Error('Missing or wrong source')
    return change(ref,input.ticket,(s,t)=>{
      if(s.profile==='continuous'&&recovery)throw Error('Reconcile from the authenticated event and completed turn')
      const rows=validateSnapshot(s,input,t)
      const result=accept(s,t,rows,recovery?null:input.event,input.cloud,input.observedAt)
      // One commit covers both the local receipt and any successor intent.
      if(result.decision==='LOCAL_RECEIPT')s.outbox=s.mode==='COMPLETE'?null:pending(s.round)
      return result
    })
  }
  function verify(ref,input){
    if(!input?.ticket)throw Error('Missing read ticket')
    return change(ref,input.ticket,(s,t)=>dispatchStep(s,t,input,false))
  }
  async function dispatch(ref,ports){
    const before=status(ref)
    const kind=actionFor({stage:before.stage})
    if(before.mode!=='ACTIVE'||!kind)return {...before,decision:'HOLD'}
    const send=kind==='ASK'?ports?.sendAsk:ports?.sendMarker
    if(typeof ports?.inspect!=='function'||typeof send!=='function')throw Error('Missing dispatch port')
    const token=snapshot(before)
    const data=await ports.inspect({...token,kind})
    const result=change(token,token,(s,t)=>dispatchStep(s,t,data,true))
    if(result.decision!=='RESERVED')return result
    const {command,...reserved}=result
    // A concurrent stop or result takes precedence. A write already in progress
    // may still finish. Never repeat it on timeout or on an ambiguous response.
    const current=status(token)
    if(current.mode!=='ACTIVE'||current.revision!==reserved.revision)
      return {...current,decision:'HOLD'}
    try{
      await send(Object.freeze(command))
      return {...status(token),decision:'READBACK_REQUIRED',attempted:true}
    }catch{
      return {...status(token),decision:'UNCERTAIN',attempted:true}
    }
  }
  return Object.freeze({start,status,ticket,checkpoint,dispatch,verify,reserveLookup,
    retryAsk:(ref,input)=>{
      if(!input?.ticket)throw Error('Missing attempt ticket')
      return change(ref,input.ticket,(s,t)=>reissueAsk(s,t,input))
    },
    event:(ref,input)=>receive(ref,input,false),
    recover:(ref,input)=>receive(ref,input,true),
    control:(ref,action)=>change(ref,null,(s,t)=>{control(s,t,action);return {decision:'CONTROL'}}),
    receipts:ref=>store.get(ref).receipts??[],
    list:project=>store.list(project).map(s=>({...summary(s,now()),...view(s)})),
    close:()=>store.close()})
}
