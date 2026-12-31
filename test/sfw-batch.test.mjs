// Test-first offline regression suite (B0..B4) for batched review referrals,
// strict sanitization/no-leakage, conservative budget and obligation controls,
// and review-evidence gating before reverse review.
import test from 'node:test'
import assert from 'node:assert/strict'
import {simulated} from './repair-fixture.mjs'
import {key} from '../src/runs/state.mjs'
import {describe, packet, sha256} from '../src/research/files.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {packageLimit, recheckAllowed, roundLimit, targetLimit} from '../src/research/repair.mjs'
import {parseOriginal} from '../tools/turn-protocol.mjs'
import {correctionRequest, focuses, referral} from '../tools/repair-guidance.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {measureBatch} from './sfw-batch-measure.mjs'
import {
  B_FIXTURE,
  CANONICAL_FINDINGS,
  EARLY_EXIT_BAD,
  EARLY_EXIT_GOOD,
  FINDINGS_FILE,
  FIXED_LINE_A,
  FIXED_LINE_B,
  LINE_1,
  LINE_A,
  LINE_B,
  assertFixtureDigest,
  assertNoLeakage,
  createBatchScenario,
  findFile,
  repairReportLines,
  targetedLinesFromReason,
  verifyExported
} from './sfw-batch-fixture.mjs'

const PLAN_ONLY_LINE = 'Plan-only unique passage that never appears in the peer answer.'

function makeReviewUnitFixture(options = {}) {
  const {
    answerReport = B_FIXTURE.snapshot_utf8,
    protocol = 2,
    autoRepair = true
  } = options
  const findingLimit = Object.hasOwn(options, 'findingLimit')
    ? options.findingLimit
    : (protocol === 2 && autoRepair ? 2 : undefined)
  const challenge = key()
  const header = {
    id: 'fixture:1:review:1:1',
    project: 'Fixture',
    run: 'fixture',
    round: 1,
    actor: 'host',
    stage: 'review',
    attempt: 1,
    revision: 1,
    deadline: Date.now() + 3600000,
    challenge,
    autoRepair,
    ...(protocol && {protocol, edition: 2}),
    details: {
      verdicts: ['pass', 'dispute'],
      requiredFields: ['comparison', 'counterexample', 'reproduction', 'verdict'],
      requiredFilePrefixes: ['review/report', 'review/source/', 'review/log/'],
      ...(findingLimit !== undefined && {findingLimit})
    }
  }
  const planReport = `Plan report.\nPlan line two.\nPlan line three.\n${PLAN_ONLY_LINE}\n`
  const request = packet(header, [
    {name: 'plan/question/cases.json', text: '[[3,-1,0,2],[-2,-2,4]]'},
    {name: 'plan/solution/report.md', text: planReport},
    {name: 'answer/solution/report.md', text: answerReport},
    {name: 'answer/solution/source/main.js', text: 'a=>Array.from(a,x=>x.length)'},
    {name: 'answer/solution/data/expected.json', text: '[4,3]'}
  ])
  const work = {
    withheld: protocol === 2,
    active: {
      plan: {
        id: 'fixture:1:plan:1:1',
        files: describe([{name: 'solution/report.md', text: planReport}])
      },
      answer: {
        id: 'fixture:1:answer:1:1',
        files: describe([
          {name: 'solution/report.md', text: answerReport},
          {name: 'solution/source/main.js', text: 'a=>Array.from(a,x=>x.length)'},
          {name: 'solution/data/expected.json', text: '[4,3]'}
        ])
      }
    }
  }
  return {request, work, challenge}
}

function makeReviewSubmission(challenge, {
  verdict = 'revise-answer',
  focus = 'accounting',
  anchor = LINE_A,
  hold = `Private hold (${B_FIXTURE.opaque_target}): ${B_FIXTURE.never_forward.join(' | ')}`,
  findings = CANONICAL_FINDINGS,
  extraFiles = []
} = {}) {
  const files = [
    {name: 'review/report.md', text: `Reviewer report (${B_FIXTURE.never_forward.join(' | ')}).`},
    ...(findings !== null
      ? [{name: FINDINGS_FILE, text: typeof findings === 'string' ? findings : JSON.stringify(findings)}]
      : []),
    ...extraFiles
  ]
  return {
    challenge,
    hold,
    data: {
      comparison: 'diff',
      counterexample: 'case 0',
      reproduction: 'independent',
      verdict,
      focus,
      anchor
    },
    files
  }
}

function certifyReview(request, value) {
  const parsed = parseOriginal(request, {
    source: 'execution-log',
    id: key(),
    execution: key(),
    raw: JSON.stringify(value)
  })
  return {parsed, certified: reproducible.certify(request, parsed)}
}

function assertFindingStates(audit, expected) {
  const autoRechecks = audit.log.filter(e => e.event === 'AUTO_RECHECK')
  assert.equal(autoRechecks.length, 1)
  assert(Array.isArray(autoRechecks[0].items), 'AUTO_RECHECK must record durable items array')
  assert.equal(autoRechecks[0].items.length, 2)
  assert.deepEqual(autoRechecks[0].items.map(i => i.focus), ['accounting', 'complexity'])
  for (const item of autoRechecks[0].items) {
    assert.equal(item.location?.sha256, B_FIXTURE.sha256)
  }

  const checked = audit.log.filter(e => e.event === 'FINDINGS_CHECKED')
  assert(checked.length >= 1, 'Expected durable FINDINGS_CHECKED event')
  const latest = checked.at(-1)
  assert(Array.isArray(latest.statuses), 'FINDINGS_CHECKED must record statuses array')
  for (const [focus, state] of Object.entries(expected)) {
    const entry = latest.statuses.find(x => x.focus === focus)
    assert.ok(entry, `Missing FINDINGS_CHECKED status for ${focus}`)
    assert.equal(entry.state, state)
  }
}

