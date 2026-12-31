// Recovery is part of a single existing authorization. Budgets are derived
// from the committed history so changing a worker cannot reset them.
export const roundLimit=6,packageLimit=3,targetLimit=2

const sha256Pattern=/^[a-f0-9]{64}$/

function validPoint(point){
  return !!point&&typeof point==='object'&&
    typeof point.name==='string'&&point.name.length>0&&
    typeof point.sha256==='string'&&sha256Pattern.test(point.sha256)&&
    Number.isSafeInteger(point.line)&&point.line>=1
}

function validItem(item){
  return !!item&&typeof item==='object'&&
    typeof item.focus==='string'&&item.focus.length>0&&item.focus!=='none'&&
    validPoint(item.location)
}

function itemKey(item){
  const p=item.location
  return `${item.focus}|${p.name}|${p.line}|${p.sha256}`
}

function uniqueItems(items){
  if(!Array.isArray(items)||items.length<1||items.length>2)return null
  const out=[],seen=new Set(),ids=new Set()
  for(const item of items){
    if(!validItem(item))return null
    const k=itemKey(item)
    const id=typeof item.evidence?.id==='string'&&item.evidence.id?item.evidence.id:null
    if(seen.has(k)||(id&&ids.has(id)))continue
    seen.add(k)
    if(id)ids.add(id)
    out.push(item)
  }
  return out.length>=1&&out.length<=2?out:null
}

function historyItems(e){
  if(Array.isArray(e.items)&&e.items.length>0)return e.items
  return [{focus:e.focus,location:e.location}]
}

function batchItemsOf(e){
  if(e?.event!=='AUTO_RECHECK'||!Array.isArray(e.items)||!e.items.length)return null
  const out=[],keys=new Set(),ids=new Set()
  for(const item of e.items){
    if(!validItem(item))continue
    const k=itemKey(item)
    const id=typeof item.evidence?.id==='string'&&item.evidence.id?item.evidence.id:null
    if(keys.has(k)||(id&&ids.has(id)))continue
    keys.add(k)
    if(id)ids.add(id)
    out.push(item)
  }
  return out.length?out:null
}

function eventCharge(e){
  const items=batchItemsOf(e)
  return items?items.length:1
}

function totalCharge(events){
  let sum=0
  for(const e of events)sum+=eventCharge(e)
  return sum
}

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
  return at<s.cutoff&&totalCharge(history)<roundLimit&&n<limit?n+1:0
}

export function recheckAllowed(s,recheck,at,lookup){
  if(!recheck||at>=s.cutoff)return false
  const history=repairsFor(s),prior=history.filter(x=>x.event==='AUTO_RECHECK')
  const batched=recheck.items!==undefined
  if(!s.autoRepair)return !batched&&!prior.some(x=>!x.slot||!recheck.slot||x.slot===recheck.slot)
  const roundUsed=totalCharge(history)
  if(!recheck.slot)return !batched&&roundUsed<roundLimit&&!prior.some(x=>!x.slot)
  const same=prior.filter(x=>x.slot===recheck.slot)
  if(same.some(x=>x.target===recheck.job))return false
  const sameUsed=totalCharge(same)
  const priorItems=same.flatMap(historyItems)

  if(batched){
    if(s.protocol!==2||!lookup)return false
    const items=uniqueItems(recheck.items)
    if(!items)return false
    const cost=items.length
    if(roundUsed+cost>roundLimit)return false
    const targetName=items[0].location.name,targetSha=items[0].location.sha256
    if(!items.every(it=>it.location.name===targetName&&it.location.sha256===targetSha))return false
    if(recheck.location&&(recheck.location.name!==targetName||
      recheck.location.sha256!==targetSha||recheck.location.line!==items[0].location.line))return false
    if(recheck.focus!==undefined&&recheck.focus!==items[0].focus)return false
    const file=id=>lookup(id)?.result?.files?.find(f=>f.name===targetName)
    if(file(recheck.job)?.sha256!==targetSha)return false
    for(const item of items){
      if(priorItems.some(prev=>prev.focus===item.focus&&
        prev.location?.sha256===item.location.sha256&&prev.location?.line===item.location.line))
        return false
    }
    if(sameUsed+cost<=targetLimit)return true
    if(cost>1)return false
    if(priorItems.some(prev=>prev.focus===items[0].focus))return false
    return same.every(e=>{
      const before=file(e.target)
      return before&&before.sha256!==targetSha
    })
  }

  if(roundUsed>=roundLimit)return false
  if(s.protocol===2&&recheck.location&&priorItems.some(prev=>prev.focus===recheck.focus&&
    prev.location?.sha256===recheck.location.sha256&&prev.location?.line===recheck.location.line))return false
  if(sameUsed<targetLimit)return true
  // Beyond the ordinary allowance require a new kind of objection and
  // a location in a file different from every version already referred.
  // A previous grant keeps its original one-extra-check rule.
  const point=recheck.location
  if(s.protocol===2){
    if(!recheck.focus||priorItems.some(prev=>prev.focus===recheck.focus))return false
  }else if(sameUsed!==targetLimit)return false
  if(!lookup||!point||!Number.isSafeInteger(point.line)||point.line<1)return false
  const file=id=>lookup(id)?.result?.files?.find(f=>f.name===point.name)
  if(!point.sha256||file(recheck.job)?.sha256!==point.sha256)return false
  return same.every(e=>{
    const before=file(e.target)
    return before&&before.sha256!==point.sha256
  })
}

