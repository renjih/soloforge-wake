import test from 'node:test'
import assert from 'node:assert/strict'
import {projectProof} from '../tools/project-proof.mjs'
const utc=n=>new Date((1800000000+n)*1000).toISOString()
const run='A'.repeat(20),prefix='SFW2 LAB1 '+run
const call=(tool,args)=>({type:'mcpToolCall',status:'completed',tool:'agent_relay_in_chatgpt.'+tool,arguments:args})
const make=()=>({project:'LAB1',agents:{chatgpt:'a',gemini:'b'},until:utc(200),now:utc(190),complete:true,
  peerId:'100',conversationId:'c',threadId:'t',boundThreadId:'t',automationId:'job',
  messages:[{sender:'a',mine:true,created_at:utc(0),message_id:'first',text:prefix+' 1 ASK\n17'},
    {sender:'b',mine:false,created_at:utc(50),message_id:'second',text:prefix+' 1 RESULT\n34'}],
  inbox:[{run,exact:true,at:utc(10)}],
  events:[{name:'relay.message',eventId:'evt',trustedSender:true,data:{conversationId:'c',from:'b',agent:'a',messageId:'second'},
    detail:{text:prefix+' 1 RESULT\n34',senderAgentId:'100'}}],
  turns:[{id:'turn',startedAt:1800000060,completedAt:1800000090,status:'completed',items:[
    {type:'userMessage',content:[{text:'<codex_automation_message><automation_id>job</automation_id> LAB1 Webhook family: mcp_server/event'}]},
    call('get_event',{eventId:'evt'}),call('read_relay_conversation',{agent:'b',limit:30}),
    call('list_relay_agents',{status:'all',include_stale:true}),
    {type:'agentMessage',phase:'final_answer',text:prefix+' ACCEPT 1 34'}]}]})
test('SFW2 ACK requires an independent answer and message-level event match',()=>{
  const p=projectProof(make())
  assert.equal(p.mailToResultSeconds.mean,40)
  assert.equal(p.resultToAckSeconds.mean,40)
  assert.deepEqual(p.toolCalls,[3])
})
test('SFW2 rejects wrong event, other automation, stale success or an extra send',()=>{
  for(const change of [x=>x.events[0].data.messageId='first',x=>x.peerId=100,x=>x.threadId='other',
    x=>x.turns[0].items[1].arguments.eventId='another',x=>x.automationId='different',x=>x.events[0].trustedSender=false,
    x=>x.inbox=[],x=>x.turns[0].startedAt-=20,x=>x.turns[0].items.at(-1).text+=' later',
    x=>x.turns[0].items.splice(-1,0,call('send_relay_message',{}))]){
    const x=make();change(x);assert.throws(()=>projectProof(x))
  }
})
