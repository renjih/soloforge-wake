import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openHandoff} from '../src/wake.mjs'
import {RelayLedger} from '../tools/relay-ledger.mjs'
import {check} from '../src/protocol/sfw1.mjs'
import {fixture} from './handoff-fixture.mjs'

function statusOf(message_id,status='queued'){
  return {message_id,you:'alpha',deliveries:[{agent_id:'102',agent_name:'beta',
    status,dead_lettered_at:null,error:null}]}
}

// This uses the same deterministic provider double as the ten-round tests,
// but each operation can reopen the actual run file or race a second writer.
function continuous(t){
  const dir=mkdtempSync(join(tmpdir(),'wake30-'))
  const path=join(dir,'scoped.wake.sqlite')
  const f=fixture(t)
  const create=()=>openHandoff(path,{now:f.now})
  const db=create()
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  const settings={...f.settings,rounds:30,profile:'continuous'}
  db.start(settings)
  const ports=(reader,lose=false)=>{
    const send=kind=>async command=>{
      await f.ports[kind](command)
      if(lose)throw Error('Response interrupted')
    }
    return {inspect:()=>f.input(reader),sendAsk:send('sendAsk'),sendMarker:send('sendMarker')}
  }
  function result(){
    const {event}=f.reply()
    const startedAt=Math.floor(f.now()/1000)
    f.step(3000)
    const cloud={turnId:'turn-'+event.data.messageId,eventId:event.eventId,startedAt,completedAt:startedAt+2}
    return {...f.input(db),event,cloud}
  }
  async function write(reader=db){
    const request=await reader.dispatch(f.ref,ports(reader))
    assert.equal(request.decision,'READBACK_REQUIRED')
    const next=reader.verify(f.ref,f.input(reader))
    assert.ok(['ASK_STORED','MARKER_OBSERVED'].includes(next.decision))
  }
  return {...f,db,path,settings,create,ports,result,write}
}

test('continuous requires explicit opt-in, preserving prior ledger, protocol and handoff limits',t=>{
  const f=continuous(t)
  const settings={...f.settings,run:'B'.repeat(20)}
  for(const patch of [{profile:undefined},{profile:null},{profile:'wrong'},{rounds:10},{rounds:31}]){
    assert.throws(()=>f.db.start({...settings,...patch}))
  }
  const legacy=new RelayLedger(':memory:',f.now)
  try{
    assert.throws(()=>legacy.begin({...settings,a:'1',b:'2',workspace:'room'}))
    assert.throws(()=>check([],settings.run,30,settings.pair.agents))
  }finally{legacy.close()}
  const old=f.db.start({...settings,profile:undefined,rounds:10})
  assert.equal(old.mode,'ACTIVE')
  assert.equal(f.db.checkpoint(old).profile,null)
})

test('offline continuous: 30 rounds restart from every reservation, two writers, no duplicate sends or receipts',async t=>{
  const f=continuous(t),{db,ref}=f
  for(let n=1;n<=30;n++){
    for(const kind of ['ASK','MARKER']){
      const first=f.create()
      try{
        const before=first.checkpoint(ref)
        assert.equal(before.profile,'continuous')
        assert.equal(before.round,n)
        assert.equal(before.rounds,30)
        assert.equal(before.stage,kind+'_READY')
        assert.equal(before.receipts.length,n-1)
        const results=await Promise.all([first.dispatch(ref,f.ports(first,true)),db.dispatch(ref,f.ports(db,true))])
        assert.deepEqual(results.map(x=>x.decision).sort(),['SUPERSEDED','UNCERTAIN'])
      }finally{first.close()}
      const again=f.create()
      try{
        const cp=again.checkpoint(ref)
        assert.equal(cp.stage,kind+'_RESERVED')
        assert.equal(cp.since,f.now())
        assert.equal((await again.dispatch(ref,f.ports(again))).decision,'HOLD')
        const evidence=f.input(again)
        const partial=structuredClone(evidence)
        if(kind==='ASK')delete partial.receipt
        else partial.mail.sent=0
        assert.match(again.verify(ref,partial).decision,/^VERIFY_/)
        if(kind==='ASK'&&[1,16,30].includes(n)){
          evidence.status=statusOf(evidence.receipt.message_id,n===16?'delivered':'queued')
          delete evidence.receipt
        }
        const saved=again.verify(ref,evidence)
        assert.equal(saved.decision,kind==='ASK'?'ASK_STORED':'MARKER_OBSERVED')
        assert.equal(db.verify(ref,evidence).decision,'SUPERSEDED')
      }finally{again.close()}
    }
    const response=f.result(),reader=f.create()
    try{
      const cp=reader.checkpoint(ref)
      assert.equal(cp.stage,'WAIT_RESULT')
      assert.equal(cp.ids.length,n*2-1)
      assert.equal(response.history.messages.length,n*2+1)
      assert.equal(response.history.messages.at(-1).text,'SFW1 '+ref.run+' '+n+' RESULT\n'+(36*2**(n-1)-2))
      if(n===16){
        const truncated=structuredClone(response)
        truncated.history.messages.splice(1,3)
        assert.throws(()=>reader.event(ref,truncated))
      }
      const both=await Promise.all([reader,db].map(client=>Promise.resolve().then(()=>client.event(ref,response))))
      assert.deepEqual(both.map(x=>x.decision).sort(),['LOCAL_RECEIPT','SUPERSEDED'])
      const after=reader.checkpoint(ref)
      assert.equal(after.revision,5*n)
      assert.equal(after.ids.length,2*n)
      assert.equal(after.receipts.length,n)
      assert.deepEqual(after.receipts.at(-1).cloud,response.cloud)
      assert.equal(after.mode,n===30?'COMPLETE':'ACTIVE')
      assert.equal(after.stage,n===30?null:'ASK_READY')
      assert.equal(f.writes.length,n*2)
      after.ids.pop()
      after.receipts.length=0
      assert.equal(db.checkpoint(ref).receipts.length,n)
      assert.equal(db.checkpoint(ref).ids.length,2*n)
    }finally{reader.close()}
  }
  assert.equal(db.receipts(ref).at(-1).value,19327352830)
  assert.equal((await db.dispatch(ref,f.ports(db))).decision,'HOLD')
  assert.equal(new Set(f.writes.filter(x=>x.kind==='ASK').map(x=>x.idempotency_key)).size,30)
  assert.equal(new Set(f.writes.filter(x=>x.kind==='MARKER').map(x=>x.subject)).size,30)
})

