import test from 'node:test'
import assert from 'node:assert/strict'
import {foreground,exchange} from '../adapters/index.mjs'
import {readChat,newReply} from '../adapters/foreground.mjs'

const urls = {grok:'https://grok.com/c/example-001',
  chatgpt:'https://chatgpt.com/c/example-002',claude:'https://claude.ai/chat/example-003'}
const providers = Object.keys(urls)
const code = 'WAKE-ABC'
const editor = {chatgpt:'使用 ChatGPT 工作',grok:'向 Grok 发送消息'}
function row(provider,bot,text,finished=true) {
  if (provider === 'claude') {
    return ['group (文章) 第 n 条消息','text (标题) '+(bot?'Claude 已回复：':'您说：')+text,
      'text (文本) '+text,...(finished?['toolbar (工具栏) 消息操作','button (按钮) 复制']:[])]
  }
  const grok = provider === 'grok'
  const label = grok ? (bot?'Grok':'你') : (bot?'ChatGPT 说：':'你说：')
  return ['heading '+label+', Value: '+(grok?'2, ID: turn':'4'),'text '+label,'text '+text,
    ...(grok?['toolbar '+(bot?'响应操作':'消息操作')]:[]),
    ...(finished?[bot?(grok?'button Description: 复制响应, ID: example':'button 复制'):
      'button (opacity: 0) 复制消息']:[])]
}
function screen(provider,{draft='',token=code,sent=false,done=true,answer=token,url=urls[provider]}={}) {
  const win = provider === 'claude'
  const parts = [win?'document (文档) Test Value: '+url+' ID: RootWebArea':'AXWebArea page',
    ...row(provider,false,'initial'),...row(provider,true,code)]
  if (sent) parts.push(...row(provider,false,token),...row(provider,true,answer,done))
  if (win) {
    parts.push('text field (编辑) (settable, string) 提示词 Value: '+draft+' ID: box')
    if(draft) parts.push('button (按钮) 发送消息')
  } else parts.push('text entry area (settable) Description: '+editor[provider]+', Value: '+draft)
  return {url,tree:parts.map((s,i)=>'\t'+(i+1)+' '+s).join('\n')}
}
function fixture(provider,options={}) {
  const state={url:urls[provider],...options}, actions=[]
  const surface={
    url:async()=>state.url,
    getAXState:async()=>screen(provider,state).tree,
    async typeText(...args){actions.push('type');state.draft=args.at(-1)},
    async click(index){
      const control=readChat(urls[provider],screen(provider,state))
      if (index===control.index) return actions.push('focus')
      assert.equal(index,control.sendIndex)
      this.send()
    },
    async pressKey(index,key) {
      assert.equal(key,'Return')
      assert.equal(index,readChat(urls[provider],screen(provider,state)).index)
      this.send()
    },
    send(){actions.push('send');state.sent=true;state.token=state.draft;state.draft=''}
  }
  return {state,surface,actions,endpoint:foreground({address:urls[provider],surface,timeoutMs:40,
    confirm:options.confirm})}
}
for (const provider of providers) {
  test(provider+' foreground: identical previous reply does not mask a distinct new turn',async()=>{
    const f=fixture(provider)
    const r=await f.endpoint.turn(code)
    assert.deepEqual(r,{provider,session:urls[provider],text:code})
    assert.equal(f.actions.filter(a=>a==='send').length,1)
  })
  test(provider+' foreground: do not type over a draft or into the wrong conversation',async()=>{
    const f=fixture(provider,{draft:'unfinished'})
    await assert.rejects(f.endpoint.turn(code),/draft/)
    f.state.draft=''
    f.state.url+='-different'
    await assert.rejects(f.endpoint.turn(code),/changed/)
    assert.deepEqual(f.actions,[])
  })
  test(provider+' foreground: recheck conversation and draft before submission',async()=>{
    const f=fixture(provider,{confirm:()=>{f.state.draft='conflicting';return true}})
    await assert.rejects(f.endpoint.turn(code),/changed/)
    assert.ok(!f.actions.includes('send'))
    const g=fixture(provider,{confirm:()=>{g.state.url+='-other';return true}})
    await assert.rejects(g.endpoint.turn(code),/changed/)
    assert.ok(!g.actions.includes('send'))
  })
  test(provider+' foreground: a streaming placeholder or stale response cannot be forwarded',async()=>{
    const f=fixture(provider,{done:false})
    await assert.rejects(f.endpoint.turn(code),/timeout/)
    await assert.rejects(f.endpoint.turn(code),/unknown/)
    assert.equal(f.actions.filter(x=>x==='send').length,1)
  })
  test(provider+' foreground: only the matching new user/assistant pair counts',()=>{
    const view=options=>readChat(urls[provider],screen(provider,options))
    const before=view()
    assert.equal(newReply(before,before,code),null)
    assert.throws(()=>newReply(before,view({sent:true,token:'somebody else'}),code),/matching/)
    assert.equal(newReply(before,view({sent:true,answer:'received'}),code),'received')
    assert.throws(()=>newReply(before,{...before,count:9},code),/changed/)
  })
}
test('only known canonical conversation URLs are accepted, Grok rid may change',async()=>{
  for(const address of ['https://chatgpt.com/','http://grok.com/c/abcdefgh',
    'https://claude.ai/new','https://chatgpt.com.example.invalid/c/abcdefgh',
    urls.grok+'#other',urls.claude+'?action=new',urls.chatgpt+'/edit'])
    assert.throws(()=>foreground({address}))
  const f=fixture('grok',{url:urls.grok+'?rid=second'})
  assert.equal((await f.endpoint.turn(code)).session,urls.grok)
})
test('no attachments, partial content, control keys or multi-line prompts',async()=>{
  const f=fixture('chatgpt')
  for (const s of ['a\nb','a\tb',' padded','x'.repeat(513)]) await assert.rejects(f.endpoint.turn(s))
  await assert.rejects(f.endpoint.turn(code,[{}]))
  assert.deepEqual(f.actions,[])
})
test('a suggestion never counts as the new reply',()=>{
  const s=screen('chatgpt',{draft:'suggestion'})
  const v=readChat(urls.chatgpt,{...s,tree:s.tree+'\n\n按 Tab 键接受\n'})
  assert.equal(v.suggestion,true)
  assert.equal(v.last.text,code)
  assert.equal(newReply(v,v,'suggestion'),null)
})
test('round trip uses each real response exactly once and stops',async()=>{
  const a=fixture('claude',{answer:'pong'}),b=fixture('grok',{answer:'ping'})
  const out=await exchange(a.endpoint,b.endpoint,'start')
  assert.equal(a.state.token,'ping')
  assert.equal(out.reply.text,'pong')
  assert.equal(b.state.token,'start')
})

test('an unrelated hint cannot authorize editing a draft',()=>{
  const s=screen('chatgpt',{draft:'private draft'})
  const v=readChat(urls.chatgpt,{...s,tree:'1 text suggestion\n\n按 Tab 键接受\n'+s.tree})
  assert.equal(v.suggestion,false)
})
test('a shifted history with a different preceding message cannot be linked',()=>{
  const url=urls.grok
  const before=readChat(url,screen('grok'))
  const current=readChat(url,screen('grok',{sent:true}))
  assert.throws(()=>newReply(before,{...current,prior:{role:'assistant',text:'other'}},code),/matching/)
})
test('ambiguous controls or a different client editor stop before typing',()=>{
  const s=screen('grok')
  assert.throws(()=>readChat(urls.grok,{...s,tree:s.tree+'\n'+s.tree}),/ambiguous/)
  assert.throws(()=>readChat(urls.chatgpt,{...s,url:urls.chatgpt}),/unavailable/)
})
