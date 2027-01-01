import {check, messageText} from './shared.mjs'

const providers = new Map([
  ['chatgpt.com',['chatgpt','c']],
  ['grok.com',['grok','c']],
  ['claude.ai',['claude','chat']]
])

// Exact conversation addresses only. Grok's rid changes with each response.
function binding(value) {
  let url
  try { url = new URL(value) } catch { throw Error('Invalid chat address') }
  const [provider,prefix] = providers.get(url.host) ?? []
  const [,name,id] = url.pathname.split('/')
  check(provider && url.protocol === 'https:' && !url.username && !url.password &&
    name === prefix && /^[a-z0-9-]{8,96}$/i.test(id ?? '') &&
    url.pathname === '/'+name+'/'+id && !url.hash &&
    (!url.search || (provider === 'grok' && /^\?rid=[a-z0-9-]+$/i.test(url.search))),
    'Bind an existing conversation on a supported site')
  return {provider,session:url.origin+url.pathname}
}

// Limit the foreground adapter to short plain-text wake messages. The host
// supplies visible accessibility text, never cookies or private service APIs.
function signal(text,files) {
  messageText(text,files)
  check(text.length <= 512 && text.trim() === text && !/[\x00-\x1f\x7f\u2028\u2029]/.test(text),
    'Foreground messages must be one short line')
  return text
}
function one(list,reason) {
  check(list.length === 1,reason)
  return list[0]
}
function rows(tree) {
  return tree.split(/\r?\n/).flatMap(line=>{
    const m = line.match(/^\s*(\d+) (.+)$/)
    return m ? [{index:Number(m[1]),label:m[2]}] : []
  })
}
function web(provider,lines) {
  const grok = provider === 'grok'
  const user = grok ? /^heading 你, Value: 2\b/ : /^heading 你说：, Value: 4\b/
  const bot = grok ? /^heading Grok, Value: 2\b/ : /^heading ChatGPT 说：, Value: 4\b/
  const marks = lines.flatMap(({label},i) =>
    user.test(label) ? [{i,role:'user'}] : bot.test(label) ? [{i,role:'assistant'}] : [])
  return marks.map(({i,role},k)=>{
    const after = lines.slice(i+1,marks[k+1]?.i)
    const end = grok ? /^toolbar (?:响应操作|消息操作)$/ : /^button\b/
    const cut = after.findIndex(x=>end.test(x.label))
    const done = role === 'user' ? /复制消息/ : grok ? /复制响应/ : /^button (?:\(.*?\) )?复制$/
    const body = after.slice(0,cut < 0 ? undefined : cut).map(x=>x.label)
    const author = role === 'user' ? (grok?'你':'你说：') : (grok?'Grok':'ChatGPT 说：')
    const plain = body.length === 2 && body[0] === 'text '+author && body[1].startsWith('text ')
    return {role,text:plain ? body[1].slice(5) : null,
      done:cut >= 0 && after.slice(cut).some(x=>done.test(x.label))}
  })
}
function desktop(lines) {
  const marks = lines.flatMap(({label},i)=>/^group \(文章\) /.test(label) ? [i] : [])
  return marks.map((i,k)=>{
    const after = lines.slice(i+1,marks[k+1])
    const cut = after.findIndex(x=>/^toolbar \(工具栏\) 消息操作/.test(x.label))
    const heading = after[0]?.label.match(/^text \(标题\) (您说|Claude 已回复)：(.*)$/)
    const body = after.slice(1,cut < 0 ? undefined : cut)
      .filter(x=>x.label.startsWith('text (文本) '))
    const plain = heading && body.length === 1 && body[0].label === 'text (文本) '+heading[2]
    return {role:heading ? heading[1] === '您说' ? 'user' : 'assistant' : 'pending',
      text:plain ? heading[2] : null,
      done:cut >= 0 && after.slice(cut).some(x=>x.label === 'button (按钮) 复制')}
  })
}

