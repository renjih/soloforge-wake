import {test} from 'node:test'
import assert from 'node:assert/strict'
import {decide,guardPlan,reviewSnapshot,hourlyPair,compactTen} from '../tools/offhand-guard.mjs'

const config={run:'GUARDTRIAL',rounds:2,sender:'a@example.invalid',inbox:'b@example.invalid',until:'2032-01-01T00:00:00Z'}
const now=Date.parse(config.until)-3600000
const build=(index,status='done')=>{
  const n=1+Math.floor(index/2), isAsk=index%2===0, value=n===1?17:35
  return {title:'SFW1 GUARDTRIAL '+n+(isAsk?' ASK':' RESULT'),uuid:'id-'+index,
    assignedBy:isAsk?'chatgpt':'google',assignedTo:isAsk?'google':'chatgpt',
    status,isDone:status==='done',details:String(isAsk?value:value*2),
    agentNote:status==='done'?(isAsk?'':'ACCEPT ')+String(value*2):''}
}
const evaluate=xs=>decide(xs,config,now)
test('late delivery or early timer waits without fabricating a result',()=>{
  assert.equal(evaluate([]).action,'WAIT')
  assert.equal(evaluate([build(0,'open')]).action,'WAIT')
  assert.equal(evaluate([build(0)]).action,'WAIT')
  assert.equal(evaluate([build(0),build(1,'in_progress')]).action,'BUSY')
  assert.equal(decide([build(0),build(1,'open')],config,Date.parse(config.until)).action,'EXPIRED')
})
test('missed event can be reconciled using the exact open result and complete history',()=>{
  const items=[build(0),build(1,'open')]
  assert.deepEqual(evaluate(items),{action:'CLAIM_RESULT',round:1,value:34,last:false})
  items[1]=build(1)
  assert.equal(evaluate(items).action,'REVIEW_DISPATCH')
  items.push(build(2),build(3,'open'))
  assert.deepEqual(evaluate(items.reverse()),{action:'CLAIM_RESULT',round:2,value:70,last:true})
})
test('repeated checkpoint after acceptance never asks for another write',()=>{
  const items=[0,1,2,3].map(i=>build(i))
  for(let i=0;i<4;i++)assert.deepEqual(evaluate(items),{action:'NOOP',pairs:2,result:70})
})
test('ambiguous UUID, actor, stale number and duplicate titles fail closed',()=>{
  const r=build(1,'open')
  for(const patch of [{uuid:'id-0'},{assignedBy:'unknown'},{details:'34\n'},{title:'SFW1 GUARDTRIAL 3 RESULT'}])
    assert.throws(()=>evaluate([build(0),{...r,...patch}]))
  assert.throws(()=>evaluate([build(0),r,{...r,uuid:'copy'}]))
})
test('bounded checkpoint rules require isolated mailboxes and a single writer',()=>{
  const plan=guardPlan(config)
  for(const {prompt,target} of plan.checkpoints){
    assert(prompt.includes(config.until))
    assert(prompt.includes('NOOP')&&prompt.includes('BUSY'))
    assert(!prompt.includes('task.assigned'))
    assert(prompt.includes('Target ONLY round '+target+'.'))
  }
  assert(plan.checkpoints[0].prompt.includes('SFW1 GUARDTRIAL 2 ASK'))
  assert(!plan.checkpoints[1].prompt.includes(config.inbox))
  assert.equal(plan.seed.mail,'SFW1 GUARDTRIAL 1 ASK')
  assert.throws(()=>guardPlan({...config,until:'later'}))
  assert.throws(()=>guardPlan({...config,sender:config.inbox}))
})
test('overlapping timers cannot claim the same earlier result or steal its successor',()=>{
  const scoped=(items,target)=>decide(items,{...config,target},now).action
  const tasks=[build(0),build(1,'open')]
  assert.equal(scoped(tasks,2),'WAIT')
  assert.equal(scoped(tasks,1),'CLAIM_RESULT')
  tasks[1]=build(1)
  assert.equal(scoped(tasks,1),'REVIEW_DISPATCH')
  tasks.push(build(2),build(3,'open'))
  assert.equal(scoped(tasks,1),'NOOP')
  assert.equal(scoped(tasks,2),'CLAIM_RESULT')
  for(const bad of [0,3,1.5,'1',null])assert.throws(()=>scoped(tasks,bad))
})
test('raw list_todos metadata authenticates the same agent field as exports',()=>{
  const rows=[build(0),build(1,'open')].map(x=>({...x,assignedBy:{agent:x.assignedBy,at:'sample'}}))
  assert.equal(evaluate(rows).action,'CLAIM_RESULT')
  for(const bad of [{agent:'other'},{name:'google'},null,{}])
    assert.throws(()=>evaluate([rows[0],{...rows[1],assignedBy:bad}]))
  assert.throws(()=>evaluate([rows[0],{...rows[1],uuid:' id-0'}]))
})
test('one UTC slot per round in chronological order before expiry',()=>{
  const a='2031-12-31T23:10:00Z',b='2031-12-31T23:20:00Z'
  const timed=slots=>guardPlan({...config,slots,now})
  assert.deepEqual(timed([a,b]).checkpoints.map(x=>x.at),[a,b])
  for(const bad of [[a],[b,a],[a,a],[a,config.until],[a,'tomorrow'],[a,b.replace('00Z','05Z')],['2030-01-02T00:00:00Z',a]])
    assert.throws(()=>timed(bad))
})
test('ten scoped rules bind their own successors and omit mail on the final checkpoint',()=>{
  const p=guardPlan({...config,rounds:10})
  assert(p.batch.includes('require details 17'))
  assert(p.batch.includes('unique done previous RESULT'))
  assert.equal(p.checkpoints.length,10)
  assert.equal(new Set(p.checkpoints.map(x=>x.title)).size,10)
  for(const {target,prompt} of p.checkpoints){
    assert(prompt.includes('Target ONLY round '+target+'.'))
    if(target<10){
      assert.equal(prompt.split('SFW1 GUARDTRIAL '+(target+1)+' ASK').length,3)
      assert(prompt.includes('RECOVERED '+target+' and NEXT '+(target+1)+'.'))
    }else assert(!prompt.includes('add_task')&&!prompt.includes(config.sender))
  }
})
test('a single-round recovery authorizes neither dispatch nor sending',()=>{
  const plan=guardPlan({...config,rounds:1})
  assert.equal(plan.checkpoints.length,1)
  assert(!plan.checkpoints[0].prompt.includes('add_task'))
  assert(!plan.checkpoints[0].prompt.includes(config.sender))
  assert.equal(decide([build(0),build(1)],{...config,target:1,rounds:1},now).action,'NOOP')
})
test('scoped review rejects partial list responses and does not echo private metadata',()=>{
  const source={count:2,returned:2,tasks:[build(0),build(1,'open')],cursor:'private'}
  const opts={...config,target:1}
  const decision=reviewSnapshot(source,opts,now)
  assert.deepEqual(decision,{action:'CLAIM_RESULT',round:1,value:34,last:false})
  for(const patch of [{count:4},{returned:0},{nextOffset:2},{tasks:null}])
    assert.throws(()=>reviewSnapshot({...source,...patch},opts,now))
  assert.throws(()=>reviewSnapshot(source,config,now))
})
test('two hourly firings keep independent targets and an explicit time boundary',()=>{
  const slots=Array.from({length:10},(_,i)=>new Date(now+(i+1)*720000).toISOString().replace('.000Z','Z'))
  const plan=guardPlan({...config,rounds:10,slots,now,until:'2032-01-01T02:00:00Z'})
  const first=hourlyPair(plan,4,9),second=hourlyPair(plan,5,10)
  assert.equal(first.cut,'2032-01-01T00:18:00Z')
  assert.equal(second.cut,'2032-01-01T00:30:00Z')
  assert.equal(second.rrule,'RRULE:FREQ=HOURLY;COUNT=2')
  assert.equal(second.at,slots[4])
  assert.equal(second.prompt.split('\nB. ')[1],plan.checkpoints[9].prompt)
  assert(!second.prompt.split('\nB. ')[1].includes(config.sender))
  for(const pair of [[4,10],[9,4],[0,5],['4',9],[1,1],[5,11]])
    assert.throws(()=>hourlyPair(plan,...pair))
  assert.throws(()=>hourlyPair(guardPlan(config),1,2))
})
test('compact mode has eight jobs, ten exact targets and no second writer',()=>{
  const slots=Array.from({length:10},(_,i)=>new Date(now+(i+1)*720000).toISOString().replace('.000Z','Z'))
  const options={...config,rounds:10,slots,now,until:'2032-01-01T02:00:00Z'}
  const result=compactTen(guardPlan(options))
  assert.equal(result.jobs.length,8)
  assert.equal(result.checkpoints,undefined)
  assert.deepEqual(result.jobs.flatMap(j=>[...j.prompt.matchAll(/Target ONLY round (\d+)\./g)].map(m=>Number(m[1]))).sort((a,b)=>a-b),[1,2,3,4,5,6,7,8,9,10])
  assert.deepEqual(result.jobs.flatMap(j=>j.rrule?[Date.parse(j.at),Date.parse(j.at)+3600000]:[Date.parse(j.at)]).sort((a,b)=>a-b),slots.map(x=>Date.parse(x)))
  assert.throws(()=>compactTen(guardPlan(config)))
  assert.throws(()=>compactTen(guardPlan({...options,slots:undefined})))
  slots[9]='2032-01-01T01:01:00Z'
  assert.throws(()=>compactTen(guardPlan(options)))
})
