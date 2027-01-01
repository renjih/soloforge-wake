import {packet,verifyPacket,requireThat as check} from './files.mjs'
import {key} from './key.mjs'
import {mailbox} from './storage/mailbox.mjs'

const protocol = 'wake/1'
const validId = id => typeof id === 'string' && /^[0-9A-F]{20}$/.test(id)

function unpack(wire) {
  const frame = JSON.parse(wire)
  check(frame?.protocol === protocol, 'Unrecognized message')
  if (frame.kind === 'received') {
    check(validId(frame.id), 'Missing receipt ID')
    return frame
  }
  check(frame.kind === 'message', 'Unknown message type')
  const {id,text,inReplyTo} = frame.header
  check(validId(id) && typeof text === 'string' &&
    (inReplyTo === null || validId(inReplyTo)), 'Incomplete message')
  return verifyPacket(frame)
}

function content(frame) {
  const {id,text,inReplyTo} = frame.header
  return {id,inReplyTo,text,files:frame.files}
}

// Use an already connected, trusted, one-to-one MessagePort. No implicit connection,
// background polling, model invocation, automatic retry or message rewriting.
export function openWake(port, {
  onMessage, onReply = onMessage, onDelivered, onError,
  path = ':memory:'
} = {}) {
  check(typeof onMessage === 'function' && typeof onReply === 'function',
    'A message receiver is required')
  const mail = mailbox(path)
  const busy = new Set()
  let closed = false

  async function report(error, id) {
    // Parser and connector errors can contain private message fragments.
    if (onError) {
      try { await onError(error, id); return } catch {}
    }
    console.error('Wake delivery error', id ?? '')
  }
  function post(wire, id) {
    try {
      const sent = port.postMessage(wire)
      if (sent?.then) Promise.resolve(sent).catch(error => report(error,id))
    } catch (error) {
      // A failed write can have an unknown outcome. Keep the same ID for recovery.
      report(error,id)
    }
  }
  function send(text, files = [], inReplyTo = null) {
    check(typeof text === 'string','Expected the original text')
    if (inReplyTo !== null)
      check(mail.meta(inReplyTo)?.direction === 'in','Unknown original message')
    const id = key()
    const frame = {protocol, kind:'message', ...packet({id,inReplyTo,text},files)}
    const wire = JSON.stringify(frame)
    check(mail.put('out',frame,wire),'Duplicate outgoing ID')
    post(wire,id)
    return id
  }
  function reply(id,text,files) {
    check(validId(id),'Missing original ID')
    return send(text,files,id)
  }
  async function show(frame) {
    const {id,inReplyTo} = frame.header
    if (busy.has(id)) return
    busy.add(id)
    try {
      const handler = inReplyTo === null ? onMessage : onReply
      // Invoke immediately in the inbound event, without waiting for a timer,
      // a different message, or even the receipt for the parent.
      const handled = handler(content(frame), (text,files) => reply(id,text,files))
      if (handled?.then) await handled
      if (!closed) mail.finish(id)
    } catch (error) {
      report(error,id)
    } finally {
      busy.delete(id)
    }
  }
  function receive(wire) {
    if (closed) return
    let id
    try {
      const frame = unpack(wire)
      if (frame.kind === 'received') {
        id = frame.id
        const sent = mail.meta(id)
        check(sent?.direction === 'out' && sent.digest === frame.digest, 'Unmatched receipt')
        if (mail.finish(id) && onDelivered)
          Promise.resolve(onDelivered(id)).catch(error => report(error,id))
        return
      }
      id = frame.header.id
      const parent = frame.header.inReplyTo
      if (parent !== null)
        check(mail.meta(parent)?.direction === 'out', 'Reply for an unknown message')
      const first = mail.put('in',frame,wire)
      // An ack only means the exact message reached the other mailbox.
      // Repeated packets repair a lost ack without invoking the receiver twice.
      post(JSON.stringify({protocol,kind:'received',id,digest:frame.digest}), id)
      if (first) void show(frame)
    } catch (error) {
      report(error,id)
    }
  }
  function status(id) {
    const row = mail.meta(id)
    if (!row) return null
    return {id,inReplyTo:row.parent,direction:row.direction,
      ...(row.direction==='out' ? {delivered:!!row.done} : {handled:!!row.done}),
      replies:mail.replies(id)}
  }
  function read(id) {
    const row = mail.entry(id)
    return row ? content(unpack(row.wire)) : null
  }
  function retry(id) {
    const row = mail.entry(id)
    if (row?.direction !== 'out' || row.done) return false
    post(row.wire,id)
    return true
  }
  function redeliver(id) {
    const row = mail.entry(id)
    if (row?.direction !== 'in' || row.done || busy.has(id)) return false
    void show(unpack(row.wire))
    return true
  }
  function failed(error) { void report(error) }
  function close() {
    if (closed) return
    closed = true
    port.off('message',receive)
    port.off('messageerror',failed)
    mail.close()
  }
  try {
    port.on('messageerror',failed)
    port.on('message',receive)
  } catch (error) {
    port.off?.('messageerror',failed)
    mail.close()
    throw error
  }
  return {
    send:(text,files) => send(text,files), reply, status, read,
    pending:() => mail.pending('out'), unread:() => mail.pending('in'),
    retry, redeliver, close
  }
}
