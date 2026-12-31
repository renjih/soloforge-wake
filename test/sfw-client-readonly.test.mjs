import test from 'node:test'
import assert from 'node:assert/strict'
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openResearch} from '../src/wake.mjs'
import {RunStore} from '../src/storage/run-store.mjs'
import {OWNER} from '../src/research/flow.mjs'
import {sha256} from '../src/research/files.mjs'
import {summarize} from '../src/research/metrics.mjs'
import {key} from '../src/shared/key.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {parseStudy} from '../tools/study-config.mjs'
import {main as studyMain} from '../tools/study.mjs'
import {simulated} from './repair-fixture.mjs'
import {createCliFixture, DEFAULT_MODEL} from './sfw-client-fixture.mjs'

function makeTempDir(t, prefix = 'sfw-readonly-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  return dir
}

test('read-only open summarizes expired ACTIVE protocol 2 ledger without mutating bytes or sidecars', async t => {
  const sim = simulated(t, {protocol: 2, cap: 1, cutoff: 60_000})
  const active = await sim.wake()
  assert.equal(active.mode, 'ACTIVE')
  assert.equal(active.protocol, 2)
  const stored = sim.db.audit()
  const ref = {project: stored.project, run: stored.run}
  const storedRevision = stored.revision
  const expiredAt = stored.deadline + 60_000
  sim.db.close()

  const copyDir = makeTempDir(t, 'sfw-ro-expired-')
  const dbPath = join(copyDir, 'expired-active.wake.sqlite')
  copyFileSync(join(sim.folder, 'case.wake.sqlite'), dbPath)

  const beforeSha = sha256(readFileSync(dbPath))
  const beforeEntries = readdirSync(copyDir).sort()

  const ro = openResearch(dbPath, ref, {policy: reproducible, readOnly: true, now: () => expiredAt})
  try {
    const st = ro.status()
    assert.equal(st.mode, 'EXPIRED')
    assert.equal(st.phase, 'CLOSED')
    assert.equal(st.due, null)
    assert.equal(st.revision, storedRevision)

    const {evidence, summary} = ro.audit({withSummary: true})
    assert.equal(evidence.mode, 'ACTIVE')
    assert.equal(evidence.protocol, 2)
    assert.equal(evidence.revision, storedRevision)
    assert.equal(summary.mode, 'ACTIVE')
    const {observedAt, ...reported} = summary
    assert.equal(observedAt, expiredAt)
    assert.deepEqual(reported, summarize(evidence, reproducible, observedAt))

    const rawAudit = ro.audit()
    assert.equal(rawAudit.mode, 'ACTIVE')
    assert.equal(rawAudit.revision, storedRevision)
  } finally {
    ro.close()
  }

  assert.equal(sha256(readFileSync(dbPath)), beforeSha)
  assert.deepEqual(readdirSync(copyDir).sort(), beforeEntries)
})

test('ordinary read-write status durably persists expiry across wall-clock rollback', async t => {
  const sim = simulated(t, {protocol: 2, cap: 1, cutoff: 60_000})
  const active = await sim.wake()
  assert.equal(active.mode, 'ACTIVE')
  const stored = sim.db.audit()
  const ref = {project: stored.project, run: stored.run}
  const createdAt = stored.created
  const storedRevision = stored.revision
  const expiredAt = stored.deadline + 60_000
  sim.db.close()

  const copyDir = makeTempDir(t, 'sfw-rw-expired-')
  const dbPath = join(copyDir, 'rw-expired.wake.sqlite')
  copyFileSync(join(sim.folder, 'case.wake.sqlite'), dbPath)
  const beforeSha = sha256(readFileSync(dbPath))

  const rw = openResearch(dbPath, ref, {policy: reproducible, now: () => expiredAt})
  try {
    const st = rw.status()
    assert.equal(st.mode, 'EXPIRED')
    assert.ok(st.revision > storedRevision)
  } finally {
    rw.close()
  }

  assert.notEqual(sha256(readFileSync(dbPath)), beforeSha)

  const ro = openResearch(dbPath, ref, {policy: reproducible, readOnly: true, now: () => createdAt + 1000})
  try {
    assert.equal(ro.status().mode, 'EXPIRED')
    assert.equal(ro.audit().mode, 'EXPIRED')
  } finally {
    ro.close()
  }
})

