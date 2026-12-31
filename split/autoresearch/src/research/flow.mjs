import {key} from '../../../wake/key.mjs'
import {packageRetry,recheckAllowed} from './repair.mjs'
import {requireThat as check, requireEvidence, EvidenceError, jsonHash, packet} from '../../../wake/files.mjs'
import {validateClientPins} from '../../../connectors/pin-record.mjs'
import {evaluation} from './findings.mjs'
import {candidateDue,quietMs} from './settlement.mjs'

export const OWNER = 'wake-research/1'
export const finalModes = new Set(['COMPLETE','EXPIRED','STOPPED','WRAPPED'])
export const validId = x => typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/.test(x)

export function checkEnvironment(environment,binding,policy) {
  check(['offline','member'].includes(environment), 'Unknown environment')
  if (environment==='member') check(typeof policy.certify==='function' &&
    typeof binding==='string' && /^[a-f0-9]{64}$/.test(binding),
    'A bound live study requires an independent verifier')
}

export function initial(config, policy, at) {
  const {project, run, cap, deadline, cutoff = deadline, routes, brief,
    environment = 'offline', pickupMs = 20000, recoveryMs = 60000} = config
  check(validId(project) && validId(run) && Number.isInteger(cap) && cap > 0 && cap <= 30, 'Invalid study')
  check([deadline, cutoff, pickupMs, recoveryMs, at].every(Number.isSafeInteger) &&
    deadline >= cutoff && cutoff > at && pickupMs > 0 && recoveryMs > 0, 'Invalid authorization window')
  checkEnvironment(environment,config.binding,policy)
  check(config.protocol===undefined||config.protocol===2,'Unknown delivery protocol')
  const all = [routes?.host, routes?.peer]
  check(all.every(v => Array.isArray(v) && v.length && v.every(validId)) &&
    new Set(all.flat()).size === all.flat().length, 'Pin distinct authorized routes')
  check(validId(policy.first) && typeof policy.id === 'string', 'Missing research policy')
  if(config.protocol===2)check(routes.peer.length===1&&policy.matchesOriginal&&policy.certify&&policy.repairIdentity,
    'File delivery requires an exclusive peer and a verifiable policy')
  if(config.clientPins!==undefined)validateClientPins(config.clientPins,routes)
  return {owner:OWNER, policy:policy.id, project, run, cap, created:at, changed:at, deadline, cutoff,
    routes:{host:routes.host, peer:routes.peer}, environment, binding:config.binding ?? null,
    ...(config.clientPins!==undefined&&{clientPins:structuredClone(config.clientPins)}),
    ...(config.autoRepair===true&&{autoRepair:true}),...(config.protocol&&{protocol:config.protocol}),
    pickupMs, recoveryMs, brief, round:1, revision:0, mode:'ACTIVE', work:policy.init(brief,config),
    verified:{}, jobs:[], current:null, log:[], archive:[], corrections:[]}
}

export function mode(s, at) {
  if (finalModes.has(s.mode)) return s.mode
  if (at >= s.deadline) return 'EXPIRED'
  if (at >= s.cutoff && s.current?.newWork && !s.current.claim) return 'WRAPPED'
  return s.mode
}

export function trace(s, at, event, fields = {}) {
  s.log.push({at, event, job:s.current?.id ?? null, ...fields})
}

// A revision may carry its own original and the locked public design.
// Construct exactly the same manifest during dispatch and offline replay.
export function inputManifest(publicFiles,amend) {
  const files=[...publicFiles]
  if (amend?.locked) files.push(...amend.locked.files.map(f=>({...f,name:'amendment/locked/'+f.name})))
  if (amend?.original) files.push({...amend.original,name:'amendment/original.json'})
  if (amend?.files) files.push(...amend.files.map(f=>({...f,name:'amendment/files/'+f.name})))
  return files.map(({name,size,sha256})=>({name,size,sha256}))
}