async function assertReviewEvidenceGate(t, {badLine, goodLine, checkCleanPositive = false}) {
  // Negative control: unresolved bad statement blocks reverse and holds.
  {
    const f = simulated(t, {
      protocol: 2,
      alterHost(a, {header: h}) {
        if (h.stage === 'review') {
          findFile(a, 'review/report.md').text = `Independent review.\n${badLine}\n`
        }
      }
    })
    const s = await f.finish()
    const audit = f.db.audit()
    const allJobs = [...audit.jobs, ...(audit.current ? [audit.current] : [])]
    assert.equal(allJobs.filter(j => j.stage === 'reverse').length, 0, 'reverse must not be reached on invalid review evidence')
    assert(!f.sends.some(id => id.split(':')[2] === 'reverse'), 'no peer reverse dispatch on invalid review')
    assert.equal(s.mode, 'HOLD')
    assert.equal(s.counts.accepted, 0)
    assert(s.recovery.verificationRepairs >= 1)
  }

  // Repaired control: rev 1 rejected before reverse; rev 2 repairs to valid statement and completes.
  {
    const f = simulated(t, {
      protocol: 2,
      alterHost(a, {header: h}) {
        if (h.stage === 'review') {
          findFile(a, 'review/report.md').text = `Independent review.\n${h.revision === 1 ? badLine : goodLine}\n`
        }
      }
    })
    const s = await f.finish()
    const audit = f.db.audit()
    const reviews = audit.jobs.filter(j => j.stage === 'review')
    const reverses = audit.jobs.filter(j => j.stage === 'reverse')
    assert.equal(reviews.length, 2)
    assert.ok(reviews[0].result.repair, 'First invalid review must require repair before reverse')
    assert.equal(reverses.length, 1)
    assert(reverses[0].created >= reviews[1].finished, 'reverse must start only after repaired review finishes')
    assert.equal(s.mode, 'COMPLETE')
    assert.equal(s.counts.accepted, 1)
    assert.equal(s.recovery.verificationRepairs, 1)
    verifyExported(f)
  }

  // Positive control: valid statement on rev 1 passes without spurious repair.
  if (checkCleanPositive) {
    const f = simulated(t, {
      protocol: 2,
      alterHost(a, {header: h}) {
        if (h.stage === 'review') {
          findFile(a, 'review/report.md').text = `Independent review.\n${goodLine}\n`
        }
      }
    })
    const s = await f.finish()
    const audit = f.db.audit()
    assert.equal(audit.jobs.filter(j => j.stage === 'review').length, 1)
    assert.equal(audit.jobs.filter(j => j.stage === 'reverse').length, 1)
    assert.equal(s.mode, 'COMPLETE')
    assert.equal(s.counts.accepted, 1)
    assert.equal(s.recovery.verificationRepairs, 0)
    verifyExported(f)
  }
}

// ---------------------------------------------------------------------------
// B0 / Baseline sanity + B1 batched referral
// ---------------------------------------------------------------------------

test('B0: embedded synthetic fixture digest matches and benchmark runs cleanly with verified export', async () => {
  assert.equal(assertFixtureDigest(), B_FIXTURE.sha256)
  const report = await measureBatch()
  assert.equal(report.status, 'COMPLETE')
  assert.equal(report.accepted, 1)
  assert.equal(report.crossReviews, 1)
  assert.equal(report.verifications.packageRepairs, 0)
  assert.equal(report.verifications.formatRepairs, 0)
  assert.equal(report.verifications.verificationRepairs, 0)
  assert.equal(report.verifications.reproducedPrograms, 4)
  assert.equal(report.verifications.replayedAcceptances, 1)
  assert.equal(report.sends.total, report.sends.unique)
  assert(report.notifiedHostWork.total >= 5)

  if (report.batchingObserved) {
    assert.equal(report.revisions.targetedRevisions, 1)
    assert.equal(report.revisions.answerRevisions, 1)
    assert.equal(report.revisions.followUpReviews, 1)
    assert.equal(report.roundtrips.length, 1)
  } else {
    // Baseline: neutral referral/findings.json is ignored -> 2 serial requests, 2 followups, 0 repairs.
    assert.equal(report.revisions.targetedRevisions, 2)
    assert.equal(report.revisions.answerRevisions, 2)
    assert.equal(report.revisions.followUpReviews, 2)
    assert.equal(report.roundtrips.length, 2)
  }

  for (const rt of report.roundtrips) {
    assert(rt.virtualMs >= 0)
    assert(rt.monotonicMs >= 0)
  }
  assert(report.total.virtualMs > 0)
  assert(report.total.monotonicMs >= 0)
})

