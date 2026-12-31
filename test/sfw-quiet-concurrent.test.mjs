// Focused cross-version regression tests for quiet-window concurrency,
// signal/reconcile due invariants, stale read suppression, and release proof timing.
import test from 'node:test'
import assert from 'node:assert/strict'
import {key} from '../src/runs/state.mjs'
import {observe, quietMs} from '../src/research/settlement.mjs'
import {sha256} from '../src/research/files.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {
  QUIET_CLEAN_MS,
  QUIET_EXTENDED_MS,
  createQuietSession,
  injectEditingTokens,
  updateCleanDoc
} from './sfw-quiet-harness.mjs'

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

for (const variant of [
  {label: 'clean', quiet: QUIET_CLEAN_MS},
  {
    label: 'editing',
    quiet: QUIET_EXTENDED_MS,
    change: (bytes, {header: h}) => h.stage === 'answer' ? injectEditingTokens(bytes) : bytes
  }
]) {
  test('quiet signals and uncertain reconciles preserve exact due on ' + variant.label +
    ' preview and keep post-maturity failure backoff', async t => {
    const errors = []
    const f = createQuietSession(t, {
      pickupMs: 45000,
      recoveryMs: 60000,
      change: variant.change,
      onError: e => errors.push(e.message)
    })
    const {ticket, offer, job, previewAt, doc} = await observeAnswer(f)
    const expectedDue = Math.min(ticket.until, previewAt + quietMs(variant.label === 'editing'))
    assert.equal(expectedDue, previewAt + variant.quiet)
    assert.equal(f.db.pending().due, expectedDue)
    if (variant.label === 'editing') assert.equal(f.db.pending().staged.preview.editing, true)

    const readsBeforeQuiet = f.providerReads.length
    const sendsBeforeQuiet = f.sends.length

    // First writing signal with the same valid provider ID must not shorten job.due.
    f.advanceTo(previewAt + 1000)
    assert.equal(f.db.signal(ticket, {type: 'writing', id: doc.id}), true)
    assert.equal(f.db.pending().due, expectedDue)

    // Duplicate writing and artifact signals with the same valid provider ID are no-ops.
    assert.equal(f.db.signal(ticket, {type: 'writing', id: doc.id}), false)
    assert.equal(f.db.pending().due, expectedDue)
    assert.equal(f.db.signal(ticket, {type: 'artifact', id: doc.id}), false)
    assert.equal(f.db.pending().due, expectedDue)

    // Repeated uncertain reconciles with unique IDs within the quiet window must neither
    // shorten nor extend job.due, and each traced RECOVERY_DUE must equal job.due.
    for (const offsetMs of [5000, variant.quiet - 5000]) {
      f.advanceTo(previewAt + offsetMs)
      assert.equal(f.db.reconcile(ticket, {kind: 'uncertain', id: key()}), true)
      const pending = f.db.pending()
      assert.equal(pending.due, expectedDue)
      const lastRecovery = f.db.audit().log
        .filter(e => e.job === job && e.event === 'RECOVERY_DUE')
        .at(-1)
      assert.ok(lastRecovery, 'Expected RECOVERY_DUE trace event')
      assert.equal(lastRecovery.due, pending.due)
      assert.equal(lastRecovery.due, expectedDue)

      // Actual scheduler wake before maturity must perform zero extra reads or sends.
      const st = await f.wake()
      assert.equal(st.due, expectedDue)
      assert.equal(f.providerReads.length, readsBeforeQuiet)
      assert.equal(f.sends.length, sendsBeforeQuiet)
      assert.equal(f.db.pending().staged.capture, undefined)
    }

    // Wake 1ms before maturity: still zero extra reads or sends.
    f.advanceTo(expectedDue - 1)
    const beforeMaturity = await f.wake()
    assert.equal(beforeMaturity.due, expectedDue)
    assert.equal(f.providerReads.length, readsBeforeQuiet)
    assert.equal(f.sends.length, sendsBeforeQuiet)
    assert.equal(f.db.pending().staged.capture, undefined)

    // Advance to maturity and inject a real provider read failure AFTER maturity.
    // Backoff after maturity must be preserved (job.due > now, RECOVERY_DUE.due === job.due).
    f.advanceTo(expectedDue)
    doc.accessError = '503 Service Unavailable'
    const afterFailure = await f.wake()
    assert.equal(errors.length, 1)
    assert.match(errors[0], /503 Service Unavailable/)
    assert.equal(f.providerReads.length, readsBeforeQuiet + 1)
    assert.equal(f.sends.length, sendsBeforeQuiet)
    assert.equal(f.db.pending().staged.capture, undefined)

    const backoffDue = f.db.pending().due
    assert.ok(backoffDue > f.now(), 'Expected real read failure backoff after maturity')
    assert.equal(afterFailure.due, backoffDue)
    const postMaturityRecovery = f.db.audit().log
      .filter(e => e.job === job && e.event === 'RECOVERY_DUE')
      .at(-1)
    assert.ok(postMaturityRecovery)
    assert.equal(postMaturityRecovery.due, backoffDue)

    // Wake 1ms before backoff deadline: still no extra read.
    f.advanceTo(backoffDue - 1)
    await f.wake()
    assert.equal(f.providerReads.length, readsBeforeQuiet + 1)

    // Clear the error and loop the actual scheduler to completion through verified export.
    doc.accessError = null
    f.advanceTo(backoffDue)
    const end = await f.finish()
    assert.equal(end.mode, 'COMPLETE')
    assert.equal(f.sends.length, 3)

    const answerFullReads = f.providerReads.filter(r => r.offer === offer && r.purpose === 'read' && r.full)
    assert.equal(answerFullReads.length, 2)
    assert.equal(answerFullReads[1].start, backoffDue)
    f.auditAndVerify(1)
  })
}

