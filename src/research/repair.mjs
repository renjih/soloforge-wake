// Recovery is part of a single existing authorization. Budgets are derived
// from the committed history so changing a worker cannot reset them.
export const roundLimit=6,packageLimit=3,targetLimit=2

export function repairsFor(s,round=s.round){
  return s.log.filter(x=>x.round===round&&(x.event==='AUTO_RECHECK'||x.event==='REPAIR_DUE'))
}

export function packageRetry(s,j,at,fault){
  if(!s.autoRepair)return j.header.amendment?.kind==='repair'||(s.protocol===2&&at>=s.cutoff)?0:1
  const history=repairsFor(s)
  const same=history.filter(x=>x.event==='REPAIR_DUE'&&x.stage===j.stage)
  if(fault&&same.some(x=>x.fault?.key===fault.key))return 0
  const n=same.filter(x=>!fault||x.fault?.category===fault.category).length
  const limit=j.stage.endsWith('Check')?1:fault?2:packageLimit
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
  if(s.protocol===2&&recheck.location&&same.some(x=>x.focus===recheck.focus&&
    x.location?.sha256===recheck.location.sha256&&x.location.line===recheck.location.line))return false
  if(same.length<targetLimit)return true
  // Beyond the ordinary allowance require a new kind of objection and
  // a location in a file different from every version already referred.
  // A previous grant keeps its original one-extra-check rule.
  const point=recheck.location
  if(s.protocol===2){
    if(!recheck.focus||same.some(e=>e.focus===recheck.focus))return false
  }else if(same.length!==targetLimit)return false
  if(!lookup||!point||!Number.isSafeInteger(point.line)||point.line<1)return false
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
    ...(s.protocol===2&&{formatRepairs:events.filter(x=>x.fault?.category==='format').length,
      verificationRepairs:events.filter(x=>x.fault?.category==='verification').length,
      withdrawnActions:s.log.filter(x=>x.event==='SOURCE_REOPENED').length}),
    targetedRevisions:events.filter(x=>x.event==='AUTO_RECHECK').length,
    damagedFiles:s.log.filter(x=>x.event==='FILE_CAPTURED'&&x.defect).length,
    operatorRevisions:s.log.filter(x=>x.event==='OPERATOR_REVISION').length,
    remainingThisRound:Math.max(0,roundLimit-repairsFor(s).length)}
}
