import {watch,watchFile,unwatchFile,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {researchDriver,serve} from '../src/research/driver.mjs'
import {finalModes} from '../src/research/flow.mjs'
import {memberPort} from './member-port.mjs'
import {emailPort,resultHint,resultName} from './gemini-email.mjs'
import * as membership from '../../connectors/membership.mjs'
import {researchNames} from './research-files.mjs'
import {key} from '../../wake/key.mjs'
import {jsonHash,requireThat as check} from '../../wake/files.mjs'
import {isClientBlocker,localClients,pinDrifted,validateClientPin,validateClientPins} from '../../connectors/pin-record.mjs'

export function nudge(config) {
  writeFileSync(config.stateFile,key(),{mode:0o600})
}

export function pinnedClientSpec(entry, pin) {
  validateClientPin(entry.client,pin,entry)
  return Object.freeze({
    client:entry.client,
    ...(entry.model!==undefined&&{model:entry.model}),
    pin:Object.freeze({...pin,evidence:Object.freeze({...pin.evidence})})
  })
}

export function isInFlight(db, status=db.status()) {
  if (status.mode!=='ACTIVE') return false
  if (status.phase==='CLAIMED' || status.phase==='EXECUTING' || status.phase==='RECEIVED') return true
  return db.pending()?.staged?.attempted!==undefined
}

export async function revalidateLocalClients(clients, pins, db, scope,
    {inspect=membership.inspectReady, env=process.env, deadline, now=Date.now}={}) {
  for (const entry of clients) {
    if (!localClients.has(entry.client)) continue
    const pinned=pins[entry.client]
    const spec=pinnedClientSpec(entry,pinned)
    let ready
    try {
      ready=await inspect(spec,env)
    } catch (e) {
      if (deadline!==undefined && now()>=deadline) return {blocked:false,expired:true}
      if (isClientBlocker(e?.code)) {
        const applied=db.blockClient(scope,{code:e.code,client:entry.client,id:key()})
        return {blocked:true,applied,code:e.code,client:entry.client}
      }
      throw e
    }
    if (deadline!==undefined && now()>=deadline) return {blocked:false,expired:true}
    if (!ready?.eligible) {
      if (isClientBlocker(ready?.code)) {
        const applied=db.blockClient(scope,{code:ready.code,client:entry.client,id:key()})
        return {blocked:true,applied,code:ready.code,client:entry.client}
      }
      const error=Error(ready?.reason || 'Pinned client unavailable for revalidation')
      error.transient=true
      return {blocked:false,unavailable:true,client:entry.client,error}
    }
    if (!ready.pin || pinDrifted(pinned,ready.pin)) {
      const applied=db.blockClient(scope,{code:'client-drift',client:entry.client,id:key()})
      return {blocked:true,applied,code:'client-drift',client:entry.client}
    }
  }
  return {blocked:false}
}

// A separate, empty file holds an OS-backed lock only. No task data, time
// leases, PID files or heartbeat renewal. Process death releases the lock.
export function acquireHost(root) {
  const lock=new DatabaseSync(join(root,'host.lock'))
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
    return ()=>lock.close()
  } catch (e) {
    lock.close()
    if (e.errcode===5) return null
    throw e
  }
}

// Bind on demand. Occupied ports and temporarily unavailable credentials are
// not remembered as permanent failures. Reading an existing original needs
// no new gateway and can proceed even during a listener outage.
export function appEndpoint(app,connect,onError) {
  let gateway
  async function ready() {
    if (!gateway) {
      try {gateway=await connect()} catch(e) {onError(e)}
    }
    return !!gateway
  }
  return {
    async notify(ticket) {
      if (!await ready()) return {type:'unavailable',id:key()}
      return app.notify(ticket)
    },
    async read(pending) {
      await ready()
      return app.read(pending)
    },
    close(){gateway?.close();return app.close?.()}
  }
}

