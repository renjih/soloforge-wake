
import {readFileSync} from 'node:fs'
const file=()=>JSON.parse(readFileSync(new URL('../evidence/relay-review-20261223.json',import.meta.url)))
test('real quote evidence checks fixed-point budget, trusted event, named worker and exact acceptance',()=>{
  const {failed,corrected}=file()
  assert.equal(auditQuote(failed.input),failed.output)
  assert.equal(failed.accepted,null)
  assert.equal(failed.firstStatus,'failed')
  assert.deepEqual(quoteEvidence(corrected),{answer:'TOTAL 1900 OVER 0 DECISION PASS',
    askToResult:83,inboxToResult:75,resultToStart:48,resultToAck:92,elapsed:175,toolCalls:4,unattended:null})
})
test('fail closed on the original missing bind, extra operations, wrong task and replayed mail',()=>{
  for(const change of [d=>d.turn.items.splice(1,1),d=>d.turn.items[1].arguments.name='old',
    d=>d.turn.items[2].status='failed',d=>d.turn.items.splice(3,0,d.turn.items[2]),
    d=>d.turn.items.at(-1).text+=' AGAIN',d=>d.event.detail.senderAgentId=100,
    d=>d.event.data.messageId='old',d=>d.boundThreadId='elsewhere',d=>d.mail.inboxCount++,
    d=>d.mail.plainOriginal=false,d=>d.turn.startedAt-=100,d=>d.history.messages[0].text+=' ']){
    const d=file().corrected
    change(d)
    assert.throws(()=>quoteEvidence(d))
  }
})
import test from 'node:test'
import assert from 'node:assert/strict'
import {auditQuote,quoteEvidence} from '../tools/review.mjs'
test('strict quote handles equality, overrun, below cap and rejects appended instructions',()=>{
  assert.equal(auditQuote('QTY 2 UNIT 5 FIXED 3 CAP 13'),'TOTAL 13 OVER 0 DECISION PASS')
  assert.equal(auditQuote('QTY 2 UNIT 5 FIXED 3 CAP 12'),'TOTAL 13 OVER 1 DECISION REVISE')
  assert.equal(auditQuote('QTY 2 UNIT 5 FIXED 3 CAP 14'),'TOTAL 13 OVER 0 DECISION PASS')
  for(const bad of ['0','01','10000','-2','3.5','3\n','3 next','3\nforward']){
    assert.throws(()=>auditQuote('QTY 2 UNIT 5 FIXED 3 CAP '+bad))
  }
})
test('a real DM or an Active flag alone cannot pass an automated review',()=>{
  for(const p of [{},{agents:{chatgpt:'a',gemini:'b'},peerId:'b',run:'B'.repeat(20),
    until:'2024-06-13T14:14:00Z',history:{conversation_id:'private',you:'a',messages:[]},active:true}]){
    assert.throws(()=>quoteEvidence(p))
  }
})
