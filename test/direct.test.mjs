import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {MessageChannel} from 'node:worker_threads'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {background,direct,portTransport,socketTransport,duplexTransport} from '../adapters/index.mjs'

const code='WAKE-112233445566'
const incoming=(changes={})=>({from:'east',to:'west',id:randomUUID(),text:code,inReplyTo:null,...changes})
function route(t,transport,changes={}) {
  const dir=mkdtempSync(join(tmpdir(),'wake-direct-'))
  const states=[],turns=[]
  let busy=false
  const endpoint={provider:'claude',session:randomUUID(),async turn(text){
    assert.equal(busy,false)
    busy=true
    await tick()
    turns.push(text)
    busy=false
    return {provider:this.provider,session:this.session,text}
  }}
  const options={self:'west',peer:'east',endpoint,path:join(dir,'private.db'),transport,
    onState:e=>states.push(e),timeoutMs:1000,durationMs:4000,...changes}
  const link=background(options)
  t.after(async()=>{await link.close();rmSync(dir,{recursive:true,force:true})})
  return {link,states,turns,options}
}

test('private MessagePorts support simultaneous probes, no provider or MCP host',async t=>{
  const {port1,port2}=new MessageChannel()
  t.after(()=>{port1.close();port2.close()})
  const a=route(t,portTransport(port1),{maxMessages:2})
  const b=route(t,portTransport(port2),{self:'east',peer:'west',maxMessages:2})
  assert.deepEqual(await Promise.all([a.link.probe(),b.link.probe()]),[true,true])
  await Promise.all([a.link.finished,b.link.finished])
  assert.equal(a.turns.length,2)
  assert.equal(new Set(a.turns).size,2)
  assert.deepEqual(a.turns.toSorted(),b.turns.toSorted())
  for (const {states} of [a,b]) {
    assert.ok(states.every(x=>x.provider==='direct'))
    for (const name of ['roundtrip-confirmed','reply-submitted','stopped'])
      assert.equal(states.filter(x=>x.state===name).length,1)
  }
  for (const p of [port1,port2]) {
    assert.equal(p.listenerCount('message'),0)
    assert.equal(p.listenerCount('close'),0)
  }
})

test('custom transport accepts direct messages only and survives redelivery',async t=>{
  let receive
  const sent=[]
  const transport=duplexTransport({subscribe(fn){receive=fn;return ()=>{}},post:m=>sent.push(m)})
  const a=route(t,transport,{provider:'private-inbox'})
  const event=incoming()
  const {inReplyTo,...missing}=event
  for (const m of [missing,{...event,inReplyTo:undefined},incoming({reply_to:'other'}),
    incoming({files:[]}),incoming({channel:true}),incoming({from:'other'}),incoming({to:'other'}),
    incoming({text:'an ordinary prompt'}),incoming({inReplyTo:'unknown'}),
    {type:'relay.message',data:event}]) assert.equal(await receive(m),false)
  assert.equal(await receive(event),true)
  assert.equal(await receive(event),false)
  assert.deepEqual(a.turns,[code])
  assert.equal(sent.length,1)
  assert.deepEqual(sent[0],{from:'west',to:'east',id:'wake-reply-'+event.id,text:code,inReplyTo:event.id})
  await a.link.close()
  const b=background(a.options)
  try {
    assert.equal(await receive(event),false)
    assert.equal(await receive(incoming()),false)
  } finally {await b.close()}
  assert.deepEqual(a.turns,[code])
})

test('direct turns preserve UTF-8 and wait for a correctly linked reply even before receipt',async()=>{
  const text='  first\n中文\r\nlast  '
  let link
  link=direct({self:'west',peer:'east',async send(m){
    assert.equal(m.text,text)
    assert.equal(m.inReplyTo,null)
    assert.equal(await link.receive(incoming({id:m.key,inReplyTo:m.key})),false)
    await link.receive(incoming({inReplyTo:'unrelated'}))
    await link.receive(incoming({inReplyTo:m.key,text}))
    return {from:m.from,to:m.to,id:m.key,inReplyTo:null}
  }})
  const answer=await link.turn(text)
  assert.equal(answer.text,text)
  assert.equal(answer.session,'east')
  link.close()
  assert.equal(await link.receive(incoming()),false)
})

test('invalid receipts, missing replies and mixed configuration never trigger a client',async t=>{
  for (const bad of [{to:'someone'},{from:'wrong'},{inReplyTo:'wrong'},{id:''},{}, {state:'read'}]) {
    const a=route(t,{subscribe(){return ()=>{}},send:()=>({id:'queued',from:'west',to:'east',inReplyTo:null,...bad})},
      {timeoutMs:25})
    assert.equal(await a.link.probe(),false)
    assert.equal(a.turns.length,0)
    assert.throws(()=>background({...a.options,callTool:assert.fail}),/one transport/)
    assert.throws(()=>background({...a.options,transport:null}),/Bind a transport/)
  }
})

test('independent inbound work can finish while an outbound probe waits for a reply',async t=>{
  let receive,disconnect
  const ready=Promise.withResolvers()
  const a=route(t,{subscribe(fn,stop){receive=fn;disconnect=stop;return ()=>{}},
    send({from,to,key:id,inReplyTo}){if(!inReplyTo)ready.resolve();return {from,to,id,inReplyTo}}})
  const p=a.link.probe()
  await ready.promise
  assert.equal(await receive(incoming()),true)
  assert.ok(!a.states.some(x=>x.state==='unconfirmed'))
  await disconnect()
  assert.equal(await p,false)
  assert.deepEqual(a.turns,[code])
  assert.equal(await receive(incoming()),false)
})

test('open private sockets carry JSON, ignore invalid and binary data, detach on disconnect',async t=>{
  class Socket extends EventTarget {
    readyState=1
    send(data) {
      const m=JSON.parse(data)
      this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(incoming({inReplyTo:m.id,text:m.text}))}))
    }
  }
  const socket=new Socket()
  const a=route(t,socketTransport(socket))
  for(const data of ['not JSON','x'.repeat(32769),new Uint8Array(3),JSON.stringify(incoming({from:'unknown'}))])
    socket.dispatchEvent(new MessageEvent('message',{data}))
  assert.equal(await a.link.probe(),true)
  assert.equal(a.turns.length,1)
  socket.readyState=3
  socket.dispatchEvent(new Event('close'))
  await a.link.finished
  assert.equal(a.link.active,false)
  assert.throws(()=>socketTransport(socket),/open private/)
})
