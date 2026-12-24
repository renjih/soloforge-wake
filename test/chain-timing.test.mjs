import test from 'node:test'
import assert from 'node:assert/strict'
import {timeline,stages} from '../tools/trace.mjs'
import {chainTiming} from '../tools/chain-timing.mjs'
import {readFileSync} from 'node:fs'
const trial=name=>chainTiming(JSON.parse(readFileSync(new URL('../evidence/relay-'+name+'.json',import.meta.url),'utf8')))
test('actual overlapping dispatch and final answer reconcile at the chain boundary',()=>{
  const {rows,combined,overlap,wall,idle}=trial('latency')
  assert.deepEqual([combined,overlap,wall,idle],[685,69,616,0])
  assert.deepEqual(rows.map(x=>x.seconds.overlapBeforeAck),[23,23,23,null])
  assert.equal(trial('isolated').wall,1615)
  assert.ok(rows.every(x=>Object.keys(x.events).length===stages.length&&
    x.events.created===null&&x.events.webhookReceived===null&&x.events.started===null&&
    x.seconds.outsideTargetExecution===null))
})
test('two independent endpoints still require a causal read and never imply an ACK',()=>{
  const {route,round,events}=trial('latency').rows[0]
  const observed={...events,accepted:null}
  const result=timeline({route,round,observed})
  assert.equal(result.seconds.resultToNext,84)
  assert.equal(result.seconds.returnToAck,null)
  assert.equal(result.seconds.overlapBeforeAck,null)
  observed.nextStarted=events.originTriggered
  assert.throws(()=>timeline({route,round,observed}))
})
