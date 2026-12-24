import {verifiedReads} from '../recovery/verified-reads.mjs'

// Each invocation has its own read budget. The adapter receives no write ports.
// The authenticated client supplies the exact history and roster. Only its
// integration layer can add a verified second roster and a scoped mail snapshot.
export function createInspector({agents,until,read,active,normalize,signal,now,wait,requestMs}){
  if(typeof normalize!=='function'||typeof active!=='function'||typeof read!=='function')
    throw Error('Missing read adapter')
  return async request=>{
    const scope=Object.freeze({...request})
    const gate=verifiedReads({agents,role:'chatgpt',until,read,active:()=>active(scope),signal,now,wait,requestMs})
    let history,roster
    try{
      ;[history,roster]=await Promise.all([
        gate.lookup('read_relay_conversation'),gate.lookup('list_relay_agents')
      ])
    }finally{gate.close()}
    if(signal?.aborted||active(scope)!==true)throw Error('Read cancelled')
    return normalize({request:scope,history,roster})
  }
}
