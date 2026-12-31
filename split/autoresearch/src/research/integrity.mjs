// Check bindings across a history. Individual file hashes alone cannot
// identify the action or round that used a file.
import {requireThat as check,jsonHash} from '../../../wake/files.mjs'
import {checkEnvironment,finalModes,OWNER,inputManifest,validId} from './flow.mjs'
import {packageRetry,recheckAllowed} from './repair.mjs'
import {fileOffer,sameFile,verifySettlement} from './settlement.mjs'
import {clientBlockerMessage,isClientBlocker,validateClientPins,validServiceModel} from '../../../connectors/pin-record.mjs'
import {auditFindings,isMarkedFindingJob,validateFindingItems} from './audit-findings.mjs'

function amendment(j,jobs) {
  const a=j.header.amendment
  const extras=j.files.filter(f=>f.name.startsWith('amendment/'))
  check(jsonHash(extras)===jsonHash(inputManifest([],a)),'Wrong research dependencies')
  if (!a) return
  const prior=jobs.get(a.job)
  check(prior && prior.stage===j.stage && prior.actor===j.actor && prior.round===j.round &&
    (!a.prior || prior.result?.digest===a.prior),'Unbound amendment')
  if (a.kind==='repair' || a.kind==='revision') {
    const r=prior.result, raw=a.kind==='repair' && r?.repair
    check(r && !!a.reusable===(a.kind==='repair'&&!!r.reusable) && a.original?.sha256===(raw?r.files[0].sha256:r.dataSha) &&
      jsonHash(a.files)===jsonHash(raw?[]:r.files),'Wrong amendment source')
  } else check(['dependency','rerun'].includes(a.kind) && !a.original && !a.files,'Unexpected amendment')
}

function resultFor(j,r) {
  const {job,input,dataSha,files:manifest}=r
  check(j?.claim && job===j.id && input===j.digest && r.received>=j.claim.at &&
    jsonHash({job,input,dataSha,manifest})===r.digest,'Result binding mismatch')
}

function checkCapture(j,o,events,until){
  const p=o.staged,c=p?.capture
  if(!events.length&&!c&&!p?.suspect){
    check(!(fileOffer(j.header,o.route)&&j.result&&o.id===j.claim?.offer),'Missing captured result')
    return
  }
  check(fileOffer(j.header,o.route)&&p?.attempted!==undefined,
    'Unexpected file observation')
  let prior,complete
  for(const e of events){
    check(!complete&&e.job===j.id&&Number.isSafeInteger(e.at)&&e.at>=(prior?.at??p.attempted)&&
      e.at<until&&typeof e.id==='string'&&/^[A-Za-z0-9_.-]{1,256}$/.test(e.id)&&
      typeof e.version==='string'&&e.version&&/^[a-f0-9]{64}$/.test(e.sha256)&&
      Number.isSafeInteger(e.size)&&e.size>0,'Invalid capture history')
    if(e.event==='SUSPECT_FILE'){
      check(typeof e.reason==='string'&&e.reason.length,'Missing diagnosis')
      prior=e
    }
    else complete=e
  }
  check((!p.suspect&&!prior)||(sameFile(p.suspect,prior)&&prior.at===p.suspect.at&&
    (!p.suspect.reason||prior.reason===p.suspect.reason)),'Wrong suspect file')
  if(!complete&&!c&&!j.result)return
  check(sameFile(c,complete)&&complete.at===c.at&&complete.defect===c.defect&&complete.size===c.size&&
    (j.header.protocol===2||!c.defect||sameFile(c,prior)&&c.at-prior.at>=15000&&prior.reason===c.defect&&prior.size===c.size)&&
    (!c.evidence||c.evidence.sha256===c.sha256),
    'Unconfirmed file capture')
  if(j.result){
    const r=j.result
    check(r.source==='private-file'&&r.id===c.id&&r.execution===c.id&&r.original?.sha256===c.sha256&&
      r.original?.version===c.version&&r.original.size===c.size&&j.claim?.at>=c.at&&
      (!c.defect||r.repair===c.defect),'Capture differs from receipt')
  }
}