test('read-only open fails on missing file without creating DB or sidecars', t => {
  const dir = makeTempDir(t, 'sfw-ro-missing-')
  const missingPath = join(dir, 'absent.wake.sqlite')
  const ref = {project: 'MissingFixture', run: 'A1B2C3D4E5F60718293A'}

  assert.throws(() => new RunStore(missingPath, OWNER, {artifacts: true, readOnly: true}))
  assert.throws(() => openResearch(missingPath, ref, {policy: reproducible, readOnly: true}))
  assert.equal(existsSync(missingPath), false)
  assert.deepEqual(readdirSync(dir), [])
})

test('read-only RunStore runs no DDL on older schema file and rejects mutations before callbacks', t => {
  const dir = makeTempDir(t, 'sfw-ro-older-')
  const oldPath = join(dir, 'legacy.wake.sqlite')
  const ref = {project: 'LegacyProj', run: 'RUN00000000000000001'}
  const record = {owner: OWNER, project: ref.project, run: ref.run, note: 'older-schema'}

  const seed = new DatabaseSync(oldPath)
  try {
    seed.exec('CREATE TABLE runs(id TEXT PRIMARY KEY, entry TEXT NOT NULL)')
    seed.prepare('INSERT INTO runs VALUES(?,?)').run(ref.run, JSON.stringify(record))
  } finally {
    seed.close()
  }

  const beforeSha = sha256(readFileSync(oldPath))
  const beforeEntries = readdirSync(dir).sort()

  const store = new RunStore(oldPath, OWNER, {artifacts: false, readOnly: true})
  try {
    assert.deepEqual(store.get(ref), record)
    assert.deepEqual(store.list(ref.project), [record])

    let prepareCalled = false
    assert.throws(() => store.create(record, () => { prepareCalled = true }), /Read-only/)
    assert.equal(prepareCalled, false)

    let changeCalled = false
    assert.throws(() => store.update(ref, () => { changeCalled = true }), /Read-only/)
    assert.equal(changeCalled, false)

    assert.throws(() => store.saveBytes(ref.run, '0'.repeat(64), Buffer.from('nope')), /Read-only/)
  } finally {
    store.close()
  }

  assert.throws(() => new RunStore(oldPath, OWNER, {artifacts: true, readOnly: true}))

  const inspect = new DatabaseSync(oldPath, {readOnly: true})
  try {
    const tables = inspect.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name)
    assert.deepEqual(tables, ['runs'])
  } finally {
    inspect.close()
  }

  assert.equal(sha256(readFileSync(oldPath)), beforeSha)
  assert.deepEqual(readdirSync(dir).sort(), beforeEntries)
})

test('read-only openResearch blocks work and mutation methods before policy callbacks', async t => {
  const sim = simulated(t, {protocol: 2, cap: 1, cutoff: 60_000})
  await sim.wake()
  const stored = sim.db.audit()
  const ref = {project: stored.project, run: stored.run}
  sim.db.close()

  const copyDir = makeTempDir(t, 'sfw-ro-guards-')
  const dbPath = join(copyDir, 'guards.wake.sqlite')
  copyFileSync(join(sim.folder, 'case.wake.sqlite'), dbPath)
  const beforeSha = sha256(readFileSync(dbPath))

  let certifyCalled = false
  const spyPolicy = {
    ...reproducible,
    certify(...args) {
      certifyCalled = true
      return reproducible.certify(...args)
    }
  }

  const ro = openResearch(dbPath, ref, {policy: spyPolicy, readOnly: true})
  try {
    assert.throws(() => ro.start({}), /Read-only/)
    assert.throws(() => ro.offer(), /Read-only/)
    assert.throws(() => ro.pending(), /Read-only/)
    assert.throws(() => ro.sourceFor({}), /Read-only/)
    assert.throws(() => ro.claimed({}), /Read-only/)
    assert.throws(() => ro.stage({}), /Read-only/)
    assert.throws(() => ro.take({}, 'worker'), /Read-only/)
    assert.throws(() => ro.control('stop'), /Read-only/)
    assert.throws(() => ro.control('pause'), /Read-only/)
    assert.throws(() => ro.process(), /Read-only/)
    assert.throws(() => ro.reconcile({}, {kind: 'uncertain', id: 'id1'}), /Read-only/)
    assert.throws(() => ro.beginWatch({}), /Read-only/)
    assert.throws(() => ro.observeWatch({}), /Read-only/)
    assert.throws(() => ro.fileChanged({}, null), /Read-only/)
    assert.throws(() => ro.captureFile({}, {}), /Read-only/)
    assert.throws(() => ro.receive({}, {
      id: 'r1', execution: 'e1', source: 'direct', job: stored.current.id,
      input: stored.current.digest, challenge: stored.current.header.challenge,
      final: true, data: {}, files: []
    }), /Read-only/)
    assert.equal(certifyCalled, false)
  } finally {
    ro.close()
  }

  assert.equal(sha256(readFileSync(dbPath)), beforeSha)
})