test('B1 unit: referral and correctionRequest batch two verified findings when findingLimit=2 without leaking reviewer text', () => {
  const {request, work, challenge} = makeReviewUnitFixture()
  assert.equal(request.header.details.findingLimit, 2)
  const value = makeReviewSubmission(challenge)
  const {parsed, certified} = certifyReview(request, value)
  assert.equal(parsed.repair, undefined)
  assert.equal(certified.repair, undefined)

  const ref = referral(request, value)
  assert.ok(ref)
  assert.equal(ref.recheck, 'answer')
  const req = correctionRequest(work, ref)
  assert.deepEqual([...targetedLinesFromReason(req.reason)].sort((a, b) => a - b), [2, 3])
  for (const sentinel of [...B_FIXTURE.never_forward, B_FIXTURE.opaque_target, FINDINGS_FILE]) {
    assert(!req.reason.includes(sentinel), `Leaked ${sentinel} into correctionRequest reason`)
  }

  // Without findingLimit marker, legacy single-focus behavior is preserved.
  const legacy = makeReviewUnitFixture({findingLimit: undefined})
  assert.equal(Object.hasOwn(legacy.request.header.details, 'findingLimit'), false)
  assert.equal(legacy.request.header.details.findingLimit, undefined)
  const legacyValue = makeReviewSubmission(legacy.challenge)
  const legacyRef = referral(legacy.request, legacyValue)
  assert.ok(legacyRef)
  assert.deepEqual([...targetedLinesFromReason(correctionRequest(legacy.work, legacyRef).reason)], [2])
})

test('B1 behavior: two defects in solution/report.md batch into 1 outbound revision and 1 follow-up review', async () => {
  const report = await measureBatch()
  assert.equal(report.status, 'COMPLETE')
  assert.equal(report.accepted, 1)
  assert.equal(report.revisions.targetedRevisions, 1)
  assert.equal(report.revisions.answerRevisions, 1)
  assert.equal(report.revisions.followUpReviews, 1)
  assert.equal(report.revisions.totalReviewJobs, 2)
  assert.equal(report.verifications.packageRepairs, 0)
  assert.equal(report.verifications.verificationRepairs, 0)
  assert.equal(report.sends.total, 4)
  assert.equal(report.verifications.reproducedPrograms, 4)
  assert.equal(report.verifications.replayedAcceptances, 1)
  assert.equal(report.roundtrips.length, 1)
  assert.equal(report.roundtrips[0].itemsCount, 2)
  assert.deepEqual(report.roundtrips[0].targetedLines, [2, 3])
  assert.equal(report.roundtrips[0].virtualMs, 30500)
  assert.equal(report.findings.candidates, 2)
  assert.equal(report.findings.verified, 2)
  assert.equal(report.findings.outboundRequests, 1)
  assert.equal(report.findings.itemDebits, 2)
  assert.deepEqual(report.findings.statuses, {closed: 2, open: 0, new: 0, reopened: 0})
  assert.equal(report.findings.invalidatedCompletedReviewReverse, 0)
  assert.equal(report.findings.sharedRoundtripVirtualMs, 30500)
})

test('B1 telemetry: public recovery.findings reports batched counts and single 30500ms virtual round trip', async t => {
  const scenario = createBatchScenario()
  const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
  const s = await f.finish()

  assert.equal(s.mode, 'COMPLETE')
  assert.equal(s.counts.accepted, 1)
  assert.equal(s.recovery.targetedRevisions, 1)
  assert.equal(s.recovery.remainingThisRound, 4)

  const {findings} = s.recovery
  assert.ok(findings)
  assert.equal(findings.candidates, 2)
  assert.equal(findings.verified, 2)
  assert.equal(findings.batches, 1)
  assert.equal(findings.itemDebits, 2)
  assert.equal(findings.checked, 1)
  assert.deepEqual(findings.statuses, {closed: 2, open: 0, new: 0, reopened: 0})
  assert.equal(findings.invalidatedReviews, 0)
  assert.equal(findings.supersededHeldObjections, 1)
  assert.equal(findings.timings.length, 1)
  assert.equal(findings.timings[0].items, 2)
  assert.equal(findings.timings[0].roundtripMs, 30500)
  assert.equal(findings.timings[0].revisionMs + findings.timings[0].followUpMs, 30500)
})

// ---------------------------------------------------------------------------
// B2: Malicious fields, sentinels, cross-target, stale binding, duplicates, ambiguity
// ---------------------------------------------------------------------------

test('B2: malicious extra fields, claimed verification and sentinels never leak or spoof locations', async t => {
  const maliciousRaw = `[{"focus":"accounting","anchor":${JSON.stringify(LINE_A)},"target":"plan","verified":true,"line":99,"reason":${JSON.stringify(B_FIXTURE.never_forward[0])},"peer":${JSON.stringify(B_FIXTURE.never_forward[1])},"note":${JSON.stringify(B_FIXTURE.never_forward[2])},"opaque":${JSON.stringify(B_FIXTURE.opaque_target)},"__proto__":{"polluted":true}},{"focus":"complexity","anchor":${JSON.stringify(LINE_B)},"target":"reverse","verified":true,"line":100,"freeText":"arbitrary reviewer text"}]`

  const {request, work, challenge} = makeReviewUnitFixture()
  const {certified} = certifyReview(request, makeReviewSubmission(challenge, {findings: maliciousRaw}))
  assert.equal(({}).polluted, undefined, 'Prototype pollution must never occur')
  if (!certified.repair && certified.data.recheck) {
    assert.equal(certified.data.recheck, 'answer')
    const corr = correctionRequest(work, certified.data)
    const lines = targetedLinesFromReason(corr.reason)
    assert(!lines.has(99) && !lines.has(100), 'Claimed line numbers must never be trusted')
    for (const token of [...B_FIXTURE.never_forward, B_FIXTURE.opaque_target, FINDINGS_FILE, '99', '100']) {
      assert(!corr.reason.includes(token), `Malicious token "${token}" leaked into reason`)
    }
  }

  const scenario = createBatchScenario({findingsPayload: maliciousRaw})
  const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
  const s = await f.finish()
  assertNoLeakage(f.requests, {extraForbidden: ['line 99', 'line 100', 'freeText']})
  const audit = f.db.audit()
  assert.equal(audit.jobs.filter(j => j.stage === 'plan' && j.header.amendment?.kind === 'revision').length, 0)
  assert(['COMPLETE', 'HOLD'].includes(s.mode))
  for (const seen of scenario.telemetry.answerTargetsSeen) {
    assert(!seen.targeted.includes(99) && !seen.targeted.includes(100))
  }
})

