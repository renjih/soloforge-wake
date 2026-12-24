import test from 'node:test'
import assert from 'node:assert/strict'
import {poolPlan,slotFor,auditPool} from '../src/scheduler/pool.mjs'
import {auditFilters} from '../src/setup/rules.mjs'
import {lanePlan} from '../src/setup/lane-plan.mjs'

const cfg={from:'wake+sender@example.invalid',to:'wake.receiver@example.invalid',run:'C'.repeat(20)}
const plan=poolPlan(cfg)
const snapshot=()=>structuredClone(plan.slots).map(row=>({...row,active:true})).reverse()

test('30 rounds use 10 disjoint recurring filters with three scoped subjects each',()=>{
  assert.equal(plan.markers.length,30)
  assert.equal(plan.slots.length,10)
  const restored=JSON.parse(JSON.stringify(plan))
  for(let slot=1;slot<=10;slot++){
    const rounds=[slot,slot+10,slot+20]
    const terms=rounds.map(n=>'subject:"SFW1 '+cfg.run+' '+n+' ASK"')
    const filter='from:'+cfg.from+' to:'+cfg.to+' {'+terms.join(' ')+'}'
    assert.deepEqual(plan.slots[slot-1],{slot,rounds,filter})
    for(const n of rounds){
      assert.equal(plan.markers[n-1],'SFW1 '+cfg.run+' '+n+' ASK')
      assert.equal(slotFor(restored,n),slot)
      assert.equal(plan.slots.filter(s=>s.filter.includes('subject:"'+plan.markers[n-1]+'"')).length,1)
    }
  }
  assert.equal(auditPool(plan,snapshot()).ok,true)
  assert.equal(auditFilters(plan.slots.map(s=>s.filter),snapshot().map(x=>x.filter).join('\n')).ok,true)
})

test('reproduces exact eight-monitor filter syntax used in the ten-round reference trial',()=>{
  const old=lanePlan({w:'ws',cid:'private',a:'alpha',b:'beta',i:'101',j:'102'},
    {run:cfg.run,rounds:10,until:'2024-06-13T16:39:00Z'},[cfg.from,cfg.to],'previous')
  const {slots}=poolPlan({...cfg,rounds:10,slots:8})
  assert.deepEqual(slots,old.slots.map(({rounds,filter},i)=>({slot:i+1,rounds,filter})))
})

test('rejects duplicate, missing, swapped, paused, widened or stale saved filters and mismatched action rounds',()=>{
  const other=poolPlan({...cfg,run:'D'.repeat(20)})
  assert.equal(auditPool(other,snapshot()).ok,false)
  for(const change of [
    a=>a.pop(),a=>a.push(a[0]),a=>a[1]=a[0],a=>a[0].active=false,
    a=>delete a[0].active,a=>a[0].rounds.pop(),a=>a[0].rounds[1]=1,
    a=>a[0].slot='10',a=>a[0].slot=11,a=>a[0].filter+=' OR is:inbox',
    a=>a[0].filter=a[1].filter,a=>a[0].filter=a[0].filter.replace(cfg.to,cfg.from),
    a=>a[0].filter=other.slots[9].filter
  ]){
    const saved=snapshot()
    change(saved)
    const result=auditPool(plan,saved)
    assert.equal(result.ok,false)
    assert.ok(!JSON.stringify(result).includes('@'))
  }
})

test('invalid scope, injected filter operators and corrupted serialized plans fail closed',()=>{
  for(const patch of [
    {rounds:31},{rounds:0},{rounds:2.5},{slots:0},{slots:11},{slots:'3'},
    {run:cfg.run.toLowerCase()},{run:cfg.run+'\n'},{from:cfg.to.toUpperCase()},
    {from:cfg.from+' OR subject:any'},{from:'one..two@example.invalid'},
    {to:cfg.to+'\n'},{to:'{subject:x}'},{to:[cfg.to]}
  ])assert.throws(()=>poolPlan({...cfg,...patch}))
  for(const n of [0,31,2.2,'3',null])assert.throws(()=>slotFor(plan,n))
  for(const change of [
    a=>a.markers[1]=a.markers[0],a=>a.slots[0].rounds[1]=2,
    a=>a.slots[1].filter=a.slots[0].filter,a=>a.slots.pop()
  ]){
    const changed=structuredClone(plan)
    change(changed)
    assert.throws(()=>slotFor(changed,1))
    assert.throws(()=>auditPool(changed,snapshot()))
  }
})
