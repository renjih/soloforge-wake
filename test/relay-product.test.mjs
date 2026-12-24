
test('retry hints survive reopening, while late 503 responses cannot revive a revoked or stopped run',async t=>{
  const {c,open,advance}=setup(t)
  advance(120000)
  const limited=await c.reconcile(ref,async()=>{throw {status:429,retryAfterMs:240000}})
  assert.equal(limited.due,base+360000)
  const other=open()
  try{
    advance(120000)
    assert.equal(other.inspect(ref).decision,'WAIT')
    advance(120000)
    const r=await other.reconcile(ref,async()=>{c.control(ref,'STOP');throw {status:503}})
    assert.equal(r.decision,'HOLD')
    assert.equal(r.mode,'STOPPED')
  }finally{other.close()}
})
test('new acceptance supersedes a late timed-out recovery read',async t=>{
  const {c,advance}=setup(t)
  advance(120000)
  const r=await c.reconcile(ref,async()=>{c.observe(ref,event(2));throw {name:'TimeoutError'}})
  assert.equal(r.decision,'SUPERSEDED')
  assert.equal(r.phase,'ACK_PENDING')
})
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {RelayLedger} from '../tools/relay-ledger.mjs'
import {timeline,stats,historical,stages,millis} from '../tools/trace.mjs'
import {spawn} from 'node:child_process'
const base=Date.parse('2024-06-12T19:39:00Z'),ts=(v=0)=>new Date(base+v).toISOString()
const ref={project:'P1',run:'LABTASK1'}
const config={...ref,workspace:'WS',a:'A',b:'B',rounds:2,until:ts(3600000)}
test('crash before START can be recovered once, fencing the original worker across restart',async t=>{
  const {c,open,advance}=setup(t)
  const old=c.observe(ref,event(1)),other=open()
  try{
    const read=async()=>event(1,{ready:true})
    advance(120000)
    const next=await other.reconcile(ref,read)
    assert.equal(next.decision,'WORK')
    assert.equal(next.source,'RECOVERY')
    assert.notEqual(next.token,old.token)
    assert.equal(next.idempotencyKey,old.idempotencyKey)
    assert.throws(()=>c.confirm(ref,{...old,action:'START'}))
    advance(120000)
    assert.equal((await c.reconcile(ref,read)).decision,'ALREADY_RESERVED')
    assert.equal(other.confirm(ref,{...next,action:'START'}).phase,'RUNNING')
    advance(1800000)
    assert.equal((await c.reconcile(ref,read)).decision,'ALREADY_RESERVED')
  }finally{other.close()}
})
test('history read races START, PAUSE, STOP, or a normal acceptance without overriding any winner',async t=>{
  for(const action of ['START','PAUSE','STOP','ACCEPT']){
    const {c,advance}=setup(t)
    const grant=c.observe(ref,event(1));advance(120000)
    const r=await c.reconcile(ref,async()=>{
      if(action==='START')c.confirm(ref,{...grant,action})
      else if(action==='ACCEPT')assert.equal(c.observe(ref,event(2)).decision,'ACCEPT')
      else c.control(ref,action)
      return event(1,{ready:true})
    })
    assert(['HOLD','SUPERSEDED'].includes(r.decision))
    assert(!r.token)
  }
})
test('temporary network and rate failures back off, then recover a missed result exactly once',async t=>{
  const {c,advance}=setup(t)
  let reads=0
  const read=async()=>{reads++;if(reads<=2)throw {status:reads===1?503:429};return event(2)}
  assert.equal((await c.reconcile(ref,read)).decision,'WAIT')
  for(const wait of [120000,120000]){
    advance(wait)
    assert.equal((await c.reconcile(ref,read)).decision,'RETRY_READ')
    assert.equal((await c.reconcile(ref,read)).decision,'WAIT')
  }
  advance(240000)
  const grant=await c.reconcile(ref,read)
  assert.equal(grant.decision,'ACCEPT')
  assert.equal(c.observe(ref,event(2)).decision,'ALREADY_RESERVED')
  c.confirm(ref,{...grant,action:'ACCEPT'})
  assert.equal(reads,3)
})
test('revoked grant or an expired run stops recovery and never executes a claim',async t=>{
  const {c,advance}=setup(t)
  advance(120000)
  const denied=await c.reconcile(ref,async()=>{throw {status:403}})
  assert.equal(denied.mode,'AUTH_REQUIRED')
  c.control(ref,'RESUME')
  advance(120000)
  const late=await c.reconcile(ref,async()=>{advance(3600000);return event(2)})
  assert.equal(late.mode,'EXPIRED')
  assert(!late.token)
})
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'sfw-ledger-')),db=join(dir,'lab.db')
  let ms=base
  const open=()=>new RelayLedger(db,()=>ms)
  const c=open();c.begin(config)
  t.after(()=>{c.close();rmSync(dir,{recursive:true,force:true})})
  return {c,db,open,advance:v=>ms+=v}
}
function event(count,patch={}){
  const messages=[17,34,35,70].slice(0,count).map((v,i)=>({
    text:'SFW1 LABTASK1 '+(1+Math.floor(i/2))+(i%2?' RESULT':' ASK')+'\n'+v,
    sender:i%2?'Example-Gemini':'Example-ChatGPT',created_at:ts(),
    fromId:i%2?'B':'A',toId:i%2?'A':'B',message_id:'m'+(i+1)
  }))
  return {trusted:true,workspace:'WS',complete:true,source:'EVENT',messages,
    actorId:count%2?'B':'A',eventMessageId:'m'+count,...patch}
}
test('historical control separates waiting for the schedule from running the check',()=>{
  const r=historical()
  assert.equal(r.control.returnToStart.mean,612.163)
  assert.equal(r.control.startToAck.mean,36.431)
  assert.equal(r.relay.askToReturn.mean,37.9)
  assert.equal(r.relay.returnToNextAsk.n,9)
  assert.equal(r.recurring.askToReturn.missing,1)
})
test('trace strips unrelated data and never treats a subsequent task as ACK',()=>{
  assert.equal(stages.length,18)
  const input={route:'relay-event',round:1,observed:{resultSubmitted:{utc:ts(),source:'dm-log',private:'secret'},nextStarted:{utc:ts(5000),source:'dm-log'}}}
  const r=timeline(input)
  assert.equal(r.seconds.returnToAck,null)
  assert.equal(r.seconds.resultToNext,5)
  assert(!JSON.stringify(r).includes('secret'))
  input.observed.nextStarted.utc=ts(-50)
  assert.throws(()=>timeline(input))
  input.observed.nextStarted.source='local-test'
  assert.throws(()=>timeline(input))
  assert.throws(()=>millis('2026-02-31T00:00:00Z'))
  assert.deepEqual(stats([null,4,1,3,2]),{n:4,missing:1,mean:2.5,median:2.5,p95:4,max:4})
  assert.equal(stats([null]).max,null)
})
test('lost return event recovered from full history without rerunning the agent',t=>{
  const {c}=setup(t)
  const w=c.observe(ref,event(1))
  assert.equal(c.confirm(ref,{...w,action:'START'}).phase,'RUNNING')
  assert.equal(c.confirm(ref,{...w,action:'FINISH'}).phase,'WAIT_RESULT')
  const a=c.observe(ref,event(2,{source:'RECOVERY'}))
  assert.equal(a.decision,'ACCEPT')
  assert.equal(c.observe(ref,event(2)).decision,'ALREADY_RESERVED')
  assert.equal(c.confirm(ref,{...a,action:'ACCEPT'}).round,2)
  assert.equal(c.observe(ref,event(2)).decision,'WAIT_SEND')
  assert.equal(c.observe(ref,event(3)).value,35)
  const last=c.observe(ref,event(4))
  assert.equal(c.confirm(ref,{...last,action:'ACCEPT'}).mode,'COMPLETE')
  assert.equal(c.observe(ref,event(4)).decision,'HOLD')
})
test('independent processes race event and recovery with a single durable ACK',async t=>{
  const {db,c}=setup(t)
  const url=new URL('../tools/relay-ledger.mjs',import.meta.url).href
  const run=source=>new Promise((resolve,reject)=>{
    const code='import {RelayLedger} from '+JSON.stringify(url)+'; const c=new RelayLedger('+JSON.stringify(db)+',()=>'+base+');console.log(c.observe('+JSON.stringify(ref)+','+JSON.stringify(event(2,{source}))+').decision);c.close()'
    const cp=spawn(process.execPath,['--input-type=module','-e',code],{windowsHide:true})
    let out=''
    cp.stdout.on('data',v=>out+=v)
    cp.on('error',reject)
    cp.on('close',n=>n?reject(Error('child failed')):resolve(out.trim()))
  })
  assert.deepEqual((await Promise.all([run('EVENT'),run('RECOVERY')])).sort(),['ACCEPT','ALREADY_RESERVED'])
  assert.equal(c.observe(ref,event(2)).decision,'ALREADY_RESERVED')
})
test('restart, stale trigger, lost send acknowledgement and paused or stopped sessions',t=>{
  const {c,open}=setup(t)
  c.observe(ref,event(1))
  const c2=open()
  try{
    assert.equal(c2.observe(ref,event(1)).decision,'ALREADY_RESERVED')
    assert.equal(c2.observe(ref,event(2,{eventMessageId:'m1'})).decision,'IGNORE')
    c.control(ref,'PAUSE')
    assert.equal(c2.observe(ref,event(2)).decision,'HOLD')
    c2.control(ref,'RESUME')
    assert.equal(c.observe(ref,event(2)).decision,'ACCEPT')
    c2.control(ref,'STOP')
    assert.equal(c.control(ref,'RESUME').mode,'STOPPED')
    assert.equal(c.observe(ref,event(2)).decision,'HOLD')
    assert.throws(()=>c.begin(config))
  }finally{c2.close()}
})
test('untrusted sender, inconsistent IDs, truncated pages, duplicate messages, project isolation',t=>{
  const {c}=setup(t)
  for(const patch of [{workspace:'other'},{trusted:false},{actorId:'A'},{complete:false},{source:'MAIL'}])
    assert.throws(()=>c.observe(ref,event(1,patch)))
  const e=event(1);e.messages[0].fromId='spoof'
  assert.throws(()=>c.observe(ref,e))
  const d=event(2);d.messages.push({...d.messages[1],message_id:'m3'})
  assert.throws(()=>c.observe(ref,d))
  assert.equal(c.observe(ref,event(3)).decision,'GAP')
  assert.throws(()=>c.control({...ref,project:'P2'},'STOP'))
  const other=c.begin({...config,run:'LABTASK2',project:'P2'})
  assert.equal(c.observe(other,event(1)).decision,'IGNORE')
  assert.equal(c.list('P1').length,1)
  assert.equal(c.list('P2')[0].phase,'WAIT_SEND')
  assert.equal(c.observe(ref,event(1)).decision,'WORK')
  const edited=event(2);edited.messages[0].message_id='new'
  assert.equal(c.observe(ref,edited).decision,'CONFLICT')
})
test('no duplicate work after a slow claim, bounded recovery and expired credentials',t=>{
  const {c,advance}=setup(t)
  assert.equal(c.observe(ref,{authorized:false}).mode,'AUTH_REQUIRED')
  c.control(ref,'RESUME')
  assert.equal(c.observe(ref,event(1,{source:'RECOVERY'})).decision,'WAIT_WAKE')
  const w=c.observe(ref,event(1))
  c.confirm(ref,{...w,action:'START'})
  advance(1200000)
  assert.equal(c.inspect(ref).decision,'WAIT')
  for(const wait of [600000,120000,240000]){
    advance(wait)
    assert.equal(c.inspect(ref).decision,'READ_ONLY')
    assert.equal(c.observe(ref,event(1,{source:'RECOVERY',ready:true})).decision,'ALREADY_RESERVED')
  }
  advance(480000)
  assert.equal(c.inspect(ref).decision,'ESCALATE')
  advance(1100000)
  assert.equal(c.list('P1')[0].mode,'EXPIRED')
  assert.equal(c.control(ref,'RESUME').mode,'EXPIRED')
})