const stageOf=id=>typeof id==='string'?id.split(':')[2]??null:null
const roundOf=id=>{
  if(typeof id!=='string')return null
  const n=Number(id.split(':')[1])
  return Number.isSafeInteger(n)?n:null
}

function findingKey(round,slot,item){
  if(typeof item?.evidence?.id==='string'&&item.evidence.id)
    return `${round}|${slot}|id:${item.evidence.id}`
  const loc=item?.location
  if(loc)return `${round}|${slot}|loc:${item?.focus??''}|${loc.name??''}|${loc.line??''}|${loc.sha256??''}`
  return `${round}|${slot}|focus:${item?.focus??''}`
}

const validAt=v=>Number.isSafeInteger(v)?v:null
const spanMs=(start,end)=>start!==null&&end!==null&&end>=start?end-start:null

function findingsSummary(s){
  const log=s.log
  const relevant=log.some(e=>!!batchItemsOf(e)||e.event==='FINDINGS_CHECKED')
  if(!relevant)return undefined
  let candidates=0,batches=0,itemDebits=0,checked=0,sent=0,pickups=0,dispatched=0
  const verifiedKeys=new Set(),currentState=new Map()
  const everClosed=new Set(),everNew=new Set(),everReopened=new Set()
  const invalidatedReviewReverse=new Set(),supersededHeld=new Set()
  const timings=[]

  for(let i=0;i<log.length;i++){
    const e=log[i]
    if(e.event==='AUTO_RECHECK'){
      const batchItems=batchItemsOf(e)
      if(batchItems){
        batches++
        itemDebits+=batchItems.length
        candidates+=Number.isSafeInteger(e.candidates)&&e.candidates>=batchItems.length
          ?e.candidates:batchItems.length
        for(const item of batchItems){
          const k=findingKey(e.round,e.slot,item)
          verifiedKeys.add(k)
          if(!currentState.has(k))currentState.set(k,'open')
        }
        const refStage=stageOf(e.job)
        const startedAt=validAt(e.at)
        const sentOffers=new Map(),pickupOffers=new Map()
        let autoActive=true
        let checkedAt=null,revisionFinishedAt=null,followUpFinishedAt=null
        for(let k=i+1;k<log.length;k++){
          const next=log[k]
          if(next.event==='AUTO_RECHECK'&&next.round===e.round&&next.slot===e.slot)break
          if(next.event==='OPERATOR_REVISION'&&next.round===e.round&&
            (!next.target||stageOf(next.target)===e.slot)){
            autoActive=false
          }
          if(next.event==='SOURCE_REOPENED'){
            if(next.abandoned){
              sentOffers.delete(next.abandoned)
              pickupOffers.delete(next.abandoned)
            }
            if(roundOf(next.job)===e.round&&stageOf(next.job)===e.slot){
              checkedAt=null
              revisionFinishedAt=null
              followUpFinishedAt=null
            }else if(refStage&&roundOf(next.job)===e.round&&stageOf(next.job)===refStage){
              followUpFinishedAt=null
            }
            continue
          }
          if(autoActive&&revisionFinishedAt===null&&
            roundOf(next.job)===e.round&&stageOf(next.job)===e.slot){
            if(next.event==='SIGNAL'&&next.type==='sent'){
              const key=next.offer??next.job??'batch:'+i
              if(!sentOffers.has(key))sentOffers.set(key,validAt(next.at))
            }else if(next.event==='PICKUP'){
              const key=next.offer??next.job??'batch:'+i
              if(!pickupOffers.has(key))pickupOffers.set(key,validAt(next.at))
            }
          }
          if(next.event==='ACCEPTED'&&roundOf(next.job)===e.round){
            if(revisionFinishedAt!==null&&refStage===stageOf(next.job)&&followUpFinishedAt===null)
              followUpFinishedAt=validAt(next.at)
            break
          }
          if(next.event==='FINDINGS_CHECKED'&&next.round===e.round&&next.slot===e.slot&&
            revisionFinishedAt===null){
            checkedAt=validAt(next.at)
          }
          if(revisionFinishedAt===null&&next.event==='PROCESSED'&&
            roundOf(next.job)===e.round&&stageOf(next.job)===e.slot){
            revisionFinishedAt=validAt(next.at)
          }else if(revisionFinishedAt!==null&&refStage&&
            (next.event==='PROCESSED'||next.event==='HOLD')&&
            roundOf(next.job)===e.round&&stageOf(next.job)===refStage){
            followUpFinishedAt=validAt(next.at)
            break
          }
        }
        for(const key of sentOffers.keys())pickupOffers.delete(key)
        sent+=sentOffers.size
        pickups+=pickupOffers.size
        const dispatchKind=sentOffers.size>0?'sent':pickupOffers.size>0?'pickup':null
        if(dispatchKind)dispatched++
        const dispatchTimes=[...(dispatchKind==='sent'?sentOffers.values():pickupOffers.values())]
          .filter(t=>t!==null)
        const dispatchedAt=dispatchTimes.length?Math.min(...dispatchTimes):null
        timings.push({
          round:e.round,
          slot:e.slot??null,
          referral:e.job??null,
          target:e.target??null,
          items:batchItems.length,
          startedAt,
          dispatchedAt,
          dispatchKind,
          checkedAt,
          revisionFinishedAt,
          followUpFinishedAt,
          dispatchMs:spanMs(startedAt,dispatchedAt),
          revisionMs:spanMs(startedAt,revisionFinishedAt),
          followUpMs:spanMs(revisionFinishedAt,followUpFinishedAt),
          roundtripMs:spanMs(startedAt,followUpFinishedAt)
        })
      }
    }else if(e.event==='FINDINGS_CHECKED'){
      checked++
      if(Array.isArray(e.statuses)){
        for(const st of e.statuses){
          if(!st||typeof st!=='object')continue
          let k=findingKey(e.round,e.slot,st)
          if(!currentState.has(k)&&!st.evidence?.id&&st.focus){
            const prefix=`${e.round}|${e.slot}|loc:${st.focus}|`
            for(const existing of currentState.keys()){
              if(existing.startsWith(prefix)){k=existing;break}
            }
          }
          if(st.state==='closed'){
            currentState.set(k,'closed')
            everClosed.add(k)
          }else if(st.state==='open'){
            if(everClosed.has(k))everReopened.add(k)
            currentState.set(k,'open')
          }else if(st.state==='new'){
            everNew.add(k)
            currentState.set(k,'new')
          }
        }
      }
    }else if(e.event==='SUPERSEDED'){
      for(const id of e.invalidated??[]){
        const st=stageOf(id)
        if(st==='review'||st==='reverse')invalidatedReviewReverse.add(id)
      }
      if(e.job){
        const st=stageOf(e.job)
        if(st==='review'||st==='reverse'||st==='decide')supersededHeld.add(e.job)
      }
    }
  }
  for(const id of invalidatedReviewReverse)supersededHeld.delete(id)
  let closed=0,open=0
  for(const state of currentState.values()){
    if(state==='closed')closed++
    else if(state==='open')open++
  }
  return {
    candidates,
    verified:verifiedKeys.size,
    batches,
    itemDebits,
    checked,
    dispatch:{scheduled:batches,dispatched,sent,pickups},
    statuses:{closed,open,new:everNew.size,reopened:everReopened.size},
    invalidatedReviews:invalidatedReviewReverse.size,
    supersededHeldObjections:supersededHeld.size,
    timings
  }
}

export function repairCounts(s){
  const events=s.log.filter(x=>x.event==='REPAIR_DUE'||x.event==='AUTO_RECHECK')
  const findings=findingsSummary(s)
  return {packageRepairs:events.filter(x=>x.event==='REPAIR_DUE').length,
    ...(s.protocol===2&&{formatRepairs:events.filter(x=>x.fault?.category==='format').length,
      verificationRepairs:events.filter(x=>x.fault?.category==='verification').length,
      withdrawnActions:s.log.filter(x=>x.event==='SOURCE_REOPENED').length}),
    targetedRevisions:events.filter(x=>x.event==='AUTO_RECHECK').length,
    damagedFiles:s.log.filter(x=>x.event==='FILE_CAPTURED'&&x.defect).length,
    operatorRevisions:s.log.filter(x=>x.event==='OPERATOR_REVISION').length,
    remainingThisRound:Math.max(0,roundLimit-totalCharge(repairsFor(s))),
    ...(findings&&{findings})}
}
