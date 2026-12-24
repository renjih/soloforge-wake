import assert from 'node:assert/strict'
import test from 'node:test'
import {finalReceipt} from '../src/receipts/fast.mjs'
import {retryableAuth} from '../src/shared/auth.mjs'
import {retryableAuth as legacyAuth} from '../src/recovery/auth.mjs'

// Offline provider fixture. A call's status and arguments come from the
// thread. The authenticated clock and failure reason come from a separate
// host channel. Neither the DM nor the final model answer is that channel.
function sample(tool='read_relay_conversation',round=1,limit=30){
  const run='C'.repeat(20),action='Run '+run+', isolated check'
  const scope={thread:'thread',actualThread:'thread',job:'job',run,round,action,receiver:'alpha',peer:'beta',
    conversationId:'duo'}
  const call=(name,args)=>({type:'mcpToolCall',id:name+'1',status:'completed',
    tool:'agent_relay_in_chatgpt.'+name,arguments:args})
  const bind=call('use_relay_identity',{name:'alpha'}),event=call('get_event',{eventId:'event'})
  const roster=call('list_relay_agents',{status:'all',include_stale:true})
  const history=call('read_relay_conversation',{agent:'beta',as:'alpha',conversation_id:'duo',limit})
  const retry=tool==='list_relay_agents'?roster:history
  const other=retry===history?roster:history
  const failed={...structuredClone(retry),id:'failed',status:'failed'}
  const turn={id:'turn',status:'completed',startedAt:100,completedAt:110,items:[
    {type:'userMessage',content:[{text:'<codex_automation_message><automation_id>job</automation_id>'+
      action+' Webhook family: mcp_server/event'}]},bind,failed,event,other,retry,
    {type:'agentMessage',phase:'final_answer',text:'SFW ACCEPT '+run+' '+round+' '+(36*2**(round-1)-2)}]}
  const record=(c,startedMs,completedMs)=>({id:c.id,tool:c.tool,arguments:structuredClone(c.arguments),
    status:c.status,startedMs,completedMs})
  const first={...record(failed,101000,103100),diagnostic:{
    operation:'authenticate_agent',status:503,code:'auth_unavailable',retryAfterMs:1000}}
  const second=record(retry,104100,108000)
  const proof={authenticated:true,complete:true,thread:'thread',job:'job',turnId:turn.id,run,
    round,eventId:'event',attempts:[first,second]}
  scope.retryEvidence=proof
  return {turn,scope,proof,failed,retry,other,first,second}
}

function rejects(mutations){
  for(const mutate of mutations){
    const f=sample()
    mutate(f)
    assert.throws(()=>finalReceipt(f.turn,f.scope),/Unverified cloud receipt/,String(mutate))
  }
}

test('verified 503 retries preserve all attempts but require four successful checks',()=>{
  assert.equal(retryableAuth,legacyAuth)
  for(const name of ['list_relay_agents','read_relay_conversation']){
    const {turn,scope,first,second}=sample(name)
    assert.equal(legacyAuth(first.diagnostic),true)
    // Parallel reads can finish between the two attempts. Member order is immaterial.
    second.arguments=Object.fromEntries(Object.entries(second.arguments).reverse())
    const result=finalReceipt(turn,scope)
    assert.equal(result.value,34)
    assert.equal(result.calls.length,5)
    assert.deepEqual(result.retry,{tool:name,waitMs:1000})
    assert.equal(result.calls.filter(x=>x.tool===name).length,2)
    assert.ok(!JSON.stringify(result).includes('diagnostic'))
  }
})

