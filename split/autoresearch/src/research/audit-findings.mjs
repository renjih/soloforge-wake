// Audit durable batched referral bindings and FINDINGS_CHECKED transitions.
import {packet, requireThat as check, sha256} from '../../../wake/files.mjs'
import {evaluation} from './findings.mjs'
import {recheckAllowed} from './repair.mjs'

const SHA256_RE = /^[a-f0-9]{64}$/
const STAGE_ORDER = ['plan', 'answer', 'review', 'reverse', 'decide']
const TARGET_SLOTS = {
  review: ['plan', 'answer'],
  decide: ['plan', 'answer', 'review', 'reverse']
}
const PROCESSING_EVENTS = new Set(['PROCESSED', 'ACCEPTED', 'REPAIR_DUE', 'HOLD'])
const REVISION_AMENDMENT_KEYS = new Set(['kind', 'job', 'reason', 'prior', 'original', 'files', 'retried', 'locked'])
const reportRoot = slot => (slot === 'plan' || slot === 'answer') ? 'solution/' : 'review/'
const onHold = data => typeof data?.hold === 'string' && !!data.hold.trim()
const isLeakedReferralFile = name =>
  name.startsWith('referral/') ||
  name.startsWith('review/referral/') ||
  name.startsWith('decide/referral/') ||
  name.startsWith('amendment/files/referral/') ||
  name.startsWith('amendment/locked/referral/')

function deepEqual(a, b) {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  const ka = Object.keys(a), kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (const k of ka) if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false
  return true
}

function readBytes(read, sha) {
  check(typeof read === 'function', 'Missing artifact reader for findings audit')
  check(typeof sha === 'string' && SHA256_RE.test(sha), 'Invalid object reference')
  const raw = read(sha)
  check(raw instanceof Uint8Array, 'Missing artifact bytes')
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
  check(sha256(buf) === sha, 'Corrupt artifact bytes')
  return buf
}

function readJson(read, sha) {
  return JSON.parse(readBytes(read, sha).toString('utf8'))
}

function materialize(manifest, read) {
  check(Array.isArray(manifest), 'Invalid file manifest')
  return manifest.map(entry => {
    const bytes = readBytes(read, entry.sha256)
    check(bytes.length === entry.size, 'Artifact size mismatch')
    const text = bytes.toString('utf8')
    return {
      name: entry.name,
      ...(Buffer.from(text, 'utf8').equals(bytes) && !text.includes('\0')
        ? {text}
        : {base64: bytes.toString('base64')})
    }
  })
}

function reconstructRequest(j, read) {
  const req = packet(j.header, materialize(j.files, read))
  check(req.digest === j.digest, 'Stored request digest mismatch')
  return req
}

export function isMarkedFindingJob(j) {
  const h = j?.header
  return h?.protocol === 2 && h.autoRepair === true && h.actor === 'host' &&
    (h.stage === 'review' || h.stage === 'decide') && h.details?.findingLimit === 2
}

export function validateFindingItems(items, candidates, slot, target, read) {
  check(Array.isArray(items) && items.length >= 1 && items.length <= 2, 'Invalid referral findings items')
  check(Number.isSafeInteger(candidates) && candidates >= items.length && candidates <= 2,
    'Invalid referral findings candidates')
  const expectedName = reportRoot(slot) + 'report.md'
  const files = target?.result?.files
  check(Array.isArray(files), 'Missing referral target files')
  const reportFile = files.find(f => f.name === expectedName)
  check(reportFile && SHA256_RE.test(reportFile.sha256), 'Missing target report for findings')
  let lineCount
  if (typeof read === 'function') {
    lineCount = readBytes(read, reportFile.sha256).toString('utf8').split('\n').length
  }
  for (const item of items) {
    check(item && typeof item === 'object' && !Array.isArray(item), 'Invalid finding item')
    check(typeof item.focus === 'string' && item.focus.length > 0 && item.focus !== 'none',
      'Invalid finding focus')
    const loc = item.location
    check(loc && typeof loc === 'object' && !Array.isArray(loc) &&
      Object.keys(loc).length === 3 &&
      loc.name === expectedName &&
      loc.sha256 === reportFile.sha256 &&
      Number.isSafeInteger(loc.line) && loc.line >= 1 &&
      (lineCount === undefined || loc.line <= lineCount),
      'Invalid finding location')
    const ev = item.evidence
    check(ev && typeof ev === 'object' && !Array.isArray(ev) &&
      typeof ev.id === 'string' && SHA256_RE.test(ev.id),
      'Invalid finding evidence')
  }
}

