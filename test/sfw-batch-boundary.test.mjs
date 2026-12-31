// Focused boundary regression suite for GPT review risks:
// (1) batched referral field/case isolation, (2) smuggling & malformed attachments,
// and (3) strict BigInt / early-exit public-claim grammar.
import test from 'node:test'
import assert from 'node:assert/strict'
import {key} from '../src/runs/state.mjs'
import {describe, packet} from '../src/research/files.mjs'
import {parseOriginal} from '../tools/turn-protocol.mjs'
import {correctionRequest} from '../tools/repair-guidance.mjs'
import {
  B_FIXTURE, CANONICAL_FINDINGS, FINDINGS_FILE, LINE_A, targetedLinesFromReason
} from './sfw-batch-fixture.mjs'

function makeReviewUnitFixture({answerReport = B_FIXTURE.snapshot_utf8, findingLimit = 2, correctionFields} = {}) {
  const challenge = key()
  const header = {
    id: 'fixture:1:review:1:1', project: 'Fixture', run: 'fixture', round: 1,
    actor: 'host', stage: 'review', attempt: 1, revision: 1,
    deadline: Date.now() + 3600000, challenge, autoRepair: true, protocol: 2, edition: 2,
    details: {
      verdicts: ['pass', 'dispute'],
      requiredFields: ['comparison', 'counterexample', 'reproduction', 'verdict'],
      requiredFilePrefixes: ['review/report', 'review/source/', 'review/data/'],
      ...(findingLimit !== undefined && {findingLimit}),
      ...(correctionFields && {correctionFields})
    }
  }
  const planReport = 'Plan report.\nPlan line two.\n'
  const answerFiles = [
    {name: 'solution/report.md', text: answerReport},
    {name: 'solution/source/main.js', text: 'a=>Array.from(a,x=>x.length)'},
    {name: 'solution/data/expected.json', text: '[4,3]'}
  ]
  const request = packet(header, [
    {name: 'plan/question/cases.json', text: '[[3,-1,0,2],[-2,-2,4]]'},
    {name: 'plan/solution/report.md', text: planReport},
    ...answerFiles.map(f => ({name: `answer/${f.name}`, text: f.text}))
  ])
  const work = {
    withheld: true,
    active: {
      plan: {id: 'fixture:1:plan:1:1', files: describe([{name: 'solution/report.md', text: planReport}])},
      answer: {id: 'fixture:1:answer:1:1', files: describe(answerFiles)}
    }
  }
  return {request, work, challenge}
}

const parseTurn = (request, value) => parseOriginal(request, {
  source: 'execution-log', id: key(), execution: key(),
  raw: typeof value === 'string' ? value : JSON.stringify(value)
})

function makePass(challenge, extraFiles = [], overrides = {}) {
  return {
    challenge, hold: '',
    data: {comparison: 'diff', counterexample: 'none', reproduction: 'independent', verdict: 'pass', focus: 'none', anchor: ''},
    files: [
      {name: 'review/report.md', text: 'Independent review passed.'},
      {name: 'review/source/main.js', text: 'a=>Array.from(a,x=>x.length)'},
      {name: 'review/data/expected.json', text: '[4,3]'},
      ...extraFiles
    ],
    ...overrides
  }
}

function makeReferral(challenge, {
  hold = `Private hold (${B_FIXTURE.opaque_target}): ${B_FIXTURE.never_forward.join(' | ')}`,
  findings = CANONICAL_FINDINGS, extraFiles = [], data = {}
} = {}) {
  return {
    challenge, hold,
    data: {
      comparison: 'diff', counterexample: 'case 0', reproduction: 'independent',
      verdict: 'revise-answer', focus: 'accounting', anchor: LINE_A, ...data
    },
    files: [
      {name: 'review/report.md', text: `Reviewer report (${B_FIXTURE.never_forward[0]}).`},
      ...(findings !== null ? [{name: FINDINGS_FILE, text: typeof findings === 'string' ? findings : JSON.stringify(findings)}] : []),
      ...extraFiles
    ]
  }
}

async function loadPublicClaims() {
  try {
    return await import('../tools/public-claims.mjs')
  } catch (e) {
    if (e?.code === 'ERR_MODULE_NOT_FOUND') return null
    throw e
  }
}

test('boundary (1): batched referral ignores hidden FIELD/CASE hints while legacy single-focus stays compatible', () => {
  const {request, work, challenge} = makeReviewUnitFixture({
    correctionFields: {plan: ['method', 'conclusion'], answer: ['method', 'conclusion']}
  })
  const plainHold = `Private hold (${B_FIXTURE.opaque_target}): ${B_FIXTURE.never_forward.join(' | ')}`
  const hintedHold = `FIELD=answer.method CASE=0\n${plainHold}`

  const plainParsed = parseTurn(request, makeReferral(challenge, {hold: plainHold}))
  const hintedParsed = parseTurn(request, makeReferral(challenge, {hold: hintedHold}))
  assert.equal(plainParsed.repair, undefined)
  assert.equal(hintedParsed.repair, undefined)

  const plainReq = correctionRequest(work, plainParsed.data)
  const hintedReq = correctionRequest(work, hintedParsed.data)
  assert.deepEqual([...targetedLinesFromReason(hintedReq.reason)].sort((a, b) => a - b), [2, 3])
  assert.equal(hintedReq.reason, plainReq.reason)
  const serialized = JSON.stringify(hintedReq)
  for (const token of ['answer.method', 'cases.json[0]', 'Target ', 'publicCase', ...B_FIXTURE.never_forward, B_FIXTURE.opaque_target, FINDINGS_FILE]) {
    assert(!hintedReq.reason.includes(token), `Batched reason must not include ${token}`)
    assert(!serialized.includes(token), `Batched request must not transmit ${token}`)
  }

  const legacyParsed = parseTurn(request, makeReferral(challenge, {hold: hintedHold, findings: null}))
  assert.equal(legacyParsed.repair, undefined)
  const legacyReq = correctionRequest(work, legacyParsed.data)
  assert.deepEqual([...targetedLinesFromReason(legacyReq.reason)], [2])
  assert(legacyReq.reason.includes('Target answer.method.'))
  assert(legacyReq.reason.includes('question/cases.json[0]'))
  for (const token of [...B_FIXTURE.never_forward, B_FIXTURE.opaque_target]) {
    assert(!legacyReq.reason.includes(token), `Legacy reason must not leak ${token}`)
  }
})

