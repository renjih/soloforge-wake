import {createHash,randomUUID} from 'node:crypto'
import {check,messageText} from './shared.mjs'

function identifier(s) {
  check(typeof s === 'string' && /^\S{1,256}$/.test(s),'Missing or invalid identifier')
  return s
}

// Only trusted transports supply these fields. A missing parent is ambiguous
// and must never be treated as a new request. Requests carry explicit null.
function envelope(m,from,to,fields) {
  return m && m.from === from && m.to === to &&
    Object.keys(m).length === fields.length && fields.every(k=>Object.hasOwn(m,k))
}
const messageFields = ['from','to','id','text','inReplyTo']
const receiptFields = ['from','to','id','inReplyTo']

// Low-level link with manual receive(). Hosts own authentication and lifetime.
export function direct({self,peer,send:submit,provider='direct',onMessage,timeoutMs=90000}) {
  identifier(self)
  identifier(peer)
  identifier(provider)
  check(peer !== self && typeof submit === 'function','Bind two different endpoints')
  check(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2147483647,'Invalid timeout')
  const seen = new Set()
  let current, closed = false

  async function send(text,{key,replyTo,files}={}) {
    check(!closed,'Link closed')
    messageText(text,files)
    const inReplyTo = replyTo === undefined ? null : identifier(replyTo)
    const receipt = await submit({from:self,to:peer,key:identifier(key),text,inReplyTo})
    check(envelope(receipt,self,peer,receiptFields) && receipt.inReplyTo === inReplyTo,
      'Unexpected transport receipt')
    return {id:identifier(receipt.id),state:'submitted'}
  }
  function answer(task,m) {
    if (!task || task !== current || task.id !== m.inReplyTo || task.answered) return false
    task.answered = true
    task.resolve({provider,session:peer,...m})
    return true
  }
  async function receive(event) {
    if (closed || !envelope(event,peer,self,messageFields)) return false
    const id = identifier(event.id)
    if (seen.has(id)) return false
    const parent = event.inReplyTo === null ? null : identifier(event.inReplyTo)
    const m = {id,text:messageText(event.text),inReplyTo:parent}
    if (parent !== null) {
      if (!current || parent === id) return false
      // Some transports deliver a reply before returning the submission receipt.
      if (!current.id) {
        if (current.early.size >= 32 || current.early.has(parent)) return false
        current.early.set(parent,m)
      } else if (!answer(current,m)) return false
    } else if (!onMessage) return false
    seen.add(id)
    if (seen.size > 1024) seen.delete(seen.values().next().value)
    if (parent === null) {
      const key = 'wake-reply-'+(id.length <= 245 ? id : createHash('sha256').update(id).digest('hex'))
      const accepted = await onMessage(m,(text,files) => send(text,{files,replyTo:id,key}))
      if (accepted === false) return false
    }
    return true
  }
  function close() {
    closed = true
    current?.reject(Error('Link closed'))
  }
  async function turn(text,files) {
    check(!closed,'Link closed')
    messageText(text,files)
    check(!current,'Session is busy')
    const task = current = {...Promise.withResolvers(),early:new Map()}
    const key = randomUUID()
    const timer = setTimeout(() => task.reject(Error('Reply timeout, delivery unknown')),timeoutMs)
    send(text,{key}).then(({id}) => {
      if (task !== current) return
      task.id = id
      if (task.early.has(id)) answer(task,task.early.get(id))
    }).catch(task.reject)
    try { return await task.promise }
    catch (error) {
      throw Object.assign(Error('No confirmed reply',{cause:error}),{key,id:task.id})
    } finally {
      current = undefined
      clearTimeout(timer)
    }
  }
  return {provider,session:peer,send,receive,turn,close}
}

// A private duplex carries the same envelope in both directions. The sender
// chooses the ID. Returning from post() only confirms local submission.
export function duplexTransport({post,subscribe}) {
  check(typeof post === 'function' && typeof subscribe === 'function','Bind a private duplex')
  return {
    subscribe,
    async send({from,to,key:id,text,inReplyTo}) {
      const receipt = {from,to,id,inReplyTo}
      await post({...receipt,text})
      return receipt
    }
  }
}

export function portTransport(port) {
  return duplexTransport({
    post:message=>port.postMessage(message),
    subscribe(receive,stop) {
      port.on('message',receive)
      if (stop) port.on('close',stop)
      return ()=>{
        port.off('message',receive)
        if (stop) port.off('close',stop)
      }
    }
  })
}

// The host supplies an open, authenticated one-to-one WebSocket.
// This adapter never dials, reconnects, authenticates or closes the socket.
export function socketTransport(socket) {
  const limit = 32768
  const open = ()=>check(socket?.readyState === 1,'Expected an open private WebSocket')
  open()
  return duplexTransport({
    post(message) {
      open()
      const data = JSON.stringify(message)
      check(Buffer.byteLength(data) <= limit,'Message exceeds socket limit')
      socket.send(data)
    },
    subscribe(receive,stop) {
      open()
      function read({data}) {
        if (typeof data !== 'string' || Buffer.byteLength(data) > limit) return
        let message
        try {message=JSON.parse(data)} catch {return}
        void receive(message)
      }
      socket.addEventListener('message',read)
      if (stop) socket.addEventListener('close',stop)
      return ()=>{
        socket.removeEventListener('message',read)
        if (stop) socket.removeEventListener('close',stop)
      }
    }
  })
}