// Match each repair to the rejected version and to its one successor. Replay
// limits from the earlier events only. A restarted worker has no new budget.
function checkRecovery(s,jobs){
  const byJob=new Map(),limited=new Map(),restored=new Map()
  const history={autoRepair:true,protocol:s.protocol,cutoff:s.cutoff,log:[]}
  for(const e of s.log){
    if(e.event==='RECOVERY_LIMIT'){
      const source=jobs.get(e.job)
      check(source?.result&&e.round===source.round&&e.stage===source.stage&&
        source.result.received<=e.at&&!limited.has(e.job),'Invalid recovery limit')
      limited.set(e.job,e)
    }
    if(e.event==='REVIEW_RESTORED'){
      const source=jobs.get(e.job),limit=limited.get(e.job)
      check(limit&&limit.at<=e.at&&e.at<s.cutoff&&!restored.has(e.job)&&!byJob.has(e.job)&&
        source.actor==='host'&&source.result.digest===e.digest&&source.round===e.round&&
        jobs.get(e.target)?.round===e.round,'Invalid restored review')
      restored.set(e.job,e)
    }
    if(!['REPAIR_DUE','AUTO_RECHECK','OPERATOR_REVISION'].includes(e.event))continue
    const source=jobs.get(e.job)
    check(source?.result&&source.round===e.round&&e.at>=source.result.received&&
      e.at<s.cutoff&&!byJob.has(e.job),'Invalid recovery origin')
    history.round=e.round
    if(e.event==='REPAIR_DUE'){
      if(s.protocol===2)check(/^[a-f0-9]{64}$/.test(e.fault?.key)&&
        e.fault.category===(source.result.reusable===true?'verification':'format'),'Invalid fault identity')
      const seq=packageRetry(history,source,e.at,e.fault)
      check(seq>0&&seq===e.sequence&&source.stage===e.stage&&source.superseded==='repair'&&
        e.reason&&(!source.result.repair||source.result.repair===e.reason),'Invalid repair sequence')
    }else if(e.event==='AUTO_RECHECK'){
      const target=jobs.get(e.target)
      if(limited.has(e.job))check(restored.get(e.job)?.target===e.target&&
        restored.get(e.job).at<=e.at&&e.location,'Missing restored review')
      if(e.items!==undefined||e.candidates!==undefined){
        check(isMarkedFindingJob(source),'Unexpected findings on unmarked job')
        check(e.slot&&e.slot===target?.stage,'Invalid automatic revision')
        validateFindingItems(e.items,e.candidates,e.slot,target)
      }
      if(e.location)check(Number.isSafeInteger(e.location.line)&&e.location.line>0&&
        target?.result?.files.some(f=>f.name===e.location.name&&f.sha256===e.location.sha256),
        'Unverified revision location')
      check(target?.round===e.round&&target.finished<=e.at&&(!e.slot||e.slot===target.stage)&&
        recheckAllowed(history,{job:e.target,slot:e.slot,location:e.location,focus:e.focus,
          ...(e.items!==undefined&&{items:e.items}),
          ...(e.candidates!==undefined&&{candidates:e.candidates})},e.at,id=>jobs.get(id)),
        'Invalid automatic revision')
    }
    byJob.set(e.job,e)
    history.log.push(e)
  }
  for(const [job,e] of restored)
    check(byJob.has(job)||s.current?.id===job&&(s.recheck?.job===e.target||!!s.blocker),'Orphaned restoration')
  let previous
  for(const j of jobs.values()){
    const a=j.header.amendment
    const correction=a&&!a.retried&&['repair','revision'].includes(a.kind)
    const event=byJob.get(previous?.id)
    if(correction||event){
      check(event&&a&&a.job===(event.target??event.job)&&a.prior===jobs.get(a.job)?.result?.digest&&
        j.created===event.at&&!a.retried&&(
          event.event==='REPAIR_DUE'?a.kind==='repair'&&a.sequence===event.sequence:
          event.event==='AUTO_RECHECK'?a.kind==='revision':['revision','rerun'].includes(a.kind)
        ),'Unbound recovery action')
      byJob.delete(previous.id)
    }
    previous=j
  }
  check(!byJob.size,'Missing recovery action')
}

