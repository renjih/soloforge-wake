import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sim,cfg} from './sim.mjs'
function task(n=1,status='open') {
  return {title:'SFW1 LABRUN01 '+n+' ASK',assignedBy:'chatgpt',assignedTo:'gemini',
    uuid:'uuid-'+n,status,isDone:status==='done',agentNote:'SFW1 LABRUN01 '+n+' RESULT\nprivate result'}
}
function respond(page,mode='json'){
  const data={jsonrpc:'2.0',id:1,result:mode==='json'?{structuredContent:page}:
    {content:[{type:'text',text:JSON.stringify(page)}]}}
  return mode==='sse'?'event: message\ndata: '+JSON.stringify(data)+'\n\n':data
}
test('Offhand task ➜ start ➜ working ➜ done ➜ return signal, two rounds',()=>{
  const s=sim('offhand')
  let item=task()
  const queries=[]
  s.fetch=(url,opt)=>{
    assert.equal(url,'https://offhandapp.com/mcp')
    const x=JSON.parse(opt.payload);queries.push(x.params)
    return respond({tasks:[item]},item.isDone?'sse':'json')
  }
  for (const n of [1,2]) {
    item=task(n)
    assert.equal(s.api.wakeTick(),'SUBMITTED')
    assert.equal(s.api.wakeTick(),'WAIT')
    item=task(n,'in_progress')
    assert.equal(s.api.wakeTick(),'WORKING')
    item=task(n,'done')
    assert.equal(s.api.wakeTick(),n===2?'COMPLETE':'READY')
  }
  assert(queries.every(p=>p.name==='list_todos'))
  assert.equal(queries[1].arguments.task,'uuid-1')
  assert.deepEqual(s.sent.map(x=>x[0]),[cfg.geminiEmail,cfg.chatgptEmail,cfg.geminiEmail,cfg.chatgptEmail])
  assert(!JSON.stringify(s.sent).includes('private result'))
  assert.equal(s.read().results,2)
  s.api.wakeTick();assert.equal(s.clocks.length,0)
})
test('multiple pages, cursor stuck, ambiguous tasks, pre-existing status',()=>{
  for(const scenario of ['valid','stuck','conflict','existing']) {
    const s=sim('offhand')
    s.fetch=(_,opt)=>{
      const args=JSON.parse(opt.payload).params.arguments
      if(scenario==='stuck')return respond({tasks:[],nextOffset:0})
      if(scenario==='conflict')return respond({tasks:[task(),{...task(),uuid:'other'}]})
      if(scenario==='existing')return respond({tasks:[task(1,'done')]})
      if(args.offset===0)return respond({tasks:[{...task(),assignedBy:'other'}],nextOffset:1})
      return respond({tasks:[task()]},'text')
    }
    assert.equal(s.api.wakeTick(),{valid:'SUBMITTED',stuck:'POLL_ERROR',conflict:'CONFLICT',existing:'PREEXISTING'}[scenario])
    assert.equal(s.sent.length,scenario==='valid'?1:0)
  }
})
test('wrong task, status or result never wakes the sender',()=>{
  for(const mode of ['id','agent','blocked','bad-note']) {
    const s=sim('offhand')
    let t=task()
    s.fetch=()=>respond({tasks:[t]})
    s.api.wakeTick();t=task(1,'done')
    if(mode==='id') t.uuid='other'
    if(mode==='agent') t.assignedTo='other'
    if(mode==='blocked') t.status='blocked'
    if(mode==='bad-note')t.agentNote='not a result'
    assert.equal(s.api.wakeTick(),{id:'WAIT',agent:'WAIT',blocked:'BLOCKED','bad-note':'UNVERIFIED'}[mode])
    assert.equal(s.sent.length,1)
  }
})
test('device flow, pending authorization, refresh rotation, stop and erase',()=>{
  const s=sim('offhand')
  s.api.stopWake();s.props.delete('OAUTH')
  const steps=[{verification_uri_complete:'https://offhandapp.com/allow',client_id:'c',device_code:'fake',
    interval:5,expires_in:600},{status:400,error:'authorization_pending'},
    {access_token:'token1',refresh_token:'refresh1',expires_in:600},
    {access_token:'token2',refresh_token:'refresh2'}]
  s.fetch=()=>steps.shift()
  s.api.beginOffhand()
  assert.throws(()=>s.api.finishOffhand(),/DEVICE_TIME/)
  s.time+=6000;s.api.finishOffhand();s.time+=6000;s.api.finishOffhand()
  assert.equal(s.api.access_(),'token1');s.time+=600000
  assert.equal(s.api.access_(),'token2')
  assert.equal(JSON.parse(s.props.get('OAUTH')).refresh,'refresh2')
  s.api.forgetOffhand();assert(!s.props.has('OAUTH'))
})
test('after uncertain return mail, further clock ticks cannot send again',()=>{
  const s=sim('offhand')
  s.fetch=()=>respond({tasks:[task()]})
  s.api.wakeTick()
  s.fetch=()=>respond({tasks:[task(1,'done')]})
  s.fail=true
  assert.equal(s.api.wakeTick(),'UNCERTAIN')
  assert.equal(s.api.wakeTick(),'HALTED')
  assert.equal(s.sent.length,2)
  assert.equal(s.read().results,0)
})
