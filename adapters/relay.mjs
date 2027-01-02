import {check,messageText} from './shared.mjs'
import {direct} from './direct.mjs'

// Agent Relay-specific names and envelopes stop at this boundary.
function decode(event,self,peer) {
  const d = event?.data
  if (event?.type !== 'relay.message' || d?.from !== peer || d.agent !== self ||
      d.channel || d.channelId || d.channel_id) return null
  const parents = new Set([d.replyTo,d.reply_to,d.replyToMessageId,d.inReplyTo].filter(v => v != null))
  if (parents.size > 1) return null
  const inReplyTo = [...parents][0] ?? null
  if (inReplyTo === null && (d.threadId != null || d.thread_id != null)) return null
  if (d.attachments != null) messageText(d.text,d.attachments)
  return {from:peer,to:self,id:d.messageId,text:messageText(d.text,d.files),inReplyTo}
}

export function relayTransport({self,peer,callTool,subscribe}) {
  check(typeof callTool === 'function','Bind a relay host')
  async function invoke(method,args) {
    const raw = await callTool(method,args)
    check(raw && !raw.isError,'Relay command failed')
    return raw.structuredContent ?? raw
  }
  return {
    async send({from,to,key,text,inReplyTo}) {
      check(from === self && to === peer,'Unexpected relay route')
      const receipt = await invoke('send_relay_message',{to,text,idempotency_key:key,
        ...(inReplyTo !== null && {reply_to:inReplyTo})})
      check((receipt.to == null || receipt.to === peer || receipt.to_address === peer) &&
        (receipt.from == null || receipt.from === self || receipt.from_address === self),
        'Unexpected relay receipt')
      check(receipt.reply_to == null || receipt.reply_to === inReplyTo,'Unexpected reply target')
      return {id:receipt.message_id,from,to,inReplyTo}
    },
    status(id) {
      check(typeof id === 'string' && /^\S{1,256}$/.test(id),'Missing or invalid relay identifier')
      return invoke('get_relay_message_status',{message_id:id})
    },
    subscribe(receive) {
      return subscribe(async event=>{
        let message
        try {message=decode(event,self,peer)} catch {return false}
        return message ? receive(message) : false
      })
    }
  }
}

// Keep the original manual event and status APIs for existing hosts.
function relay(provider,options) {
  const {self,peer,onMessage,timeoutMs}=options
  const {send,status}=relayTransport(options)
  const link=direct({provider,self,peer,onMessage,timeoutMs,send})
  return {...link,status,async receive(event){
    const message=decode(event,self,peer)
    return message ? link.receive(message) : false
  }}
}

export const chatgpt = options => relay('chatgpt',options)
export const grok = options => relay('grok',options)
export const claudeRelay = options => relay('claude',options)
