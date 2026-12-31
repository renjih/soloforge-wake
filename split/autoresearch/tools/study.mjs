import {fileURLToPath} from 'node:url'
import {parseStudy,inspectApp} from './study-config.mjs'
import * as membership from '../../connectors/membership.mjs'
import {connectedApps} from '../../connectors/connected-apps.mjs'
import {workspaceMail} from './gemini-email.mjs'
import {dirname} from 'node:path'
import {acquireHost,host,isInFlight,nudge,pinnedClientSpec,revalidateLocalClients} from './study-host.mjs'
import {readFileSync} from 'node:fs'
import {exportStudy} from './export-study.mjs'
import {roundBundle} from './round-bundle.mjs'
import {collectRounds,finishCollections} from './round-files.mjs'
import {fileHistory} from './file-history.mjs'
import {supervise,runnable} from './supervisor.mjs'
import {requireThat as check} from '../../wake/files.mjs'
import {finalModes} from '../src/research/flow.mjs'
import {clientBlockerMessage,pinDrifted,sanitizePinSummary,validateClientPin} from '../../connectors/pin-record.mjs'
import {key} from '../../wake/key.mjs'

const self=fileURLToPath(import.meta.url)
function print(data) { console.log(JSON.stringify(data)) }
const sameSnapshot=(before,after,at=Date.now())=>
  !finalModes.has(after.mode) && !after.blocker &&
  after.mode===before.mode && after.job===before.job && after.revision===before.revision &&
  at<after.deadline && (before.mode!=='HOLD' || before.recheckDue || at<after.cutoff)