// Each capture is local. Keep only the last pair when returning a view.
export function readChat(address,{url,tree}) {
  const {provider,session} = binding(address)
  check(typeof tree === 'string','Missing chat view')
  const lines = rows(tree)
  const win = provider === 'claude'
  const actual = win ? one(lines.flatMap(x=>{
    const m = x.label.match(/^document \(文档\) .* Value: (https:\/\/claude\.ai\/chat\/\S+) ID: RootWebArea$/)
    return m ? [m[1]] : []
  }),'Claude conversation unavailable') : url
  check(binding(actual).session === session,'Conversation changed')
  const pattern = win ? /^text field \(编辑\).*? Value: (.*) ID: box$/ :
    provider === 'grok' ? /^text entry area \(settable\) Description: 向 Grok 发送消息, Value: (.*)$/ :
    /^text entry area \(settable\) Description: (?:使用 ChatGPT 工作|询问 ChatGPT), Value: (.*)$/
  const field = one(lines.flatMap(({index,label})=>{
    const m = label.match(pattern)
    return m ? [{index,draft:m[1]}] : []
  }),'Chat editor unavailable or ambiguous')
  const messages = win ? desktop(lines) : web(provider,lines)
  const sender = lines.filter(x=>x.label === 'button (按钮) 发送消息')
  const editorLine = lines.find(x=>x.index === field.index).label
  const suggestion = provider === 'chatgpt' && !!field.draft &&
    tree.replaceAll('\r\n','\n').includes(field.index+' '+editorLine+'\n\n按 Tab 键接受\n') &&
    !lines.some(x=>/^button .*发送(?:提示|消息|问题)/.test(x.label))
  return {session,provider,...field,suggestion,sendIndex:sender.length === 1 ? sender[0].index : null,
    count:messages.length,prior:messages.at(-3),previous:messages.at(-2),last:messages.at(-1)}
}

export function newReply(before,after,text) {
  check(before.session === after.session,'Conversation changed')
  const added = after.count-before.count
  check(added >= 0 && added <= 2,'Chat changed during delivery')
  if (added < 2 || !after.last?.done) return null
  check(after.prior?.role === 'assistant' && after.prior.text === before.last?.text &&
    after.previous?.role === 'user' && after.previous.text === text &&
    after.last.role === 'assistant','No matching turn')
  return signal(after.last.text)
}

// surface is the caller's existing authorized browser tab or desktop window.
// The caller owns the surface and account. No login, tab search, or daemon.
export function foreground({address,surface,timeoutMs=90000,confirm}) {
  const {provider,session} = binding(address)
  const win = provider === 'claude'
  check(surface && typeof surface.getAXState === 'function' &&
    typeof surface.typeText === 'function' && (win ? typeof surface.click === 'function' :
      typeof surface.url === 'function' && typeof surface.pressKey === 'function'),'Missing bound surface')
  check(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 300000,'Invalid timeout')
  let busy = false, uncertain = false
  async function view() {
    if (!win) check(binding(await surface.url()).session === session,'Conversation changed')
    const tree = await surface.getAXState({emit:false,disableDiffing:true})
    return readChat(session,{url:win ? undefined : await surface.url(),tree})
  }
  async function turn(text,files) {
    signal(text,files)
    check(!busy && !uncertain,'Busy or previous outcome unknown')
    busy = true
    try {
      const before = await view()
      check(before.count >= 2 && before.last?.role === 'assistant' && before.last.done &&
        before.previous?.role === 'user','Wait for a completed exchange')
      // Never clear a draft or accept an inline suggestion.
      check(!before.draft || before.suggestion,'Existing draft')
      if (win) {
        await surface.click(before.index)
        const focused = await view()
        check(focused.count === before.count && !focused.draft,'Chat editor changed')
        await surface.typeText(text)
      } else await surface.typeText(before.index,text)
      const verify = async () => {
        const current = await view()
        check(current.draft === text && current.count === before.count &&
          current.last?.text === before.last.text && current.last.done,'Draft or conversation changed')
        return current
      }
      let ready = await verify()
      if (confirm) {
        check(await confirm({provider,session,text}) === true,'Send cancelled')
        ready = await verify()
      }
      if (win) check(ready.sendIndex !== null,'Missing unique send button')
      uncertain = true
      if (win) await surface.click(ready.sendIndex)
      else await surface.pressKey(ready.index,'Return')
      const deadline = performance.now()+timeoutMs
      do {
        const current = await view()
        if (performance.now() >= deadline) break
        const result = newReply(before,current,text)
        if (result !== null) {
          uncertain = false
          return {provider,session,text:result}
        }
        const remaining = deadline-performance.now()
        if (remaining <= 0) break
        await new Promise(resolve=>setTimeout(resolve,Math.min(500,remaining)))
      } while (performance.now() < deadline)
      throw Error('Reply timeout, delivery unknown')
    } finally { busy = false }
  }
  return {provider,session,turn}
}
