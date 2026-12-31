// Focused negative, export-tampering, grammar, and differential-budget
// regression tests for batched referrals and review evidence gating.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {simulated} from './repair-fixture.mjs'
import {key} from '../src/runs/state.mjs'
import {describe, jsonHash, packet, sha256} from '../src/research/files.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {summarize} from '../src/research/metrics.mjs'
import {
  packageLimit,
  packageRetry,
  recheckAllowed,
  repairCounts,
  roundLimit,
  targetLimit
} from '../src/research/repair.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {parseOriginal} from '../tools/turn-protocol.mjs'
import {correctionRequest, focuses} from '../tools/repair-guidance.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {
  B_FIXTURE,
  CANONICAL_FINDINGS,
  EARLY_EXIT_BAD,
  FINDINGS_FILE,
  LINE_A,
  LINE_B,
  assertNoLeakage,
  createBatchScenario,
  findFile,
  repairReportLines,
  verifyExported
} from './sfw-batch-fixture.mjs'

function makeUnitReview(options = {}) {
  const {answerReport = B_FIXTURE.snapshot_utf8, protocol = 2, autoRepair = true} = options
  const findingLimit = Object.hasOwn(options, 'findingLimit')
    ? options.findingLimit
    : (protocol === 2 && autoRepair ? 2 : undefined)
  const challenge = key()
  const header = {
    id: 'integrity:1:review:1:1',
    project: 'Fixture',
    run: 'integrity',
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
  const request = packet(header, [
    {name: 'plan/question/cases.json', text: '[[3,-1,0,2],[-2,-2,4]]'},
    {name: 'plan/solution/report.md', text: 'Plan report.\n'},
    {name: 'answer/solution/report.md', text: answerReport},
    {name: 'answer/solution/source/main.js', text: 'a=>Array.from(a,x=>x.length)'},
    {name: 'answer/solution/data/expected.json', text: '[4,3]'}
  ])
  const work = {
    withheld: protocol === 2,
    active: {
      plan: {id: 'integrity:1:plan:1:1', files: describe([{name: 'solution/report.md', text: 'Plan report.\n'}])},
      answer: {
        id: 'integrity:1:answer:1:1',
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
  const updateManifestEntry = (fileName, bytes) => {
    const entry = manifest.find(x => x.name === fileName)
    assert.ok(entry, `Missing ${fileName} entry in manifest for ${name}`)
    entry.sha256 = sha256(bytes)
    if (Object.hasOwn(entry, 'size')) entry.size = bytes.length
  }
  updateManifestEntry('evidence.json', nextEvidence)
  updateManifestEntry('summary.json', nextSummary)
  writeFileSync(indexPath, JSON.stringify(manifest, null, 2) + '\n')

  // Verify freshly forged evidence, summary, and manifest hashes match before invoking verifier.
  const writtenManifest = JSON.parse(readFileSync(indexPath, 'utf8'))
  const writtenEvidence = readFileSync(recordPath)
  const writtenSummary = readFileSync(summaryPath)
  const evidenceEntry = writtenManifest.find(x => x.name === 'evidence.json')
  const summaryEntry = writtenManifest.find(x => x.name === 'summary.json')
  assert.equal(sha256(writtenEvidence), evidenceEntry.sha256, `${name}: evidence.json hash mismatch`)
  assert.equal(sha256(writtenSummary), summaryEntry.sha256, `${name}: summary.json hash mismatch`)
  if (Object.hasOwn(evidenceEntry, 'size')) {
    assert.equal(writtenEvidence.length, evidenceEntry.size, `${name}: evidence.json size mismatch`)
  }
  if (Object.hasOwn(summaryEntry, 'size')) {
    assert.equal(writtenSummary.length, summaryEntry.size, `${name}: summary.json size mismatch`)
  }
  const {observedAt, ...reported} = JSON.parse(writtenSummary.toString('utf8'))
  assert.equal(observedAt, originalSummary.observedAt, `${name}: observedAt mismatch`)
  assert.deepStrictEqual(reported, summarize(mutatedState, reproducible, observedAt), `${name}: forged summary mismatch`)

  return {dir, state: mutatedState}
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

// Reference single-item oracle matching pre-batch src/research/repair.mjs logic.
function legacyRepairsFor(s, round = s.round) {
  return s.log.filter(x => x.round === round && (x.event === 'AUTO_RECHECK' || x.event === 'REPAIR_DUE'))
}

function legacyPackageRetry(s, j, at, fault) {
  if (!s.autoRepair) return j.header.amendment?.kind === 'repair' || (s.protocol === 2 && at >= s.cutoff) ? 0 : 1
  const history = legacyRepairsFor(s)
  const same = history.filter(x => x.event === 'REPAIR_DUE' && x.stage === j.stage)
  if (fault && same.some(x => x.fault?.key === fault.key)) return 0
  const n = same.filter(x => !fault || x.fault?.category === fault.category).length
  const limit = j.stage.endsWith('Check') ? 1 : fault ? 2 : packageLimit
  return at < s.cutoff && history.length < roundLimit && n < limit ? n + 1 : 0
}

function legacyRecheckAllowed(s, recheck, at, lookup) {
  if (!recheck || at >= s.cutoff) return false
  const history = legacyRepairsFor(s)
  const prior = history.filter(x => x.event === 'AUTO_RECHECK')
  if (!s.autoRepair) return !prior.some(x => !x.slot || !recheck.slot || x.slot === recheck.slot)
  if (history.length >= roundLimit) return false
  if (!recheck.slot) return !prior.some(x => !x.slot)
  const same = prior.filter(x => x.slot === recheck.slot)
  if (same.some(x => x.target === recheck.job)) return false
  if (s.protocol === 2 && recheck.location && same.some(x => x.focus === recheck.focus &&
    x.location?.sha256 === recheck.location.sha256 && x.location.line === recheck.location.line)) return false
  if (same.length < targetLimit) return true
  const point = recheck.location
  if (s.protocol === 2) {
    if (!recheck.focus || same.some(e => e.focus === recheck.focus)) return false
  } else if (same.length !== targetLimit) return false
  if (!lookup || !point || !Number.isSafeInteger(point.line) || point.line < 1) return false
  const file = id => lookup(id)?.result?.files.find(f => f.name === point.name)
  if (!point.sha256 || file(recheck.job)?.sha256 !== point.sha256) return false
  return same.every(e => {
    const before = file(e.target)
    return before && before.sha256 !== point.sha256
  })
}

// ---------------------------------------------------------------------------
// (1) FINDINGS_CHECKED statuses: closed, open, and newly introduced defects
// ---------------------------------------------------------------------------

test('integrity(1): new ties/early-exit defect on revision is recorded as state "new" alongside closed/open items', async t => {
  const cases = [
    {
      name: 'both-fixed-plus-new-early-exit',
      fixLines: new Set([2, 3]),
      expected: {accounting: 'closed', complexity: 'closed', ties: 'new'}
    },
    {
      name: 'partial-fix-plus-new-early-exit',
      fixLines: new Set([2]),
      expected: {accounting: 'closed', complexity: 'open', ties: 'new'}
    }
  ]

  for (const c of cases) {
    const scenario = createBatchScenario({
      onAnswerRevision(_a, _req, {prior, report}) {
        report.text = repairReportLines(prior, c.fixLines) + EARLY_EXIT_BAD + '\n'
      }
    })
    const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
    const s = await f.finish()
    assert.equal(s.mode, 'HOLD', `${c.name} must hold`)
    assert.equal(s.counts.accepted, 0, `${c.name} must not accept`)
    assertNoLeakage(f.requests)

    const audit = f.db.audit()
    const checked = audit.log.filter(e => e.event === 'FINDINGS_CHECKED')
    assert(checked.length >= 1, `${c.name}: expected durable FINDINGS_CHECKED event`)
    const latest = checked.at(-1)
    assert(Array.isArray(latest.statuses), `${c.name}: expected statuses array`)

    for (const [focus, state] of Object.entries(c.expected)) {
      const entry = latest.statuses.find(x => x.focus === focus)
      assert.ok(entry, `${c.name}: missing FINDINGS_CHECKED status for ${focus}`)
      assert.equal(entry.state, state, `${c.name}: expected ${focus} to be ${state}`)
    }
    const newEntries = latest.statuses.filter(x => x.state === 'new')
    assert(newEntries.length >= 1, `${c.name}: expected at least one state "new" status`)
    assert(newEntries.every(x => focuses.includes(x.focus) && x.focus !== 'none'))
    validateLedger(audit, reproducible, f.db.bytes)
  }
})

// ---------------------------------------------------------------------------
// (2) Exported evidence & private audit tampering on batched items/statuses
// ---------------------------------------------------------------------------

test('integrity(2): tampered batch items and FINDINGS_CHECKED fail verifyExport and validateLedger even with recomputed manifest', async t => {
  // Completed batched run (both items closed).
  const scenario = createBatchScenario()
  const f = simulated(t, {protocol: 2, edit: scenario.edit, alterHost: scenario.alterHost})
  const s = await f.finish()
  assert.equal(s.mode, 'COMPLETE')
  assert.equal(s.counts.accepted, 1)
  verifyExported(f, {name: 'clean-complete'})

  const completeMutations = [
    ['focus', st => {
      st.log.find(e => e.event === 'AUTO_RECHECK').items[1].focus = 'proof'
    }],
    ['target-version', st => {
      st.log.find(e => e.event === 'AUTO_RECHECK').items[0].location.sha256 = sha256('forged-version')
    }],
    ['item-line', st => {
      st.log.find(e => e.event === 'AUTO_RECHECK').items[0].location.line = 99
    }],
    ['missing-item', st => {
      st.log.find(e => e.event === 'AUTO_RECHECK').items.pop()
    }],
    ['empty-items', st => {
      st.log.find(e => e.event === 'AUTO_RECHECK').items = []
    }],
    ['status-closed-to-open', st => {
      const checked = st.log.filter(e => e.event === 'FINDINGS_CHECKED').at(-1)
      checked.statuses.find(x => x.focus === 'complexity').state = 'open'
    }],
    ['status-missing-entry', st => {
      const checked = st.log.filter(e => e.event === 'FINDINGS_CHECKED').at(-1)
      checked.statuses.pop()
    }],
    ['findings-checked-removed', st => {
      st.log = st.log.filter(e => e.event !== 'FINDINGS_CHECKED')
    }],
    ['unbound-checked-target', st => {
      const checked = st.log.filter(e => e.event === 'FINDINGS_CHECKED').at(-1)
      if (Object.hasOwn(checked, 'target')) checked.target = 'forged:1:answer:1:9'
      else checked.job = 'forged:1:review:1:9'
    }],
    ['unbound-status-focus', st => {
      const checked = st.log.filter(e => e.event === 'FINDINGS_CHECKED').at(-1)
      checked.statuses.push({focus: 'domain', state: 'closed'})
    }],
    ['downgrade-remove-items-and-candidates', st => {
      const recheck = st.log.find(e => e.event === 'AUTO_RECHECK')
      delete recheck.items
      delete recheck.candidates
    }],
    ['forged-candidates', st => {
      st.log.find(e => e.event === 'AUTO_RECHECK').candidates = 1
    }],
    ['forged-evidence-id', st => {
      st.log.find(e => e.event === 'AUTO_RECHECK').items[0].evidence.id = sha256('forged-evidence-id')
    }],
    ['forged-evidence-asserted', st => {
      st.log.find(e => e.event === 'AUTO_RECHECK').items[0].evidence.asserted = '999'
    }],
    ['swapped-item-order', st => {
      const recheck = st.log.find(e => e.event === 'AUTO_RECHECK')
      recheck.items = [recheck.items[1], recheck.items[0]]
      recheck.focus = recheck.items[0].focus
      recheck.location = structuredClone(recheck.items[0].location)
    }],
    ['duplicate-findings-checked', st => {
      const idx = st.log.findIndex(e => e.event === 'FINDINGS_CHECKED')
      assert(idx >= 0, 'Expected FINDINGS_CHECKED event')
      st.log.splice(idx + 1, 0, structuredClone(st.log[idx]))
    }],
    ['altered-checked-time', st => {
      const checked = st.log.filter(e => e.event === 'FINDINGS_CHECKED').at(-1)
      checked.at += 1
    }],
    ['removed-check-and-processed', st => {
      const checked = st.log.filter(e => e.event === 'FINDINGS_CHECKED').at(-1)
      const job = st.jobs.find(j => j.id === checked.job)
      assert(Number.isSafeInteger(job?.finished), 'Expected checked job to have finished time')
      st.log = st.log.filter(e => !(e.job === checked.job && (e.event === 'FINDINGS_CHECKED' || e.event === 'PROCESSED')))
    }],
    ['removed-superseded-invalidated-target', st => {
      const recheck = st.log.find(e => e.event === 'AUTO_RECHECK')
      const superseded = st.log.find(e => e.event === 'SUPERSEDED' && e.job === recheck.job && e.target === recheck.target)
      assert(Array.isArray(superseded?.invalidated) && superseded.invalidated.includes(recheck.target),
        'Expected SUPERSEDED event to list invalidated target id')
      superseded.invalidated = superseded.invalidated.filter(id => id !== recheck.target)
    }],
    ['changed-fixed-hint-reason', st => {
      const recheck = st.log.find(e => e.event === 'AUTO_RECHECK')
      const rev = st.jobs.find(j =>
        j.header.amendment?.kind === 'revision' &&
        j.header.amendment.job === recheck.target &&
        j.created === recheck.at
      )
      assert.ok(rev, 'Expected revision successor job for AUTO_RECHECK')
      rev.header.amendment.reason += ' Forged extra guidance.'
      rev.digest = jsonHash({header: rev.header, manifest: rev.files})
      if (rev.result) {
        const oldResultDigest = rev.result.digest
        rev.result.input = rev.digest
        const {job, input, dataSha, files: manifest} = rev.result
        rev.result.digest = jsonHash({job, input, dataSha, manifest})
        for (const other of st.jobs) {
          if (other.header.amendment?.prior === oldResultDigest) {
            other.header.amendment.prior = rev.result.digest
            other.digest = jsonHash({header: other.header, manifest: other.files})
          }
        }
      }
    }]
  ]

  for (const [name, mutate] of completeMutations) {
    const {dir, state} = tamperExport(f, name, mutate)
    assertIntegrityRejects(() => verifyExport(dir), `verifyExport(${name})`)
    assertIntegrityRejects(() => validateLedger(state, reproducible, f.db.bytes), `validateLedger(${name})`)
  }

  // Partial-fix HOLD run: flipping an open status to closed must be rejected.
  {
    const partial = createBatchScenario({
      onAnswerRevision(_a, _req, {prior, report}) {
        report.text = repairReportLines(prior, new Set([2]))
      }
    })
    const fh = simulated(t, {protocol: 2, edit: partial.edit, alterHost: partial.alterHost})
    const sh = await fh.finish()
    assert.equal(sh.mode, 'HOLD')
    verifyExported(fh, {expectedAcceptances: 0, expectedPrograms: 0, name: 'clean-hold'})

    const {dir, state} = tamperExport(fh, 'hold-open-to-closed', st => {
      const checked = st.log.filter(e => e.event === 'FINDINGS_CHECKED').at(-1)
      checked.statuses.find(x => x.focus === 'complexity').state = 'closed'
    })
    assertIntegrityRejects(() => verifyExport(dir), 'verifyExport(hold-open-to-closed)')
    assertIntegrityRejects(() => validateLedger(state, reproducible, fh.db.bytes), 'validateLedger(hold-open-to-closed)')
  }

  // Clean run with no AUTO_RECHECK: orphaned FINDINGS_CHECKED must be rejected.
  {
    const clean = simulated(t, {protocol: 2})
    const sc = await clean.finish()
    assert.equal(sc.mode, 'COMPLETE')
    const {dir, state} = tamperExport(clean, 'orphaned-checked', st => {
      const review = st.jobs.find(j => j.stage === 'review')
      const answer = st.jobs.find(j => j.stage === 'answer')
      st.log.push({
        event: 'FINDINGS_CHECKED',
        round: 1,
        at: review.finished,
        job: review.id,
        target: answer.id,
        statuses: [{focus: 'accounting', state: 'closed'}]
      })
    })
    assertIntegrityRejects(() => verifyExport(dir), 'verifyExport(orphaned-checked)')
    assertIntegrityRejects(() => validateLedger(state, reproducible, clean.db.bytes), 'validateLedger(orphaned-checked)')
  }
})

// ---------------------------------------------------------------------------
// (3) Passing-review smuggling, malformed lists, and canonical grammar checks
// ---------------------------------------------------------------------------

test('integrity(3a): passing review smuggling referral/findings.json or unknown marker fields never leaks to reverse', async t => {
  // Case A: passing review attaches referral/findings.json with sentinel payload.
  {
    const f = simulated(t, {
      protocol: 2,
      alterHost(a, {header: h}) {
        if (h.stage === 'review') {
          a.files.push({
            name: FINDINGS_FILE,
            text: JSON.stringify([
              {focus: 'accounting', anchor: LINE_A, secret: 'SMUGGLED_FINDINGS_TOKEN'},
              {focus: 'complexity', anchor: LINE_B, note: B_FIXTURE.never_forward[0]}
            ])
          })
        }
      }
    })
    const s = await f.finish()
    assert(['COMPLETE', 'HOLD'].includes(s.mode))
    assertNoLeakage(f.requests, {extraForbidden: ['SMUGGLED_FINDINGS_TOKEN']})
    for (const req of f.requests.values()) {
      if (req.header.stage !== 'reverse') continue
      assert(!req.files.some(file => file.name.includes(FINDINGS_FILE)), 'findings.json leaked into reverse files')
      assert(!JSON.stringify(req).includes('SMUGGLED_FINDINGS_TOKEN'))
    }
  }

  // Case B: passing review adds unknown/marker fields to data.
  {
    const f = simulated(t, {
      protocol: 2,
      alterHost(a, {header: h}) {
        if (h.stage === 'review') {
          a.data.findingLimit = 99
          a.data.findings = CANONICAL_FINDINGS
          a.data.smuggledNote = 'SMUGGLED_FIELD_TOKEN'
        }
      }
    })
    const s = await f.finish()
    assert(['COMPLETE', 'HOLD'].includes(s.mode))
    assertNoLeakage(f.requests, {extraForbidden: ['SMUGGLED_FIELD_TOKEN', 'smuggledNote']})
    for (const req of f.requests.values()) {
      if (req.header.stage !== 'reverse') continue
      const reviewData = req.header.details?.review ?? {}
      assert.equal(reviewData.findingLimit, undefined)
      assert.equal(reviewData.findings, undefined)
      assert.equal(reviewData.smuggledNote, undefined)
    }
  }
})

test('integrity(3b): malformed referral/findings.json lists never forward unverified text', () => {
  const {request, work, challenge} = makeUnitReview()
  const payloads = [
    JSON.stringify({focus: 'accounting', anchor: LINE_A, note: 'UNVERIFIED_OBJ_TEXT'}),
    '[]',
    JSON.stringify(['UNVERIFIED_STR_ITEM']),
    JSON.stringify([{focus: 42, anchor: 'UNVERIFIED_BAD_FOCUS'}, {focus: 'accounting'}]),
    JSON.stringify([{focus: 'accounting', anchor: 'Missing anchor UNVERIFIED_FREE_FORM'}])
  ]

  for (const rawList of payloads) {
    const submission = {
      challenge,
      hold: `Private hold: ${B_FIXTURE.never_forward[0]}`,
      data: {
        comparison: 'diff',
        counterexample: 'case 0',
        reproduction: 'independent',
        verdict: 'revise-answer',
        focus: 'accounting',
        anchor: LINE_A
      },
      files: [
        {name: 'review/report.md', text: 'Reviewer report.'},
        {name: FINDINGS_FILE, text: rawList}
      ]
    }
    const parsed = parseOriginal(request, {
      source: 'execution-log',
      id: key(),
      execution: key(),
      raw: JSON.stringify(submission)
    })
    const certified = reproducible.certify(request, parsed)
    if (!certified.repair && certified.data.recheck) {
      const corr = correctionRequest(work, certified.data)
      for (const token of [
        ...B_FIXTURE.never_forward,
        FINDINGS_FILE,
        'UNVERIFIED_OBJ_TEXT',
        'UNVERIFIED_STR_ITEM',
        'UNVERIFIED_BAD_FOCUS',
        'UNVERIFIED_FREE_FORM'
      ]) {
        assert(!corr.reason.includes(token), `Unverified token "${token}" leaked into correctionRequest`)
      }
    }
  }
})

test('integrity(3c): canonical accounting grammar variations are verified while unrelated prose stays for independent review', async t => {
  const badToGood = [
    {
      bad: 'Case D. Inbound 20, shipped 7, discarded 3, remaining 11.',
      good: 'Case D. Inbound 20, shipped 7, discarded 3, remaining 10.'
    },
    {
      bad: 'Case 42.   Inbound   15,   shipped  6,  discarded  2,   remaining  9.',
      good: 'Case 42.   Inbound   15,   shipped  6,  discarded  2,   remaining  7.'
    }
  ]

  for (const variant of badToGood) {
    const f = simulated(t, {
      protocol: 2,
      alterHost(a, {header: h}) {
        if (h.stage === 'review') {
          findFile(a, 'review/report.md').text = `Independent review.\n${h.revision === 1 ? variant.bad : variant.good}\n`
        }
      }
    })
    const s = await f.finish()
    const audit = f.db.audit()
    const reviews = audit.jobs.filter(j => j.stage === 'review')
    const reverses = audit.jobs.filter(j => j.stage === 'reverse')
    assert.equal(reviews.length, 2, `Expected repair on bad grammar variant: ${variant.bad}`)
    assert.ok(reviews[0].result.repair, `Rev 1 should be rejected before reverse: ${variant.bad}`)
    assert.equal(reverses.length, 1)
    assert(reverses[0].created >= reviews[1].finished)
    assert.equal(s.mode, 'COMPLETE')
    assert.equal(s.counts.accepted, 1)
    assert.equal(s.recovery.verificationRepairs, 1)
    verifyExported(f)
  }

  const cleanLines = [
    'Case Z.  Inbound 12,  shipped 5,  discarded 2,  remaining 5.',
    'Case 0. Inbound 10, shipped 10, discarded 0, remaining 0.',
    'Editorial note: nine sections were drafted, four were trimmed, one was merged, and five commentary paragraphs remain for independent review.',
    'Background: table 9 cites 4 baselines, 1 appendix, and 5 follow-up ideas for independent review.'
  ]

  for (const line of cleanLines) {
    const f = simulated(t, {
      protocol: 2,
      alterHost(a, {header: h}) {
        if (h.stage === 'review') {
          findFile(a, 'review/report.md').text = `Independent review.\n${line}\n`
        }
      }
    })
    const s = await f.finish()
    const audit = f.db.audit()
    assert.equal(audit.jobs.filter(j => j.stage === 'review').length, 1, `Clean/prose line triggered spurious repair: ${line}`)
    assert.equal(audit.jobs.filter(j => j.stage === 'reverse').length, 1)
    assert.equal(s.mode, 'COMPLETE')
    assert.equal(s.counts.accepted, 1)
    assert.equal(s.recovery.verificationRepairs, 0)
    verifyExported(f)
  }
})

// ---------------------------------------------------------------------------
// (4) Differential budget reference vs old single-item logic + batch non-overrun
// ---------------------------------------------------------------------------

test('integrity(4): differential reference matches single-item budget rules and prevents batched overruns', () => {
  assert.equal(roundLimit, 6)
  assert.equal(packageLimit, 3)
  assert.equal(targetLimit, 2)

  const v1 = B_FIXTURE.sha256
  const v2 = sha256('answer-v2')
  const v3 = sha256('answer-v3')
  const v4 = sha256('answer-v4')
  const planV1 = sha256('plan-v1')
  const jobs = new Map([
    ['j:1:answer:1:1', {result: {files: [{name: B_FIXTURE.target_file, sha256: v1}]}}],
    ['j:1:answer:1:2', {result: {files: [{name: B_FIXTURE.target_file, sha256: v2}]}}],
    ['j:1:answer:1:3', {result: {files: [{name: B_FIXTURE.target_file, sha256: v3}]}}],
    ['j:1:answer:1:4', {result: {files: [{name: B_FIXTURE.target_file, sha256: v4}]}}],
    ['j:1:plan:1:1', {result: {files: [{name: B_FIXTURE.target_file, sha256: planV1}]}}]
  ])
  const lookup = id => jobs.get(id)

  // Differential packageRetry cases (6/3/2 limits, check stage limit 1, duplicate key, categories, cutoff).
  const pkgCases = [
    {s: {autoRepair: false, protocol: 2, round: 1, cutoff: 1000, log: []}, j: {stage: 'answer', header: {}}, at: 500},
    {s: {autoRepair: false, protocol: 2, round: 1, cutoff: 1000, log: []}, j: {stage: 'answer', header: {amendment: {kind: 'repair'}}}, at: 500},
    {s: {autoRepair: false, protocol: 2, round: 1, cutoff: 1000, log: []}, j: {stage: 'answer', header: {}}, at: 1000},
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: []}, j: {stage: 'peerCheck', header: {}}, at: 500},
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: [{event: 'REPAIR_DUE', round: 1, stage: 'peerCheck'}]}, j: {stage: 'peerCheck', header: {}}, at: 500},
    {
      s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: [
        {event: 'REPAIR_DUE', round: 1, stage: 'answer', fault: {category: 'verification', key: 'k1'}},
        {event: 'REPAIR_DUE', round: 1, stage: 'answer', fault: {category: 'verification', key: 'k2'}}
      ]},
      j: {stage: 'answer', header: {}}, at: 500, fault: {category: 'verification', key: 'k3'}
    },
    {
      s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: [
        {event: 'REPAIR_DUE', round: 1, stage: 'answer', fault: {category: 'verification', key: 'k1'}}
      ]},
      j: {stage: 'answer', header: {}}, at: 500, fault: {category: 'verification', key: 'k1'}
    },
    {
      s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: [
        {event: 'REPAIR_DUE', round: 1, stage: 'answer', fault: {category: 'verification', key: 'k1'}},
        {event: 'REPAIR_DUE', round: 1, stage: 'answer', fault: {category: 'verification', key: 'k2'}}
      ]},
      j: {stage: 'answer', header: {}}, at: 500, fault: {category: 'format', key: 'f1'}
    },
    {
      s: {autoRepair: true, round: 1, cutoff: 1000, log: [
        {event: 'REPAIR_DUE', round: 1, stage: 'answer'},
        {event: 'REPAIR_DUE', round: 1, stage: 'answer'},
        {event: 'REPAIR_DUE', round: 1, stage: 'answer'}
      ]},
      j: {stage: 'answer', header: {}}, at: 500
    },
    {
      s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: Array.from({length: 6}, (_, i) => ({
        event: 'REPAIR_DUE', round: 1, stage: i < 3 ? 'plan' : 'review', fault: {category: 'format', key: `f${i}`}
      }))},
      j: {stage: 'answer', header: {}}, at: 500, fault: {category: 'verification', key: 'v1'}
    }
  ]
  for (const c of pkgCases) {
    assert.equal(packageRetry(c.s, c.j, c.at, c.fault), legacyPackageRetry(c.s, c.j, c.at, c.fault))
  }

  // Differential single-item recheckAllowed cases.
  const twoPrior = [
    {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'j:1:answer:1:1', focus: 'accounting', location: {name: B_FIXTURE.target_file, line: 2, sha256: v1}},
    {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'j:1:answer:1:2', focus: 'complexity', location: {name: B_FIXTURE.target_file, line: 3, sha256: v2}}
  ]
  const singleCases = [
    // Cutoff boundary
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 500, log: []}, r: {job: 'j:1:answer:1:1', slot: 'answer', focus: 'accounting', location: {name: B_FIXTURE.target_file, line: 2, sha256: v1}}, at: 500},
    // Single-snapshot rejection (same target job)
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: [twoPrior[0]]}, r: {job: 'j:1:answer:1:1', slot: 'answer', focus: 'complexity', location: {name: B_FIXTURE.target_file, line: 3, sha256: v1}}, at: 500},
    // Duplicate (focus, sha256, line) on different job
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: [twoPrior[0]]}, r: {job: 'j:1:answer:1:2', slot: 'answer', focus: 'accounting', location: {name: B_FIXTURE.target_file, line: 2, sha256: v1}}, at: 500},
    // New focus + changed file exception passes over targetLimit
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: twoPrior}, r: {job: 'j:1:answer:1:3', slot: 'answer', focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: v3}}, at: 500},
    // Same focus on changed file fails over targetLimit
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: twoPrior}, r: {job: 'j:1:answer:1:3', slot: 'answer', focus: 'complexity', location: {name: B_FIXTURE.target_file, line: 3, sha256: v3}}, at: 500},
    // New focus on unchanged file fails over targetLimit
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: twoPrior}, r: {job: 'j:1:answer:1:3', slot: 'answer', focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: v2}}, at: 500},
    // Legacy (no protocol 2): 3rd allowed on changed file, 4th rejected
    {s: {autoRepair: true, round: 1, cutoff: 1000, log: twoPrior}, r: {job: 'j:1:answer:1:3', slot: 'answer', focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: v3}}, at: 500},
    {s: {autoRepair: true, round: 1, cutoff: 1000, log: [...twoPrior, {event: 'AUTO_RECHECK', round: 1, slot: 'answer', target: 'j:1:answer:1:3', focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: v3}}]}, r: {job: 'j:1:answer:1:4', slot: 'answer', focus: 'ties', location: {name: B_FIXTURE.target_file, line: 2, sha256: v4}}, at: 500},
    // Mixed REPAIR_DUE + AUTO_RECHECK reaching roundLimit (6)
    {s: {autoRepair: true, protocol: 2, round: 1, cutoff: 1000, log: [
      ...twoPrior,
      {event: 'REPAIR_DUE', round: 1, stage: 'answer', fault: {category: 'format', key: 'f1'}},
      {event: 'REPAIR_DUE', round: 1, stage: 'answer', fault: {category: 'format', key: 'f2'}},
      {event: 'REPAIR_DUE', round: 1, stage: 'review', fault: {category: 'verification', key: 'v1'}},
      {event: 'REPAIR_DUE', round: 1, stage: 'review', fault: {category: 'verification', key: 'v2'}}
    ]}, r: {job: 'j:1:plan:1:1', slot: 'plan', focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: planV1}}, at: 500}
  ]
  for (const c of singleCases) {
    assert.equal(recheckAllowed(c.s, c.r, c.at, lookup), legacyRecheckAllowed(c.s, c.r, c.at, lookup))
  }

  // Batched non-overrun invariants: a 2-item batch must never overrun remaining round charges.
  const fiveCharges = {
    autoRepair: true,
    protocol: 2,
    round: 1,
    cutoff: 1000,
    log: [
      {event: 'REPAIR_DUE', round: 1, stage: 'plan', fault: {category: 'format', key: 'p1'}},
      {event: 'REPAIR_DUE', round: 1, stage: 'plan', fault: {category: 'format', key: 'p2'}},
      {event: 'REPAIR_DUE', round: 1, stage: 'review', fault: {category: 'verification', key: 'r1'}},
      {
        event: 'AUTO_RECHECK',
        round: 1,
        slot: 'answer',
        target: 'j:1:answer:1:1',
        focus: 'accounting',
        location: {name: B_FIXTURE.target_file, line: 2, sha256: v1},
        items: [
          {focus: 'accounting', location: {name: B_FIXTURE.target_file, line: 2, sha256: v1}},
          {focus: 'complexity', location: {name: B_FIXTURE.target_file, line: 3, sha256: v1}}
        ]
      }
    ]
  }
  assert.equal(repairCounts(fiveCharges).remainingThisRound, 1)
  assert.equal(
    recheckAllowed(fiveCharges, {
      job: 'j:1:plan:1:1',
      slot: 'plan',
      focus: 'proof',
      location: {name: B_FIXTURE.target_file, line: 1, sha256: planV1}
    }, 500, lookup),
    true
  )
  assert.equal(
    recheckAllowed(fiveCharges, {
      job: 'j:1:plan:1:1',
      slot: 'plan',
      focus: 'proof',
      location: {name: B_FIXTURE.target_file, line: 1, sha256: planV1},
      items: [
        {focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: planV1}},
        {focus: 'ties', location: {name: B_FIXTURE.target_file, line: 2, sha256: planV1}}
      ]
    }, 500, lookup),
    false,
    '2-item batch must not overrun 1 remaining round charge'
  )

  // Six charges via batched AUTO_RECHECK + REPAIR_DUE blocks both recheckAllowed and packageRetry.
  const sixCharges = {
    ...fiveCharges,
    log: [...fiveCharges.log, {event: 'REPAIR_DUE', round: 1, stage: 'review', fault: {category: 'verification', key: 'r2'}}]
  }
  assert.equal(repairCounts(sixCharges).remainingThisRound, 0)
  assert.equal(
    recheckAllowed(sixCharges, {
      job: 'j:1:plan:1:1',
      slot: 'plan',
      focus: 'proof',
      location: {name: B_FIXTURE.target_file, line: 1, sha256: planV1}
    }, 500, lookup),
    false
  )
  assert.equal(
    packageRetry(sixCharges, {stage: 'answer', header: {}}, 500, {category: 'verification', key: 'a1'}),
    0
  )

  // Single-snapshot rejection and same-focus rejection for batched rechecks.
  const oneBatch = {
    autoRepair: true,
    protocol: 2,
    round: 1,
    cutoff: 1000,
    log: [fiveCharges.log[3]]
  }
  assert.equal(
    recheckAllowed(oneBatch, {
      job: 'j:1:answer:1:1',
      slot: 'answer',
      focus: 'proof',
      location: {name: B_FIXTURE.target_file, line: 1, sha256: v1},
      items: [
        {focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: v1}},
        {focus: 'ties', location: {name: B_FIXTURE.target_file, line: 2, sha256: v1}}
      ]
    }, 500, lookup),
    false,
    'Same snapshot target must be rejected for batched recheck'
  )
  assert.equal(
    recheckAllowed(oneBatch, {
      job: 'j:1:answer:1:2',
      slot: 'answer',
      focus: 'proof',
      location: {name: B_FIXTURE.target_file, line: 1, sha256: v2},
      items: [
        {focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: v2}},
        {focus: 'complexity', location: {name: B_FIXTURE.target_file, line: 3, sha256: v2}}
      ]
    }, 500, lookup),
    false,
    'Batch reusing an already-referred focus over targetLimit must be rejected'
  )
  assert.equal(
    recheckAllowed(oneBatch, {
      job: 'j:1:answer:1:2',
      slot: 'answer',
      focus: 'proof',
      location: {name: B_FIXTURE.target_file, line: 1, sha256: v1},
      items: [
        {focus: 'proof', location: {name: B_FIXTURE.target_file, line: 1, sha256: v1}},
        {focus: 'ties', location: {name: B_FIXTURE.target_file, line: 2, sha256: v1}}
      ]
    }, 500, lookup),
    false,
    'Batch on unchanged file over targetLimit must be rejected'
  )
})

// ---------------------------------------------------------------------------
// (5) Historical old-protocol inputs under a harmless "referral" directory
// ---------------------------------------------------------------------------

test('integrity(5): legitimate old-protocol study with inputs/referral/ directory passes audit and verifyExport', async t => {
  const f = simulated(t, {
    files: [
      {name: 'input.csv', text: 'group,value\r\nalpha,9\r\n'},
      {name: 'referral/notes.txt', text: 'Synthetic historical study input in a referral directory.\n'}
    ]
  })
  const s = await f.finish()
  assert.equal(s.mode, 'COMPLETE')
  assert.equal(s.counts.accepted, 1)
  assert.equal(s.protocol, undefined)

  const audit = f.db.audit()
  assert(
    audit.jobs.some(j => j.actor === 'peer' && j.files.some(file => file.name === 'inputs/referral/notes.txt')),
    'Expected peer job to receive inputs/referral/notes.txt'
  )
  validateLedger(audit, reproducible, f.db.bytes)
  verifyExported(f, {name: 'legacy-inputs-referral'})
})
