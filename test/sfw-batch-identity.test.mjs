import test from 'node:test'
import assert from 'node:assert/strict'

let evaluation
try {
  ({evaluation} = await import('../src/research/findings.mjs'))
} catch (err) {
  if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err
}

const hex = ch => ch.repeat(64)
const item = (ch, focus = 'accounting', name = 'solution/report.md', line = 3, sha = hex('1')) => ({
  focus,
  location: {name, sha256: sha, line},
  evidence: {id: hex(ch)}
})
const status = (it, state, overrides = {}) => ({
  focus: overrides.focus ?? it.focus,
  state,
  location: {...it.location, ...(overrides.location ?? {})},
  evidence: {...it.evidence, ...(overrides.evidence ?? {})}
})
const job = (overrides = {}) => ({
  id: 'run:1:answer:1:2',
  round: 1,
  stage: 'answer',
  result: {
    dataSha: hex('d'),
    files: [{name: 'solution/report.md', sha256: hex('2'), size: 120}],
    ...(overrides.result ?? {})
  },
  ...overrides,
  ...(overrides.result ? {result: {dataSha: hex('d'), files: [{name: 'solution/report.md', sha256: hex('2'), size: 120}], ...overrides.result}} : {})
})
const reader = (payload = {}) => sha => {
  if (sha === hex('d')) return Buffer.from(JSON.stringify(payload), 'utf8')
  throw new Error('unexpected sha')
}

test('evaluation handles valid closed, open, and new statuses in first-seen order using last batch', {skip: !evaluation}, () => {
  const a = item('a', 'accounting')
  const b = item('b', 'complexity')
  const c = item('c', 'ties')
  const d = item('d', 'accounting')
  const log = [
    {event: 'AUTO_RECHECK', round: 1, slot: 'plan', job: 'run:1:review:1:0', target: 'run:1:plan:1:1', items: [item('9', 'proof')]},
    {event: 'AUTO_RECHECK', round: 1, slot: 'answer', job: 'run:1:review:1:1', target: 'run:1:answer:1:1', items: [a]},
    {event: 'FINDINGS_CHECKED', round: 1, slot: 'answer', statuses: [status(a, 'open'), status(b, 'new')]},
    {event: 'AUTO_RECHECK', round: 1, slot: 'answer', job: 'run:1:review:1:2', target: 'run:1:answer:1:2', items: [b, c]},
    {event: 'AUTO_RECHECK', round: 1, slot: 'answer', job: 'run:1:review:1:3', target: 'run:1:answer:1:3'}
  ]
  let seenItems
  const policy = {
    assessFindings(items) {
      seenItems = items
      return [status(a, 'closed'), status(b, 'open'), status(c, 'closed'), status(d, 'new')]
    }
  }
  const res = evaluation(log, job(), policy, reader({}))
  assert.deepEqual(seenItems.map(x => x.evidence.id), [hex('a'), hex('b'), hex('c')])
  assert.equal(res.round, 1)
  assert.equal(res.slot, 'answer')
  assert.equal(res.target, 'run:1:answer:1:2')
  assert.equal(res.referral, 'run:1:review:1:2')
  assert.deepEqual(res.statuses.map(x => [x.evidence.id, x.state]), [
    [hex('a'), 'closed'],
    [hex('b'), 'open'],
    [hex('c'), 'closed'],
    [hex('d'), 'new']
  ])
  assert.equal(evaluation(log, job(), policy, reader({hold: 'waiting'})), null)
  assert.equal(evaluation(log, job({result: {repair: 'fix'}}), policy, reader({})), null)
})

test('old non-batch job never calls the reader', {skip: !evaluation}, () => {
  const failRead = () => { throw new Error('reader must not be called') }
  const policy = {assessFindings() { throw new Error('hook must not be called') }}
  const logs = [
    [],
    [{event: 'AUTO_RECHECK', round: 1, slot: 'answer', job: 'run:1:review:1:1', target: 'run:1:answer:1:1'}],
    [{event: 'AUTO_RECHECK', round: 2, slot: 'answer', job: 'run:2:review:1:1', target: 'run:2:answer:1:1', items: [item('a')]}],
    [{event: 'AUTO_RECHECK', round: 1, slot: 'plan', job: 'run:1:review:1:1', target: 'run:1:plan:1:1', items: [item('a')]}]
  ]
  for (const log of logs) {
    assert.equal(evaluation(log, job(), policy, failRead), null)
  }
})

