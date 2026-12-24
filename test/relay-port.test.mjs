import {test} from 'node:test'
import assert from 'node:assert/strict'
import {directDiagnostic,readDiagnostic,relayPort} from '../src/adapters/relay-port.mjs'
import {verifiedReads} from '../src/recovery/verified-reads.mjs'
import {retryableAuth} from '../src/recovery/auth.mjs'

// Redacted historical diagnostic text, simulated MCP envelope + correlation.
const msg="Relay operation failed. If a send was attempted, its outcome may be unknown. Retry only with the same supplied idempotency_key; if you omitted it and received no receipt, check the conversation before retrying. Upstream diagnostic: operation=authenticate_agent status=503 code=auth_unavailable. Relay asked to wait 1s before retrying (retry_after=1s).\ncorrelation_id: "+['abcdefab','abcd','abcd','abcd','a'.repeat(12)].join('-')
const error={isError:true,content:[{type:'text',text:msg}]}
const tool='read_relay_conversation'
test('offline incident replay: a trusted failing read may recover, shared across two callers',async()=>{
  let time=1800000000000,calls=0
  const attempts=[]
  const read=relayPort(async (name,args)=>{
    attempts.push({name,args})
    if(!calls++)return error
    return {structuredContent:{messages:[]}}
  })
  const port=verifiedReads({agents:{chatgpt:'alpha',gemini:'beta'},active:()=>true,read,
    now:()=>time,until:new Date(time+60000).toISOString(),wait:async ms=>{time+=ms}})
  try{
    const data=await Promise.all([port.lookup(tool),port.lookup(tool)])
    assert.deepEqual(data,[{messages:[]},{messages:[]}])
    assert.equal(attempts.length,2)
    assert.deepEqual(attempts[0],attempts[1])
    assert.equal(time,1800000001000)
  }finally{port.close()}
})
test('no retry from user content, uncertain writes, ambiguous status, extra text or contradictory data',async()=>{
  assert.ok(retryableAuth(readDiagnostic(tool,error)))
  for(const t of ['send_relay_message','get_event','other'])assert.equal(readDiagnostic(t,error),null)
  for(const text of [msg.replace('503','401'),msg.replace('1s','2s'),msg+'\n',msg+'send',msg.slice(4),msg.split('correlation')[0]]){
    assert.equal(readDiagnostic(tool,{...error,content:[{type:'text',text}]}),null)
  }
  for(const obj of [{isError:false},{content_truncated:true},{tool_name:'other'},
    {structuredContent:{messages:[msg]}},{content:[...error.content,...error.content]}]){
    assert.equal(readDiagnostic(tool,{...error,...obj}),null)
  }
  const read=relayPort(async()=>({isError:false,structuredContent:{messages:[msg]}}))
  assert.deepEqual((await read(tool,{})).messages,[msg])
  await assert.rejects(relayPort(async()=>error)('send_relay_message',{}),e=>!retryableAuth(e))
  await assert.rejects(relayPort(async()=>{throw readDiagnostic(tool,error)})(tool,{}),e=>!retryableAuth(e))
})
test('cold restart can inspect a reserved ASK over the authenticated port without a send',async()=>{
  const log=[]
  const port=relayPort(async(name,args)=>{
    log.push([name,args])
    return {structuredContent:{message_id:args.message_id}}
  })
  const args={message_id:'abc',as:'owner'}
  const r=await port('get_relay_message_status',args)
  if(r.message_id!=='abc'||log.length!==1||log[0][0]!=='get_relay_message_status')throw Error('status')
})

const send='send_relay_message'
const directMsg=msg.split('Upstream diagnostic:')[0]+
  'Upstream diagnostic: operation=send_direct_message status=503 code=unlisted_code. '+
  'Relay asked to wait 2s before retrying (retry_after=2s).\ncorrelation_id: '+
  [8,4,4,4,12].map((size,i)=>String(i+1).repeat(size)).join('-')
const failedSend={isError:true,tool_name:send,content:[{type:'text',text:directMsg}]}
const diagnostic={operation:'send_direct_message',status:503,code:'unlisted_code',retryAfterMs:2000}

test('offline direct 503: exact MCP failure envelope only, no inference from other operations or message text',()=>{
  assert.deepEqual(directDiagnostic(send,failedSend),diagnostic)
  assert.equal(retryableAuth(diagnostic),false)
  assert.equal(directDiagnostic(send,error),null)
  assert.equal(readDiagnostic(tool,failedSend),null)
  for(const op of [tool,'get_event','get_recent_events','list_relay_agents','send_direct_message'])
    assert.equal(directDiagnostic(op,{...failedSend,tool_name:op}),null)
  for(const text of [directMsg.replace('503','500'),directMsg.replace('unlisted_code','auth_unavailable'),
    directMsg.replace('wait 2s','wait 1s'),directMsg.replace('retry_after=2s','retry_after=1s'),
    directMsg.replace('send_direct_message','authenticate_agent'),directMsg.slice(1),directMsg.slice(0,-1),
    directMsg+'\n',directMsg+' extra',directMsg.slice(0,-1)+'z'])
    assert.equal(directDiagnostic(send,{...failedSend,content:[{type:'text',text}]}),null)
  for(const patch of [{isError:false},{isError:1},{tool_name:tool},{content_truncated:true},
    {structuredContent:{diagnostic}},{content:[...failedSend.content,...failedSend.content]},
    {content:[{type:'data',text:directMsg}]},{content:[]},{content:null}])
    assert.equal(directDiagnostic(send,{...failedSend,...patch}),null)
})

test('offline direct 503: only explicit opt-in exposes the diagnostic and the adapter never resends',async()=>{
  for(const directRecovery of [undefined,false,'false','true',1,true]){
    let attempts=0
    const port=relayPort(async()=>{attempts++;return failedSend},{directRecovery})
    await assert.rejects(port(send,{}),e=>{
      if(directRecovery===true)assert.deepEqual(e,diagnostic)
      else assert.match(e.message,/Unverified Relay error/)
      return true
    })
    assert.equal(attempts,1)
  }
  const options={directRecovery:true}
  await assert.rejects(relayPort(async()=>{throw diagnostic},options)(send,{}),/transport unavailable/)
  await assert.rejects(relayPort(async()=>error,options)(send,{}),/Unverified Relay error/)
  const data=await relayPort(async()=>({structuredContent:{messages:[directMsg]}}),options)(tool,{})
  assert.deepEqual(data.messages,[directMsg])
})

