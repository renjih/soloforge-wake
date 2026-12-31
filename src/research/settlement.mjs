import {requireThat as check} from './files.mjs'
import {verifyTiming} from './verify-timing.mjs'

// Neither a parseable document nor a damaged footer proves that editing
// stopped. The quiet interval only admits a candidate for a second read.
// Release to another worker also requires a fresh check of the exact bytes.
export const quietMs=defect=>defect?75000:30000
// Older grants encoded file delivery implicitly in one route name.
export const fileOffer=(h,route)=>h.protocol===2?h.actor==='peer':h.autoRepair&&route==='gemini-email'
export const sameFile=(a,b)=>!!a&&!!b&&a.id===b.id&&a.version===b.version&&a.sha256===b.sha256
export const samePreview=(a,b)=>!a&&!b||sameFile(a,b)&&a.at===b.at&&
  a.defect===b.defect&&Boolean(a.editing)===Boolean(b.editing)&&
  a.due===b.due&&a.readStartedAt===b.readStartedAt&&a.readCompletedAt===b.readCompletedAt
const marked=s=>s.protocol===2&&s.settlementVersion===1
export const candidateDue=(s,j=s.current)=>{
  const p=j?.offers.at(-1)?.staged
  if(!marked(s)||!p?.preview||p.capture)return null
  return Math.min(j.newWork?s.cutoff:s.deadline,p.preview.due)
}
const validWindow=(start,end,lo,hi)=>
  Number.isSafeInteger(lo)&&Number.isSafeInteger(hi)&&
  Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=lo&&end>=start&&end<=hi
const validPriorPreview=(prior,attempted,start)=>
  validWindow(prior.readStartedAt,prior.readCompletedAt,attempted,prior.at)&&
  start>=prior.at&&
  Number.isSafeInteger(prior.due)&&prior.due===prior.at+quietMs(prior.defect||prior.editing)
function lastResetAt(log,job,offer){
  for(let i=log.length-1;i>=0;i--){
    const e=log[i]
    if(e.event==='FILE_RESET'&&e.job===job&&e.offer===offer)return e.at
  }
  return null
}

export function observe(s,at,until,observation,storage,bytes,timing,expected){
  const j=s.current,o=j.offers.at(-1),p=o.staged
  const prior=p.preview
  const isMarked=marked(s)
  const start=timing?.readStartedAt,end=timing?.readCompletedAt
  if(isMarked&&!validWindow(start,end,p.attempted,at))return false
  if(isMarked){
    if(prior){if(!validPriorPreview(prior,p.attempted,start))return false}
    else{
      const resetAt=lastResetAt(s.log,j.id,o.id)
      if(resetAt!==null&&!(start>=resetAt))return false
    }
  }
  if(expected!==undefined&&!samePreview(prior,expected))return false
  const changed=!sameFile(prior,observation)||prior.defect!==observation.defect||
    Boolean(prior.editing)!==Boolean(observation.editing)
  if(changed){
    const due=at+quietMs(observation.defect||observation.editing)
    if(isMarked&&!Number.isSafeInteger(due))return false
    storage.write(bytes)
    p.preview={...observation,at,...(isMarked&&{readStartedAt:start,readCompletedAt:end,due})}
    s.log.push({event:'FILE_OBSERVED',job:j.id,...p.preview})
    j.due=Math.min(until,due)
    return false
  }
  const due=isMarked?prior.due:prior.at+quietMs(observation.defect||observation.editing)
  j.due=Math.min(until,due)
  if((isMarked?start:at)<due)return false
  // Only this unresolved offer can be restored. There is no claim, token
  // or external send for its successor at the checkpoint.
  // The checkpoint lives for just one transition. Do not leave a copy
  // of every cumulative history and private reference in the object vault.
  s.guard={job:j.id,current:structuredClone(j),work:s.work,verified:s.verified,index:s.log.length}
  return true
}

export function resetPreview(s,at,expected){
  const j=s.current,o=j.offers.at(-1)
  if(!o?.staged?.preview||o.staged.capture)return false
  if(expected!==undefined&&!samePreview(o.staged.preview,expected))return false
  delete o.staged.preview
  s.log.push({at,event:'FILE_RESET',job:j.id,offer:o.id})
  j.due=Math.min(s.deadline,at+15000)
  return true
}

export function needsCheck(s){
  return s.guard&&s.guard.job!==s.current?.id
}

// Consume the proof in the same transaction that claims the next local
// worker or crosses the point of no resend for a private dispatch.
export function release(s,at,proof){
  if(!needsCheck(s))return
  const prev=s.jobs.at(-1),o=s.current.offers.at(-1)
  const c=prev.offers.at(-1).staged.capture
  check(prev.id===s.guard.job&&proof?.offer===o.id&&
    sameFile(c,proof)&&proof.parent===prev.id,'Release requires fresh source readback')
  const isMarked=marked(s)
  const start=proof.sourceReadStartedAt,end=proof.sourceReadCompletedAt
  if(isMarked)check(validWindow(start,end,Math.max(c.at,o.created),at),'Release requires valid source readback timing')
  s.log.push({event:'SOURCE_CONFIRMED',at,job:s.current.id,parent:proof.parent,offer:proof.offer,
    id:proof.id,version:proof.version,sha256:proof.sha256,
    ...(isMarked&&{sourceReadStartedAt:start,sourceReadCompletedAt:end})})
  delete s.guard
}

export function reopen(s,at){
  const j=s.current,o=j.offers.at(-1),prior=s.jobs.at(-1)
  check(needsCheck(s)&&prior?.id===s.guard.job&&!j.claim&&!j.result&&
    o.staged?.attempted===undefined&&!j.offers.some(x=>x.delivery||x.triggerAt!==undefined),
    'Cannot withdraw released work')
  const {current,work,verified,index}=s.guard
  check(current.id===prior.id&&current.round===j.round&&!current.claim&&
    !s.log.slice(index).some(e=>e.event==='ACCEPTED'),'Wrong provisional state')
  // Keep every deferred event, including prepared (unsent) input IDs.
  // These do not count as actual repair attempts or admissions.
  const withdrawn=s.log.splice(index)
  s.log.push({event:'SOURCE_REOPENED',at,job:current.id,abandoned:o.id,withdrawn})
  s.current=current
  s.work=work
  s.verified=verified
  s.jobs.pop()
  delete s.guard
  resetPreview(s,at)
  current.due=at
}

export function verifySettlement(s,jobs,policy,read){
  verifyTiming(s,jobs,policy,read,{quietMs,sameFile})
}