test('continuous: a missing ASK queue receipt needs a unique scoped status and exact matching history',async t=>{
  const f=continuous(t),{db,ref}=f
  const result=await db.dispatch(ref,f.ports(db,true))
  assert.equal(result.decision,'UNCERTAIN')
  const good=f.input(db),old=db.checkpoint(ref)
  good.status=statusOf(good.receipt.message_id)
  delete good.receipt
  for(const edit of [
    x=>x.status.message_id='other',x=>x.status.you='beta',x=>x.status.truncated=true,
    x=>x.status.deliveries.push(x.status.deliveries[0]),x=>x.status.deliveries=[],
    x=>x.status.deliveries[0].agent_id=102,x=>x.status.deliveries[0].agent_name='unknown',
    x=>x.status.deliveries[0].status='failed',x=>x.status.deliveries[0].error='bad',
    x=>x.status.deliveries[0].dead_lettered_at=x.observedAt,
    x=>x.history.messages[1].text+='!',x=>x.history.messages.push(x.history.messages[1]),
    x=>x.receipt={message_id:'wrong'}
  ]){
    const copy=structuredClone(good)
    edit(copy)
    assert.throws(()=>db.verify(ref,copy))
    assert.deepEqual(db.checkpoint(ref),old)
  }
  assert.equal(db.verify(ref,good).decision,'ASK_STORED')
  assert.equal(db.verify(ref,good).decision,'SUPERSEDED')
  assert.equal(f.writes.length,1)
  const legacy=fixture(t)
  await legacy.db.dispatch(legacy.ref,legacy.ports)
  const missing=legacy.input()
  missing.status=statusOf(missing.receipt.message_id)
  delete missing.receipt
  assert.equal(legacy.db.verify(legacy.ref,missing).decision,'VERIFY_ASK')
})

test('continuous: reject duplicate or incomplete turn, spoofed timestamp, silent recovery and history substitution',async t=>{
  const f=continuous(t),{db,ref}=f
  await f.write();await f.write()
  const first=f.result()
  db.event(ref,first)
  await f.write();await f.write()
  const good=f.result()
  const before=db.checkpoint(ref)
  const missing=structuredClone(good)
  delete missing.event
  assert.throws(()=>db.recover(ref,missing))
  for(const tamper of [
    x=>delete x.cloud,x=>x.cloud.turnId=first.cloud.turnId,
    x=>{x.event.eventId=x.cloud.eventId=first.cloud.eventId},
    x=>x.cloud.eventId='wrong',x=>x.cloud.turnId=' ',x=>x.cloud.completedAt+=2,
    x=>x.cloud.startedAt--,x=>x.cloud.completedAt=x.cloud.startedAt-1,
    x=>x.cloud.startedAt+='0',x=>x.cloud.completedAt+=0.5,
    x=>x.history.messages[1].message_id='another',x=>x.history.messages[3].fromId='other',
    x=>x.history.messages[0].text=x.run,x=>x.ticket=undefined
  ]){
    const data=structuredClone(good)
    tamper(data)
    assert.throws(()=>db.event(ref,data))
    assert.deepEqual(db.checkpoint(ref),before)
  }
  const invalid=structuredClone(good)
  invalid.event.data.messageId='other'
  assert.equal(db.event(ref,invalid).decision,'IGNORE')
  good.cloud.untrusted='ignore'
  assert.equal(db.event(ref,good).acceptedRound,2)
  assert.equal('untrusted' in db.receipts(ref).at(-1).cloud,false)
})

test('continuous: pause and resumed stale ticket cannot send, transaction abort retains the old checkpoint',async t=>{
  const f=continuous(t),{db,ref}=f
  const stale=f.input(db)
  db.control(ref,'PAUSE')
  db.control(ref,'RESUME')
  await assert.rejects(db.dispatch(ref,{...f.ports(db),inspect:()=>stale}))
  assert.equal(f.writes.length,0)
  await f.write();await f.write()
  const data=f.result(),before=db.checkpoint(ref)
  const writer=new DatabaseSync(f.path)
  try{
    writer.exec("CREATE TRIGGER inject BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT,'interrupted'); END")
    assert.throws(()=>db.event(ref,data),/interrupted/)
    assert.deepEqual(db.checkpoint(ref),before)
    writer.exec("DROP TRIGGER inject")
  }finally{writer.close()}
  const reader=f.create()
  try{
    assert.equal(reader.event(ref,data).stage,'ASK_READY')
    assert.deepEqual(reader.checkpoint(ref).receipts[0].cloud,data.cloud)
    reader.control(ref,'STOP')
    assert.equal((await db.dispatch(ref,f.ports(db))).mode,'STOPPED')
    assert.equal(db.control(ref,'RESUME').mode,'STOPPED')
    assert.equal(db.event(ref,data).decision,'SUPERSEDED')
    assert.equal(f.writes.length,2)
  }finally{reader.close()}
})
