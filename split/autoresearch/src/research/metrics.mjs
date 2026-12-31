import {finalModes} from './flow.mjs'
import {repairCounts} from './repair.mjs'

// Nearest-rank percentiles. A final output proves execution, never its start time.
export function distribution(numbers) {
  const values = [...numbers].sort((a,b) => a - b)
  const n = values.length
  return {samples:n, medianMs:n ? (values[(n-1)>>1] + values[n>>1])/2 : null,
    p95Ms:n ? values[Math.ceil(n*0.95)-1] : null, maxMs:values.at(-1) ?? null}
}

const duration = (a, b) => Number.isSafeInteger(a) && Number.isSafeInteger(b) && b >= a ? b - a : null

function settlementMetrics(s) {
  let captures = 0, confirmed = 0, reopened = 0, unknownStarts = 0, earlyStarts = 0
  const late = [], providerRead = [], sourceRead = []
  for (const item of s.log) {
    if (item.event === 'FILE_CAPTURED') {
      captures++
      const {rereadStartedAt: start, rereadCompletedAt: end, due} = item
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(due)) unknownStarts++
      else if (start < due) earlyStarts++
      else late.push(start - due)
      const readMs = duration(start, end)
      if (readMs !== null) providerRead.push(readMs)
    } else if (item.event === 'SOURCE_CONFIRMED') {
      confirmed++
      const readMs = duration(item.sourceReadStartedAt, item.sourceReadCompletedAt)
      if (readMs !== null) sourceRead.push(readMs)
    } else if (item.event === 'SOURCE_REOPENED') {
      reopened++
    }
  }
  return {
    captures, confirmed, reopened, unknownStarts, earlyStarts,
    lateMs: distribution(late),
    providerReadMs: distribution(providerRead),
    sourceReadMs: distribution(sourceRead)
  }
}

function wakeSamples() {
  return Object.fromEntries(['normal','recovery'].map(k=>[k,{values:[],unknown:0,unanswered:0}]))
}
function summarizeSamples(samples) {
  return Object.fromEntries(Object.entries(samples).map(([k,{values,...rest}])=>
    [k,{...distribution(values),...rest}]))
}

export function metrics(s, counts, terminal, jobs=s.current ? [...s.jobs,s.current] : s.jobs) {
  const groups=wakeSamples(), byActor={host:wakeSamples(),peer:wakeSamples()}
  const clients = {normal: [], recovery: []}
  const markerTimes={normal:[], recovery:[]}
  const notPicked={normal:0, recovery:0}
  const dispatch=new Map(), awards=new Map()
  const observations=Object.fromEntries(['configured','subscribed','delivered','event','client-ready',
    'confirmation','auth-required','dead-letter','offline','unavailable','unknown'].map(type=>[type,0]))
  for (const item of s.log) {
    if (item.event==='SIGNAL' && item.type==='marker-dispatch') dispatch.set(item.offer,item.at)
    if (item.event==='PICKUP') awards.set(item.offer,item.at)
    if (item.event==='SIGNAL' && Object.hasOwn(observations,item.type)) observations[item.type]++
    if (item.event==='WATCH_CONFIRMED') observations.subscribed++
    if (item.event==='WATCH_OBSERVED' && item.type==='change') observations.event++
  }
  let notifications = 0, executions = 0, results = 0, timedStarts=0
  const pickups=s.log.filter(item=>item.event==='PICKUP').length
  for (const job of jobs) {
    for (const offer of job.offers) {
      if (offer.delivery) notifications++
      const key = offer.recovery ? 'recovery' : 'normal'
      // A server-side claim includes transport and monitor delay. Neither
      // it nor a successful mail request proves the start of a model turn.
      if (dispatch.has(offer.id)) {
        if (awards.has(offer.id)) markerTimes[key].push(awards.get(offer.id)-dispatch.get(offer.id))
        else if (offer.closed || terminal) notPicked[key]++
      }
      if (Number.isSafeInteger(offer.triggerAt) && offer.clientReadyAt>=offer.triggerAt)
        clients[key].push(offer.clientReadyAt-offer.triggerAt)
      const used = job.claim?.offer === offer.id
      const result = used && job.result
      const start = used ? job.execution?.startedAt : null
      if (result) results++
      const executed=used && (job.execution || result)
      if (executed) executions++
      if (Number.isSafeInteger(start)) timedStarts++
      for (const group of [groups[key],byActor[job.actor][key]]) {
        if (executed) {
          if (Number.isSafeInteger(start) && Number.isSafeInteger(offer.triggerAt) && start >= offer.triggerAt)
            group.values.push(start - offer.triggerAt)
          else group.unknown++
        } else if (offer.closed || terminal) group.unanswered++
      }
    }
  }
  const latency=summarizeSamples(groups)
  const latencyByActor={host:summarizeSamples(byActor.host),peer:summarizeSamples(byActor.peer)}
  const clientObservation=Object.fromEntries(Object.entries(clients).map(([k,v])=>[k,distribution(v)]))
  const markerToPickup=Object.fromEntries(Object.entries(markerTimes).map(([k,v])=>[k,
    {...distribution(v),unanswered:notPicked[k]}]))
  return {communications:notifications + results, notifications, pickups, executions, results,
    observations,clientObservation,markerToPickup,timedStarts,latencyByActor,
    interruptions:s.log.filter(x=>x.event==='INTERRUPTED').length,
    ...counts, latency, corrections:s.corrections.length, quarantined:s.archive.length,
    ...(s.protocol===2 && s.settlementVersion===1 && {settlement:settlementMetrics(s)})}
}

