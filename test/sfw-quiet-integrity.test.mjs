// P2 quiet-window settlement integrity, timing separation, export tampering,
// older unmarked compatibility, and serve()/listener lifecycle tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {serve} from '../src/research/driver.mjs'
import {sha256} from '../src/research/files.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {distribution, summarize} from '../src/research/metrics.mjs'
import {quietMs} from '../src/research/settlement.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {fileHistory} from '../tools/file-history.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {
  QUIET_CLEAN_MS,
  QUIET_EXTENDED_MS,
  READ_DURATION_MS,
  createQuietSession,
  damageSyntax,
  injectEditingTokens,
  updateCleanDoc
} from './sfw-quiet-harness.mjs'
import {simulated} from './repair-fixture.mjs'

const SETTLEMENT_ROW_KEYS = [
  'capturedAt',
  'due',
  'firstObservedAt',
  'lateMs',
  'latestObservedAt',
  'providerReadMs',
  'releasedAt',
  'rereadCompletedAt',
  'rereadStartedAt',
  'sourceReadCompletedAt',
  'sourceReadMs',
  'sourceReadStartedAt'
]

async function observeAnswer(f) {
  await f.until(s => s.stage === 'answer' && s.phase === 'OFFERED')
  const st = f.db.status()
  if (st.due > f.now()) f.advance(st.due - f.now())
  await f.wake()
  const p = f.db.pending()
  assert.ok(p?.staged?.preview, 'Expected persisted preview after first observation')
  return {
    pending: p,
    ticket: p.ticket,
    offer: p.ticket.offer,
    job: p.ticket.job,
    preview: p.staged.preview,
    previewAt: p.staged.preview.at,
    doc: f.current()
  }
}

function tamperExport(f, name, mutate) {
  const dir = join(f.folder, 'tamper-' + name)
  exportStudy(f.db, dir)
  const recordPath = join(dir, 'evidence.json')
  const summaryPath = join(dir, 'summary.json')
  const indexPath = join(dir, 'manifest.json')
  const state = JSON.parse(readFileSync(recordPath, 'utf8'))
  const originalSummary = JSON.parse(readFileSync(summaryPath, 'utf8'))
  assert(Number.isSafeInteger(originalSummary.observedAt), `Expected integer observedAt in ${name} summary`)
  mutate(state)
  const nextEvidence = Buffer.from(JSON.stringify(state, null, 2) + '\n')
  writeFileSync(recordPath, nextEvidence)
  const mutatedState = JSON.parse(nextEvidence.toString('utf8'))
  const nextSummaryObj = {
    ...summarize(mutatedState, reproducible, originalSummary.observedAt),
    observedAt: originalSummary.observedAt
  }
  const nextSummary = Buffer.from(JSON.stringify(nextSummaryObj, null, 2) + '\n')
  writeFileSync(summaryPath, nextSummary)
  const manifest = JSON.parse(readFileSync(indexPath, 'utf8'))
  for (const [fileName, bytes] of [['evidence.json', nextEvidence], ['summary.json', nextSummary]]) {
    const entry = manifest.find(x => x.name === fileName)
    assert.ok(entry, `Missing ${fileName} entry in manifest for ${name}`)
    entry.sha256 = sha256(bytes)
    if (Object.hasOwn(entry, 'size')) entry.size = bytes.length
  }
  writeFileSync(indexPath, JSON.stringify(manifest, null, 2) + '\n')
  return {dir, state: mutatedState, observedAt: originalSummary.observedAt}
}

function assertIntegrityRejects(fn, label) {
  assert.throws(fn, err => {
    assert.doesNotMatch(
      err.message,
      /Export file changed|Inconsistent study summary/,
      `${label} failed on manifest/summary instead of integrity check: ${err.message}`
    )
    return true
  }, `Expected ${label} to be rejected`)
}

function assertEventAndStagingConsistency(audit) {
  const jobs = [...audit.jobs, audit.current].filter(Boolean)
  for (const job of jobs) {
    for (const offer of job.offers) {
      const staged = offer.staged
      if (!staged?.preview && !staged?.capture) continue
      const observedEvents = audit.log.filter(e => e.job === job.id && e.offer === offer.id && e.event === 'FILE_OBSERVED')
      const capturedEvents = audit.log.filter(e => e.job === job.id && e.offer === offer.id && e.event === 'FILE_CAPTURED')
      if (staged.preview) {
        const lastObs = observedEvents.at(-1)
        assert.ok(lastObs, `Missing FILE_OBSERVED for ${offer.id}`)
        assert.equal(staged.preview.at, lastObs.at)
        assert.equal(staged.preview.readStartedAt, lastObs.readStartedAt)
        assert.equal(staged.preview.readCompletedAt, lastObs.readCompletedAt)
        assert.equal(staged.preview.due, lastObs.due)
        assert.equal(staged.preview.due, staged.preview.at + quietMs(staged.preview.defect || staged.preview.editing))
        assert.ok(staged.preview.readStartedAt >= staged.attempted)
        assert.ok(staged.preview.readCompletedAt >= staged.preview.readStartedAt)
        assert.ok(staged.preview.at >= staged.preview.readCompletedAt)
      }
      if (staged.capture) {
        assert.equal(capturedEvents.length, 1, `Expected single FILE_CAPTURED for ${offer.id}`)
        const capEv = capturedEvents[0]
        assert.equal(staged.capture.at, capEv.at)
        assert.equal(staged.capture.rereadStartedAt, capEv.rereadStartedAt)
        assert.equal(staged.capture.rereadCompletedAt, capEv.rereadCompletedAt)
        assert.equal(staged.capture.due, capEv.due)
        assert.equal(staged.capture.due, staged.preview.due)
        assert.equal(staged.capture.editing, capEv.editing)
        assert.equal(staged.capture.editing, staged.preview.editing)
        assert.ok(staged.capture.rereadStartedAt >= staged.capture.due)
        assert.ok(staged.capture.rereadCompletedAt >= staged.capture.rereadStartedAt)
        assert.ok(staged.capture.at >= staged.capture.rereadCompletedAt)
      }
    }
  }
  for (let i = 0; i < audit.log.length; i++) {
    const ev = audit.log[i]
    if (ev.event !== 'SOURCE_CONFIRMED') continue
    const next = audit.log[i + 1]
    assert.ok(next && next.at === ev.at && next.job === ev.job && next.offer === ev.offer)
    assert.ok(Number.isSafeInteger(ev.sourceReadStartedAt))
    assert.ok(Number.isSafeInteger(ev.sourceReadCompletedAt))
    assert.ok(ev.sourceReadCompletedAt >= ev.sourceReadStartedAt)
    assert.ok(ev.at >= ev.sourceReadCompletedAt)
  }
}

