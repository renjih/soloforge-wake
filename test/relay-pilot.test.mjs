import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {checkProject} from '../tools/check-project.mjs'
import {projectProof} from '../tools/project-proof.mjs'
import {diagnose} from '../tools/relay-watch.mjs'
const data=JSON.parse(readFileSync(new URL('../evidence/relay-pilot-20261223.json',import.meta.url),'utf8'))
test('redacted live records preserve the unanswered result at the recorded cutoff',()=>{
  const p=projectProof(data.replay),r=checkProject(data.observation)
  assert.equal(p.samples,2)
  assert.deepEqual(r.rows.map(x=>x.state),['ACCEPTED','ACCEPTED','WAIT_ACCEPT'])
  assert.deepEqual(r.rows.map(x=>x.mailToResult),[52,771,690])
  assert.equal(r.rows[2].waitSeconds,304)
  assert.equal(r.rows[2].resultToAck,null)
  assert(!r.canStart&&!r.automaticRetry)
  const fake=structuredClone(data.replay)
  fake.messages=data.observation.messages
  assert.throws(()=>projectProof(fake))
})
test('increased subscription watermark does not fill the missing task or authorize a retry',()=>{
  const r=diagnose(data.subscription.redacted)
  assert.equal(r.resultToSubscriptionUpdateSeconds,31.955)
  assert.deepEqual([r.resultToTaskRunSeconds,r.acceptedAt,r.eventAttribution],[null,null,null])
  assert.equal(data.bindingAssessment.check.decision,'HOLD')
  assert.equal(data.bindingAssessment.check.automaticRetry,false)
})
