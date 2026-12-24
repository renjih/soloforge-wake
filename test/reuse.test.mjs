import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {reuseProof} from '../tools/reuse.mjs'
const read=()=>JSON.parse(readFileSync(new URL('../evidence/relay-reuse.json',import.meta.url),'utf8'))
test('reused receiver retains the true failed first read, separate seeds and operational intervention',()=>{
  const r=reuseProof(read())
  assert.equal(r.separateSeeds,3)
  assert.equal(r.unassisted,2)
  assert.equal(r.automaticRecoveryVerified,false)
  assert.equal(r.liveRunVerified,false)
  assert.deepEqual(r.rows.slice(0,2).map(x=>x.resultToAck),[117,66])
  assert.equal(r.rows[1].mailToReadCall,495.712)
})
test('reject hidden operator actions, changed identity, duplicate tool, mismatched status or fabricated ACK',()=>{
  for(const edit of [d=>d.rows[0].assisted=false,d=>d.rows[0].fault=null,
    d=>d.rows[0].fault.status=401,d=>d.rows[0].readAttempts.pop(),
    d=>d.rows[1].signalMatched=false,d=>d.rows[1].provider.ack=d.now,
    d=>d.rows[2].provider.messageId=d.rows[0].provider.messageId,
    d=>d.turns[2].items[1].arguments.name='someone',
    d=>d.turns[0].items.at(-1).text=d.turns[1].items.at(-1).text,
    d=>d.turns[1].items[3]=d.turns[1].items[2],d=>d.events[0].trustedSender=false,
    d=>d.events[1].detail.createdAt=d.now,d=>d.threadId='another',
    d=>d.rows[0].readAttempts[1]=d.rows[0].fault.at,
    d=>d.inbox.reverse(),d=>d.events[2].data.messageId=d.events[0].data.messageId]){
    const d=read();edit(d);assert.throws(()=>reuseProof(d))
  }
})