test('missing, mismatched, duplicate, out-of-order statuses and swapped targets throw', {skip: !evaluation}, () => {
  const a = item('a', 'accounting')
  const b = item('b', 'complexity')
  const c = item('c', 'ties')
  const log = [{event: 'AUTO_RECHECK', round: 1, slot: 'answer', job: 'run:1:review:1:1', target: 'run:1:answer:1:1', items: [a, b]}]
  const run = statuses => evaluation(log, job(), {assessFindings: () => statuses}, reader({}), {})

  assert.throws(() => run([]))
  assert.throws(() => run([status(a, 'closed')]))
  assert.throws(() => run([status(b, 'closed'), status(a, 'closed')]))
  assert.throws(() => run([status(a, 'closed', {focus: 'ties'}), status(b, 'closed')]))
  assert.throws(() => run([status(a, 'closed', {evidence: {id: hex('f')}}), status(b, 'closed')]))
  assert.throws(() => run([status(a, 'new'), status(b, 'closed')]))
  assert.throws(() => run([status(a, 'closed'), status(b, 'closed'), status(c, 'open')]))
  assert.throws(() => run([status(a, 'closed'), status(b, 'closed'), status(a, 'new')]))
  assert.throws(() => run([status(a, 'closed'), status(b, 'closed'), status(c, 'new'), status(c, 'new')]))
  assert.throws(() => run([status(a, 'closed', {location: {name: 'review/report.md'}}), status(b, 'closed')]))
  assert.throws(() => run([status(a, 'closed', {location: {line: 0}}), status(b, 'closed')]))
  assert.throws(() => run([status(a, 'closed', {evidence: {id: 'A'.repeat(64)}}), status(b, 'closed')]))
  assert.throws(() => run([{focus: 'accounting', state: 'closed', id: hex('a'), location: a.location}, status(b, 'closed')]))
})

test('absent/read-error proof, incomplete proof, malformed obligations, and missing hook throw', {skip: !evaluation}, () => {
  const a = item('a', 'accounting')
  const log = [{event: 'AUTO_RECHECK', round: 1, slot: 'answer', job: 'run:1:review:1:1', target: 'run:1:answer:1:1', items: [a]}]
  const policy = {assessFindings: () => [status(a, 'closed')]}

  assert.throws(() => evaluation(log, job(), {}, reader({}), {}))
  assert.throws(() => evaluation(log, job(), null, reader({}), {}))
  assert.throws(() => evaluation(log, job(), policy, undefined))
  assert.throws(() => evaluation(log, job(), policy, undefined, {}))
  assert.throws(() => evaluation(log, job(), policy, () => { throw new Error('io') }))
  assert.throws(() => evaluation(log, job(), policy, () => 'not-bytes'))
  assert.throws(() => evaluation(log, job(), policy, () => Buffer.from('{bad', 'utf8')))
  assert.throws(() => evaluation(log, job({result: {dataSha: 'bad'}}), policy, reader({})))
  assert.throws(() => evaluation(log, job({result: {files: null}}), policy, reader({}), {}))
  assert.throws(() => evaluation(log, job({result: {files: [{name: 'solution/report.md', sha256: 'bad'}]}}), policy, reader({}), {}))
  assert.throws(() => evaluation(log, job({result: {files: [{name: 'solution/report.md', sha256: hex('2'), size: -1}]}}), policy, reader({}), {}))

  const badLog = [{
    event: 'AUTO_RECHECK', round: 1, slot: 'answer', job: 'run:1:review:1:1', target: 'run:1:answer:1:1',
    items: [{focus: 'accounting', id: hex('a'), location: a.location}]
  }]
  assert.throws(() => evaluation(badLog, job(), policy, reader({}), {}))
})
