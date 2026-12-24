import test from 'node:test'
import assert from 'node:assert/strict'
import {lanePlan} from '../tools/lane-plan.mjs'
import {auditFilters} from '../tools/relay-rules.mjs'

const p={w:'ws',cid:'private',a:'alpha',b:'beta',i:'101',j:'102'}
const d={run:'C'.repeat(20),rounds:10,until:'2024-06-13T16:39:00Z'}
const mail=['from@example.invalid','to@example.invalid']
test('eight slots cover ten literal subjects exactly once including 1 and 10',()=>{
  const v=lanePlan(p,d,mail,'previous')
  assert.equal(v.slots.length,8)
  const filters=v.slots.map(x=>x.filter),stem='SFW1 '+d.run+' '
  for(let n=1;n<=10;n++){
    const owners=filters.flatMap((q,i)=>q.includes('subject:"'+stem+n+' ASK"')?[i]:[])
    assert.deepEqual(owners,[(n-1)%8])
    assert.ok(v.slots[owners[0]].rounds.includes(n))
  }
  assert.equal(filters.filter(x=>x.includes('{subject:')).length,2)
  assert.ok(auditFilters(filters,[...filters].reverse().join('\n')).ok)
  assert.ok(!auditFilters(filters,filters.join('\n').replace(' 9 ASK',' 1 ASK')).ok)
  for(const txt of [v.action,v.monitor]){
    for(const key of [v.retry,'previous',d.until,d.run,'private','101','102'])
      assert.ok(txt.includes(key))
  }
  assert.match(v.action,/rounds 1 to 10 only/)
  assert.ok(!v.action.includes('1 to 4 only'))
})
test('slot count, alias, scope, date and nonliteral addresses fail closed',()=>{
  for(const patch of [{rounds:4},{run:'bad'},{until:'2026-02-30T00:00:00Z'}])
    assert.throws(()=>lanePlan(p,{...d,...patch},mail,'prev'))
  for(const patch of [{a:'BETA'},{i:101},{j:p.i},{w:'*'}])
    assert.throws(()=>lanePlan({...p,...patch},d,mail,'prev'))
  assert.throws(()=>lanePlan(p,d,mail,'bad id'))
  assert.throws(()=>lanePlan(p,d,[mail[0],mail[0]],'prev'))
})
