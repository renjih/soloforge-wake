import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture,step,open,example,execute,settings} from './research-fixture.mjs'
import {emailPort,workspaceMail,resultHint,resultName,mailBody,inputText} from '../tools/gemini-email.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {autoResearch} from '../src/autoresearch/policy.mjs'
import {key} from '../src/runs/state.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {mkdtempSync,rmSync,writeFileSync,utimesSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openResearch} from '../src/wake.mjs'
import {host} from '../tools/study-host.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {peer} from './app-study.mjs'

const single={routes:{host:['localA'],peer:['primary']},cap:1}

test('resident mail host recovers a silent timestamp change and a lost notification, then continues',async t=>{
  const root=mkdtempSync(join(tmpdir(),'offline mail '))
  const db=openResearch(join(root,'mail.wake.sqlite'),{project:'Offline',run:key()},{policy:reproducible})
  const timers=[]
  t.after(()=>{
    for(const timer of timers)clearTimeout(timer)
    db.close()
    rmSync(root,{recursive:true,force:true})
  })
  const spec={client:'gemini-email',syncedFolder:root}
  const config={root,stateFile:join(root,'changed'),clients:[{client:'codex'},spec]}
  db.start(settings(Date.now(),{deadline:Date.now()+30000,cap:2,pickupMs:1200,recoveryMs:250,
    routes:{host:['codex'],peer:[spec.client]}}))
  const inputs=new Map(),outputs=new Map(),sends=[],questions=new Set(),seen=[],errors=[]
  const file=t=>join(root,resultName(t.offer)+'.gdoc')
  const email={fixture:true,verify(){},close(){},sent(){throw Error('Unexpected lookup')},
    input(t,r){inputs.set(t.offer,r);return key()},
    submit(t,id,stage){
      const request=inputs.get(t.offer),answer=peer(request,questions)
      sends.push(request.header.id)
      const save=()=>outputs.set(t.offer,{id:key(),execution:key(),source:'private-file',version:'version',
        raw:JSON.stringify(answer),bytes:Buffer.from(JSON.stringify({final:true,offer:t.offer,answer}))})
      if(stage==='answer'){
        writeFileSync(file(t),'untrusted local pointer')
        timers.push(setTimeout(()=>{
          save()
          const at=new Date(Date.now()+5000)
          utimesSync(file(t),at,at)
        },180))
      }else{
        save()
        if(stage!=='reverse')writeFileSync(file(t),'not the result')
      }
      return key()
    },
    original(t){return outputs.get(t.offer)}
  }
  // Only the initial create is delivered. Silence all directory updates on answers.
  const wrapped={...db,get closed(){return db.closed},signal(ticket,data){
    if(data.type==='event'&&ticket.job.includes(':answer:')){
      if(data.id.startsWith('directory-')&&outputs.has(ticket.offer))return false
      if(data.id.startsWith('mtime-'))seen.push(ticket.offer)
    }
    return db.signal(ticket,data)
  }}
  const mock=fileURLToPath(new URL('./fake-member.mjs',import.meta.url))
  const result=await host(config,wrapped,{onError:e=>errors.push(e.message),offline:{
    fixture:true,email,pointerInterval:30,inspect:()=>({eligible:true}),
    command:(_spec,_schema,stdin)=>({file:process.execPath,args:[mock,'codex',join(root,'ledger')],stdin})
  }})
  assert.deepEqual(errors,[])
  // The shared offline peer deliberately omits a required file in round two.
  // Verify that the extra submission is exclusively a bound repair.
  const {jobs}=db.audit()
  const repairs=jobs.filter(j=>j.header.amendment)
  assert.equal(repairs.length,1)
  assert.equal(repairs[0].header.amendment.kind,'repair')
  assert.equal(repairs[0].header.amendment.job,jobs.find(j=>j.round===2&&j.stage==='answer').id)
  assert.equal(new Set(seen).size,3)
  assert.equal(result.mode,'COMPLETE')
  assert.equal(result.counts.accepted,2)
  assert.equal(sends.length,6)
  assert.equal(new Set(sends).size,6)
  assert.equal(jobs.filter(j=>j.actor==='host'&&j.result).length,7)
})
function openHandle(f){
  const db=open(f.path,f.ref,f.now)
  return {db,[Symbol.dispose]:()=>db.close()}
}
function sender(f) {
  const docs=new Map(),sends=[],finals=new Map()
  let attempts=0
  const email={fixture:true,verify(){},close(){},input(t,request){
    docs.set(t.offer,request)
    return key()
  },submit(t,id){
    sends.push(t.offer)
    if(!attempts++)throw Error('lost write reply')
    return id
  },sent(){return key()},original(t){return finals.get(t.offer)}}
  function deliver() {
    const t=f.db.pending().ticket,req=docs.get(t.offer)
    const {data,files}=example(req.header)
    const body={challenge:req.header.challenge,hold:'',data:req.header.stage.endsWith('Check')?{}:data,files}
    const raw=JSON.stringify(body),bytes=Buffer.from(JSON.stringify({final:true,offer:t.offer,answer:body}))
    finals.set(t.offer,{source:'private-file',id:key(),execution:key(),raw,bytes,version:'test'})
  }
  const port=()=>emailPort({db:f.db,now:f.now},email)
  return {email,sends,deliver,port}
}

