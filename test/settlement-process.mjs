// Offline process drill with the production supervisor, real quiet intervals,
// a local file-backed provider and abrupt worker exits. No live transports.
import {appendFileSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {key} from '../src/runs/state.mjs'
import {openResearch} from '../src/research/controller.mjs'
import {sha256} from '../src/research/files.mjs'
import {settings} from './research-fixture.mjs'
import {answerFor,sections} from './repair-fixture.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {host} from '../tools/study-host.mjs'
import {supervise} from '../tools/supervisor.mjs'
import {workspaceMail} from '../tools/gemini-email.mjs'
import {researchNames} from '../tools/research-files.mjs'
import {finishCollections} from '../tools/round-files.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'

const ref=run=>({run,project:'LocalOnly'})
const open=(root,run)=>openResearch(join(root,'local.wake.sqlite'),ref(run),{policy:reproducible})
const here=fileURLToPath(import.meta.url)
const read=path=>JSON.parse(readFileSync(path,'utf8'))
const lines=path=>readFileSync(path,'utf8').trim().split('\n').map(x=>JSON.parse(x))
const save=(path,value)=>writeFileSync(path,JSON.stringify(value),{flag:'wx',flush:true})
const log=(path,value)=>appendFileSync(path,JSON.stringify(value)+'\n',{flush:true})
const config=(root,run)=>({ref:ref(run),root,stateFile:join(root,'changed'),clients:[
  {client:'codex'},{client:'gemini-email',account:'owner@example.invalid',handoff:'research-files'}]})

async function worker(root,run){
  const f=name=>join(root,name)
  const db=open(root,run),cfg=config(root,run)
  function exitOnce(phase){
    if(existsSync(f(phase)))return
    save(f(phase),true)
    const s=db.status()
    log(f('exits'),{phase,stage:s.stage,mode:s.mode,accepted:s.counts.accepted})
    process.exit(75)
  }
  const docs=()=>existsSync(f('remote'))?lines(f('remote')):[]
  const readDoc=id=>read(f('data-'+id))
  const workspace=workspaceMail(cfg.clients[1],{call(tool,args){
    if(tool==='google_drive.search'){
      const hits=docs().filter(d=>args.special_filter_query_str.includes("'"+d.title+"'"))
      return {results:hits.map(({id,title})=>({id,title}))}
    }
    const doc=docs().find(d=>d.id===args.document_id||d.id===args.fileId||args.url?.includes('/'+d.id+'/'))
    assert(doc,'Unknown document')
    const {id,title,created}=doc
    const body=readDoc(id)
    if(tool==='google_drive.get_file_metadata')return {id,title,shared:false,created_time:created,
      modified_time:created,mime_type:'application/vnd.google-apps.document',
      permissions:[{role:'owner',type:'user',emailAddress:cfg.clients[1].account}]}
    if(tool==='google_drive.get_document')return {documentId:id,revisionId:sha256(body)}
    if(tool==='google_drive.fetch')return {b64_string:Buffer.from(body).toString('base64')}
    throw Error('Unexpected provider operation')
  }})
  const email={fixture:true,verify(){},close(){},original:workspace.original,
    input(ticket,request,start,current,pinned){
      const path=f('input-'+ticket.offer)
      if(!pinned)save(path,request)
      else assert.deepEqual(read(path),request)
      return ticket.offer
    },
    submit(ticket,id){
      const request=read(f('input-'+id))
      const {stage,revision}=request.header
      const a=answerFor(request)
      const object=key(),title=researchNames(ticket)[0]
      if(stage==='answer'&&revision===1)save(f('corrected'),{object,body:sections(ticket,a)})
      if((stage==='answer'||stage==='reverse')&&revision===1)
        a.files.find(x=>x.name.endsWith('.js')).text='xs=>xs.map(x=>2h)'
      if(stage==='reverse'&&revision===2)
        for(const x of a.files)if(!x.name.endsWith('.js'))x.keep=true
      save(f('data-'+object),sections(ticket,a))
      log(f('remote'),{id:object,title,job:ticket.job,created:new Date().toISOString()})
      if(stage==='answer')exitOnce('lost-send-response')
      return key()
    },
    sent(){throw Error('A saved result must recover the unknown send')}
  }
  const wrapped={...db,
    captureFile(ticket,...args){
      const ok=db.captureFile(ticket,...args)
      if(ticket.job.includes(':answer:')&&db.pending()?.staged.preview?.defect)
        exitOnce(ok?'after-capture':'after-observation')
      return ok
    },
    signal(ticket,event){
      const ok=db.signal(ticket,event)
      if(ok&&event.type==='prepared'&&ticket.job.endsWith(':answer:1:2')&&!existsSync(f('before-repair'))){
        const {object,body}=read(f('corrected'))
        writeFileSync(f('data-'+object),JSON.stringify(body),{flush:true})
        exitOnce('before-repair')
      }
      return ok
    },
    fileChanged(...args){
      const ok=db.fileChanged(...args)
      if(ok)exitOnce('after-withdrawal')
      return ok
    },
    receive(ticket,...args){
      const result=db.receive(ticket,...args)
      if(ticket.job.includes(':answer:')&&!db.audit().current.result.repair)exitOnce('after-correction')
      return result
    },
    process(){
      const ok=db.process()
      if(db.status().mode==='COMPLETE')exitOnce('before-projection')
      return ok
    }
  }
  const mock=fileURLToPath(new URL('./fake-member.mjs',import.meta.url))
  const offline={fixture:true,email,inspect:()=>({eligible:true}),command:(_s,_p,stdin)=>({
    file:process.execPath,args:[mock,'codex',f('executions')],stdin})}
  try{await host(cfg,wrapped,{offline,onError:e=>{throw e}})}finally{db.close()}
}

async function drill(){
  const root=mkdtempSync(join(tmpdir(),'settlement drill ')),run=key(),db=open(root,run)
  const started=Date.now(),deadline=started+420000
  let restarts=0,done=false
  try{
    db.start(settings(started,{protocol:2,cap:1,deadline,pickupMs:200,recoveryMs:300,autoRepair:true,
      validation:[{cases:[[3,-1],[9,2]],expected:[2,11]}],routes:{host:['codex'],peer:['gemini-email']}}))
    const result=await supervise({entry:here,args:[root,run],deadline,backoff:50,
      readState:()=>db.status(),onRestart:({code})=>{
        assert.equal(code,75)
        assert(++restarts<=6)
        console.error(lines(join(root,'exits')).at(-1).phase)
      }})
    assert.equal(result.code,75)
    const rows=lines(join(root,'remote')),calls=lines(join(root,'executions'))
    const exits=lines(join(root,'exits'))
    assert.deepEqual(exits.map(x=>x.phase),['lost-send-response','after-observation','after-capture',
      'before-repair','after-withdrawal','after-correction','before-projection'])
    assert.equal(restarts,6)
    assert.equal(calls.length,4)
    assert.equal(new Set(calls.map(c=>c.id)).size,4)
    assert.deepEqual(rows.map(x=>x.job.slice(run.length+1)),['1:peerCheck:1:1','1:answer:1:1',
      '1:reverse:1:1','1:reverse:1:2'])
    assert(!existsSync(join(root,'rounds','R01')))
    const end=finishCollections(config(root,run),db)
    assert.equal(end.roundFiles.length,1)
    assert.equal(end.mode,'COMPLETE')
    assert.equal(end.recovery.verificationRepairs,1)
    assert.equal(end.recovery.withdrawnActions,1)
    assert.equal(end.recovery.operatorRevisions,0)
    const dir=join(root,'export')
    exportStudy(db,dir)
    const replay=verifyExport(dir)
    assert.equal(replay.reproducedPrograms,4)
    assert.equal(replay.replayedAcceptances,1)
    done=true
    console.log(JSON.stringify({environment:'offline',elapsedMs:Date.now()-started,exits,restarts,
      peerDispatches:rows.length,hostCalls:calls.length,duplicateDispatches:0,
      recovery:end.recovery,projection:end.roundFiles.length,replay},null,2))
  }finally{
    db.close()
    if(done)rmSync(root,{recursive:true,force:true})
    else console.error('Preserved failed offline run at '+root)
  }
}
if(import.meta.main){
  if(process.argv.length===2)await drill()
  else await worker(...process.argv.slice(2))
}