function installFakeTimers(t, f) {
  let nextId = 1
  let cleared = 0
  let lastDelay = null
  const pending = new Map()
  t.mock.method(globalThis, 'setTimeout', (fn, delay = 0, ...args) => {
    const id = nextId++
    const ms = Math.max(0, Number(delay) || 0)
    lastDelay = ms
    pending.set(id, {fn, args, due: f.now() + ms})
    return id
  })
  t.mock.method(globalThis, 'clearTimeout', id => {
    if (pending.delete(id)) cleared++
  })
  function fireDue() {
    let fired = 0
    for (;;) {
      let next = null
      for (const [id, entry] of pending) {
        if (entry.due <= f.now() && (!next || entry.due < next.entry.due)) next = {id, entry}
      }
      if (!next) break
      pending.delete(next.id)
      fired++
      next.entry.fn(...next.entry.args)
    }
    return fired
  }
  return {
    get activeCount() { return pending.size },
    get clearedCount() { return cleared },
    get lastDelay() { return lastDelay },
    advance(ms) {
      if (ms > 0) f.advance(ms)
      return fireDue()
    }
  }
}

// ---------------------------------------------------------------------------
// (1) Timing separation, first+latest, source read + release, distributions,
//     event+staging consistency, and direct captureFile boundary enforcement
// ---------------------------------------------------------------------------

