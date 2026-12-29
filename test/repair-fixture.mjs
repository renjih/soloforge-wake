// Offline transport with one isolated database, a virtual clock and the actual
// submission reader. All writes and both participants are local test doubles.
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {openResearch} from '../src/wake.mjs'
import {key} from '../src/runs/state.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {settings} from './research-fixture.mjs'
import {control} from './control-workloads.mjs'
import {parseOriginal} from '../tools/turn-protocol.mjs'
import {emailPort,workspaceMail,resultName} from '../tools/gemini-email.mjs'
import {researchNames,reportPath} from '../tools/research-files.mjs'
import {reproducible,evaluate} from '../tools/reproduction.mjs'

export function answerFor({header}){
  const {details,stage,actor,challenge,round}=header
  const data={},files=[],item=control(details.projectRound??round,stage)
  for(const field of details.requiredFields??[])data[field]=stage+' '+field
  if(stage==='plan')data.question=item.question
  if(details.verdicts)data.verdict=details.verdicts[0]
  if(details.route?.required){
    data.route=Object.fromEntries(details.route.required.map(field=>[field,stage+' '+round+' '+field]))
    if(stage==='decide')data.route.response='Response to the peer route for group ending '+round
  }
  for(const prefix of details.requiredFilePrefixes??[]){
    const name=prefix.endsWith('report')?prefix+'.md':prefix
    let text=actor+' '+stage+' '+name+'\nA passage to review.'
    if(name==='question/task.md')text=item.question
    if(name.endsWith('cases.json'))text=JSON.stringify(item.rows)
    if(name.endsWith('main.js'))text=item.source
    if(name.endsWith('expected.json'))text=JSON.stringify(item.expected)
    if(name.endsWith('holdout.json')){
      const cases=[[42,-39,6,-2,0],[1],[-9,-8,-7,-6],[-6,9,-6,9],[6,6,6,6]]
      text=JSON.stringify({cases,expected:evaluate(item.source,cases)})
    }
    files.push({name,text})
  }
  return {challenge,hold:'',data,files}
}

