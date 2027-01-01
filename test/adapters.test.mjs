import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {local,chatgpt,grok,exchange,receiver} from '../adapters/index.mjs'
import {connect} from '../src/index.mjs'
import {processClient} from '../adapters/process.mjs'

const id = randomUUID()
const original = '  alpha\n\n中文\r\n/exit $() & " \n'
const quota = {primary:{usedPercent:20},secondary:{usedPercent:93}}
const usage = {status:'SUCCESS',command:{name:'usage',data:{
  groups:[{name:'Gemini',buckets:[{remaining_fraction:0.5}]}]}}}
const subscription = {loggedIn:true,authMethod:'claude.ai',subscriptionType:'pro'}
const event = (text,parent,opts={}) => ({type:'relay.message',
  data:{from:'peer',agent:'self',messageId:randomUUID(),replyTo:parent,text,...opts}})

function stub(provider,changes={}) {
  const log = [], calls = [], inbound = [], s = changes.session ?? id
  const echo = text => {inbound.push(text);return provider+'('+text+')'}
  let endpoint
  const callTool = async (name,args) => {
    calls.push({name,args})
    if (name === 'get_relay_message_status') return {delivered:true}
    if (changes.callTool) return changes.callTool(name,args)
    const message_id = randomUUID()
    if (!args.reply_to) {
      const reply = event(echo(args.text),message_id)
      if (changes.early) await endpoint.receive(reply)
      else setImmediate(() => endpoint.receive(reply))
    }
    return {structuredContent:{message_id}}
  }
  function fakeClient() {
    return {
      async run(args,input) {
        log.push(args)
        switch (args[0]) {
          case 'login': return changes.login ?? 'Signed in as a@example.invalid (Google OAuth).'
          case 'usage': return JSON.stringify(changes.usage ?? usage)
          case 'models': return 'gemini-example test'
          case 'auth': return JSON.stringify(changes.auth ?? subscription)
          case '-p': return JSON.stringify({type:'result',subtype:'success',is_error:false,
            session_id:s,result:echo(input),...changes.result})
          case '--input-format': return JSON.stringify({event:'result',result:{status:'SUCCESS',
            conversation_id:s,response:echo(JSON.parse(input).message.content),...changes.result}})
          default: assert.fail('unexpected command')
        }
      },
      async dialog(args,handle) {
        log.push(args)
        const pending = []
        return handle({notify(){},next:async () => pending.shift(),async request(method,params) {
          calls.push({method,params})
          switch (method) {
            case 'initialize':return {}
            case 'account/read':return {account:{type:changes.login ?? 'chatgpt'}}
            case 'account/rateLimits/read':return {rateLimits:changes.quota ?? quota}
            case 'thread/resume':
            case 'thread/start':return {thread:{id:s}}
            case 'turn/start': {
              const turnId = randomUUID()
              const item = {type:'agentMessage',phase:'final_answer',text:echo(params.input[0].text)}
              const frame = {method:'item/completed',params:{threadId:s,turnId,item}}
              pending.push({method:'item/completed',params:{threadId:s,turnId:'unrelated',item}},
                {method:'item/completed',params:{threadId:s,turnId,item:{...item,phase:'commentary'}}},
                frame)
              if (changes.double) pending.push(frame)
              pending.push({method:'turn/completed',params:{threadId:s,
                turn:{id:turnId,status:changes.status ?? 'completed'}}})
              return {turn:{id:turnId}}
            }
            default: assert.fail('unexpected call')
          }
        }})
      }
    }
  }
  if (provider === 'chatgpt' || provider === 'grok') {
    endpoint = (provider === 'chatgpt' ? chatgpt : grok)({
      self:'self',peer:'peer',callTool,onMessage:changes.onMessage,timeoutMs:changes.timeoutMs ?? 2000})
  } else {
    endpoint = local({provider,model:provider === 'gemini' ? 'gemini-example' : undefined,
      ...(changes.create ? {create:true} : {session:id})},fakeClient)
  }
  return {endpoint,inbound,log,calls}
}

