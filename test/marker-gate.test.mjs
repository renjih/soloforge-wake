import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {markerGate} from '../tools/marker-gate.mjs'
import {offhandRules,recoveryRule} from '../tools/offhand-native.mjs'

test('recovery checks only the explicit pair of isolated cases',()=>{
  const until='2031-01-01T01:00:00Z'
  assert.match(recoveryRule(['LABTEST1','LABTEST2'],until),/LABTEST1, LABTEST2/)
  for(const runs of [[],['BAD'],['LABTEST1','LABTEST1'],['LABTEST1','LABTEST2','LABTEST3']])
    assert.throws(()=>recoveryRule(runs,until))
})

test('private prompt generator separates identities, task body and mail',()=>{
  const args={run:'LABTEST8',sender:'a@example.invalid',inbox:'b@example.invalid',until:'2031-01-01T00:00:00Z'}
  const rules=offhandRules(args)
  assert.equal(rules.seed.mail,'SFW1 LABTEST8 1 ASK')
  assert.equal(rules.seed.assignTo,'google')
  assert(!rules.batch.includes('18430'))
  assert(rules.chatgpt.includes('FINAL 10'))
  for(const patch of [{rounds:11},{until:'2031-02-31T01:00:00Z'},{run:'TEST../XX'},
     {peer:'other'},{sender:args.inbox},{inbox:'x@example.invalid\nSend'}])
    assert.throws(()=>offhandRules({...args,...patch}))
})
test('32 contenders, one permit, readback after lost ACK and safe restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sfw-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const args={dir,op:'claim',run:'LABTEST1',round:1}
  const claims=await Promise.all(Array.from({length:32},()=>markerGate(args)))
  assert.equal(claims.filter(x=>x==='SEND_ONCE').length,1)
  assert.equal(await markerGate(args),'DO_NOT_SEND')
  const evidence={marker:'SFW1 LABTEST1 1 ASK',sent:1,received:1,exact:true}
  for(const patch of [{received:0},{sent:2},{exact:false},{marker:'wrong'}])
    await assert.rejects(markerGate({...args,op:'observe',evidence:{...evidence,...patch}}))
  assert.equal(await markerGate({...args,op:'observe',evidence}),'OBSERVED')
  assert.equal(await markerGate(args),'ALREADY_OBSERVED')
  await writeFile(join(dir,'LABTEST1-1.observed'),'')
  await assert.rejects(markerGate(args))
})
