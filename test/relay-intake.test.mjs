import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {ResultInbox,resolveResult} from '../tools/relay-intake.mjs'
import {loadIncident,rehearsal,verifyIncident} from '../tools/incident.mjs'
const fixture=()=>rehearsal(loadIncident())
test('actual miss and operator recovery remain distinct from a normal acceptance',()=>{
  const r=verifyIncident(loadIncident())
  assert.equal(r.automaticRecoveryProven,false)
  assert.equal(r.wrongThreadDelaySeconds,42)
  assert.equal(r.normalAck,false)
  assert.equal(r.startMinusScheduledSeconds,-71.842)
  for(const edit of [x=>x.misroute.sameEvent=false,x=>x.recovery.prearmed=true,
    x=>x.recovery.toolWindow[0].name='send_relay_message',x=>x.recovery.output+=' ok']){
    const d=loadIncident();edit(d.incident)
    assert.throws(()=>verifyIncident(d))
  }
})
test('unknown project, ambiguous registry, early wake or changed receiver never opens a route',()=>{
  for(const [edit,reason] of [[x=>x.registry[0].project='LAB1','UNREGISTERED'],
    [x=>x.registry.push({...x.registry[0]}),'CONFLICTING_BINDINGS'],
    [x=>x.registry[0].active=false,'INACTIVE'],[x=>x.now=x.registry[0].until,'INACTIVE'],
    [x=>x.now='2024-06-13T12:36:41.999Z','EARLY'],[x=>x.provider.thread='other','WRONG_REVIEWER'],
    [x=>x.source='EVENT','WRONG_THREAD'],[x=>x.event.detail.text+='\nextra','OUT_OF_SCOPE']]){
    const a=fixture();edit(a)
    assert.equal(resolveResult(a).reason,reason)
  }
  for(const edit of [x=>x.provider.authenticated=false,x=>x.provider.complete=false,x=>x.provider.receiverId='bad',
    x=>x.event.detail.senderAgentId=100,x=>x.event.trustedSender=false,x=>x.event.data.messageId='other',
    x=>x.provider.inbox.pop(),x=>x.registry[0].askId='bad',x=>x.provider.messages.pop(),
    x=>x.event.detail.createdAt=x.provider.messages[0].created_at,x=>x.provider.messages.at(-1).text+='0']){
    const a=fixture();edit(a)
    assert.throws(()=>resolveResult(a))
  }
})
test('same token in two registered projects isolates receipts under one owner',()=>{
  const db=new ResultInbox(':memory:')
  try{
    const a=fixture(),b=fixture()
    b.registry[0].project='LAB1';b.registry[0].askId='ask-b'
    b.provider.messages=b.provider.messages.slice(-2)
    for(const [i,m] of b.provider.messages.entries()){
      m.text=m.text.replace('TEST','LAB1')
      m.message_id=i?'result-b':'ask-b'
    }
    b.provider.accepted=[]
    b.provider.inbox=b.provider.inbox.slice(-1)
    b.event.detail.text=b.provider.messages.at(-1).text
    b.event.data.messageId='result-b'
    b.event.eventId='another'
    a.registry=b.registry=[...a.registry,...b.registry]
    assert.equal(db.receive(a).decision,'RECORDED')
    assert.equal(db.receive(b).decision,'RECORDED')
    b.event.eventId='duplicate'
    assert.equal(db.receive(b).decision,'DUPLICATE')
    a.event.data.messageId=a.provider.messages.at(-1).message_id='changed'
    assert.equal(db.receive(a).reason,'CONFLICTING_RECEIPT')
  }finally{db.close()}
})
test('two processes race normal and recovery receipt then reopen the file',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sfw-intake-')),path=join(dir,'test.db')
  const inbox=new URL('../tools/relay-intake.mjs',import.meta.url).href
  const incident=new URL('../tools/incident.mjs',import.meta.url).href
  const run=normal=>new Promise((resolve,reject)=>{
    const program=`import {ResultInbox} from ${JSON.stringify(inbox)}
      import {loadIncident,rehearsal} from ${JSON.stringify(incident)}
      const x=rehearsal(loadIncident())
      if(${normal}){x.source='EVENT';x.provider.thread='wake'}
      const db=new ResultInbox(${JSON.stringify(path)})
      console.log(db.receive(x).decision);db.close()`
    const p=spawn(process.execPath,['--input-type=module','-e',program],{windowsHide:true})
    let out=''
    p.stdout.on('data',s=>out+=s)
    p.on('error',reject)
    p.on('close',n=>n?reject(Error('child process failed')):resolve(out.trim()))
  })
  try{
    const r=await Promise.all([run(true),run(false)])
    assert.deepEqual(r.sort(),['DUPLICATE','RECORDED'])
    assert.equal(await run(false),'DUPLICATE')
  }finally{rmSync(dir,{recursive:true,force:true})}
})
