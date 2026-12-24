import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
const path=fileURLToPath(new URL('./demo.mjs',import.meta.url))
test('two scripted agents retrieve and validate 70 on both transports',()=>{
  const r=spawnSync(process.execPath,[path],{encoding:'utf8'})
  assert.equal(r.status,0)
  assert.equal(r.stdout.match(/B returned 70/g).length,2)
})
test('a valid envelope with an incorrect computation stops the mock reviewer',()=>{
  const r=spawnSync(process.execPath,[path,'--wrong-result'],{encoding:'utf8'})
  assert.equal(r.status,1)
  assert.match(r.stderr,/Rejected result 35/)
  assert(!r.stdout.includes('round 2'))
})
