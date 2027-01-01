import {MessageChannel} from 'node:worker_threads'
import {openWake} from './messages.mjs'
export {openWake as default, openWake}

// Two clients in one host. A reply is an explicit event, never inferred
// from the result of a send call (which may only be a dispatch receipt).
export function connect(left, right) {
  const {port1,port2} = new MessageChannel()
  let a, b
  function close() {
    a?.close()
    b?.close()
    port1.close()
    port2.close()
  }
  try {
    a = openWake(port1,left)
    b = openWake(port2,right)
    return {left:a,right:b,close}
  } catch (error) {
    close()
    throw error
  }
}
