import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {continuousProof} from '../tools/continuous-proof.mjs'
import {exportContinuous} from '../tools/continuous-export.mjs'
import {timeline} from '../tools/trace.mjs'
const data=JSON.parse(readFileSync(new URL('../evidence/relay-continuous.json',import.meta.url)))
test('publication cannot be regenerated from an unauthenticated report or leak private errors',()=>{
  for(const sample of [data,{},null,{trace:{mcp:'private string'}}]){
    assert.throws(()=>exportContinuous(sample),{message:'Incomplete or unsafe evidence. Keep raw records private.'})
  }
})
test('redacted 30-round chain, separated recovery and unknown execution timestamps',()=>{
  const result=continuousProof(data)
  assert.equal(result.liveRunVerified,false)
  assert.equal(result.wall,4407)
  assert.equal(result.within60,8)
  assert.equal(result.normal,29)
  assert.equal(result.engineer,1)
  assert.equal(result.backfill,0)
  assert.deepEqual(result.metrics.resultToAck,{n:30,missing:0,mean:71.933,median:67.5,p95:101,max:109})
  assert.equal(result.metrics.resultToNext.n,29)
  assert.equal(result.normalMetrics.resultToAck.mean,72.034)
  assert.equal(result.traces.at(-1).seconds.execution,null)
  assert.equal(result.traces.at(-1).seconds.resultToNext,null)
  assert.ok(result.traces.every(x=>x.events.webhookReceived===null&&x.events.triggered===null))
  assert.equal(result.intervals.reduce((n,x)=>n+x.observations,0),146)
  assert.deepEqual(result.groups[9],[10,20,30])
  assert.throws(()=>timeline({round:11,route:'relay-event',observed:{}}))
})
test('reject hidden restart, invalid scope, repeated events, altered order and premature success',()=>{
  for(const mutate of [
    d=>d.rows[0].engineer=false,d=>d.rows[0].path='normal',d=>d.rows[0].reissued=false,
    d=>d.initialAttempt.status=200,d=>d.initialAttempt.providerKeyRedacted=false,
    d=>d.rows[0].retries[0].retry=d.initialAttempt.failure,d=>d.crossCheck.unique--,
    d=>d.crossCheck.gmail[1]++,d=>d.rows[10].slot=10,d=>d.rows[14].committedValue++,
    d=>d.rows[16].worker.splice(1,1),d=>d.rows[17].event=d.rows[16].event,
    d=>d.rows[19].original=d.rows[9].original,d=>d.rows[20].started=d.rows[19].result,
    d=>d.rows[21].path='backfill',d=>d.rows[22].trusted=false,d=>d.rows[23].revision++,
    d=>d.rows[24].savedTurn=d.rows[0].turn,d=>d.rows[25].gemini[0][3]='error',
    d=>d.rows[26].eventMessage=d.rows[26].askId,d=>d.rows[29].finalValue++,d=>d.rows.pop()
  ]){
    const x=structuredClone(data)
    mutate(x)
    assert.throws(()=>continuousProof(x))
  }
})