const providers = ['codex','gemini','claude','chatgpt','grok']
for (const from of providers) for (const to of providers) if (from !== to) {
  test('offline exchange '+from+' -> '+to+' -> '+from,{timeout:4000},async () => {
    const a = stub(from), b = stub(to)
    const result = await exchange(a.endpoint,b.endpoint,original)
    assert.deepEqual(b.inbound,[original])
    assert.deepEqual(a.inbound,[to+'('+original+')'])
    assert.equal(result.reply.text,from+'('+result.outward.text+')')
    assert.equal(result.outward.session,b.endpoint.session)
    assert.equal(result.reply.session,a.endpoint.session)
  })
}
test('refuse unknown clients, relative programs, implicit or ambiguous sessions',() => {
  for (const options of [{provider:'other',create:true},{provider:'codex'},
    {provider:'gemini',session:'last'},{provider:'claude',create:true,session:id},
    {provider:'codex',session:id,executable:'./untrusted'}]) assert.throws(() => local(options))
  assert.throws(() => chatgpt({self:'peer',peer:'peer',callTool(){}}))
})
test('no silent attachment loss or empty turn, even before starting a client',async () => {
  for (const p of providers) {
    const {endpoint,inbound,calls,log} = stub(p)
    await assert.rejects(endpoint.turn('a',[{}]),/text only/)
    await assert.rejects(endpoint.turn('  '),/nonempty/)
    assert.equal(inbound.length+calls.length+log.length,0)
  }
})
test('explicit create then reuse the exact session. No body in arguments',async () => {
  for (const p of providers.slice(0,3)) {
    const {endpoint,log,calls} = stub(p,{create:true})
    assert.equal(endpoint.session,undefined)
    await endpoint.turn(original)
    assert.equal(endpoint.session,id)
    await endpoint.turn('two')
    assert.ok(!log.flat(2).includes(original))
    if (p === 'codex') {
      const resume = calls.find(x=>x.method === 'thread/resume')
      assert.equal(resume.params.threadId,id)
      assert.equal(resume.params.sandbox,'read-only')
    } else {
      const last = log.at(-1)
      assert.ok(last.includes(id))
      assert.ok(last.includes(p === 'claude' ? '--resume' : '--conversation'))
      if (p === 'gemini') assert.equal(JSON.parse(last[last.indexOf('--settings')+1]).useG1Credits,false)
      else assert.equal(last[last.indexOf('--tools')+1],'')
    }
  }
})
test('wrong sessions, failed or ambiguous replies never reach the other peer',async () => {
  for (const [p,changes] of [['codex',{session:randomUUID()}],['codex',{double:true}],
    ['codex',{status:'failed'}],['claude',{result:{is_error:true}}],['claude',{session:randomUUID()}],
    ['gemini',{result:{status:'FAILED'}}],['gemini',{session:randomUUID()}]]) {
    const a = stub('chatgpt'), b = stub(p,changes)
    await assert.rejects(exchange(a.endpoint,b.endpoint,'hi'))
    assert.deepEqual(a.inbound,[])
    if (p === 'codex' && changes.session) assert.deepEqual(b.inbound,[])
  }
})
test('missing login or exhausted quota blocks the prompt',async () => {
  for (const [p,changes] of [['codex',{login:'apiKey'}],['codex',{quota:{primary:{usedPercent:100}}}],
    ['claude',{auth:{...subscription,authMethod:'api_key'}}],['gemini',{login:'not logged in'}],
    ['gemini',{usage:{}}]]) {
    const b = stub(p,changes)
    await assert.rejects(b.endpoint.turn('hi'))
    assert.deepEqual(b.inbound,[])
  }
})
test('reject overlap and self-addressing',async () => {
  const a = stub('codex'), b = stub('codex')
  await assert.rejects(exchange(a.endpoint,b.endpoint,'hi'))
  const turn = a.endpoint.turn('hi')
  await assert.rejects(a.endpoint.turn('overlap'),/busy/)
  await turn
})
test('relay early reply can beat its enqueue receipt', async () => {
  const {endpoint} = stub('chatgpt',{early:true})
  assert.equal((await endpoint.turn('early')).text,'chatgpt(early)')
})
test('relay rejects other senders, other recipients, unknown parents and duplicate events',async () => {
  const {endpoint,calls} = stub('grok',{onMessage:(m,reply)=>reply(m.text)})
  const incoming = event(original)
  assert.equal(await endpoint.receive(event('no',null,{from:'stranger'})),false)
  assert.equal(await endpoint.receive(event('no',null,{agent:'other'})),false)
  assert.equal(await endpoint.receive(event('no','unknown')),false)
  assert.equal(await endpoint.receive({type:'different',data:incoming.data}),false)
  await assert.rejects(endpoint.receive(event('no',null,{attachments:[{}]})))
  assert.equal(await endpoint.receive(incoming),true)
  assert.equal(await endpoint.receive(incoming),false)
  assert.equal(calls.length,1)
  assert.equal(calls[0].args.to,'peer')
  assert.equal(calls[0].args.text,original)
  assert.equal(calls[0].args.reply_to,incoming.data.messageId)
})
test('submission and delivery are not a reply, timeout never resends',async () => {
  const {endpoint,calls} = stub('chatgpt',{timeoutMs:20,callTool:()=>({message_id:'sent'})})
  const r = await endpoint.send('ping',{key:'stable'})
  assert.equal(r.state,'submitted')
  assert.deepEqual(await endpoint.status(r.id),{delivered:true})
  const turn = endpoint.turn('ping')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(await endpoint.receive(event('wrong','other')),false)
  await assert.rejects(turn,e=>e.id==='sent' && !!e.key)
  assert.equal(calls.length,3)
})
test('real child pipes keep UTF-8 data and stop on invalid or stalled streams',async () => {
  const c = processClient(process.execPath,process.cwd(),3000)
  assert.equal(await c.run(['-e','process.stdin.pipe(process.stdout)'],original),original)
  await assert.rejects(c.dialog(['-e','console.log("invalid")'],io=>io.request('initialize',{})),/Invalid/)
  const blocked = processClient(process.execPath,process.cwd(),60)
  await assert.rejects(blocked.run(['-e','setInterval(()=>{},5000)']),/timeout/)
})