// Only an exclusive staged route has this sequence. An uncertain external write
// can have a valid result without ever receiving a sent-copy identifier.
function outbox(s,j,o,until,events) {
  const p=o.staged
  if(!p){
    check(!events.some(e=>e.event==='STAGED'||['located','prepared','sent'].includes(e.type)),'Missing outbox')
    return
  }
  const expected=[['STAGED',undefined,p.at]]
  if(p.candidate!==undefined){
    check(fileOffer(j.header,o.route)&&(!p.input||p.input===p.candidate),
      'Unbound input reservation')
    expected.push(['located',p.candidate])
  }
  if(p.input!==undefined)expected.push(['prepared',p.input])
  if(p.attempted!==undefined)expected.push(['marker-dispatch',o.id,p.attempted])
  if(p.sent!==undefined)expected.push(['sent',p.sent])
  check(s.routes[j.actor].length===1 && !o.closed && !o.replaceable && o===j.offers.at(-1) &&
    Number.isSafeInteger(p.at) && (p.attempted===undefined||!!p.input) &&
    (!(j.claim||p.sent!==undefined)||Number.isSafeInteger(p.attempted)) &&
    (!j.claim||j.claim.at>=p.attempted) && events.length===expected.length &&
    events.every((e,i)=>{
      const [type,id,at]=expected[i]
      return e.job===j.id && (e.event==='STAGED'?e.event:e.type)===type &&
        (i===0||(typeof id==='string'&&/^[A-Za-z0-9_.-]{1,256}$/.test(id)&&e.id===id)) &&
        (at===undefined||at===e.at) &&
        Number.isSafeInteger(e.at) && e.at>=(i?events[i-1].at:o.created) && e.at<until
    }),'Invalid outbox history')
}

