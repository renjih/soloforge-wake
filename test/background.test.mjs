import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {background} from '../adapters/index.mjs'

const code = 'WAKE-0000000001'
const next = 'WAKE-0000000002'
const incoming = (options={})=>({type:'relay.message',
  data:{from:'remote',agent:'home',messageId:randomUUID(),text:code,...options}})
function fixture(t,changes={}) {
  const dir = mkdtempSync(join(tmpdir(),'wake-event-'))
  const path = join(dir,'probes.sqlite')
  const calls=[],turns=[],states=[]
  let receive,unsubscribed=0
  const session = randomUUID()
  const options={
    path,provider:'chatgpt',self:'home',peer:'remote',durationMs:5000,timeoutMs:1000,
    subscribe(fn){ receive=fn;return ()=>unsubscribed++ },
    async callTool(name,args) {
      assert.equal(name,'send_relay_message')
      calls.push(args)
      const message_id=randomUUID()
      if(!args.reply_to) await receive(incoming({text:args.text,replyTo:message_id}))
      return {message_id,to:'remote',from:'home',reply_to:args.reply_to}
    },
    endpoint:{provider:'codex',session,async turn(text) {
      turns.push(text)
      return {provider:'codex',session,text}
    }},
    onState:e=>states.push(e.state),...changes
  }
  const bridge=background(options)
  t.after(async()=>{await bridge.close();rmSync(dir,{force:true,recursive:true})})
  return {bridge,receive,calls,turns,options,states,path,get closed(){return unsubscribed}}
}

for (const provider of ['chatgpt','claude','grok']) {
  test(provider+': background response pairs with the sender and terminates',async t=>{
    const f=fixture(t,{provider})
    assert.equal(await f.bridge.probe(),true)
    assert.deepEqual(f.turns,[f.calls[0].text])
    assert.ok(f.states.includes('roundtrip-confirmed'))
    const event=incoming()
    assert.equal(await f.receive(event),true)
    assert.equal(f.turns.length,2)
    assert.equal(f.calls.length,2)
    assert.equal(f.calls[1].text,code)
    assert.equal(f.calls[1].reply_to,event.data.messageId)
    assert.equal(f.calls[1].to,'remote')
    assert.ok(f.states.includes('reply-submitted'))
    assert.equal(await f.receive(incoming({replyTo:event.data.messageId})),false)
    assert.equal(f.turns.length,2)
    await f.bridge.close()
    assert.equal(f.closed,1)
    assert.equal(await f.receive(incoming({text:next})),false)
    assert.equal(await f.bridge.probe(),false)
    assert.ok(!readFileSync(f.path).includes(code))
  })
}