test('local receiver returns exactly one reply with its parent ID', {timeout:3000},async t => {
  const d = stub('gemini')
  const answer = Promise.withResolvers()
  const c = connect({onMessage:answer.resolve,onError:answer.reject},
    {onMessage:receiver(d.endpoint),onError:answer.reject})
  t.after(c.close)
  const id = c.left.send(original)
  const got = await answer.promise
  assert.equal(got.text,'gemini('+original+')')
  assert.equal(got.inReplyTo,id)
  assert.deepEqual(d.inbound,[original])
  await assert.rejects(receiver(d.endpoint)(got,assert.fail),/from a reply/)
})
test('bound relay sender wakes the local client, then receives only its actual answer',async () => {
  const d = stub('claude')
  const proxy = stub('chatgpt',{onMessage:receiver(d.endpoint)})
  const m = event(original)
  assert.ok(await proxy.endpoint.receive(m))
  assert.deepEqual(d.inbound,[original])
  assert.equal(proxy.calls.length,1)
  assert.equal(proxy.calls[0].args.text,'claude('+original+')')
  assert.equal(proxy.calls[0].args.reply_to,m.data.messageId)
  assert.equal(await proxy.endpoint.receive(m),false)
})
test('unexpected relay parents never start an inbound conversation',async () => {
  const p = stub('grok',{onMessage:assert.fail})
  assert.equal(await p.endpoint.receive(event('reply',null,{replyToMessageId:'unknown'})),false)
  assert.equal(await p.endpoint.receive(event('reply','a',{reply_to:'b'})),false)
  assert.equal(await p.endpoint.receive(event('reply',null,{threadId:'unrelated'})),false)
})
