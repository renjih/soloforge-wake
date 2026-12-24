import test from 'node:test'
import assert from 'node:assert/strict'
import {lanePlan} from '../tools/lane-plan.mjs'
import {missingPlans} from '../tools/relay-rules.mjs'
test('recover partial saves by monitor, never by round number or a pasted unknown query',()=>{
  const r=lanePlan({a:'alpha',b:'beta',i:'101',j:'102',w:'ws',cid:'dm'},
    {run:'B'.repeat(20),rounds:10,until:'2024-06-13T17:04:00Z'},
    ['a@example.invalid','b@example.invalid'],'anchor1')
  const filters=r.slots.map(s=>s.filter)
  for(let i=0;i<8;i++){
    const partial=filters.filter((_,j)=>i!==j).reverse()
    const missing=missingPlans(filters,partial.join('\n'))
    assert.deepEqual(missing,[i+1])
    const plan=r.perSlot[missing[0]-1]
    assert.ok(plan.includes(filters[i])&&plan.includes(r.retry)&&plan.includes('anchor1'))
    assert.ok(plan.includes(i<2?'recurring':'one-shot'))
    assert.ok(partial.every(q=>!plan.includes(q)))
    for(const extra of ['unknown',partial[0]])assert.deepEqual(missingPlans(filters,[...partial,extra].join('\n')),[])
  }
  assert.deepEqual(missingPlans(filters,''),[])
})
