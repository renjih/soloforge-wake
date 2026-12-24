import {millis} from '../shared/time.mjs'
import {assert} from '../runs/state.mjs'

export async function reconcile(ledger,ref,read,limits,recordOnly){
  const due=ledger.inspect(ref,limits)
  if(due.decision!=='READ_ONLY')return due
  let evidence
  try{evidence=await read({project:ref.project,run:ref.run,round:due.round})}
  catch(err){
    if(err?.status===401||err?.status===403)evidence={authorized:false}
    else if([408,429,500,502,503,504].includes(err?.status)||err?.name==='TimeoutError')
      return ledger._write(ref,(s,now)=>{
        if(s.mode!=='ACTIVE')return {decision:'HOLD'}
        if(s.round!==due.round||s.phase!==due.phase||s.changed!==due.changed||s.retryAt!==due.due)
          return {decision:'SUPERSEDED'}
        if(Number.isSafeInteger(err?.retryAfterMs)&&err.retryAfterMs>0)
          s.retryAt=Math.max(s.retryAt,Math.min(now+err.retryAfterMs,millis(s.until)))
        return {decision:'RETRY_READ',due:Math.min(s.retryAt,millis(s.until))}
      })
    else throw Error('Unable to verify Relay history')
  }
  assert(evidence&&typeof evidence==='object')
  return ledger._observe(ref,{...evidence,source:'RECOVERY'},null,due,recordOnly)
}

export function inspect(s,now,{graceMs=120000,workMs=1800000}={}){
  if(s.mode!=='ACTIVE')return {decision:'HOLD'}
  assert([graceMs,workMs].every(x=>Number.isSafeInteger(x)&&x>=1000))
  const delay=s.phase==='RUNNING'?workMs:graceMs
  const due=Math.max(s.changed+delay,s.retryAt||0)
  if(now<due)return {decision:'WAIT',due:Math.min(due,millis(s.until))}
  if(s.checks>=3){s.mode='REVIEW';return {decision:'ESCALATE'}}
  s.retryAt=now+graceMs*2**s.checks++
  return {decision:'READ_ONLY',due:s.retryAt}
}

export function nextCheck(s,now,{graceMs=120000,workMs=1800000}={}){
  assert([graceMs,workMs].every(x=>Number.isSafeInteger(x)&&x>=1000))
  if(s.mode!=='ACTIVE'||now>=millis(s.until))return null
  return Math.min(millis(s.until),Math.max(s.changed+(s.phase==='RUNNING'?workMs:graceMs),s.retryAt||0))
}
