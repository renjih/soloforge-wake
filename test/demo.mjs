// Two deterministic stand-ins. They read the mock mailbox before acting.
// No API keys, AI calls or outgoing network. Change the simulated result with
// --wrong-result to check that the mock reviewer refuses to continue.
import {sim,dm,post, cfg} from './sim.mjs'
import worker from '../worker/worker.mjs'
import assert from 'node:assert/strict'
const fault=process.argv.includes('--wrong-result')
const brand=(round,kind)=>['SFW1',cfg.run,round,kind].join(' ')
const double=(value)=>fault?value*2+1:value*2
function readMail(s,to,subject) {
  const msg=s.sent.filter(m=>m[0]===to&&m[1]===subject&&m[2]===subject)
  assert.equal(msg.length,1,'expected one matching signal before processing')
}
function review(round,value) {
  const target=round===1?34:70
  if(value!==target) throw Error('Rejected result '+value+' (expected '+target+'). No next round.')
  return value+1
}
async function relayRound(s,n,input) {
  const ask=dm(n)
  ask.data.message.text=brand(n,'ASK')+'\n'+input
  const replay=await Promise.all(Array.from({length:12},()=>post(worker,s,ask)))
  assert(replay.every(r=>r.ok))
  readMail(s,cfg.geminiEmail,brand(n,'ASK'))
  const result=double(Number(ask.data.message.text.split('\n')[1]))
  const reply=dm(n,true)
  reply.data.message.text=brand(n,'RESULT')+'\n'+result
  assert((await post(worker,s,reply)).ok)
  // Model the native MCP return separately from the bridge's observation.
  return Number(reply.data.message.text.split('\n')[1])
}
function offhandRound(s,n,input) {
  const item={title:brand(n,'ASK'),assignedBy:cfg.chatgpt,assignedTo:cfg.gemini,uuid:'t'+n,
    status:'open',isDone:false,details:String(input)}
  s.fetch=()=>({id:1,result:{structuredContent:{tasks:[item]}}})
  s.api.wakeTick();s.api.wakeTick()
  readMail(s,cfg.geminiEmail,item.title)
  item.status='in_progress';s.api.wakeTick()
  item.agentNote=brand(n,'RESULT')+'\n'+double(Number(item.details))
  item.status='done';item.isDone=true;s.api.wakeTick()
  readMail(s,cfg.chatgptEmail,brand(n,'RESULT'))
  return Number(item.agentNote.split('\n')[1])
}
console.log('OFFLINE • fake agents, Google services and delivery')
for(const mode of ['relay','offhand']){
  const s=sim(mode)
  let value=17
  for(let n=1;n<=2;n++){
    const result=mode==='relay'?await relayRound(s,n,value):offhandRound(s,n,value)
    console.log(mode,'round',n,'• A sent',value,'→ B returned',result)
    value=review(n,result)
  }
  const out=s.read()
  assert.equal(out.state,'COMPLETE')
  assert.equal(out.results,2)
  console.log(mode,'|',out.log.map(x=>x[1]+'.'+x[2]).join(' → '))
  console.log('  Simulated mail:',s.sent.map(x=>x[1]).join(' / '))
}