export function validateLedger(s,policy,read) {
  checkEnvironment(s.environment,s.binding,policy)
  if(s.clientPins!==undefined)validateClientPins(s.clientPins,s.routes)
  check(s.protocol===undefined||s.protocol===2,'Unknown delivery protocol')
  check(s.owner===OWNER && s.policy===policy.id && Number.isInteger(s.cap) && s.cap>0 && s.cap<=30 &&
    s.created<s.cutoff && s.cutoff<=s.deadline &&
    (finalModes.has(s.mode) || ['ACTIVE','PAUSED','HOLD'].includes(s.mode)),
    'Invalid grant or mode')
  check(s.mode==='COMPLETE' ? s.current===null && s.round===s.cap : s.current?.round===s.round,
    'Inconsistent completion state')
  const jobs=new Map(), executions=new Set(), receipts=new Set(), offers=new Set()
  const mail=new Map(),captures=new Map(),interruptedEvents=new Map()
  for(const e of s.log){
    if(e.event==='INTERRUPTED'){
      check(typeof e.job==='string' && !interruptedEvents.has(e.job),'Duplicate interruption event')
      interruptedEvents.set(e.job,e)
    }
    if(e.event==='SUSPECT_FILE'||e.event==='FILE_CAPTURED'){
      if(!captures.has(e.offer))captures.set(e.offer,[])
      captures.get(e.offer).push(e)
    }
    if(e.event==='STAGED'||(e.event==='SIGNAL'&&['located','prepared','marker-dispatch','sent'].includes(e.type))){
      if(!mail.has(e.offer))mail.set(e.offer,[])
      mail.get(e.offer).push(e)
    }
  }
  for (const j of [...s.jobs,s.current].filter(Boolean)) {
    const h=j.header, until=j.newWork?s.cutoff:s.deadline
    check(!jobs.has(j.id) && h.project===s.project && h.run===s.run && h.deadline===s.deadline &&
      h.autoRepair===s.autoRepair && h.protocol===s.protocol &&
      h.projectRound===policy.projectRound?.(s.work,j.round)&&
      ['id','stage','round','actor'].every(k=>h[k]===j[k]) &&
      j.id===[s.run,j.round,j.stage,h.attempt,h.revision].join(':') &&
      j.created>=s.created && j.created<s.deadline,'Invalid or repeated action')
    amendment(j,jobs)
    jobs.set(j.id,j)
    for (const o of j.offers) {
      check(!offers.has(o.id) && s.routes[j.actor]?.includes(o.route) &&
        o.created>=j.created && o.created<until,'Invalid or repeated offer')
      offers.add(o.id)
      outbox(s,j,o,until,mail.get(o.id)??[])
      checkCapture(j,o,captures.get(o.id)??[],until)
      captures.delete(o.id)
      mail.delete(o.id)
    }
    const claim=j.claim
    if (claim) {
      const last=j.offers.at(-1)
      check(last && !last.closed && last.id===claim.offer && last.route===claim.route &&
        claim.at>=last.created && claim.at<until,'Invalid claim or authorization time')
    }
    if (j.execution) {
      const t=j.execution.startedAt
      check(claim && (t===null || (t>=claim.at && t<until)),'Invalid execution timing')
    }
    if (j.failure) {
      const f = j.failure
      const ie = interruptedEvents.get(j.id)
      check(j.claim && !j.result && ie && ie.kind===f.kind &&
        Number.isSafeInteger(ie.at) && ie.at>=j.claim.at && ie.at<s.deadline &&
        ['failed','foreign','probe-failed','lost-client','model-unavailable','client-drift'].includes(f.kind) &&
        typeof f.sha256==='string' && /^[a-f0-9]{64}$/.test(f.sha256) &&
        Number.isSafeInteger(f.size) && f.size>=0,'Invalid failure record')
      interruptedEvents.delete(j.id)
      if (f.kind==='model-unavailable' || f.kind==='client-drift') {
        if (f.kind==='model-unavailable') check(j.claim.route==='codex','Invalid model-unavailable failure')
        check(j===s.current && !j.superseded && f.attempt===j.header.attempt && ie.attempt===f.attempt &&
          typeof f.started==='boolean' && ie.started===f.started &&
          validServiceModel(f.serviceModel) && ie.serviceModel===f.serviceModel &&
          (f.threadId===undefined || /^[A-Za-z0-9_.-]{1,256}$/.test(f.threadId)) &&
          ie.threadId===f.threadId && ie.modelConflict===f.modelConflict &&
          s.blocker?.code===f.kind && s.blocker.client===j.claim.route &&
          s.blocker.job===j.id && s.blocker.offer===j.claim.offer && s.blocker.at===ie.at,
          'Invalid permanent client failure')
        if (f.kind==='client-drift') {
          const pinned=s.clientPins?.[j.claim.route]?.effectiveModel
          check(f.size>0 && (f.modelConflict===undefined || f.modelConflict===true) && (
            (f.serviceModel!=='unknown' && (!pinned || f.serviceModel!==pinned)) ||
            (f.serviceModel==='unknown' && f.modelConflict===true)
          ),'Invalid client drift evidence')
        } else {
          check(f.modelConflict===undefined,'Unexpected model conflict metadata')
        }
        if (f.started && f.threadId)
          check(j.execution?.id===f.threadId,'Invalid failure execution')
        if (!f.started) check(!j.execution,'Unexpected failure execution')
      } else {
        if (f.kind==='probe-failed') check(j.stage.endsWith('Check'),'Invalid probe failure')
        check(j!==s.current && j.superseded==='rerun','Unretried transient failure')
        check(['attempt','started','serviceModel','threadId','modelConflict']
          .every(k=>f[k]===undefined && ie[k]===undefined),'Unexpected permanent metadata on transient failure')
      }
    }
    if (j.result) {
      resultFor(j,j.result)
      check(!receipts.has(j.result.id) && j.result.received<s.deadline &&
        (!j.execution || j.execution.id===j.result.execution) &&
        (j.finished===undefined || (j.result.received<=j.finished && j.finished<s.deadline)),
        'Invalid or reused receipt')
      const m=j.result.modelEvidence
      if (m!==undefined) {
        check(m && typeof m==='object' && !Array.isArray(m) &&
          m.client===j.claim.route && m.attempt===j.header.attempt &&
          typeof m.started==='boolean' && validServiceModel(m.serviceModel) &&
          (m.threadId===undefined || /^[A-Za-z0-9_.-]{1,256}$/.test(m.threadId)),
          'Invalid model evidence')
        if ((m.client==='codex' || m.client==='agy') && m.threadId) check(m.threadId===j.result.execution,'Mismatched thread evidence')
        const pinned=s.clientPins?.[j.claim.route]?.effectiveModel
        if (pinned && m.serviceModel!=='unknown')
          check(m.serviceModel===pinned,'Observed service model does not match pinned model')
      } else if (s.clientPins?.[j.claim.route] && j.result.source==='execution-log') {
        check(false,'Missing model evidence')
      }
      receipts.add(j.result.id)
    }
    if (j.execution || j.result) {
      const id=j.execution?.id??j.result.execution
      check(id && !executions.has(id),'Reused execution')
      executions.add(id)
    }
  }
  check(mail.size===0&&captures.size===0,'Unbound outbox event')
  check(interruptedEvents.size===0,'Unbound interruption event')
  const blockEvents=s.log.filter(e=>e.event==='CLIENT_BLOCKED')
  check(blockEvents.length<=1,'Duplicate client blocker')
  if (s.blocker || blockEvents.length) {
    const b=s.blocker, e=blockEvents[0]
    check(b && e && isClientBlocker(b.code) && b.code===e.code &&
      b.client===e.client && [...s.routes.host,...s.routes.peer].includes(b.client) &&
      b.job===e.job && s.current?.id===b.job && b.offer===e.offer &&
      validId(b.id) && b.id===e.id && Number.isSafeInteger(b.at) && b.at===e.at &&
      b.at>=s.created && b.at<s.deadline &&
      (b.fromMode===undefined || ['ACTIVE','PAUSED','HOLD'].includes(b.fromMode)) &&
      (b.priorHold===undefined || (typeof b.priorHold==='string' && b.priorHold.length>0)) &&
      (s.mode==='HOLD' || (finalModes.has(s.mode) && s.mode!=='COMPLETE')) &&
      (s.mode!=='HOLD' || s.hold===clientBlockerMessage(b.code)),
      'Invalid client blocker')
    if (b.offer!==undefined) check(s.current.offers.at(-1)?.id===b.offer,'Unbound client blocker offer')
    const idx=s.log.indexOf(e)
    if (s.current?.failure && ['model-unavailable','client-drift'].includes(s.current.failure.kind)) {
      const prev=s.log[idx-1]
      check(prev?.event==='INTERRUPTED' && prev.job===b.job && prev.at===b.at,'Unbound permanent failure blocker')
    }
    const after=s.log.slice(idx+1)
    check(!after.some(x=>['OFFER_RESERVED','PICKUP','PENDING','ACCEPTED','PROCESSED',
      'AUTO_RECHECK','OPERATOR_REVISION','SUPERSEDED','REPAIR_DUE','ACTIVE',
      'READBACK','RECOVERY_DUE','RECONCILED','EXECUTION','ORIGINAL','STAGED',
      'FILE_CAPTURED','SOURCE_CONFIRMED','SOURCE_REOPENED','REVIEW_RESTORED',
      'FINDINGS_CHECKED','INTERRUPTED','SIGNAL'].includes(x.event)),
      'Activity after client blocker')
  }
  verifySettlement(s,jobs,policy,read)
  if(s.protocol===2&&read)for(const e of s.log)if(e.event==='REPAIR_DUE')
    check(jsonHash(e.fault)===jsonHash(policy.repairIdentity(jobs.get(e.job),e.reason,read)),
      'Mismatch between repair and original evidence')
  if(s.autoRepair)checkRecovery(s,jobs)
  for (const r of s.archive) {
    const j=jobs.get(r.job)
    resultFor(j,r)
    if (r.modelEvidence!==undefined) {
      const m=r.modelEvidence
      check(m && typeof m==='object' && !Array.isArray(m) &&
        m.client===j.claim.route && m.attempt===j.header.attempt &&
        typeof m.started==='boolean' && validServiceModel(m.serviceModel) &&
        (m.threadId===undefined || /^[A-Za-z0-9_.-]{1,256}$/.test(m.threadId)),
        'Invalid archived model evidence')
      if ((m.client==='codex' || m.client==='agy') && m.threadId) check(m.threadId===r.execution,'Mismatched thread evidence')
      const pinned=s.clientPins?.[j.claim.route]?.effectiveModel
      if (pinned && m.serviceModel!=='unknown')
        check(m.serviceModel===pinned,'Observed service model does not match pinned model')
    }
  }
  for (const [actor,proof] of Object.entries(s.verified))
    check(s.jobs.some(j=>j.stage===actor+'Check' && j.finished===proof.at &&
      j.claim?.route===proof.route && j.result?.execution===proof.execution),'Invalid capability proof')
  if ([...jobs.values()].some(j=>!j.stage.endsWith('Check')))
    check(s.verified.host && s.verified.peer,'Missing prior capability evidence')
  policy.audit?.(s,jobs,read)
  auditFindings(s,jobs,policy,read)
  return jobs
}