export function enqueue(s, policy, stage, at, revision, attempt=1, amend) {
  if (revision===undefined) {
    const prior=s.jobs.findLast(j=>j.round===s.round && j.stage===stage)
    if (prior) {
      attempt=prior.attempt
      revision=prior.revision+1
      amend={kind:'dependency',job:prior.id,prior:prior.result.digest,
        reason:'Upstream evidence changed. Review only the current supplied evidence.'}
    } else revision=1
  }
  const probe = stage === 'hostCheck' || stage === 'peerCheck'
  const prepared = probe ?
    {actor:stage === 'hostCheck' ? 'host':'peer', files:[],
      details:{instructions:'Echo the exact challenge at the top level with empty data and files. Do no research.'}} :
    policy.prepare(s.work, stage, s.round, s.cap, s.brief, s.inputs, {autoRepair:s.autoRepair})
  const {actor, details, files} = prepared
  const locked=policy.locked?.(s.work,stage)
  if (amend && locked) amend={...amend,locked}
  check(['host','peer'].includes(actor), 'Invalid actor')
  const id = [s.run,s.round,stage,attempt,revision].join(':')
  check(!s.jobs.some(j=>j.id===id),'Repeated action identity')
  const header = {id, project:s.project, run:s.run, round:s.round, actor, stage, attempt,
    revision, deadline:s.deadline, challenge:key(), details}
  if(s.autoRepair)header.autoRepair=true
  if(s.protocol)header.protocol=s.protocol
  if(s.protocol&&policy.edition)header.edition=policy.edition
  const projectRound=policy.projectRound?.(s.work,s.round)
  if(projectRound)header.projectRound=projectRound
  if (amend) header.amendment = amend
  const manifest = inputManifest(files,amend)
  s.current = {id, actor, stage, round:s.round, newWork:probe || !!prepared.newWork,
    header, files:manifest, digest:jsonHash({header,manifest}), created:at, offers:[], due:at}
  trace(s, at, 'PENDING')
}

export function wire(job, storage) {
  const value = packet(job.header, storage.get(job.files))
  check(value.digest === job.digest, 'Stored handoff has changed')
  return value
}

// Completed payloads are immutable. Keep only the fields used for routing and
// measurements in the hot row. Resolve the full record only on audit or correction.
export function finishJob(s, storage) {
  const j = s.current
  const {id,stage,round,actor,digest,offers,claim,execution,result} = j
  const sealed = storage.write(Buffer.from(JSON.stringify(j)))
  s.jobs.push({id,stage,round,actor,digest,offers,claim,execution,challenge:j.header.challenge,
    attempt:j.header.attempt,revision:j.header.revision,
    result:result && {id:result.id,execution:result.execution,digest:result.digest},sealed})
  s.current = null
}

export function expand(job, storage) {
  return job?.sealed ? JSON.parse(storage.read(job.sealed).toString('utf8')) : job
}

// One immutable offer at a time. Notices carry a capability reference, never the blind package.
// A late notice cannot initiate research after its offer was superseded.
export function reserve(s, at) {
  const job = s.current
  if (s.mode !== 'ACTIVE' || s.blocker || job.claim || at < job.due) return null
  const routes = s.routes[job.actor]
  const prior = job.offers.at(-1)
  if (prior) {
    if (prior.replaceable && !prior.closed) prior.closed='not-picked'
    if (!prior.closed) return null
    trace(s, at, 'RECONCILED', {offer:prior.id, reason:prior.closed})
  }
  const count = job.offers.length
  // A missed pickup invalidates one offer, not the route. Rotate fairly, then
  // back off between complete passes even when only one route is authorized.
  const preferred=Math.max(0,routes.indexOf(s.verified[job.actor]?.route))
  const route = routes[((job.routeStart??preferred)+count) % routes.length]
  const offer = {id:key(), route, created:at, recovery:count > 0 || !!job.header.amendment}
  job.offers.push(offer)
  // If all alternatives failed, allow a previously slow monitor more time.
  const misses=job.offers.filter(o=>o.route===route && o.closed==='not-picked').length
  job.due = Math.min(at + s.pickupMs*2**Math.min(5,misses), s.deadline)
  trace(s, at, 'OFFER_RESERVED', {route, offer:offer.id})
  return notice(s)
}

