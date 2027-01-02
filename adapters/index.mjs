import {messageText,check} from './shared.mjs'
export {foreground} from './foreground.mjs'
export {local} from './local.mjs'
export {background} from './background.mjs'
export {direct,duplexTransport,portTransport,socketTransport} from './direct.mjs'
export {chatgpt,grok,claudeRelay,relayTransport} from './relay.mjs'

// One requested turn and one actual response back. Never keep an AI loop running.
export async function exchange(from,to,text,files) {
  check(from && to && from !== to && typeof from.turn === 'function' &&
    typeof to.turn === 'function','Specify two endpoints')
  check(!from.session || from.provider !== to.provider || from.session !== to.session,
    'Cannot address the same session twice')
  const outward = await to.turn(messageText(text,files))
  const reply = await from.turn(messageText(outward.text,outward.files))
  return {outward,reply}
}

// For connect()/openWake() or an inbound relay event. Never pass a reply
// back into the same responder or treat an enqueue receipt as an answer.
export function receiver(endpoint) {
  check(typeof endpoint?.turn === 'function','Expected a text endpoint')
  return async (message,reply) => {
    check(message.inReplyTo == null,'Cannot start a new turn from a reply')
    const result = await endpoint.turn(messageText(message.text,message.files))
    return reply(messageText(result.text,result.files))
  }
}