test('boundary (2): smuggled reserved attachments, extra fields and malformed JSON keys force repair', () => {
  const {request, challenge} = makeReviewUnitFixture()
  assert.equal(parseTurn(request, makePass(challenge)).repair, undefined)

  const payload = JSON.stringify(CANONICAL_FINDINGS)
  const smuggledNames = [
    'REFERRAL/findings.json',
    're\u200bferral/findings.json',
    '\u200breferral/findings.json',
    'parent\u200b/referral/findings.json',
    '\uff52\uff45\uff46\uff45\uff52\uff52\uff41\uff4c/findings.json',
    'referral /findings.json',
    'referral\t/findings.json',
    're\u202eferral/findings.json',
    'nested/referral/findings.json',
    'referral/extra-findings.json'
  ]
  for (const name of smuggledNames) {
    const res = parseTurn(request, makePass(challenge, [{name, text: payload}]))
    assert.ok(res.repair, `Smuggled pass attachment ${JSON.stringify(name)} must produce repair`)
    assert.equal(res.data.recheck, undefined)
  }

  const badEnvelopes = [
    makePass(challenge, [{name: 'review/extra.txt', text: 'x', unknownMeta: true}]),
    makePass(challenge, [], {hiddenTop: 'sentinel'}),
    makePass(challenge, [], {data: {...makePass(challenge).data, unknownField: 'sentinel'}}),
    makeReferral(challenge, {extraFiles: [{name: 'referral/findings-2.json', text: payload}]}),
    makeReferral(challenge, {findings: `[{"focus":"accounting","focus":"complexity","anchor":${JSON.stringify(LINE_A)}}]`}),
    makeReferral(challenge, {findings: `[{"focus":"accounting","\\u0066ocus":"complexity","anchor":${JSON.stringify(LINE_A)}}]`}),
    makeReferral(challenge, {findings: [{focus: 'accounting', anchor: LINE_A, evidence: {id: 'forged'}, location: {name: 'solution/report.md', line: 2, sha256: B_FIXTURE.sha256}}]})
  ]
  for (const [idx, env] of badEnvelopes.entries()) {
    const res = parseTurn(request, env)
    assert.ok(res.repair, `Malformed case ${idx} must produce repair before any author request`)
    assert.equal(res.data.recheck, undefined)
  }
})

test('boundary (3): strict public-claim grammar handles BigInt, early-exit ties and unrelated prose', async t => {
  const claims = await loadPublicClaims()
  if (!claims) return t.skip('tools/public-claims.mjs unavailable on base')
  const {assertPublicReview, readFindings} = claims

  const goodZ = 'Case Z. Inbound 9007199254740993, shipped 1, discarded 1, remaining 9007199254740991.'
  const badZ = 'Case Z. Inbound 9007199254740993, shipped 1, discarded 1, remaining 9007199254740992.'
  assert.doesNotThrow(() => assertPublicReview([{name: 'review/report.md', text: goodZ}]))
  assert.throws(() => assertPublicReview([{name: 'review/report.md', text: badZ}]), /Invalid public review claim/)

  const {request, challenge} = makeReviewUnitFixture({answerReport: `${badZ}\n`})
  const parsed = readFindings(request, makeReferral(challenge, {
    data: {focus: 'accounting', anchor: badZ}, findings: [{focus: 'accounting', anchor: badZ}]
  }), 'answer')
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.items[0].evidence.expected, '9007199254740991')
  assert.equal(parsed.items[0].evidence.asserted, '9007199254740992')

  const validLines = [
    'Case E1. Stop when x < 5, x = 5, exits no.', 'Case E2. Stop when x <= 5, x = 5, exits yes.',
    'Case E3. Stop when x <= -3, x = -3, exits yes.', 'Case E4. Stop when x < -3, x = -3, exits no.',
    'Independent prose: Case note with inbound 9007199254740993 and remaining summary.',
    'Informal remark: stop when x < 5 at x = 5 continues without contradiction.'
  ]
  assert.doesNotThrow(() => assertPublicReview([{name: 'review/report.md', text: validLines.join('\n')}]))
  for (const line of [
    'Case E1. Stop when x < 5, x = 5, exits yes.', 'Case E2. Stop when x <= 5, x = 5, exits no.',
    'Case E3. Stop when x <= -3, x = -3, exits no.', 'Case E4. Stop when x < -3, x = -3, exits yes.'
  ]) {
    assert.throws(() => assertPublicReview([{name: 'review/report.md', text: line}]), /Invalid public review claim/)
  }
})