function checkAmendmentClean(j) {
  const a = j.header.amendment
  check(a && typeof a === 'object' && !Array.isArray(a) &&
    Object.keys(a).every(k => REVISION_AMENDMENT_KEYS.has(k)),
    'Private finding metadata leaked into author amendment')
  check(!j.files.some(f => isLeakedReferralFile(f.name)),
    'Referral attachment leaked into author files')
}

function verifyMarkedSource(source, policy, read, cache) {
  if (cache.has(source.id)) return cache.get(source.id)
  const r = source.result
  check(r && !r.repair, 'Marked referral source is incomplete or repaired')
  const data = readJson(read, r.dataSha)
  if (typeof policy?.matchesOriginal === 'function') {
    check(r.original, 'Missing referral original')
    const request = reconstructRequest(source, read)
    const origBytes = readBytes(read, r.original.sha256)
    check(origBytes.length === r.original.size, 'Invalid original size')
    const files = materialize(r.files, read)
    let rawData = data
    let rawFiles = files
    if (!onHold(data) && data.verification) {
      const {verification: _v, ...rest} = data
      rawData = rest
      rawFiles = files.slice(0, -1)
    }
    const receipt = {...r, original: {...r.original, bytes: origBytes}, data: rawData, files: rawFiles}
    check(policy.matchesOriginal(request, receipt, source.claim.offer),
      'Stored referral differs from original submission')
  }
  const entry = {data, r}
  cache.set(source.id, entry)
  return entry
}

function verifyTargetDependencies(s, source, slot, target, read) {
  check(target && target.stage === slot && target.round === source.round &&
    target.result && !target.result.repair && target.finished !== undefined &&
    target.finished <= source.created && !target.superseded,
    'Unbound referral target')
  const expectedFiles = target.result.files
    .filter(f => !(slot === 'plan' && s.protocol === 2 && f.name === 'solution/data/holdout.json'))
    .map(f => ({name: slot + '/' + f.name, size: f.size, sha256: f.sha256}))
  const actualFiles = source.files
    .filter(f => f.name.startsWith(slot + '/'))
    .map(({name, size, sha256: hash}) => ({name, size, sha256: hash}))
  check(deepEqual(actualFiles, expectedFiles), 'Referral target files differ from source dependencies')
  const targetData = readJson(read, target.result.dataSha)
  let expectedDetail = targetData
  if (s.protocol === 2 && targetData.verification?.withheld) {
    const {withheld: _w, ...verification} = targetData.verification
    expectedDetail = {...targetData, verification}
  }
  check(deepEqual(source.header.details[slot], expectedDetail),
    'Referral target data differs from source dependencies')
  return targetData
}

function expectedRecheckFromPolicy(s, source, data, slot, target, targetData, repeated, policy) {
  if (typeof policy?.consume !== 'function') return null
  const work = {
    withheld: s.protocol === 2,
    active: {
      [slot]: {id: target.id, data: targetData, files: target.result.files, digest: target.result.digest}
    },
    ...(repeated && {revisions: {[slot]: ['prior']}})
  }
  const record = {id: source.id, data, files: source.result.files, digest: source.result.digest}
  const step = policy.consume(work, source.stage, source.round, s.cap, record, source.header)
  check(step && typeof step === 'object' && step.recheck, 'Unable to reproduce referral request')
  return step.recheck
}

