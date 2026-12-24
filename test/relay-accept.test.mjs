
test('named mode requires an explicit binding to the selected identity on each execution',()=>{
  const x=structuredClone(sample)
  x.named=true
  assert.throws(()=>verifyAccept(x))
  const call={type:'mcpToolCall',tool:'agent_relay_in_chatgpt.use_relay_identity',status:'completed',
    arguments:{name:x.agents.chatgpt}}
  for(const t of x.turns)t.items.splice(1,0,structuredClone(call))
  assert.equal(verifyAccept(x).at(-1).toolCalls,4)
  x.turns[6].items[1].arguments.name=x.agents.gemini
  assert.throws(()=>verifyAccept(x))
  x.named=false
  assert.throws(()=>verifyAccept(x))
})
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {verifyAccept} from '../tools/relay-accept.mjs'
import {stats,millis} from '../tools/trace.mjs'
const read=name=>JSON.parse(readFileSync(new URL('../evidence/relay-v2-'+name+'.json',import.meta.url)))
const sample=read('replay')
test('extra read-only conversation pages count as calls and cannot widen the target',()=>{
  const x=structuredClone(sample),items=x.turns[0].items
  const extra={...items[2],arguments:{before:'cursorA',agent:x.agents.gemini,
    conversation_id:x.history.conversation_id,limit:30}}
  items.splice(4,0,extra)
  assert.equal(verifyAccept(x)[0].toolCalls,8)
  for(const patch of [{before:''},{agent:'other'},{conversation_id:'wrong'},{as:'other'},{limit:31},{as_person:true}]){
    const y=structuredClone(x)
    Object.assign(y.turns[0].items[4].arguments,patch)
    assert.throws(()=>verifyAccept(y))
  }
  items.splice(4,0,extra)
  assert.throws(()=>verifyAccept(x))
})
test('replay ten event turns and cross-check independent timing rows',()=>{
  const output=verifyAccept(sample)
  const {fresh}=read('20261223')
  assert.equal(output.length,10)
  assert.equal(output.at(-1).value,18430)
  assert.equal(millis(output.at(-1).finalAnswerTurnEnd)-millis(fresh.rows[0].ask),1682000)
  for(const [i,x] of output.entries()){
    const r=fresh.rows[i]
    assert.deepEqual([x.value,x.taskStart,x.finalAnswerTurnEnd,x.toolCalls],[r.value,r.taskStart,r.ack,r.workTools])
    assert(millis(r.result)<=millis(r.getEventCall)&&millis(r.getEventSuccess)<=millis(r.ack)+999)
    assert.equal(r.sourceMatched,true)
  }
  for(const [key,a,b] of [['resultToAck','result','ack'],['askToAck','ask','ack'],['getEventService','getEventCall','getEventSuccess']]){
    assert.deepEqual(stats(fresh.rows.map(r=>(millis(r[b])-millis(r[a]))/1000)),fresh.distributionSeconds[key])
  }
  assert(!JSON.stringify(output).includes(sample.run))
})
test('reject prompt echoes, wrong thread, missing events, manual runs and stale completion',()=>{
  for(const edit of [
    (x,t)=>x.threadId='other',(x,t)=>t.items.at(-1).phase='commentary',
    (x,t)=>t.items.at(-1).type='userMessage',(x,t)=>t.items.at(-1).text='FINAL 10 18430',
    (x,t)=>t.items[0].content[0].text='Run now',(x,t)=>t.items[1].arguments.eventId='event-1',
    (x,t)=>t.status='in_progress',(x,t)=>t.completedAt=t.startedAt-1,
    (x,t)=>t.items[2].status='failed',(x,t)=>t.items.splice(2,0,t.items[2]),
    (x,t)=>x.turns[0].items[7].arguments.bcc='other',(x,t)=>x.turns[1].items[5].arguments.to='other',
    (x,t)=>x.turns[1].items[5].arguments.idempotency_key='wrong',
    (x,t)=>x.turns[1].items[7].arguments.payload.body.content+=' private'
  ]){
    const x=structuredClone(sample)
    edit(x,x.turns.at(-1))
    assert.throws(()=>verifyAccept(x))
  }
})
test('a longer run token cannot stand in for the exact run',()=>{
  const x=structuredClone(sample)
  const head=x.turns[0].items[0].content[0]
  head.text=head.text.replace(x.run,x.run+'9')
  assert.throws(()=>verifyAccept(x))
})
test('a correct mail marker cannot hide an additional payload',()=>{
  for(const extra of [{attachments:['extra']},{parts:[{}]}]){
    const x=structuredClone(sample)
    Object.assign(x.turns[0].items[7].arguments.payload,extra)
    assert.throws(()=>verifyAccept(x))
  }
})
