import {test} from 'node:test'
import assert from 'node:assert/strict'
import worker from '../worker/worker.mjs'
import {sim, dm, post, cfg} from './sim.mjs'

test('signed ChatGPT turn → one signal → Gemini reply → next turn → stop', async () => {
  const s = sim('relay')
  for (const n of [1,2]) {
    const many = await Promise.all(Array.from({length:12}, () => post(worker,s,dm(n))))
    assert(many.every(r=>r.ok))
    assert.equal(s.sent.length,n)
    assert.equal(s.read().state,'SUBMITTED')
    assert.equal(s.sent.at(-1)[0],cfg.geminiEmail)
    assert(!JSON.stringify(s.sent).includes('private task'))
    assert((await post(worker,s,dm(n,true))).ok)
    assert.equal(s.read().state,n===1?'READY':'COMPLETE')
  }
  assert.equal(s.read().results,2)
})

test('HMAC, tenant, both identities, truncated audience, marker and event age',async()=>{
  const s=sim('relay')
  assert.equal((await post(worker,s,dm(1),{},'wrong')).status,401)
  assert.equal((await post(worker,s,dm(1),{BRIDGE_KEY:'c'.repeat(64)})).status,503)
  for(const change of [e=>e.data.message.agent_id='other',e=>e.workspace_id='other',
    e=>e.data.recipients[0].agent_id='other',e=>e.data.recipients_truncated=true,
    e=>e.data.message.text='hello',e=>e.data.message.text='SFW1 LABRUN02 1 ASK',
    e=>e.type='message.created',e=>e.timestamp='2020-01-01T00:00:00Z']) {
    const event=dm(1);change(event);await post(worker,s,event)
  }
  assert.equal(s.sent.length,0)
})
test('future rounds and early replies are retriable, replays are harmless',async()=>{
  const s=sim('relay')
  assert.equal((await post(worker,s,dm(2))).status,503)
  assert.equal((await post(worker,s,dm(1,true))).status,503)
  await post(worker,s,dm(1))
  assert(!s.envelope.includes('private task'))
  assert.equal(JSON.parse(s.api.doPost({postData:{contents:s.envelope}})).code,'DUPLICATE')
  s.time+=180000
  assert.equal(JSON.parse(s.api.doPost({postData:{contents:s.envelope}})).code,'REJECTED')
  assert.equal(s.sent.length,1)
})
test('quota, ambiguous send, expiry, manual stop, dry run and run ID reuse',async()=>{
  for(const [mode,state] of [['quota','NO_QUOTA'],['fail','UNCERTAIN'],['timeout','EXPIRED'],['stop','STOPPED']]) {
    const s=sim('relay')
    if(mode==='quota') s.quota=0
    if(mode==='fail') s.fail=true
    if(mode==='timeout') {s.time+=700000;s.api.wakeTick()}
    if(mode==='stop') s.api.stopWake()
    await post(worker,s,dm(1));await post(worker,s,dm(1))
    assert.equal(s.read().state,state)
    assert.equal(s.sent.length,mode==='fail'?1:0)
    assert.throws(()=>s.api.startWake(),/FRESH_RUN/)
  }
  assert.throws(()=>sim('relay',{live:false}).api.startWake(),/LIVE_DISABLED/)
})
test('busy script lock returns retry, never submits while locked',async()=>{
  const s=sim('relay');s.held=true
  assert.equal((await post(worker,s,dm(1))).status,503)
  assert.equal(s.sent.length,0)
  s.held=false;assert((await post(worker,s,dm(1))).ok)
  assert.equal(s.sent.length,1)
})
test('only Google result redirect gets followed and only with GET',async()=>{
  const s=sim('relay')
  for (const host of ['script.googleusercontent.com','example.invalid']) {
    const log=[]
    s.testTransport=async(url,opt)=>{
      log.push(opt)
      return opt.method==='GET'?Response.json({code:'SUBMITTED'}):
        Response.redirect('https://'+host+'/result',302)
    }
    const r=await post(worker,s,dm(1))
    assert.equal(log.length,r.ok?2:1);assert.equal(r.ok,host.startsWith('script.'))
    if(r.ok) assert.equal(log[1].body,undefined)
  }
})
test('invalid configuration during a live run stops and removes the timer',()=>{
  const s=sim('relay')
  s.props.set('CONFIG','{')
  s.api.wakeTick()
  assert.equal(s.read().state,'STOPPED')
  assert.equal(s.clocks.length,0)
  assert.equal(s.sent.length,0)
})
test('a result marker cannot initiate a new session or send further mail',async()=>{
  const s=sim('relay',{rounds:1})
  await post(worker,s,dm(1));await post(worker,s,dm(1,true))
  await post(worker,s,dm(2));await post(worker,s,dm(2,true))
  assert.equal(s.read().results,1)
  assert.equal(s.sent.length,1)
  assert.equal(s.read().state,'COMPLETE')
})
