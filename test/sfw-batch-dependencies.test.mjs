// Additional offline adversarial regressions for P1 batched referrals:
// (1) decision-stage batched referral invalidating prior review/reverse,
// (2) premise replacement, contradictory identities, and reorder+fix,
// (3) operator same-stage revisions after partial HOLD preserving obligations and charges.
import test from 'node:test'
import assert from 'node:assert/strict'
import {simulated} from './repair-fixture.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {
  B_FIXTURE,
  CANONICAL_FINDINGS,
  FINDINGS_FILE,
  FIXED_LINE_A,
  FIXED_LINE_B,
  LINE_1,
  LINE_A,
  LINE_B,
  assertNoLeakage,
  createBatchScenario,
  findFile,
  inspectReport,
  repairReportLines,
  verifyExported
} from './sfw-batch-fixture.mjs'

function allJobs(audit) {
  return [...audit.jobs, ...(audit.current ? [audit.current] : [])]
}

function readJson(db, sha) {
  return JSON.parse(db.bytes(sha).toString('utf8'))
}

function assertBatchCharged(audit) {
  const autoRechecks = audit.log.filter(e => e.event === 'AUTO_RECHECK')
  assert.equal(autoRechecks.length, 1, 'Expected exactly one batched AUTO_RECHECK')
  assert(Array.isArray(autoRechecks[0].items), 'AUTO_RECHECK must record durable items array')
  assert.equal(autoRechecks[0].items.length, 2, 'AUTO_RECHECK must charge both findings')
  assert.deepEqual(autoRechecks[0].items.map(i => i.focus), ['accounting', 'complexity'])
  for (const item of autoRechecks[0].items) {
    assert.equal(item.location?.sha256, B_FIXTURE.sha256)
  }
  return autoRechecks[0]
}

function latestFindingsChecked(audit) {
  const events = audit.log.filter(e => e.event === 'FINDINGS_CHECKED')
  assert(events.length >= 1, 'Expected durable FINDINGS_CHECKED event in ledger')
  const latest = events.at(-1)
  assert(Array.isArray(latest.statuses), 'FINDINGS_CHECKED must record statuses array')
  return {events, latest}
}

function statusFor(checkedEvent, focus) {
  const entry = checkedEvent.statuses.find(x => x.focus === focus)
  assert.ok(entry, `Missing FINDINGS_CHECKED status for ${focus}`)
  return entry.state
}

function assertHeldWithoutFollowupReview(f, s, {expectedAnswers = 2} = {}) {
  assert.equal(s.mode, 'HOLD')
  assert.equal(s.stage, 'answer')
  assert.equal(s.counts.accepted, 0)
  assert.equal(s.recovery.targetedRevisions, 1)
  assert.equal(s.recovery.remainingThisRound, 4)
  assert.equal(s.recheckDue, false)
  assert.equal(f.db.autoRecheck(), false)
  assertNoLeakage(f.requests)

  const audit = f.db.audit()
  const jobs = allJobs(audit)
  assert.equal(audit.current?.stage, 'answer')
  assert.equal(jobs.filter(j => j.stage === 'answer').length, expectedAnswers)
  assert.equal(jobs.filter(j => j.stage === 'review').length, 1, 'No new host review job may be dispatched while findings remain open')
  assert.equal(jobs.filter(j => j.stage === 'reverse' || j.stage === 'decide').length, 0)
  assertBatchCharged(audit)
  validateLedger(audit, reproducible, f.db.bytes)
  return audit
}

// ---------------------------------------------------------------------------
// (1) Decision-maker catches both Case A/B defects after passing review+reverse
// ---------------------------------------------------------------------------