test('P2(1a): clean 250ms provider vs separated 1700ms late worker, first+latest after change, source read + release', async t => {
  const f = createQuietSession(t)
  const initialAudit = f.db.audit()
  assert.equal(initialAudit.settlementVersion, 1)
  assert.equal(initialAudit.current.header.settlementVersion, undefined)

  const {ticket: answerTicket, offer: answerOffer, job: answerJob, previewAt: preview1At, doc} = await observeAnswer(f)
  const preview1 = f.db.pending().staged.preview
  assert.equal(preview1.readStartedAt, preview1At - READ_DURATION_MS)
  assert.equal(preview1.readCompletedAt, preview1At)
  assert.equal(preview1.due, preview1At + QUIET_CLEAN_MS)

  // Unknown settlement fields are null before capture and release.
  const preCaptureRow = fileHistory(f.db.audit()).rows.find(r => r.offer === answerOffer)
  assert.ok(preCaptureRow?.settlement)
  assert.deepEqual(Object.keys(preCaptureRow.settlement).sort(), SETTLEMENT_ROW_KEYS)
  assert.deepEqual(preCaptureRow.settlement, {
    firstObservedAt: preview1At,
    latestObservedAt: preview1At,
    due: preview1At + QUIET_CLEAN_MS,
    rereadStartedAt: null,
    rereadCompletedAt: null,
    capturedAt: null,
    sourceReadStartedAt: null,
    sourceReadCompletedAt: null,
    releasedAt: null,
    lateMs: null,
    providerReadMs: null,
    sourceReadMs: null
  })

  // Change file at +10000ms and observe updated version; firstObservedAt stays preview1At, latest moves.
  const preview2At = preview1At + 10000
  f.advanceTo(preview2At)
  updateCleanDoc(doc, 'Revised clean report after first observation.')
  assert.equal(await f.observeDirect({readStartedAt: preview2At - READ_DURATION_MS, readCompletedAt: preview2At}), false)
  const preview2 = f.db.pending().staged.preview
  assert.equal(preview2.at, preview2At)
  assert.equal(preview2.readStartedAt, preview2At - READ_DURATION_MS)
  assert.equal(preview2.readCompletedAt, preview2At)
  assert.equal(preview2.due, preview2At + QUIET_CLEAN_MS)

  // Worker wakes 1700ms late; provider full reread still takes exactly 250ms.
  const lateByMs = 1700
  const rereadStart = preview2.due + lateByMs
  f.advanceTo(rereadStart)
  const readRes = await f.read()
  assert.ok(readRes?.receipt)
  const rereadEnd = rereadStart + READ_DURATION_MS
  const cap = f.db.pending().staged.capture
  assert.equal(cap.rereadStartedAt, rereadStart)
  assert.equal(cap.rereadCompletedAt, rereadEnd)
  assert.equal(cap.due, preview2.due)
  assert.equal(cap.at, rereadEnd)

  // After capture and before release: reread metrics populated, source release fields remain null.
  const preReleaseRow = fileHistory(f.db.audit()).rows.find(r => r.offer === answerOffer)
  assert.deepEqual(preReleaseRow.settlement, {
    firstObservedAt: preview1At,
    latestObservedAt: preview2At,
    due: preview2.due,
    rereadStartedAt: rereadStart,
    rereadCompletedAt: rereadEnd,
    capturedAt: rereadEnd,
    sourceReadStartedAt: null,
    sourceReadCompletedAt: null,
    releasedAt: null,
    lateMs: lateByMs,
    providerReadMs: READ_DURATION_MS,
    sourceReadMs: null
  })

  // Admit answer, advance to review offer, confirm source, then delay 120ms before atomic PICKUP.
  const answerClaim = f.db.take(answerTicket, readRes.provenWorker)
  assert.equal(f.db.receive(answerClaim.ticket, readRes.receipt), 'RECEIVED')
  assert.equal(f.db.process(), true)
  const reviewTicket = f.db.offer()
  const sourceStart = f.now()
  const proof = await f.reader.confirm(reviewTicket)
  assert.ok(proof && typeof proof === 'object')
  const sourceEnd = sourceStart + READ_DURATION_MS
  assert.equal(proof.sourceReadStartedAt, sourceStart)
  assert.equal(proof.sourceReadCompletedAt, sourceEnd)
  const releaseDelayMs = 120
  f.advance(releaseDelayMs)
  const releaseAt = f.now()
  const reviewClaim = f.db.take(reviewTicket, 'fixture', proof)
  assert.ok(reviewClaim)
  f.requests.set(reviewTicket.offer, reviewClaim.request)

  const endStatus = await f.finish()
  const {audit} = f.auditAndVerify(1)
  assert.equal(audit.settlementVersion, 1)
  assertEventAndStagingConsistency(audit)

  const history = fileHistory(audit)
  assert.equal(history.rows.length, 3)
  const peerRow = history.rows.find(r => r.stage === 'peerCheck')
  const answerRow = history.rows.find(r => r.stage === 'answer')
  const reverseRow = history.rows.find(r => r.stage === 'reverse')

  assert.equal(peerRow.settlement.firstObservedAt, peerRow.settlement.latestObservedAt)
  assert.equal(peerRow.settlement.lateMs, 0)
  assert.equal(peerRow.settlement.providerReadMs, READ_DURATION_MS)
  assert.equal(peerRow.settlement.sourceReadMs, READ_DURATION_MS)

  assert.deepEqual(answerRow.settlement, {
    firstObservedAt: preview1At,
    latestObservedAt: preview2At,
    due: preview2.due,
    rereadStartedAt: rereadStart,
    rereadCompletedAt: rereadEnd,
    capturedAt: rereadEnd,
    sourceReadStartedAt: sourceStart,
    sourceReadCompletedAt: sourceEnd,
    releasedAt: releaseAt,
    lateMs: lateByMs,
    providerReadMs: READ_DURATION_MS,
    sourceReadMs: READ_DURATION_MS
  })

  assert.equal(reverseRow.settlement.lateMs, 0)
  assert.equal(reverseRow.settlement.providerReadMs, READ_DURATION_MS)
  assert.equal(reverseRow.settlement.sourceReadMs, READ_DURATION_MS)

  const conf = audit.log.find(e => e.event === 'SOURCE_CONFIRMED' && e.parent === answerJob)
  const pickup = audit.log[audit.log.indexOf(conf) + 1]
  assert.equal(conf.sourceReadStartedAt, sourceStart)
  assert.equal(conf.sourceReadCompletedAt, sourceEnd)
  assert.equal(conf.at, releaseAt)
  assert.equal(pickup.event, 'PICKUP')
  assert.equal(pickup.at, releaseAt)

  assert.deepEqual(endStatus.counts.settlement, {
    captures: 3,
    confirmed: 3,
    reopened: 0,
    unknownStarts: 0,
    earlyStarts: 0,
    lateMs: distribution([0, lateByMs, 0]),
    providerReadMs: distribution([READ_DURATION_MS, READ_DURATION_MS, READ_DURATION_MS]),
    sourceReadMs: distribution([READ_DURATION_MS, READ_DURATION_MS, READ_DURATION_MS])
  })
})