export function simulated(t,{handoff='research-files',edit=()=>{},change=bytes=>bytes,beforeRecheck,
    protocol,validation,history,brief,files,autoRepair=true,beforeRelease,cutoff=3600000,cap=1,
    onError=e=>{throw e},alterHost=()=>{}}={}){
  const folder=mkdtempSync(join(tmpdir(),'recovery '))
  const run=key(),ref={project:'Fixture',run}
  let at=Date.now(),db,reader,driver,reads=0,shared=false
  const now=()=>at,advance=ms=>{at+=ms}
  const docs=new Map(),requests=new Map(),sends=[],account='owner@example.invalid'
  const spec={client:'gemini-email',account,handoff:handoff||undefined}
  const current=()=>docs.get(db.pending()?.ticket.offer)
  const api={async call(tool,args){
    const f=[...docs.values()].find(file=>args.special_filter_query_str?.includes("'"+file.name+"'")||
      args.fileId===file.id||args.document_id===file.id||args.url?.includes('/'+file.id+'/'))
    if(tool==='google_drive.search'){
      reads++
      return {results:f?[{title:f.name,id:f.id}]:[]}
    }
    if(tool==='google_drive.get_file_metadata'&&args.fileId===f.id)
      return {title:f.name,id:f.id,shared,permissions:[{type:'user',role:'owner',emailAddress:account}],
        mime_type:'application/vnd.google-apps.document',created_time:f.created,modified_time:f.created}
    if(tool==='google_drive.get_document')return {documentId:f.id,revisionId:f.version}
    if(tool==='google_drive.fetch')return {b64_string:f.bytes.toString('base64')}
    throw Error('Unexpected operation '+tool)
  }}
  function bind(first=false){
    db=openResearch(join(folder,'case.wake.sqlite'),ref,{policy:reproducible,now})
    if(first)db.start(settings(at,{autoRepair,protocol,validation,history,...(brief&&{brief}),...(files&&{files}),
      cap,deadline:at+cutoff+10000,cutoff:at+cutoff,
      routes:{host:['codex'],peer:['gemini-email']},pickupMs:250,recoveryMs:500}))
    const g=workspaceMail(spec,api)
    const email={fixture:true,verify(){},close(){},original:g.original,
      input(ticket,req){requests.set(ticket.offer,req);beforeRelease?.(req,docs,db);return key()},
      submit(ticket){
        const req=requests.get(ticket.offer),h=req.header
        const answer=answerFor(req)
        edit(answer,req)
        const path=reportPath(h.stage)
        const body=answer.files.find(f=>f.name===path)?.text??'# Ready'
        if(handoff&&!protocol)answer.files=answer.files.filter(f=>f.name!==path)
        const control=JSON.stringify({final:true,offer:ticket.offer,answer})
        const raw=protocol?sections(ticket,answer):handoff?body+'\nWAKE-BEGIN\n'+control+'\nWAKE-END':control
        const bytes=change(Buffer.from(raw),req,ticket)
        const name=handoff?researchNames(ticket)[0]:resultName(ticket.offer)
        assert(!docs.has(ticket.offer))
        docs.set(ticket.offer,{id:key(),name,bytes,correct:Buffer.from(raw),created:new Date(at).toISOString(),version:key()})
        sends.push(h.id)
        return key()
      },
      sent(){throw Error('Pending offer must not be resubmitted')}}
    reader=emailPort({db,spec,now},email)
    const host={async notify(ticket){
      if(protocol)beforeRelease?.({header:{stage:ticket.job.split(':')[2]}},docs,db)
      const proof=await reader.confirm(ticket)
      if(proof===false)return
      const claim=db.take(ticket,'fixture',proof)
      requests.set(ticket.offer,claim.request)
    },read(p){
      if(!p.claimed)return now()<p.due?null:{proof:{kind:'undelivered',id:key()}}
      const req=requests.get(p.ticket.offer)
      const answer=answerFor(req)
      alterHost(answer,req)
      const raw=JSON.stringify(answer)
      const receipt=parseOriginal(req,{source:'execution-log',id:key(),execution:key(),raw})
      receipt.original={bytes:Buffer.from(raw)}
      return {receipt}
    }}
    const controller=beforeRecheck?{...db,autoRecheck(){
      beforeRecheck(db)
      return db.autoRecheck()
    }}:db
    driver=researchDriver(controller,{codex:host,'gemini-email':reader},{now,onError})
  }
  bind(true)
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true})})
  const until=async done=>{
    for(let n=0;n<120*cap;n++){
      const s=await driver.wake()
      if(done(s))return s
      if(s.mode!=='ACTIVE')throw Error('Unexpected stop '+s.mode+' '+s.hold)
      advance(Math.max(1,s.due-at))
    }
    throw Error('Unbounded recovery')
  }
  return {folder,now,advance,get db(){return db},current,requests,sends,until,docs,
    get reads(){return reads},set shared(v){shared=v},
    reopen(){db.close();bind()},read(){return reader.read(db.pending())},
    finish:()=>until(s=>s.mode!=='ACTIVE'),wake:()=>driver.wake()}
}

export function sections(ticket,a){
  const lines=['WAKE-BEGIN '+ticket.offer]
  if(a.hold)lines.push('WAKE-HOLD',a.hold)
  else{
    for(const [k,v] of Object.entries(a.data)){
      if(k==='route')for(const [field,value] of Object.entries(v))lines.push('WAKE-FIELD route.'+field,value)
      else lines.push('WAKE-FIELD '+k,v)
    }
    for(const f of a.files){
      if(f.keep)lines.push('WAKE-KEEP '+f.name)
      else if(f.name.endsWith('.js'))lines.push('WAKE-JS '+f.name,f.text.replaceAll('*','@STAR@'))
      else lines.push('WAKE-FILE '+f.name,f.text)
    }
  }
  return lines.concat('WAKE-END '+a.challenge).join('\n')
}
