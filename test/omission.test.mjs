import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {verifyOmission} from '../tools/recovery-trial.mjs'
const read=()=>JSON.parse(readFileSync(new URL('../evidence/relay-omission.json',import.meta.url),'utf8'))
test('prearmed missing signal, returned DM and actual worker final are verified separately',()=>{
  const r=verifyOmission(read())
  assert.equal(r.askToSignal,445)
  assert.equal(r.resultToWorker,113)
  assert.equal(r.resultToAck,154)
  assert.equal(r.askToAck,661)
  assert.equal(r.normalDelivery,false)
  assert.equal(r.signalCount,1)
})
test('never count post-hoc recovery, existing markers, wrong turns or unverified result as success',()=>{
  for(const edit of [x=>x.arm.registered=x.arm.ask,x=>x.arm.accountProbe.mail[1]++,
    x=>x.arm.activeAfter=true,x=>x.arm.runs++,x=>x.arm.sent=x.arm.started,
    x=>x.arm.reported='HOLD',x=>x.proof.rows[0].originalMatched=false,
    x=>x.proof.events[0].trustedSender=false,x=>x.proof.turns[0].items.pop(),
    x=>x.proof.resultReceipts[0].message_id='wrong']){
    const x=read()
    edit(x)
    assert.throws(()=>verifyOmission(x))
  }
})