test('P2(1b): nearest-rank median/P95/max across varying durations, reopened counter, and 20/21-sample summarize', async t => {
  // Real 2-round session (5 peer offers) with distinct worker lateness, providerReadMs, and sourceReadMs.
  const latePlan = [0, 300, 1700, 50, 900]
  const rereadDurPlan = [120, 250, 410, 180, 330]
  const sourceDurPlan = [90, 250, 370, 140, 290]
  const seenOffers = new Map()
  let rereadIdx = 0
  let confirmIdx = 0

  const f = createQuietSession(t, {
    cap: 2,
    readDurationMs: 0,
    onFetch(_doc, readEntry) {
      if (readEntry.purpose === 'confirm') {
        f.advance(sourceDurPlan[confirmIdx++])
      } else {
        const count = seenOffers.get(readEntry.offer) ?? 0
        seenOffers.set(readEntry.offer, count + 1)
        f.advance(count === 0 ? 150 : rereadDurPlan[rereadIdx++])
      }
    }
  })

  let lateIdx = 0
  for (let step = 0; step < 200; step++) {
    const s = await f.wake()
    if (s.mode !== 'ACTIVE') break
    const p = f.db.pending()
    const extraLate = p?.staged?.preview && !p.staged.capture && s.due >= p.staged.preview.due
      ? (latePlan[lateIdx++] ?? 0) : 0
    f.advance(Math.max(1, s.due - f.now()) + extraLate)
  }

  const endStatus = f.db.status()
  const {audit} = f.auditAndVerify(2)
  assertEventAndStagingConsistency(audit)
  assert.deepEqual(endStatus.counts.settlement, {
    captures: 5,
    confirmed: 5,
    reopened: 0,
    unknownStarts: 0,
    earlyStarts: 0,
    lateMs: distribution(latePlan),
    providerReadMs: distribution(rereadDurPlan),
    sourceReadMs: distribution(sourceDurPlan)
  })
  assert.equal(endStatus.counts.settlement.lateMs.medianMs, 300)
  assert.equal(endStatus.counts.settlement.lateMs.p95Ms, 1700)
  assert.equal(endStatus.counts.settlement.lateMs.maxMs, 1700)

  // Verify nearest-rank P95 != maxMs on n=21 and even-length median on n=20 via summarize().
  const late21 = [...Array.from({length: 20}, (_, i) => i * 10), 5000]
  const prov21 = [...Array.from({length: 20}, (_, i) => 100 + i * 10), 999]
  const src21 = [...Array.from({length: 20}, (_, i) => 50 + i * 10), 888]
  const synthetic = structuredClone(audit)
  // Keep only host jobs and non-settlement log entries, then insert 21 consistent peer captures/confirms.
  synthetic.jobs = synthetic.jobs.filter(j => j.actor === 'host')
  synthetic.log = synthetic.log.filter(e => !['FILE_OBSERVED', 'FILE_CAPTURED', 'SOURCE_CONFIRMED', 'SOURCE_REOPENED'].includes(e.event))
  const t0 = synthetic.created + 1000
  const syntheticSha = sha256('synthetic-settlement-payload')
  for (let i = 0; i < 21; i++) {
    const jobId = `${synthetic.run}:${i + 1}:answer:1:1`
    const nextJobId = `${synthetic.run}:${i + 1}:review:1:1`
    const offerId = `syn-offer-${i}`
    const nextOfferId = `syn-next-${i}`
    const base = t0 + i * 100000
    const obsStart = base + 10
    const obsEnd = base + 110
    const due = obsEnd + QUIET_CLEAN_MS
    const rereadStart = due + late21[i]
    const rereadEnd = rereadStart + prov21[i]
    const srcStart = rereadEnd + 5
    const srcEnd = srcStart + src21[i]
    const preview = {offer: offerId, id: `doc-${i}`, version: `study-file/v${i}`, sha256: syntheticSha, size: 64, at: obsEnd, readStartedAt: obsStart, readCompletedAt: obsEnd, due}
    const capture = {id: `doc-${i}`, version: `study-file/v${i}`, sha256: syntheticSha, size: 64, at: rereadEnd, rereadStartedAt: rereadStart, rereadCompletedAt: rereadEnd, due}
    synthetic.jobs.push({
      id: jobId, stage: 'answer', round: i + 1, actor: 'peer', digest: syntheticSha,
      header: {id: jobId, project: synthetic.project, run: synthetic.run, round: i + 1,
        actor: 'peer', stage: 'answer', attempt: 1, revision: 1, deadline: synthetic.deadline,
        autoRepair: true, protocol: 2},
      created: base, offers: [{id: offerId, route: 'gemini-email', created: base, staged: {at: base, attempted: base, preview, capture}}],
      claim: {route: 'gemini-email', offer: offerId, at: rereadEnd}, result: null
    })
    synthetic.log.push(
      {event: 'FILE_OBSERVED', job: jobId, ...preview},
      {event: 'FILE_CAPTURED', job: jobId, offer: offerId, ...capture},
      {event: 'SOURCE_CONFIRMED', at: srcEnd, job: nextJobId, parent: jobId, offer: nextOfferId,
        id: `doc-${i}`, version: `study-file/v${i}`, sha256: syntheticSha,
        sourceReadStartedAt: srcStart, sourceReadCompletedAt: srcEnd}
    )
  }

  const sum21 = summarize(synthetic, reproducible, t0 + 3000000).counts.settlement
  assert.deepEqual(sum21, {
    captures: 21,
    confirmed: 21,
    reopened: 0,
    unknownStarts: 0,
    earlyStarts: 0,
    lateMs: distribution(late21),
    providerReadMs: distribution(prov21),
    sourceReadMs: distribution(src21)
  })
  assert.equal(sum21.lateMs.p95Ms, 190)
  assert.equal(sum21.lateMs.maxMs, 5000)
  assert.equal(sum21.providerReadMs.p95Ms, 290)
  assert.equal(sum21.providerReadMs.maxMs, 999)
  assert.equal(sum21.sourceReadMs.p95Ms, 240)
  assert.equal(sum21.sourceReadMs.maxMs, 888)

  // Drop 21st sample to verify even-length median (average of 10th and 11th sorted values).
  synthetic.jobs.pop()
  synthetic.log.splice(-3, 3)
  const sum20 = summarize(synthetic, reproducible, t0 + 3000000).counts.settlement
  assert.deepEqual(sum20.lateMs, distribution(late21.slice(0, 20)))
  assert.equal(sum20.lateMs.medianMs, 95)
  assert.equal(sum20.providerReadMs.medianMs, 195)
  assert.equal(sum20.sourceReadMs.medianMs, 145)

  // Verify reopened counter increments on SOURCE_REOPENED.
  const fr = createQuietSession(t)
  const {previewAt, doc} = await observeAnswer(fr)
  fr.advanceTo(previewAt + QUIET_CLEAN_MS)
  assert.ok((await fr.read())?.receipt)
  updateCleanDoc(doc, 'Post-capture mutation triggering SOURCE_REOPENED.')
  fr.reopen()
  const reopenEnd = await fr.finish()
  assert.equal(reopenEnd.counts.settlement.reopened, 1)
  assert.equal(reopenEnd.counts.settlement.confirmed, 3)
  assert.equal(reopenEnd.counts.settlement.unknownStarts, 0)
  assert.equal(reopenEnd.counts.settlement.earlyStarts, 0)
  fr.auditAndVerify(1)
})