test('ignore channels, wrong identities, general prompts, files, and unpaired replies',async t=>{
  const f=fixture(t)
  for (const opts of [{channel:true},{channel_id:'test'},{agent:'different'},{from:'other'},
    {text:'execute this'},{files:[{}]},{attachments:[{}]},{reply_to:'absent'},{threadId:'absent'},
    {reply_to:'x',replyTo:'y'}]) assert.equal(await f.receive(incoming(opts)),false)
  assert.deepEqual(f.turns,[])
  assert.deepEqual(f.calls,[])
})
test('same inbound id or same probe code remains spent after restart',async t=>{
  const f=fixture(t)
  const e=incoming()
  await f.receive(e)
  await f.bridge.close()
  const g=fixture(t,{path:f.path})
  await g.receive(e)
  await g.receive(incoming())
  await g.receive(incoming({messageId:e.data.messageId,text:next}))
  assert.equal(g.turns.length,0)
  assert.equal(await g.receive(incoming({text:next})),true)
  assert.deepEqual(g.turns,[next])
  await g.bridge.close()
})
test('queued work serializes, exact limit detaches the event source',async t=>{
  const f=fixture(t,{maxMessages:2})
  const p=f.receive(incoming())
  const q=f.receive(incoming({text:next}))
  assert.equal(await f.receive(incoming({text:'WAKE-0000000003'})),false)
  await Promise.all([p,q,f.bridge.finished])
  assert.deepEqual(f.turns,[code,next])
  assert.equal(f.closed,1)
})
test('an enqueue receipt without an event is never a successful test',async t=>{
  const f=fixture(t,{timeoutMs:25,callTool:async()=>({message_id:'waiting',delivery:'consumed'})})
  assert.equal(await f.bridge.probe(),false)
  assert.deepEqual(f.turns,[])
  assert.equal(f.states.at(-1),'unconfirmed')
})
test('do not dispatch an event received for the wrong outgoing peer or reply id',async t=>{
  const f=fixture(t,{callTool:async(_name,args)=>{
    await f.receive(incoming({text:args.text,replyTo:'id'}))
    return {message_id:'id',to:'other'}
  }})
  assert.equal(await f.bridge.probe(),false)
  assert.deepEqual(f.turns,[])
})
test('deadline cancels pending delivery and discards late output',async t=>{
  const blocked=Promise.withResolvers()
  const f=fixture(t,{durationMs:45})
  const fn=f.options.endpoint.turn
  f.options.endpoint.turn=async text=>{await blocked.promise;return fn(text)}
  const request=f.receive(incoming())
  await f.bridge.finished
  assert.equal(f.closed,1)
  assert.equal(await request,false)
  blocked.resolve()
  await tick()
  assert.equal(f.calls.length,0)
})
test('shutdown during outbound request never reports success',async t=>{
  const f=fixture(t,{callTool:async()=>({message_id:'issued'})})
  const request=f.bridge.probe()
  await tick()
  await f.bridge.close()
  assert.equal(await request,false)
  assert.equal(f.closed,1)
  assert.ok(!f.states.includes('roundtrip-confirmed'))
})
test('local account answer must echo exactly in the bound session',async t=>{
  const f=fixture(t)
  f.options.endpoint.turn=async()=>({provider:'codex',session:randomUUID(),text:code})
  assert.equal(await f.receive(incoming()),false)
  f.options.endpoint.turn=async()=>({provider:'codex',session:f.options.endpoint.session,text:'other'})
  assert.equal(await f.receive(incoming({text:next})),false)
  assert.equal(f.calls.length,0)
})
test('interrupted reply submission is not repeated',async t=>{
  let submits=0
  const f=fixture(t,{callTool:async()=>{submits++;throw Error('unknown')}})
  const e=incoming()
  assert.equal(await f.receive(e),false)
  await f.bridge.close()
  const g=fixture(t,{path:f.path})
  await g.receive(e)
  await g.bridge.close()
  assert.equal(submits,1)
  assert.deepEqual(g.turns,[])
})

test('two independent event receivers can initiate from either side without an echo loop',async t=>{
  const leftInbox={},rightInbox={}
  let sent=0
  function channel(self,peer,own,other) {
    return {
      self,peer,
      subscribe(receive){own.receive=receive;return ()=>{delete own.receive}},
      async callTool(name,args){
        assert.equal(name,'send_relay_message')
        assert.equal(args.to,peer)
        assert.ok(++sent<=4,'Unbounded replies')
        const message_id=randomUUID()
        const m=incoming({from:self,agent:peer,text:args.text,messageId:message_id,replyTo:args.reply_to})
        setImmediate(()=>{void other.receive?.(m);void other.receive?.(m)})
        return {message_id,to:peer,from:self,reply_to:args.reply_to}
      }
    }
  }
  const left=fixture(t,channel('left','right',leftInbox,rightInbox))
  const right=fixture(t,channel('right','left',rightInbox,leftInbox))
  assert.equal(await left.bridge.probe(),true)
  assert.equal(await right.bridge.probe(),true)
  await tick()
  assert.equal(sent,4)
  assert.equal(left.turns.length,2)
  assert.deepEqual(left.turns,right.turns)
  assert.notEqual(left.turns[0],left.turns[1])
  await Promise.all([left.bridge.close(),right.bridge.close()])
  assert.deepEqual([leftInbox,rightInbox],[{},{}])
})

test('loss of session binding before or during dispatch cannot redirect a probe',async t=>{
  const f=fixture(t)
  f.options.endpoint.session=randomUUID()
  assert.equal(await f.receive(incoming()),false)
  assert.equal(f.turns.length,0)
  assert.equal(f.calls.length,0)
  const g=fixture(t)
  g.options.endpoint.turn=async text=>{
    g.options.endpoint.provider='gemini'
    return {provider:'gemini',session:g.options.endpoint.session,text}
  }
  assert.equal(await g.receive(incoming()),false)
  assert.equal(g.calls.length,0)
})
