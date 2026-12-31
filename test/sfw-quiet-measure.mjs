// C1 quiet-window benchmark (34 clean candidates, fixed 250ms full read, virtual clock)
// and C5 separate controller backoff vs unknown staged delivery measurement.
// Standalone CLI emits machine-readable JSON and runs identically on baseline and updated code.
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {openResearch} from '../src/wake.mjs'
import {autoResearch} from '../src/autoresearch/policy.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {key} from '../src/runs/state.mjs'
import {researchNames} from '../tools/research-files.mjs'
import {settings, receipt} from './research-fixture.mjs'
import {answerFor, sections} from './repair-fixture.mjs'
import {
  ACCOUNT,
  QUIET_CLEAN_MS,
  READ_DURATION_MS,
  createQuietSession,
  extractDurableObservability,
  summaryStats
} from './sfw-quiet-harness.mjs'

export const DEFAULT_CANDIDATES = 34

export async function measureQuiet({
  candidates = DEFAULT_CANDIDATES,
  readDurationMs = READ_DURATION_MS,
  baseTime = 1700000000000
} = {}) {
  assert.ok(Number.isInteger(candidates) && candidates > 0, 'candidates must be a positive integer')
  const startedWall = performance.now()
  const observations = []
  const totals = {
    candidates,
    emailPortReads: 0,
    providerFullReads: 0,
    confirmCalls: 0,
    peerNotifies: 0,
    hostNotifies: 0,
    hostReads: 0,
    driveSearches: 0,
    driveFetches: 0,
    sends: 0,
    fileObservedEvents: 0,
    fileCapturedEvents: 0,
    sourceConfirmedEvents: 0
  }

  for (let i = 0; i < candidates; i++) {
    const f = createQuietSession(null, {
      baseTime: baseTime + i * 1000000,
      readDurationMs,
      protocol: 2,
      autoRepair: true,
      cap: 1,
      cutoff: 3600000,
      pickupMs: 250,
      recoveryMs: 500
    })
    try {
      // Advance strictly to returned deadlines until peerCheck is first observed.
      let persistedPreview = null
      let persistedDueAfterObserve = null
      let peerJobId = null
      let peerOfferId = null

      await f.until(s => {
        if (s.stage === 'peerCheck') {
          const p = f.db.pending()
          if (p?.staged?.preview) {
            persistedPreview = structuredClone(p.staged.preview)
            persistedDueAfterObserve = p.due
            peerJobId = p.ticket.job
            peerOfferId = p.ticket.offer
            return true
          }
        }
        return false
      }, 30)

      assert.ok(persistedPreview, 'Expected persisted preview after first observation')
      assert.ok(peerJobId && peerOfferId, 'Expected peerCheck job and offer identifiers')

      // Advance strictly to returned deadline until peerCheck is captured, processed,
      // and its source confirmation commits on plan release (plan claimed).
      const afterRelease = await f.until(s => s.stage === 'plan' && s.phase === 'CLAIMED', 30)
      assert.equal(afterRelease.stage, 'plan')
      assert.equal(afterRelease.phase, 'CLAIMED')

      // Stop isolated session right after peerCheck stable + source release.
      assert.equal(f.db.control('stop'), 'STOPPED')
      const statusState = f.db.status()
      const auditState = f.db.audit()
      const durable = extractDurableObservability(auditState, statusState, peerJobId)

      const peerReads = f.providerReads.filter(r => r.offer === peerOfferId)
      const fullPeerReads = peerReads.filter(r => r.full)
      const observationRead = fullPeerReads.find(r => r.purpose === 'read') ?? null
      const recheckReads = fullPeerReads.filter(r => r.purpose === 'read').slice(1)
      const recheckRead = recheckReads[0] ?? null
      const releaseRead = fullPeerReads.find(r => r.purpose === 'confirm') ?? null

      const previewAt = persistedPreview.at
      const recheckStartFromPreviewMs = recheckRead ? recheckRead.start - previewAt : null
      const captureFromPreviewMs = Number.isSafeInteger(durable.captureAt) ? durable.captureAt - previewAt : null
      const releaseFromPreviewMs = Number.isSafeInteger(durable.sourceConfirmedAt)
        ? durable.sourceConfirmedAt - previewAt : null
      const earlyStart = recheckReads.some(r => r.start < previewAt + QUIET_CLEAN_MS)

      const fileObservedEvents = auditState.log.filter(e => e.job === peerJobId && e.event === 'FILE_OBSERVED').length
      const fileCapturedEvents = auditState.log.filter(e => e.job === peerJobId && e.event === 'FILE_CAPTURED').length
      const sourceConfirmedEvents = auditState.log.filter(e => e.parent === peerJobId && e.event === 'SOURCE_CONFIRMED').length

      totals.emailPortReads += f.counts.emailPortReads
      totals.providerFullReads += fullPeerReads.length
      totals.confirmCalls += f.counts.confirmCalls
      totals.peerNotifies += f.counts.peerNotifies
      totals.hostNotifies += f.counts.hostNotifies
      totals.hostReads += f.counts.hostReads
      totals.driveSearches += f.counts.driveSearches
      totals.driveFetches += f.counts.driveFetches
      totals.sends += f.sends.length
      totals.fileObservedEvents += fileObservedEvents
      totals.fileCapturedEvents += fileCapturedEvents
      totals.sourceConfirmedEvents += sourceConfirmedEvents

      observations.push({
        index: i,
        run: f.run,
        job: peerJobId,
        offer: peerOfferId,
        observationReadStart: observationRead?.start ?? null,
        observationReadEnd: observationRead?.end ?? null,
        observationReadDurationMs: observationRead?.durationMs ?? null,
        persistedPreviewAt: previewAt,
        persistedDueAfterObserve,
        persistedDueDeltaMs: persistedDueAfterObserve - previewAt,
        recheckReadStart: recheckRead?.start ?? null,
        recheckReadEnd: recheckRead?.end ?? null,
        rereadDurationMs: recheckRead?.durationMs ?? null,
        captureAt: durable.captureAt,
        releaseReadStart: releaseRead?.start ?? null,
        releaseReadEnd: releaseRead?.end ?? null,
        releaseReadDurationMs: releaseRead?.durationMs ?? null,
        sourceConfirmedAt: durable.sourceConfirmedAt,
        recheckStartFromPreviewMs,
        captureFromPreviewMs,
        releaseFromPreviewMs,
        earlyStart,
        providerReads: peerReads.map(({purpose, start, end, durationMs, full, error}) =>
          ({purpose, start, end, durationMs, full, error})),
        counts: {
          emailPortReads: f.counts.emailPortReads,
          providerFullReads: fullPeerReads.length,
          confirmCalls: f.counts.confirmCalls,
          peerNotifies: f.counts.peerNotifies,
          hostNotifies: f.counts.hostNotifies,
          hostReads: f.counts.hostReads,
          sends: f.sends.length,
          fileObservedEvents,
          fileCapturedEvents,
          sourceConfirmedEvents
        },
        durable
      })
    } finally {
      f.close()
    }
  }

  const wallRuntimeMs = Math.round((performance.now() - startedWall) * 1000) / 1000
  const collect = fn => {
    const values = []
    let unknown = 0
    for (const obs of observations) {
      const v = fn(obs)
      if (Number.isFinite(v)) values.push(v)
      else unknown++
    }
    return summaryStats(values, unknown)
  }

  const withPreviewDue = observations.filter(o => o.durable.hasPreviewDue).length
  const withDurableRereadStart = observations.filter(o => o.durable.hasDurableRereadStart).length
  const withStatusSettlementMetrics = observations.filter(o => o.durable.hasStatusSettlementMetrics).length
  const missingFields = []
  if (withPreviewDue < candidates) missingFields.push('preview.due')
  if (withDurableRereadStart < candidates) missingFields.push('durable.rereadStartedAt')
  if (withStatusSettlementMetrics < candidates) missingFields.push('status.counts.settlement')

  return {
    benchmark: 'sfw-quiet-c1',
    config: {
      candidates,
      readDurationMs,
      quietCleanMs: QUIET_CLEAN_MS,
      clock: 'virtual',
      environment: 'offline',
      retries: 0,
      jitterMs: 0
    },
    wallRuntimeMs,
    earlyStarts: observations.filter(o => o.earlyStart).length,
    totals,
    instrumented: {
      recheckStartFromPreviewMs: collect(o => o.recheckStartFromPreviewMs),
      captureFromPreviewMs: collect(o => o.captureFromPreviewMs),
      releaseFromPreviewMs: collect(o => o.releaseFromPreviewMs),
      rereadDurationMs: collect(o => o.rereadDurationMs),
      releaseReadDurationMs: collect(o => o.releaseReadDurationMs)
    },
    durable: {
      stableCaptureMs: collect(o => o.durable.stableCaptureMs),
      sourceConfirmFromPreviewMs: collect(o => o.durable.sourceConfirmFromPreviewMs),
      rereadStartFromPreviewMs: collect(o => o.durable.rereadStartFromPreviewMs),
      observability: {
        withPreviewDue,
        withDurableRereadStart,
        withStatusSettlementMetrics,
        missingFields
      }
    },
    observations
  }
}

