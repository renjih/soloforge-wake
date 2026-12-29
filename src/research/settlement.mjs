import {requireThat as check} from './files.mjs'

// Neither a parseable document nor a damaged footer proves that editing
// stopped. The quiet interval only admits a candidate for a second read.
// Release to another worker also requires a fresh check of the exact bytes.
export const quietMs=defect=>defect?75000:30000
// Older grants encoded file delivery implicitly in one route name.
export const fileOffer=(h,route)=>h.protocol===2?h.actor==='peer':h.autoRepair&&route==='gemini-email'
export const sameFile=(a,b)=>!!a&&!!b&&a.id===b.id&&a.version===b.version&&a.sha256===b.sha256

export function observe(s,at,until,observation,storage,bytes){
  const j=s.current,p=j.offers.at(-1).staged
  const prior=p.preview
  if(!sameFile(prior,observation)||prior.defect!==observation.defect){
    storage.write(bytes)
    p.preview={...observation,at}
    s.log.push({event:'FILE_OBSERVED',job:j.id,...p.preview})
  }
  const due=p.preview.at+quietMs(observation.defect||observation.editing)
  j.due=Math.min(until,due)
  if(at<due)return false
  // Only this unresolved offer can be restored. There is no claim, token
  // or external send for its successor at the checkpoint.
  // The checkpoint lives for just one transition. Do not leave a copy
  // of every cumulative history and private reference in the object vault.
  s.guard={job:j.id,current:structuredClone(j),work:s.work,verified:s.verified,index:s.log.length}
  return true
}

export function resetPreview(s,at){
  const j=s.current,o=j.offers.at(-1)
  if(!o?.staged?.preview||o.staged.capture)return false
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
  const prev=s.jobs.at(-1)
  const c=prev.offers.at(-1).staged.capture
  check(prev.id===s.guard.job&&proof?.offer===s.current.offers.at(-1).id&&
    sameFile(c,proof)&&proof.parent===prev.id,'Release requires fresh source readback')
  s.log.push({event:'SOURCE_CONFIRMED',at,job:s.current.id,...proof})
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
  if(s.protocol!==2)return
  const observations=new Map()
  let pending
  const settled=e=>{
    const first=observations.get(e.offer)
    return sameFile(e,first)&&first.defect===e.defect&&first.size===e.size&&
      e.at-first.at>=quietMs(e.defect||first.editing)
  }
  for(const [i,e] of s.log.entries()){
    const j=jobs.get(e.job),o=j?.offers.find(o=>o.id===e.offer)
    if(e.event==='PICKUP'||e.type==='marker-dispatch')
      check(!pending||pending.job===e.job,'Missing release fence')
    if(e.event==='FILE_OBSERVED'){
      check(o?.staged&&e.at>=o.staged.attempted&&e.at<(j.newWork?s.cutoff:s.deadline)&&
        typeof e.version==='string'&&e.version&&typeof e.id==='string'&&e.id&&
        /^[a-f0-9]{64}$/.test(e.sha256)&&Number.isSafeInteger(e.size)&&e.size>0,
        'Invalid file observation')
      if(read&&policy.extendedRead)check(!!e.editing===policy.extendedRead(j.header,read(e.sha256)),
        'Wrong observation window')
      observations.set(e.offer,e)
    }
    if(e.event==='FILE_RESET'){
      check(o&&observations.delete(e.offer),'Invalid candidate reset')
    }
    if(e.event==='FILE_CAPTURED'){
      check(!pending&&o&&settled(e),'Unsettled source')
      pending=e
    }
    if(e.event==='SOURCE_REOPENED'){
      const c=e.withdrawn?.[0]
      check(!pending&&c?.event==='FILE_CAPTURED'&&c.job===e.job&&settled(c)&&
        e.withdrawn.some(x=>x.event==='OFFER_RESERVED'&&x.offer===e.abandoned)&&
        !e.withdrawn.some(x=>x.event==='ACCEPTED'||x.event==='SOURCE_CONFIRMED'||
          x.job!==e.job&&(x.type==='marker-dispatch'||x.event==='PICKUP'||x.type==='sent')),
        'Invalid source withdrawal')
    }
    if(e.event==='SOURCE_CONFIRMED'){
      // The confirmation and the next pickup or dispatch share one commit.
      // Matching timestamps elsewhere in the ledger are insufficient.
      const next=s.log[i+1]
      check(o&&pending&&pending.job===e.parent&&e.parent!==e.job&&sameFile(pending,e)&&
        pending.at<=e.at&&next?.job===e.job&&next.offer===e.offer&&next.at===e.at&&
        (o.staged?next.event==='SIGNAL'&&next.type==='marker-dispatch'&&e.at===o.staged.attempted:
          next.event==='PICKUP'),
        'Unbound source confirmation')
      pending=undefined
    }
  }
  for(const j of jobs.values())for(const o of j.offers){
    const first=observations.get(o.id),p=o.staged
    check(first?sameFile(p?.preview,first)&&p.preview.at===first.at&&p.preview.defect===first.defect&&
      p.preview.offer===o.id&&p.preview.size===first.size&&p.preview.editing===first.editing:
      !p?.preview,'Wrong provisional file')
  }
  const g=s.guard
  check(g?pending?.job===g.job&&g.job===g.current.id&&!g.current.claim&&
    g.current.digest===jobs.get(g.job)?.digest&&pending===s.log[g.index]:!pending,
    'Missing release fence')
}
