import test from 'node:test'
import assert from 'node:assert/strict'
import {recoverAsk} from '../tools/recover-ask.mjs'
const arg={run:'TESTCASE',round:1,number:23}
test('ambiguous or unreadable history blocks dispatch',async()=>{
  let sends=0
  for(const entry of [{},{text:' SFW1 TESTCASE 1 ASK \n23'}])
    await assert.rejects(recoverAsk({...arg,read:async()=>[entry],send:async()=>sends++}))
  assert.equal(sends,0)
})
const msg={message_id:'one',sender:'Example-ChatGPT',text:'SFW1 TESTCASE 1 ASK\n23'}
test('lost ACK and subsequent restart cannot cause a second dispatch',async()=>{
 const messages=[]
 let calls=0
 const opts={...arg,read:async()=>messages,send:async spec=>{
   calls++
   assert.equal(spec.text,msg.text)
   messages.push(msg)
   throw Error('ACK lost')
 }}
 assert.equal((await recoverAsk(opts)).state,'RECOVERED')
 assert.deepEqual(await recoverAsk(opts),{state:'PREEXISTING'})
 assert.equal(calls,1)
})
test('no notification on absent or conflicting history',async()=>{
 const send=async()=>{throw Error('disconnected')}
 assert.deepEqual(await recoverAsk({...arg,send,read:async()=>[]}),{state:'UNCERTAIN'})
 for(const messages of [[msg,msg],[{...msg,sender:'unknown'}],[{...msg,text:msg.text+'1'}]])
   await assert.rejects(recoverAsk({...arg,send,read:async()=>messages}),/Conflict/)
})
