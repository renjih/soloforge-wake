// Recovery is part of a single existing authorization. Budgets are derived
// from the committed history so changing a worker cannot reset them.
export const roundLimit=6,packageLimit=3,targetLimit=2

export function repairsFor(s,round=s.round){
  return s.log.filter(x=>x.round===round&&(x.event==='AUTO_RECHECK'||x.event==='REPAIR_DUE'))
}

export function packageRetry(s,j,at){
  if(!s.autoRepair)return j.header.amendment?.kind==='repair'?0:1
  const history=repairsFor(s)
  const n=history.filter(x=>x.event==='REPAIR_DUE'&&x.stage===j.stage).length
  const limit=j.stage.endsWith('Check')?1:packageLimit
  return at<s.cutoff&&history.length<roundLimit&&n<limit?n+1:0
}

export function recheckAllowed(s,recheck,at,lookup){
  if(!recheck||at>=s.cutoff)return false
  const history=repairsFor(s),prior=history.filter(x=>x.event==='AUTO_RECHECK')
  if(!s.autoRepair)return !prior.some(x=>!x.slot||!recheck.slot||x.slot===recheck.slot)
  if(history.length>=roundLimit)return false
  if(!recheck.slot)return !prior.some(x=>!x.slot)
  const same=prior.filter(x=>x.slot===recheck.slot)
  if(same.some(x=>x.target===recheck.job))return false
  if(same.length<targetLimit)return true
  // One final focused check is possible for actually changed work. Merely
  // renaming an offer, changing its version or repeating the old objection
  // cannot create a new allowance. This still consumes the round budget.
  const point=recheck.location
  if(same.length!==targetLimit||!lookup||!point||!Number.isSafeInteger(point.line)||point.line<1)
    return false
  const file=id=>lookup(id)?.result?.files.find(f=>f.name===point.name)
  if(!point.sha256||file(recheck.job)?.sha256!==point.sha256)return false
  return same.every(e=>{
    const before=file(e.target)
    return before&&before.sha256!==point.sha256
  })
}

export function repairCounts(s){
  const events=s.log.filter(x=>x.event==='REPAIR_DUE'||x.event==='AUTO_RECHECK')
  return {packageRepairs:events.filter(x=>x.event==='REPAIR_DUE').length,
    targetedRevisions:events.filter(x=>x.event==='AUTO_RECHECK').length,
    damagedFiles:s.log.filter(x=>x.event==='FILE_CAPTURED'&&x.defect).length,
    operatorRevisions:s.log.filter(x=>x.event==='OPERATOR_REVISION').length,
    remainingThisRound:Math.max(0,roundLimit-repairsFor(s).length)}
}
