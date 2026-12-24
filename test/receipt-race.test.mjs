import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {watchResults} from '../tools/result-watch.mjs'
import {RelayLedger} from '../tools/relay-ledger.mjs'

test('only one scheduled read, durable deadline, no retry after normal event, pause, stop or completion',async t=>{
  const {x,y,ref,read,step}=setup(t)
  const tasks=new Map(),seen=[]
  let id=0,reads=0
  const cfg={ledger:x,ref,read:async()=>{reads++;return read(4)},notify:v=>seen.push(v),
    now:()=>x.now(),setTimer:(fn,delay)=>{tasks.set(++id,{fn,delay});return id},
    clearTimer:k=>tasks.delete(k),graceMs:1000}
  const w=watchResults(cfg)
  const first=tasks.get(1)
  assert.equal(first.delay,1000)
  step(600)
  w.close()
  const next=watchResults({...cfg,ledger:y})
  assert.equal(tasks.get(2).delay,400)
  await first.fn()
  assert.equal(reads,0)
  next.control('PAUSE')
  assert.equal(tasks.size,0)
  step(10000)
  next.control('RESUME')
  assert.equal(next.event(read(2)).decision,'LOCAL_RECEIPT')
  assert.equal(tasks.size,1)
  const active=tasks.get(id)
  tasks.delete(id)
  step(active.delay)
  await active.fn()
  assert.equal(seen[0].mode,'COMPLETE')
  assert.equal(reads,1)
  assert.equal(tasks.size,0)
  next.close()
})
test('real timer with simulated provider closes on one offline recovery and respects a stop while awaiting history',async t=>{
  const {x,ref,read,step}=setup(t)
  step(120000)
  let w
  const r=await new Promise(resolve=>{
    w=watchResults({ledger:x,ref,now:()=>x.now(),read:async()=>read(2),notify:resolve})
  })
  assert.equal(r.decision,'LOCAL_RECEIPT')
  assert.equal(r.cloudAck,false)
  w.close()
  step(120000)
  await new Promise(resolve=>{
    w=watchResults({ledger:x,ref,now:()=>x.now(),read:async()=>{
      w.control('STOP')
      setImmediate(resolve)
      return read(4)
    },notify:()=>assert.fail('late notice')})
  })
  w.close()
  assert.equal(x.receipts(ref).length,1)
})
test('hung read expires without writes, honours finite backoff, escalates and fences even ignored aborts',async t=>{
  const {x,ref,read,step}=setup(t)
  let id=0
  const timers=new Map(),calls=[],signals=[],pending=[]
  const w=watchResults({ledger:x,ref,graceMs:5000,readTimeoutMs:1000,now:()=>x.now(),
    setTimer:(fn,delay)=>{timers.set(++id,{fn,delay});return id},clearTimer:k=>timers.delete(k),
    notify:r=>calls.push(r),read:({signal})=>{signals.push(signal);return new Promise(r=>pending.push(r))}})
  const fire=ms=>{
    assert.equal(timers.size,1)
    const item=timers.get(id)
    timers.delete(id)
    assert.equal(item.delay,ms)
    step(ms)
    return item.fn()
  }
  for(const delay of [5000,4000,9000]){
    const operation=fire(delay)
    fire(1000)
    await operation
    assert.equal(calls.at(-1).decision,'RETRY_READ')
  }
  await fire(19000)
  assert.equal(calls.at(-1).decision,'ESCALATE')
  assert.equal(signals.length,3)
  assert.ok(signals.every(s=>s.aborted))
  pending.forEach(resolve=>resolve(read(2)))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(x.receipts(ref),[])
  assert.equal(timers.size,0)
  w.close()
})
test('an uncertain external acceptance cannot be acknowledged locally or scheduled forever',async t=>{
  const {x,ref,read,step}=setup(t)
  step(5000)
  assert.equal(x.observe(ref,read(2)).decision,'ACCEPT')
  step(120000)
  const tasks=new Map()
  let w,id=0
  const got=await new Promise(resolve=>{
    w=watchResults({ledger:x,ref,read:()=>read(2),notify:resolve,now:()=>x.now(),
      setTimer:(fn,ms)=>{tasks.set(++id,{fn,ms});return id},clearTimer:k=>tasks.delete(k)})
    const task=tasks.get(id)
    tasks.delete(id)
    task.fn()
  })
  assert.equal(got.reviewRequired,true)
  assert.equal(got.cloudAck,false)
  assert.equal(got.decision,'ALREADY_RESERVED')
  assert.equal(tasks.size,0)
  assert.deepEqual(x.receipts(ref),[])
  w.close()
})
test('notification failure does not repeat a persisted receipt or hide the local outcome',async t=>{
  const {x,ref,read,step}=setup(t)
  step(120000)
  const tasks=new Map()
  let id=0,notices=0
  const w=watchResults({ledger:x,ref,read:()=>read(2),now:()=>x.now(),
    notify:async()=>{notices++;throw Error('offline observer')},
    setTimer:(fn,ms)=>{tasks.set(++id,{fn,ms});return id},clearTimer:k=>tasks.delete(k)})
  assert.equal(w.lastNotice(),null)
  const action=tasks.get(id);tasks.delete(id);await action.fn()
  assert.equal(notices,1)
  assert.equal(w.lastNotice().delivered,false)
  assert.equal(w.lastNotice().value.decision,'LOCAL_RECEIPT')
  assert.equal(tasks.size,1)
  w.close()
  assert.equal(tasks.size,0)
  assert.equal(x.receipts(ref).length,1)
})
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'wake-receipt-'))
  let now=1800000000000
  const open=()=>new RelayLedger(join(dir,'test.sqlite'),()=>now)
  const x=open(),y=open(),run='LABPAIRS'
  t.after(()=>{x.close();y.close();rmSync(dir,{recursive:true,force:true})})
  const ref=x.begin({run,project:'LAB',workspace:'WS',a:'a',b:'b',rounds:2,until:new Date(now+3600000).toISOString()})
  const items=[17,34,35,70].map((v,i)=>({message_id:'m'+i,
    text:'SFW1 '+run+' '+(1+(i>>1))+' '+(i%2?'RESULT':'ASK')+'\n'+v,
    created_at:new Date(now+i*1000).toISOString(),sender:'Example-'+(i%2?'Gemini':'ChatGPT'),
    fromId:i%2?'b':'a',toId:i%2?'a':'b'}))
  const read=n=>({messages:items.slice(0,n),workspace:'WS',actorId:'a',complete:true,
    trusted:true,source:'EVENT',eventMessageId:'m'+(n-1)})
  return {x,y,open,ref,read,step:ms=>now+=ms}
}
test('normal result wins during a delayed recovery read and survives reopening',async t=>{
  const {x,y,open,ref,read,step}=setup(t)
  step(120000)
  const lost=await x.recoverResult(ref,async()=>{
    const result=y.recordVerified(ref,read(2))
    assert.equal(result.decision,'LOCAL_RECEIPT')
    assert.equal(result.cloudAck,false)
    return read(2)
  })
  assert.equal(lost.decision,'SUPERSEDED')
  const z=open()
  try{
    assert.equal(z.recordVerified(ref,read(2)).decision,'NO_RESULT')
    assert.equal(z.recordVerified(ref,read(4)).mode,'COMPLETE')
    assert.equal(x.recordVerified(ref,read(4)).decision,'HOLD')
    assert.deepEqual(z.receipts(ref).map(r=>r.value),[34,70])
  }finally{z.close()}
})
test('one recovery read can persist a verified result without sending, granting work or claiming a cloud answer',async t=>{
  const {x,ref,read,step}=setup(t)
  step(120000)
  assert.equal((await x.recoverResult(ref,()=>read(1))).decision,'NO_RESULT')
  step(120000)
  const r=await x.recoverResult(ref,()=>read(2))
  assert.equal(r.send,false)
  assert.equal(r.token,undefined)
  assert.equal(x.receipts(ref)[0].source,'RECOVERY')
  assert.equal(x.recordVerified(ref,read(2)).decision,'NO_RESULT')
  assert.throws(()=>x.receipts({...ref,project:'other'}))
})
test('reject future data, wrong identity, pause, stop and outstanding external ack',async t=>{
  const {x,y,ref,read,step}=setup(t)
  assert.throws(()=>x.recordVerified(ref,read(2)))
  step(120000)
  for(const patch of [{source:'RECOVERY'},{trusted:false},{complete:false},{workspace:'WS2'}])
    assert.throws(()=>x.recordVerified(ref,{...read(2),...patch}))
  assert.equal(x.observe(ref,read(2)).decision,'ACCEPT')
  assert.equal(x.recordVerified(ref,read(2)).decision,'ALREADY_RESERVED')
  step(120000)
  await x.recoverResult(ref,()=>{y.control(ref,'PAUSE');return read(2)})
  assert.deepEqual(x.receipts(ref),[])
  x.control(ref,'STOP')
  assert.equal(x.recordVerified(ref,read(2)).decision,'HOLD')
})