function sanitizeInspectResult(result, pinned=false) {
  if (!result || typeof result!=='object') return {eligible:false,executionVerified:false}
  const {pin}=result
  return {
    eligible:Boolean(result.eligible),
    ...(result.client!==undefined&&{client:result.client}),
    ...(result.model!==undefined&&{model:result.model}),
    ...(result.status!==undefined&&{status:result.status}),
    ...(result.source!==undefined&&{source:result.source}),
    ...(result.code!==undefined&&{code:result.code}),
    ...(result.reason!==undefined&&{reason:result.reason}),
    executionVerified:false,
    ...(pinned&&{pinned:true}),
    ...(pin&&typeof pin==='object'&&{pin:sanitizePinSummary(pin)})
  }
}
export async function main([action,filename,...args], opts={}) {
  const inspect=opts.inspect ?? membership.inspectReady
  const connectApps=opts.connectedApps ?? connectedApps
  const env=opts.env ?? process.env
  if (action==='key') return {run:key()}
  if (action==='doctor') {
    if (!filename) {
      const codexRaw=await inspect({client:'codex'},env)
      let codex
      if (codexRaw?.eligible && (inspect===membership.inspectReady || codexRaw.pin!==undefined)) {
        try {
          validateClientPin('codex',codexRaw.pin)
          codex=sanitizeInspectResult(codexRaw)
        } catch (e) {
          codex={client:'codex',eligible:false,reason:e.message,executionVerified:false}
        }
      } else codex=sanitizeInspectResult(codexRaw)
      const agy={client:'agy',eligible:false,status:'pending',model:'pending',
        reason:'Model selection pending in private study configuration',executionVerified:false}
      return {clients:[codex,agy],modelTurns:0,messages:0}
    }
    const config=parseStudy(filename)
    const saved=config.savedPins()
    const clients=await Promise.all(config.clients.map(async x=>{
      if (x.client==='gemini-app') return inspectApp(x,env)
      if (x.client==='gemini-email') return {client:x.client,externalChecks:'not attempted',
        channelConfigured:x.channelEnabled,executionVerified:false}
      if (saved.exists) {
        const pinned=saved.pins?.[x.client]
        if (!pinned) return {client:x.client,eligible:false,code:'unpinned-grant',
          reason:'Legacy grant has no pinned client identity; authorize a new run',executionVerified:false}
        const res=await inspect(pinnedClientSpec(x,pinned),env)
        if (res?.eligible && (!res.pin || pinDrifted(pinned,res.pin)))
          return {client:x.client,eligible:false,code:'client-drift',
            reason:clientBlockerMessage('client-drift'),pinned:true,executionVerified:false}
        return sanitizeInspectResult(res,true)
      }
      const res=await inspect(x,env)
      if (res?.eligible) {
        try {validateClientPin(x.client,res.pin,x)} catch (e) {
          return {client:x.client,eligible:false,reason:e.message,executionVerified:false}
        }
      }
      return sanitizeInspectResult(res)
    }))
    return {clients,modelTurns:0,messages:0}
  }
  check(filename,'See docs/research.md for commands')
  if (action==='inspect-legacy') {
    const {inspectWeb}=await import('./legacy-evidence.mjs')
    return inspectWeb(JSON.parse(readFileSync(filename,'utf8')))
  }
  const config=parseStudy(filename)
  if (action==='discover' || action==='check-storage') {
    const email=config.clients.find(c=>c.client==='gemini-email')
    if(action==='check-storage'&&email){
      const codex=config.clients.find(c=>c.client==='codex')
      check(codex,'Missing Codex binding')
      const saved=config.savedPins()
      let pinnedCodex
      if (saved.exists) {
        check(saved.pins?.codex,'Legacy grant has no pinned client identity; authorize a new run')
        pinnedCodex=pinnedClientSpec(codex,saved.pins.codex)
        const ready=await inspect(pinnedCodex,env)
        if (!ready?.eligible) {
          const e=Error(ready?.reason || 'Pinned Codex client unavailable')
          if (ready?.code) e.code=ready.code
          throw e
        }
        if (!ready.pin || pinDrifted(saved.pins.codex,ready.pin)) {
          const e=Error(clientBlockerMessage('client-drift'))
          e.code='client-drift'
          throw e
        }
      } else {
        const ready=await inspect(codex,env)
        if (!ready?.eligible) {
          const e=Error(ready?.reason || 'Codex client unavailable')
          if (ready?.code) e.code=ready.code
          throw e
        }
        pinnedCodex=pinnedClientSpec(codex,ready.pin)
      }
      const g=workspaceMail(email,await connectApps(dirname(config.file),pinnedCodex))
      try{
        await g.verify()
        return {profilesMatched:2,modelTurns:0,messages:0,executionVerified:false}
      }finally{g.close()}
    }
    const app=config.clients.find(c=>c.client==='gemini-app')
    check(app,'No App route configured')
    if (action==='check-storage') {
      const {authorizedWorkspace}=await import('./google-workspace.mjs')
      await authorizedWorkspace(app).verify()
      return {profilesMatched:2,privateFolderVerified:true,subscriptionVerified:false,
        executionVerified:false,modelTurns:0,messages:0,subscriptionsCreated:0}
    }
    const {startGateway}=await import('./gemini-app.mjs')
    const gateway=await startGateway({port:app.port,origin:app.origin,proxySecret:env.WAKE_PROXY_SECRET,
      app:{pickup:()=>null},changed:()=>{}})
    print({mode:'DISCOVERY_ONLY',port:gateway.port,researchAccess:false})
    await new Promise(resolve=>process.once('SIGINT',resolve))
    gateway.close()
    return {mode:'CLOSED'}
  }
  if (action==='validate') {
    const s=config.initial()
    return {configuration:'valid',inputs:s.files.length,routes:s.routes,executionVerified:false}
  }
  if (action==='start') {
    check(args.length===2 && args[0]==='--authorize','Missing run authorization')
    print(await config.create(args[1],{inspect,env}))
  }
  const db=config.open({readOnly:action==='audit'})
  const state=db.status()
  try {
    if (action==='status') return state
    if (action==='handoffs') return fileHistory(db.audit())
    if (action==='collect') return {rounds:collectRounds(db,config.root)}
    if (action==='export') return exportStudy(db,args[0])
    if (action==='bundle' || action==='verify-bundle') {
      check(args.length===2,'Specify an accepted round and a private .zip filename')
      return roundBundle(db,Number(args[0]),args[1],action==='verify-bundle')
    }
    if (action==='audit') {
      const evidence=db.audit()
      return {jobs:evidence.jobs.length,logEvents:evidence.log.length,
        verified:'stored bytes and manifests',environment:state.environment}
    }
    if (action==='pause' || action==='stop') {
      db.control(action)
      nudge(config)
      return db.status()
    }
    if (action==='worker') {
      if (!runnable(state) || state.blocker) return state
      const pins=db.clientPins()
      check(pins,'Legacy grant has no pinned client identity; authorize a new run')
      let prior,collected=0
      const collect=db.status().protocol===2||config.clients.some(c=>c.handoff==='research-files')
      return await host(config,db,{inspect,env,onState:s=>{
        if(collect&&s.counts.accepted>collected){
          try{
            collected+=collectRounds(db,config.root,collected).length
          }catch{
            console.error('Local round projection unavailable. Preserve the database and retry collect.')
          }
        }
        if (s.revision!==prior) print({mode:s.mode,round:s.round,phase:s.phase,stage:s.stage,
          accepted:s.counts.accepted,due:s.due})
        prior=s.revision
      },onError:()=>console.error('Transport readback pending. No new authorization issued.')})
    }
    if (action==='resume') {
      if (finalModes.has(state.mode) || state.blocker) return finishCollections(config,db)
      const pins=db.clientPins()
      check(pins,'Legacy grant has no pinned client identity; authorize a new run')
      if (state.mode==='HOLD' && !state.recheckDue && Date.now()>=state.cutoff)
        return finishCollections(config,db)
      if (state.mode==='PAUSED' || state.mode==='HOLD' || (state.mode==='ACTIVE' && !isInFlight(db,state))) {
        const p=state.mode==='ACTIVE' ? db.pending() : null
        const scope=p && !p.claimed && p.staged?.attempted===undefined
          ? p.ticket
          : {project:config.ref.project,run:config.ref.run,job:state.job,
              revision:state.revision,mode:state.mode}
        const verified=await revalidateLocalClients(config.clients,pins,db,scope,
          {inspect,env,deadline:state.deadline})
        if (verified.expired || verified.blocked) return finishCollections(config,db)
        if (verified.unavailable) throw verified.error
        const fresh=db.status()
        if (!sameSnapshot(state,fresh)) return finishCollections(config,db)
        if (fresh.mode==='PAUSED') db.control('resume')
        if (fresh.mode==='HOLD' && !fresh.recheckDue) db.recoverReview()
      }
    }
    if (action==='revise') {
      check(args.length===6 && args[0]==='--job' && args[2]==='--kind' && args[4]==='--reason',
        'Specify the held job, revision or rerun and reason')
      check(!finalModes.has(state.mode),'No matching hold')
      check(!state.blocker,'Client blocker prevents revision under this grant')
      const pins=db.clientPins()
      check(pins,'Legacy grant has no pinned client identity; authorize a new run')
      check(state.mode==='HOLD' && Date.now()<state.cutoff,'No matching hold')
      const scope={project:config.ref.project,run:config.ref.run,job:state.job,
        revision:state.revision,mode:state.mode}
      const verified=await revalidateLocalClients(config.clients,pins,db,scope,
        {inspect,env,deadline:state.deadline})
      if (verified.expired) check(false,'No matching hold')
      if (verified.blocked) {
        const fresh=db.status()
        if (verified.applied || fresh.blocker) {
          const code=verified.applied ? verified.code : fresh.blocker.code
          const e=Error(clientBlockerMessage(code))
          e.code=code
          throw e
        }
        check(false,'No matching hold')
      }
      if (verified.unavailable) throw verified.error
      const fresh=db.status()
      check(!fresh.blocker,'Client blocker prevents revision under this grant')
      check(fresh.mode===state.mode && fresh.job===state.job && fresh.revision===state.revision &&
        Date.now()<fresh.cutoff && Date.now()<fresh.deadline,'No matching hold')
      db.revise({job:args[1],kind:args[3],reason:args[5]})
    }
    check(['start','resume','revise'].includes(action),'Unknown action')
    if (!runnable(db.status())) return finishCollections(config,db)
  } finally {db.close()}
  const exit=await supervise({entry:self,args:['worker',config.file],deadline:state.deadline,
    readState(){
      const unlock=acquireHost(config.root)
      if (!unlock) return null
      try {
        const db=config.open()
        try {return db.status()} finally {db.close()}
      } finally {unlock()}
    },
    onRestart:({delay})=>console.error('Host exited. Recovering from durable work in '+delay+' ms.')})
  const reopened=config.open()
  try {return {...finishCollections(config,reopened),workerExit:exit.reason}} finally {reopened.close()}
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(print).catch(e=>{
    const message=e.code ? 'Study command failed ('+e.code+')' : e.message
    console.error(message)
    process.exitCode=1
  })
}
