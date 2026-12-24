// Native Node entry point for a trusted connector host. No environment lookup,
// automatic startup, provider discovery, subscription changes or built-in keys.
import {existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {openHandoff} from '../src/wake.mjs'
import {markerPort} from '../src/adapters/marker.mjs'
import {relayPort} from '../src/adapters/relay-port.mjs'
import {auditPool} from '../src/scheduler/pool.mjs'
import {continuousPlan} from './continuous-plan.mjs'
import {runContinuous} from './continuous-host.mjs'
import {sqliteStep} from './fast-connect.mjs'

// Same one-snapshot reads and post-transaction ticket checks as continuous-step.
// Consume each reservation once, only while the exact issuing revision is live.
function localStore(db,ref){
  const mutate=sqliteStep(db)
  const matches=(s,t)=>s.project===t.project&&s.run===t.run&&s.round===t.round&&s.revision===t.revision
  let reservation
  async function step(x){
    if(x.op==='checkpoint'||x.op==='state'){
      const result=x.op==='checkpoint'?db.checkpoint(ref):db.status(ref)
      const {project,run,round,revision}=result
      return {result,ticket:{project,run,round,revision}}
    }
    const reply=await mutate({...x,ref})
    if(!matches(reply.result,reply.ticket))throw Error('Stale transaction')
    reservation=reply.command?reply.ticket:null
    return reply
  }
  function consume(stage){
    const s=db.status(ref)
    if(!reservation||s.mode!=='ACTIVE'||s.stage!==stage||!matches(s,reservation))
      throw Error('Dispatch stopped')
    reservation=null
  }
  return {step,consume}
}

// cfg, links, job, peerRoster and savedMonitors are private installation data.
// Supply the actual saved rules and independent peer readback, never plan echoes.
// inspectRoute() must freshly verify the exact job, thread and Relay binding.
export function connectContinuous(config,ports){
  const {cfg,links,path,job,peerRoster,savedMonitors}=structuredClone(config)
  const plan=continuousPlan(cfg)
  const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0
  if(cfg.project!=='Wake30'||!Array.isArray(cfg.addresses)||!id(path)||!path.endsWith('.wake.sqlite')||
    !id(job?.id)||!id(job.thread_id)||job.prompt!==plan.action||
    (job.is_enabled!==undefined&&job.is_enabled!==true)||
    (job.timing_mode!==undefined&&job.timing_mode!=='condition_watch')||
    !peerRoster||!auditPool(plan,savedMonitors).ok)throw Error('Unverified Wake30 installation')
  const {invokeRelay,invokeGmail,inspectRoute,thread,proofForRetry,readySignal,notice,progress,deliveryWatermark}=ports
  if([invokeRelay,invokeGmail,inspectRoute,thread].some(f=>typeof f!=='function')||
    [proofForRetry,readySignal,notice,progress,deliveryWatermark].some(f=>f!==undefined&&typeof f!=='function'))
    throw Error('Missing or invalid host port')
  const file=resolve(path)
  const ref={project:cfg.project,run:cfg.run}
  const relay=relayPort(invokeRelay,{directRecovery:true})
  const mail=markerPort({invoke:invokeGmail,links,addresses:cfg.addresses,continuousRun:cfg.run,
    slots:plan.markers.map(marker=>({marker}))})
  const route=async()=>await inspectRoute()===true
  function checkDeadline(){
    const remaining=Date.parse(cfg.until)-Date.now()
    if(remaining<=0||remaining>86400000)throw Error('Outside Wake30 time limit')
  }
  let started=false
  return Object.freeze({
    async preflight(){
      checkDeadline()
      if(!await route())throw Error('Unverified route')
      return {...ref,rounds:30,monitors:10,routeMatched:true,activeWakeVerified:false}
    },
    async start({confirm,run,rounds,resume}={}){
      if(started||confirm!=='Wake30'||run!==ref.run||rounds!==30||typeof resume!=='boolean')
        throw Error('Confirm one bounded Wake30 run and explicit resume mode')
      checkDeadline()
      if(resume&&!existsSync(file))throw Error('Missing checkpoint database')
      started=true
      const db=openHandoff(file)
      try{
        const {step,consume}=localStore(db,ref)
        return await runContinuous({cfg,plan,owner:job,peerRoster,step,inspectRoute:route,thread,
          relay:(name,args)=>{
            if(name==='send_relay_message')consume('ASK_RESERVED')
            return relay(name,args)
          },
          mail:{...mail,send:marker=>{consume('MARKER_RESERVED');return mail.send(marker)}},
          sleep,proofForRetry,readySignal,notice,progress,deliveryWatermark,priorSendFailure:ports.priorSendFailure,resume})
      }finally{db.close()}
    }
  })
}
