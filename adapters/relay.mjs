import {randomUUID} from 'node:crypto'
import {check,messageText} from './shared.mjs'

function identifier(s) {
  check(typeof s === 'string' && /^\S{1,256}$/.test(s),'Missing or invalid relay identifier')
  return s
}

// callTool(name, args) uses an already authenticated, identity-bound MCP host.
// receive() is supplied ONLY by that host, never by the message body.
// No registration, subscriptions, inbox scans, automatic resend or polling.
function relay(provider,{self,peer,callTool,onMessage,timeoutMs=90000}) {
  identifier(self)
  identifier(peer)
  check(peer !== self && typeof callTool === 'function','Bind both relay endpoints')
  check(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2147483647,'Invalid timeout')
  const seen = new Set()
  let current, closed = false

  async function invoke(method,args) {
    const raw = await callTool(method,args)
    check(raw && !raw.isError,'Relay command failed')
    return raw.structuredContent ?? raw
  }
  async function send(text,{key,replyTo,files}={}) {
    check(!closed,'Relay closed')
    messageText(text,files)
    const receipt = await invoke('send_relay_message',{to:peer,text,
      idempotency_key:identifier(key),...(replyTo !== undefined && {reply_to:identifier(replyTo)})})
    check((receipt.to == null || receipt.to === peer || receipt.to_address === peer) &&
      (receipt.from == null || receipt.from === self || receipt.from_address === self),
      'Unexpected relay receipt')
    check(receipt.reply_to == null || receipt.reply_to === replyTo,'Unexpected reply target')
    return {id:identifier(receipt.message_id),state:'submitted'}
  }
  function status(id) {
    return invoke('get_relay_message_status',{message_id:identifier(id)})
  }
  function answer(task,m) {
    if (!task || task !== current || task.id !== m.inReplyTo) return false
    task.resolve({provider,session:peer,...m})
    return true
  }
  async function receive(event) {
    const d = event?.data
    if (closed || event?.type !== 'relay.message' || d?.from !== peer || d.agent !== self ||
        d.channel || d.channelId || d.channel_id) return false
    const id = identifier(d.messageId)
    if (seen.has(id)) return false
    const parents = new Set([d.replyTo,d.reply_to,d.replyToMessageId].filter(v => v != null))
    if (parents.size > 1) return false
    const parent = [...parents][0] ?? null
    const m = {id,text:messageText(d.text,d.files),inReplyTo:parent}
    if (d.attachments != null) messageText(d.text,d.attachments)
    if (parent !== null) {
      if (!current) return false
      // A peer can reply before send_relay_message returns its receipt.
      if (!current.id) {
        if (current.early.size >= 32 || current.early.has(parent)) return false
        current.early.set(identifier(parent),m)
      } else if (!answer(current,m)) return false
    } else if (!onMessage || d.threadId != null || d.thread_id != null) return false
    seen.add(id)
    if (seen.size > 1024) seen.delete(seen.values().next().value)
    if (parent === null) {
      const accepted = await onMessage(m,(text,files) => send(text,{files,replyTo:id,key:'wake-reply-'+id}))
      if (accepted === false) return false
    }
    return true
  }
  function close() {
    closed = true
    current?.reject(Error('Relay closed'))
  }
  async function turn(text,files) {
    check(!closed,'Relay closed')
    messageText(text,files)
    check(!current,'Session is busy')
    const task = current = {...Promise.withResolvers(),early:new Map()}
    const key = randomUUID()
    const timer = setTimeout(() => task.reject(Error('Relay reply timeout, delivery unknown')),timeoutMs)
    send(text,{key}).then(({id}) => {
      if (task !== current) return
      task.id = id
      if (task.early.has(id)) answer(task,task.early.get(id))
    }).catch(task.reject)
    try { return await task.promise }
    catch (error) {
      throw Object.assign(Error('No confirmed relay reply',{cause:error}),{key,id:task.id})
    } finally {
      current = undefined
      clearTimeout(timer)
    }
  }
  return {provider,session:peer,send,status,receive,turn,close}
}

export const chatgpt = options => relay('chatgpt',options)
export const grok = options => relay('grok',options)
export const claudeRelay = options => relay('claude',options)