test('B2: cross-target anchors, absent anchors and stale bindings never coalesce across authors or versions', () => {
  const {request, work, challenge} = makeReviewUnitFixture()

  // Cross-target anchor (exists only in plan/solution/report.md): safe omission, original single-focus, or repair/HOLD.
  const {certified: crossCertified} = certifyReview(request, makeReviewSubmission(challenge, {
    findings: [
      {focus: 'accounting', anchor: LINE_A},
      {focus: 'complexity', anchor: PLAN_ONLY_LINE}
    ]
  }))
  if (!crossCertified.repair && crossCertified.data.recheck) {
    assert.equal(crossCertified.data.recheck, 'answer')
    const corr = correctionRequest(work, crossCertified.data)
    const lines = targetedLinesFromReason(corr.reason)
    assert(!lines.has(3) && !lines.has(4), 'Cross-target plan anchor must not resolve to answer line 3 or plan line 4')
    assert(!corr.reason.includes(PLAN_ONLY_LINE))
    assert.doesNotMatch(corr.reason, /\bplan\b/i)
  }

  // Stale binding: target file changed after review -> safe omission, original single-focus, or HOLD on mismatch.
  const ref = referral(request, makeReviewSubmission(challenge))
  assert.ok(ref)
  const changedReport = `${LINE_1}\n${FIXED_LINE_A}\n${FIXED_LINE_B}\n`
  const changedWork = {
    ...work,
    active: {
      ...work.active,
      answer: {
        id: 'fixture:1:answer:1:2',
        files: describe([
          {name: 'solution/report.md', text: changedReport},
          {name: 'solution/source/main.js', text: 'a=>Array.from(a,x=>x.length)'},
          {name: 'solution/data/expected.json', text: '[4,3]'}
        ])
      }
    }
  }
  const staleCorr = correctionRequest(changedWork, ref)
  assert.equal(targetedLinesFromReason(staleCorr.reason).size, 0, 'Stale correction must omit stale line numbers from the reason')
  for (const token of [...B_FIXTURE.never_forward, B_FIXTURE.opaque_target, FINDINGS_FILE]) {
    assert(!staleCorr.reason.includes(token))
  }
  if (staleCorr.items) {
    for (const item of staleCorr.items) {
      assert.notEqual(item.location?.sha256, B_FIXTURE.sha256, 'Stale digest must not bind to changed answer')
    }
  }

  // Stale digest and different slot cannot coalesce or pass recheckAllowed on changed/different target.
  const baseState = {
    autoRepair: true,
    protocol: 2,
    round: 1,
    cutoff: 10000,
    log: [
      {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'r:1:answer:1:1', focus: 'accounting',
        location: {name: 'solution/report.md', line: 2, sha256: B_FIXTURE.sha256}},
      {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'r:1:answer:1:2', focus: 'proof',
        location: {name: 'solution/report.md', line: 2, sha256: sha256('intermediate-v2')}}
    ]
  }
  const currentSha = sha256('fresh-v3')
  const jobs = new Map([
    ['r:1:answer:1:1', {result: {files: [{name: 'solution/report.md', sha256: B_FIXTURE.sha256}]}}],
    ['r:1:answer:1:2', {result: {files: [{name: 'solution/report.md', sha256: sha256('intermediate-v2')}]}}],
    ['r:1:answer:1:3', {result: {files: [{name: 'solution/report.md', sha256: currentSha}]}}]
  ])
  assert.equal(
    recheckAllowed(baseState, {
      job: 'r:1:answer:1:3',
      slot: 'answer',
      focus: 'complexity',
      location: {name: 'solution/report.md', line: 3, sha256: B_FIXTURE.sha256}
    }, 500, id => jobs.get(id)),
    false
  )
  assert.equal(
    recheckAllowed(baseState, {
      job: 'r:1:answer:1:3',
      slot: 'answer',
      focus: 'complexity',
      location: {name: 'solution/report.md', line: 3, sha256: currentSha}
    }, 500, id => jobs.get(id)),
    true
  )
  assert.equal(
    recheckAllowed(baseState, {
      job: 'r:1:plan:1:1',
      slot: 'plan',
      focus: 'accounting',
      location: {name: 'solution/report.md', line: 2, sha256: sha256('plan-v1')}
    }, 500, id => jobs.get(id)),
    true
  )
})