test('quiet signals and uncertain reconciles keep job.due clipped at ticket.until', async t => {
  // With pickupMs=45000 and recoveryMs=60000, answer is first observed at baseTime+211000,
  // so cutoff=225000 falls 14s into answer's 30s quiet window.
  const f = createQuietSession(t, {pickupMs: 45000, recoveryMs: 60000, cutoff: 225000})
  const {ticket, offer, job, previewAt, doc} = await observeAnswer(f)
  assert.ok(previewAt + QUIET_CLEAN_MS > ticket.until)
  const expectedDue = Math.min(ticket.until, previewAt + QUIET_CLEAN_MS)
  assert.equal(expectedDue, ticket.until)
  assert.equal(f.db.pending().due, expectedDue)

  const readsBefore = f.providerReads.length
  const sendsBefore = f.sends.length

  f.advanceTo(previewAt + 1000)
  assert.equal(f.db.signal(ticket, {type: 'writing', id: doc.id}), true)
  assert.equal(f.db.signal(ticket, {type: 'writing', id: doc.id}), false)
  assert.equal(f.db.signal(ticket, {type: 'artifact', id: doc.id}), false)
  assert.equal(f.db.pending().due, expectedDue)

  f.advanceTo(previewAt + 5000)
  assert.equal(f.db.reconcile(ticket, {kind: 'uncertain', id: key()}), true)
  assert.equal(f.db.pending().due, expectedDue)
  const lastRecovery = f.db.audit().log
    .filter(e => e.job === job && e.event === 'RECOVERY_DUE')
    .at(-1)
  assert.ok(lastRecovery)
  assert.equal(lastRecovery.due, expectedDue)

  const end = await f.finish()
  assert.equal(end.mode, 'WRAPPED')
  assert.equal(f.providerReads.length, readsBefore)
  assert.equal(f.providerReads.filter(r => r.offer === offer).length, 1)
  assert.equal(f.sends.length, sendsBefore)
  assert.equal(f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_CAPTURED').length, 0)
})

for (const variant of [
  {label: 'clean', quiet: QUIET_CLEAN_MS},
  {
    label: 'editing',
    quiet: QUIET_EXTENDED_MS,
    change: (bytes, {header: h}) => h.stage === 'answer' ? injectEditingTokens(bytes) : bytes
  }
]) {
  test('stale direct read starting before latest ' + variant.label +
    ' preview must not supersede it or reset quiet window', async t => {
    const f = createQuietSession(t, {change: variant.change})
    const {job, previewAt: firstAt, doc} = await observeAnswer(f)

    // Establish a newer direct observation at T2.
    const t2 = firstAt + 2000
    f.advanceTo(t2)
    doc.version = key()
    const updatedBytes = Buffer.from(doc.correct.toString().replace('A passage to review.', 'Newer direct observation.'))
    doc.bytes = variant.label === 'editing' ? injectEditingTokens(updatedBytes) : updatedBytes
    const latestBytes = doc.bytes
    const latestDocVersion = doc.version
    const latestSha = sha256(latestBytes)
    const latestVersion = 'study-file/' + latestDocVersion

    assert.equal(await f.observeDirect({readStartedAt: t2, readCompletedAt: t2}), false)
    const expectedDue = t2 + variant.quiet
    assert.equal(f.db.pending().staged.preview.at, t2)
    assert.equal(f.db.pending().staged.preview.sha256, latestSha)
    assert.equal(f.db.pending().due, expectedDue)

    const observedBeforeStale = f.db.audit().log
      .filter(e => e.job === job && e.event === 'FILE_OBSERVED').length

    // Stale read that started before T2 and completes after T2 with earlier different bytes.
    const t3 = t2 + 500
    f.advanceTo(t3)
    doc.version = key()
    doc.bytes = Buffer.from(doc.correct.toString().replace('A passage to review.', 'Stale earlier bytes.'))
    assert.equal(await f.observeDirect({readStartedAt: t2 - 200, readCompletedAt: t3}), false)

    const previewAfterStale = f.db.pending().staged.preview
    assert.equal(previewAfterStale.sha256, latestSha)
    assert.equal(previewAfterStale.version, latestVersion)
    assert.equal(previewAfterStale.at, t2)
    assert.equal(f.db.pending().due, expectedDue)
    assert.equal(
      f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_OBSERVED').length,
      observedBeforeStale
    )

    // Restore latest bytes and confirm maturity still occurs at T2 + quiet.
    doc.bytes = latestBytes
    doc.version = latestDocVersion
    f.advanceTo(expectedDue)
    const end = await f.finish()
    assert.equal(end.mode, 'COMPLETE')
    const {audit} = f.auditAndVerify(1)
    assert.equal(audit.jobs.find(j => j.id === job).result.original.sha256, latestSha)
  })
}

test('genuine new direct read starting at or after prior preview resets quiet window normally', async t => {
  const f = createQuietSession(t)
  const {job, previewAt: t1, doc} = await observeAnswer(f)
  assert.equal(f.db.pending().due, t1 + QUIET_CLEAN_MS)

  const readStartedAt = t1 + 5000
  const readCompletedAt = readStartedAt + 100
  f.advanceTo(readCompletedAt)
  updateCleanDoc(doc, 'Genuine newer direct read within quiet.')
  const newSha = sha256(doc.bytes)

  assert.equal(await f.observeDirect({readStartedAt, readCompletedAt}), false)
  const pending = f.db.pending()
  assert.equal(pending.staged.preview.sha256, newSha)
  assert.equal(pending.staged.preview.at, readCompletedAt)
  assert.equal(pending.due, readCompletedAt + QUIET_CLEAN_MS)

  // Old maturity deadline must no longer trigger a reread or capture.
  const readsBefore = f.providerReads.length
  f.advanceTo(t1 + QUIET_CLEAN_MS)
  await f.wake()
  assert.equal(f.providerReads.length, readsBefore)
  assert.equal(f.db.pending().staged.capture, undefined)

  // New maturity deadline captures the updated candidate cleanly.
  f.advanceTo(readCompletedAt + QUIET_CLEAN_MS)
  const end = await f.finish()
  assert.equal(end.mode, 'COMPLETE')
  const {audit} = f.auditAndVerify(1)
  assert.equal(audit.jobs.find(j => j.id === job).result.original.sha256, newSha)
  assert.equal(audit.log.filter(e => e.job === job && e.event === 'FILE_OBSERVED').length, 2)
})

test('stale in-flight provider read returning draft/null via onFetch must not reset newer preview', async t => {
  let targetOffer = null
  let injected = false
  let newerBytes = null
  let newerVersion = null
  let newerSha = null
  let newerPreviewAt = null

  const f = createQuietSession(t, {
    async onFetch(d, readEntry) {
      if (!injected && readEntry?.offer === targetOffer && readEntry.purpose === 'read') {
        const priorReads = f.providerReads.filter(r => r.offer === targetOffer && r.purpose === 'read').length
        if (priorReads === 1) {
          injected = true
          const draftBytes = d.bytes
          const draftVersion = d.version

          // While this older read is in flight, a newer direct observation commits at T2 > readStartedAt.
          updateCleanDoc(d, 'Newer clean observation while stale draft read in flight.')
          newerBytes = d.bytes
          newerVersion = d.version
          newerSha = sha256(newerBytes)
          newerPreviewAt = f.now()
          assert.equal(await f.observeDirect({readStartedAt: newerPreviewAt, readCompletedAt: newerPreviewAt}), false)

          // Return draft bytes for the in-flight provider read so workspaceMail yields null.
          d.bytes = draftBytes
          d.version = draftVersion
        }
      }
    }
  })

  const {offer, job, previewAt, doc} = await observeAnswer(f)
  targetOffer = offer

  // Prepare draft bytes for the in-flight reread starting at T1 = previewAt + 30s.
  f.advanceTo(previewAt + QUIET_CLEAN_MS)
  doc.bytes = Buffer.from('WAKE-BEGIN ' + offer + '\nIncomplete draft without end marker')
  doc.version = key()

  assert.equal(await f.read(), null)
  assert.equal(injected, true)

  // Restore latest bytes and verify the stale null read did not wipe or reset the T2 preview.
  doc.bytes = newerBytes
  doc.version = newerVersion
  const pending = f.db.pending()
  assert.ok(pending?.staged?.preview, 'Stale in-flight null read must not reset newer preview')
  assert.equal(pending.staged.preview.sha256, newerSha)
  assert.equal(pending.staged.preview.at, newerPreviewAt)
  assert.equal(pending.due, newerPreviewAt + QUIET_CLEAN_MS)
  assert.equal(f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_RESET').length, 0)

  f.advanceTo(newerPreviewAt + QUIET_CLEAN_MS)
  const end = await f.finish()
  assert.equal(end.mode, 'COMPLETE')
  const {audit} = f.auditAndVerify(1)
  assert.equal(audit.jobs.find(j => j.id === job).result.original.sha256, newerSha)
})

test('stale in-flight provider read returning old bytes via onFetch must not supersede newer preview', async t => {
  let targetOffer = null
  let injected = false
  let newerBytes = null
  let newerVersion = null
  let newerSha = null
  let newerPreviewAt = null

  const f = createQuietSession(t, {
    async onFetch(d, readEntry) {
      if (!injected && readEntry?.offer === targetOffer && readEntry.purpose === 'read') {
        const priorReads = f.providerReads.filter(r => r.offer === targetOffer && r.purpose === 'read').length
        if (priorReads === 1) {
          injected = true
          const oldBytes = d.bytes
          const oldVersion = d.version

          // While this older read is in flight, a newer direct observation commits at T2 > readStartedAt.
          updateCleanDoc(d, 'Newer clean observation while stale old-bytes read in flight.')
          newerBytes = d.bytes
          newerVersion = d.version
          newerSha = sha256(newerBytes)
          newerPreviewAt = f.now()
          assert.equal(await f.observeDirect({readStartedAt: newerPreviewAt, readCompletedAt: newerPreviewAt}), false)

          // Advance slightly so the stale read completes strictly after T2 with the earlier bytes.
          f.advance(50)
          d.bytes = oldBytes
          d.version = oldVersion
        }
      }
    }
  })

  const {offer, job, previewAt, doc} = await observeAnswer(f)
  targetOffer = offer

  f.advanceTo(previewAt + QUIET_CLEAN_MS)
  updateCleanDoc(doc, 'Earlier bytes read before newer observation.')

  assert.equal(await f.read(), null)
  assert.equal(injected, true)

  // Restore latest bytes and verify the stale old-bytes read did not supersede T2 or reset due.
  doc.bytes = newerBytes
  doc.version = newerVersion
  const pending = f.db.pending()
  assert.ok(pending?.staged?.preview)
  assert.equal(pending.staged.preview.sha256, newerSha)
  assert.equal(pending.staged.preview.at, newerPreviewAt)
  assert.equal(pending.due, newerPreviewAt + QUIET_CLEAN_MS)

  f.advanceTo(newerPreviewAt + QUIET_CLEAN_MS)
  const end = await f.finish()
  assert.equal(end.mode, 'COMPLETE')
  const {audit} = f.auditAndVerify(1)
  assert.equal(audit.jobs.find(j => j.id === job).result.original.sha256, newerSha)
})

test('forged release proof timed before successor offer.created cannot commit db.take while fresh proof succeeds', async t => {
  const f = createQuietSession(t)
  const {ticket, job: answerJobId, previewAt} = await observeAnswer(f)

  f.advanceTo(previewAt + QUIET_CLEAN_MS)
  const res = await f.read()
  assert.ok(res?.receipt)
  const capture = f.db.pending().staged.capture
  assert.ok(capture)
  const captureAt = capture.at

  const claim = f.db.take(ticket, res.provenWorker)
  assert.equal(f.db.receive(claim.ticket, res.receipt), 'RECEIVED')
  assert.equal(f.db.process(), true)
  assert.equal(f.db.status().stage, 'review')
  assert.equal(f.db.status().phase, 'PENDING')
  assert.equal(f.db.audit().guard?.job, answerJobId)

  // Virtual delay after capture and before successor offer reservation.
  f.advance(5000)
  const reviewTicket = f.db.offer()
  assert.ok(reviewTicket)
  const offerCreated = f.db.pending().created
  assert.ok(offerCreated > captureAt)
  f.advance(1000)

  // Forged proof 1: >= capture.at, but completes strictly before successor offer.created.
  const forgedBeforeOffer = {
    parent: answerJobId,
    offer: reviewTicket.offer,
    id: capture.id,
    version: capture.version,
    sha256: capture.sha256,
    sourceReadStartedAt: captureAt,
    sourceReadCompletedAt: offerCreated - 1
  }
  assert.throws(() => f.db.take(reviewTicket, 'forged-worker', forgedBeforeOffer))

  // Forged proof 2: starts before successor offer.created, even if completion is at now().
  const forgedStraddlingOffer = {
    parent: answerJobId,
    offer: reviewTicket.offer,
    id: capture.id,
    version: capture.version,
    sha256: capture.sha256,
    sourceReadStartedAt: offerCreated - 1,
    sourceReadCompletedAt: f.now()
  }
  assert.throws(() => f.db.take(reviewTicket, 'forged-worker', forgedStraddlingOffer))

  // Both forged attempts must leave guard intact with no claim, dispatch, or confirmation.
  const afterForged = f.db.audit()
  assert.equal(afterForged.guard?.job, answerJobId)
  assert.equal(f.db.pending().claimed, false)
  assert.equal(afterForged.log.filter(e => e.event === 'SOURCE_CONFIRMED' && e.parent === answerJobId).length, 0)
  assert.equal(
    afterForged.log.filter(e => e.job === reviewTicket.job &&
      (e.event === 'PICKUP' || e.type === 'marker-dispatch')).length,
    0
  )

  // True fresh proof starting at or after successor offer.created must still commit normally.
  const freshProof = {
    parent: answerJobId,
    offer: reviewTicket.offer,
    id: capture.id,
    version: capture.version,
    sha256: capture.sha256,
    sourceReadStartedAt: offerCreated,
    sourceReadCompletedAt: f.now()
  }
  const reviewClaim = f.db.take(reviewTicket, 'fixture', freshProof)
  assert.ok(reviewClaim?.ticket?.token)
  assert.equal(f.db.audit().guard, undefined)
  assert.equal(f.db.pending().claimed, true)

  const end = await f.finish()
  assert.equal(end.mode, 'COMPLETE')
  const {audit} = f.auditAndVerify(1)
  const confirmed = audit.log.find(e => e.event === 'SOURCE_CONFIRMED' && e.parent === answerJobId)
  assert.ok(confirmed)
  if (audit.settlementVersion === 1) {
    assert.ok(confirmed.sourceReadStartedAt >= offerCreated)
    assert.ok(confirmed.sourceReadCompletedAt >= confirmed.sourceReadStartedAt)
  }
})

test('pause during source reread leaves guard intact across restart and resumes cleanly', async t => {
  let pausedDuringConfirm = false
  let answerOfferId = null
  const f = createQuietSession(t, {
    onFetch(_doc, readEntry) {
      if (!pausedDuringConfirm && readEntry?.purpose === 'confirm' && readEntry.offer === answerOfferId) {
        pausedDuringConfirm = true
        assert.equal(f.db.control('pause'), 'PAUSED')
      }
    }
  })

  const {offer, job: answerJobId, previewAt} = await observeAnswer(f)
  answerOfferId = offer
  f.advanceTo(previewAt + QUIET_CLEAN_MS)

  const paused = await f.until(s => s.mode === 'PAUSED')
  assert.equal(pausedDuringConfirm, true)
  assert.equal(paused.mode, 'PAUSED')
  assert.equal(paused.stage, 'review')
  assert.equal(f.db.audit().guard?.job, answerJobId)
  assert.equal(f.db.audit().log.filter(e => e.event === 'SOURCE_CONFIRMED' && e.parent === answerJobId).length, 0)

  // Restart while paused: guard must survive with no claim or confirmation.
  f.reopen()
  assert.equal(f.db.status().mode, 'PAUSED')
  assert.equal(f.db.audit().guard?.job, answerJobId)
  assert.equal(f.db.audit().current.claim, undefined)

  // Resume and finish cleanly through verified export.
  assert.equal(f.db.control('resume'), 'ACTIVE')
  const end = await f.finish()
  assert.equal(end.mode, 'COMPLETE')
  assert.equal(f.sends.length, 3)
  f.auditAndVerify(1)
})

test('expiry during source reread prevents release and preserves guard across restart', async t => {
  let expiredDuringConfirm = false
  let answerOfferId = null
  const f = createQuietSession(t, {
    onFetch(_doc, readEntry) {
      if (!expiredDuringConfirm && readEntry?.purpose === 'confirm' && readEntry.offer === answerOfferId) {
        expiredDuringConfirm = true
        f.advanceTo(f.db.status().deadline)
      }
    }
  })

  const {offer, job: answerJobId, previewAt} = await observeAnswer(f)
  answerOfferId = offer
  f.advanceTo(previewAt + QUIET_CLEAN_MS)

  const expired = await f.until(s => s.mode === 'EXPIRED')
  assert.equal(expiredDuringConfirm, true)
  assert.equal(expired.mode, 'EXPIRED')
  assert.equal(expired.stage, 'review')
  const beforeReopen = f.db.audit()
  assert.equal(beforeReopen.guard?.job, answerJobId)
  assert.equal(beforeReopen.log.filter(e => e.event === 'SOURCE_CONFIRMED' && e.parent === answerJobId).length, 0)
  assert.equal(beforeReopen.current.claim, undefined)

  // Restart after expiry must retain EXPIRED mode and unconfirmed guard.
  f.reopen()
  assert.equal(f.db.status().mode, 'EXPIRED')
  const afterReopen = f.db.audit()
  assert.equal(afterReopen.guard?.job, answerJobId)
  assert.equal(afterReopen.log.filter(e => e.event === 'SOURCE_CONFIRMED' && e.parent === answerJobId).length, 0)
})

test('stale direct read starting before FILE_RESET cannot recreate preview while post-reset read settles cleanly', async t => {
  const f = createQuietSession(t)
  const {ticket, offer, job, previewAt, doc} = await observeAnswer(f)
  const oldBytes = doc.bytes
  const oldVersion = doc.version

  const started = previewAt + 1000
  const resetAt = previewAt + 2000
  f.advanceTo(resetAt)
  assert.equal(f.db.fileChanged(ticket), true)

  const resetEvent = f.db.audit().log
    .filter(e => e.job === job && e.offer === offer && e.event === 'FILE_RESET')
    .at(-1)
  assert.ok(resetEvent)
  assert.equal(resetEvent.at, resetAt)
  assert.equal(f.db.pending().staged.preview, undefined)

  const dueAfterReset = f.db.pending().due
  const observedAfterReset = f.db.audit().log
    .filter(e => e.job === job && e.event === 'FILE_OBSERVED').length
  const sendsAfterReset = f.sends.length

  const completed = resetAt + 500
  f.advanceTo(completed)
  assert.ok(previewAt < started && started < resetEvent.at && resetEvent.at < completed && completed <= f.now())

  // Late direct read of old full bytes started before FILE_RESET must be ignored.
  doc.bytes = oldBytes
  doc.version = oldVersion
  assert.equal(await f.observeDirect({readStartedAt: started, readCompletedAt: completed}), false)

  const pendingAfterStale = f.db.pending()
  assert.equal(pendingAfterStale.staged.preview, undefined)
  assert.equal(pendingAfterStale.staged.capture, undefined)
  assert.equal(pendingAfterStale.claimed, false)
  assert.equal(pendingAfterStale.due, dueAfterReset)
  assert.equal(
    f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_OBSERVED').length,
    observedAfterReset
  )
  assert.equal(
    f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_CAPTURED').length,
    0
  )
  assert.equal(f.sends.length, sendsAfterReset)

  // A legitimate direct read starting at or after FILE_RESET starts a new quiet window.
  updateCleanDoc(doc, 'Legitimate post-reset direct read.')
  const freshSha = sha256(doc.bytes)
  const freshStart = resetEvent.at
  const freshCompleted = f.now()
  assert.equal(await f.observeDirect({readStartedAt: freshStart, readCompletedAt: freshCompleted}), false)

  const pendingAfterFresh = f.db.pending()
  const freshDue = freshCompleted + QUIET_CLEAN_MS
  assert.ok(pendingAfterFresh?.staged?.preview)
  assert.equal(pendingAfterFresh.staged.preview.sha256, freshSha)
  assert.equal(pendingAfterFresh.staged.preview.at, freshCompleted)
  assert.equal(pendingAfterFresh.staged.preview.readStartedAt, freshStart)
  assert.equal(pendingAfterFresh.staged.preview.readCompletedAt, freshCompleted)
  assert.equal(pendingAfterFresh.staged.preview.due, freshDue)
  assert.equal(pendingAfterFresh.due, freshDue)
  assert.equal(pendingAfterFresh.staged.capture, undefined)
  assert.equal(
    f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_OBSERVED').length,
    observedAfterReset + 1
  )

  // Neither scheduler wake nor direct reread may capture before the full quiet window elapses.
  const readsBeforeQuiet = f.providerReads.length
  f.advanceTo(freshDue - 1)
  await f.wake()
  assert.equal(f.providerReads.length, readsBeforeQuiet)
  assert.equal(f.db.pending().staged.capture, undefined)
  assert.equal(
    await f.observeDirect({readStartedAt: freshDue - 1, readCompletedAt: freshDue - 1}),
    false
  )
  assert.equal(f.db.pending().staged.capture, undefined)
  assert.equal(
    f.db.audit().log.filter(e => e.job === job && e.event === 'FILE_CAPTURED').length,
    0
  )

  f.advanceTo(freshDue)
  const end = await f.finish()
  assert.equal(end.mode, 'COMPLETE')
  assert.equal(f.sends.length, 3)
  const {audit} = f.auditAndVerify(1)
  assert.equal(audit.jobs.find(j => j.id === job).result.original.sha256, freshSha)
})

test('validateLedger calls policy.extendedRead exactly once per FILE_OBSERVED on marked unclaimed preview', async t => {
  const f = createQuietSession(t)
  await observeAnswer(f)

  const pending = f.db.pending()
  assert.equal(pending.claimed, false)
  assert.ok(pending.staged?.preview)

  const audit = f.db.audit()
  assert.equal(audit.protocol, 2)
  assert.equal(audit.settlementVersion, 1)
  const observedCount = audit.log.filter(e => e.event === 'FILE_OBSERVED').length
  assert.ok(observedCount > 0)

  let extendedReadCalls = 0
  const policyWithCountedExtendedRead = Object.freeze({
    ...reproducible,
    extendedRead(header, bytes) {
      extendedReadCalls++
      return reproducible.extendedRead(header, bytes)
    }
  })

  validateLedger(audit, policyWithCountedExtendedRead, f.db.bytes)
  assert.equal(extendedReadCalls, observedCount)
})

test('validateLedger rejects forged post-reset observation timed before FILE_RESET', async t => {
  const f = createQuietSession(t)
  const {ticket, offer, job, previewAt, doc} = await observeAnswer(f)

  const resetAt = previewAt + 2000
  f.advanceTo(resetAt)
  assert.equal(f.db.fileChanged(ticket), true)

  const postResetStart = resetAt + 500
  const postResetCompleted = postResetStart + 100
  f.advanceTo(postResetCompleted)
  updateCleanDoc(doc, 'Legitimate post-reset observation for ledger forgery test.')
  assert.equal(
    await f.observeDirect({readStartedAt: postResetStart, readCompletedAt: postResetCompleted}),
    false
  )

  const validAudit = f.db.audit()
  assert.equal(validAudit.settlementVersion, 1)
  validateLedger(validAudit, reproducible, f.db.bytes)

  const forged = structuredClone(validAudit)
  const resetEvent = forged.log
    .filter(e => e.job === job && e.offer === offer && e.event === 'FILE_RESET')
    .at(-1)
  const postResetObs = forged.log
    .filter(e => e.job === job && e.offer === offer && e.event === 'FILE_OBSERVED')
    .at(-1)
  const forgedOffer = forged.current.offers.find(o => o.id === offer)
  assert.ok(resetEvent && postResetObs && forgedOffer?.staged?.preview)

  const forgedStart = resetEvent.at - 1
  assert.ok(forgedStart >= forgedOffer.staged.attempted)
  assert.ok(forgedStart > previewAt && forgedStart < resetEvent.at)
  assert.ok(forgedStart <= postResetObs.readCompletedAt)

  postResetObs.readStartedAt = forgedStart
  forgedOffer.staged.preview.readStartedAt = forgedStart

  assert.throws(() => validateLedger(forged, reproducible, f.db.bytes))
})

function assertObserveFailsClosed(s, at, until, observation, storage, bytes, timing, label) {
  let result
  let threw = false
  try {
    result = observe(s, at, until, observation, storage, bytes, timing)
  } catch {
    threw = true
  }
  assert.ok(threw || result === false, label + ': observe must return false or throw')
  assert.equal(s.guard, undefined, label + ': observe must not install s.guard')
}

test('observe fails closed on damaged marked preview metadata and admits valid full evidence', () => {
  const attempted = 1700000000000
  const priorReadStartedAt = attempted + 1000
  const priorReadCompletedAt = priorReadStartedAt + 250
  const previewAt = priorReadCompletedAt
  const previewDue = previewAt + QUIET_CLEAN_MS
  const until = previewAt + 600000
  const bytes = Buffer.from('synthetic-answer-bytes')
  const observation = {
    offer: 'offer-answer-1',
    id: 'file-answer-1',
    version: 'study-file/v1',
    sha256: sha256(bytes),
    size: bytes.length
  }
  const storage = {write() {}}

  function makeMarkedPreviewState(mutatePreview) {
    const preview = {
      ...observation,
      at: previewAt,
      readStartedAt: priorReadStartedAt,
      readCompletedAt: priorReadCompletedAt,
      due: previewDue
    }
    mutatePreview?.(preview)
    const current = {
      id: 'run-synth:1:answer:1:0',
      due: previewDue,
      offers: [{id: observation.offer, staged: {attempted, preview}}]
    }
    return {
      protocol: 2,
      settlementVersion: 1,
      current,
      work: {accepted: []},
      verified: {},
      log: [{event: 'FILE_OBSERVED', job: current.id, ...preview}]
    }
  }

  const beforeStart = previewAt + QUIET_CLEAN_MS - 1
  const beforeEnd = beforeStart + 250
  const beforeTiming = {readStartedAt: beforeStart, readCompletedAt: beforeEnd}

  const validBefore = makeMarkedPreviewState()
  assert.equal(observe(validBefore, beforeEnd, until, observation, storage, bytes, beforeTiming), false)
  assert.equal(validBefore.guard, undefined)

  for (const [label, mutate] of [
    ['missing prior due', p => { delete p.due }],
    ['early prior due', p => { p.due = previewAt + 1000 }],
    ['NaN prior due', p => { p.due = Number.NaN }]
  ]) {
    const s = makeMarkedPreviewState(mutate)
    assertObserveFailsClosed(s, beforeEnd, until, observation, storage, bytes, beforeTiming, label)
  }

  const matureStart = previewAt + QUIET_CLEAN_MS
  const matureEnd = matureStart + 250
  const matureTiming = {readStartedAt: matureStart, readCompletedAt: matureEnd}

  for (const [label, mutate] of [
    ['missing prior readStartedAt', p => { delete p.readStartedAt }],
    ['missing prior readCompletedAt', p => { delete p.readCompletedAt }],
    ['prior readStartedAt before attempted', p => { p.readStartedAt = attempted - 1 }],
    ['prior readCompletedAt before readStartedAt', p => { p.readCompletedAt = priorReadStartedAt - 1 }],
    ['prior readCompletedAt after preview.at', p => { p.readCompletedAt = previewAt + 1 }],
    ['NaN prior readStartedAt', p => { p.readStartedAt = Number.NaN }],
    ['missing preview.at', p => { delete p.at }],
    ['NaN preview.at', p => { p.at = Number.NaN }],
    ['non-integer preview.at', p => { p.at = previewAt + 0.5 }],
    ['preview.at before attempted', p => { p.at = attempted - 1 }]
  ]) {
    const s = makeMarkedPreviewState(mutate)
    assertObserveFailsClosed(s, matureEnd, until, observation, storage, bytes, matureTiming, label)
  }

  const validMature = makeMarkedPreviewState()
  assert.equal(observe(validMature, matureEnd, until, observation, storage, bytes, matureTiming), true)
  assert.equal(validMature.guard?.job, validMature.current.id)
})

test('validateLedger rejects null from policy.extendedRead on clean valid marked observations', async t => {
  const f = createQuietSession(t)
  await observeAnswer(f)

  const audit = f.db.audit()
  assert.equal(audit.protocol, 2)
  assert.equal(audit.settlementVersion, 1)
  const observed = audit.log.filter(e => e.event === 'FILE_OBSERVED')
  assert.ok(observed.length > 0)
  assert.ok(observed.every(e => !e.editing))

  validateLedger(audit, reproducible, f.db.bytes)
  assert.throws(() => validateLedger(audit, {...reproducible, extendedRead: () => null}, f.db.bytes))
})
