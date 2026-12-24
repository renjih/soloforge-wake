import test from 'node:test'
import assert from 'node:assert/strict'
import {historyWindow,confirmStoredAsk} from '../tools/relay-history.mjs'
const agents={chatgpt:'member-a',gemini:'member-b'}
const pair={workspace:'test',agents,ids:{chatgpt:'9007199254740992',gemini:'9007199254740993'}}
const roster={workspace_id:'test',total_matching:2,truncated:false,agents:Object.keys(agents).map(k=>({
  name:agents[k],agent_id:pair.ids[k],is_mine:true}))}
const mail='SFW2 LABA 0123456789ABCDEFFEDC 1 ASK'
const seed={text:mail+'\n17',mail,key:'sfw2-LABA-0123456789ABCDEFFEDC-1-ASK'}
const message=n=>({message_id:'id'+n,text:n===31?seed.text:'other',created_at:new Date(1700000000000+n*1000).toISOString(),
  sender:agents.chatgpt,mine:true})
const config={agents,conversationId:'test-dm',anchorId:'id1'}
const first={conversation_id:config.conversationId,you:agents.chatgpt,earlier:'cursor',messages:Array.from({length:30},(_,i)=>message(i+3))}
const last={...first,earlier:null,messages:[message(1),message(2)]}
test('cross a 30-message boundary and retain only post-anchor messages',async()=>{
  const v=await historyWindow({...config,read:async a=>{
    if(!a.before)return first
    assert.equal(a.before,'cursor');assert.equal(a.conversation_id,'test-dm')
    return last
  }})
  assert.equal(v.pages,2);assert.equal(v.messages.length,31)
  assert.equal(v.messages[0].message_id,'id2')
})
test('reject a switched conversation, duplicate, wrong peer, truncation or missing anchor',async()=>{
  for(const patch of [{conversation_id:'other'},{messages:[message(1),message(3)]},
    {messages:[message(2)]},{truncated:true},{messages:[{...message(1),sender:'outsider'}]}])
    await assert.rejects(historyWindow({...config,read:async a=>a.before?{...last,...patch}:first}))
  await assert.rejects(historyWindow({...config,maxPages:1,read:async()=>first}))
})
const params=()=>structuredClone({pair,rosters:[roster,structuredClone(roster)],conversationId:'test-dm',
  seed,messages:first.messages,receipt:{message_id:'id31',from:agents.chatgpt,to:agents.gemini,recipient_agent_id:null,
    recipient_reachability:{reason:'recipient_roster_unverified'},delivery_receipt:{status:'queued',agent_id:null},
    idempotency_key:seed.key,disposition:'queued',delivery:'queued_unconfirmed',conversation_id:'test-dm'}})
test('explicit missing provider ID has a narrow storage-only verification path',()=>{
  const p=params()
  assert.deepEqual(confirmStoredAsk(p),{stored:true,recipientField:'missing-cross-checked',delivered:null,accepted:null})
  p.receipt.recipient_agent_id=pair.ids.gemini
  assert.equal(confirmStoredAsk(p).recipientField,'matched')
})
test('conflicting IDs, wrong key, completed runs and stale or insufficient evidence fail closed',()=>{
  for(const change of [p=>p.receipt.recipient_agent_id='other',p=>p.receipt.delivery_receipt.agent_id='bad',
    p=>p.receipt.recipient_reachability.reason='unknown',p=>p.receipt.idempotency_key='other',
    p=>p.rosters[1].agents[1].is_mine=false,p=>p.rosters.pop(),p=>p.receipt.conversation_id='other',
    p=>p.messages.push({...message(33),text:mail.replace('ASK','RESULT')+'\n34'}),
    p=>p.messages.pop()&&p.messages.pop(),p=>p.messages.push(message(31))]){
    const p=params();change(p);assert.throws(()=>confirmStoredAsk(p))
  }
})