async function measureUndeliveredRoute({peerRoutes, pickupMs, recoveryMs, cycles, baseTime}) {
  const folder = mkdtempSync(join(tmpdir(), 'sfw-backoff-'))
  let at = baseTime
  const now = () => at
  const advance = ms => { at += ms }
  const db = openResearch(join(folder, 'case.wake.sqlite'), {project: 'BackoffFixture', run: key()},
    {policy: autoResearch, now})
  try {
    db.start(settings(at, {
      cap: 1,
      deadline: at + 28800000,
      cutoff: at + 28800000,
      pickupMs,
      recoveryMs,
      routes: {host: ['localA'], peer: peerRoutes}
    }))

    // Complete hostCheck cleanly first so we measure peer route backoff directly.
    const hostOffer = db.offer()
    const hostClaim = db.take(hostOffer, 'host-worker')
    db.receive(hostClaim.ticket, receipt(hostClaim, key(), 'direct'))
    assert.equal(db.process(), true)
    assert.equal(db.status().stage, 'peerCheck')

    const errors = []
    const attempts = []
    let remainingFailures = cycles
    const hostPort = {notify() {}, read() { return null }}
    const makePeerPort = routeName => ({
      notify(ticket) {
        const pending = db.pending()
        const pickupDueMs = pending.due - now()
        if (remainingFailures > 0) {
          remainingFailures--
          attempts.push({
            index: attempts.length,
            route: routeName,
            offer: ticket.offer,
            offeredAt: now(),
            pickupDueMs
          })
          throw Error('confirmed undelivered on ' + routeName)
        }
        const claim = db.take(ticket, 'peer-worker')
        db.receive(claim.ticket, receipt(claim, key(), 'direct'))
        return null
      },
      read() {
        return {proof: {kind: 'undelivered', id: key()}}
      }
    })
    const ports = {localA: hostPort}
    for (const r of peerRoutes) ports[r] = makePeerPort(r)
    const driver = researchDriver(db, ports, {now, onError: e => errors.push(e.message)})

    const steps = []
    for (let step = 0; step < cycles + 2; step++) {
      const status = await driver.wake()
      if (status.stage !== 'peerCheck') break
      const waitMs = status.due - now()
      steps.push({step, at: now(), due: status.due, waitMs, attempts: status.attempts})
      advance(Math.max(1, waitMs))
    }

    assert.equal(db.control('stop'), 'STOPPED')
    const audit = db.audit()
    const recoveryEvents = audit.log
      .filter(e => e.event === 'RECOVERY_DUE' && e.cause === 'undelivered')
      .map(e => ({at: e.at, due: e.due, delayMs: e.due - e.at, cause: e.cause}))

    return {
      peerRoutes,
      pickupMs,
      recoveryMs,
      cycles,
      offerCount: attempts.length,
      pickupDueMsList: attempts.map(a => a.pickupDueMs),
      recoveryDelaysMs: recoveryEvents.map(e => e.delayMs),
      recoveryEvents,
      steps,
      errorsRecorded: errors.length
    }
  } finally {
    db.close()
    rmSync(folder, {recursive: true, force: true})
  }
}