test('no duplicate after ambiguous Gmail send, lost change, restart, temporary quota and coalesced wakes',async t=>{
  const f=fixture(t,single)
  step(f)
  const b=sender(f),first=f.db.offer()
  await assert.rejects(b.port().notify(first),/lost write/)
  assert.equal(f.db.status().counts.pickups,1)
  assert(!f.db.pending().claimed)
  assert(!f.db.signal(first,{type:'offline',id:key()}))
  f.time(90000)
  assert(!f.db.reconcile(first,{kind:'not-picked',id:key()}))
  f.db.close()
  using reopened=openHandle(f)
  f.db=reopened.db
  let errors=0,fail=true
  const read=b.email.original
  b.email.original=ticket=>{
    if(fail){fail=false;throw Error('429')}
    return read(ticket)
  }
  const d=researchDriver(f.db,{primary:b.port(),localA:{
    notify(ticket){assert.equal(ticket.actor,'host');execute(f.db,ticket,{now:f.now,advance:f.time})},read(){}
  }},{now:f.now,onError:()=>errors++})
  await d.wake()
  assert.equal(errors,1)
  f.time(130000)
  await d.wake()
  assert(f.db.pending().staged.sent)
  assert.deepEqual(b.sends,[first.offer])
  for(const stage of ['peerCheck','answer','reverse']){
    assert.equal(f.db.status().stage,stage)
    b.deliver()
    await Promise.all([d.wake(),d.wake(),d.wake()])
  }
  assert.equal(f.db.status().mode,'COMPLETE')
  assert.equal(f.db.status().counts.accepted,1)
  assert.equal(f.db.status().counts.executions,7)
  assert.equal(b.sends.length,3)
  assert.equal(new Set(b.sends).size,3)
  f.db.audit()
})

test('a stop while preparing input prevents release and a late read cannot re-open it',async t=>{
  const f=fixture(t,single)
  step(f)
  const b=sender(f)
  b.email.input=()=>{f.db.control('stop');return key()}
  await b.port().notify(f.db.offer())
  assert.deepEqual(b.sends,[])
  assert.equal(f.db.status().mode,'STOPPED')
})

test('a lost input readback is recovered by its reserved ID without a second search or write',async t=>{
  const f=fixture(t,{...single,autoRepair:true,routes:{host:['localA'],peer:['gemini-email']}})
  step(f)
  const ticket=f.db.offer(),req=f.db.stage(ticket),id='_'+key(),account='owner@example.invalid'
  let sent=0,reads=0,searches=0,writes=0,body=''
  const expected=inputText(ticket,req)
  const api={call(tool,args){
    switch(tool){
      case 'google_drive.search':
        assert.equal(++searches,1)
        return {results:[]}
      case 'google_drive.create_file':return {fileId:id}
      case 'google_drive.get_file_metadata':
        assert.equal(args.fileId,id)
        return {id,title:'SFW4-'+ticket.offer+'-INPUT',shared:false,
          created_time:new Date(f.now()).toISOString(),mime_type:'application/vnd.google-apps.document',
          permissions:[{role:'owner',type:'user',emailAddress:account}]}
      case 'google_drive.get_document_text':
        assert.equal(args.document_id,id)
        if(++reads===2)throw Error('Readback lost')
        return {documentId:id,revisionId:key(),paragraphs:body?[{text:body}]:[]}
      case 'google_drive.batch_update_document':
        assert.equal(++writes,1)
        body=args.requests[0].insertText.text
        assert.equal(body,expected)
        return {}
      default:throw Error('Unexpected activity')
    }
  }}
  const g=workspaceMail({account},api)
  const port=()=>emailPort({db:f.db,spec:{},now:f.now},{fixture:true,verify(){},input:g.input,
    submit(t,file){assert.equal(file,id);sent++;return key()}})
  await assert.rejects(port().notify(ticket),/Readback lost/)
  const p=f.db.pending()
  assert.equal(p.staged.candidate,id)
  assert.equal(p.staged.input,undefined)
  assert.equal(sent,0)
  assert(!f.db.signal(ticket,{type:'prepared',id:key()}))
  f.db.signal(ticket,{type:'unknown',id:key()})
  assert(f.db.pending().due<=f.now()+5000)
  f.db.close()
  using reopened=openHandle(f)
  f.db=reopened.db
  await port().notify(ticket)
  assert.equal(sent,1)
  assert.equal(writes,1)
  const state=f.db.audit()
  assert.equal(state.current.offers.at(-1).staged.input,id)
  state.current.offers.at(-1).staged.candidate=key()
  assert.throws(()=>validateLedger(state,autoResearch),/reservation/)
})

