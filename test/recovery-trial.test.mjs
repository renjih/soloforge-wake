import test from 'node:test'
import assert from 'node:assert/strict'
import {checkCalls} from '../tools/relay-accept.mjs'
import {recoveryTrial,verifyRecoveryWindow} from '../tools/recovery-trial.mjs'
const o={agents:{chatgpt:'a',gemini:'b'},ids:{chatgpt:'123',gemini:'456'},workspace:'space',conversation:'dm_lab',
  run:'A'.repeat(20),sender:'a@example.invalid',inbox:'b@example.invalid',
  after:'2030-01-01T12:01:00Z',until:'2030-01-01T13:00:00Z'}
test('only the two read-only calls after binding and event resolution may commute',()=>{
  const snapshot={agents:o.agents,named:true,history:{conversation_id:'dm_lab'},parallelFinalReads:true}
  const ops=['use_relay_identity','get_event','list_relay_agents','read_relay_conversation'].map(
    (k,i)=>({tool:'agent_relay_in_chatgpt.'+k,type:'mcpToolCall',status:'completed',
      arguments:[{name:'a'},{eventId:'event'},{status:'all',include_stale:true},{agent:'b',limit:30}][i]}))
  assert.equal(checkCalls(ops,snapshot,true)[1],ops[3])
  assert.throws(()=>checkCalls(ops,{...snapshot,parallelFinalReads:false},true))
  assert.throws(()=>checkCalls(ops,snapshot,false))
  for(const invalid of [[0,2,1,3],[0,1,3,3],[0,1,2,3,3],[1,0,2,3]])
    assert.throws(()=>checkCalls(invalid.map(i=>ops[i]),snapshot,true))
  ops[3].arguments.agent='other'
  assert.throws(()=>checkCalls(ops,snapshot,true))
})
test('one missing marker grant is pinned to the declared pair, finite window and one run',()=>{
  const t=recoveryTrial(o)
  for(const s of [t.reviewer,t.monitor,t.event])for(const k of [o.run,o.workspace,o.conversation,o.until])assert(s.includes(k))
  assert(t.reviewer.includes('No Relay sends')&&t.reviewer.includes('in:anywhere'))
  assert(t.monitor.includes(t.filter)&&t.event.includes('use_relay_identity'))
  for(const patch of [{conversation:'text; run'},{ids:{chatgpt:123,gemini:'456'}},{run:'B'.repeat(19)},
    {workspace:'a b'},{inbox:o.sender},{after:o.until}])assert.throws(()=>recoveryTrial({...o,...patch}))
})
test('scheduled alone does not prove prior enrollment, minimum delay, exclusive writer or one mail',()=>{
  const b={...o,registered:'2030-01-01T12:00:00Z',ask:'2030-01-01T12:00:10Z',planned:'2030-01-01T12:03:00Z',
    started:'2030-01-01T12:02:00Z',checkAt:'2030-01-01T12:02:30Z',sent:'2030-01-01T12:02:40Z',
    finished:'2030-01-01T12:02:45Z',onlyWriter:true,mailCount:1}
  assert.equal(verifyRecoveryWindow(b).startMinusPlan,-60)
  for(const p of [{registered:b.ask},{started:b.ask},{onlyWriter:false},{mailCount:2},{finished:b.until},
    {ask:'2030-01-01T12:01:30Z'}])assert.throws(()=>verifyRecoveryWindow({...b,...p}))
})
