import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {verifyLanes,verifyIsolated,verifyLatency} from '../tools/isolated.mjs'
import {chainTiming} from '../tools/chain-timing.mjs'
const read=()=>JSON.parse(readFileSync(new URL('../evidence/relay-lanes.json',import.meta.url),'utf8'))
test('each post-binding event and marker is required for the new ten',()=>{
  const d=read(),s=verifyLanes(d),timing=chainTiming(d)
  assert.equal(s.rounds,10)
  assert.equal(s.timeline.at(-1).value,18430)
  assert.equal(s.timeline[7].resultToWork,12)
  assert.equal(s.timeline[7].resultToAck,93)
  const splits=timing.breakdown
  assert.equal(splits.forwarding.worker.n,9)
  assert.equal(splits.forwarding.worker.mean,82.444)
  assert.equal(splits.terminal.total,s.timeline[9].resultToAck)
  assert.equal(splits.causalEffect,null)
  assert.equal(s.firstAskToLastAck,timing.wall)
  assert.equal(s.emails,10)
  assert.equal(s.automatic503RecoveryVerified,false)
  assert.equal(s.liveRunVerified,false)
  assert.deepEqual(s.reuses.map(x=>[x.first,x.second]),[[1,9],[2,10]])
  assert.throws(()=>verifyIsolated(d))
  assert.throws(()=>verifyLatency(d))
})
test('reject a manual rescue, new subscription, missing monitor, wrong lane or missing original event',()=>{
  for(const edit of [d=>d.observation.manualInterventions++,d=>d.observation.matchedFilters=7,
    d=>d.observation.scheduledRecoveries=1,d=>d.observation.routeUnchanged=false,
    d=>d.observation.readErrors=1,d=>d.rows[8].slot=2,d=>d.rows[9].slot=1,
    d=>d.rows[2].windows[2][1]=d.rows[2].mailSent,d=>d.rows[4].originalMatched=false,
    d=>d.rows[7].geminiCalls.pop(),d=>d.history.messages.splice(1,1),d=>d.turns.pop(),
    d=>d.events[8].trustedSender=false,d=>d.events[9].data.messageId=d.events[8].data.messageId,
    d=>d.turns[9].items.at(-1).text='FINAL 10 18430',d=>d.turns[8].items[1].arguments.name='foreign']){
    const d=read();edit(d)
    assert.throws(()=>verifyLanes(d))
  }
})
