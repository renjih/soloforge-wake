import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {compare,fastProof} from '../tools/fast-proof.mjs'
const load=k=>JSON.parse(readFileSync(new URL('../evidence/relay-fast'+k+'.json',import.meta.url),'utf8'))
const data=load('')
test('keep the assisted and contradictory trials outside the clean denominator',()=>{
  const first=load('-assisted'),a=fastProof(first)
  assert.equal(a.assistedLocal,1)
  assert.equal(a.wall,1433)
  assert.equal(a.metrics.resultToAck.mean,73.5)
  assert.throws(()=>fastProof({...first,variant:'automatic'}))
  const b=load('-conflict')
  assert.equal(b.outputs.filter(x=>x.startsWith('SFW ')).length,2)
  assert.equal(b.localMode,'STOPPED')
  assert.equal(b.accepted,0)
  const replay=load('-hybrid')
  assert.equal(replay.realCloud503,false)
  assert.equal(replay.actualProviderReads,1)
  assert.equal(Date.parse(replay.actualReadAttempt)-Date.parse(replay.simulatedErrorAt),replay.gapMs)
  assert.ok(replay.gapMs>=1000)
})
test('internal receipt replay: ten linked rows, both baselines, no invented model timing',()=>{
  const result=compare()
  assert.equal(result.liveRunVerified,false)
  assert.equal(result.baseline.wall,1543)
  assert.equal(result.metrics.resultToNext.n,9)
  assert.equal(result.traces.length,10)
  for(const r of result.traces){
    assert.equal(r.seconds.execution,null)
    assert.equal(r.seconds.outsideTargetExecution,null)
    assert.equal(r.events.webhookReceived,null)
  }
})
test('redacted replay rejects broken joins, extra writes, missing samples and inconsistent clocks',()=>{
  for(const fn of [d=>d.rows.pop(),d=>d.threadTurns++,d=>d.rows[1].event=d.rows[0].event,
    d=>d.rows[2].worker.push(['send_relay_message']),d=>d.rows[1].gemini[0][3]='error',
    d=>d.rows[3].eventResult=d.rows[4].dmResult,d=>d.rows[4].inboxOriginal='mail999',
    d=>d.rows[5].ack=d.rows[6].saved,d=>d.rows[6].value++,d=>d.rows[7].recovery=true,
    d=>d.rows[8].reads++,d=>d.rows[9].committed=false]){
    const x=structuredClone(data)
    fn(x)
    assert.throws(()=>fastProof(x))
  }
})