test('parseStudy savedPins and CLI audit stay read-only while CLI status persists expiry', async t => {
  const dir = makeTempDir(t, 'sfw-ro-study-')
  const cli = createCliFixture('codex')
  t.after(() => cli.cleanup())
  const configFile = join(dir, 'study.json')
  const config = {
    project: 'ReadonlyStudy',
    run: key(),
    cap: 1,
    durationMinutes: 1,
    funding: 'included-quota-only',
    brief: {
      objective: 'Verify read-only study audit path',
      baseline: 'Synthetic fixture only',
      acceptance: 'Audit leaves expired active ledger unchanged'
    },
    clients: [
      {client: 'codex', model: DEFAULT_MODEL},
      {client: 'gemini-email', account: 'fixture.user@gmail.com', mailLink: 'link_fixture', channelEnabled: true}
    ]
  }
  writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n')

  const study = parseStudy(configFile)
  assert.deepEqual(study.savedPins(), {exists: false, pins: null})
  assert.equal(existsSync(study.root), false)

  const fakePin = cli.makePin({
    mode: 'explicit',
    requestedModel: DEFAULT_MODEL,
    catalogDefault: DEFAULT_MODEL,
    effectiveModel: DEFAULT_MODEL
  })
  const past = Date.now() - 120_000
  const initSettings = study.initial(past, {codex: fakePin})
  mkdirSync(study.root, {recursive: true, mode: 0o700})
  const dbPath = join(study.root, 'study.wake.sqlite')
  const initDb = openResearch(dbPath, study.ref, {policy: reproducible, now: () => past})
  try {
    const started = initDb.start(initSettings)
    assert.equal(started.mode, 'ACTIVE')
  } finally {
    initDb.close()
  }

  const beforeSha = sha256(readFileSync(dbPath))
  const beforeEntries = readdirSync(study.root).sort()

  const pins = study.savedPins()
  assert.equal(pins.exists, true)
  assert.deepEqual(pins.pins, {codex: fakePin})
  assert.equal(sha256(readFileSync(dbPath)), beforeSha)

  const ro = study.open({readOnly: true})
  try {
    assert.equal(ro.status().mode, 'EXPIRED')
    assert.equal(ro.audit().mode, 'ACTIVE')
    assert.throws(() => ro.offer(), /Read-only/)
  } finally {
    ro.close()
  }
  assert.equal(sha256(readFileSync(dbPath)), beforeSha)

  const auditRes = await studyMain(['audit', configFile], {
    inspect: async () => { throw Error('Audit must not inspect or launch clients') }
  })
  assert.equal(auditRes.verified, 'stored bytes and manifests')
  assert.equal(auditRes.environment, 'member')
  assert.equal(sha256(readFileSync(dbPath)), beforeSha)
  assert.deepEqual(readdirSync(study.root).sort(), beforeEntries)

  const statusRes = await studyMain(['status', configFile], {
    inspect: async () => { throw Error('Status must not inspect or launch clients') }
  })
  assert.equal(statusRes.mode, 'EXPIRED')
  assert.notEqual(sha256(readFileSync(dbPath)), beforeSha)

  const afterRo = study.open({readOnly: true})
  try {
    assert.equal(afterRo.audit().mode, 'EXPIRED')
  } finally {
    afterRo.close()
  }
})
