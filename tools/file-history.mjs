// Report observable file and execution milestones. Provider model start time
// cannot be inferred from a task acknowledgment or a file creation time.
import {requireThat as check} from '../src/research/files.mjs'
import {fileOffer} from '../src/research/settlement.mjs'
import {researchNames} from './research-files.mjs'
import {groupOffers,selectedOffer} from './offer-history.mjs'

const stampAt=x=>Number.isSafeInteger(x)?x:null
const duration=(a,b)=>Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&b>=a?b-a:null

function settlementRow(observed,preview,capture,confirmed){
  const firstObservedAt=stampAt(observed[0]?.at??preview?.at)
  const latestObservedAt=stampAt(observed.at(-1)?.at??preview?.at)
  const due=stampAt(capture?.due??preview?.due)
  const rereadStartedAt=stampAt(capture?.rereadStartedAt)
  const rereadCompletedAt=stampAt(capture?.rereadCompletedAt)
  const capturedAt=stampAt(capture?.at)
  const sourceReadStartedAt=stampAt(confirmed?.sourceReadStartedAt)
  const sourceReadCompletedAt=stampAt(confirmed?.sourceReadCompletedAt)
  const releasedAt=stampAt(confirmed?.at)
  return {
    firstObservedAt,latestObservedAt,due,
    rereadStartedAt,rereadCompletedAt,capturedAt,
    sourceReadStartedAt,sourceReadCompletedAt,releasedAt,
    lateMs:duration(due,rereadStartedAt),
    providerReadMs:duration(rereadStartedAt,rereadCompletedAt),
    sourceReadMs:duration(sourceReadStartedAt,sourceReadCompletedAt)
  }
}

export function fileHistory(s){
  const rows=[],jobs=[...s.jobs,s.current].filter(Boolean)
  const {signals,history}=groupOffers(s)
  const marked=s.protocol===2&&s.settlementVersion===1
  const confirmedByParent=new Map(),observedByOffer=new Map()
  for(const e of s.log){
    if(e.event==='SOURCE_CONFIRMED'&&!confirmedByParent.has(e.parent))confirmedByParent.set(e.parent,e)
    if(e.event==='FILE_OBSERVED'&&e.offer){
      const key=e.job+'\0'+e.offer
      let list=observedByOffer.get(key)
      if(!list)observedByOffer.set(key,list=[])
      list.push(e)
    }
  }
  for(const [index,job] of jobs.entries()){
    const offer=selectedOffer(job)
    if(!offer?.staged)continue
    const events=signals(job,offer)
    const stamp=type=>events.find(e=>e.type===type)?.at??null
    const verified=events.filter(e=>e.type==='verified-file')
    const proof=verified[0]
    const descriptor=proof?.evidence
    const result=job.result
    const original=result?.source==='private-file'&&result.original?.version?.startsWith('study-file/')
    const ticket={job:job.id,project:s.project,run:s.run,projectRound:job.header.projectRound}
    if(original||proof||offer.staged.verified){
      const found=events.find(e=>e.type==='artifact'&&e.id===proof?.id)
      check(verified.length===1&&found&&found.at>=offer.staged.attempted&&
        found.job===job.id&&proof.job===job.id&&proof.at>=found.at&&
        researchNames(ticket).includes(descriptor?.name)&&Number.isSafeInteger(descriptor.modified)&&
        /^[a-f0-9]{64}$/.test(descriptor.sha256),'Missing verified file evidence')
      if(offer.staged.verified)check(offer.staged.verified.id===proof.id&&
        offer.staged.verified.sha256===descriptor.sha256,'Mismatched file pin')
      if(result)check(original&&proof.id===result.id&&proof.id===result.execution&&
        descriptor.sha256===result.original.sha256&&proof.at<=result.received,
        'Result differs from verified file')
    }
    const next=jobs[index+1]
    const launched=next?.actor==='host'&&next.round===job.round&&
      ({peerCheck:'plan',answer:'review',reverse:'decide'})[job.stage]===next.stage
      ?selectedOffer(next)?.triggerAt??null:null
    const seen=stamp('artifact')
    const {capture,preview}=offer.staged
    const confirmed=confirmedByParent.get(job.id)
    const suspect=offer.staged.suspect??(preview?.defect?preview:null)
    const repair=next?.header.amendment?.kind==='repair'&&next.header.amendment.job===job.id?next:null
    const resent=repair?signals(repair,selectedOffer(repair)).find(e=>e.type==='sent')?.at??null:null
    rows.push({round:job.round,stage:job.stage,offer:offer.id,
      phase:result?.repair||repair?'REPAIR':job.finished?'PROCESSED':result?'RECEIVED':proof?'VERIFIED':
        capture?'CAPTURED':suspect?'RECHECKING':
        preview?'PROVISIONAL':seen?'WAITING_FOR_SEAL':stamp('sent')?'SENT':'PENDING',
      ...(preview&&{observed:preview.at,stableMs:duration(preview.at,capture?.at),
        sourceConfirmed:confirmed?.at??null}),
      ...(marked&&fileOffer(job.header,offer.route)&&{
        settlement:settlementRow(observedByOffer.get(job.id+'\0'+offer.id)??[],preview,capture,confirmed)
      }),
      ...(s.autoRepair&&{
        attempt:job.header.attempt,revision:job.header.revision,
        suspect:suspect?.at??null,captured:capture?.at??null,defect:capture?.defect??null,
        confirmedAfterMs:capture?.defect?duration(suspect?.at,capture.at):null,
        nextCorrection:repair?.id??null,correctionSent:resent,
        captureToCorrectionMs:duration(capture?.at,resent)
      }),
      sent:stamp('sent'),firstHint:stamp('event'),firstSeen:seen,verified:proof?.at??null,
      name:descriptor?.name??null,providerModified:descriptor?.modified??null,
      received:result?.received??null,processed:job.finished??null,hostLaunch:launched,
      seenToReceiptMs:duration(seen,result?.received),receiptToHostLaunchMs:duration(result?.received,launched),
      providerModifiedToReceiptMs:duration(descriptor?.modified,result?.received),
      providerModelStart:null})
  }
  return {run:s.run,mode:s.mode,accepted:s.work.accepted.length,rows,offerHistory:history}
}