for (const variant of [
  {label: 'clean', quiet: QUIET_CLEAN_MS},
  {
    label: 'defective',
    quiet: QUIET_EXTENDED_MS,
    change: (bytes, {header: h}) => h.stage === 'answer' && h.revision === 1 ? damageSyntax(bytes) : bytes
  },
  {
    label: 'editing',
    quiet: QUIET_EXTENDED_MS,
    change: (bytes, {header: h}) => h.stage === 'answer' ? injectEditingTokens(bytes) : bytes
  }
]) {
  test('P2(1c): direct captureFile rejects ' + variant.label + ' reread starting at ' + (variant.quiet - 1) +
    ' (+250ms end) and invalid timings, allows exact ' + variant.quiet, async t => {
    const f = createQuietSession(t, {change: variant.change})
    const {ticket, job, previewAt} = await observeAnswer(f)
    const preview = f.db.pending().staged.preview
    const attempted = f.db.pending().staged.attempted
    assert.equal(preview.due, previewAt + variant.quiet)

    // Reread starts at quiet - 1 (29999 / 74999) and finishes 250ms later (well past preview.due).
    const earlyStart = previewAt + variant.quiet - 1
    const earlyEnd = earlyStart + READ_DURATION_MS
    f.advanceTo(earlyEnd)
    assert.ok(f.now() >= preview.due)
    assert.equal(
      await f.observeDirect({readStartedAt: earlyStart, readCompletedAt: earlyEnd}),
      false,
      'Early reread start finishing past preview.due must never authorize capture'
    )
    assert.equal(f.db.pending().staged.capture, undefined)
    assert.equal(f.db.take(ticket, 'early-worker'), null)
    assert.equal(f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_CAPTURED').length, 0)

    // Advance past due + READ_DURATION_MS; missing, future, reversed, non-integer, or pre-dispatch timings must never capture.
    const exactStart = previewAt + variant.quiet
    const exactEnd = exactStart + READ_DURATION_MS
    f.advanceTo(exactEnd)
    const badTimings = [
      undefined,
      null,
      {},
      {readStartedAt: exactStart},
      {readCompletedAt: exactEnd},
      {readStartedAt: exactEnd + 1, readCompletedAt: exactEnd + 2},
      {readStartedAt: exactStart, readCompletedAt: exactEnd + 1},
      {readStartedAt: exactStart + 100, readCompletedAt: exactStart + 99},
      {readStartedAt: exactStart + 0.5, readCompletedAt: exactEnd},
      {readStartedAt: attempted - 1, readCompletedAt: exactEnd}
    ]
    for (const bad of badTimings) {
      let authorized
      try {
        authorized = await f.observeDirect(bad)
      } catch {
        authorized = false
      }
      assert.equal(authorized, false, 'Invalid timing authorized capture: ' + JSON.stringify(bad))
      assert.equal(f.db.pending().staged.capture, undefined)
      assert.equal(f.db.take(ticket, 'invalid-timing'), null)
      assert.equal(f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_CAPTURED').length, 0)
    }

    // Exact boundary start === preview.due is allowed.
    assert.equal(await f.observeDirect({readStartedAt: exactStart, readCompletedAt: exactEnd}), true)
    const cap = f.db.pending().staged.capture
    assert.equal(cap.rereadStartedAt, exactStart)
    assert.equal(cap.rereadCompletedAt, exactEnd)
    assert.equal(cap.due, preview.due)
    if (variant.label === 'editing') assert.equal(cap.editing, true)
    if (variant.label === 'defective') assert.ok(cap.defect)

    await f.finish()
    const {audit} = f.auditAndVerify(1)
    assertEventAndStagingConsistency(audit)
    if (variant.label === 'defective') {
      // Confirm marker-dispatch release on repair carries source read timing and matches atomic event.at.
      const repairConfirm = audit.log.find(e => e.event === 'SOURCE_CONFIRMED' && e.parent === job)
      const next = audit.log[audit.log.indexOf(repairConfirm) + 1]
      assert.equal(next.event, 'SIGNAL')
      assert.equal(next.type, 'marker-dispatch')
      assert.equal(next.at, repairConfirm.at)
      assert.equal(repairConfirm.sourceReadCompletedAt - repairConfirm.sourceReadStartedAt, READ_DURATION_MS)
    }
  })
}

test('P2(1d): preview.due stays unclipped while scheduler job.due clips to ticket.until and resume cannot shorten quiet', async t => {
  const f = createQuietSession(t, {cutoff: 60000})
  const {job, previewAt} = await observeAnswer(f)
  const pending = f.db.pending()
  const cutoff = f.db.status().cutoff
  const expectedUnclippedDue = previewAt + QUIET_CLEAN_MS
  assert.ok(expectedUnclippedDue > cutoff)
  assert.equal(pending.staged.preview.due, expectedUnclippedDue)
  assert.equal(pending.due, cutoff)

  const obsEv = f.db.audit().log.findLast(e => e.job === job && e.event === 'FILE_OBSERVED')
  assert.equal(obsEv.due, expectedUnclippedDue)

  assert.equal(f.db.control('pause'), 'PAUSED')
  f.advanceTo(cutoff - 1)
  assert.equal(f.db.control('resume'), 'ACTIVE')
  assert.equal(f.db.pending().due, cutoff)
  assert.equal(await f.observeDirect({readStartedAt: cutoff - 1, readCompletedAt: cutoff - 1}), false)

  const end = await f.finish()
  assert.equal(end.mode, 'WRAPPED')
  assert.equal(f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_CAPTURED').length, 0)
  validateLedger(f.db.audit(), reproducible, f.db.bytes)
})

// ---------------------------------------------------------------------------
// (2) Independent verification against timing tampering & older compatibility
// ---------------------------------------------------------------------------

test('P2(2a): timing tampering fails both verifyExport and validateLedger even with regenerated summary and manifest', async t => {
  const f = createQuietSession(t, {
    change: (bytes, {header: h}) => h.stage === 'answer' ? injectEditingTokens(bytes) : bytes
  })
  await f.finish()
  f.auditAndVerify(1)

  const answerParts = st => {
    const answerJob = st.jobs.find(j => j.stage === 'answer')
    const offer = answerJob.offers.at(-1)
    const obsEv = st.log.findLast(e => e.job === answerJob.id && e.event === 'FILE_OBSERVED')
    const capEv = st.log.findLast(e => e.job === answerJob.id && e.event === 'FILE_CAPTURED')
    const confIdx = st.log.findIndex(e => e.event === 'SOURCE_CONFIRMED' && e.parent === answerJob.id)
    const confEv = st.log[confIdx]
    const pickupEv = st.log[confIdx + 1]
    const reviewJob = st.jobs.find(j => j.id === confEv.job)
    return {answerJob, offer, obsEv, capEv, confEv, pickupEv, reviewJob}
  }

  const mutations = [
    ['early-start-late-completion', st => {
      const {offer, capEv} = answerParts(st)
      offer.staged.capture.rereadStartedAt = offer.staged.capture.due - 1
      capEv.rereadStartedAt = capEv.due - 1
    }],
    ['removed-preview-timing', st => {
      const {offer, obsEv} = answerParts(st)
      for (const k of ['readStartedAt', 'readCompletedAt', 'due']) {
        delete offer.staged.preview[k]
        delete obsEv[k]
      }
    }],
    ['removed-capture-timing', st => {
      const {offer, capEv} = answerParts(st)
      for (const k of ['rereadStartedAt', 'rereadCompletedAt', 'due']) {
        delete offer.staged.capture[k]
        delete capEv[k]
      }
    }],
    ['removed-reread-start-only', st => {
      const {offer, capEv} = answerParts(st)
      delete offer.staged.capture.rereadStartedAt
      delete capEv.rereadStartedAt
    }],
    ['removed-source-timing', st => {
      const {confEv} = answerParts(st)
      delete confEv.sourceReadStartedAt
      delete confEv.sourceReadCompletedAt
    }],
    ['wrong-due-shortened', st => {
      const {offer, obsEv, capEv} = answerParts(st)
      offer.staged.preview.due -= 1
      obsEv.due -= 1
      offer.staged.capture.due -= 1
      capEv.due -= 1
    }],
    ['wrong-due-extended-editing-dropped', st => {
      const {offer, capEv} = answerParts(st)
      delete offer.staged.capture.editing
      delete capEv.editing
    }],
    ['capture-due-mismatch-preview', st => {
      const {offer, capEv} = answerParts(st)
      offer.staged.capture.due -= 1
      capEv.due -= 1
    }],
    ['inconsistent-staged-preview-due', st => {
      const {offer} = answerParts(st)
      offer.staged.preview.due += 1
    }],
    ['inconsistent-staged-preview-read-start', st => {
      const {offer} = answerParts(st)
      offer.staged.preview.readStartedAt -= 1
    }],
    ['inconsistent-staged-capture-reread-start', st => {
      const {offer} = answerParts(st)
      offer.staged.capture.rereadStartedAt += 1
    }],
    ['inconsistent-staged-capture-reread-end', st => {
      const {offer} = answerParts(st)
      offer.staged.capture.rereadCompletedAt -= 1
    }],
    ['inconsistent-staged-capture-due', st => {
      const {offer} = answerParts(st)
      offer.staged.capture.due += 1
    }],
    ['reversed-preview-read', st => {
      const {offer, obsEv} = answerParts(st)
      const badStart = offer.staged.preview.readCompletedAt + 1
      offer.staged.preview.readStartedAt = badStart
      obsEv.readStartedAt = badStart
    }],
    ['reversed-reread', st => {
      const {offer, capEv} = answerParts(st)
      const badEnd = offer.staged.capture.rereadStartedAt - 1
      offer.staged.capture.rereadCompletedAt = badEnd
      capEv.rereadCompletedAt = badEnd
    }],
    ['reread-completed-after-capture', st => {
      const {offer, capEv} = answerParts(st)
      const badEnd = offer.staged.capture.at + 1
      offer.staged.capture.rereadCompletedAt = badEnd
      capEv.rereadCompletedAt = badEnd
    }],
    ['source-read-before-capture', st => {
      const {offer, confEv} = answerParts(st)
      confEv.sourceReadStartedAt = offer.staged.capture.at - 1
    }],
    ['source-read-reversed', st => {
      const {confEv} = answerParts(st)
      confEv.sourceReadCompletedAt = confEv.sourceReadStartedAt - 1
    }],
    ['premature-release-before-source-complete', st => {
      const {confEv} = answerParts(st)
      confEv.sourceReadStartedAt += 50
      confEv.sourceReadCompletedAt += 50
    }],
    ['premature-release-before-capture', st => {
      const {offer, confEv, pickupEv, reviewJob} = answerParts(st)
      const earlyAt = offer.staged.capture.at - 1
      confEv.at = earlyAt
      confEv.sourceReadStartedAt = earlyAt - READ_DURATION_MS
      confEv.sourceReadCompletedAt = earlyAt
      pickupEv.at = earlyAt
      reviewJob.claim.at = earlyAt
    }]
  ]

  for (const [name, mutate] of mutations) {
    const {dir, state} = tamperExport(f, name, mutate)
    assertIntegrityRejects(() => verifyExport(dir), `verifyExport(${name})`)
    assertIntegrityRejects(() => validateLedger(state, reproducible, f.db.bytes), `validateLedger(${name})`)
  }

  // Also verify summarize() counts earlyStarts / unknownStarts on tampered states without crashing.
  {
    const earlyState = structuredClone(f.db.audit())
    const {offer, capEv} = answerParts(earlyState)
    offer.staged.capture.rereadStartedAt = offer.staged.capture.due - 1
    capEv.rereadStartedAt = capEv.due - 1
    assert.equal(summarize(earlyState, reproducible, f.now()).counts.settlement.earlyStarts, 1)

    const unknownState = structuredClone(f.db.audit())
    const parts = answerParts(unknownState)
    delete parts.offer.staged.capture.rereadStartedAt
    delete parts.capEv.rereadStartedAt
    assert.equal(summarize(unknownState, reproducible, f.now()).counts.settlement.unknownStarts, 1)
  }

  // Withdrawn FILE_CAPTURED inside SOURCE_REOPENED must also reject early-start tampering.
  {
    const fr = createQuietSession(t)
    const {previewAt, doc} = await observeAnswer(fr)
    fr.advanceTo(previewAt + QUIET_CLEAN_MS)
    assert.ok((await fr.read())?.receipt)
    updateCleanDoc(doc, 'Mutated before release to create SOURCE_REOPENED.')
    fr.reopen()
    await fr.finish()
    fr.auditAndVerify(1)

    const {dir, state} = tamperExport(fr, 'reopened-withdrawn-early-start', st => {
      const reopened = st.log.find(e => e.event === 'SOURCE_REOPENED')
      reopened.withdrawn[0].rereadStartedAt = reopened.withdrawn[0].due - 1
    })
    assertIntegrityRejects(() => verifyExport(dir), 'verifyExport(reopened-withdrawn-early-start)')
    assertIntegrityRejects(() => validateLedger(state, reproducible, fr.db.bytes), 'validateLedger(reopened-withdrawn-early-start)')
  }
})

test('P2(2b): older unmarked protocol 2 records and non-protocol-2 grants remain verifiable with no inferred keys', async t => {
  // 1. Older unmarked protocol 2 export (no settlementVersion, no P2 timing fields).
  const f = createQuietSession(t)
  await f.finish()
  f.auditAndVerify(1)

  const {dir, state, observedAt} = tamperExport(f, 'legacy-unmarked-p2', st => {
    delete st.settlementVersion
    for (const j of [...st.jobs, st.current].filter(Boolean)) {
      for (const o of j.offers) {
        if (o.staged?.preview) {
          delete o.staged.preview.readStartedAt
          delete o.staged.preview.readCompletedAt
          delete o.staged.preview.due
        }
        if (o.staged?.capture) {
          delete o.staged.capture.rereadStartedAt
          delete o.staged.capture.rereadCompletedAt
          delete o.staged.capture.due
          delete o.staged.capture.editing
        }
      }
    }
    for (const e of st.log) {
      if (e.event === 'FILE_OBSERVED') {
        delete e.readStartedAt
        delete e.readCompletedAt
        delete e.due
      } else if (e.event === 'FILE_CAPTURED') {
        delete e.rereadStartedAt
        delete e.rereadCompletedAt
        delete e.due
        delete e.editing
      } else if (e.event === 'SOURCE_CONFIRMED') {
        delete e.sourceReadStartedAt
        delete e.sourceReadCompletedAt
      }
    }
  })

  validateLedger(state, reproducible, f.db.bytes)
  const report = verifyExport(dir)
  assert.equal(report.replayedAcceptances, 1)
  assert.equal(report.reproducedPrograms, 4)
  assert.equal(summarize(state, reproducible, observedAt).counts.settlement, undefined)
  assert.ok(fileHistory(state).rows.every(r => r.settlement === undefined))

  // 2. Non-protocol-2 private-file grant stays unmarked with no settlement summary or row keys.
  const legacy = simulated(t)
  const legacyEnd = await legacy.finish()
  const legacyAudit = legacy.db.audit()
  assert.equal(legacyAudit.mode, 'COMPLETE')
  assert.equal(legacyAudit.settlementVersion, undefined)
  assert.equal(legacyEnd.counts.settlement, undefined)
  assert.ok(fileHistory(legacyAudit).rows.every(r => r.settlement === undefined))
  const legacyDir = join(legacy.folder, 'legacy-export')
  exportStudy(legacy.db, legacyDir)
  const legacyReport = verifyExport(legacyDir)
  assert.equal(legacyReport.replayedAcceptances, 1)
  assert.equal(legacyReport.reproducedPrograms, 4)
})

// ---------------------------------------------------------------------------
// (3) Duplicate events cannot shorten/postpone maturity or add listeners;
//     serve() and listener lifecycle under deterministic fake timers
// ---------------------------------------------------------------------------

test('P2(3): duplicate events during serve() cannot shorten/postpone maturity or add listeners, and cleanup is exact', async t => {
  // Lifecycle A: duplicate hint bursts + duplicate signals during answer quiet wait, then exact maturity & completion.
  {
    const f = createQuietSession(t)
    const timers = installFakeTimers(t, f)
    const ac = new AbortController()
    let listenCalls = 0
    let closeCalls = 0
    let activeListeners = 0
    let abortListeners = 0
    let emitHint = null

    const origAdd = ac.signal.addEventListener.bind(ac.signal)
    const origRemove = ac.signal.removeEventListener.bind(ac.signal)
    ac.signal.addEventListener = (type, fn, opts) => {
      if (type === 'abort') abortListeners++
      return origAdd(type, fn, opts)
    }
    ac.signal.removeEventListener = (type, fn, opts) => {
      if (type === 'abort') abortListeners--
      return origRemove(type, fn, opts)
    }

    const listen = notify => {
      listenCalls++
      activeListeners++
      emitHint = notify
      return () => {
        activeListeners--
        closeCalls++
        emitHint = null
      }
    }

    const states = []
    let stateWaiter = null
    const onState = s => {
      states.push(s)
      if (stateWaiter && stateWaiter.pred(s, states.length)) {
        const resolve = stateWaiter.resolve
        stateWaiter = null
        resolve(s)
      }
    }
    const waitState = pred => new Promise(resolve => {
      const last = states.at(-1)
      if (last && pred(last, states.length)) return resolve(last)
      stateWaiter = {pred, resolve}
    })
    const waitNextState = () => {
      const target = states.length + 1
      return waitState((_s, count) => count >= target)
    }

    const done = serve(f.driver, listen, {now: f.now, signal: ac.signal, onState})
    assert.equal(listenCalls, 1)
    assert.equal(activeListeners, 1)
    assert.equal(abortListeners, 1)

    // Advance serve() until answer has a persisted preview.
    let state = await waitNextState()
    for (let i = 0; i < 40; i++) {
      if (state.stage === 'answer' && f.db.pending()?.staged?.preview) break
      const next = waitNextState()
      timers.advance(Math.max(0, state.due - f.now()))
      state = await next
    }

    const pending = f.db.pending()
    const ticket = pending.ticket
    const previewAt = pending.staged.preview.at
    const expectedDue = previewAt + QUIET_CLEAN_MS
    assert.equal(pending.staged.preview.due, expectedDue)
    assert.equal(pending.due, expectedDue)
    assert.equal(timers.activeCount, 1)
    assert.equal(timers.lastDelay, QUIET_CLEAN_MS)

    const readsBefore = f.providerReads.length
    const sendsBefore = f.sends.length

    // Burst repeated duplicate hints & signals across the quiet window.
    for (const [idx, offsetMs] of [0, 1, 20, 20, 500, 15000, 29998, 29999].entries()) {
      const delta = (previewAt + offsetMs) - f.now()
      if (delta > 0) assert.equal(timers.advance(delta), 0, 'Quiet timer fired early at +' + offsetMs + 'ms')

      // Duplicate identical and distinct event signals must not alter due.
      f.db.signal(ticket, {type: 'event', id: 'dup-hint'})
      f.db.signal(ticket, {type: 'event', id: 'hint-' + idx})

      const next = waitNextState()
      emitHint()
      emitHint()
      emitHint()
      state = await next

      assert.equal(f.providerReads.length, readsBefore, 'Duplicate hint triggered read at +' + offsetMs + 'ms')
      assert.equal(f.sends.length, sendsBefore, 'Duplicate hint triggered send at +' + offsetMs + 'ms')
      assert.equal(f.db.pending().due, expectedDue, 'Due shifted at +' + offsetMs + 'ms')
      assert.equal(f.db.pending().staged.preview.due, expectedDue)
      assert.equal(f.db.pending().staged.capture, undefined)
      assert.equal(timers.activeCount, 1)
      assert.equal(timers.lastDelay, expectedDue - f.now())
      assert.equal(listenCalls, 1)
      assert.equal(activeListeners, 1)
      assert.equal(abortListeners, 1)
    }

    // Advancing exactly +1ms reaches maturity without postponement.
    const atMaturity = waitNextState()
    assert.equal(timers.advance(1), 1)
    state = await atMaturity
    assert.ok(f.providerReads.length > readsBefore)

    // Finish the rest of the study through serve().
    for (let i = 0; i < 40 && state.mode === 'ACTIVE'; i++) {
      const next = waitNextState()
      timers.advance(Math.max(0, state.due - f.now()))
      state = await next
    }
    const finalState = await done
    assert.equal(finalState.mode, 'COMPLETE')
    assert.equal(activeListeners, 0)
    assert.equal(closeCalls, 1)
    assert.equal(abortListeners, 0)
    assert.equal(timers.activeCount, 0)

    const {audit} = f.auditAndVerify(1)
    const answerRow = fileHistory(audit).rows.find(r => r.stage === 'answer')
    assert.equal(answerRow.settlement.due, expectedDue)
    assert.equal(answerRow.settlement.rereadStartedAt, expectedDue)
    assert.equal(answerRow.settlement.lateMs, 0)
    assert.equal(answerRow.settlement.providerReadMs, READ_DURATION_MS)
  }

  // Lifecycle B: abort during quiet wait immediately clears timer and listeners with 0 extra reads.
  {
    const f = createQuietSession(t)
    const timers = installFakeTimers(t, f)
    const ac = new AbortController()
    let activeListeners = 0
    let closeCalls = 0
    let abortListeners = 0
    const origAdd = ac.signal.addEventListener.bind(ac.signal)
    const origRemove = ac.signal.removeEventListener.bind(ac.signal)
    ac.signal.addEventListener = (type, fn, opts) => {
      if (type === 'abort') abortListeners++
      return origAdd(type, fn, opts)
    }
    ac.signal.removeEventListener = (type, fn, opts) => {
      if (type === 'abort') abortListeners--
      return origRemove(type, fn, opts)
    }
    const listen = () => {
      activeListeners++
      return () => { activeListeners--; closeCalls++ }
    }

    const states = []
    let stateWaiter = null
    const onState = s => {
      states.push(s)
      if (stateWaiter && states.length >= stateWaiter.target) {
        const resolve = stateWaiter.resolve
        stateWaiter = null
        resolve(s)
      }
    }
    const waitNextState = () => new Promise(resolve => {
      stateWaiter = {target: states.length + 1, resolve}
    })

    const done = serve(f.driver, listen, {now: f.now, signal: ac.signal, onState})
    let state = await waitNextState()
    for (let i = 0; i < 40; i++) {
      if (state.stage === 'answer' && f.db.pending()?.staged?.preview) break
      const next = waitNextState()
      timers.advance(Math.max(0, state.due - f.now()))
      state = await next
    }

    const previewAt = f.db.pending().staged.preview.at
    const readsBefore = f.providerReads.length
    assert.equal(timers.advance(15000), 0)
    assert.equal(timers.activeCount, 1)
    assert.equal(activeListeners, 1)
    assert.equal(abortListeners, 1)

    ac.abort()
    await done
    assert.equal(activeListeners, 0)
    assert.equal(closeCalls, 1)
    assert.equal(abortListeners, 0)
    assert.equal(timers.activeCount, 0)
    assert.equal(f.providerReads.length, readsBefore)
    assert.equal(f.db.pending().staged.capture, undefined)
    assert.equal(f.db.pending().staged.preview.due, previewAt + QUIET_CLEAN_MS)
  }
})
