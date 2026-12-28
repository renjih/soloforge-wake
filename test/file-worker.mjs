// Offline process used by the study file fault drill. No network or accounts.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {existsSync,readFileSync,writeFileSync,appendFileSync} from 'node:fs'
import {openResearch} from '../src/wake.mjs'
import {host} from '../tools/study-host.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {workspaceMail} from '../tools/gemini-email.mjs'
import {researchArchive,researchNames,reportPath} from '../tools/research-files.mjs'
import {sha256} from '../src/research/files.mjs'
import {key} from '../src/runs/state.mjs'
import {peer} from './app-study.mjs'
import {collectRounds} from '../tools/round-files.mjs'

export const open=(root,run)=>openResearch(join(root,'file.wake.sqlite'),{project:'Fixture',run},{policy:reproducible})
const raw=path=>readFileSync(path,'utf8')
const log=(root,record)=>appendFileSync(join(root,'actions'),JSON.stringify(record)+'\n')
const mock=fileURLToPath(new URL('./fake-member.mjs',import.meta.url))

async function work(root,run){
  const db=open(root,run)
  const spec={client:'gemini-email',account:'owner@example.invalid',syncedFolder:root,handoff:'research-files'}
  const config={ref:{project:'Fixture',run},root,stateFile:join(root,'changed'),clients:[{client:'codex'},spec]}
  const questions=new Set()
  const store=join(root,'questions')
  if(existsSync(store))for(const x of JSON.parse(raw(store)))questions.add(x)
  const requests=new Map()
  const stopOnce=phase=>{
    const mark=join(root,phase)
    if(existsSync(mark))return
    writeFileSync(mark,'offline crash',{flag:'wx',flush:true})
    log(root,{phase,stage:db.status().stage,accepted:db.status().counts.accepted})
    process.exit(75)
  }
  const workspace=workspaceMail(spec,{call(tool,args){
    const p=db.pending()
    const item=join(root,'remote-'+p.ticket.offer)
    const name=existsSync(item)?raw(item):null,id='object-'+p.ticket.offer
    if(tool==='google_drive.search')return {results:name?[{title:name,id}]:[]}
    if(tool==='google_drive.get_file_metadata'&&args.fileId===id){
      const content=readFileSync(join(root,name))
      return {id,title:name,shared:false,mime_type:name.endsWith('.zip')?'application/zip':'text/markdown',
        permissions:[{role:'owner',type:'user',emailAddress:spec.account}],
        size:content.length,sha256_checksum:sha256(content),created_time:new Date(p.staged.attempted).toISOString(),
        modified_time:new Date(p.staged.attempted).toISOString()}
    }
    throw Error('Unexpected fixture action '+tool)
  }})
  const email={fixture:true,verify(){},close(){},original:workspace.original,
    input(ticket,req){requests.set(ticket.offer,req);return key()},
    submit(ticket,id,stage){
      const req=requests.get(ticket.offer)
      const answer=peer(req,questions)
      writeFileSync(store,JSON.stringify([...questions]))
      const names=researchNames(ticket)
      let name=names[0],bytes
      if(stage==='answer'){
        const archive=researchArchive(ticket,answer)
        name=archive.name
        bytes=archive.bytes
      }else{
        if(stage==='reverse')name=names[req.header.round===1?2:4]
        const header=answer.files.find(f=>f.name===reportPath(stage))?.text??'# Ready'
        const files=answer.files.filter(f=>f.name!==reportPath(stage))
        const trailer=JSON.stringify({final:true,offer:ticket.offer,answer:{...answer,files}})
        bytes=Buffer.from(header+'\r\nWAKE-BEGIN\r\n'+trailer+'\r\nWAKE-END')
      }
      const ref=join(root,'remote-'+ticket.offer)
      log(root,{stage,job:ticket.job,offer:ticket.offer,name,sha256:sha256(bytes)})
      writeFileSync(ref,name,{flag:'wx'})
      writeFileSync(join(root,name),bytes,{flag:'wx',flush:true})
      if(stage==='answer')stopOnce('after-save')
      return key()
    },
    sent(){throw Error('A completed file is already present')}
  }
  const wrapped={...db,get closed(){return db.closed},captureFile(ticket,receipt,evidence){
    const captured=db.captureFile(ticket,receipt,evidence)
    const snapshot=db.pending()?.staged
    if(snapshot?.suspect){
      if(!captured)stopOnce('after-suspect')
      else{
        // A remote file becoming unavailable after durable capture cannot
        // prevent the replacement process from admitting the exact bytes.
        writeFileSync(join(root,'remote-'+ticket.offer),'unavailable')
        stopOnce('after-capture')
      }
    }
    return captured
  },process(){
    const result=db.process()
    if(db.status().counts.accepted===1&&db.status().stage==='plan')stopOnce('after-accept')
    if(db.status().mode==='COMPLETE')stopOnce('after-complete')
    return result
  }}
  const offline={fixture:true,email,inspect:()=>({eligible:true}),command:(_spec,_path,stdin)=>({
    file:process.execPath,args:[mock,'codex',join(root,'ledger')],stdin})}
  let projected=0
  try{
    const result=await host(config,wrapped,{offline,onError:e=>{throw e},onState:s=>{
      if(s.counts.accepted>projected)projected+=collectRounds(db,root,projected).length
    }})
    if(result.mode!=='COMPLETE'||projected!==2)throw Error('Unfinished test '+result.mode)
  }finally{db.close()}
}
if(import.meta.main)await work(...process.argv.slice(2))