// Drive for desktop can report only creation, while updating the pointer's
// timestamp when the actual contents arrive. Track the single active pointer.
// This checks local metadata only. No pointer bytes are read or trusted.
export function followPointer(folder,notify,interval=15000,reports=false){
  let current
  return ticket=>{
    if(current?.offer===ticket?.offer)return
    if(current)unwatchFile(current.file,current.change)
    current=null
    if(!ticket)return
    const file=join(folder,(reports?researchNames(ticket)[0]:resultName(ticket.offer))+'.gdoc')
    const change=(after,before)=>{
      if(current?.file===file && after.isFile() && before.isFile() && after.mtimeMs!==before.mtimeMs)
        notify(ticket,'mtime-'+Math.trunc(after.mtimeMs))
    }
    watchFile(file,{persistent:false,interval},change)
    current={offer:ticket.offer,file,change}
  }
}

export async function host(config,db,{onState=()=>{},onError=()=>{},signal,offline,inspect,env=process.env}={}) {
  const live=db.status().environment==='member'
  check(live ? !offline : offline?.fixture===true,'Separate test and member hosts')
  const inactive=s=>finalModes.has(s.mode) || !!s.blocker || (s.mode!=='ACTIVE' && !s.recheckDue)
  const initial=db.status()
  if (inactive(initial)) return initial
  const pins=live ? db.clientPins?.() : null
  if (live) validateClientPins(pins,config.clients)
  const boundSpec=spec=>{
    if (!live) return spec
    const pin=pins[spec.client]
    if (spec.pin!==undefined) check(jsonHash(spec.pin)===jsonHash(pin),'Pinned client mismatch')
    return pinnedClientSpec(spec,pin)
  }
  const codexEntry=config.clients.find(c=>c.client==='codex')
  const codexSpec=live && codexEntry ? boundSpec(codexEntry) : codexEntry
  const hasEmail=config.clients.some(c=>c.client==='gemini-email')
  const unlock=acquireHost(config.root)
  if (!unlock) {
    nudge(config)
    return {...db.status(),attached:true}
  }
  const ports={}, listeners=[]
  let wake,follow,stopped=false,validated=!live
  const changed=()=>{if (!stopped && !db.closed) wake?.()}
  const root=join(config.root,'turns')
  const watchFolder=(path,filter)=>{
    const w=watch(path,(_kind,name)=>{if (!stopped && (!name || filter(name))) changed()})
    w.on('error',onError)
    listeners.push(w)
  }
  const scopeFor=ticket=>{
    if (ticket) return ticket
    const cur=db.status(), p=db.pending()
    if (cur.mode==='ACTIVE' && p && !p.claimed && p.staged?.attempted===undefined) return p.ticket
    return {project:cur.project,run:cur.run,job:cur.job,revision:cur.revision,mode:cur.mode}
  }
  async function ensureValidated(ticket) {
    if (validated) return {ok:true}
    const cur=db.status()
    if (inactive(cur)) return {ok:false,stopped:true}
    const res=await revalidateLocalClients(config.clients,pins,db,scopeFor(ticket),
      {inspect:inspect??membership.inspectReady,env,deadline:cur.deadline})
    if (res.expired || res.blocked) return {ok:false,blocked:true}
    if (res.unavailable) return {ok:false,unavailable:true,error:res.error}
    if (inactive(db.status())) return {ok:false,stopped:true}
    validated=true
    return {ok:true}
  }
  try {
    const state=db.status()
    if (inactive(state)) return state
    if (live && !isInFlight(db,state)) {
      const checkResult=await ensureValidated()
      if (checkResult.unavailable) throw checkResult.error
      if (!checkResult.ok) return db.status()
    }
    mkdirSync(root,{recursive:true,mode:0o700})
    const wrapPort=port=>live ? {
      ...port,
      async notify(ticket) {
        if (!validated) {
          const v=await ensureValidated(ticket)
          if (!v.ok) {
            if (v.unavailable) return {type:'auth-required',id:key()}
            return
          }
        }
        return port.notify(ticket)
      },
      async read(pending) {
        if (!validated && !pending.claimed && pending.staged?.attempted===undefined &&
            pending.ticket.route==='gemini-email') {
          const v=await ensureValidated(pending.ticket)
          if (!v.ok) {
            if (v.unavailable) return {signal:{type:pending.staged?'unknown':'auth-required',id:key()}}
            return null
          }
        }
        return port.read(pending)
      }
    } : port
    for (const spec of config.clients) {
      if(spec.client==='gemini-email'){
        const raw=emailPort({db,spec,root,codex:codexSpec,...(inspect&&{inspect})},offline?.email)
        ports[spec.client]=wrapPort(raw)
        if(spec.syncedFolder){
          const hint=(ticket,id)=>{
            try{
              if(!stopped && !db.closed && db.signal(ticket,{type:'event',id}))changed()
            }catch(e){onError(e)}
          }
          const reports=db.status().protocol===2||spec.handoff==='research-files'
          follow=followPointer(spec.syncedFolder,hint,offline?.pointerInterval,reports)
          try{
            const w=watch(spec.syncedFolder,(_kind,name)=>{
              if(stopped || !name?.startsWith(reports?config.ref.project+'-R':'SFW4-') || db.closed)return
              try{
                const p=db.pending()
                if(!p||p.ticket.route!==spec.client)return
                if(reports?!researchNames(p.ticket).includes(name.replace(/\.md\.gdoc$/,'.md')):
                  !resultHint(p.ticket.offer,name))return
                hint(p.ticket,'directory-'+key())
              }catch(e){onError(e)}
            })
            w.on('error',onError)
            listeners.push(w)
          }catch(e){onError(e)}
        }
      }else if (spec.client==='gemini-app') {
        const {authorizedWorkspace}=await import('./google-workspace.mjs')
        const {geminiAppPort,startGateway}=await import('./gemini-app.mjs')
        const {driveEvents}=await import('../../connectors/drive-events.mjs')
        const google=live ? authorizedWorkspace(spec) : offline.google
        check(google,'Missing private storage')
        const proxySecret=live ? process.env.WAKE_PROXY_SECRET:offline.proxySecret
        const events=spec.driveWebhook && driveEvents({db,google,route:spec.client,
          address:spec.driveWebhook,proxySecret,changed,onError})
        const app=geminiAppPort({db,google,route:spec.client,onChange:changed,events})
        ports[spec.client]=wrapPort(appEndpoint(app,()=>startGateway({app,changed,port:spec.port,origin:spec.origin,
          proxySecret,events}),onError))
        if (spec.syncedFolder) {
          try {watchFolder(spec.syncedFolder,name=>name.startsWith('SFW3-'))} catch(e) {onError(e)}
        }
      } else {
        const raw=memberPort({db,root,spec:boundSpec(spec),onChange:changed,
          ...(inspect&&{inspect}),
          ...(hasEmail&&{confirm:ticket=>ports['gemini-email']?.confirm(ticket)})},offline)
        ports[spec.client]=wrapPort(raw)
      }
    }
    const driverDb=live ? {
      ...db,
      get closed(){return db.closed},
      status(){
        const s=db.status()
        return !validated && s.recheckDue ? {...s,recheckDue:false} : s
      }
    } : db
    const driver=researchDriver(driverDb,ports,{onError})
    let final
    for (;;) {
      final=await serve(driver,fn=>{
        wake=fn
        const w=watch(config.root,(_kind,name)=>{if (!stopped && (!name || name==='changed')) changed()})
        w.on('error',onError)
        return ()=>{wake=null;w.close()}
      },{signal,onState(s){
        if(follow){
          try{follow(s.mode==='ACTIVE' && !s.blocker && s.route==='gemini-email'?db.pending()?.ticket:null)}
          catch(e){onError(e)}
        }
        onState(s)
      }})
      if (!live || validated || signal?.aborted) break
      const actual=db.status()
      if (!actual.recheckDue) {final=actual;break}
      const v=await ensureValidated()
      if (!v.ok) {
        if (v.unavailable) throw v.error
        final=db.status()
        break
      }
    }
    if (final.mode!=='PAUSED') for (const p of Object.values(ports)) p.stop?.()
    return final
  } finally {
    stopped=true
    follow?.(null)
    for (const p of Object.values(ports)) p.detach?.()
    for (const w of listeners) w.close()
    try {for (const p of Object.values(ports)) await p.close?.()} finally {unlock()}
  }
}
