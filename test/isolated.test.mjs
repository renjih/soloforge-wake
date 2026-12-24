import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {verifyIsolated} from '../tools/isolated.mjs'
const read=()=>JSON.parse(readFileSync(new URL('../evidence/relay-isolated.json',import.meta.url),'utf8'))
test('replay a second ten-round chain under the separately named receiver',()=>{
  const v=verifyIsolated(read())
  assert.equal(v.rounds,10)
  assert.equal(v.timeline.at(-1).value,18430)
  assert.equal(v.liveRunVerified,false)
  assert.equal(v.modelTime,null)
  assert.equal(v.communicationOnly,null)
})
test('only a strictly evidenced missing queue identity may be reconciled using actual DM and event',()=>{
  const x=read()
  const r=x.receipts[0]
  assert.equal(r.recipient_agent_id,null)
  for(const patch of [{recipient_agent_id:100},{recipient_agent_id:'wrong'},
    {recipient_reachability:{reason:'unknown'}},{delivery:'queued_offline'},
    {delivery_receipt:{status:'queued',agent_id:x.peerId}},{delivery_receipt:{status:'queued',error:'failure'}}]){
    const d=read();Object.assign(d.receipts[0],patch)
    assert.throws(()=>verifyIsolated(d))
  }
})
test('no acceptance from unrelated thread, mixed runs, lost receipt, duplicate, stale or wrong-source data',()=>{
  for(const edit of [d=>d.named=false,d=>d.strictQueue=false,d=>d.history.earlier='more',
    d=>d.history.messages.push(d.history.messages[0]),d=>d.resultReceipts.reverse(),d=>d.receipts.splice(0,1),
    d=>d.turns[3].items[1].arguments.name='foreign',d=>d.events[3].data.agent='foreign',
    d=>d.events[0].detail.createdAt=d.rows[0].mailSent,d=>d.events[8].trustedSender=false,
    d=>d.rows[0].originalMatched=false,d=>d.rows[2].mailInbox=d.rows[1].mailInbox,
    d=>d.rows[3].getReturn=d.rows[2].getReturn,d=>d.rows[0].geminiCalls.pop(),
    d=>d.rows[1].geminiCalls.push(d.rows[1].geminiCalls.at(-1)),d=>d.turns[0].items[5].arguments.query='in:sent',
    d=>d.until=d.rows[1].mailSent,d=>d.turns[9].items.at(-1).text='FINAL 10 18430']){
    const d=read()
    edit(d)
    assert.throws(()=>verifyIsolated(d))
  }
})