export function notice(s) {
  const j = s.current, o = j?.offers.at(-1)
  if (!o) return null
  return {project:s.project, run:s.run, job:j.id, actor:j.actor, route:o.route,
    offer:o.id, until:j.newWork ? s.cutoff:s.deadline, digest:j.digest,...(s.protocol&&{protocol:s.protocol}),
    ...(j.header.projectRound&&{projectRound:j.header.projectRound})}
}

export function matches(s, ticket) {
  const current = notice(s)
  return current && Object.entries(current).every(([k, v]) => ticket?.[k] === v)
}

export function owns(s, ticket) {
  return matches(s, ticket) && s.current.claim && ticket.token === s.current.claim.token
}

export function scheduleRecovery(s, at, cause, immediate=false) {
  const j = s.current
  const factor = 2 ** Math.min(4, Math.floor((j.offers.length+j.header.attempt-1) / s.routes[j.actor].length))
  const firstMiss=!j.claim && j.header.attempt===1 && j.offers.length===s.routes[j.actor].length &&
    j.offers.some(o=>o.closed==='not-picked' || o.replaceable)
  // Give a slow sole receiver one extra pickup window on the first miss.
  // Subsequent passes keep exponential backoff to avoid repeated mail.
  const delay=firstMiss ? Math.min(s.pickupMs,s.recoveryMs) : Math.min(s.recoveryMs * factor,900000)
  j.due = immediate ? at : Math.min(s.deadline,at+delay)
  // A new Doc can be empty on creation. If a previously scheduled read was
  // very early, allow one check after the writer has had time to finish.
  const staged=j.offers.at(-1)?.staged
  const previewDue=candidateDue(s)
  if(previewDue!==null&&at<previewDue)j.due=previewDue
  else{
    if(cause==='uncertain'&&staged?.candidate&&staged.attempted===undefined&&at-staged.at<60000)
      j.due=Math.min(j.due,at+10000)
    else if(cause==='uncertain'&&staged?.writingAt!==undefined&&at-staged.writingAt<180000)
      j.due=Math.min(j.due,at+15000)
    else if(cause==='uncertain'&&staged?.seenAt!==undefined&&at-staged.seenAt<15000)
      j.due=Math.min(j.due,at+20000)
    if(s.protocol===2&&!s.settlementVersion&&staged?.preview&&!staged.capture){
      const due=staged.preview.at+quietMs(staged.preview.defect||staged.preview.editing)
      j.due=Math.max(j.due,Math.min(j.newWork?s.cutoff:s.deadline,due))
    }
  }
  trace(s, at, 'RECOVERY_DUE', {cause, due:j.due})
}

export function retryClosed(s,at,storage,policy,cause) {
  const j=s.current
  j.superseded='rerun'
  finishJob(s,storage)
  const original=j.header.amendment
  const amend=original?.original && !j.stage.endsWith('Check') ? {...original,retried:j.id} :
    {kind:'rerun',job:j.id,reason:'The prior client returned no usable result. Repeat the assigned action only.'}
  enqueue(s,policy,j.stage,at,1,j.header.attempt+1,amend)
  const routes=s.routes[j.actor]
  s.current.routeStart=(routes.indexOf(j.claim.route)+1)%routes.length
  scheduleRecovery(s,at,cause,s.current.routeStart!==0)
}

