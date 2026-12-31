// Offline before/after controller benchmark for batched review referrals.
// Uses actual simulated() with protocol 2, real SQLite, real QuickJS verifier
// and real export/replay verification. Virtual and monotonic timings are recorded separately.
import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'
import {simulated} from './repair-fixture.mjs'
import {
  B_FIXTURE,
  FIXED_LINE_A,
  FIXED_LINE_B,
  assertFixtureDigest,
  assertNoLeakage,
  createBatchScenario,
  verifyExported
} from './sfw-batch-fixture.mjs'

const roundMs = n => Number(Math.max(0, n).toFixed(3))

export async function measureBatch(options = {}) {
  assertFixtureDigest()
  const cleanup = []
  const t = {after: fn => cleanup.push(fn)}
  try {
    const scenario = createBatchScenario(options)
    const jobMonoStart = new Map()
    const jobMonoFinish = new Map()

    const f = simulated(t, {
      protocol: 2,
      edit: scenario.edit,
      alterHost: scenario.alterHost
    })

    const runStartMono = performance.now()
    let status
    let lastJob = null
    for (let step = 0; step < 120; step++) {
      const pre = f.db.status()
      const t0 = performance.now()
      if (pre.job && !jobMonoStart.has(pre.job)) jobMonoStart.set(pre.job, t0)
      status = await f.wake()
      const t1 = performance.now()
      if (lastJob && lastJob !== status.job && !jobMonoFinish.has(lastJob)) {
        jobMonoFinish.set(lastJob, t1)
      }
      if (status.job && !jobMonoStart.has(status.job)) jobMonoStart.set(status.job, t0)
      lastJob = status.job
      if (status.mode !== 'ACTIVE') {
        if (lastJob && !jobMonoFinish.has(lastJob)) jobMonoFinish.set(lastJob, t1)
        break
      }
      f.advance(Math.max(1, status.due - f.now()))
    }
    const runEndMono = performance.now()

    assert.equal(status.mode, 'COMPLETE')
    assert.equal(status.counts.accepted, 1)
    assert.equal(status.counts.crossReviews, 1)
    assert.equal(status.recovery.operatorRevisions, 0)
    assert.equal(new Set(f.sends).size, f.sends.length)

    assertNoLeakage(f.requests)

    const audit = f.db.audit()
    const allJobs = audit.jobs
    const jobById = new Map(allJobs.map(j => [j.id, j]))

    const acceptedAnswer = jobById.get(audit.work.accepted[0].records.answer)
    const acceptedReportFile = acceptedAnswer.result.files.find(x => x.name === B_FIXTURE.target_file)
    const acceptedReportText = f.db.bytes(acceptedReportFile.sha256).toString('utf8')
    assert(acceptedReportText.includes(FIXED_LINE_A), 'Accepted report must contain repaired Case A')
    assert(acceptedReportText.includes(FIXED_LINE_B), 'Accepted report must contain repaired Case B')

    const exportStartMono = performance.now()
    const exportCheck = verifyExported(f, {expectedAcceptances: 1, expectedPrograms: 4})
    const exportVerifyMonotonicMs = roundMs(performance.now() - exportStartMono)

    const sendsByStage = {}
    for (const id of f.sends) {
      const stage = id.split(':')[2]
      sendsByStage[stage] = (sendsByStage[stage] ?? 0) + 1
    }

    const hostJobs = allJobs.filter(j => j.actor === 'host')
    const hostByStage = {}
    for (const j of hostJobs) hostByStage[j.stage] = (hostByStage[j.stage] ?? 0) + 1
    const hostOffers = hostJobs.reduce((sum, j) => sum + j.offers.length, 0)
    const hostPickups = audit.log.filter(e => e.event === 'PICKUP' && jobById.get(e.job)?.actor === 'host').length

    const answerRevisions = allJobs.filter(j => j.stage === 'answer' && j.header.amendment?.kind === 'revision').length
    const followUpReviews = allJobs.filter(j => j.stage === 'review' && j.header.amendment?.kind === 'dependency').length
    const totalReviewJobs = allJobs.filter(j => j.stage === 'review').length

    const supersededJobs = allJobs.filter(j => j.superseded)
    const supersededByReason = {}
    for (const j of supersededJobs) {
      supersededByReason[j.superseded] = (supersededByReason[j.superseded] ?? 0) + 1
    }
    const supersededLog = audit.log.filter(e => e.event === 'SUPERSEDED')
    const supersededEvents = supersededLog.length

    const sourceReopened = audit.log.filter(e => e.event === 'SOURCE_REOPENED').length
    const dependencyReopenEvents = supersededLog.filter(e => (e.invalidated?.length ?? 0) > 0)
    const dependencyInvalidations = dependencyReopenEvents.reduce((sum, e) => sum + e.invalidated.length, 0)
    const autoRechecks = audit.log.filter(e => e.event === 'AUTO_RECHECK')

    const firstAnswer = allJobs.find(j => j.stage === 'answer' && j.header.revision === 1)
    const origReportSha = firstAnswer?.result?.files?.find(x => x.name === B_FIXTURE.target_file)?.sha256 ?? B_FIXTURE.sha256
    const recFindings = status.recovery?.findings ?? null
    const itemEvents = autoRechecks.filter(ev => Array.isArray(ev.items))
    const checkedEvents = audit.log.filter(e => e.event === 'FINDINGS_CHECKED')

    const verifiedKeys = new Set()
    for (const ev of itemEvents) {
      for (const item of ev.items) {
        if (!item || typeof item !== 'object') continue
        const loc = item.location
        const hasEvidence = item.evidence !== undefined && item.evidence !== null
        if (typeof item.focus === 'string' && (loc || hasEvidence)) {
          verifiedKeys.add(`${item.focus}|${loc?.name ?? ''}|${loc?.line ?? ''}|${loc?.sha256 ?? ''}`)
        }
      }
    }
    const verifiedFindings = typeof recFindings?.verified === 'number'
      ? recFindings.verified
      : itemEvents.length > 0
        ? verifiedKeys.size
        : null

    const latestChecked = checkedEvents.at(-1)
    let findingStatuses = {closed: null, open: null, new: null, reopened: null}
    if (Array.isArray(latestChecked?.statuses)) {
      findingStatuses = {closed: 0, open: 0, new: 0, reopened: 0}
      for (const entry of latestChecked.statuses) {
        if (Object.hasOwn(findingStatuses, entry?.state)) findingStatuses[entry.state]++
      }
    } else if (recFindings && typeof recFindings === 'object') {
      const src = recFindings.statuses && typeof recFindings.statuses === 'object' ? recFindings.statuses : recFindings
      findingStatuses = {
        closed: typeof src.closed === 'number' ? src.closed : null,
        open: typeof src.open === 'number' ? src.open : null,
        new: typeof src.new === 'number' ? src.new : null,
        reopened: typeof src.reopened === 'number' ? src.reopened : null
      }
    }

    const invalidatedReviewReverseIds = new Set()
    const heldReviewsSupersededIds = new Set()
    for (const e of supersededLog) {
      for (const id of e.invalidated ?? []) {
        const stage = jobById.get(id)?.stage ?? id.split(':')[2]
        if (stage === 'review' || stage === 'reverse') invalidatedReviewReverseIds.add(id)
      }
      if (e.job) {
        const stage = jobById.get(e.job)?.stage ?? e.job.split(':')[2]
        if (stage === 'review' && !invalidatedReviewReverseIds.has(e.job)) {
          heldReviewsSupersededIds.add(e.job)
        }
      }
    }

    let certifiedJobs = 0
    for (const j of allJobs) {
      if (!j.result || j.result.repair) continue
      const parsed = JSON.parse(f.db.bytes(j.result.dataSha).toString('utf8'))
      if (parsed.verification) certifiedJobs++
    }

    const roundtrips = autoRechecks.map((ev, index) => {
      const triggerReview = jobById.get(ev.job)
      const revisedAnswer = allJobs.find(
        j => j.stage === 'answer' && j.header.amendment?.kind === 'revision' && j.created === ev.at
      )
      const followUpReview = allJobs.find(
        j => j.stage === 'review' && j.header.amendment?.kind === 'dependency' && j.created >= (revisedAnswer?.finished ?? Infinity)
      )
      const answerEndAt = revisedAnswer?.finished ?? revisedAnswer?.result?.received ?? ev.at
      const reviewEndAt = followUpReview?.finished ?? followUpReview?.result?.received ?? answerEndAt
      const answerEndSource = revisedAnswer?.finished != null
        ? 'revisedAnswer.finished'
        : revisedAnswer?.result?.received != null
          ? 'revisedAnswer.result.received'
          : 'autoRecheck.at'
      const reviewEndSource = followUpReview?.finished != null
        ? 'followUpReview.finished'
        : followUpReview?.result?.received != null
          ? 'followUpReview.result.received'
          : 'answerEndAt'
      const monoStartSource = scenario.telemetry.jobMonoEnd.has(triggerReview?.id)
        ? 'triggerReview.jobMonoEnd'
        : jobMonoStart.has(revisedAnswer?.id)
          ? 'revisedAnswer.jobMonoStart'
          : 'runStartMono'
      const monoEndSource = scenario.telemetry.jobMonoEnd.has(followUpReview?.id)
        ? 'followUpReview.jobMonoEnd'
        : jobMonoFinish.has(followUpReview?.id)
          ? 'followUpReview.jobMonoFinish'
          : 'monoStart'
      const monoStart = scenario.telemetry.jobMonoEnd.get(triggerReview?.id) ?? jobMonoStart.get(revisedAnswer?.id) ?? runStartMono
      const monoEnd = scenario.telemetry.jobMonoEnd.get(followUpReview?.id) ?? jobMonoFinish.get(followUpReview?.id) ?? monoStart
      const seen = scenario.telemetry.answerTargetsSeen.find(x => x.job === revisedAnswer?.id)
      return {
        index: index + 1,
        triggerReviewJob: triggerReview?.id ?? null,
        revisedAnswerJob: revisedAnswer?.id ?? null,
        followUpReviewJob: followUpReview?.id ?? null,
        itemsCount: Array.isArray(ev.items) ? ev.items.length : 1,
        targetedLines: seen?.targeted ?? [],
        virtualMs: reviewEndAt - ev.at,
        answerVirtualMs: answerEndAt - ev.at,
        followUpReviewVirtualMs: reviewEndAt - answerEndAt,
        monotonicMs: roundMs(monoEnd - monoStart),
        sharedBatchSpan: true,
        measuredBy: {
          virtual: {start: 'autoRecheck.at', answerEnd: answerEndSource, reviewEnd: reviewEndSource},
          monotonic: {start: monoStartSource, end: monoEndSource}
        }
      }
    })

    const lastAt = audit.log.at(-1)?.at ?? audit.created
    const totalOffers = allJobs.reduce((sum, j) => sum + j.offers.length, 0)

    return {
      mode: 'offline-simulated',
      protocol: 2,
      node: process.version,
      platform: process.platform,
      batchingObserved:
        status.recovery.targetedRevisions === 1 &&
        answerRevisions === 1 &&
        followUpReviews === 1 &&
        status.recovery.packageRepairs === 0 &&
        status.recovery.verificationRepairs === 0,
      status: status.mode,
      accepted: status.counts.accepted,
      crossReviews: status.counts.crossReviews,
      sends: {
        total: f.sends.length,
        unique: new Set(f.sends).size,
        byStage: sendsByStage,
        jobs: [...f.sends]
      },
      notifiedHostWork: {
        total: hostJobs.length,
        offers: hostOffers,
        pickups: hostPickups,
        reads: scenario.telemetry.hostReads,
        byStage: hostByStage
      },
      revisions: {
        targetedRevisions: status.recovery.targetedRevisions,
        answerRevisions,
        followUpReviews,
        totalReviewJobs
      },
      reopens: {
        sourceReopened,
        dependencyReopenEvents: dependencyReopenEvents.length,
        dependencyInvalidations,
        autoRechecks: autoRechecks.length
      },
      superseded: {
        total: supersededJobs.length,
        events: supersededEvents,
        byReason: supersededByReason
      },
      verifications: {
        certifiedJobs,
        reproducedPrograms: exportCheck.reproducedPrograms,
        replayedAcceptances: exportCheck.replayedAcceptances,
        matchedOriginals: exportCheck.matchedOriginals,
        packageRepairs: status.recovery.packageRepairs,
        formatRepairs: status.recovery.formatRepairs,
        verificationRepairs: status.recovery.verificationRepairs
      },
      findings: {
        snapshotDigest: origReportSha,
        candidates: B_FIXTURE.verified_internal_findings.length,
        verified: verifiedFindings,
        outboundRequests: autoRechecks.length,
        itemDebits: typeof recFindings?.itemDebits === 'number'
          ? recFindings.itemDebits
          : autoRechecks.reduce((sum, ev) => sum + (Array.isArray(ev.items) ? ev.items.length : 1), 0),
        checkedEvents: checkedEvents.length,
        statuses: findingStatuses,
        invalidatedCompletedReviewReverse: invalidatedReviewReverseIds.size,
        heldReviewsSuperseded: heldReviewsSupersededIds.size,
        sourceReopens: sourceReopened,
        roundtripSpanAttribution: 'shared-per-batch',
        sharedRoundtripVirtualMs: roundtrips.reduce((sum, rt) => sum + rt.virtualMs, 0),
        sharedRoundtripMonotonicMs: roundMs(roundtrips.reduce((sum, rt) => sum + rt.monotonicMs, 0))
      },
      roundtrips,
      total: {
        jobs: allJobs.length,
        offers: totalOffers,
        logEvents: audit.log.length,
        virtualMs: lastAt - audit.created,
        monotonicMs: roundMs(runEndMono - runStartMono),
        exportVerifyMonotonicMs
      }
    }
  } finally {
    for (const close of cleanup.reverse()) close()
  }
}

if (import.meta.main) {
  console.log(JSON.stringify(await measureBatch(), null, 2))
}