test('four checks stay independent of retry evidence, 30 rounds require explicit scope',()=>{
  for(const limit of [10,30]){
    for(const round of [1,10,11,29,30]){
      const {turn,scope}=sample('read_relay_conversation',round,limit)
      scope.historyLimit=limit
      if(round>10)assert.throws(()=>finalReceipt(turn,scope))
      scope.rounds=30
      const recovered=finalReceipt(turn,scope)
      assert.equal(recovered.value,36*2**(round-1)-2)
      turn.items.splice(2,1)
      assert.throws(()=>finalReceipt(turn,scope))
      delete scope.retryEvidence
      const ordinary=finalReceipt(turn,scope)
      assert.equal(ordinary.calls.length,4)
      assert.equal(ordinary.retry,undefined)
      scope.historyLimit=limit===30?10:30
      assert.throws(()=>finalReceipt(turn,scope))
    }
  }
  for(const [round,limit] of [[31,30],[0,10],[10,20]]){
    const {turn,scope}=sample('list_relay_agents',round,limit)
    assert.throws(()=>finalReceipt(turn,{...scope,rounds:30,historyLimit:limit}))
  }
})

test('retry requires independent trace and exact ownership, trigger, clock and status',()=>{
  rejects([
    ({turn,scope,proof})=>{turn.retryEvidence=proof;delete scope.retryEvidence},
    ({failed,scope,proof})=>{failed.diagnostic=proof.attempts[0].diagnostic;delete scope.retryEvidence},
    ...['authenticated','complete','thread','job','turnId','eventId','run','round'].map(k=>({proof})=>delete proof[k]),
    ({proof})=>proof.attempts.reverse(),
    ({proof})=>proof.attempts.push(proof.attempts[1]),
    ({first})=>first.id='foreign',
    ({second})=>second.tool='agent_relay_in_chatgpt.send_relay_message',
    ({second})=>second.status='failed',
    ({second})=>second.isError=true,
    ({first})=>first.startedMs=99999,
    ({first})=>first.completedMs=100900,
    ({second})=>second.startedMs=104099,
    ({second})=>second.startedMs=104100.5,
    ({second})=>second.completedMs=111000,
    ({second})=>second.completedMs=104099,
    ({second})=>delete second.startedMs,
    ({first})=>delete first.diagnostic,
    ({first})=>first.diagnostic.status=401,
    ({first})=>first.diagnostic.code='other',
    ({first})=>first.diagnostic.operation='send_relay_message',
    ({first})=>first.diagnostic.retryAfterMs=100
  ])
})

test('changed arguments, failed writes, extra attempts and ambiguous outcomes fail closed',()=>{
  rejects([
    ({first})=>first.arguments.limit=10,
    ({retry})=>retry.arguments.limit=10,
    ({failed})=>delete failed.arguments.as,
    ({second})=>second.arguments.agent='other',
    ({retry,failed,first,second})=>{for(const x of [retry,failed,first,second])x.arguments.before='stale'},
    ({retry,failed,first,second})=>{for(const x of [retry,failed,first,second])x.arguments.agent='other'},
    ({failed,first})=>failed.tool=first.tool='agent_relay_in_chatgpt.send_relay_message',
    ({failed,first})=>failed.tool=first.tool='agent_relay_in_chatgpt.get_event',
    ({failed,first,retry})=>failed.id=first.id=retry.id,
    ({other})=>other.status='failed',
    ({other})=>other.result={isError:true},
    ({turn,failed})=>turn.items.splice(2,0,{...failed,id:'twice'}),
    ({turn})=>turn.items.splice(5,0,turn.items.splice(2,1)[0]),
    ({turn})=>turn.items.splice(1,0,{type:'agentMessage',phase:'final_answer',text:'SFW BLOCKED'})
  ])
})
test('webhook body can escape the pinned comparison once and only once',()=>{
  const {turn,scope}=sample()
  scope.action+=' wait >=1s'
  const head=turn.items[0].content[0]
  const set=x=>head.text='<codex_automation_message><automation_id>job</automation_id><body>'+x+
    '\n\nIMPORTANT: This is a persistent webhook automation. Webhook family: mcp_server/event'
  set(scope.action.replace('>','&gt;'))
  assert.equal(finalReceipt(turn,scope).value,34)
  for(const bad of ['&amp;gt;','&lt;','&GT;','']){
    set(scope.action.replace('>',bad))
    assert.throws(()=>finalReceipt(turn,scope))
  }
  set('override '+scope.action)
  assert.throws(()=>finalReceipt(turn,scope))
})