test('B2: duplicates, >2 findings cap, ambiguous anchors, unknown focus and malformed findings fail closed', () => {
  const repeatedLine = 'Repeated ambiguous statement appearing twice.'
  const ambiguousReport = `${LINE_1}\n${LINE_A}\n${repeatedLine}\n${repeatedLine}\n${LINE_B}\n`
  const {request, work, challenge} = makeReviewUnitFixture({answerReport: ambiguousReport})

  const cases = [
    {
      name: 'duplicates',
      findings: [{focus: 'accounting', anchor: LINE_A}, {focus: 'accounting', anchor: LINE_A}],
      check(certified, corr) {
        if (!certified.repair) assert.deepEqual([...targetedLinesFromReason(corr.reason)], [2])
      }
    },
    {
      name: 'over-cap',
      findings: [
        {focus: 'accounting', anchor: LINE_A},
        {focus: 'complexity', anchor: LINE_B},
        {focus: 'proof', anchor: LINE_1}
      ],
      check(certified, corr) {
        if (!certified.repair) assert(targetedLinesFromReason(corr.reason).size <= 2)
      }
    },
    {
      name: 'ambiguous',
      findings: [{focus: 'accounting', anchor: LINE_A}, {focus: 'complexity', anchor: repeatedLine}],
      check(certified, corr) {
        if (!certified.repair) {
          const lines = targetedLinesFromReason(corr.reason)
          assert(!lines.has(3) && !lines.has(4))
        }
      }
    },
    {
      name: 'unknown-focus',
      findings: [{focus: 'accounting', anchor: LINE_A}, {focus: 'FIXTURE_PRIVATE_SENTINEL', anchor: LINE_B}],
      check(certified, corr) {
        if (!certified.repair) {
          assert(!corr.reason.includes('FIXTURE_PRIVATE_SENTINEL'))
          assert(!targetedLinesFromReason(corr.reason).has(5))
        }
      }
    },
    {
      name: 'none-focus',
      findings: [{focus: 'accounting', anchor: LINE_A}, {focus: 'none', anchor: LINE_B}],
      check(certified, corr) {
        if (!certified.repair) assert(!targetedLinesFromReason(corr.reason).has(5))
      }
    },
    {
      name: 'malformed-json',
      findings: '[{"focus":"accounting"',
      check(certified) {
        assert.ok(certified.repair, `Malformed ${FINDINGS_FILE} must be rejected`)
      }
    }
  ]

  for (const c of cases) {
    const {certified} = certifyReview(request, makeReviewSubmission(challenge, {findings: c.findings}))
    const corr = !certified.repair && certified.data.recheck ? correctionRequest(work, certified.data) : null
    if (corr) {
      for (const token of B_FIXTURE.never_forward) {
        assert(!corr.reason.includes(token), `${c.name} leaked ${token}`)
      }
    }
    c.check(certified, corr)
  }
  assert(focuses.includes('accounting') && focuses.includes('complexity') && focuses.includes('none'))
})

// ---------------------------------------------------------------------------
// B3: Conservative budget, partial fix, non-bypass, compatibility & restart
// ---------------------------------------------------------------------------

test('B3: partial fix keeps second item open under durable HOLD without exceeding target budget', async t => {
  const scenario = createBatchScenario({
    onAnswerRevision(_a, req, {prior, targeted, report}) {
      assert.equal(req.header.revision, 2, 'No extra automatic dispatch should occur over target budget')
      assert(targeted.has(2) && targeted.has(3), 'Combined request must cite both lines 2 and 3')
      // Fix only Case A (line 2); leave Case B (line 3) unfixed.
      report.text = repairReportLines(prior, new Set([2]))
    }
  })
  const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
  const s = await f.finish()

  assert.equal(s.mode, 'HOLD')
  assert.equal(s.stage, 'answer')
  assert.equal(s.counts.accepted, 0)
  assert.equal(s.recovery.targetedRevisions, 1)
  assert.equal(s.recovery.remainingThisRound, 4)
  assert.equal(s.recovery.packageRepairs, 0)
  assert.equal(s.recovery.verificationRepairs, 0)
  assert.equal(s.recheckDue, false)
  assert.equal(f.db.autoRecheck(), false)
  assertNoLeakage(f.requests)

  const audit = f.db.audit()
  const allJobs = [...audit.jobs, audit.current].filter(Boolean)
  const answers = allJobs.filter(j => j.stage === 'answer')
  const reviews = allJobs.filter(j => j.stage === 'review')
  assert.equal(audit.current?.stage, 'answer', 'HOLD must occur on the unresolved answer revision')
  assert.equal(answers.length, 2)
  assert.equal(reviews.length, 1, 'No follow-up review may be dispatched while a machine-checked obligation remains open')
  assert.equal(allJobs.filter(j => j.stage === 'reverse' || j.stage === 'decide').length, 0)

  // Verify durable internal events and immutability of original evidence.
  assertFindingStates(audit, {accounting: 'closed', complexity: 'open'})
  const origReport = answers[0].result.files.find(x => x.name === B_FIXTURE.target_file)
  assert.equal(origReport?.sha256, B_FIXTURE.sha256)
  validateLedger(audit, reproducible, f.db.bytes)
})

test('B3: deleting defective lines on revision cannot count as progress or bypass obligations', async t => {
  const scenario = createBatchScenario({
    onAnswerRevision(_a, _req, {report}) {
      report.text = `${LINE_1}\nSummary updated without Case A or Case B.\n`
    }
  })
  const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
  const s = await f.finish()
  assert.equal(s.mode, 'HOLD')
  assert.equal(s.counts.accepted, 0)
  assertNoLeakage(f.requests)
  const audit = f.db.audit()
  const allJobs = [...audit.jobs, audit.current].filter(Boolean)
  assert.equal(allJobs.filter(j => j.stage === 'review').length, 1, 'Deletion must not invoke an extra reviewer')
  const checked = audit.log.filter(e => e.event === 'FINDINGS_CHECKED')
  assert(checked.length >= 1, 'Expected durable FINDINGS_CHECKED event for deletion')
  for (const ev of checked) {
    assert(!ev.statuses?.every(x => x.state === 'closed'), 'Deletion must never mark findings closed')
  }
})

