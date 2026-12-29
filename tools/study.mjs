import {fileURLToPath} from 'node:url'
import {parseStudy,inspectApp} from './study-config.mjs'
import {inspectReady} from './membership.mjs'
import {connectedApps} from './connected-apps.mjs'
import {workspaceMail} from './gemini-email.mjs'
import {dirname} from 'node:path'
import {acquireHost,host,nudge} from './study-host.mjs'
import {readFileSync} from 'node:fs'
import {exportStudy} from './export-study.mjs'
import {roundBundle} from './round-bundle.mjs'
import {collectRounds,finishCollections} from './round-files.mjs'
import {fileHistory} from './file-history.mjs'
import {supervise,runnable} from './supervisor.mjs'
import {requireThat as check} from '../src/research/files.mjs'
import {key} from '../src/shared/key.mjs'

const self=fileURLToPath(import.meta.url)
function print(data) { console.log(JSON.stringify(data)) }
export async function main([action,filename,...args]) {
  if (action==='key') return {run:key()}
  if (action==='doctor') {
    const endpoints=filename ? parseStudy(filename).clients :
      [{client:'codex'},{client:'agy',model:'gemini-4-neon-high'}]
    const clients=await Promise.all(endpoints.map(x=>x.client==='gemini-app' ?
      inspectApp(x) : x.client==='gemini-email'?{client:x.client,externalChecks:'not attempted',
        channelConfigured:x.channelEnabled,executionVerified:false}:inspectReady(x)))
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
      const g=workspaceMail(email,await connectedApps(dirname(config.file)))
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
    const gateway=await startGateway({port:app.port,origin:app.origin,proxySecret:process.env.WAKE_PROXY_SECRET,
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
    print(config.create(args[1]))
  }
  const db=config.open()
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
      if (!runnable(state)) return state
      let prior,collected=0
      const collect=db.status().protocol===2||config.clients.some(c=>c.handoff==='research-files')
      return await host(config,db,{onState:s=>{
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
    if (action==='resume' && state.mode==='PAUSED') db.control('resume')
    if (action==='resume' && state.mode==='HOLD' && !state.recheckDue) db.recoverReview()
    if (action==='revise') {
      check(args.length===6 && args[0]==='--job' && args[2]==='--kind' && args[4]==='--reason',
        'Specify the held job, revision or rerun and reason')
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
