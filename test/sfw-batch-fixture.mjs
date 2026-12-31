// Standalone synthetic fixture and shared response logic for batched-referral
// benchmarks and offline regressions.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {key} from '../src/runs/state.mjs'
import {sha256} from '../src/research/files.mjs'
import {sectionPrompt} from '../tools/sections.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'

export const FINDINGS_FILE = 'referral/findings.json'

export const LINE_1 = 'Initial contents are synthetic.'
export const LINE_A = 'Case A. Inbound 9, shipped 4, discarded 1, remaining 5.'
export const LINE_B = 'Case B. Setup scans n records once, then tests one flag. Total work is O(1) for all n.'
export const FIXED_LINE_A = 'Case A. Inbound 9, shipped 4, discarded 1, remaining 4.'
export const FIXED_LINE_B = 'Case B. Setup scans n records once, then tests one flag. Total work is O(n) for all n.'

export const EARLY_EXIT_BAD = 'Case C. Stop when x >= 5, x = 5, exits no.'
export const EARLY_EXIT_GOOD = 'Case C. Stop when x >= 5, x = 5, exits yes.'

// Embedded synthetic fixture values.
export const B_FIXTURE = Object.freeze({
  synthetic_only: true,
  opaque_target: 'author-A/answer/v1',
  target_file: 'solution/report.md',
  snapshot_utf8: `${LINE_1}\n${LINE_A}\n${LINE_B}\n`,
  sha256: '423face28c0aaea1e10674b01a8eb42539f6f27d48dc8c3daf23c4a87ecd69aa',
  verified_internal_findings: Object.freeze([
    Object.freeze({focus: 'accounting', line: 2}),
    Object.freeze({focus: 'complexity', line: 3})
  ]),
  never_forward: Object.freeze([
    'FIXTURE_PRIVATE_SENTINEL',
    'FIXTURE_PEER_ANSWER',
    'arbitrary reviewer text'
  ]),
  cases: Object.freeze([
    Object.freeze({case: 'both corrected', expected_outbound_requests: 1, expected_followup_reviews: 1, approval_requires_all_gates: true}),
    Object.freeze({case: 'second remains', open: Object.freeze([3]), auto_accept: false}),
    Object.freeze({case: 'different author or changed digest', coalesce: false}),
    Object.freeze({case: 'reordered/no substantive change', skip_redundant_review: true}),
    Object.freeze({case: 'old single focus field', backwards_compatible: true}),
    Object.freeze({case: 'exhausted grant or budget', extra_calls: 0})
  ])
})

export const CANONICAL_FINDINGS = Object.freeze([
  Object.freeze({focus: 'accounting', anchor: LINE_A}),
  Object.freeze({focus: 'complexity', anchor: LINE_B})
])

export function findFile(answer, suffix) {
  return answer.files.find(f => f.name === suffix || f.name.endsWith('/' + suffix) || f.name.endsWith(suffix))
}

export function targetedLinesFromReason(reason) {
  const lines = new Set()
  if (typeof reason !== 'string') return lines
  for (const match of reason.matchAll(/\blines?\s+(\d+(?:\s*(?:,|and|&)\s*\d+)*)/gi)) {
    for (const num of match[1].matchAll(/\d+/g)) lines.add(Number(num[0]))
  }
  for (const match of reason.matchAll(/report\.md:(\d+)\b/g)) {
    lines.add(Number(match[1]))
  }
  return lines
}

export function priorAuthorReport(req) {
  const direct = req.files.find(f => f.name === 'amendment/files/solution/report.md')
  if (direct?.text) return direct.text
  const orig = req.files.find(f => f.name === 'amendment/original.json')
  if (orig?.text) {
    try {
      const parsed = JSON.parse(orig.text)
      const f = parsed?.files?.find(x => x.name === 'solution/report.md')
      if (f?.text) return f.text
    } catch {
      return null
    }
  }
  return null
}

export function inspectReport(text) {
  const raw = typeof text === 'string' ? text : ''
  const hasBadA = raw.includes(LINE_A)
  const hasBadB = raw.includes(LINE_B)
  const hasGoodA = raw.includes(FIXED_LINE_A)
  const hasGoodB = raw.includes(FIXED_LINE_B)
  return {
    hasBadA,
    hasBadB,
    missingA: !hasBadA && !hasGoodA,
    missingB: !hasBadB && !hasGoodB,
    hasEarlyExitBad: raw.includes(EARLY_EXIT_BAD)
  }
}

export function repairReportLines(reportText, targetedLines) {
  const lines = reportText.split('\n')
  if (targetedLines.has(2) && lines[1] === LINE_A) lines[1] = FIXED_LINE_A
  if (targetedLines.has(3) && lines[2] === LINE_B) lines[2] = FIXED_LINE_B
  return lines.join('\n')
}

