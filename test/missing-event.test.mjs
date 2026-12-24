import assert from 'node:assert/strict'
import test from 'node:test'
import {anchoredWindow} from '../src/relay/window.mjs'
import {refreshMissing} from '../src/recovery/missing-event.mjs'

// Synthetic, clock-controlled Relay histories and event replies only.
async function sample(n=3){
  const run='A'.repeat(20)
  const pair={a:'alpha',b:'beta',w:'space',i:'9007199254740992',j:'9007199254740993',cid:'duo'}
  const base=1800000000000,iso=ms=>new Date(ms).toISOString()
  const now=base+60000
  const cfg={pair,anchor:'anchor',run,until:iso(now+60000)}
  const records=[{message_id:cfg.anchor,text:'Earlier',created_at:iso(base-1000000)}]
  let value=17
  for(let k=1;k<=n;k++){
    const when=base-(n-k)*2000
    const stem='SFW1 '+run+' '+k
    records.push({message_id:'a'+k,mine:true,sender:'alpha',created_at:iso(when-1000),text:stem+' ASK\n'+value})
    records.push({message_id:'b'+k,mine:false,sender:'beta',created_at:iso(when),text:stem+' RESULT\n'+2*value})
    value=2*value+1
  }
  const history=await anchoredWindow(cfg)(async(name,args)=>{
    assert.equal(name,'read_relay_conversation')
    const end=args.before?records.findIndex(m=>m.message_id===args.before):records.length
    const messages=records.slice(Math.max(0,end-args.limit),end)
    return {you:pair.a,conversation_id:pair.cid,messages,earlier:messages[0].message_id}
  })
  const calls=[]
  const result=records.at(-1)
  const reply={events:[{eventId:'evt_x',name:'relay.message',timestamp:result.created_at,cursor:'123',
    data:{from:pair.b,agent:pair.a,threadId:null,messageId:result.message_id,conversationId:pair.cid,
      summary:'private',observerUrl:'sensitive',observerExpiresAt:cfg.until},
    contains_secret:true,text:result.text}],cursor:'123',refresh:{status:'ok'}}
  return {cfg,n,history,now,lastDelivery:iso(base-1),calls,reply,
    refresh:async args=>{calls.push(args);return reply}}
}

test('missing wake: one bounded lookup at 60s, validated across anchored pages, no secret output or ACK',async()=>{
  for(const n of [1,3,15,30]){
    const f=await sample(n)
    assert.deepEqual(await refreshMissing({...f,now:()=>f.now}),{round:n,refreshed:true,reason:'EVENT_FOUND'})
    assert.deepEqual(f.calls,[{agent:'alpha',since:f.history.messages.at(-2).created_at,limit:5}])
  }
})

test('missing wake: never read on incomplete work, expiry, early clock or current watermark',async()=>{
  for(const [reason,change] of [
    ['NO_RESULT',x=>x.history.messages.pop()],
    ['EXPIRED',x=>x.now=Date.parse(x.cfg.until)],
    ['TOO_EARLY',x=>x.now--],
    ['NO_WATERMARK',x=>x.lastDelivery=null],
    ['DELIVERY_CURRENT',x=>x.lastDelivery=x.reply.events[0].timestamp],
    ['DELIVERY_CURRENT',x=>x.lastDelivery=x.reply.events[0].timestamp.replace('.000Z','.000001+00:00')]
  ]){
    const f=await sample()
    change(f)
    assert.deepEqual(await refreshMissing(f),{round:f.n,refreshed:false,reason})
    assert.deepEqual(f.calls,[])
  }
})

test('missing wake: no refresh if any prior message or routing field conflicts',async()=>{
  for(const change of [
    f=>f.cfg.run='B'.repeat(20),f=>f.n=0,f=>f.n=31,f=>f.cfg.pair.i=Number(f.cfg.pair.i),
    f=>f.history.you='beta',f=>f.history.conversation_id='other',f=>f.history.truncated=true,
    f=>f.history.messages[0].message_id='other',f=>f.history.messages[2].message_id='anchor',
    f=>f.history.messages[1].message_id='a2',f=>f.history.messages[2].text+=' ',
    f=>f.history.messages[3].text=f.history.messages[3].text.replace('35','36'),
    f=>f.history.messages[2].mine=true,f=>f.history.messages[2].fromId='1234',
    f=>f.history.messages[2].toId='1234',f=>f.history.messages[2].sender='alpha',
    f=>f.history.messages[2].thread_id='other',f=>f.history.messages.splice(2,2),
    f=>f.history.messages[3].created_at=f.history.messages[2].created_at,
    f=>f.history.messages[2].created_at='2027-02-31T07:59:56Z',
    f=>f.history.messages.at(-1).created_at=f.cfg.until,
    f=>f.lastDelivery='invalid',f=>f.cfg.until='expired',f=>f.now=NaN
  ]){
    const f=await sample()
    change(f)
    await assert.rejects(refreshMissing(f))
    assert.deepEqual(f.calls,[])
  }
})

test('missing wake: do not accept a mismatched, ambiguous, partial or unavailable event',async()=>{
  for(const change of [
    v=>v.refresh.status='error',v=>v.events.push(v.events[0]),v=>v.truncated=true,v=>v.hasMore=true,
    (v,e)=>e.name='other',(v,e)=>e.timestamp=v.events[0].timestamp.replace('.000Z','.000001Z'),
    (v,e)=>e.text+=' ',(v,e)=>e.eventId='',(v,e)=>e.trustedSender=false,(v,e)=>e.data.from='alpha',
    (v,e)=>e.data.agent='beta',(v,e)=>e.data.conversationId='other',(v,e)=>e.data.threadId='foreign',
    (v,e)=>e.data.messageId='b1'
  ]){
    const f=await sample()
    change(f.reply,f.reply.events[0])
    await assert.rejects(refreshMissing(f),/Unverified/)
    assert.equal(f.calls.length,1)
  }
  const f=await sample()
  f.reply.events=[]
  assert.deepEqual(await refreshMissing(f),{round:f.n,refreshed:false,reason:'NO_EVENT'})
  assert.equal(f.calls.length,1)
  await assert.rejects(refreshMissing({...f,refresh:async()=>{throw Error('secret')}}),
    e=>e.message==='Missing-event lookup unavailable')
  const late=await sample()
  let time=late.now
  assert.equal((await refreshMissing({...late,now:()=>time,
    refresh:async()=>{time=Date.parse(late.cfg.until);return late.reply}})).reason,'EXPIRED')
})