export function summarize(s, policy, at) {
  const {project,run} = s, j = s.current, effective = s.mode
  const terminal = finalModes.has(effective)
  const jobs=s.current ? [...s.jobs,s.current] : s.jobs
  const counts=metrics(s, policy.counts(s.work,jobs), terminal,jobs)
  const live=s.environment==='member'
  return {project, run, mode:effective, environment:s.environment, binding:s.binding, round:s.round, cap:s.cap,
    ...(s.protocol&&{protocol:s.protocol}),
    assurance:live?'member-adapter':policy.certify?'offline-reproduction':'offline-protocol',
    memberEvidence:{communications:live?counts.communications:0,executions:live?counts.executions:0,
      timedStarts:live?counts.timedStarts:0,rawAnswerSubmissions:live?counts.rawAnswerSubmissions:0,
      originalAnswers:live?counts.originalAnswers:0,independent:live?counts.independent:0,
      crossReviews:live?counts.crossReviews:0,accepted:live?counts.accepted:0},
    deadline:s.deadline, cutoff:s.cutoff, revision:s.revision, verified:s.verified,
    ...(s.watch && {watch:s.watch}),
    stage:j?.stage ?? null, job:j?.id ?? null, actor:j?.actor ?? null, hold:s.hold ?? null,
    ...(s.blocker && {blocker:{code:s.blocker.code,client:s.blocker.client,job:s.blocker.job,
      ...(s.blocker.offer && {offer:s.blocker.offer}),at:s.blocker.at}}),
    recheckDue:effective==='HOLD' && !s.blocker && !!s.recheck && at<s.cutoff,
    ...(effective==='HOLD' && {amendable:s.blocker ? [] : [...new Set([...(policy.amendable?.(s.work)??[]),j.id])]}),
    route:j?.offers.at(-1)?.route ?? null, attempts:j?.offers.length ?? 0,
    phase:terminal ? 'CLOSED' : s.mode === 'HOLD' ? 'HOLD' : j?.result ? 'RECEIVED' :
      j?.execution ? 'EXECUTING' : j?.claim ? 'CLAIMED' : j?.offers.length ? 'OFFERED' : 'PENDING',
    due:effective === 'ACTIVE' ? Math.min(j.newWork && !j.claim ? s.cutoff:s.deadline, j.due) : null,
    ...(s.autoRepair&&{recovery:repairCounts(s)}),counts}
}
