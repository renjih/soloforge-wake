// Adapter for authenticated, read-only Relay calls. Never parse a message body as a diagnostic.
// One instance per trigger, discarded at the start of any write. No background service.
import {setTimeout as delay} from 'node:timers/promises'
import {retryableAuth} from './auth.mjs'
import {millis} from '../shared/time.mjs'
import {agentNames} from '../identity/pair.mjs'

export function verifiedReads({agents,role='gemini',until,read,active,now=Date.now,wait=delay,signal,requestMs=30000}){
  if(!['gemini','chatgpt'].includes(role))throw Error('Unknown receiver')
  const peer=agentNames(agents)[role==='gemini'?'chatgpt':'gemini'],deadline=millis(until)
  if(!agents||typeof active!=='function'||typeof read!=='function')throw Error('Missing read scope')
  if(!Number.isSafeInteger(requestMs)||requestMs<1||requestMs>120000)throw Error('Invalid read budget')
  const lifetime=new AbortController()
  const stopped=signal?AbortSignal.any([signal,lifetime.signal]):lifetime.signal
  let closed=false,used=false
  function close(){closed=true;lifetime.abort()}
  // A transport can ignore AbortSignal. Reject the waiter as well as signalling
  // cancellation. A deadline is a hard stop and never evidence of a 503.
  async function bounded(start,cap){
    guard()
    const timeout=new AbortController()
    const child=AbortSignal.any([stopped,timeout.signal])
    const ms=Math.min(cap,deadline-now())
    if(!Number.isFinite(ms)||ms<=0){close();throw Error('Read expired')}
    const timer=setTimeout(()=>timeout.abort(),ms)
    let abort
    try{
      const cancelled=new Promise((_,reject)=>{
        abort=()=>reject(Error('Read interrupted'))
        child.addEventListener('abort',abort,{once:true})
      })
      return await Promise.race([cancelled,start(child)])
    }finally{
      clearTimeout(timer)
      child.removeEventListener('abort',abort)
    }
  }
  const pending=new Map()
  function guard(){
    if(closed||stopped.aborted||active()!==true||!(now()<deadline)){
      close()
      throw Error('Read cancelled')
    }
  }
  async function execute(tool){
    guard()
    let args
    if(tool==='list_relay_agents')args={status:'all',include_stale:true}
    else if(tool==='read_relay_conversation')args={agent:peer,limit:30}
    else {close();throw Error('Read only')}
    Object.freeze(args)
    try{
      for(;;){
        guard()
        try{
          const result=await bounded(child=>read(tool,args,child),requestMs)
          guard()
          // Direct provider adapter errors only. Never parse message text or a shared log.
          if(result?.isError===true||result?.tool_status==='error'){
            if(result.tool_name===tool&&result.diagnostic&&typeof result.diagnostic==='object')
              throw result.diagnostic
            throw Error('Missing provider diagnostic')
          }
          if(!result||typeof result!=='object'||result.error)
            throw Error('Unverified response')
          return result
        }catch(e){
          const start=now()
          guard()
          if(used||!retryableAuth(e)||
             !Number.isSafeInteger(start)||start+1000>=deadline)throw Error('Hold read')
          used=true
          // A real timer can fire just before its wall-clock boundary. Do not
          // shorten the provider interval even on a coarse timer.
          await bounded(child=>wait(wait===delay?1010:1000,undefined,{signal:child}),5000)
          if(now()<start+1000)throw Error('Too early')
        }
      }
    }catch{
      close()
      throw Error('Stop and verify Relay read')
    }
  }
  // Deduplicate overlapping requests only. Never reuse old history on a later call.
  async function lookup(tool){
    guard()
    if(pending.has(tool))return pending.get(tool)
    const current=execute(tool)
    pending.set(tool,current)
    try{return await current}finally{pending.delete(tool)}
  }
  return {lookup,close}
}
