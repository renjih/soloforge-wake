import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {RelayLedger} from '../tools/relay-ledger.mjs'
import {fixture} from './handoff-fixture.mjs'

function file(t){
  const dir=mkdtempSync(join(tmpdir(),'wake-test-'))
  return {path:join(dir,'private.wake.sqlite'),cleanup:()=>rmSync(dir,{recursive:true,force:true})}
}
async function submit(f,kind){
  const {db,ref,ports,writes}=f
  const n=writes.length
  const a=await db.dispatch(ref,ports)
  assert.equal(a.decision,'READBACK_REQUIRED')
  assert.equal(writes[n].kind,kind)
  assert.equal((await db.dispatch(ref,ports)).decision,'HOLD')
  assert.equal(writes.length,n+1)
  const receipt=db.verify(ref,f.input())
  assert.equal(receipt.decision,kind==='ASK'?'ASK_STORED':'MARKER_OBSERVED')
  assert.equal(receipt.cloudAck,false)
}
test('simulation: 10 rounds, local receipt creates one successor with no network I/O',async t=>{
  const f=fixture(t),{db,ref,writes}=f
  for(let n=1;n<=10;n++){
    await submit(f,'ASK')
    await submit(f,'MARKER')
    assert.equal(writes.at(-1).subject,'SFW1 '+ref.run+' '+n+' ASK')
    const evidence=f.reply(),recovery={...evidence}
    delete recovery.event
    const receipt=n%2?db.event(ref,evidence):db.recover(ref,recovery)
    assert.equal(receipt.decision,'LOCAL_RECEIPT')
    assert.equal(receipt.acceptedRound,n)
    assert.equal(receipt.stage,n===10?null:'ASK_READY')
    assert.equal(receipt.cloudAck,false)
    assert.equal(receipt.send,false)
    assert.equal(db.event(ref,evidence).decision,'SUPERSEDED')
    assert.equal(db.recover(ref,recovery).decision,'SUPERSEDED')
    assert.equal(writes.length,n*2)
  }
  assert.equal(db.receipts(ref).length,10)
  assert.equal(db.receipts(ref).at(-1).value,18430)
  assert.equal(db.status(ref).mode,'COMPLETE')
  assert.equal((await db.dispatch(ref,f.ports)).decision,'HOLD')
})
test('two connections, lost responses on both transports, restart and recovery never repeat sends',async t=>{
  const {path,cleanup}=file(t),f=fixture(t,path),{db,ref,writes,ports}=f
  t.after(cleanup)
  const next=f.open()
  try{
    for(const name of ['sendAsk','sendMarker']){
      const failing={...ports,[name]:async c=>{await ports[name](c);throw Error('lost')}}
      const both=await Promise.all([db.dispatch(ref,failing),next.dispatch(ref,failing)])
      assert.deepEqual(both.map(x=>x.decision).sort(),['SUPERSEDED','UNCERTAIN'])
      const reopened=f.open()
      try{
        assert.equal((await reopened.dispatch(ref,ports)).decision,'HOLD')
        const data=f.input(reopened)
        const uncertain=structuredClone(data)
        if(name==='sendAsk')delete uncertain.receipt
        else uncertain.mail.sent=0
        assert.match(reopened.verify(ref,uncertain).decision,/^VERIFY_/)
        assert.equal(reopened.verify(ref,data).stage,name==='sendAsk'?'MARKER_READY':'WAIT_RESULT')
      }finally{reopened.close()}
    }
    const event=f.reply(),recovery={...event}
    delete recovery.event
    assert.equal(next.recover(ref,recovery).decision,'LOCAL_RECEIPT')
    assert.equal(db.event(ref,event).decision,'SUPERSEDED')
    assert.equal(writes.length,2)
    assert.equal(db.receipts(ref).length,1)
    const legacy=new RelayLedger(path,f.now)
    try{
      assert.equal(legacy.list(ref.project).length,0)
      assert.throws(()=>legacy.control(ref,'STOP'))
      legacy.begin({...ref,run:'OLDENTRY',a:'a',b:'b',workspace:'ws',until:f.settings.until})
      assert.equal(db.list(ref.project).length,1)
      assert.throws(()=>db.control({...ref,run:'OLDENTRY'},'STOP'))
    }finally{legacy.close()}
  }finally{next.close()}
})
test('fault injection: receipt and successor cannot be committed separately',async t=>{
  const {path,cleanup}=file(t),f=fixture(t,path),{db,ref}=f
  t.after(cleanup)
  await submit(f,'ASK')
  await submit(f,'MARKER')
  const event=f.reply(),db2=new DatabaseSync(path)
  try{
    db2.exec("CREATE TRIGGER fail BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT,'injected'); END")
    assert.throws(()=>db.event(ref,event),/injected/)
    assert.deepEqual(db.receipts(ref),[])
    assert.equal(db.status(ref).stage,'WAIT_RESULT')
    db2.exec('DROP TRIGGER fail')
    assert.equal(db.event(ref,event).stage,'ASK_READY')
    assert.equal(db.receipts(ref).length,1)
  }finally{db2.close()}
})
test('scope, deadline, conflicting inbox and stale reads prevent side effects',async t=>{
  const f=fixture(t),{db,ref,ports,writes}=f
  for(const mutate of [x=>x.route='other',x=>x.history.messages.shift(),x=>x.mail.marker+='A',
    x=>x.workspace='other',x=>x.receiverId=101,x=>x.authenticated=false,x=>x.rosters[1].agents[0].is_mine=false]){
    const v=f.input();mutate(v)
    await assert.rejects(db.dispatch(ref,{...ports,inspect:async()=>v}))
  }
  const conflict=f.input();conflict.mail.sent=1
  assert.equal((await db.dispatch(ref,{...ports,inspect:async()=>conflict})).decision,'CONFLICT')
  const pending=db.dispatch(ref,ports)
  db.control(ref,'PAUSE');db.control(ref,'RESUME')
  assert.equal((await pending).decision,'SUPERSEDED')
  const last=db.dispatch(ref,ports)
  f.step(3600001)
  assert.equal((await last).mode,'EXPIRED')
  assert.equal(writes.length,0)
})
test('ignore forged events, stop stale mail if result already exists and never revive a stopped run',async t=>{
  const f=fixture(t),{db,ref,ports}=f
  await submit(f,'ASK')
  const v=f.reply()
  assert.equal((await db.dispatch(ref,ports)).decision,'RESULT_AVAILABLE')
  assert.equal(f.writes.length,1)
  for(const edit of [e=>e.trustedSender=false,e=>e.name='other',e=>e.detail.senderAgentId='100',
    e=>e.data.messageId='unknown',e=>e.detail.conversationId='wrong',e=>e.detail.text+='!']){
    const copy=structuredClone(v);edit(copy.event)
    assert.equal(db.event(ref,copy).decision,'IGNORE')
  }
  assert.throws(()=>db.event(ref,{...v,event:null}))
  assert.throws(()=>db.recover(ref,v))
  db.control(ref,'STOP')
  assert.equal(db.event(ref,v).decision,'SUPERSEDED')
  assert.equal(db.event(ref,{...v,ticket:db.ticket(ref)}).decision,'HOLD')
  assert.equal(db.control(ref,'RESUME').mode,'STOPPED')
  assert.equal(db.receipts(ref).length,0)
})