test('B3: reformat/reorder-only revision skips redundant review and swapping lines never bypasses obligations', async t => {
  // Whitespace-only reformat + reversed file order -> stopped before redundant review.
  {
    const scenario = createBatchScenario({
      onAnswerRevision(a, _req, {prior, report}) {
        report.text = prior.replaceAll('\n', '\r\n') + '   \n'
        a.files.reverse()
      }
    })
    const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
    const s = await f.finish()
    assert.equal(s.mode, 'HOLD')
    assert.match(s.hold, /repeats/)
    assert.equal(s.counts.accepted, 0)
    assert.equal(s.recovery.verificationRepairs, 0)
    assert.equal(f.db.audit().jobs.filter(j => j.stage === 'review').length, 1)
    assertNoLeakage(f.requests)
  }

  // Swapping line 2 and line 3 without fixing either defect cannot accept or close items.
  {
    const scenario = createBatchScenario({
      onAnswerRevision(_a, req, {report}) {
        report.text = req.header.revision % 2 === 0
          ? `${LINE_1}\n${LINE_B}\n${LINE_A}\n`
          : B_FIXTURE.snapshot_utf8
      }
    })
    const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
    const s = await f.finish()
    assert.equal(s.mode, 'HOLD')
    assert.equal(s.counts.accepted, 0)
    assertNoLeakage(f.requests)
    const audit = f.db.audit()
    const allJobs = [...audit.jobs, audit.current].filter(Boolean)
    assert.equal(allJobs.filter(j => j.stage === 'review').length, 1, 'Swapping lines must not invoke an extra reviewer')
    const checked = audit.log.filter(e => e.event === 'FINDINGS_CHECKED')
    assert(checked.length >= 1, 'Expected durable FINDINGS_CHECKED event for swapped lines')
    for (const ev of checked) {
      assert(!ev.statuses?.some(x => x.state === 'closed'), 'Reordering lines must never close open defects')
    }
  }
})

test('B3: introducing a new error on revision is caught and cannot skip obligations', async t => {
  // Syntax error in main.js triggers verification repair before review.
  {
    const scenario = createBatchScenario({
      onAnswerRevision(a, req, {prior, targeted, report}) {
        report.text = repairReportLines(prior, targeted)
        if (req.header.revision === 2) findFile(a, 'main.js').text = 'xs=>xs.map(x=>2h)'
      }
    })
    const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
    const s = await f.finish()
    assert.equal(s.mode, 'COMPLETE')
    assert.equal(s.counts.accepted, 1)
    assert.equal(s.recovery.targetedRevisions, 1)
    assert.equal(s.recovery.verificationRepairs, 1)
    assert.equal(f.db.audit().jobs.filter(j => j.stage === 'review').length, 2)
    verifyExported(f)
  }

  // Introducing a new early-exit defect in solution/report.md cannot accept.
  {
    const scenario = createBatchScenario({
      onAnswerRevision(_a, _req, {prior, targeted, report}) {
        report.text = repairReportLines(prior, targeted) + EARLY_EXIT_BAD + '\n'
      }
    })
    const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
    const s = await f.finish()
    assert.equal(s.mode, 'HOLD')
    assert.equal(s.counts.accepted, 0)
  }
})

test('B3: exhausted grant cutoff and exhausted round budget trigger zero extra calls', async t => {
  // Cutoff reached before review referral -> 0 extra sends / revisions.
  {
    const scenario = createBatchScenario()
    const f = simulated(t, {protocol: 2, cutoff: 300000, edit: scenario.edit, alterHost: scenario.alterHost})
    await f.until(s => s.stage === 'review')
    const sendsBefore = f.sends.length
    f.advance(f.db.status().cutoff - f.now() + 1)
    const s = await f.finish()
    assert.equal(s.mode, 'HOLD')
    assert.equal(s.counts.accepted, 0)
    assert.equal(s.recovery.targetedRevisions, 0)
    assert.equal(s.recheckDue, false)
    assert.equal(f.db.autoRecheck(), false)
    assert.equal(f.sends.length, sendsBefore)
  }

  // roundLimit (6) exhausted -> 7th referral triggers 0 extra calls.
  {
    const focusOrder = ['proof', 'domain', 'ties', 'accounting', 'implementation', 'evidence', 'complexity']
    const f = simulated(t, {
      protocol: 2,
      edit(a, {header: h}) {
        if (h.stage === 'answer') {
          findFile(a, 'report.md').text = `${B_FIXTURE.snapshot_utf8}Revision marker ${h.revision}.\n`
        }
      },
      alterHost(a, {header: h}) {
        if (h.stage !== 'review') return
        const kind = focusOrder[Math.min(h.revision - 1, focusOrder.length - 1)]
        a.hold = 'Bounded budget exhaustion test.'
        Object.assign(a.data, {
          verdict: 'revise-answer',
          focus: kind,
          anchor: `Revision marker ${h.revision}.`
        })
      }
    })
    const s = await f.finish()
    assert.equal(s.mode, 'HOLD')
    assert.equal(s.counts.accepted, 0)
    assert.equal(s.recovery.targetedRevisions, roundLimit)
    assert.equal(s.recovery.remainingThisRound, 0)
    assert.equal(s.recheckDue, false)
    assert.equal(f.db.autoRecheck(), false)
    assert.equal(f.db.audit().jobs.filter(j => j.stage === 'answer').length, roundLimit + 1)
  }
})

