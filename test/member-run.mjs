import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {existsSync,writeFileSync,unlinkSync} from 'node:fs'
import {memberPort} from '../tools/member-port.mjs'
import {commandFor} from '../tools/membership.mjs'
import {openResearch} from '../src/wake.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {researchDriver,serve} from '../src/research/driver.mjs'
import {settings} from './research-fixture.mjs'

export function session(folder,ref,{fault,delay=0,crash,preflight=()=>({eligible:true})}={}) {
  let notify
  const listen=cb=>{notify=cb;return ()=>{notify=null}}
  const db=openResearch(join(folder,'run.wake.sqlite'),ref,{policy:reproducible})
  const ledger=join(folder,'calls.ndjson')
  function terminateOnce() {
    const path=join(folder,'failure.injected')
    if (existsSync(path)) return
    writeFileSync(path,crash,{flag:'wx'})
    if (crash==='clean-exit') process.exit(0)
    process.kill(process.pid,'SIGKILL')
  }
  const open=cap=>db.start(settings(Date.now(),{cap, routes:{host:['codex'],peer:['agy']},
    recoveryMs:450, pickupMs:300}))
  const launch=async()=>{
    let gates=0
    const issuing={...db,claimed(ticket,options){
      if (crash==='pre-input' && db.status().stage==='answer' && ++gates===2) terminateOnce()
      return db.claimed(ticket,options)
    }}
    const create=(client)=>memberPort({db:issuing,root:join(folder,'records'),spec:
      {client,model:client==='agy'?'gemini-test':null},
      onChange:(ticket,source)=>{
        const status=db.status()
        if (crash==='output' && status.stage==='answer' && ticket.job===status.job &&
            ['output','closed'].includes(source)) terminateOnce()
        if (crash==='marker-loss' && status.stage==='answer' && ticket.job===status.job &&
            !existsSync(join(folder,'failure.injected'))) {
          const dir=join(folder,'records',ticket.offer)
          unlinkSync(join(dir,'release'))
          writeFileSync(join(dir,'not-started'),'deliberately stale')
          terminateOnce()
        }
        notify?.()
      }}, {fixture:true,inspect:preflight,command:(spec,filename,payload,request)=>{
        const {stdin}=commandFor(spec,filename,payload)
        const args=[fileURLToPath(new URL('fake-member.mjs',import.meta.url)),client,ledger,
          fault??'',String(request.header.stage==='answer' ? delay:0)]
        return {file:process.execPath,args,stdin}
      }})
    const ports={codex:create('codex'),agy:create('agy')}
    const crashable={...db,
      receive(ticket,response) {
        const saved=db.receive(ticket,response)
        if (crash==='received' && db.status().stage==='answer') terminateOnce()
        return saved
      },
      process() {
        const result=db.process()
        const s=db.status()
        const stage={review:'reverse',decision:'plan','clean-exit':'plan'}[crash]
        if (stage && s.stage===stage && s.round===(crash==='review'?1:2)) terminateOnce()
        return result
      }
    }
    const driver=researchDriver(crashable,ports,{onError:e=>{throw e}})
    try {return await serve(driver,listen)}
    finally {for (const port of Object.values(ports)) port.stop()}
  }
  return {db,open,launch,ledger}
}

if (import.meta.main) {
  const [folder,run,crash]=process.argv.slice(2)
  const a=session(folder,{project:'Test',run},{crash})
  try {console.log(JSON.stringify(await a.launch()))} finally {a.db.close()}
}
