// C1-C5 offline test suite for quiet-window maturity, red regression on pause/resume,
// mutation & post-capture/process-reopen boundaries, synthetic timing replays, and
// confirmed undelivered backoff vs unknown staged delivery.
import test from 'node:test'
import assert from 'node:assert/strict'
import {key} from '../src/runs/state.mjs'
import {quietMs} from '../src/research/settlement.mjs'
import {sha256} from '../src/research/files.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {measureQuiet, measureBackoff, DEFAULT_CANDIDATES} from './sfw-quiet-measure.mjs'
import {
  ACCOUNT,
  QUIET_CLEAN_MS,
  QUIET_EXTENDED_MS,
  READ_DURATION_MS,
  createQuietSession,
  damageSyntax,
  injectEditingTokens,
  updateCleanDoc
} from './sfw-quiet-harness.mjs'

// Embedded synthetic boundary parameters.
const DUPLICATE_HINTS_MS = [20, 20, 29998, 29999]
const CHANGE_AT_MS = 29990
const TEST_AGAIN_AT_MS = [30000, 59989, 59990]
const EXPECTED_NEW_CLEAN_DUE_MS = 59990

// Embedded relative synthetic timing sequences (ms from first FILE_OBSERVED
// of `answer`).
// For sequences containing SOURCE_REOPENED:
//   `reopen()` splices pre-release FILE_CAPTURED/ORIGINAL/PROCESSED/OFFER_RESERVED
//   events into `SOURCE_REOPENED.withdrawn`, so top-level traces omit the pre-release
//   capture timestamp. We interpolate only that single pre-release capture starting at
//   exact maturity (`lastObservedMs + 30000`, completing at `+30250` with the 250ms
//   full read), strictly between maturity and the synthetic SOURCE_REOPENED timestamp.
const SYNTHETIC_SEQUENCES = [
  {
    name: 'two damaged drafts before clean capture',
    events: [
      {ms: 0,      event: 'FILE_OBSERVED', bad: true},
      {ms: 78500,  event: 'FILE_OBSERVED', bad: true},
      {ms: 157000, event: 'FILE_OBSERVED', bad: false},
      {ms: 191000, event: 'FILE_CAPTURED', bad: false},
      {ms: 191040, event: 'ORIGINAL',      bad: false},
      {ms: 191050, event: 'PROCESSED',     bad: false}
    ]
  },
  {
    name: 'SOURCE_REOPENED before release after first clean observation',
    interpolatedPreReleaseCaptureStartMs: 30000,
    events: [
      {ms: 0,     event: 'FILE_OBSERVED',   bad: false},
      {ms: 40000, event: 'SOURCE_REOPENED', bad: false},
      {ms: 46000, event: 'FILE_OBSERVED',   bad: false},
      {ms: 80500, event: 'FILE_CAPTURED',   bad: false},
      {ms: 80550, event: 'ORIGINAL',        bad: false},
      {ms: 80565, event: 'PROCESSED',       bad: false}
    ]
  },
  {
    name: 'SOURCE_REOPENED before release after two clean observations',
    interpolatedPreReleaseCaptureStartMs: 64500,
    events: [
      {ms: 0,      event: 'FILE_OBSERVED',   bad: false},
      {ms: 34500,  event: 'FILE_OBSERVED',   bad: false},
      {ms: 73000,  event: 'SOURCE_REOPENED', bad: false},
      {ms: 78000,  event: 'FILE_OBSERVED',   bad: false},
      {ms: 112500, event: 'FILE_CAPTURED',   bad: false},
      {ms: 112560, event: 'ORIGINAL',        bad: false},
      {ms: 112575, event: 'PROCESSED',       bad: false}
    ]
  },
  {
    name: 'single damaged draft before clean capture',
    events: [
      {ms: 0,      event: 'FILE_OBSERVED', bad: true},
      {ms: 79000,  event: 'FILE_OBSERVED', bad: false},
      {ms: 113000, event: 'FILE_CAPTURED', bad: false},
      {ms: 113045, event: 'ORIGINAL',      bad: false},
      {ms: 113060, event: 'PROCESSED',     bad: false}
    ]
  }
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
    previewAt: p.staged.preview.at,
    doc: f.current()
  }
}

