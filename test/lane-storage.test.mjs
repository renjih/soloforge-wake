import {test} from 'node:test'
import assert from 'node:assert/strict'
import {verifyLaneReadback} from '../tools/relay-history.mjs'
import {lanePlan} from '../tools/lane-plan.mjs'
import {readFileSync} from 'node:fs'
const observed=JSON.parse(readFileSync(new URL('../evidence/relay-roster-stop.json',import.meta.url)))
const run='A'.repeat(20),n=8
function fixture(){
  const pair={workspace:'room',agents:{chatgpt:'receiver',gemini:'reviewer'},ids:{chatgpt:'100',gemini:'101'}}
  const rosters=[0,1].map(()=>({workspace_id:pair.workspace,total_matching:2,truncated:false,
    agents:Object.entries(pair.agents).map(([role,name])=>({name,agent_id:pair.ids[role],is_mine:true}))}))
  const conversationId='duo',anchor='before'
  const messages=[{message_id:anchor,text:'old'}]
  for(let i=1;i<=n;i++){
    const value=18*(2**(i-1))-1
    messages.push({message_id:'ask'+i,sender:'receiver',mine:true,text:'SFW1 '+run+' '+i+' ASK\n'+value})
    if(i<n)messages.push({message_id:'res'+i,sender:'reviewer',mine:false,text:'SFW1 '+run+' '+i+' RESULT\n'+value*2})
  }
  const history={you:'receiver',conversation_id:conversationId,messages}
  const receipt={from:'receiver',to:'reviewer',to_address:'reviewer@cloud-101',message_id:'ask8',
    conversation_id:conversationId,disposition:'queued',delivery:'queued_unconfirmed',
    recipient_agent_id:null,recipient_reachability:{reason:'recipient_roster_unverified'},
    delivery_receipt:{status:'queued',error:null},idempotency_key:'sfw-'+run+'-ask-8'}
  return {pair,rosters,run,n,conversationId,anchor,receipt,history}
}
test('a real aborted chain remains separate from synthetic storage checks',()=>{
  assert.equal(observed.rows.length,7)
  assert.equal(observed.markers,7)
  assert.equal(observed.accepted,6)
  assert.equal(observed.interrupted.markerSent,false)
  const f=fixture()
  assert.ok(f.history.messages.at(-1).text.endsWith(observed.interrupted.body))
  assert.deepEqual(verifyLaneReadback(f),{stored:true,recipientField:'missing-cross-checked',delivered:null,accepted:null})
  const a=lanePlan({a:'receiver',b:'reviewer',w:'room',cid:'duo',i:'100',j:'101'},
    {rounds:10,run,until:'2024-06-13T17:04:00Z'},['from@example.invalid','to@example.invalid'],'before').action
  for(const s of ['recipient_roster_unverified','to_address','Never resend','MUST still read back'])assert.ok(a.includes(s))
})
test('fail closed on wrong or absent address, replay, partial, stale or conflicting evidence',()=>{
  for(const change of [x=>delete x.receipt.to_address,x=>x.receipt.to_address='reviewer@cloud-102',
    x=>x.receipt.recipient_agent_id='999',x=>x.receipt.recipient_reachability.reason='other',
    x=>x.receipt.delivery_receipt.error='failed',x=>x.receipt.idempotency_key+='9',
    x=>x.history.messages.pop(),x=>x.history.messages.shift(),x=>x.history.messages[1].text+='!',
    x=>x.history.messages.push(x.history.messages.at(-1)),x=>x.history.messages[1].mine=false,
    x=>x.history.messages[1].sender='intruder',x=>x.history.messages.at(-1).thread_id='side',
    x=>x.history.truncated=true,x=>x.history.conversation_id='other',x=>x.history.messages[0].text=run,
    x=>x.rosters[0].agents[0].is_mine=false,x=>x.rosters[1].agents[1].agent_id=101]){
    const f=fixture();change(f);assert.throws(()=>verifyLaneReadback(f))
  }
})