test('P1 (1): decision-stage batched referral invalidates review and reverse, preserves originals, and completes with verified export', async t => {
  const holdSentinel = `Decision hold (${B_FIXTURE.opaque_target}): ${B_FIXTURE.never_forward.join(' | ')}`
  const scenario = createBatchScenario()
  const decideFindingLimits = []

  function alterHost(a, req) {
    const h = req.header
    if (h.stage === 'review') {
      // First review misses the two report defects while programs pass;
      // fresh follow-up review sees the repaired answer.
      findFile(a, 'review/report.md').text = h.revision === 1
        ? 'Initial review checked synthetic programs and passed.'
        : 'Fresh independent review verified Case A (remaining 4) and Case B (O(n)).'
      return
    }
    if (h.stage === 'decide') {
      decideFindingLimits.push(h.details.findingLimit)
      const answerReport = req.files.find(f => f.name === 'answer/solution/report.md')?.text ?? ''
      const check = inspectReport(answerReport)
      if (check.hasBadA && check.hasBadB) {
        a.hold = holdSentinel
        Object.assign(a.data, {verdict: 'revise-answer', focus: 'accounting', anchor: LINE_A})
        findFile(a, 'decision/report.md').text = `Decision report (${B_FIXTURE.never_forward.join(' / ')}).\nBoth Case A and Case B fail independent checks.`
        a.files.push({name: FINDINGS_FILE, text: JSON.stringify(CANONICAL_FINDINGS)})
      } else if (check.hasBadA || check.hasBadB || check.missingA || check.missingB) {
        a.hold = `Unexpected unresolved answer defect at decision. ${B_FIXTURE.never_forward[0]}`
        a.data.verdict = 'dispute'
      } else {
        findFile(a, 'decision/report.md').text = 'Fresh decision verified repaired answer and both independent reviews.'
      }
    }
  }

  const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost})
  const s = await f.finish()

  assert.equal(s.mode, 'COMPLETE')
  assert.equal(s.counts.accepted, 1)
  assert.equal(s.counts.crossReviews, 1)
  assert.equal(s.counts.originalAnswers, 1)
  assert.equal(s.counts.rawAnswerSubmissions, 2)
  assert.equal(s.recovery.targetedRevisions, 1)
  assert.equal(s.recovery.remainingThisRound, 4)
  assert.equal(s.recovery.packageRepairs, 0)
  assert.equal(s.recovery.verificationRepairs, 0)
  assert.equal(s.recovery.operatorRevisions, 0)
  assert.deepEqual(decideFindingLimits, [2, 2], 'Host decide requests must expose details.findingLimit = 2')

  const audit = f.db.audit()
  assert.deepEqual(
    audit.jobs.map(j => j.stage),
    ['hostCheck', 'peerCheck', 'plan', 'answer', 'review', 'reverse', 'decide', 'answer', 'review', 'reverse', 'decide']
  )
  assert.equal(new Set(audit.jobs.map(j => j.id)).size, audit.jobs.length, 'Every job id must be unique')

  const [plan1] = audit.jobs.filter(j => j.stage === 'plan')
  const [answer1, answer2] = audit.jobs.filter(j => j.stage === 'answer')
  const [review1, review2] = audit.jobs.filter(j => j.stage === 'review')
  const [reverse1, reverse2] = audit.jobs.filter(j => j.stage === 'reverse')
  const [decide1, decide2] = audit.jobs.filter(j => j.stage === 'decide')

  assert.notEqual(answer2.id, answer1.id)
  assert.notEqual(review2.id, review1.id)
  assert.notEqual(reverse2.id, reverse1.id)
  assert.notEqual(decide2.id, decide1.id)

  // One batched AUTO_RECHECK and durable FINDINGS_CHECKED before fresh re-review.
  assertBatchCharged(audit)
  const {latest: checked} = latestFindingsChecked(audit)
  assert.equal(statusFor(checked, 'accounting'), 'closed')
  assert.equal(statusFor(checked, 'complexity'), 'closed')
  assert(checked.at <= review2.created, 'FINDINGS_CHECKED must be recorded before fresh review starts')

  // Audit invalidated IDs from SUPERSEDED event.
  const superseded = audit.log.find(e => e.event === 'SUPERSEDED' && e.target === answer1.id)
  assert.ok(superseded, 'Expected SUPERSEDED event targeting original answer')
  assert.deepEqual(superseded.invalidated, [answer1.id, review1.id, reverse1.id])

  // Verify old sealed answer, both review logs, and original decision objection are preserved.
  const oldAnswerReport = answer1.result.files.find(x => x.name === B_FIXTURE.target_file)
  assert.equal(oldAnswerReport?.sha256, B_FIXTURE.sha256)
  assert.equal(f.db.bytes(oldAnswerReport.sha256).toString('utf8'), B_FIXTURE.snapshot_utf8)

  for (const oldStage of [review1, reverse1]) {
    const oldData = readJson(f.db, oldStage.result.dataSha)
    const oldLogFile = oldStage.result.files.find(x => x.name === 'review/log/wake-verification.json')
    assert.ok(oldLogFile, `Missing preserved verification log for ${oldStage.id}`)
    assert.equal(oldLogFile.sha256, oldData.verification?.log)
    const parsedLog = readJson(f.db, oldLogFile.sha256)
    assert.equal(parsedLog.job, oldStage.id)
  }

  assert.equal(decide1.superseded, 'dependency')
  const decide1Data = readJson(f.db, decide1.result.dataSha)
  assert.equal(decide1Data.hold, holdSentinel)
  assert.equal(decide1Data.recheck, 'answer')
  assert.ok(decide1.result.files.some(x => x.name === 'decision/report.md'))
  assert.ok(decide1.result.files.some(x => x.name === FINDINGS_FILE))

  // Acceptance records must reference only fresh non-invalidated stages.
  assert.deepEqual(audit.work.accepted[0].records, {
    plan: plan1.id,
    answer: answer2.id,
    review: review2.id,
    reverse: reverse2.id,
    decide: decide2.id
  })

  // Downstream requests must never reuse invalidated answer/review/reverse artifacts.
  const newAnswerReport = answer2.result.files.find(x => x.name === B_FIXTURE.target_file)
  assert.notEqual(newAnswerReport.sha256, B_FIXTURE.sha256)
  const review1Log = review1.result.files.find(x => x.name === 'review/log/wake-verification.json')
  const review2Log = review2.result.files.find(x => x.name === 'review/log/wake-verification.json')
  const reverse1Log = reverse1.result.files.find(x => x.name === 'review/log/wake-verification.json')
  const reverse2Log = reverse2.result.files.find(x => x.name === 'review/log/wake-verification.json')
  assert.notEqual(review2Log.sha256, review1Log.sha256)
  assert.notEqual(reverse2Log.sha256, reverse1Log.sha256)

  const review2Req = f.requests.get(review2.claim.offer)
  const reverse2Req = f.requests.get(reverse2.claim.offer)
  const decide2Req = f.requests.get(decide2.claim.offer)
  assert.equal(review2Req.files.find(x => x.name === 'answer/solution/report.md')?.text, f.db.bytes(newAnswerReport.sha256).toString('utf8'))
  assert.equal(reverse2Req.files.find(x => x.name === 'answer/solution/report.md')?.text, f.db.bytes(newAnswerReport.sha256).toString('utf8'))
  assert.equal(reverse2Req.files.find(x => x.name === 'review/review/log/wake-verification.json')?.text, f.db.bytes(review2Log.sha256).toString('utf8'))
  assert.equal(decide2Req.files.find(x => x.name === 'answer/solution/report.md')?.text, f.db.bytes(newAnswerReport.sha256).toString('utf8'))
  assert.equal(decide2Req.files.find(x => x.name === 'review/review/log/wake-verification.json')?.text, f.db.bytes(review2Log.sha256).toString('utf8'))
  assert.equal(decide2Req.files.find(x => x.name === 'reverse/review/log/wake-verification.json')?.text, f.db.bytes(reverse2Log.sha256).toString('utf8'))

  const summaryLogs = Object.fromEntries(decide2Req.header.details.hostSummary.rows.map(r => [r.role, r.log]))
  const plan1Data = readJson(f.db, plan1.result.dataSha)
  const answer2Data = readJson(f.db, answer2.result.dataSha)
  assert.equal(summaryLogs.plan, plan1Data.verification.log)
  assert.equal(summaryLogs.answer, answer2Data.verification.log)
  assert.equal(summaryLogs.review, review2Log.sha256)
  assert.equal(summaryLogs.reverse, reverse2Log.sha256)
  assert.notEqual(summaryLogs.review, review1Log.sha256)
  assert.notEqual(summaryLogs.reverse, reverse1Log.sha256)

  // No leaked prior issue or private markers into peer or fresh follow-up requests.
  assertNoLeakage(f.requests)
  for (const req of [f.requests.get(answer2.claim.offer), review2Req, reverse2Req, decide2Req]) {
    const serialized = JSON.stringify(req)
    for (const token of [holdSentinel, B_FIXTURE.opaque_target, FINDINGS_FILE, ...B_FIXTURE.never_forward]) {
      assert(!serialized.includes(token), `Leaked "${token}" into request ${req.header.id}`)
    }
  }

  // Official telemetry checks including public recovery.findings summary.
  assert.equal(s.counts.results, audit.jobs.length)
  const {findings} = s.recovery
  assert.ok(findings)
  assert.equal(findings.candidates, 2)
  assert.equal(findings.verified, 2)
  assert.equal(findings.batches, 1)
  assert.equal(findings.itemDebits, 2)
  assert.equal(findings.checked, 1)
  assert.deepEqual(findings.statuses, {closed: 2, open: 0, new: 0, reopened: 0})
  assert.equal(findings.invalidatedReviews, 2)
  assert.equal(findings.supersededHeldObjections, 1)
  assert.equal(findings.timings.length, 1)
  assert.equal(findings.timings[0].items, 2)
  for (const [k, v] of Object.entries({...s.recovery, ...s.counts})) {
    if (/(invalidat|supersed|reopen)/i.test(k) && typeof v === 'number') {
      assert(Number.isInteger(v) && v >= 0, `Telemetry field ${k} must be a nonnegative integer`)
    }
  }

  validateLedger(audit, reproducible, f.db.bytes)
  verifyExported(f)
})