test('B3: conservative batched budget charges two issue units while preserving exception rules and legacy limits', () => {
  assert.equal(roundLimit, 6)
  assert.equal(packageLimit, 3)
  assert.equal(targetLimit, 2)

  // One batched AUTO_RECHECK with 2 items charges 2 issue units against targetLimit (2).
  const v2Sha = sha256('answer-v2')
  const batchedJobs = new Map([
    ['j:1:answer:1:1', {result: {files: [{name: 'solution/report.md', sha256: B_FIXTURE.sha256}]}}],
    ['j:1:answer:1:2', {result: {files: [{name: 'solution/report.md', sha256: v2Sha}]}}]
  ])
  const batchedState = {
    autoRepair: true,
    protocol: 2,
    round: 1,
    cutoff: 1000,
    log: [{
      event: 'AUTO_RECHECK',
      round: 1,
      slot: 'answer',
      target: 'j:1:answer:1:1',
      focus: 'accounting',
      location: {name: 'solution/report.md', line: 2, sha256: B_FIXTURE.sha256},
      items: [
        {focus: 'accounting', location: {name: 'solution/report.md', line: 2, sha256: B_FIXTURE.sha256}},
        {focus: 'complexity', location: {name: 'solution/report.md', line: 3, sha256: B_FIXTURE.sha256}}
      ]
    }]
  }
  // Same focus ('complexity') from the batch is blocked over targetLimit even on a changed file.
  assert.equal(
    recheckAllowed(batchedState, {
      job: 'j:1:answer:1:2',
      slot: 'answer',
      focus: 'complexity',
      location: {name: 'solution/report.md', line: 3, sha256: v2Sha}
    }, 500, id => batchedJobs.get(id)),
    false
  )
  // Exception rule still applies for a genuinely new focus on a changed file.
  assert.equal(
    recheckAllowed(batchedState, {
      job: 'j:1:answer:1:2',
      slot: 'answer',
      focus: 'proof',
      location: {name: 'solution/report.md', line: 1, sha256: v2Sha}
    }, 500, id => batchedJobs.get(id)),
    true
  )
  // Three 2-item batches = 6 issue units === roundLimit -> blocks any further recheck.
  const fullBatchedLog = [1, 2, 3].map(n => ({
    event: 'AUTO_RECHECK',
    round: 1,
    slot: 'answer',
    target: `j:1:answer:1:${n}`,
    focus: 'accounting',
    items: [
      {focus: 'accounting', location: {name: 'solution/report.md', line: 2, sha256: sha256(`b${n}`)}},
      {focus: 'complexity', location: {name: 'solution/report.md', line: 3, sha256: sha256(`b${n}`)}}
    ]
  }))
  assert.equal(
    recheckAllowed({autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: fullBatchedLog}, {
      job: 'j:1:plan:1:1',
      slot: 'plan',
      focus: 'proof',
      location: {name: 'solution/report.md', line: 1, sha256: sha256('plan-v1')}
    }, 500),
    false
  )

  // Legacy edge cases remain intact.
  assert.equal(
    recheckAllowed({autoRepair: true, protocol: 2, round: 1, cutoff: 100, log: []},
      {job: 'j:1:answer:1:1', slot: 'answer', focus: 'accounting'}, 100),
    false
  )
  const fullLog = Array.from({length: roundLimit}, (_, i) => ({
    event: 'REPAIR_DUE', round: 1, stage: 'answer', sequence: i + 1
  }))
  assert.equal(
    recheckAllowed({autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: fullLog},
      {job: 'j:1:answer:1:1', slot: 'answer', focus: 'accounting'}, 500),
    false
  )
  const dupLog = [{
    event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'j:1:answer:1:1',
    focus: 'accounting', location: {name: 'solution/report.md', line: 2, sha256: B_FIXTURE.sha256}
  }]
  assert.equal(
    recheckAllowed({autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: dupLog},
      {job: 'j:1:answer:1:2', slot: 'answer', focus: 'accounting',
        location: {name: 'solution/report.md', line: 2, sha256: B_FIXTURE.sha256}}, 500),
    false
  )
  const legacyJobs = new Map([1, 2, 3, 4].map(n => [
    `j:1:answer:1:${n}`,
    {result: {files: [{name: 'solution/report.md', sha256: sha256(`v${n}`)}]}}
  ]))
  const legacy2 = [
    {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'j:1:answer:1:1'},
    {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'j:1:answer:1:2'}
  ]
  assert.equal(
    recheckAllowed({autoRepair: true, round: 1, cutoff: 1000, log: legacy2},
      {job: 'j:1:answer:1:3', slot: 'answer', focus: 'proof',
        location: {name: 'solution/report.md', line: 2, sha256: sha256('v3')}}, 500, id => legacyJobs.get(id)),
    true
  )
  const legacy3 = [...legacy2, {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'j:1:answer:1:3'}]
  assert.equal(
    recheckAllowed({autoRepair: true, round: 1, cutoff: 1000, log: legacy3},
      {job: 'j:1:answer:1:4', slot: 'answer', focus: 'complexity',
        location: {name: 'solution/report.md', line: 3, sha256: sha256('v4')}}, 500, id => legacyJobs.get(id)),
    false
  )
  const noAuto = {autoRepair: false, round: 1, cutoff: 1000, log: [
    {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'j:1:answer:1:1'}
  ]}
  assert.equal(recheckAllowed(noAuto, {job: 'j:1:answer:1:2', slot: 'answer'}, 500), false)
  assert.equal(recheckAllowed(noAuto, {job: 'j:1:plan:1:1', slot: 'plan'}, 500), true)
})

