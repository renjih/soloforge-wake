import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {verifyReturn,returnTrial} from '../tools/return-trial.mjs'
const read=()=>JSON.parse(readFileSync(new URL('../evidence/relay-return.json',import.meta.url),'utf8'))
test('reverse control emits only a read check and rejects overlapping identifiers and malformed pins',()=>{
  const o={agents:{chatgpt:'alpha',gemini:'beta'},ids:{chatgpt:'101',gemini:'102'},workspace:'lab',conversation:'private',
    inbox:'b@example.invalid',sender:'a@example.invalid',run:'A'.repeat(20),primaryRun:'B'.repeat(20),
    after:'2024-06-13T14:33:00Z',until:'2024-06-13T15:09:00Z',cursor:'128',anchor:'100000000000000003'}
  const p=returnTrial(o)
  assert.equal(p.schedulerPermission,'READ_ONLY')
  assert.equal(p.installAutomatically,false)
  assert.ok(!/send_email|send_relay_message|subscribe_to_events/.test(p.prompt))
  assert.ok(p.prompt.includes(o.anchor)&&p.prompt.includes('cursor "128"'))
  for(const patch of [{cursor:128},{anchor:42},{primaryRun:o.run},{cursor:'1 " send'}])
    assert.throws(()=>returnTrial({...o,...patch}))
})
test('controlled recovery is not an immediate acknowledgment',()=>{
  const r=verifyReturn(read())
  assert.equal(r.resultToRecovery,328.288)
  assert.equal(r.schedulerLag,69.663)
  assert.equal(r.primaryAck,null)
  assert.equal(r.liveRunVerified,false)
})
test('reject a second send, untrusted data, mismatched event, manual or unbounded recovery',()=>{
  for(const change of [d=>d.gemini.push(d.gemini.at(-1)),d=>d.primary.ack='accepted',
    d=>d.event.trustedSender=false,d=>d.lookups[1].eventId='other',
    d=>d.prepared=d.primary.started,d=>d.recovery.status='failed',
    d=>d.recovery.enabled=true,d=>d.recovery.output+=' guessed',
    d=>d.recovery.observed.push(['send_relay_message',d.recovery.started]),
    d=>d.messages.reverse(),d=>d.recovery.completed=d.until]){
    const d=read();change(d);assert.throws(()=>verifyReturn(d))
  }
})
