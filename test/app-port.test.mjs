import test from 'node:test'
import assert from 'node:assert/strict'
import {geminiAppPort,startGateway} from '../tools/gemini-app.mjs'
import {localWorkspace} from './workspace-fixture.mjs'
import {example,fixture,step,simulated,execute} from './research-fixture.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {key} from '../src/runs/state.mjs'
import {sha256} from '../src/research/files.mjs'
import {appEndpoint} from '../tools/study-host.mjs'
import {driveEvents} from '../tools/drive-events.mjs'

async function setup(t) {
  const f=fixture(t)
  step(f)
  step(f)
  step(f,{edit:r=>r.files.push({name:'question/cases.json',text:'[1,2,3]'})})
  const {state,google,save}=await localWorkspace(t,f.now()+500)
  const app=geminiAppPort({db:f.db,google,route:'primary',onChange:()=>{},now:f.now})
  const proxySecret=key()+key()
  const gateway=await startGateway({port:0,proxySecret,app,changed:()=>{}})
  t.after(()=>gateway.close())
  async function post(method,params,headers={}) {
    return fetch('http://127.0.0.1:'+gateway.port+'/mcp',{method:'POST',headers:{
      Authorization:'Bearer '+proxySecret,'Content-Type':'application/json',...headers},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
  }
  const call=async(offer,execution)=> (await (await post('tools/call',{
    name:'wake_pickup',arguments:{offer,execution}})).json()).result
  return {f,app,google,state,save,call,post}
}
test('loopback App pickup, lost send response, no outgoing result mail, private file recovered after dropped event',async t=>{
  const {f,app,state,save,post,call,google}=await setup(t)
  const {db}=f
  state.drop=true
  const port={notify(ticket){execute(db,ticket,{now:f.now,advance:f.time})},read(){}}
  const once={notify:n=>n.job.includes(':1:answer:') ? app.notify(n):port.notify(n),read:app.read}
  const driver=researchDriver(db,{primary:once,localA:port,backup:port},{now:f.now})
  const blocked=await driver.wake()
  assert.equal(blocked.phase,'OFFERED')
  const {offer}=db.pending().ticket
  assert.equal(state.sends,1)
  assert.equal(state.mail[0].text,'SFW3 PICKUP '+offer)
  assert.ok((await google.lookup(offer)).delivered)
  assert.equal((await post('tools/list',{}, {Authorization:'Bearer invalid'})).status,401)
  assert.equal((await post('tools/list',{}, {Origin:'https://other.invalid'})).status,403)
  assert.equal((await (await post('initialize',{protocolVersion:'2025-11-25'})).json()).result.protocolVersion,'2025-11-25')
  assert.equal((await (await post('tools/list',{})).json()).result.tools[0].annotations.readOnlyHint,false)
  f.time(333)
  const result=await call(offer,'worker1')
  assert.equal(result.isError,false)
  assert.deepEqual(db.status().counts.markerToPickup.normal,
    {samples:1,medianMs:333,p95Ms:333,maxMs:333,unanswered:0})
  assert.equal((await call(offer,'worker2')).isError,true)
  const request=JSON.parse(result.content[0].text.split('\nRequest ')[1].split('\n')[0])
  assert.ok(!request.files.some(f=>f.name.includes('solution')))
  const {data}=example(request.header)
  const response={challenge:request.header.challenge,hold:'',data,files:[
    {name:'solution/report.md',text:'Independent fixture report'},
    {name:'solution/source/main.js',text:'xs=>xs.map(n=>n+1)'},
    {name:'solution/data/expected.json',text:'[2,3,4]'},
    {name:'solution/log/session.txt',text:'Fixture source record'}
  ]}
  const file=save(offer,response)
  // Incomplete views and mutable files cannot issue a review.
  state.changeVersion=true
  await assert.rejects(google.original(offer,0),/changed/)
  state.changeVersion=false
  file.sha256Checksum='a'.repeat(64)
  await assert.rejects(google.original(offer,0),/changed/)
  assert.equal(db.status().counts.originalAnswers,0)
  file.sha256Checksum=sha256(file.bytes)
  f.time(61000)
  const end=await driver.wake()
  assert.equal(end.counts.accepted,2)
  assert.equal(end.counts.markerToPickup.normal.samples,1)
  assert.equal(end.counts.latency.normal.unknown,1)
  assert.equal(state.sends,1)
  const record=db.audit().jobs.find(j=>j.id===blocked.job).result
  assert.equal(record.source,'private-file')
  assert.deepEqual(db.bytes(record.original.sha256),file.bytes)
  assert.equal((await call(offer,'worker1')).isError,true)
})

test('auth challenge or no execution recovers on an authorized alternative with no duplicate question',async t=>{
  for (const denied of [true,false]) {
    const {f,state,app,call}=await setup(t)
    state.auth=denied
    const driver=simulated(f,{primary:app})
    let s=await driver.wake()
    let old
    if (!denied) {
      assert.equal(s.phase,'OFFERED')
      old=f.db.pending().ticket.offer
      while (s.mode==='ACTIVE') {
        f.time(21000)
        s=await driver.wake()
      }
      assert.equal((await call(old,'delayed')).isError,true)
    }
    assert.equal(s.counts.accepted,2)
    assert.equal(state.sends,denied ? 0:4)
    assert.equal(f.db.audit().jobs.filter(x=>x.stage==='answer' && x.claim.route==='backup').length,2)
  }
})

test('app grant revalidation refuses a write after expiry; wrong owner, duplicate and preview never count',async t=>{
  const {google,state,save}=await setup(t)
  const offer=key()
  await assert.rejects(google.send(offer,()=>false),/Inactive/)
  assert.equal(state.sends,0)
  const file=save(offer,{challenge:'ref'},{shared:true})
  await assert.rejects(google.original(offer,0),/shared/)
  file.shared=false
  const owners=file.owners
  file.owners=[{emailAddress:'foreign@example.invalid'}]
  await assert.rejects(google.original(offer,0),/shared/)
  file.owners=owners
  file.bytes=Buffer.from(JSON.stringify({offer,answer:{challenge:'ref'},final:false}))
  file.sha256Checksum=sha256(file.bytes)
  await assert.rejects(google.original(offer,0),/Draft/)
  save(offer,{challenge:'ref'})
  await assert.rejects(google.original(offer,0),/unique/)
})

test('an occupied gateway and expired grant recover on the sole route, then finish the next round',async t=>{
  const f=fixture(t,{routes:{host:['localA'],peer:['primary']}})
  for(let i=0;i<3;i++) step(f)
  const first=f.db.status().job
  const {state,google,save}=await localWorkspace(t,f.now())
  const opts={proxySecret:key()+key(),changed:()=>{},app:geminiAppPort({
    db:f.db,route:'primary',google,now:f.now,onChange:()=>{}})}
  const occupied=await startGateway({...opts,port:0})
  t.after(()=>occupied.close())
  const errors=[]
  const route=appEndpoint(opts.app,()=>startGateway({...opts,port:occupied.port}),e=>errors.push(e.code))
  t.after(()=>route.close())
  const driver=simulated(f,{primary:route})
  let s=await driver.wake()
  assert.deepEqual(errors,['EADDRINUSE'])
  assert.equal(s.job,first)
  occupied.close()
  state.auth=true
  f.time(s.due-f.now())
  s=await driver.wake()
  assert.equal(s.job,first)
  assert.equal(state.sends,0)
  assert.equal(f.db.audit().current.offers.at(-1).closed,'auth-required')
  state.auth=false
  f.time(s.due-f.now())
  s=await driver.wake()
  while(s.mode==='ACTIVE' && state.sends<=4) {
    const p=f.db.pending()
    assert.ok(p && !p.claimed)
    const text=opts.app.pickup(p.ticket.offer,key())
    assert.match(text,/private-folder/)
    const {header}=JSON.parse(text.split('\nRequest ')[1])
    const document=save(p.ticket.offer,{challenge:header.challenge,hold:'',...example(header)},
      {createdTime:new Date(f.now()).toISOString()})
    if (header.stage==='reverse') {
      document.mimeType='application/vnd.google-apps.document'
      delete document.sha256Checksum
      document.bytes=Buffer.concat([Buffer.from([239,187,191]),document.bytes,Buffer.from('\r\n')])
    }
    s=await driver.wake()
  }
  assert.equal(s.mode,'COMPLETE')
  assert.equal(s.counts.accepted,2)
  assert.equal(state.sends,4)
  const jobs=f.db.audit().jobs.filter(j=>j.id===first)
  assert.equal(jobs.length,1)
  assert.equal(jobs[0].offers.length,3)
})

test('App release checks the grant after prompt assembly and clears only an unsent first claim',async t=>{
  for (const situation of ['expiry','pause','repeat']) {
    const f=fixture(t)
    for(let i=0;i<3;i++) step(f)
    const {db}=f
    const ticket=db.offer()
    const execution=key()
    const {google}=await localWorkspace(t,f.now())
    let interrupt=situation!=='repeat'
    const app=geminiAppPort({db,google,route:ticket.route,now:f.now,
      onChange(){
        if (!interrupt) return
        if (situation==='expiry') f.time(ticket.until-f.now())
        else db.control('pause')
      }})
    if (!interrupt) {
      assert.match(app.pickup(ticket.offer,execution),/Request /)
      interrupt=true
    }
    assert.equal(app.pickup(ticket.offer,execution),null)
    if (situation==='expiry') {
      assert.equal(db.status().mode,'EXPIRED')
      assert.equal(db.offer(),null)
      continue
    }
    db.control('resume')
    if (situation==='repeat') {
      assert.equal(db.pending().worker,execution)
      assert.equal(db.offer(),null)
      interrupt=false
      assert.match(app.pickup(ticket.offer,execution),/Request /)
      const claim=db.claimed(db.pending().ticket)
      const response=example(claim.request.header)
      db.receive(claim.ticket,{...response,source:'private-file',job:ticket.job,input:ticket.digest,
        challenge:claim.request.header.challenge,execution,id:key(),final:true})
    } else {
      assert.equal(db.pending(),null)
      assert.equal(db.audit().current.offers.at(-1).closed,'not-started')
    }
    assert.equal((await simulated(f).wake()).counts.accepted,2)
  }
})

test('Drive subscription ack, expiry, rejected hints and a valid change never replace the original',async t=>{
  const f=fixture(t)
  for(let i=0;i<3;i++) step(f)
  const {db}=f
  const {state,google}=await localWorkspace(t,f.now())
  const ticket=db.offer()
  const errors=[],notifications=[]
  const source={db,google,route:ticket.route,address:'https://proxy.invalid/drive',
    proxySecret:key()+key(),now:f.now,onError:e=>errors.push(e),changed:()=>notifications.push(f.now())}
  const channel=driveEvents(source)
  channel.ensure(ticket)
  await channel.close()
  assert.deepEqual(errors,[])
  assert.equal(state.watches.length,1)
  const w=state.watches[0]
  const claim=db.take(ticket,key())
  const headers={'x-goog-channel-id':w.id,'x-goog-channel-token':w.token,'x-goog-resource-id':w.resourceId,
    'x-goog-resource-state':'change','x-goog-message-number':'42'}
  for (const field of ['id','token']) {
    assert.equal(channel.receive({...headers,['x-goog-channel-'+field]:key()}),false)
  }
  assert.equal(channel.receive({...headers,'x-goog-resource-id':'different'}),false)
  assert.equal(db.status().watch.events,0)
  assert.equal(db.status().watch.ack,f.now())
  const recovered=driveEvents(source)
  recovered.ensure(ticket)
  assert.equal(recovered.receive(headers),true)
  assert.equal(recovered.receive(headers),true)
  assert.equal(notifications.length,1)
  assert.equal(db.status().counts.executions,3)
  assert.equal(db.status().counts.originalAnswers,0)
  assert.equal(db.claimed(claim.ticket).request.digest,ticket.digest)
  f.time(db.status().deadline-f.now())
  assert.equal(recovered.receive({...headers,'x-goog-message-number':'43'}),false)
  await recovered.close()
  assert.equal(db.status().mode,'EXPIRED')
  assert.equal(state.watches.length,1)
  assert.equal(state.closed.length,0)
})