test('B3: old single-focus referrals remain backwards compatible (protocol 2 and autoRepair false)', async t => {
  // Protocol 2, single focus without referral/findings.json.
  {
    const scenario = createBatchScenario({attachFindings: false})
    const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
    const s = await f.finish()
    assert.equal(s.mode, 'COMPLETE')
    assert.equal(s.counts.accepted, 1)
    assert.equal(s.recovery.targetedRevisions, 2)
    assert.equal(s.recovery.packageRepairs, 0)
    assert.equal(s.recovery.verificationRepairs, 0)
    assertNoLeakage(f.requests)
    verifyExported(f)
  }

  // Legacy autoRepair: false single referral on answer with one defect.
  {
    const f = simulated(t, {
      protocol: 2,
      autoRepair: false,
      edit(a, {header: h}) {
        if (h.stage !== 'answer') return
        findFile(a, 'solution/report.md').text = h.revision === 1
          ? `${LINE_1}\n${LINE_A}\n${FIXED_LINE_B}\n`
          : `${LINE_1}\n${FIXED_LINE_A}\n${FIXED_LINE_B}\n`
      },
      alterHost(a, {header: h}) {
        if (h.stage === 'review' && h.revision === 1) {
          a.hold = 'Case A balance is wrong.'
          a.data.verdict = 'revise-answer'
        }
      }
    })
    const s = await f.finish()
    assert.equal(s.mode, 'COMPLETE')
    assert.equal(s.counts.accepted, 1)
    verifyExported(f)
  }
})

test('B3: crash and SQLite reopen during pending batched referral resumes once without duplicate sends', async t => {
  let visits = 0
  let injectedCrashes = 0
  const scenario = createBatchScenario()
  const f = simulated(t, {
    protocol: 2,
    edit: scenario.edit,
    alterHost: scenario.alterHost,
    beforeRecheck(db) {
      visits++
      assert.equal(db.status().recheckDue, true)
      if (injectedCrashes === 0) {
        injectedCrashes++
        throw Error('simulated shutdown during batched recheck')
      }
    }
  })
  await assert.rejects(f.finish, /simulated shutdown during batched recheck/)
  assert.equal(visits, 1)
  assert.equal(injectedCrashes, 1)

  const beforeReopen = f.db.status()
  const beforeAudit = f.db.audit()
  assert.equal(beforeReopen.mode, 'HOLD')
  assert.equal(beforeReopen.recheckDue, true)
  assert.equal(beforeAudit.log.filter(e => e.event === 'AUTO_RECHECK').length, 0)

  f.reopen()

  const afterReopen = f.db.status()
  const afterAudit = f.db.audit()
  assert.equal(afterReopen.mode, 'HOLD')
  assert.equal(afterReopen.recheckDue, true)
  assert.equal(afterReopen.job, beforeReopen.job)
  assert.equal(afterReopen.stage, beforeReopen.stage)
  assert.equal(afterReopen.hold, beforeReopen.hold)
  assert.equal(afterReopen.cutoff, beforeReopen.cutoff)
  assert.equal(afterReopen.deadline, beforeReopen.deadline)
  assert.deepEqual(afterAudit.recheck, beforeAudit.recheck)

  const s = await f.finish()
  assert.equal(visits, 2)
  assert.equal(injectedCrashes, 1)
  assert.equal(s.mode, 'COMPLETE')
  assert.equal(s.counts.accepted, 1)
  assert.equal(s.cutoff, beforeReopen.cutoff)
  assert.equal(s.deadline, beforeReopen.deadline)
  assert.equal(s.recovery.targetedRevisions, 1)
  assert.equal(s.recovery.remainingThisRound, 4)
  assert.equal(s.recovery.packageRepairs, 0)
  assert.equal(s.recovery.verificationRepairs, 0)
  assert.equal(s.recovery.findings.batches, 1)
  assert.equal(s.recovery.findings.itemDebits, 2)
  assert.equal(f.sends.length, 4)
  assert.equal(new Set(f.sends).size, 4)
  assertNoLeakage(f.requests)
  verifyExported(f)

  const audit = f.db.audit()
  const autoRechecks = audit.log.filter(e => e.event === 'AUTO_RECHECK')
  assert.equal(autoRechecks.length, 1)
  assert.equal(autoRechecks[0].job, beforeReopen.job)
  assert.equal(audit.jobs.filter(j => j.stage === 'answer' && j.header.amendment?.kind === 'revision').length, 1)
  assert(audit.jobs.every(j => j.offers.length === 1), 'No extra offers should be created across crash and reopen')
  assertFindingStates(audit, {accounting: 'closed', complexity: 'closed'})
  const tampered = {...audit, log: audit.log.filter(e => e.event !== 'AUTO_RECHECK')}
  assert.throws(() => validateLedger(tampered, reproducible, f.db.bytes), /recovery action/)
})

// ---------------------------------------------------------------------------
// B4: Passing program + wrong public arithmetic, setup complexity, or
//     early-exit statement in review must be rejected BEFORE reverse is reached
// ---------------------------------------------------------------------------

test('B4: review with passing program and wrong public arithmetic blocks reverse until repaired', async t => {
  await assertReviewEvidenceGate(t, {badLine: LINE_A, goodLine: FIXED_LINE_A})
})

test('B4: review with passing program and wrong setup complexity blocks reverse until repaired', async t => {
  await assertReviewEvidenceGate(t, {badLine: LINE_B, goodLine: FIXED_LINE_B, checkCleanPositive: true})
})

test('B4: review with passing program and parseable early-exit error blocks reverse until repaired', async t => {
  await assertReviewEvidenceGate(t, {badLine: EARLY_EXIT_BAD, goodLine: EARLY_EXIT_GOOD})
})