test('C1: 34 clean candidates complete maturity and source release with 0 early starts', async () => {
  assert.equal(quietMs(false), QUIET_CLEAN_MS)
  assert.equal(quietMs(true), QUIET_EXTENDED_MS)
  const report = await measureQuiet({candidates: DEFAULT_CANDIDATES, readDurationMs: READ_DURATION_MS})
  assert.equal(report.benchmark, 'sfw-quiet-c1')
  assert.equal(report.config.candidates, 34)
  assert.equal(report.config.readDurationMs, 250)
  assert.equal(report.observations.length, 34)
  assert.equal(report.earlyStarts, 0)

  assert.equal(report.instrumented.recheckStartFromPreviewMs.samples, 34)
  assert.equal(report.instrumented.recheckStartFromPreviewMs.unknown, 0)
  assert.equal(report.instrumented.recheckStartFromPreviewMs.minMs, QUIET_CLEAN_MS)
  assert.equal(report.instrumented.recheckStartFromPreviewMs.medianMs, QUIET_CLEAN_MS)
  assert.equal(report.instrumented.recheckStartFromPreviewMs.p95Ms, QUIET_CLEAN_MS)
  assert.equal(report.instrumented.recheckStartFromPreviewMs.maxMs, QUIET_CLEAN_MS)

  assert.equal(report.instrumented.captureFromPreviewMs.samples, 34)
  assert.equal(report.instrumented.captureFromPreviewMs.medianMs, QUIET_CLEAN_MS + READ_DURATION_MS)
  assert.equal(report.instrumented.captureFromPreviewMs.p95Ms, QUIET_CLEAN_MS + READ_DURATION_MS)
  assert.equal(report.instrumented.captureFromPreviewMs.maxMs, QUIET_CLEAN_MS + READ_DURATION_MS)

  assert.equal(report.instrumented.releaseFromPreviewMs.samples, 34)
  assert.equal(report.instrumented.releaseFromPreviewMs.medianMs, QUIET_CLEAN_MS + 2 * READ_DURATION_MS)
  assert.equal(report.instrumented.releaseFromPreviewMs.p95Ms, QUIET_CLEAN_MS + 2 * READ_DURATION_MS)
  assert.equal(report.instrumented.releaseFromPreviewMs.maxMs, QUIET_CLEAN_MS + 2 * READ_DURATION_MS)

  assert.equal(report.instrumented.rereadDurationMs.medianMs, READ_DURATION_MS)
  assert.equal(report.instrumented.releaseReadDurationMs.medianMs, READ_DURATION_MS)

  assert.equal(report.totals.sends, 34)
  assert.equal(report.totals.providerFullReads, 34 * 3)
  assert.equal(report.totals.fileObservedEvents, 34)
  assert.equal(report.totals.fileCapturedEvents, 34)
  assert.equal(report.totals.sourceConfirmedEvents, 34)
  assert.ok(report.wallRuntimeMs >= 0)

  assert.equal(report.durable.stableCaptureMs.samples, 34)
  assert.equal(report.durable.stableCaptureMs.unknown, 0)
  assert.equal(report.durable.stableCaptureMs.medianMs, QUIET_CLEAN_MS + READ_DURATION_MS)
  assert.equal(report.durable.sourceConfirmFromPreviewMs.samples, 34)
  assert.equal(report.durable.sourceConfirmFromPreviewMs.unknown, 0)
  assert.equal(report.durable.sourceConfirmFromPreviewMs.medianMs, QUIET_CLEAN_MS + 2 * READ_DURATION_MS)
  assert.equal(report.durable.rereadStartFromPreviewMs.samples, 34)
  assert.equal(report.durable.rereadStartFromPreviewMs.unknown, 0)
  assert.equal(report.durable.rereadStartFromPreviewMs.minMs, QUIET_CLEAN_MS)
  assert.equal(report.durable.rereadStartFromPreviewMs.medianMs, QUIET_CLEAN_MS)
  assert.equal(report.durable.rereadStartFromPreviewMs.p95Ms, QUIET_CLEAN_MS)
  assert.equal(report.durable.rereadStartFromPreviewMs.maxMs, QUIET_CLEAN_MS)
  assert.equal(report.durable.observability.withPreviewDue, 34)
  assert.equal(report.durable.observability.withDurableRereadStart, 34)
  assert.equal(report.durable.observability.withStatusSettlementMetrics, 34)
  assert.deepEqual(report.durable.observability.missingFields, [])
  for (const obs of report.observations) {
    assert.equal(obs.durable.previewDue, obs.persistedPreviewAt + QUIET_CLEAN_MS)
    assert.equal(obs.durable.rereadStartedAt, obs.recheckReadStart)
  }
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
  test('C2/C4 red regression: pause + ' + (variant.quiet - 1) + 'ms + resume on ' + variant.label +
    ' must not reset due or start early 250ms read', async t => {
    const f = createQuietSession(t, {change: variant.change})
    const {offer, job, previewAt} = await observeAnswer(f)
    assert.equal(f.db.pending().due, previewAt + variant.quiet)
    if (variant.label === 'defective') assert.ok(f.db.pending().staged.preview.defect)
    if (variant.label === 'editing') assert.equal(f.db.pending().staged.preview.editing, true)

    const readsBeforePause = f.providerReads.length
    assert.equal(f.db.control('pause'), 'PAUSED')
    f.advance(variant.quiet - 1)
    assert.equal(f.db.control('resume'), 'ACTIVE')

    const dueAfterResume = f.db.pending().due
    await f.wake()

    const earlyReads = f.providerReads.slice(readsBeforePause)
    assert.equal(
      earlyReads.length,
      0,
      'Expected 0 provider reads at +' + (variant.quiet - 1) + 'ms after pause/resume, saw ' +
        JSON.stringify(earlyReads.map(r => ({startDelta: r.start - previewAt, endDelta: r.end - previewAt})))
    )
    assert.ok(
      dueAfterResume >= previewAt + variant.quiet,
      'resume must preserve quiet maturity due >= ' + (previewAt + variant.quiet) + ', got ' + dueAfterResume
    )
    assert.equal(f.db.pending()?.staged?.capture, undefined)

    // Exactly +1ms reaches maturity: full reread is now allowed and starts at exact +quiet.
    f.advance(1)
    await f.wake()
    const answerReads = f.providerReads.filter(r => r.offer === offer && r.purpose === 'read' && r.full)
    assert.equal(answerReads.length, 2)
    assert.equal(answerReads[1].start - previewAt, variant.quiet)
    assert.equal(answerReads[1].end - previewAt, variant.quiet + READ_DURATION_MS)

    if (variant.label === 'defective') {
      const s = f.db.audit()
      const firstAnswer = s.jobs.find(j => j.id === job)
      assert.ok(firstAnswer?.result?.repair, 'Defective file cannot be approved')
      assert.equal(s.work.accepted.length, 0)
      assert.ok(s.log.some(e => e.event === 'REPAIR_DUE' && e.job === job))
    }

    await f.finish()
    f.auditAndVerify(1)
  })
}

test('C2/C4: exact quiet boundaries, duplicate hints [20, 20, 29998, 29999], and missing hints', async t => {
  // Duplicate hints on clean candidate must coalesce with 0 extra provider calls.
  {
    const f = createQuietSession(t)
    const {offer, previewAt} = await observeAnswer(f)
    const initialReads = f.providerReads.length

    for (const offsetMs of DUPLICATE_HINTS_MS) {
      f.advanceTo(previewAt + offsetMs)
      await f.wake()
      assert.equal(f.providerReads.length, initialReads, 'Unexpected read at duplicate hint +' + offsetMs + 'ms')
      assert.equal(f.db.pending().staged.capture, undefined)
    }

    // Eligibility at +30000ms is true.
    f.advanceTo(previewAt + QUIET_CLEAN_MS)
    await f.wake()
    const reread = f.providerReads.filter(r => r.offer === offer && r.purpose === 'read' && r.full)
    assert.equal(reread.length, 2)
    assert.equal(reread[1].start - previewAt, QUIET_CLEAN_MS)
    await f.finish()
    f.auditAndVerify(1)
  }

  // Missing hints (no wakes before due) on clean, defective, and editing candidates.
  for (const kind of ['clean', 'defective', 'editing']) {
    const quiet = kind === 'clean' ? QUIET_CLEAN_MS : QUIET_EXTENDED_MS
    const change = kind === 'defective'
      ? (bytes, {header: h}) => h.stage === 'answer' && h.revision === 1 ? damageSyntax(bytes) : bytes
      : kind === 'editing'
        ? (bytes, {header: h}) => h.stage === 'answer' ? injectEditingTokens(bytes) : bytes
        : undefined
    const f = createQuietSession(t, {change})
    const {offer, job, previewAt} = await observeAnswer(f)
    assert.equal(f.db.status().due, previewAt + quiet)

    const readsBefore = f.providerReads.length
    f.advanceTo(previewAt + quiet - 1)
    assert.equal(await f.read(), null)
    assert.equal(f.providerReads.length, readsBefore)

    // Advance strictly to returned deadline with no hints in between.
    f.advanceTo(f.db.status().due)
    await f.wake()
    const rereads = f.providerReads.filter(r => r.offer === offer && r.purpose === 'read' && r.full)
    assert.equal(rereads.length, 2)
    assert.equal(rereads[1].start - previewAt, quiet)

    if (kind === 'defective') {
      const first = f.db.audit().jobs.find(j => j.id === job)
      assert.ok(first?.result?.repair, 'Defective file must route to repair, never approval')
    }

    await f.finish()
    f.auditAndVerify(1)
  }
})

test('C2/C4: change at +29990 resets clean due to 59990 (ineligible at 30000 and 59989, eligible at 59990)', async t => {
  const f = createQuietSession(t)
  const {offer, previewAt, doc} = await observeAnswer(f)
  assert.equal(f.db.pending().due, previewAt + QUIET_CLEAN_MS)

  // Mutate and observe the updated file at +29990ms.
  f.advanceTo(previewAt + CHANGE_AT_MS)
  updateCleanDoc(doc, 'Updated clean submission at +29990ms.')
  assert.equal(await f.observeDirect(), false)
  assert.equal(f.db.pending().staged.preview.at, previewAt + CHANGE_AT_MS)
  assert.equal(f.db.pending().due, previewAt + EXPECTED_NEW_CLEAN_DUE_MS)

  const readsBefore = f.providerReads.length
  // Not eligible at +30000 or +59989.
  for (const offsetMs of TEST_AGAIN_AT_MS.slice(0, 2)) {
    f.advanceTo(previewAt + offsetMs)
    await f.wake()
    assert.equal(f.providerReads.length, readsBefore, 'Unexpected read at +' + offsetMs + 'ms')
    assert.equal(f.db.pending().staged.capture, undefined)
  }

  // Eligible at +59990.
  f.advanceTo(previewAt + TEST_AGAIN_AT_MS[2])
  await f.wake()
  const rereads = f.providerReads.filter(r => r.offer === offer && r.purpose === 'read' && r.full)
  assert.equal(rereads.length, 2)
  assert.equal(rereads[1].start - previewAt, EXPECTED_NEW_CLEAN_DUE_MS)

  await f.finish()
  const {audit} = f.auditAndVerify(1)
  assert.equal(audit.jobs.find(j => j.stage === 'answer').result.original.sha256, sha256(doc.bytes))
})

for (const dimension of ['fileId', 'version', 'sha256', 'diagnosis']) {
  test('C2/C4: mutation dimension ' + dimension + ' resets quiet window before capture', async t => {
    let answerCertifyCalls = 0
    const diagnosisPolicy = dimension === 'diagnosis' ? Object.freeze({
      ...reproducible,
      certify(request, receipt, reference) {
        if (request.header.stage === 'answer' && request.header.revision === 1) {
          answerCertifyCalls++
          return reproducible.reject(
            receipt,
            answerCertifyCalls === 1 ? 'Missing diagnosis A' : 'Missing diagnosis B'
          )
        }
        return reproducible.certify(request, receipt, reference)
      }
    }) : reproducible

    const f = createQuietSession(t, {policy: diagnosisPolicy})
    const {offer, job, previewAt, doc} = await observeAnswer(f)
    const firstQuiet = dimension === 'diagnosis' ? QUIET_EXTENDED_MS : QUIET_CLEAN_MS
    assert.equal(f.db.pending().due, previewAt + firstQuiet)

    if (dimension === 'fileId') doc.id = key()
    else if (dimension === 'version') doc.version = key()
    else if (dimension === 'sha256') {
      doc.bytes = Buffer.from(doc.correct.toString().replace('A passage to review.', 'Mutated sha256 content only.'))
    }
    // For 'diagnosis': fileId, version, and sha256 stay identical; only certify diagnosis changes.

    f.advanceTo(previewAt + firstQuiet)
    await f.wake()

    // Reread observes the mutation and must reset maturity instead of capturing.
    const pendingAfter = f.db.pending()
    assert.ok(pendingAfter && pendingAfter.ticket.offer === offer)
    assert.equal(pendingAfter.staged.capture, undefined)
    const secondPreviewAt = pendingAfter.staged.preview.at
    assert.equal(secondPreviewAt, previewAt + firstQuiet + READ_DURATION_MS)
    assert.equal(pendingAfter.due, secondPreviewAt + firstQuiet)
    if (dimension === 'diagnosis') assert.equal(pendingAfter.staged.preview.defect, 'Missing diagnosis B')

    const readsBeforeSecond = f.providerReads.length
    f.advanceTo(secondPreviewAt + firstQuiet - 1)
    await f.wake()
    assert.equal(f.providerReads.length, readsBeforeSecond)
    assert.equal(f.db.pending().staged.capture, undefined)

    f.advanceTo(secondPreviewAt + firstQuiet)
    await f.wake()

    await f.finish()
    const {audit} = f.auditAndVerify(1)
    const observedCount = audit.log.filter(e => e.job === job && e.event === 'FILE_OBSERVED').length
    assert.equal(observedCount, 2)
    if (dimension === 'diagnosis') {
      const firstAns = audit.jobs.find(j => j.id === job)
      assert.equal(firstAns.result.repair, 'Missing diagnosis B')
      assert.equal(audit.jobs.filter(j => j.stage === 'answer').length, 2)
    } else {
      assert.equal(audit.jobs.find(j => j.id === job).result.original.sha256, sha256(doc.bytes))
    }
  })
}

test('C2/C4: draft, owner change, and lost access reset or reject without approving stale bytes', async t => {
  // 1. Draft resets preview via FILE_RESET and requires a full fresh 30s window after completion.
  {
    const f = createQuietSession(t)
    const {offer, job, previewAt, doc} = await observeAnswer(f)
    doc.bytes = Buffer.from('WAKE-BEGIN ' + offer + '\nUnfinished draft without end marker')
    doc.version = key()

    f.advanceTo(previewAt + QUIET_CLEAN_MS)
    await f.wake()
    assert.equal(f.db.pending().staged.preview, undefined)
    assert.equal(f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_RESET').length, 1)

    updateCleanDoc(doc, 'Completed after draft reset.')
    await f.wake()
    const freshPreviewAt = f.db.pending().staged.preview.at
    assert.equal(f.db.pending().due, freshPreviewAt + QUIET_CLEAN_MS)

    const readsBefore = f.providerReads.length
    f.advanceTo(freshPreviewAt + QUIET_CLEAN_MS - 1)
    await f.wake()
    assert.equal(f.providerReads.length, readsBefore)

    f.advanceTo(freshPreviewAt + QUIET_CLEAN_MS)
    await f.finish()
    const {audit} = f.auditAndVerify(1)
    assert.equal(audit.jobs.find(j => j.id === job).result.original.sha256, sha256(doc.bytes))
  }

  // 2. Owner change and extra permissions reject with Unverified private document.
  {
    const f = createQuietSession(t)
    const {previewAt, doc} = await observeAnswer(f)
    f.advanceTo(previewAt + QUIET_CLEAN_MS)

    doc.owner = 'stranger@example.invalid'
    await assert.rejects(f.read(), /Unverified private document/)
    assert.equal(f.db.pending().staged.capture, undefined)
    assert.equal(f.db.pending().claimed, false)

    doc.owner = ACCOUNT
    doc.extraPermissions = [{type: 'user', role: 'reader', emailAddress: 'stranger@example.invalid'}]
    await assert.rejects(f.read(), /Unverified private document/)
    assert.equal(f.db.pending().staged.capture, undefined)

    doc.extraPermissions = []
    await f.finish()
    f.auditAndVerify(1)
  }

  // 3. Lost access (403 error and vanished/trashed doc) never approves stale bytes.
  {
    const f = createQuietSession(t)
    const {job, previewAt, doc} = await observeAnswer(f)
    f.advanceTo(previewAt + QUIET_CLEAN_MS)

    doc.accessError = '403 Forbidden: access lost'
    await assert.rejects(f.read(), /403 Forbidden/)
    assert.equal(f.db.pending().staged.capture, undefined)

    doc.accessError = null
    doc.hidden = true
    assert.equal(await f.read(), null)
    assert.equal(f.db.pending().staged.preview, undefined)
    assert.equal(f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_RESET').length, 1)

    doc.hidden = false
    assert.equal(await f.read(), null)
    const restoredPreviewAt = f.db.pending().staged.preview.at
    assert.equal(f.db.pending().due, restoredPreviewAt + QUIET_CLEAN_MS)

    await f.finish()
    f.auditAndVerify(1)
  }
})

test('C2/C4: post-capture mutations before local claim, before remote commit, and after release', async t => {
  // 1. change_before_local_claim: remote file mutates after FILE_CAPTURED, before admission & review claim.
  {
    const f = createQuietSession(t)
    const {previewAt, doc} = await observeAnswer(f)
    f.advanceTo(previewAt + QUIET_CLEAN_MS)
    const captured = await f.read()
    assert.ok(captured?.receipt)
    assert.ok(f.db.pending().staged.capture)

    // Mutate remote doc after capture, before local claim of answer or review.
    updateCleanDoc(doc, 'Changed after capture before local claim.')
    f.reopen()
    await f.finish()
    const {audit} = f.auditAndVerify(1)
    assert.equal(audit.log.filter(e => e.event === 'SOURCE_REOPENED').length, 1)
    assert.equal(f.sends.length, 3)
    assert.equal(audit.jobs.find(j => j.stage === 'answer').result.original.sha256, sha256(doc.bytes))
  }

  // 2. change_before_remote_commit: rev 2 input is prepared; source doc fixes right before confirm & marker-dispatch.
  {
    let fixedBeforeCommit = false
    const f = createQuietSession(t, {
      change: (bytes, {header: h}) => h.stage === 'answer' && h.revision === 1 ? damageSyntax(bytes) : bytes,
      beforeConfirm(priorTicket, docs, db) {
        const st = db.status()
        const p = db.pending()
        if (!fixedBeforeCommit && st.stage === 'answer' && st.job.endsWith(':answer:1:2') &&
          p?.staged?.input && p.staged.attempted === undefined) {
          fixedBeforeCommit = true
          const d = docs.get(priorTicket.offer)
          d.bytes = Buffer.from(d.correct)
          d.version = key()
        }
      }
    })
    const end = await f.finish()
    assert.equal(fixedBeforeCommit, true)
    assert.equal(end.recovery.packageRepairs, 0)
    assert.equal(end.recovery.damagedFiles, 0)
    assert.equal(f.sends.length, 3)
    const {audit} = f.auditAndVerify(1)
    const reopen = audit.log.find(e => e.event === 'SOURCE_REOPENED')
    assert.ok(reopen)
    assert.ok(reopen.withdrawn.some(e => e.type === 'prepared'))
    assert.ok(!reopen.withdrawn.some(e => e.type === 'marker-dispatch' || e.type === 'sent'))
    assert.equal(audit.jobs.filter(j => j.stage === 'answer').length, 1)
  }

  // 3. change_after_release: mutation after SOURCE_CONFIRMED + review PICKUP cannot reopen or alter frozen bytes.
  {
    const f = createQuietSession(t)
    const {job: answerJobId, doc: answerDoc} = await observeAnswer(f)
    await f.until(s => s.stage === 'review' && s.phase === 'CLAIMED')
    const capturedSha = f.db.audit().jobs.find(j => j.id === answerJobId).result.original.sha256
    const reviewTicket = f.db.pending().ticket

    updateCleanDoc(answerDoc, 'Mutated after review release.')
    assert.equal(f.db.sourceFor(reviewTicket), null)
    assert.equal(f.db.fileChanged(reviewTicket, answerJobId), false)

    await f.finish()
    const {audit} = f.auditAndVerify(1)
    assert.equal(audit.log.filter(e => e.event === 'SOURCE_REOPENED').length, 0)
    assert.equal(audit.jobs.find(j => j.id === answerJobId).result.original.sha256, capturedSha)
  }
})

test('C2/C4: stop and cutoff fence observation, reread, and pre-release', async t => {
  // 1. stop during quiet observation prevents any reread and resume remains STOPPED.
  {
    const f = createQuietSession(t)
    const {previewAt} = await observeAnswer(f)
    assert.equal(f.db.control('stop'), 'STOPPED')
    const readsBefore = f.providerReads.length
    f.advanceTo(previewAt + QUIET_CLEAN_MS + 5000)
    const st = await f.wake()
    assert.equal(st.mode, 'STOPPED')
    assert.equal(f.providerReads.length, readsBefore)
    assert.equal(f.db.control('resume'), 'STOPPED')
    f.db.audit()
  }

  // 2. stop after capture and before release prevents downstream confirm/claim.
  {
    const f = createQuietSession(t)
    const {job, previewAt} = await observeAnswer(f)
    f.advanceTo(previewAt + QUIET_CLEAN_MS)
    const captured = await f.read()
    assert.ok(captured?.receipt)
    assert.equal(f.db.control('stop'), 'STOPPED')
    const readsBefore = f.providerReads.length
    const sendsBefore = f.sends.length
    const st = await f.wake()
    assert.equal(st.mode, 'STOPPED')
    assert.equal(f.providerReads.length, readsBefore)
    assert.equal(f.sends.length, sendsBefore)
    assert.equal(f.db.audit().log.filter(e => e.event === 'SOURCE_CONFIRMED' && e.parent === job).length, 0)
  }

  // 3. cutoff inside quiet window wraps with 0 reread and 0 release.
  {
    // peerCheck takes ~31s; cutoff at 60s falls inside answer's 30s quiet window (~32s + 30s = 62s > 60s).
    const f = createQuietSession(t, {cutoff: 60000})
    const {offer, job, previewAt} = await observeAnswer(f)
    assert.ok(previewAt + QUIET_CLEAN_MS > f.db.status().cutoff)
    assert.equal(f.db.pending().due, f.db.status().cutoff)
    const readsBefore = f.providerReads.length

    const end = await f.finish()
    assert.equal(end.mode, 'WRAPPED')
    assert.equal(end.counts.accepted, 0)
    assert.equal(f.providerReads.length, readsBefore)
    assert.equal(f.providerReads.filter(r => r.offer === offer).length, 1)
    assert.equal(f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_CAPTURED').length, 0)
  }
})

test('C2/C4: process reopening in observation, during/after reread, and before release', async t => {
  // 1. Reopen during observation preserves preview and due across restart.
  {
    const f = createQuietSession(t)
    const {offer, previewAt} = await observeAnswer(f)
    f.reopen()
    assert.equal(f.db.pending().staged.preview.at, previewAt)
    assert.equal(f.db.pending().due, previewAt + QUIET_CLEAN_MS)

    const readsBefore = f.providerReads.length
    f.advanceTo(previewAt + QUIET_CLEAN_MS - 1)
    await f.wake()
    assert.equal(f.providerReads.length, readsBefore)

    f.advanceTo(previewAt + QUIET_CLEAN_MS)
    await f.wake()
    const rereads = f.providerReads.filter(r => r.offer === offer && r.purpose === 'read' && r.full)
    assert.equal(rereads.length, 2)
    assert.equal(rereads[1].start - previewAt, QUIET_CLEAN_MS)

    await f.finish()
    f.auditAndVerify(1)
  }

  // 2. Reopen mid-reread (aborted reread) and reopen immediately post-capture before admission.
  {
    let injectedCrash = false
    let targetOffer = null
    const f = createQuietSession(t, {
      onFetch(_doc, readEntry) {
        if (!injectedCrash && readEntry?.offer === targetOffer && readEntry.purpose === 'read') {
          const priorForOffer = f.providerReads.filter(r => r.offer === targetOffer && r.purpose === 'read').length
          if (priorForOffer === 1) {
            injectedCrash = true
            throw Error('simulated mid-reread process crash')
          }
        }
      }
    })
    const {offer, previewAt} = await observeAnswer(f)
    targetOffer = offer

    f.advanceTo(previewAt + QUIET_CLEAN_MS)
    await assert.rejects(f.read(), /simulated mid-reread process crash/)
    f.reopen()
    assert.equal(f.db.pending().staged.preview.at, previewAt)
    assert.equal(f.db.pending().staged.capture, undefined)

    // Retry reread cleanly after restart; commits FILE_CAPTURED before take/receive.
    const captured = await f.read()
    assert.ok(captured?.receipt)
    assert.ok(f.db.pending().staged.capture)

    // Crash/reopen again immediately post-capture, pre-admission.
    const readsAfterCapture = f.providerReads.filter(r => r.offer === offer && r.purpose === 'read').length
    f.reopen()
    await f.finish()
    // Admission must reuse frozen captured bytes from SQLite with 0 additional read-purpose calls.
    assert.equal(f.providerReads.filter(r => r.offer === offer && r.purpose === 'read').length, readsAfterCapture)
    f.auditAndVerify(1)
  }

  // 3. process_exit_before_release: reopen with guard active (unchanged vs changed while down).
  for (const changedWhileDown of [false, true]) {
    const f = createQuietSession(t)
    const {ticket, job: answerJobId, previewAt, doc: answerDoc} = await observeAnswer(f)
    f.advanceTo(previewAt + QUIET_CLEAN_MS)
    const res = await f.read()
    const claim = f.db.take(ticket, res.provenWorker)
    assert.equal(f.db.receive(claim.ticket, res.receipt), 'RECEIVED')
    assert.equal(f.db.process(), true)
    assert.equal(f.db.status().stage, 'review')
    assert.equal(f.db.status().phase, 'PENDING')
    assert.equal(f.db.audit().guard.job, answerJobId)

    f.reopen()
    assert.equal(f.db.audit().guard.job, answerJobId)
    if (changedWhileDown) updateCleanDoc(answerDoc, 'Edited while host process was down.')

    const end = await f.finish()
    assert.equal(end.recovery.packageRepairs, 0)
    assert.equal(f.sends.length, 3)
    const {audit} = f.auditAndVerify(1)
    assert.equal(audit.log.filter(e => e.event === 'SOURCE_REOPENED').length, Number(changedWhileDown))
    assert.equal(audit.jobs.find(j => j.id === answerJobId).result.original.sha256, sha256(answerDoc.bytes))
  }
})

for (const seq of SYNTHETIC_SEQUENCES) {
  test('C3 synthetic timing replay: ' + seq.name, async t => {
    let answerJobId = null
    let answerOfferId = null
    let T0 = null
    let pendingReopen = null
    let finalDeltas = null

    const f = createQuietSession(t, {
      recoveryMs: 30000,
      change(bytes, {header: h}) {
        if (h.stage === 'answer' && h.revision === 1 && seq.events[0].bad) {
          return damageSyntax(bytes, 'syn0')
        }
        return bytes
      },
      beforeRelease({header: h}, docs) {
        if (pendingReopen && !pendingReopen.done && h.stage === 'review') {
          pendingReopen.done = true
          const d = docs.get(answerOfferId)
          // Simulate an in-progress edit when review attempts source confirmation.
          d.bytes = Buffer.from('WAKE-BEGIN ' + answerOfferId + '\nDraft edit before release...')
          d.version = key()
          f.advanceTo(T0 + pendingReopen.atMs - READ_DURATION_MS)
        }
      },
      onReceive(ticket) {
        if (finalDeltas && ticket.job === answerJobId && !finalDeltas.received) {
          finalDeltas.received = true
          f.advance(finalDeltas.receiveDeltaMs)
        }
      },
      onProcess(db) {
        if (finalDeltas && finalDeltas.received && !finalDeltas.processed && db.status().job === answerJobId) {
          finalDeltas.processed = true
          f.advance(finalDeltas.processDeltaMs)
        }
      }
    })

    const observed = await observeAnswer(f)
    answerJobId = observed.job
    answerOfferId = observed.offer
    T0 = observed.previewAt
    const doc = observed.doc
    assert.equal(Boolean(f.db.pending().staged.preview.defect), seq.events[0].bad)

    const captureIdx = seq.events.findIndex(e => e.event === 'FILE_CAPTURED')
    const originalEv = seq.events.find(e => e.event === 'ORIGINAL')
    const processedEv = seq.events.find(e => e.event === 'PROCESSED')
    assert.ok(captureIdx > 0 && originalEv && processedEv)

    for (let i = 1; i <= captureIdx; i++) {
      const ev = seq.events[i]
      if (ev.event === 'FILE_OBSERVED') {
        if (ev.bad) {
          doc.version = key()
          doc.bytes = damageSyntax(doc.correct, 'syn' + i)
        } else {
          updateCleanDoc(doc, 'Synthetic clean revision ' + i + '.')
        }
        f.advanceTo(T0 + ev.ms - READ_DURATION_MS)
        await f.wake()
        const p = f.db.pending()
        assert.equal(p.staged.preview.at, T0 + ev.ms)
        assert.equal(Boolean(p.staged.preview.defect), ev.bad)
      } else if (ev.event === 'SOURCE_REOPENED') {
        assert.ok(Number.isSafeInteger(seq.interpolatedPreReleaseCaptureStartMs))
        pendingReopen = {atMs: ev.ms, done: false}
        f.advanceTo(T0 + seq.interpolatedPreReleaseCaptureStartMs)
        await f.wake()
        assert.equal(pendingReopen.done, true)
        assert.equal(f.now(), T0 + ev.ms)
        assert.equal(f.db.status().stage, 'answer')
        assert.equal(f.db.pending().staged.preview, undefined)
      } else if (ev.event === 'FILE_CAPTURED') {
        finalDeltas = {
          receiveDeltaMs: originalEv.ms - ev.ms,
          processDeltaMs: processedEv.ms - originalEv.ms,
          received: false,
          processed: false
        }
        f.advanceTo(T0 + ev.ms - READ_DURATION_MS)
        await f.wake()
      }
    }

    const end = await f.finish()
    assert.equal(end.mode, 'COMPLETE')
    assert.equal(end.recovery.packageRepairs, 0)
    assert.equal(end.recovery.damagedFiles, 0)
    assert.equal(f.sends.length, 3)

    const {audit, exportReport} = f.auditAndVerify(1)
    assert.equal(exportReport.replayedAcceptances, 1)
    assert.equal(exportReport.reproducedPrograms, 4)

    const answerJob = audit.jobs.find(j => j.id === answerJobId)
    assert.equal(answerJob.result.original.sha256, sha256(doc.bytes))

    const tracked = new Set(['FILE_OBSERVED', 'SOURCE_REOPENED', 'FILE_CAPTURED', 'ORIGINAL', 'PROCESSED'])
    const actualTimeline = audit.log
      .filter(e => e.job === answerJobId && tracked.has(e.event))
      .map(e => ({ms: e.at - T0, event: e.event, bad: Boolean(e.defect)}))
    assert.deepEqual(actualTimeline, seq.events)

    const reopenEvents = audit.log.filter(e => e.job === answerJobId && e.event === 'SOURCE_REOPENED')
    const expectedReopens = seq.events.filter(e => e.event === 'SOURCE_REOPENED').length
    assert.equal(reopenEvents.length, expectedReopens)
    if (expectedReopens) {
      assert.equal(reopenEvents[0].withdrawn[0].event, 'FILE_CAPTURED')
      assert.equal(
        reopenEvents[0].withdrawn[0].at - T0,
        seq.interpolatedPreReleaseCaptureStartMs + READ_DURATION_MS
      )
      assert.ok(!reopenEvents[0].withdrawn.some(e => e.event === 'ACCEPTED' || e.event === 'SOURCE_CONFIRMED'))
    }
  })
}

test('C5: confirmed undelivered backoff (pickupMs 45000, recoveryMs 30000) vs unknown staged delivery', async () => {
  const result = await measureBackoff({pickupMs: 45000, recoveryMs: 30000, cycles: 5})

  // Confirmed undelivered on a single route backs off exponentially from 2*recoveryMs, capped at 16*recoveryMs.
  const single = result.confirmedUndeliveredSingleRoute
  assert.equal(single.offerCount, 5)
  assert.deepEqual(single.pickupDueMsList, [45000, 45000, 45000, 45000, 45000])
  assert.deepEqual(single.recoveryDelaysMs, [60000, 120000, 240000, 480000, 480000])

  // Confirmed undelivered on two routes fails over immediately on odd offer, then backs off after a full pass.
  const dual = result.confirmedUndeliveredTwoRoutes
  assert.equal(dual.offerCount, 4)
  assert.deepEqual(dual.pickupDueMsList, [45000, 45000, 45000, 45000])
  assert.deepEqual(dual.recoveryDelaysMs, [0, 60000, 0, 120000])

  // Unknown staged delivery never blind retries submit(), rejects close/replace attempts, and finishes on same offer.
  const staged = result.unknownStagedDelivery
  assert.equal(staged.initialPickupDueMs, 45000)
  assert.deepEqual(staged.uncertainDelaysMs, [60000, 60000, 60000, 60000, 60000])
  assert.equal(staged.submitCalls, 1)
  assert.equal(staged.sentLookups, 6)
  assert.equal(staged.peerOffersCount, 1)
  assert.deepEqual(staged.rejectedCloseAttempts, {
    reconcileUndelivered: false,
    reconcileNotPicked: false,
    signalOffline: false,
    offerWhileStagedOpen: null
  })
  assert.equal(staged.completedSameOffer, true)
})