function verifyMarkedReferral(s, source, proposal, active, revisedSlots, policy, read, verifiedSources) {
  const {data, r} = verifyMarkedSource(source, policy, read, verifiedSources)
  const slot = proposal.slot
  check(TARGET_SLOTS[source.stage]?.includes(slot), 'Invalid referral target slot')
  const activeTarget = active.get(slot)
  check(activeTarget && activeTarget.id === proposal.target && activeTarget.round === source.round,
    'Referral target is not the active author slot')
  const targetData = verifyTargetDependencies(s, source, slot, activeTarget, read)

  if (data.recheck) {
    check(onHold(data) && data.recheck === slot && data.focus === proposal.focus,
      'Revision differs from the actual review')
    const hasItems = data.items !== undefined || data.candidates !== undefined
    const hasReferralFile = r.files.some(f => f.name.startsWith('referral/'))
    check(hasItems === hasReferralFile, 'Mismatch between referral attachment and stored findings')
    if (hasItems) {
      validateFindingItems(data.items, data.candidates, slot, activeTarget, read)
      const first = data.items[0]
      check(data.focus === first.focus && data.location &&
        data.location.line === first.location.line &&
        reportRoot(slot) + data.location.name === first.location.name,
        'Revision differs from the actual review')
      check(deepEqual(proposal.items, data.items), 'Referral items differ from source review')
      check(proposal.candidates === data.candidates, 'Referral candidates differ from source review')
      check(deepEqual(proposal.location, first.location), 'Revision differs from the actual review')
    } else {
      check(proposal.items === undefined && proposal.candidates === undefined,
        'Unexpected findings on single-item referral')
      check(data.location
        ? proposal.location?.line === data.location.line &&
          proposal.location.name === reportRoot(slot) + data.location.name
        : !proposal.location,
        'Revision differs from the actual review')
    }
    const repeated = s.protocol === 2 && revisedSlots.has(slot)
    const expected = expectedRecheckFromPolicy(s, source, data, slot, activeTarget, targetData, repeated, policy)
    if (expected) {
      check(expected.job === proposal.target && expected.slot === proposal.slot &&
        expected.focus === proposal.focus && deepEqual(expected.location, proposal.location) &&
        deepEqual(expected.items, proposal.items) && expected.candidates === proposal.candidates,
        'Referral differs from verified policy output')
    }
    return {expected, hasItems}
  }

  check(source.stage === 'decide' && !onHold(data) && data.verdict === 'accept',
    'Missing outlier decision')
  check(data.items === undefined && data.candidates === undefined &&
    proposal.items === undefined && proposal.candidates === undefined &&
    !proposal.location && proposal.focus === 'implementation',
    'Invalid outlier referral')
  return {expected: null, hasItems: false}
}

