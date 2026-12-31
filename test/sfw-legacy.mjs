import assert from 'node:assert/strict'
import {constants, copyFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {openResearch} from '../src/wake.mjs'
import {sha256} from '../src/research/files.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {simulated} from './repair-fixture.mjs'

async function make(target) {
  const out = resolve(target)
  mkdirSync(out, {mode: 0o700})
  const cleanups = []
  try {
    const sim = simulated({after(fn) { cleanups.push(fn) }}, {protocol: 2, cap: 1})
    const done = await sim.finish()
    assert.equal(done.mode, 'COMPLETE')
    const state = sim.db.audit()
    assert.equal(state.protocol, 2)
    assert.equal(state.work.accepted.length, 1)
    assert.notEqual(state.environment, 'member')
    const exported = join(out, 'export')
    const exp = exportStudy(sim.db, exported)
    const ref = {run: state.run, project: state.project}
    sim.db.close()
    const dbPath = join(out, 'sample.wake.sqlite')
    const refPath = join(out, 'ref.json')
    copyFileSync(join(sim.folder, 'case.wake.sqlite'), dbPath, constants.COPYFILE_EXCL)
    writeFileSync(refPath, JSON.stringify(ref, null, 2) + '\n', {flag: 'wx', mode: 0o600})
    return {mode: 'make', dir: out, studyMode: done.mode, protocol: state.protocol,
      accepted: state.work.accepted.length, export: exp, dbSha256: sha256(readFileSync(dbPath)), ref}
  } finally {
    while (cleanups.length) cleanups.pop()()
  }
}

function check(target) {
  const dir = resolve(target)
  const dbPath = join(dir, 'sample.wake.sqlite')
  const refPath = join(dir, 'ref.json')
  const dbBefore = sha256(readFileSync(dbPath))
  const refBytes = readFileSync(refPath)
  const refBefore = sha256(refBytes)
  const ref = JSON.parse(refBytes.toString('utf8'))
  const verified = verifyExport(join(dir, 'export'))
  assert.equal(verified.mode, 'COMPLETE')
  assert.equal(verified.replayedAcceptances, 1)
  assert.equal(verified.reproducedPrograms, 4)
  assert.notEqual(verified.environment, 'member')
  const db = openResearch(dbPath, ref, {policy: reproducible, readOnly: true})
  let evidence
  try { evidence = db.audit() } finally { db.close() }
  assert.equal(evidence.mode, 'COMPLETE')
  assert.equal(evidence.protocol, 2)
  assert.equal(evidence.project, ref.project)
  assert.equal(evidence.run, ref.run)
  assert.equal(evidence.work.accepted.length, 1)
  assert.notEqual(evidence.environment, 'member')
  const dbAfter = sha256(readFileSync(dbPath))
  const refAfter = sha256(readFileSync(refPath))
  assert.equal(dbAfter, dbBefore, 'SQLite DB bytes altered')
  assert.equal(refAfter, refBefore, 'Ref file bytes altered')
  return {mode: 'check', dir, verified,
    audit: {mode: evidence.mode, protocol: evidence.protocol, environment: evidence.environment,
      accepted: evidence.work.accepted.length, jobs: evidence.jobs.length},
    dbSha256: dbAfter, refSha256: refAfter, unchanged: true}
}

if (import.meta.main) {
  const [cmd, target] = process.argv.slice(2)
  if (!target || (cmd !== 'make' && cmd !== 'check')) {
    console.error('Usage: node test/sfw-legacy.mjs <make|check> <directory>')
    process.exit(2)
  }
  console.log(JSON.stringify(cmd === 'make' ? await make(target) : check(target), null, 2))
}
