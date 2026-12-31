import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'

export const runnable=s=>s?.mode==='ACTIVE' || !!s?.recheckDue

// Read the same durable status after every exit, including a clean exit.
// Only an accepted round resets crash backoff. Notifications and new
// process IDs do not prove progress.
export async function supervise({entry,args,deadline,onRestart=()=>{},signal,stdio='inherit',backoff=1000,
  readState}) {
  let failures=0,accepted=0
  while (!signal?.aborted && Date.now()<deadline) {
    const result=await new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[entry,...args],{shell:false,windowsHide:true,stdio})
      const stop=()=>child.kill()
      const timer=setTimeout(stop,Math.max(1,deadline-Date.now()))
      signal?.addEventListener('abort',stop,{once:true})
      child.once('error',e=>{
        clearTimeout(timer)
        signal?.removeEventListener('abort',stop)
        reject(e)
      })
      child.once('exit',(code,reason)=>{
        clearTimeout(timer)
        signal?.removeEventListener('abort',stop)
        resolve({code,reason})
      })
    })
    if (signal?.aborted) return result
    if (Date.now()>=deadline) break
    if (readState) {
      const state=await readState()
      if (!runnable(state)) return result
      if (state.counts.accepted>accepted) {
        accepted=state.counts.accepted
        failures=0
      }
    } else if (result.code===0) return result
    const delay=Math.min(60000,backoff*2**Math.min(failures++,8))
    onRestart({...result,delay})
    const remaining=deadline-Date.now()
    if (remaining>0) await wait(Math.min(delay,remaining),undefined,{signal})
  }
  return {code:null,reason:signal?.aborted?'stopped':'deadline'}
}