export function auditFindings(s, jobs, policy, read) {
  const nextJob = new Map()
  let prev = null
  let hasMarkedReferralFile = false
  for (const j of jobs.values()) {
    if (j.header.details?.findingLimit !== undefined) {
      check(isMarkedFindingJob(j), 'Invalid finding limit marker')
    }
    if (j.actor === 'peer' && j.header.protocol === 2 && j.header.autoRepair === true) {
      check(!j.files.some(f => isLeakedReferralFile(f.name)),
        'Referral attachment leaked into peer request')
      const rev = j.header.details?.review
      check(!rev || (rev.items === undefined && rev.candidates === undefined &&
        rev.findingLimit === undefined && rev.findings === undefined),
        'Private finding metadata leaked into peer request')
    }
    if (isMarkedFindingJob(j) && j.result?.files?.some(f => f.name.startsWith('referral/'))) {
      hasMarkedReferralFile = true
    }
    if (prev) nextJob.set(prev.id, j)
    prev = j
  }

  const pendingRecheckHasFindings = s.recheck?.items !== undefined || s.recheck?.candidates !== undefined
  const pendingMarkedRecheck = Boolean(s.recheck && isMarkedFindingJob(s.current))
  if (s.recheck) {
    check(['HOLD', 'EXPIRED', 'STOPPED'].includes(s.mode), 'Unexpected pending recheck')
    if (pendingRecheckHasFindings) {
      check(isMarkedFindingJob(s.current), 'Unexpected findings in pending recheck')
    }
  }

  let hasFindingsChecked = false
  let hasBatchedRecheck = false
  let hasMarkedRecheck = false
  for (const e of s.log) {
    if (e.event === 'FINDINGS_CHECKED') hasFindingsChecked = true
    if (e.event === 'AUTO_RECHECK') {
      const source = jobs.get(e.job)
      if (e.items !== undefined || e.candidates !== undefined) {
        check(isMarkedFindingJob(source), 'Unexpected findings on unmarked job')
        hasBatchedRecheck = true
      }
      if (isMarkedFindingJob(source)) hasMarkedRecheck = true
    }
  }

  const needsFindingsAudit = hasFindingsChecked || hasBatchedRecheck || hasMarkedRecheck ||
    pendingRecheckHasFindings || pendingMarkedRecheck || hasMarkedReferralFile
  if (!needsFindingsAudit) return

  check(typeof read === 'function', 'Missing artifact reader for findings audit')
  check(typeof policy?.matchesOriginal === 'function', 'Missing original matcher')
  if (hasFindingsChecked || hasBatchedRecheck || pendingRecheckHasFindings) {
    check(typeof policy?.assessFindings === 'function', 'Missing findings assessor')
  }

  const active = new Map()
  const revisedSlots = new Set()
  const batchedSlots = new Set()
  const autoRecheckByJob = new Map()
  const checkedJobs = new Set()
  const processedJobs = new Set()
  const blockedProgressJobs = new Set()
  const verifiedSources = new Map()
  const lastHoldByJob = new Map()
  const lastRestoredByJob = new Map()
  const history = {autoRepair: s.autoRepair, protocol: s.protocol, cutoff: s.cutoff, log: []}

  for (let i = 0; i < s.log.length; i++) {
    const e = s.log[i]

    if (e.event === 'REVIEW_RESTORED') {
      lastRestoredByJob.set(e.job, e)
      continue
    }

    if (e.event === 'OPERATOR_REVISION') {
      history.log.push(e)
      continue
    }

    if (e.event === 'AUTO_RECHECK') {
      const source = jobs.get(e.job)
      check(source?.result && source.round === e.round && e.at >= source.result.received && e.at < s.cutoff,
        'Invalid automatic revision origin')
      if (isMarkedFindingJob(source)) {
        const {expected, hasItems} = verifyMarkedReferral(
          s, source, e, active, revisedSlots, policy, read, verifiedSources
        )
        const superseded = s.log[i + 1]
        check(superseded?.event === 'SUPERSEDED' && superseded.job === e.job &&
          superseded.target === e.target && superseded.kind === 'revision' && superseded.at === e.at,
          'Missing superseded event for automatic revision')
        const successor = nextJob.get(source.id)
        check(successor && successor.header.amendment?.kind === 'revision' &&
          successor.header.amendment.job === e.target && successor.created === e.at,
          'Missing revision successor')
        if (expected) {
          check(successor.header.amendment.reason === expected.reason,
            'Revision guidance differs from policy')
        }
        checkAmendmentClean(successor)
        let cur = successor
        while (true) {
          const nxt = nextJob.get(cur.id)
          if (!nxt || nxt.header.amendment?.retried !== cur.id) break
          if (expected) {
            check(nxt.header.amendment.reason === expected.reason,
              'Retried revision guidance differs from policy')
          }
          checkAmendmentClean(nxt)
          cur = nxt
        }
        if (hasItems) batchedSlots.add(`${e.round}:${e.slot}`)
      }
      autoRecheckByJob.set(e.job, e)
      history.log.push(e)
      continue
    }

    if (e.event === 'FINDINGS_CHECKED') {
      const j = jobs.get(e.job)
      check(j && j.result, 'Orphaned findings check')
      check(!checkedJobs.has(j.id), 'Duplicate findings check')
      checkedJobs.add(j.id)

      const next1 = s.log[i + 1]
      let transition = null
      let hasRecoveryLimit = false
      if (next1 && PROCESSING_EVENTS.has(next1.event) && next1.job === j.id && next1.at === e.at) {
        transition = next1
      } else if (next1 && next1.event === 'RECOVERY_LIMIT' && next1.job === j.id && next1.at === e.at &&
        s.log[i + 2]?.event === 'HOLD' && s.log[i + 2].job === j.id && s.log[i + 2].at === e.at) {
        transition = s.log[i + 2]
        hasRecoveryLimit = true
      }
      check(transition, 'Unbound findings check transition')
      check(Number.isSafeInteger(e.at) && e.at >= j.result.received && e.at >= j.created && e.at < s.deadline,
        'Invalid findings check timestamp')

      const expected = evaluation(s.log.slice(0, i), j, policy, read)
      check(expected !== null && expected !== undefined &&
        Array.isArray(expected.statuses) && expected.statuses.length > 0,
        'Unexpected findings check')
      check(deepEqual(e, {at: transition.at, event: 'FINDINGS_CHECKED', job: j.id, ...expected}),
        'Findings check differs from evaluation')

      const refEvent = autoRecheckByJob.get(e.referral)
      check(refEvent && Array.isArray(refEvent.items) && refEvent.items.length > 0 &&
        refEvent.round === e.round && refEvent.slot === e.slot &&
        refEvent.target === e.target && refEvent.at <= j.created && refEvent.at <= e.at,
        'Findings check unbound to batched referral')

      const hasOpenOrNew = expected.statuses.some(x => x.state !== 'closed')
      if (hasOpenOrNew) {
        check(transition.event === 'HOLD' && !hasRecoveryLimit,
          'Impossible progress with open or new findings')
        check(j.finished === undefined, 'Finished job despite open or new findings')
        blockedProgressJobs.add(j.id)
      } else if (transition.event === 'PROCESSED' || transition.event === 'ACCEPTED') {
        check(j.finished === e.at, 'Findings check timestamp differs from finish time')
      }
      continue
    }

    if (PROCESSING_EVENTS.has(e.event)) {
      const j = jobs.get(e.job)
      check(j && j.result, 'Processing event without result')
      check(Number.isSafeInteger(e.at) && e.at >= j.result.received && e.at < s.deadline,
        'Invalid processing event timestamp')
      check(!processedJobs.has(j.id), 'Duplicate processing event')
      processedJobs.add(j.id)

      if (e.event === 'REPAIR_DUE') history.log.push(e)
      if (e.event === 'HOLD') lastHoldByJob.set(j.id, e)

      if (!checkedJobs.has(j.id)) {
        if (batchedSlots.has(`${j.round}:${j.stage}`)) {
          const prev1 = i > 0 ? s.log[i - 1] : null
          const startIdx = (e.event === 'HOLD' && prev1?.event === 'RECOVERY_LIMIT' &&
            prev1.job === j.id && prev1.at === e.at) ? i - 1 : i
          const expected = evaluation(s.log.slice(0, startIdx), j, policy, read)
          check(expected === null || expected === undefined, 'Missing findings check')
        }
      } else {
        const prev1 = i > 0 ? s.log[i - 1] : null
        const prev2 = i > 1 ? s.log[i - 2] : null
        const matched = (prev1?.event === 'FINDINGS_CHECKED' && prev1.job === j.id && prev1.at === e.at) ||
          (e.event === 'HOLD' && prev1?.event === 'RECOVERY_LIMIT' && prev1.job === j.id && prev1.at === e.at &&
            prev2?.event === 'FINDINGS_CHECKED' && prev2.job === j.id && prev2.at === e.at)
        check(matched, 'Misplaced findings check')
      }

      if (e.event === 'PROCESSED') {
        check(!blockedProgressJobs.has(j.id), 'Impossible progress with open or new findings')
        check(j.finished === e.at && !j.superseded && s.current?.id !== j.id,
          'Processed event contradicts job state')
        if (!j.stage.endsWith('Check')) active.set(j.stage, j)
      } else if (e.event === 'ACCEPTED') {
        check(!blockedProgressJobs.has(j.id), 'Impossible progress with open or new findings')
        check(j.finished === e.at && !j.superseded && s.current?.id !== j.id,
          'Accepted event contradicts job state')
        active.clear()
        revisedSlots.clear()
      } else if (e.event === 'REPAIR_DUE') {
        check(j.finished === undefined && j.superseded === 'repair' && s.current?.id !== j.id,
          'Repair event contradicts job state')
      } else if (e.event === 'HOLD') {
        check(j.finished === undefined && (s.current?.id === j.id || Boolean(j.superseded)),
          'Hold event contradicts job state')
        if (!blockedProgressJobs.has(j.id) && !j.result.repair &&
          ['review', 'reverse', 'decide'].includes(j.stage)) {
          const data = readJson(read, j.result.dataSha)
          if (!onHold(data) && data.verdict === 'dispute') active.set(j.stage, j)
        }
      }
      continue
    }

    if (e.event === 'SUPERSEDED') {
      const target = jobs.get(e.target)
      check(target, 'Orphaned superseded event')
      if (target.stage.endsWith('Check')) {
        check(deepEqual(e.invalidated, []), 'Invalid superseded invalidated list')
      } else {
        if (s.protocol === 2 && e.kind === 'revision' && active.get(target.stage)?.id === target.id) {
          revisedSlots.add(target.stage)
        }
        const idx = STAGE_ORDER.indexOf(target.stage)
        check(idx >= 0, 'Invalid superseded stage')
        const keepAnswer = target.stage === 'plan' && e.kind === 'revision' && active.has('answer')
        const expectedInvalidated = []
        for (const stage of STAGE_ORDER.slice(idx)) {
          if (stage === 'answer' && keepAnswer) continue
          const act = active.get(stage)
          if (act) expectedInvalidated.push(act.id)
        }
        check(deepEqual(e.invalidated, expectedInvalidated), 'Invalid superseded invalidated list')
        for (const stage of STAGE_ORDER.slice(idx)) {
          if (stage === 'answer' && keepAnswer) continue
          active.delete(stage)
        }
      }
    }
  }

  for (const j of jobs.values()) {
    if (!j.result) continue
    const mustBeProcessed = j.finished !== undefined || j.superseded !== undefined ||
      s.current?.id !== j.id || s.mode === 'HOLD' || typeof s.hold === 'string'
    if (mustBeProcessed) {
      check(processedJobs.has(j.id), 'Missing processing event for result')
    }
  }

  for (const id of blockedProgressJobs) {
    const j = jobs.get(id)
    check(s.work.active?.[j.stage]?.id !== id, 'Blocked findings job cannot be active')
    check(!s.work.accepted.some(row => row.records?.[j.stage] === id), 'Blocked findings job cannot be accepted')
    if (s.current?.id === id) {
      check(!s.recheck, 'Blocked findings hold cannot carry a recheck')
      check(['HOLD', 'EXPIRED', 'STOPPED'].includes(s.mode), 'Invalid mode after blocked findings hold')
    }
  }

  if (s.recheck && isMarkedFindingJob(s.current)) {
    const recheckAt = lastRestoredByJob.get(s.current.id)?.at ?? lastHoldByJob.get(s.current.id)?.at
    check(Number.isSafeInteger(recheckAt), 'Missing hold event for pending recheck')
    const proposal = {
      target: s.recheck.job,
      slot: s.recheck.slot,
      focus: s.recheck.focus,
      location: s.recheck.location,
      ...(s.recheck.items !== undefined && {items: s.recheck.items}),
      ...(s.recheck.candidates !== undefined && {candidates: s.recheck.candidates})
    }
    const {expected} = verifyMarkedReferral(
      s, s.current, proposal, active, revisedSlots, policy, read, verifiedSources
    )
    if (expected) {
      check(deepEqual(s.recheck, expected), 'Pending recheck differs from verified policy output')
    }
    history.round = s.current.round
    check(recheckAllowed(history, s.recheck, recheckAt, id => jobs.get(id)),
      'Pending recheck exceeds recovery allowance')
  }

  for (const j of jobs.values()) {
    if (!isMarkedFindingJob(j) || !j.result || j.result.repair || verifiedSources.has(j.id)) continue
    if (j.result.files.some(f => f.name.startsWith('referral/'))) {
      const {data} = verifyMarkedSource(j, policy, read, verifiedSources)
      if (onHold(data) && data.recheck) {
        check(data.items !== undefined && data.candidates !== undefined, 'Missing parsed findings on referral')
      }
    }
  }
}
