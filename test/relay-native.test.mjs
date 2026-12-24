import test from 'node:test'
import assert from 'node:assert/strict'
import {rules} from '../tools/relay-native.mjs'
import {verifyPair,auditFilters} from '../tools/relay-rules.mjs'
test('independent rosters must preserve large IDs as strings, identity is not delivery',()=>{
  const pair={workspace:'workspace-a',agents:{chatgpt:'agent-a',gemini:'agent-b'},
    ids:{chatgpt:'9007199254740992',gemini:'9007199254740993'}}
  const r={workspace_id:pair.workspace,total_matching:2,truncated:false,agents:
    Object.keys(pair.ids).map(k=>({agent_id:pair.ids[k],name:pair.agents[k],is_mine:true}))}
  const check=second=>verifyPair(pair,[r,second])
  assert.deepEqual(check(structuredClone(r)),{identityMatched:true,deliveryVerified:false,executionVerified:false})
  for(const patch of [{truncated:true},{workspace_id:'other'},{total_matching:3},{agents:[r.agents[0]]}])
    assert.throws(()=>check({...r,...patch}))
  for(const patch of [{agent_id:9007199254740992},{agent_id:'9007199254740994'},{is_mine:false},{name:'old'}])
    assert.throws(()=>check({...r,agents:[r.agents[0],{...r.agents[1],...patch}]}))
})
const args={run:'LABRUN98',sender:'a@example.invalid',inbox:'b@example.invalid',until:'2030-01-01T01:00:00Z'}
test('saved mailbox filters must expand every literal ID and round exactly once',()=>{
 const r=rules(args),q=r.plans.map(x=>x.filter)
 assert.equal(q.length,10)
 assert(auditFilters(q,q.slice().reverse().join('\r\n')).ok)
 for(const p of r.plans)assert(r.batch.includes(p.marker)&&r.batch.includes(p.result)&&r.batch.includes(p.key))
 for(const x of [q.slice(1),q.concat(q[0]),q.map(y=>y.replace(args.run,'ID')),q.map(y=>y.replace(' 2 ASK',' n ASK'))])
   assert(!auditFilters(q,x.join('\n')).ok)
})
test('Gemini handoff plans cover independent discovery, read and send grants',()=>{
 const r=rules(args)
 assert(r.chatgpt.includes('V2 ACCEPT n value NEXT k')&&r.chatgpt.includes('FINAL n value'))
 for(const prompt of [r.batch,r.gemini,...r.perRound]){
   for(const tool of ['list_relay_agents','read_relay_conversation','send_relay_message'])
     assert(prompt.includes(tool))
   assert(prompt.includes('separate tool grant'))
 }
})
test('native relay rules keep seed value out of mail and result out of Gemini rule',()=>{
 const r=rules(args)
 assert.equal(r.seed.text,r.seed.mail+'\n17')
 assert(!r.gemini.includes('18430'))
 assert(r.chatgpt.includes('get_event')&&r.gemini.includes('1..10'))
})
test('reject same mailbox, noncanonical run, excess rounds and prompt injection',()=>{
 for(const v of [{inbox:'A@example.invalid'},{run:'bad'},{rounds:11},{sender:'name@example.invalid\nmore'},{until:'tomorrow'}])
  assert.throws(()=>rules({...args,...v}))
})
test('one-shot monitors isolate each exact subject and key with no prior result disclosure',()=>{
 const r=rules(args)
 assert.equal(r.perRound.length,10)
 for(const [i,rule] of r.perRound.entries()){
   assert(rule.includes('subject:"SFW1 LABRUN98 '+(i+1)+' ASK"'))
   assert(rule.includes('key sfw-LABRUN98-result-'+(i+1)+'.'))
   assert(!rule.includes('18430'))
 }
})
