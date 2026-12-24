import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createInspector} from '../src/adapters/relay-reads.mjs'
import {fixture} from './handoff-fixture.mjs'

test('plug-in read adapter retries one structured 503 without sending twice or changing the ledger',async t=>{
  const f=fixture(t),{db,ref,settings,ports}=f
  let reads=0,retries=0
  const inspect=createInspector({
    agents:settings.pair.agents,until:settings.until,now:f.now,active:q=>db.status(q).revision===q.revision,
    wait:async ms=>{assert.equal(ms,1000);retries++;f.step(ms)},
    read:async(tool,args)=>{
      if(tool==='list_relay_agents')return settings.rosters[0]
      assert.equal(args.agent,'beta')
      if(!reads++)throw {status:503,operation:'authenticate_agent',code:'auth_unavailable',retryAfterMs:1000}
      return f.input().history
    },
    normalize:({history,roster})=>({...f.input(),rosters:[roster,settings.rosters[1]],history})
  })
  assert.equal((await db.dispatch(ref,{inspect,sendAsk:ports.sendAsk})).decision,'READBACK_REQUIRED')
  assert.equal((await db.dispatch(ref,{inspect,sendAsk:ports.sendAsk})).decision,'HOLD')
  assert.equal(reads,2)
  assert.equal(retries,1)
  assert.equal(f.writes.length,1)
})
test('replacing a transport cannot turn a rejected preflight or an unobserved write into success',async t=>{
  const f=fixture(t),{db,ref,settings}=f
  const inspect=createInspector({agents:settings.pair.agents,until:settings.until,now:f.now,
    active:()=>true,read:async()=>{throw {status:403}},normalize:()=>assert.fail('not authorized')})
  await assert.rejects(db.dispatch(ref,{...f.ports,inspect}))
  assert.equal(db.status(ref).stage,'ASK_READY')
  assert.equal(f.writes.length,0)
  await db.dispatch(ref,{...f.ports,sendAsk:async()=>({success:true})})
  assert.equal(db.verify(ref,f.input()).decision,'VERIFY_ASK')
  assert.equal(db.status(ref).stage,'ASK_RESERVED')
  assert.deepEqual(db.receipts(ref),[])
})
