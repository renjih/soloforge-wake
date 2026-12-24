import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {report} from '../tools/build-evidence.mjs'
import {historical,stats,millis} from '../tools/trace.mjs'
const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8')
test('sanitized observations reproduce report, complete arithmetic chain and independent controls',()=>{
  const {oneShot}=JSON.parse(read('evidence/relay-20261223.json'))
  assert.equal(oneShot.length,10)
  let v=17
  for(const [i,r] of oneShot.entries()){
    assert.equal(r.input,v)
    assert.equal(r.output,2*v)
    assert.equal(r.next,oneShot[i+1]?.ask??null)
    assert.equal(r.delivery,'queued_unconfirmed')
    assert.equal(millis(r.eventSourceTime),millis(r.result))
    assert(r.chatOutputRechecked&&r.markerExact&&r.trustedEventIdMatched)
    assert.equal(r.acceptedAt,null)
    v=r.output+1
  }
  assert.equal(v,18431)
  const bench=JSON.parse(read('evidence/local-bench.json'))
  assert.deepEqual(stats(bench.samples),bench.perPair)
  const all=historical()
  assert.equal(all.offhandEvent.returnToAck.mean,36.678)
  assert.equal(all.offhandEvent.returnToNextAsk.n,9)
  assert.equal(all.relay.returnToNextAsk.mean,87.667)
  assert.equal(all.recurring.askToReturn.median,750)
  const html=report()
  assert.equal(html,read('RELAY-EVIDENCE.html'))
  assert.equal((html.match(/<tr>/g)||[]).length,22)
  assert(html.includes('26 min 55 s')&&html.includes('123 s')&&html.includes('Accepted within 60 s: 0 / 10'))
  assert(!/https?:|<script/i.test(html))
})
