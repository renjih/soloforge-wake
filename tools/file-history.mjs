// Report observable file and execution milestones. Provider model start time
// cannot be inferred from a task acknowledgment or a file creation time.
import {requireThat as check} from '../src/research/files.mjs'
import {researchNames} from './research-files.mjs'

const duration=(a,b)=>Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&b>=a?b-a:null
export function fileHistory(s){
  const rows=[],jobs=[...s.jobs,s.current].filter(Boolean)
  const byOffer=new Map()
  for(const event of s.log){
    if(event.event!=='SIGNAL')continue
    if(!byOffer.has(event.offer))byOffer.set(event.offer,[])
    byOffer.get(event.offer).push(event)
  }
  for(const [index,job] of jobs.entries()){
    const offer=job.offers.at(-1)
    if(!offer?.staged)continue
    const events=byOffer.get(offer.id)??[]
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
      ?next.offers.find(o=>o.triggerAt)?.triggerAt??null:null
    const seen=stamp('artifact')
    const {capture,preview}=offer.staged
    const suspect=offer.staged.suspect??(preview?.defect?preview:null)
    const repair=next?.header.amendment?.kind==='repair'&&next.header.amendment.job===job.id?next:null
    const nextOffer=repair?.offers[0]?.id
    const resent=byOffer.get(nextOffer)?.find(e=>e.type==='sent')?.at??null
    rows.push({round:job.round,stage:job.stage,offer:offer.id,
      phase:result?.repair||repair?'REPAIR':job.finished?'PROCESSED':result?'RECEIVED':proof?'VERIFIED':
        capture?'CAPTURED':suspect?'RECHECKING':
        preview?'PROVISIONAL':seen?'WAITING_FOR_SEAL':stamp('sent')?'SENT':'PENDING',
      ...(preview&&{observed:preview.at,stableMs:duration(preview.at,capture?.at),
        sourceConfirmed:s.log.find(e=>e.event==='SOURCE_CONFIRMED'&&e.parent===job.id)?.at??null}),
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
  return {run:s.run,mode:s.mode,accepted:s.work.accepted.length,rows}
}
