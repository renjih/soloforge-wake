import {mkdirSync,readFileSync,lstatSync,realpathSync,existsSync} from 'node:fs'
import {dirname,join,resolve,relative,isAbsolute} from 'node:path'
import {jsonHash,requireThat as check,describe} from '../src/research/files.mjs'
import {validId} from '../src/research/flow.mjs'
import {openResearch} from '../src/wake.mjs'
import {reproducible} from './reproduction.mjs'
import {checkMailboxes} from './google-workspace.mjs'
import {unpack,zipLimit} from './study-zip.mjs'

export function inspectApp(spec,env=process.env) {
  const available=path=>existsSync(path) && lstatSync(path).isFile()
  return {client:'gemini-app',senderGrantPresent:available(spec.senderGrant),
    receiverGrantPresent:available(spec.receiverGrant),
    gatewaySecretPresent:Buffer.byteLength(env.WAKE_PROXY_SECRET??'')>=32,
    syncFolderPresent:spec.syncedFolder?existsSync(spec.syncedFolder):null,
    drivePushConfigured:!!spec.driveWebhook,
    externalChecks:'not attempted',subscriptionVerified:false,executionVerified:false}
}

export function parseStudy(filename) {
  const file=realpathSync(filename)
  let config
  try {config=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))}
  catch {throw Error('Cannot load private study configuration')}
  const {project,run,cap,durationMinutes,wrapMinutes=0,brief,clients}=config
  check(validId(project) && /^[A-F0-9]{20}$/.test(run) && Number.isInteger(cap) &&
    cap>0 && cap<=30 && Number.isInteger(durationMinutes) && durationMinutes>0 &&
    durationMinutes<=1440 && Number.isInteger(wrapMinutes) && wrapMinutes>=0 &&
    durationMinutes>wrapMinutes,'Use a fresh run and bounded authorization')
  check(config.funding==='included-quota-only' && Array.isArray(clients) && clients.length>=2 &&
    clients[0].client==='codex' && clients.slice(1).every(s=>['gemini-app','gemini-email','agy'].includes(s.client)) &&
    new Set(clients.map(s=>s.client)).size===clients.length,'Unsupported membership binding')
  for (const entry of clients) {
    if(entry.client==='gemini-email'){
      check(entry.handoff===undefined||entry.handoff==='research-files'&&project.length<=79,
        'Unsupported file handoff')
      check(clients.length===2&&typeof entry.account==='string'&&/^[a-z0-9.]+@gmail\.com$/.test(entry.account)&&
        typeof entry.mailLink==='string'&&/^link_[A-Za-z0-9_-]+$/.test(entry.mailLink)&&
        (!entry.syncedFolder||isAbsolute(entry.syncedFolder))&&
        entry.channelEnabled===true,'Pin one personal Email with Gemini account')
    }else if (entry.client==='gemini-app') {
      checkMailboxes(entry)
      check(Number.isInteger(entry.port) && entry.port>0 && entry.port<=65535 &&
        ['sender','receiver','folder','senderGrant','receiverGrant'].every(k=>typeof entry[k]==='string' && entry[k]) &&
        isAbsolute(entry.senderGrant) && isAbsolute(entry.receiverGrant) &&
        (!entry.driveWebhook || (entry.origin && entry.driveWebhook===entry.origin+'/drive')) &&
        (!entry.syncedFolder || isAbsolute(entry.syncedFolder)) &&
        (!entry.origin || (new URL(entry.origin).protocol==='https:' && new URL(entry.origin).origin===entry.origin)),
        'Invalid App binding')
    } else {
      const ok=entry.client==='agy'? /^gemini-[a-z0-9-]+$/.test(entry.model) :
        entry.model===undefined || /^gpt-[a-z0-9.-]+$/.test(entry.model)
      check(ok,'Pin an authorized member model')
    }
  }
  const root=join(dirname(file),'.wake',run)
  const path=join(root,'study.wake.sqlite')
  const ref={project,run}
  const routes={host:['codex'],peer:clients.slice(1).map(s=>s.client)}
  const binding=jsonHash(config)
  const stateFile=join(root,'changed')
  check(config.autoRepair===undefined||typeof config.autoRepair==='boolean','Invalid automatic repair selection')
  function initial(at=Date.now()) {
    const inputs=config.inputs??[]
    check(Array.isArray(inputs),'Invalid study inputs')
    const privateFiles=[file,...clients.filter(x=>x.client==='gemini-app')
      .flatMap(x=>[x.senderGrant,x.receiverGrant])].map(p=>existsSync(p)?realpathSync(p):resolve(p))
    const archives=[]
    const files=inputs.flatMap(({name,path:source,unpack:expand})=>{
      const absolute=realpathSync(resolve(dirname(file),source))
      const rel=relative(dirname(file),absolute)
      const info=lstatSync(absolute)
      check(!rel.startsWith('..') && !isAbsolute(rel) && !rel.split(/[\\/]/).some(p=>p.toLowerCase()==='.wake') &&
        !privateFiles.some(p=>relative(p,absolute)==='') && info.isFile() && info.nlink===1,
        'Only use dedicated study inputs next to the private configuration')
      if(expand===undefined)return [{name,base64:readFileSync(absolute).toString('base64')}]
      check(expand===true&&/\.zip$/i.test(name)&&info.size<=zipLimit,'Use a bounded ZIP input')
      const raw=readFileSync(absolute)
      archives.push({name,base64:raw.toString('base64')})
      return unpack(raw).map(f=>({...f,name:name.slice(0,-4)+'/'+f.name}))
    })
    describe(archives)
    describe(files)
    const deadline=at+durationMinutes*60000
    reproducible.init(brief)
    return {brief,routes,cap,deadline,cutoff:deadline-wrapMinutes*60000,binding,
      autoRepair:config.autoRepair??routes.peer[0]==='gemini-email',
      ...(routes.peer[0]==='gemini-email'&&{pickupMs:45000,recoveryMs:30000}),
      environment:'member',files,...(archives.length&&{archives})}
  }
  function create(authorized) {
    check(authorized===run && run!=='00000000000000000000' && !existsSync(root),'Authorize exactly one new run')
    const settings=initial()
    mkdirSync(dirname(root),{recursive:true,mode:0o700})
    mkdirSync(root,{mode:0o700})
    const db=openResearch(path,ref,{policy:reproducible})
    try {return db.start(settings)} finally {db.close()}
  }
  function open() {
    check(existsSync(path) && lstatSync(path).isFile() && lstatSync(path).nlink===1 &&
      !lstatSync(root).isSymbolicLink(),'Missing private run database')
    const db=openResearch(path,ref,{policy:reproducible})
    try {
      const s=db.status()
      check(s.binding===binding && s.environment==='member','Study configuration changed')
      return db
    } catch(e) {db.close();throw e}
  }
  return {file,root,ref,clients,stateFile,create,open,initial}
}
