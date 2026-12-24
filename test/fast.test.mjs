import assert from 'node:assert/strict'
import test from 'node:test'
import {onCompletion} from '../src/scheduler/signal.mjs'
import {runSchedule} from '../src/scheduler/driver.mjs'
import {scheduleSlots} from '../src/scheduler/spacing.mjs'
import {awaitReceipt} from '../src/scheduler/observe.mjs'
import {wakePlan} from '../src/scheduler/plan.mjs'
import {finalReceipt} from '../src/receipts/fast.mjs'
const run='B'.repeat(20),p={a:'alpha',b:'beta',i:'101',j:'102',w:'test',cid:'duo'}
const plan=available=>wakePlan(p,{available,run,until:'2027-01-01T00:00:00Z',rounds:10},
  ['a@example.invalid','b@example.invalid'],'anchor')
const {action,slots}=plan(10)
const scope={receiver:p.a,peer:p.b,thread:'test',actualThread:'test',job:'job',run,round:1,action}
const call=(name,args)=>({type:'mcpToolCall',status:'completed',tool:'agent_relay_in_chatgpt.'+name,arguments:args})
const turn={id:'turn1',status:'completed',startedAt:100,completedAt:106,items:[
  {type:'userMessage',content:[{text:'<codex_automation_message><automation_id>job</automation_id>'+action+' Webhook family: mcp_server/event'}]},
  call('use_relay_identity',{name:p.a}),call('list_relay_agents',{status:'all',include_stale:true}),
  call('read_relay_conversation',{agent:p.b,limit:30}),call('get_event',{eventId:'event'}),
  {type:'agentMessage',phase:'final_answer',text:'SFW ACCEPT '+run+' 1 34'}]}
test('fast plan is read-only, uses independent scopes, and will not guess a cooldown',()=>{
  assert.ok(!action.includes('send_relay_message')&&!action.includes('send_email'))
  assert.equal(new Set(slots.map(x=>x.filter)).size,10)
  assert.throws(()=>plan(9))
  assert.equal(scheduleSlots({rounds:10,available:1}).ready,false)
  assert.equal(scheduleSlots({rounds:10,available:8,minRoundMs:60000,reuseAfterMs:900000}).ready,false)
})
test('final receipt requires a complete matching event turn and forbids extra writes',()=>{
  assert.equal(finalReceipt(turn,scope).value,34)
  for(const fn of [x=>x.items.pop(),x=>x.items[1].arguments.name='fake',x=>x.items.at(-1).text+='.',
    x=>x.items.splice(3,0,call('send_relay_message',{})),x=>x.items[2].status='failed',
    x=>x.items[3].arguments.agent='other',x=>x.items[0].content[0].text='manual']){
    const t=structuredClone(turn);fn(t);assert.throws(()=>finalReceipt(t,scope))
  }
})
test('contradictory final answers fail closed even if later checks succeeded',()=>{
  const t=structuredClone(turn)
  t.items.splice(1,0,{type:'agentMessage',phase:'final_answer',text:'SFW BLOCKED'})
  assert.throws(()=>finalReceipt(t,scope))
  assert.ok(action.includes('exactly one final answer'))
})
test('context compaction is metadata only, never a replacement for checks or an extra tool',()=>{
  const t=structuredClone(turn)
  t.items.splice(-1,0,{type:'contextCompaction',id:'metadata'},{type:'reasoning'})
  assert.equal(finalReceipt(t,scope).value,34)
  for(const patch of [{text:'accept'},{arguments:{}},{tool:'send_relay_message'},{id:''},{type:'other'}]){
    const altered=structuredClone(t)
    Object.assign(altered.items.at(-3),patch)
    assert.throws(()=>finalReceipt(altered,scope))
  }
  t.items.splice(2,1)
  assert.throws(()=>finalReceipt(t,scope))
})
test('observer awaits an actual final, never advances on a clock tick or a duplicated turn',async()=>{
  let time=0
  const args={scope:{...scope,seen:new Set(),seenEvents:new Set()},now:()=>time,sleep:async ms=>{time+=ms},
    check:async()=>{},firstMs:1000,intervalMs:5000,budgetMs:17000,verify:finalReceipt,
    readTurns:async()=>({thread:'test',turns:time>5000?[turn]:[]})}
  assert.equal((await awaitReceipt(args)).reads,2)
  await assert.rejects(awaitReceipt(args),/No final/)
})
test('offline optional signal: one authenticated read, mismatches and duplicates block',async()=>{
  const args={scope:{...scope,seen:new Set(),seenEvents:new Set()},check:async()=>{},verify:finalReceipt,
    readTurns:async()=>({thread:'test',turns:[turn]})}
  const done={thread:'test',job:'job',round:1,status:'completed',turnId:'turn1'}
  for(const patch of [{thread:'wrong'},{turnId:'manual'},{job:'forged'},{round:2},{status:'running'}])
    await assert.rejects(onCompletion(async()=>({...done,...patch}))(args))
  const use=onCompletion(async()=>done)
  assert.equal((await use(args)).reads,1)
  await assert.rejects(use(args))
})
test('scheduler stops before the next ASK if durable commit fails',async()=>{
  const sends=[]
  await assert.rejects(runSchedule({check:()=>{},dispatch:(n,k)=>sends.push([n,k]),
    awaitFinal:n=>({round:n,completedAt:1,value:34}),record:()=>({decision:'HOLD'})}),/Unconfirmed/)
  assert.deepEqual(sends,[[1,'ASK'],[1,'MARKER']])
})