test('restart after preparation reads the identical private input before a single release',async t=>{
  const f=fixture(t,single)
  step(f)
  const ticket=f.db.offer(),req=f.db.stage(ticket),id=key()
  assert(f.db.signal(ticket,{type:'prepared',id}))
  assert(!f.db.take(ticket,key()))
  f.db.close()
  using reopened=openHandle(f)
  f.db=reopened.db
  const account='fixture@example.invalid',title='SFW4-'+ticket.offer+'-INPUT'
  let shared=true,body='',sent=0
  const g=workspaceMail({account},{call(tool,args){
    switch(tool){
      case 'gmail.get_profile':case 'google_drive.get_profile':return {email:account}
      case 'google_drive.get_file_metadata':
        assert.equal(args.fileId,id)
        return {title,id,shared,created_time:new Date(f.now()).toISOString(),
          mime_type:'application/vnd.google-apps.document',permissions:[{role:'owner',type:'user',emailAddress:account}]}
      case 'google_drive.get_document_text':
        assert.equal(args.document_id,id)
        return {documentId:id,revisionId:'pinned',paragraphs:body?body.split('\n').map(text=>({text})):[]}
      case 'gmail.send_email':sent++;return {id:key()}
      default:throw Error('Never search, write or replace the prepared file')
    }
  }})
  const port=emailPort({db:f.db,now:f.now},{...g,fixture:true})
  await assert.rejects(port.notify(ticket),/Unverified/)
  shared=false
  await assert.rejects(port.notify(ticket),/readback/)
  body='changed'
  await assert.rejects(port.notify(ticket),/readback/)
  assert.equal(sent,0)
  body=inputText(ticket,req)
  await Promise.all([port.notify(ticket),port.notify(ticket)])
  assert.equal(sent,1)
  const history=f.db.audit()
  const o=history.current.offers.at(-1)
  assert.equal(o.staged.input,id)
  assert(o.staged.sent)
  o.staged.input=key()
  assert.throws(()=>validateLedger(history,autoResearch),/outbox/)
  o.staged.input=id
  history.log.push(history.log.find(e=>e.type==='marker-dispatch'))
  assert.throws(()=>validateLedger(history,autoResearch),/outbox/)
})

test('private Google Doc can start blank, change revision and finish while waiting on the same offer',async()=>{
  const account='fixture@example.invalid',id=key(),offer=key(),ticket={offer}
  const name=resultName(offer),answer={challenge:key(),hold:'',data:{},files:[]}
  const raw=JSON.stringify({offer,answer,final:true})
  let shared=false,value='\uFEFF',unstable=false,foreign=false
  const apps={async call(tool){
    switch(tool){
      case 'google_drive.search':return {results:[{id}]}
      case 'google_drive.get_file_metadata':return {title:name,id,shared,created_time:new Date().toISOString(),
        mime_type:'application/vnd.google-apps.document',permissions:[{role:'owner',type:'user',emailAddress:account}]}
      case 'google_drive.get_document':return {revisionId:unstable?key():'fixed',documentId:id}
      case 'google_drive.fetch':return {b64_string:Buffer.from(value).toString('base64')}
      case 'gmail.get_profile':return {email:account}
      case 'google_drive.get_profile':return {email:foreign?'other':account}
      default:throw Error('Unexpected call')
    }
  }}
  const g=workspaceMail({account},apps)
  await g.verify()
  assert.equal(await g.original(ticket,0),null)
  value=raw.slice(0,-1)
  assert.equal(await g.original(ticket,0),null)
  value='\uFEFF'+raw
  unstable=true
  assert.equal(await g.original(ticket,0),null)
  unstable=false
  shared=true
  await assert.rejects(g.original(ticket,0),/Unverified/)
  shared=false
  const got=await g.original(ticket,0)
  assert.equal(got.raw,JSON.stringify(answer))
  assert.equal(got.bytes.toString(),value)
  assert(resultHint(offer,name+'.gdoc'))
  assert(!resultHint(offer,resultName(key())+'.gdoc'))
  foreign=true
  await assert.rejects(g.verify(),/Different workspace/)
})

test('only the official mailbox receives a task, and no solution or challenge is in the message',async()=>{
  const ticket={offer:key(),run:key(),until:Date.now()+300000},id=key(),challenge=key()
  const body=mailBody(ticket,id,'answer')
  const calls=[]
  const g=workspaceMail({mailLink:'link_test'}, {call(tool,args){
    calls.push({tool,args})
    return {id:key()}
  }})
  await g.submit({...ticket,challenge},id,'answer')
  assert.equal(calls.length,1)
  assert.equal(calls[0].args.to,'gemini@google.com')
  assert.equal(calls[0].args.payload.body.content,body)
  assert(!body.includes(challenge))
  assert(!body.includes('solution/'))
})