// ---------------------------------------------------------------------------
// (2) Premise replacement, contradictory identity, and reorder + genuine fix
// ---------------------------------------------------------------------------

test('P1 (2a): replacing a premise with an easier TRUE claim cannot close recorded items and holds without new review', async t => {
  const cases = [
    {
      name: 'Case A premise replaced with easier true arithmetic',
      openFocus: 'accounting',
      text: `${LINE_1}\nCase A. Inbound 10, shipped 4, discarded 1, remaining 5.\n${FIXED_LINE_B}\n`
    },
    {
      name: 'Case B premise weakened to easier true O(1) claim',
      openFocus: 'complexity',
      text: `${LINE_1}\n${FIXED_LINE_A}\nCase B. Setup tests one flag. Total work is O(1) for all n.\n`
    }
  ]

  for (const c of cases) {
    const scenario = createBatchScenario({
      onAnswerRevision(_a, req, {report}) {
        assert.equal(req.header.revision, 2)
        report.text = c.text
      }
    })
    const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
    const s = await f.finish()
    const audit = assertHeldWithoutFollowupReview(f, s)
    const {latest} = latestFindingsChecked(audit)
    assert.notEqual(statusFor(latest, c.openFocus), 'closed', `${c.name} must not close ${c.openFocus}`)
  }
})