export async function measureBackoff({
  pickupMs = 45000,
  recoveryMs = 30000,
  cycles = 5,
  readDurationMs = READ_DURATION_MS,
  baseTime = 1700500000000
} = {}) {
  const startedWall = performance.now()
  const confirmedUndeliveredSingleRoute = await measureUndeliveredRoute({
    peerRoutes: ['primary'],
    pickupMs,
    recoveryMs,
    cycles,
    baseTime
  })
  const confirmedUndeliveredTwoRoutes = await measureUndeliveredRoute({
    peerRoutes: ['primary', 'backup'],
    pickupMs,
    recoveryMs,
    cycles: 4,
    baseTime: baseTime + 5000000
  })

  // Measure unknown staged delivery: marker-dispatch commits before external send,
  // send throws (outcome unknown), sent lookup and original read return null across
  // bounded recovery cycles. Must never blind retry submit() or open a second offer.
  const errors = []
  let peerOfferTicket = null
  const f = createQuietSession(null, {
    baseTime: baseTime + 10000000,
    readDurationMs,
    protocol: 2,
    autoRepair: true,
    cap: 1,
    cutoff: 3600000,
    pickupMs,
    recoveryMs,
    onError: e => errors.push(e.message),
    onSubmit(ticket) {
      peerOfferTicket = ticket
      throw Error('transport timeout: staged delivery outcome unknown')
    },
    onSent() {
      return null
    }
  })

  try {
    // Advance until peerCheck is staged and attempted with unknown send outcome.
    const afterUnknown = await f.until(s => s.stage === 'peerCheck' && s.phase === 'OFFERED', 10)
    assert.ok(peerOfferTicket, 'Expected staged peerCheck ticket')
    const pendingAfterUnknown = f.db.pending()
    assert.ok(pendingAfterUnknown?.staged?.attempted !== undefined, 'Expected persisted marker-dispatch attempt')
    assert.equal(pendingAfterUnknown.staged.sent, undefined)

    const initialPickupDueMs = afterUnknown.due - f.now()
    const rejectedCloseAttempts = {
      reconcileUndelivered: f.db.reconcile(peerOfferTicket, {kind: 'undelivered', id: key()}),
      reconcileNotPicked: f.db.reconcile(peerOfferTicket, {kind: 'not-picked', id: key()}),
      signalOffline: f.db.signal(peerOfferTicket, {type: 'offline', id: key()}),
      offerWhileStagedOpen: f.db.offer()
    }

    const uncertainCycles = []
    let status = afterUnknown
    for (let cycle = 0; cycle < cycles; cycle++) {
      f.advance(Math.max(1, status.due - f.now()))
      status = await f.wake()
      uncertainCycles.push({
        cycle,
        at: f.now(),
        nextDueDeltaMs: status.due - f.now(),
        submitCalls: f.counts.submitCalls,
        sentLookups: f.counts.sentLookups,
        offers: status.attempts
      })
    }

    // Now the original private file finally appears for the same single offer.
    const req = f.requests.get(peerOfferTicket.offer)
    const raw = sections(peerOfferTicket, answerFor(req))
    f.docs.set(peerOfferTicket.offer, {
      id: key(),
      name: researchNames(peerOfferTicket)[0],
      bytes: Buffer.from(raw),
      correct: Buffer.from(raw),
      created: new Date(f.now()).toISOString(),
      version: key(),
      shared: false,
      owner: ACCOUNT,
      extraPermissions: [],
      trashed: false,
      hidden: false,
      accessError: null
    })

    const afterLateArrival = await f.until(s => s.stage === 'plan' && s.phase === 'CLAIMED', 20)
    assert.equal(afterLateArrival.stage, 'plan')
    assert.equal(f.db.control('stop'), 'STOPPED')
    const audit = f.db.audit()
    const peerJob = audit.jobs.find(j => j.stage === 'peerCheck')
    const uncertainDelaysMs = audit.log
      .filter(e => e.job === peerJob.id && e.event === 'RECOVERY_DUE' && e.cause === 'uncertain')
      .map(e => e.due - e.at)

    return {
      benchmark: 'sfw-backoff-c5',
      config: {pickupMs, recoveryMs, cycles, readDurationMs, clock: 'virtual', environment: 'offline'},
      wallRuntimeMs: Math.round((performance.now() - startedWall) * 1000) / 1000,
      confirmedUndeliveredSingleRoute,
      confirmedUndeliveredTwoRoutes,
      unknownStagedDelivery: {
        initialPickupDueMs,
        uncertainDelaysMs,
        uncertainCycles,
        submitCalls: f.counts.submitCalls,
        sentLookups: f.counts.sentLookups,
        peerOffersCount: peerJob.offers.length,
        rejectedCloseAttempts,
        completedSameOffer: peerJob.offers.length === 1 && peerJob.claim?.offer === peerOfferTicket.offer,
        errorsRecorded: errors.length
      }
    }
  } finally {
    f.close()
  }
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2))
  if (args.has('--all')) {
    console.log(JSON.stringify({quiet: await measureQuiet(), backoff: await measureBackoff()}, null, 2))
  } else if (args.has('--backoff')) {
    console.log(JSON.stringify(await measureBackoff(), null, 2))
  } else {
    console.log(JSON.stringify(await measureQuiet(), null, 2))
  }
}
