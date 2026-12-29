import {watch,watchFile,unwatchFile,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {researchDriver,serve} from '../src/research/driver.mjs'
import {memberPort} from './member-port.mjs'
import {emailPort,resultHint,resultName} from './gemini-email.mjs'
import {researchNames} from './research-files.mjs'
import {key} from '../src/shared/key.mjs'
import {requireThat as check} from '../src/research/files.mjs'

export function nudge(config) {
  writeFileSync(config.stateFile,key(),{mode:0o600})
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

export async function host(config,db,{onState=()=>{},onError=()=>{},signal,offline}={}) {
  const live=db.status().environment==='member'
  check(live ? !offline : offline?.fixture===true,'Separate test and member hosts')
  const unlock=acquireHost(config.root)
  if (!unlock) {
    nudge(config)
    return {...db.status(),attached:true}
  }
  const ports={}, listeners=[]
  let wake,follow
  const changed=()=>wake?.()
  const root=join(config.root,'turns')
  const watchFolder=(path,filter)=>{
    const w=watch(path,(_kind,name)=>{if (!name || filter(name)) changed()})
    w.on('error',onError)
    listeners.push(w)
  }
  try {
    mkdirSync(root,{recursive:true,mode:0o700})
    for (const spec of config.clients) {
      if(spec.client==='gemini-email'){
        ports[spec.client]=emailPort({db,spec,root},offline?.email)
        if(spec.syncedFolder){
          const hint=(ticket,id)=>{
            try{
              if(!db.closed&&db.signal(ticket,{type:'event',id}))changed()
            }catch(e){onError(e)}
          }
          const reports=db.status().protocol===2||spec.handoff==='research-files'
          follow=followPointer(spec.syncedFolder,hint,offline?.pointerInterval,reports)
          try{
            const w=watch(spec.syncedFolder,(_kind,name)=>{
              if(!name?.startsWith(reports?config.ref.project+'-R':'SFW4-')||db.closed)return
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
        const {driveEvents}=await import('./drive-events.mjs')
        const google=live ? authorizedWorkspace(spec) : offline.google
        check(google,'Missing private storage')
        const proxySecret=live ? process.env.WAKE_PROXY_SECRET:offline.proxySecret
        const events=spec.driveWebhook && driveEvents({db,google,route:spec.client,
          address:spec.driveWebhook,proxySecret,changed,onError})
        const app=geminiAppPort({db,google,route:spec.client,onChange:changed,events})
        ports[spec.client]=appEndpoint(app,()=>startGateway({app,changed,port:spec.port,origin:spec.origin,
          proxySecret,events}),onError)
        if (spec.syncedFolder) {
          try {watchFolder(spec.syncedFolder,name=>name.startsWith('SFW3-'))} catch(e) {onError(e)}
        }
      } else ports[spec.client]=memberPort({db,root,spec,onChange:changed,
        confirm:ticket=>ports['gemini-email']?.confirm(ticket)},offline)
    }
    const driver=researchDriver(db,ports,{onError})
    const final=await serve(driver,fn=>{
      wake=fn
      watchFolder(config.root,name=>name==='changed')
      return ()=>{wake=null}
    },{signal,onState(s){
      if(follow){
        try{follow(s.mode==='ACTIVE'&&s.route==='gemini-email'?db.pending()?.ticket:null)}
        catch(e){onError(e)}
      }
      onState(s)
    }})
    if (final.mode!=='PAUSED') for (const p of Object.values(ports)) p.stop?.()
    return final
  } finally {
    follow?.(null)
    for (const p of Object.values(ports)) p.detach?.()
    for (const w of listeners) w.close()
    try {for (const p of Object.values(ports)) await p.close?.()} finally {unlock()}
  }
}
