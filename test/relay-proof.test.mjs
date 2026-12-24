import test from 'node:test'
import assert from 'node:assert/strict'
import {matchProof} from '../tools/relay-proof.mjs'
function sample(){
  const a='Example-ChatGPT',b='Example-Gemini',run='LABTEST1',conv='private',peerId='private-peer'
  const messages=[17,34,35,70].map((v,i)=>({text:'SFW1 '+run+' '+(1+(i>>1))+(i%2?' RESULT':' ASK')+'\n'+v,
    mine:i%2===0,sender:i%2?b:a,message_id:'private'+i,created_at:new Date(1800000000000+i*1000).toISOString()}))
  return {run,rounds:2,history:{conversation_id:conv,messages},peerId,
    events:[3,1].map(i=>({eventId:'private-event'+i,name:'relay.message',timestamp:messages[i].created_at,
      trustedSender:true,data:{messageId:messages[i].message_id,from:b,agent:a,conversationId:conv,observerUrl:'private'},
      detail:{text:messages[i].text,senderAgentId:peerId,sourceTimestamped:true}})),
    receipts:[0,2].map(i=>({message_id:messages[i].message_id,delivery:'queued_unconfirmed',conversation_id:conv}))}
}
test('a pinned custom agent pair must match both sender history and event metadata',()=>{
  const s=JSON.parse(JSON.stringify(sample()).replaceAll('Example-ChatGPT','app-a').replaceAll('Example-Gemini','app-b'))
  assert.throws(()=>matchProof(s))
  s.agents={chatgpt:'app-a',gemini:'app-b'}
  assert.equal(matchProof(s).matched,2)
  for(const gemini of ['App-A','other','app-b\nextra',undefined])
    assert.throws(()=>matchProof({...s,agents:{...s.agents,gemini}}))
})
test('correlate out-of-order trusted event receipts without inferring acceptance or leaking metadata',()=>{
  const out=matchProof(sample())
  assert.equal(out.matched,2)
  assert(out.rows.every(x=>x.trustedMatch&&x.queuedUnconfirmed&&x.deliveredAt===null&&x.acceptedAt===null))
  assert(!/private|LABTEST1|SoloForge|Example-/.test(JSON.stringify(out)))
  assert.equal(out.unattended,null)
})
test('offline enqueue and unknown status cannot establish delivery',()=>{
  const s=sample()
  s.receipts[0].delivery='queued_offline'
  s.receipts[1].delivery='private-new-status'
  const out=matchProof(s)
  assert.deepEqual(out.rows.map(x=>[x.enqueue,x.queuedUnconfirmed,x.deliveredAt,x.acceptedAt]),
    [['queued_offline',true,null,null],['unknown',null,null,null]])
  assert(!JSON.stringify(out).includes('private'))
})
test('reject inconsistent metadata when the provider supplies additional identifiers',()=>{
  for(const key of ['from','to','recipient_agent_id','sender','conversationId']){
    const s=sample()
    const target=['from','to','recipient_agent_id'].includes(key)?s.receipts[0]:s.events[0].detail
    target[key]='wrong'
    assert.throws(()=>matchProof(s))
  }
})
test('same text cannot replace original event, correct identity, scope or matching ASK receipt',()=>{
  for(const change of [s=>s.events.pop(),s=>s.events[0].trustedSender=false,s=>s.peerId='wrong',
    s=>s.events[0].eventId=s.events[1].eventId,s=>s.events[0].data.messageId='late',
    s=>s.events[0].data.conversationId='wrong',s=>s.receipts[1]=s.receipts[0],
    s=>s.history.messages[0].mine=false,s=>s.events[1].detail.text+='x',s=>s.history.messages.reverse()]){
    const s=sample();change(s);assert.throws(()=>matchProof(s))
  }
})