export function processResult(s, at, storage, policy) {
  const j = s.current, result = j?.result
  if (s.mode !== 'ACTIVE' || s.blocker || !result) return false
  storage.verify(result.files)
  const data = JSON.parse(storage.read(result.dataSha).toString('utf8'))
  const record = {id:j.id, data, files:result.files, digest:result.digest}
  let next, advance, hold, recheck
  let repair = result.repair
  if (!repair) {
    try {
      if (j.stage === 'hostCheck' || j.stage === 'peerCheck') {
        if((s.autoRepair||s.protocol)&&typeof data.hold==='string'&&data.hold.trim())hold=data.hold
        else{
          requireEvidence(data.challenge === j.header.challenge, 'Challenge mismatch')
          s.verified[j.actor] = {at, route:j.claim.route, execution:result.execution}
          next = j.stage === 'hostCheck' ? 'peerCheck' : policy.first
        }
      } else {
        check(s.verified.host && s.verified.peer, 'Both capabilities must be proven')
        const checked = evaluation(s.log, j, policy, storage.read, data)
        if (checked) {
          trace(s, at, 'FINDINGS_CHECKED', checked)
          if (checked.statuses.some(x => x.state !== 'closed')) {
            hold = policy.repeatsRevision?.(s.work, j.stage, record)
              ? 'This revision repeats an earlier submission. The objection remains unresolved.'
              : checked.statuses.some(x => x.state === 'open')
                ? 'The revision leaves one or more verified issues unresolved.'
                : 'The revision introduces a new verified issue.'
          }
        }
        if (!hold) {
          const draft=structuredClone(s.work)
          ;({next,advance,hold,recheck} = policy.consume(draft, j.stage, s.round, s.cap, record,j.header))
          s.work=draft
        }
      }
    } catch (error) {
      if (!(error instanceof EvidenceError)) throw error
      repair=error.message
    }
  }
  if (repair) {
    const probe=j.stage==='hostCheck' || j.stage==='peerCheck'
    if (probe && !s.autoRepair && !s.protocol && (!result.repair || j.header.amendment?.kind==='repair')) {
      trace(s,at,'PROBE_FAILED')
      retryClosed(s,at,storage,policy,'challenge')
      return true
    }
    const fault=s.protocol===2?policy.repairIdentity?.(j,repair,storage.read):undefined
    const sequence=packageRetry(s,j,at,fault)
    if (sequence) {
      const original=result.repair ? result.files[0] :
        {sha256:result.dataSha,size:storage.read(result.dataSha).length}
      const reason=policy.repairAdvice?.(j.header,repair,sequence)??repair
      trace(s,at,'REPAIR_DUE',{reason:repair,...(fault&&{fault}),...(s.autoRepair&&{stage:j.stage,round:j.round,sequence})})
      j.superseded='repair'
      finishJob(s,storage)
      enqueue(s,policy,j.stage,at,j.header.revision+1,j.header.attempt,
        {kind:'repair',job:j.id,reason,original,files:result.repair?[]:result.files,
          ...(result.reusable&&{reusable:true}),...(s.autoRepair&&{sequence,prior:result.digest})})
      return true
    }
    hold='The requested amendment did not restore a verifiable package'
  }
  if (hold) {
    s.mode = 'HOLD'
    s.hold = hold
    if(recheckAllowed(s,recheck,at,id=>expand(s.jobs.find(x=>x.id===id),storage)))s.recheck=recheck
    else if(s.autoRepair&&(recheck||repair))trace(s,at,'RECOVERY_LIMIT',{round:s.round,stage:j.stage})
    trace(s, at, 'HOLD')
    return true
  }
  // This transition and the next intent are part of the same SQLite commit.
  j.finished = at
  trace(s, at, advance ? 'ACCEPTED' : 'PROCESSED')
  finishJob(s, storage)
  if (!next) {
    s.mode = 'COMPLETE'
    trace(s, at, 'COMPLETE')
    return true
  }
  if (advance) {
    check(s.round < s.cap, 'Round cap reached')
    s.round++
  }
  enqueue(s, policy, next, at)
  s.mode = mode(s, at)
  return true
}