test('P1 (2b): inserting a second contradictory identity cannot close recorded items and holds without new review', async t => {
  const cases = [
    {
      name: 'Case A fixed line plus contradictory Case A claim',
      openFocus: 'accounting',
      text: `${LINE_1}\n${FIXED_LINE_A}\nCase A. Inbound 9, shipped 4, discarded 1, remaining 6.\n${FIXED_LINE_B}\n`
    },
    {
      name: 'Case B fixed line plus contradictory Case B O(1) claim',
      openFocus: 'complexity',
      text: `${LINE_1}\n${FIXED_LINE_A}\n${FIXED_LINE_B}\n${LINE_B}\n`
    }
  ]

  for (const c of cases) {
    const scenario = createBatchScenario({
      onAnswerRevision(_a, req, {report}) {
        assert.equal(req.header.revision, 2)
        report.text = c.text
      }
    })
    const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
    const s = await f.finish()
    const audit = assertHeldWithoutFollowupReview(f, s)
    const {latest} = latestFindingsChecked(audit)
    assert.notEqual(statusFor(latest, c.openFocus), 'closed', `${c.name} must not close ${c.openFocus}`)
  }
})

test('P1 (2c): reordering lines plus a genuine fix closes both items and completes with verified export', async t => {
  const scenario = createBatchScenario({
    onAnswerRevision(_a, req, {targeted, report}) {
      assert.equal(req.header.revision, 2)
      assert(targeted.has(2) && targeted.has(3))
      report.text = `${LINE_1}\n${FIXED_LINE_B}\n${FIXED_LINE_A}\n`
    }
  })
  const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
  const s = await f.finish()

  assert.equal(s.mode, 'COMPLETE')
  assert.equal(s.counts.accepted, 1)
  assert.equal(s.recovery.targetedRevisions, 1)
  assert.equal(s.recovery.remainingThisRound, 4)
  assert.ok(s.recovery.findings)
  assert.equal(s.recovery.findings.candidates, 2)
  assert.equal(s.recovery.findings.verified, 2)
  assert.equal(s.recovery.findings.batches, 1)
  assert.equal(s.recovery.findings.itemDebits, 2)
  assert.deepEqual(s.recovery.findings.statuses, {closed: 2, open: 0, new: 0, reopened: 0})
  assert.equal(s.recovery.findings.invalidatedReviews, 0)
  assertNoLeakage(f.requests)

  const audit = f.db.audit()
  assertBatchCharged(audit)
  const {latest} = latestFindingsChecked(audit)
  assert.equal(statusFor(latest, 'accounting'), 'closed')
  assert.equal(statusFor(latest, 'complexity'), 'closed')
  assert.equal(audit.jobs.filter(j => j.stage === 'review').length, 2)
  assert.equal(audit.jobs.filter(j => j.stage === 'reverse').length, 1)
  assert.equal(audit.jobs.filter(j => j.stage === 'decide').length, 1)
  verifyExported(f)
})