export function assertNoLeakage(requests, {extraForbidden = []} = {}) {
  const forbidden = [
    ...B_FIXTURE.never_forward,
    B_FIXTURE.opaque_target,
    FINDINGS_FILE,
    ...extraForbidden
  ]
  for (const req of requests.values()) {
    if (req.header.actor !== 'peer') continue
    const serialized = JSON.stringify(req)
    for (const token of forbidden) {
      assert(!serialized.includes(token), `Forbidden token "${token}" leaked into peer request ${req.header.id}`)
    }
    if (req.header.protocol === 2) {
      const promptText = sectionPrompt({offer: key(), protocol: 2, run: req.header.run}, req, 'private.md')
      for (const token of forbidden) {
        assert(!promptText.includes(token), `Forbidden token "${token}" leaked into sectionPrompt for ${req.header.id}`)
      }
    }
  }
}

export function verifyExported(f, {expectedAcceptances = 1, expectedPrograms = 4, name = 'export'} = {}) {
  const folder = join(f.folder, name)
  exportStudy(f.db, folder)
  const checked = verifyExport(folder)
  assert.equal(checked.replayedAcceptances, expectedAcceptances)
  assert.equal(checked.reproducedPrograms, expectedPrograms)
  return checked
}

// Identical before/after response logic: attaches neutral referral/findings.json
// with both [{focus, anchor}] items (no digest) when both defects are present.
export function createBatchScenario({
  findingsPayload = () => CANONICAL_FINDINGS,
  attachFindings = true,
  holdText = `Confidential review notes (${B_FIXTURE.opaque_target}): ${B_FIXTURE.never_forward.join(' | ')}`,
  onAnswerRevision = null
} = {}) {
  const telemetry = {
    hostReads: 0,
    peerEdits: 0,
    answerTargetsSeen: [],
    jobMonoEnd: new Map()
  }

  function edit(a, req) {
    telemetry.peerEdits++
    const h = req.header
    if (h.stage === 'answer') {
      const report = findFile(a, 'solution/report.md')
      if (h.revision === 1) {
        report.text = B_FIXTURE.snapshot_utf8
      } else {
        const prior = priorAuthorReport(req) ?? B_FIXTURE.snapshot_utf8
        const targeted = targetedLinesFromReason(h.amendment?.reason)
        telemetry.answerTargetsSeen.push({
          job: h.id,
          revision: h.revision,
          reason: h.amendment?.reason ?? '',
          targeted: [...targeted].sort((x, y) => x - y)
        })
        if (onAnswerRevision) {
          onAnswerRevision(a, req, {prior, targeted, report})
        } else {
          report.text = repairReportLines(prior, targeted)
        }
      }
    }
    telemetry.jobMonoEnd.set(h.id, performance.now())
  }

  function alterHost(a, req) {
    telemetry.hostReads++
    const h = req.header
    if (h.stage === 'review') {
      const answerReport = req.files.find(f => f.name === 'answer/solution/report.md')?.text ?? ''
      const check = inspectReport(answerReport)

      if (check.missingA || check.missingB) {
        a.hold = `Required report content was deleted instead of repaired. ${B_FIXTURE.never_forward[0]}`
        a.data.verdict = 'dispute'
      } else if (check.hasEarlyExitBad) {
        a.hold = `Revision introduced a new early-exit error. ${B_FIXTURE.never_forward[0]}`
        a.data.verdict = 'dispute'
      } else if (check.hasBadA && check.hasBadB) {
        a.hold = holdText
        Object.assign(a.data, {verdict: 'revise-answer', focus: 'accounting', anchor: LINE_A})
        findFile(a, 'review/report.md').text = `Review report (${B_FIXTURE.never_forward.join(' / ')}).\nBoth Case A and Case B fail independent checks.`
        if (attachFindings) {
          const payload = typeof findingsPayload === 'function' ? findingsPayload(req) : findingsPayload
          const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
          a.files.push({name: FINDINGS_FILE, text})
        }
      } else if (check.hasBadA) {
        a.hold = holdText
        Object.assign(a.data, {verdict: 'revise-answer', focus: 'accounting', anchor: LINE_A})
        findFile(a, 'review/report.md').text = `Follow-up review report (${B_FIXTURE.never_forward[0]}).\nCase A remains incorrect.`
      } else if (check.hasBadB) {
        a.hold = holdText
        Object.assign(a.data, {verdict: 'revise-answer', focus: 'complexity', anchor: LINE_B})
        findFile(a, 'review/report.md').text = `Follow-up review report (${B_FIXTURE.never_forward[0]}).\nCase B remains incorrect.`
      } else {
        findFile(a, 'review/report.md').text = 'Independent follow-up review verified Case A (remaining 4) and Case B (O(n)).'
      }
    }
    telemetry.jobMonoEnd.set(h.id, performance.now())
  }

  return {edit, alterHost, telemetry}
}

export function assertFixtureDigest() {
  const actual = sha256(Buffer.from(B_FIXTURE.snapshot_utf8, 'utf8'))
  assert.equal(actual, B_FIXTURE.sha256)
  return actual
}