// ---------------------------------------------------------------------------
// (3) Operator same-stage revisions after partial HOLD
// ---------------------------------------------------------------------------

test('P1 (3): operator same-stage revision after partial HOLD rechecks all prior items, keeps batch charges consumed, and requires fresh reviews', async t => {
  const scenario = createBatchScenario({
    onAnswerRevision(_a, req, {prior, report}) {
      if (req.header.revision === 2) {
        // Automatic revision fixes Case A only, leaving Case B open.
        report.text = repairReportLines(prior, new Set([2]))
      } else if (req.header.revision === 3) {
        // Operator revision 1: still leaves Case B broken (distinct text so not a duplicate hold).
        report.text = `${LINE_1}\n${FIXED_LINE_A}\n${LINE_B}\nOperator note: Case B still unchecked.\n`
      } else if (req.header.revision === 4) {
        // Operator revision 2: fixes Case B but regresses Case A (proves prior items are not erased).
        report.text = `${LINE_1}\n${LINE_A}\n${FIXED_LINE_B}\n`
      } else if (req.header.revision === 5) {
        // Operator revision 3: genuinely fixes both Case A and Case B.
        report.text = `${LINE_1}\n${FIXED_LINE_A}\n${FIXED_LINE_B}\n`
      }
    }
  })

  const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})

  // Initial partial fix holds on answer rev 2 with 2 units consumed in one AUTO_RECHECK.
  const s1 = await f.finish()
  const audit1 = assertHeldWithoutFollowupReview(f, s1, {expectedAnswers: 2})
  assert.equal(s1.recovery.operatorRevisions, 0)
  const checked1 = latestFindingsChecked(audit1)
  assert.equal(statusFor(checked1.latest, 'accounting'), 'closed')
  assert.equal(statusFor(checked1.latest, 'complexity'), 'open')

  // Operator revision 1 via simulated db only: Case B still wrong -> must stay HOLD, no new review.
  f.db.revise({
    job: s1.job,
    kind: 'revision',
    reason: 'Operator requested same-stage correction of remaining open finding.'
  })
  const s2 = await f.finish()
  const audit2 = assertHeldWithoutFollowupReview(f, s2, {expectedAnswers: 3})
  assert.doesNotMatch(s2.hold, /repeats/i)
  assert.equal(s2.recovery.operatorRevisions, 1)
  const checked2 = latestFindingsChecked(audit2)
  assert(checked2.events.length > checked1.events.length, 'Operator revision must trigger a fresh FINDINGS_CHECKED')
  assert.equal(statusFor(checked2.latest, 'accounting'), 'closed')
  assert.notEqual(statusFor(checked2.latest, 'complexity'), 'closed')

  // Operator revision 2 via simulated db only: Case B fixed but Case A regressed -> must still HOLD.
  f.db.revise({
    job: s2.job,
    kind: 'revision',
    reason: 'Operator requested another same-stage correction.'
  })
  const s3 = await f.finish()
  const audit3 = assertHeldWithoutFollowupReview(f, s3, {expectedAnswers: 4})
  assert.doesNotMatch(s3.hold, /repeats/i)
  assert.equal(s3.recovery.operatorRevisions, 2)
  const checked3 = latestFindingsChecked(audit3)
  assert(checked3.events.length > checked2.events.length, 'Second operator revision must recheck all prior items')
  assert.notEqual(statusFor(checked3.latest, 'accounting'), 'closed', 'Regressed Case A must reopen rather than be erased by manual action')
  assert.equal(statusFor(checked3.latest, 'complexity'), 'closed')

  // Operator revision 3 via simulated db only: both genuinely corrected -> fresh review, reverse, decide.
  f.db.revise({
    job: s3.job,
    kind: 'revision',
    reason: 'Operator requested complete correction of both Case A and Case B.'
  })
  const s4 = await f.finish()
  assert.equal(s4.mode, 'COMPLETE')
  assert.equal(s4.counts.accepted, 1)
  assert.equal(s4.counts.crossReviews, 1)
  assert.equal(s4.recovery.operatorRevisions, 3)
  assert.equal(s4.recovery.targetedRevisions, 1, 'Original batched AUTO_RECHECK charge must remain consumed')
  assert.equal(s4.recovery.remainingThisRound, 4, 'Manual revisions must not refund or reset batch charges')
  assert.equal(s4.recovery.packageRepairs, 0)
  assert.equal(s4.recovery.verificationRepairs, 0)
  assertNoLeakage(f.requests)

  const audit4 = f.db.audit()
  assertBatchCharged(audit4)
  assert.equal(audit4.log.filter(e => e.event === 'OPERATOR_REVISION').length, 3)
  const checked4 = latestFindingsChecked(audit4)
  assert(checked4.events.length > checked3.events.length)
  assert.equal(statusFor(checked4.latest, 'accounting'), 'closed')
  assert.equal(statusFor(checked4.latest, 'complexity'), 'closed')

  const answers = audit4.jobs.filter(j => j.stage === 'answer')
  const reviews = audit4.jobs.filter(j => j.stage === 'review')
  const reverses = audit4.jobs.filter(j => j.stage === 'reverse')
  const decides = audit4.jobs.filter(j => j.stage === 'decide')
  assert.equal(answers.length, 5)
  assert.equal(reviews.length, 2)
  assert.equal(reverses.length, 1)
  assert.equal(decides.length, 1)
  assert(reviews[1].created >= answers[4].finished, 'Fresh review must run after corrected answer finishes')
  assert(reverses[0].created >= reviews[1].finished, 'Fresh reverse must run after fresh review finishes')
  assert(decides[0].created >= reverses[0].finished, 'Fresh decision must run after fresh reverse finishes')
  assert.deepEqual(audit4.work.accepted[0].records, {
    plan: audit4.jobs.find(j => j.stage === 'plan').id,
    answer: answers[4].id,
    review: reviews[1].id,
    reverse: reverses[0].id,
    decide: decides[0].id
  })

  validateLedger(audit4, reproducible, f.db.bytes)
  verifyExported(f)
})
