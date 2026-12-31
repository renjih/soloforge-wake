// P0 offline tests for realistic A2 model-unavailable handling at pending host
// review, model-conflict rejection, negative classifications, and recovery budgets.
import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import * as wake from '../src/wake.mjs'
import * as driverMod from '../src/research/driver.mjs'
import * as filesMod from '../src/research/files.mjs'
import * as stateMod from '../src/runs/state.mjs'
import * as settlement from '../src/research/settlement.mjs'
import * as membership from '../tools/membership.mjs'
import * as memberPortMod from '../tools/member-port.mjs'
import * as geminiEmail from '../tools/gemini-email.mjs'
import * as researchFiles from '../tools/research-files.mjs'
import * as reproduction from '../tools/reproduction.mjs'
import * as exportStudyMod from '../tools/export-study.mjs'
import * as verifyExportMod from '../tools/verify-export.mjs'
import * as repairFixture from './repair-fixture.mjs'
import * as researchFixture from './research-fixture.mjs'
import * as sfwFixture from './sfw-client-fixture.mjs'

const fakeCodexScript = fileURLToPath(new URL('./sfw-fake-codex.mjs', import.meta.url))
const PEER_ACCOUNT = 'peer-owner@example.invalid'

function buildCodexSuccessStream({threadId, answer, models = []} = {}) {
  const lines = [
    JSON.stringify({type: 'thread.started', thread_id: threadId}),
    JSON.stringify({type: 'turn.started'}),
    JSON.stringify({
      type: 'item.completed',
      item: {type: 'agent_message', phase: 'final_answer', text: JSON.stringify(answer)}
    }),
    ...models.filter(Boolean).map(model =>
      JSON.stringify({type: 'response.completed', response: {model}})),
    JSON.stringify({type: 'turn.completed'})
  ]
  return lines.join('\n') + '\n'
}

function createExplicitPin(t, model = sfwFixture.DEFAULT_MODEL) {
  const cli = sfwFixture.createCliFixture('codex')
  t.after(() => cli.cleanup())
  const pin = cli.makePin({
    mode: 'explicit',
    requestedModel: model,
    effectiveModel: model
  })
  return {cli, pin}
}

function writeTurnResult(turnsRoot, offer, streamText, {code = 0, at = Date.now()} = {}) {
  const dir = join(turnsRoot, offer)
  mkdirSync(dir, {recursive: true, mode: 0o700})
  writeFileSync(join(dir, 'stream.ndjson'), streamText, {mode: 0o600})
  writeFileSync(join(dir, 'closed'), JSON.stringify({code, at}), {mode: 0o600})
}

function createOfflineEmailPort({db, docs, requests, sends, peerPayloads, now}) {
  const spec = {client: 'gemini-email', account: PEER_ACCOUNT, handoff: 'research-files'}
  const api = {
    async call(tool, args) {
      const f = [...docs.values()].find(file =>
        args.special_filter_query_str?.includes("'" + file.name + "'") ||
        args.fileId === file.id || args.document_id === file.id ||
        args.url?.includes('/' + file.id + '/'))
      if (tool === 'google_drive.search') return {results: f ? [{title: f.name, id: f.id}] : []}
      if (tool === 'google_drive.get_file_metadata' && f && args.fileId === f.id) {
        return {
          title: f.name, id: f.id, shared: false,
          permissions: [{type: 'user', role: 'owner', emailAddress: PEER_ACCOUNT}],
          mime_type: 'application/vnd.google-apps.document',
          created_time: f.created, modified_time: f.created
        }
      }
      if (tool === 'google_drive.get_document' && f) return {documentId: f.id, revisionId: f.version}
      if (tool === 'google_drive.fetch' && f) return {b64_string: f.bytes.toString('base64')}
      throw new Error('Unexpected Drive operation: ' + tool)
    }
  }
  const g = geminiEmail.workspaceMail(spec, api)
  const offline = {
    fixture: true,
    verify() {},
    close() {},
    original: g.original,
    input(ticket, req) {
      const id = stateMod.key()
      requests.set(ticket.offer, req)
      peerPayloads.push({
        stage: req.header.stage,
        request: req,
        inputText: geminiEmail.inputText(ticket, req, spec.handoff),
        mailBody: geminiEmail.mailBody(ticket, id, req.header.stage, spec.handoff)
      })
      return id
    },
    submit(ticket) {
      const req = requests.get(ticket.offer)
      const answer = repairFixture.answerFor(req)
      const raw = repairFixture.sections(ticket, answer)
      const bytes = Buffer.from(raw, 'utf8')
      const name = researchFiles.researchNames(ticket)[0]
      assert.ok(!docs.has(ticket.offer), 'Duplicate peer submission for offer')
      docs.set(ticket.offer, {
        id: stateMod.key(),
        name,
        bytes,
        created: new Date(now()).toISOString(),
        version: stateMod.key()
      })
      sends.push(req.header.id)
      return stateMod.key()
    },
    sent() {
      throw new Error('Pending peer offer must not be resubmitted')
    }
  }
  return geminiEmail.emailPort({db, spec, now}, offline)
}

function createReviewHarness(t, {pin, model = sfwFixture.DEFAULT_MODEL}) {
  const root = mkdtempSync(join(tmpdir(), 'sfw-review-'))
  const dbPath = join(root, 'case.wake.sqlite')
  const turnsRoot = join(root, 'turns')
  const ledgerFile = join(root, 'invocations.ndjson')
  const ref = {project: 'SfwReviewA2', run: stateMod.key()}
  let at = 1_700_000_000_000
  const cutoff = at + 3_600_000
  const deadline = cutoff + 10_000
  const now = () => at
  const advance = ms => { at += ms }

  const docs = new Map()
  const requests = new Map()
  const sends = []
  const peerPayloads = []
  const errors = []
  let db = wake.openResearch(dbPath, ref, {policy: reproduction.reproducible, now})
  db.start(researchFixture.settings(at, {
    protocol: 2,
    autoRepair: true,
    cap: 1,
    cutoff,
    deadline,
    routes: {host: ['codex'], peer: ['gemini-email']},
    pickupMs: 250,
    recoveryMs: 500,
    clientPins: {codex: pin}
  }))

  let reader = createOfflineEmailPort({db, docs, requests, sends, peerPayloads, now})
  const activePorts = new Set()
  const spec = {client: 'codex', model, pin}
  let seq = 0

  t.after(() => {
    for (const p of activePorts) p.stop()
    if (db && !db.closed) db.close()
    rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 50})
  })

  function makeMemberHost({command}) {
    const waiters = new Set()
    const pulse = () => { for (const fn of waiters) fn() }
    let commandCalls = 0
    const port = memberPortMod.memberPort({
      db,
      root: turnsRoot,
      spec,
      confirm: ticket => reader.confirm(ticket),
      now,
      onChange: (_ticket, source) => {
        if (source === 'closed' || source === 'absent' || source === 'output') pulse()
      }
    }, {
      fixture: true,
      inspect: async () => ({eligible: true, pin}),
      command: (s, schemaFile, stdin) => {
        commandCalls++
        return command(s, schemaFile, stdin)
      }
    })
    activePorts.add(port)
    const driver = driverMod.researchDriver(db, {codex: port, 'gemini-email': reader}, {
      now,
      onError: e => errors.push(e.message)
    })
    async function waitForClose(offer) {
      const doneFile = join(turnsRoot, offer, 'closed')
      const absentFile = join(turnsRoot, offer, 'not-started')
      const limit = Date.now() + 10_000
      while (!existsSync(doneFile) && !existsSync(absentFile)) {
        if (Date.now() >= limit) throw new Error('Timed out waiting for synthetic child close')
        await new Promise(resolve => {
          const timer = setTimeout(() => { waiters.delete(done); resolve() }, 25)
          const done = () => { clearTimeout(timer); waiters.delete(done); resolve() }
          waiters.add(done)
        })
      }
    }
    async function settle() {
      let status = await driver.wake()
      for (let guard = 0; guard < 8 && status.mode === 'ACTIVE'; guard++) {
        const pending = db.pending()
        if (!pending?.claimed) break
        await waitForClose(pending.ticket.offer)
        status = await driver.wake()
      }
      return status
    }
    return {port, driver, settle, get commandCalls() { return commandCalls }}
  }

  // Advance offline protocol:2 study until actual answer is captured and next
  // host 'review' is presented (PENDING) but not yet taken.
  async function advanceToPendingReview() {
    const readerPort = memberPortMod.memberPort({
      db, root: turnsRoot, spec, now, onChange() {}
    }, {
      fixture: true,
      inspect: () => ({eligible: true, pin}),
      command: () => { throw new Error('Setup host writes local streams directly') }
    })
    activePorts.add(readerPort)
    const setupHost = {
      async notify(ticket) {
        const proof = await reader.confirm(ticket)
        if (proof === false) return
        const worker = 'pid-' + process.pid + '-' + stateMod.key()
        const claim = db.take(ticket, worker, proof)
        if (!claim) return
        const threadId = 'thr-setup-' + (++seq)
        const answer = repairFixture.answerFor(claim.request)
        const stream = buildCodexSuccessStream({threadId, answer, models: [model]})
        writeTurnResult(turnsRoot, ticket.offer, stream, {code: 0, at: now()})
        return {type: 'delivered', id: ticket.offer, triggerAt: now()}
      },
      read(p) {
        return readerPort.read(p)
      }
    }
    const driver = driverMod.researchDriver(db, {codex: setupHost, 'gemini-email': reader}, {
      now,
      onError: e => { throw e }
    })
    for (let n = 0; n < 80; n++) {
      const s = await driver.wake()
      if (s.stage === 'answer' && db.pending()?.staged?.preview) break
      assert.equal(s.mode, 'ACTIVE', 'Unexpected stop during setup: ' + s.mode + ' ' + s.hold)
      advance(Math.max(1, s.due - at))
    }
    assert.equal(db.status().stage, 'answer')
    assert.ok(db.pending()?.staged?.preview, 'Expected provisional answer preview')

    // Complete the protocol:2 quiet window and capture/process the formal answer
    // without offering or taking the next host review stage.
    advance(settlement.quietMs(false))
    const pendingAnswer = db.pending()
    const obs = await reader.read(pendingAnswer)
    assert.ok(obs?.receipt && obs?.provenWorker, 'Expected captured formal answer receipt')
    const claim = db.take(pendingAnswer.ticket, obs.provenWorker)
    assert.ok(claim, 'Expected exclusive capture claim for answer')
    assert.equal(db.receive(claim.ticket, obs.receipt), 'RECEIVED')
    assert.equal(db.process(), true)
    readerPort.stop()
    activePorts.delete(readerPort)

    const st = db.status()
    assert.equal(st.mode, 'ACTIVE')
    assert.equal(st.stage, 'review')
    assert.equal(st.phase, 'PENDING')
    assert.equal(st.attempts, 0)
    assert.equal(st.blocker, undefined)
    return st
  }

  function reopen() {
    for (const p of activePorts) p.stop()
    activePorts.clear()
    db.close()
    db = wake.openResearch(dbPath, ref, {policy: reproduction.reproducible, now})
    reader = createOfflineEmailPort({db, docs, requests, sends, peerPayloads, now})
    return db
  }

  return {
    root, dbPath, turnsRoot, ledgerFile, ref, cutoff, deadline, now, advance,
    docs, sends, peerPayloads, errors,
    get db() { return db },
    makeMemberHost, advanceToPendingReview, reopen
  }
}

function createSingleTurnHarness(t, {pin, model = sfwFixture.DEFAULT_MODEL, autoRepair = true}) {
  const root = mkdtempSync(join(tmpdir(), 'sfw-turn-'))
  const dbPath = join(root, 'turn.wake.sqlite')
  const turnsRoot = join(root, 'turns')
  const ref = {project: 'SfwTurnCase', run: stateMod.key()}
  let at = 1_700_000_000_000
  const now = () => at
  const advance = ms => { at += ms }
  const db = wake.openResearch(dbPath, ref, {policy: reproduction.reproducible, now})
  db.start(researchFixture.settings(at, {
    autoRepair,
    cap: 1,
    routes: {host: ['codex'], peer: ['peer-mock']},
    pickupMs: 250,
    recoveryMs: 500,
    clientPins: {codex: pin}
  }))
  const spec = {client: 'codex', model, pin}
  const hostPort = memberPortMod.memberPort({
    db, root: turnsRoot, spec, now, onChange() {}
  }, {
    fixture: true,
    inspect: () => ({eligible: true, pin}),
    command: () => { throw new Error('Direct stream harness must not spawn') }
  })
  const peerPort = {notify() { return null }, read() { return null }}
  const driver = driverMod.researchDriver(db, {codex: hostPort, 'peer-mock': peerPort}, {
    now,
    onError: e => { throw e }
  })
  t.after(() => {
    hostPort.stop()
    if (!db.closed) db.close()
    rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 50})
  })
  function deliverStream(makeStream, {code = 0} = {}) {
    const ticket = db.offer()
    assert.ok(ticket, 'Expected active host offer')
    const claim = db.take(ticket, 'pid-' + process.pid + '-' + stateMod.key())
    assert.ok(claim, 'Expected host claim')
    const streamText = makeStream(claim.request)
    writeTurnResult(turnsRoot, ticket.offer, streamText, {code, at: now()})
    return {ticket, claim, streamText}
  }
  return {db, driver, now, advance, deliverStream}
}

function snapshotAnswerEvidence(db) {
  const audit = db.audit()
  const answerJob = audit.jobs.find(j => j.stage === 'answer')
  assert.ok(answerJob?.result?.original, 'Expected formal answer job with original bytes')
  const originalBytes = db.bytes(answerJob.result.original.sha256)
  assert.equal(filesMod.sha256(originalBytes), answerJob.result.original.sha256)
  const files = Object.fromEntries(answerJob.result.files.map(f => {
    const bytes = db.bytes(f.sha256)
    assert.equal(filesMod.sha256(bytes), f.sha256)
    return [f.name, {sha256: f.sha256, size: f.size, text: bytes.toString('utf8')}]
  }))
  assert.ok(files['solution/source/main.js']?.text.includes('=>'), 'Expected actual solution program')
  assert.ok(files['solution/report.md']?.text.includes('report.md'), 'Expected actual solution report')
  assert.ok(files['solution/data/expected.json']?.text.length > 0, 'Expected actual expected.json')
  assert.ok(files['solution/log/wake-verification.json']?.text.includes('QuickJS WASM'), 'Expected verification log')
  return {
    id: answerJob.id,
    header: structuredClone(answerJob.header),
    digest: answerJob.digest,
    resultDigest: answerJob.result.digest,
    originalSha: answerJob.result.original.sha256,
    originalBytes: Buffer.from(originalBytes),
    files
  }
}

function assertAnswerUnchanged(db, expected) {
  const current = snapshotAnswerEvidence(db)
  assert.equal(current.id, expected.id)
  assert.deepEqual(current.header, expected.header)
  assert.equal(current.digest, expected.digest)
  assert.equal(current.resultDigest, expected.resultDigest)
  assert.equal(current.originalSha, expected.originalSha)
  assert.ok(current.originalBytes.equals(expected.originalBytes))
  assert.deepEqual(current.files, expected.files)
}

for (const scenario of ['direct-model-unavailable', 'wrapped-model-unavailable']) {
  test(`A2 at pending review preserves formal answer and blocks recovery (${scenario})`, async t => {
    const {cli, pin} = createExplicitPin(t)
    const h = createReviewHarness(t, {pin, model: sfwFixture.DEFAULT_MODEL})
    await h.advanceToPendingReview()

    // Positive structural model evidence on completed host receipts.
    const preAudit = h.db.audit()
    const hostCheckJob = preAudit.jobs.find(j => j.stage === 'hostCheck')
    const planJob = preAudit.jobs.find(j => j.stage === 'plan')
    assert.equal(hostCheckJob.result.modelEvidence.serviceModel, sfwFixture.DEFAULT_MODEL)
    assert.equal(hostCheckJob.result.modelEvidence.started, true)
    assert.equal(planJob.result.modelEvidence.serviceModel, sfwFixture.DEFAULT_MODEL)
    assert.equal(planJob.result.modelEvidence.attempt, 1)

    // Outgoing peer requests must not leak host pin paths, account, model, or modelEvidence.
    assert.equal(h.peerPayloads.length, 2)
    const serializedPeer = JSON.stringify(h.peerPayloads)
    for (const secret of [
      cli.root, cli.desktopPath, cli.desktopPath.replaceAll('\\', '/'),
      sfwFixture.DEFAULT_ACCOUNT.email, pin.accountDigest, sfwFixture.DEFAULT_MODEL,
      'modelEvidence', 'clientPins'
    ]) {
      assert.ok(!serializedPeer.includes(secret), 'Outgoing peer payload leaked: ' + secret)
    }

    const answerBefore = snapshotAnswerEvidence(h.db)
    const sendsBefore = h.sends.length
    const reviewThreadId = 'thr-review-' + scenario.slice(0, 12) + '-1'
    let childSeq = 0

    const host = h.makeMemberHost({
      command: (_spec, _schemaFile, stdin) => {
        const id = ++childSeq === 1 ? reviewThreadId : reviewThreadId + '-r' + childSeq
        return {file: process.execPath, args: [fakeCodexScript, scenario, h.ledgerFile, id, '1'], stdin}
      }
    })
    const afterFailure = await host.settle()
    const expectedStream = sfwFixture.buildCodexStream(scenario, {threadId: reviewThreadId})

    assert.equal(afterFailure.mode, 'HOLD')
    assert.equal(afterFailure.stage, 'review')
    assert.equal(afterFailure.blocker?.code, 'model-unavailable')
    assert.equal(afterFailure.blocker?.client, 'codex')
    assert.equal(afterFailure.recheckDue, false)
    assert.equal(afterFailure.counts.timedStarts, 0)
    assert.equal(host.commandCalls, 1)
    assert.equal(sfwFixture.readLedger(h.ledgerFile).length, 1)
    assert.equal(h.sends.length, sendsBefore)
    assert.deepEqual(h.errors, [])

    const audit1 = h.db.audit()
    const reviewJob = audit1.current
    assert.equal(reviewJob.stage, 'review')
    assert.equal(reviewJob.header.attempt, 1)
    assert.equal(reviewJob.header.revision, 1)
    assert.equal(reviewJob.result, undefined)
    assert.equal(reviewJob.offers.length, 1)
    const reviewOfferId = reviewJob.offers[0].id
    assert.equal(reviewJob.claim.offer, reviewOfferId)
    assert.equal(reviewJob.offers[0].closed, undefined)
    assert.equal(audit1.log.filter(e => e.event === 'INTERRUPTED').length, 1)
    assert.equal(audit1.log.filter(e => e.event === 'CLIENT_BLOCKED').length, 1)
    assert.equal(reviewJob.failure.kind, 'model-unavailable')
    assert.equal(reviewJob.failure.attempt, 1)
    assert.equal(reviewJob.failure.started, true)
    assert.equal(reviewJob.failure.serviceModel, 'unknown')
    assert.equal(reviewJob.failure.threadId, reviewThreadId)
    assert.equal(reviewJob.failure.size, Buffer.byteLength(expectedStream))
    assert.ok(h.db.bytes(reviewJob.failure.sha256).equals(Buffer.from(expectedStream)))
    assert.deepEqual(reviewJob.execution, {id: reviewThreadId, startedAt: null})
    assertAnswerUnchanged(h.db, answerBefore)

    // No recovery or mutation under resume, recoverReview, revise, autoRecheck, or clock advance.
    const assertBlockedControls = db => {
      assert.throws(() => db.control('resume'))
      assert.equal(db.recoverReview(), false)
      assert.throws(() => db.revise({job: answerBefore.id, kind: 'revision', reason: 'retry'}))
      assert.throws(() => db.revise({job: reviewJob.id, kind: 'rerun', reason: 'retry'}))
      assert.equal(db.autoRecheck(), false)
    }
    assertBlockedControls(h.db)
    h.advance(120_000)
    const afterJump = await host.settle()
    assert.equal(afterJump.mode, 'HOLD')
    assert.equal(afterJump.job, reviewJob.id)
    assert.equal(host.commandCalls, 1)
    assert.equal(sfwFixture.readLedger(h.ledgerFile).length, 1)

    // Reopen SQLite and verify persistence and zero further claims.
    const reopenedDb = h.reopen()
    const reopenedHost = h.makeMemberHost({
      command: () => { throw new Error('Must not spawn after model-unavailable reopen') }
    })
    h.advance(300_000)
    const afterReopen = await reopenedHost.settle()
    assert.equal(afterReopen.mode, 'HOLD')
    assert.equal(afterReopen.job, reviewJob.id)
    assert.equal(afterReopen.blocker?.offer, reviewOfferId)
    assert.equal(reopenedHost.commandCalls, 0)
    assert.equal(sfwFixture.readLedger(h.ledgerFile).length, 1)
    assert.equal(h.sends.length, sendsBefore)
    assertBlockedControls(reopenedDb)
    assertAnswerUnchanged(reopenedDb, answerBefore)

    const exportDir = join(h.root, 'export-' + scenario)
    if (scenario === 'direct-model-unavailable') {
      assert.equal(reopenedDb.control('stop'), 'STOPPED')
      assert.equal(reopenedDb.control('stop'), 'STOPPED')
      reopenedDb.audit()
      exportStudyMod.exportStudy(reopenedDb, exportDir)
      const verified = verifyExportMod.verifyExport(exportDir)
      assert.equal(verified.mode, 'STOPPED')
      assert.equal(verified.matchedOriginals, 4)

      h.advance(h.deadline - h.now() + 60_000)
      const afterDeadline = await reopenedHost.driver.wake()
      assert.equal(afterDeadline.mode, 'STOPPED')
      assert.equal(reopenedHost.commandCalls, 0)
      assert.equal(reopenedDb.audit().current.offers.length, 1)
    } else {
      h.advance(h.deadline - h.now() + 60_000)
      const afterDeadline = await reopenedHost.driver.wake()
      assert.equal(afterDeadline.mode, 'EXPIRED')
      assert.equal(reopenedHost.commandCalls, 0)
      assert.equal(reopenedDb.control('stop'), 'EXPIRED')
      reopenedDb.audit()
      exportStudyMod.exportStudy(reopenedDb, exportDir)
      const verified = verifyExportMod.verifyExport(exportDir)
      assert.equal(verified.mode, 'EXPIRED')
      assert.equal(verified.matchedOriginals, 4)
      assert.equal(reopenedDb.audit().current.offers.length, 1)
    }
    assert.equal(sfwFixture.readLedger(h.ledgerFile).length, 1)
    assert.equal(h.sends.length, sendsBefore)
    assertAnswerUnchanged(reopenedDb, answerBefore)
  })
}

test('successful-looking reply with mismatched or contradictory structural model fields never progresses and retains bytes', async t => {
  const {pin} = createExplicitPin(t)

  await t.test('different effective model blocks progression and retains raw bytes', async st => {
    const h = createSingleTurnHarness(st, {pin, model: sfwFixture.DEFAULT_MODEL})
    const {streamText} = h.deliverStream(req => buildCodexSuccessStream({
      threadId: 'thr-drift-1',
      answer: repairFixture.answerFor(req),
      models: [sfwFixture.SECOND_MODEL]
    }), {code: 0})
    const status = await h.driver.wake()
    const audit = h.db.audit()
    assert.equal(status.mode, 'HOLD')
    assert.equal(status.stage, 'hostCheck')
    assert.equal(status.blocker?.code, 'client-drift')
    assert.equal(audit.current.result, undefined)
    assert.equal(audit.current.failure?.kind, 'client-drift')
    assert.equal(audit.current.failure?.serviceModel, sfwFixture.SECOND_MODEL)
    assert.ok(h.db.bytes(audit.current.failure.sha256).equals(Buffer.from(streamText)))
  })

  await t.test('multiple contradictory structural model fields never progress and retain raw bytes', async st => {
    const h = createSingleTurnHarness(st, {pin, model: sfwFixture.DEFAULT_MODEL})
    const {streamText} = h.deliverStream(req => buildCodexSuccessStream({
      threadId: 'thr-conflict-1',
      answer: repairFixture.answerFor(req),
      models: [sfwFixture.DEFAULT_MODEL, sfwFixture.SECOND_MODEL]
    }), {code: 0})
    assert.equal(membership.hasModelConflict('codex', streamText, sfwFixture.DEFAULT_MODEL), true)
    assert.equal(membership.clientEvidence('codex', streamText).serviceModel, 'unknown')
    const status = await h.driver.wake()
    const audit = h.db.audit()
    assert.equal(status.mode, 'HOLD')
    assert.equal(status.stage, 'hostCheck')
    assert.equal(audit.current.result, undefined)
    assert.ok(audit.current.failure, 'Expected failure record preserving contradictory stream')
    assert.ok(h.db.bytes(audit.current.failure.sha256).equals(Buffer.from(streamText)))
  })

  await t.test('only session.configured or AGY init with a model produces serviceModel unknown', async st => {
    const h = createSingleTurnHarness(st, {pin, model: sfwFixture.DEFAULT_MODEL})
    const {streamText} = h.deliverStream(req => [
      JSON.stringify({type: 'thread.started', thread_id: 'thr-config-only-1'}),
      JSON.stringify({type: 'session.configured', model: sfwFixture.SECOND_MODEL}),
      JSON.stringify({type: 'turn.started'}),
      JSON.stringify({
        type: 'item.completed',
        item: {type: 'agent_message', phase: 'final_answer', text: JSON.stringify(repairFixture.answerFor(req))}
      }),
      JSON.stringify({type: 'turn.completed'})
    ].join('\n') + '\n', {code: 0})
    assert.deepEqual(membership.clientEvidence('codex', streamText), {
      started: true,
      threadId: 'thr-config-only-1',
      serviceModel: 'unknown'
    })
    assert.equal(membership.hasModelConflict('codex', streamText, sfwFixture.DEFAULT_MODEL), false)
    const status = await h.driver.wake()
    assert.equal(status.mode, 'ACTIVE')
    assert.equal(status.stage, 'peerCheck')
    assert.equal(status.blocker, undefined)
    const hostCheck = h.db.audit().jobs.find(j => j.stage === 'hostCheck')
    assert.equal(hostCheck.result.modelEvidence.serviceModel, 'unknown')
    assert.equal(hostCheck.result.modelEvidence.started, true)

    const agyStream = [
      JSON.stringify({event: 'init', session_id: 'agy-init-only-1', model: 'gemini-2.5-pro'}),
      JSON.stringify({
        event: 'result',
        result: {
          status: 'SUCCESS',
          conversation_id: 'agy-init-only-1',
          num_turns: 1,
          response: JSON.stringify({challenge: 'CHALLENGE', hold: '', data: {}, files: []})
        }
      })
    ].join('\n') + '\n'
    assert.deepEqual(membership.clientEvidence('agy', agyStream), {
      started: true,
      threadId: 'agy-init-only-1',
      serviceModel: 'unknown'
    })
    assert.equal(membership.hasModelConflict('agy', agyStream, 'gemini-2.5-flash'), false)
    const agyInitOnly = JSON.stringify({event: 'init', session_id: 'agy-init-only-2', model: 'gemini-2.5-pro'}) + '\n'
    assert.equal(membership.clientEvidence('agy', agyInitOnly).serviceModel, 'unknown')
  })
})

test('quoted error text in successful turn is kept and author refusals are not model-unavailable', async t => {
  const {pin} = createExplicitPin(t)

  await t.test('successful turn containing quoted catalog error JSON is kept with model evidence', async st => {
    const h = createSingleTurnHarness(st, {pin, model: sfwFixture.DEFAULT_MODEL})
    const {streamText} = h.deliverStream(req => {
      const base = sfwFixture.buildCodexStream('success-with-error-json', {
        threadId: 'thr-quoted-1',
        challenge: req.header.challenge
      })
      const lines = base.trim().split('\n')
      lines.splice(-1, 0, JSON.stringify({type: 'response.completed', response: {model: sfwFixture.DEFAULT_MODEL}}))
      return lines.join('\n') + '\n'
    }, {code: 0})
    assert.equal(membership.terminalFailure('codex', streamText, 0, ''), null)
    const status = await h.driver.wake()
    const audit = h.db.audit()
    assert.equal(status.mode, 'ACTIVE')
    assert.equal(status.stage, 'peerCheck')
    assert.equal(status.blocker, undefined)
    const hostCheck = audit.jobs.find(j => j.stage === 'hostCheck')
    assert.ok(hostCheck?.result?.original, 'Expected preserved original bytes')
    const keptText = h.db.bytes(hostCheck.result.original.sha256).toString('utf8')
    assert.ok(keptText.includes('model_not_in_accessible_catalog'))
    assert.equal(hostCheck.result.modelEvidence?.serviceModel, sfwFixture.DEFAULT_MODEL)
    assert.equal(hostCheck.result.modelEvidence?.started, true)
  })

  await t.test('completed author refusal is an ordinary hold, not model-unavailable', async st => {
    const h = createSingleTurnHarness(st, {pin, model: sfwFixture.DEFAULT_MODEL, autoRepair: true})
    const {streamText} = h.deliverStream(req => sfwFixture.buildCodexStream('author-refusal-completed', {
      threadId: 'thr-refusal-ok-1',
      challenge: req.header.challenge
    }), {code: 0})
    assert.equal(membership.terminalFailure('codex', streamText, 0, ''), null)
    const status = await h.driver.wake()
    const audit = h.db.audit()
    assert.equal(status.mode, 'HOLD')
    assert.equal(status.blocker, undefined)
    assert.match(status.hold, /Author refusal/i)
    assert.ok(audit.current.result)
    assert.equal(audit.current.failure, undefined)
  })

  await t.test('failed author refusal retries as ordinary failure, not model-unavailable', async st => {
    const h = createSingleTurnHarness(st, {pin, model: sfwFixture.DEFAULT_MODEL})
    const {streamText} = h.deliverStream(() => sfwFixture.buildCodexStream('author-refusal-failed', {
      threadId: 'thr-refusal-fail-1'
    }), {code: 1})
    assert.equal(membership.terminalFailure('codex', streamText, 1, ''), 'failed')
    const status = await h.driver.wake()
    const audit = h.db.audit()
    assert.equal(status.mode, 'ACTIVE')
    assert.equal(status.blocker, undefined)
    assert.equal(audit.jobs[0].failure?.kind, 'failed')
    assert.equal(audit.current.header.attempt, 2)
  })
})

test('unrelated 429 and transient network failures retain original recovery budgets', async t => {
  const {pin} = createExplicitPin(t)
  const h = createSingleTurnHarness(t, {pin, model: sfwFixture.DEFAULT_MODEL})

  // Attempt 1: 429 quota/rate-limit failure -> ordinary 'failed' retry, no blocker.
  const first = h.deliverStream(() => sfwFixture.buildCodexStream('quota-429', {
    threadId: 'thr-429-1'
  }), {code: 1})
  assert.equal(membership.terminalFailure('codex', first.streamText, 1, ''), 'failed')
  const st1 = await h.driver.wake()
  assert.equal(st1.mode, 'ACTIVE')
  assert.equal(st1.blocker, undefined)
  assert.equal(h.db.audit().current.header.attempt, 2)
  assert.equal(h.db.audit().jobs[0].failure?.kind, 'failed')
  assert.ok(h.db.bytes(h.db.audit().jobs[0].failure.sha256).equals(Buffer.from(first.streamText)))
  const delay1 = st1.due - h.now()
  assert.ok(delay1 > 0, 'Expected scheduled recovery backoff after 429')

  // Attempt 2: transient 503 network failure -> ordinary 'failed' retry with growing backoff.
  h.advance(delay1)
  const second = h.deliverStream(() => sfwFixture.buildCodexStream('network', {
    threadId: 'thr-net-2'
  }), {code: 1})
  assert.equal(membership.terminalFailure('codex', second.streamText, 1, ''), 'failed')
  const st2 = await h.driver.wake()
  assert.equal(st2.mode, 'ACTIVE')
  assert.equal(st2.blocker, undefined)
  assert.equal(h.db.audit().current.header.attempt, 3)
  assert.equal(h.db.audit().jobs[1].failure?.kind, 'failed')
  assert.ok(h.db.bytes(h.db.audit().jobs[1].failure.sha256).equals(Buffer.from(second.streamText)))
  const delay2 = st2.due - h.now()
  assert.ok(delay2 >= delay1, 'Expected preserved exponential recovery backoff')

  // Attempt 3: succeeds after transient failures, proving recovery budget remained intact.
  h.advance(delay2)
  h.deliverStream(req => buildCodexSuccessStream({
    threadId: 'thr-ok-3',
    answer: repairFixture.answerFor(req),
    models: [sfwFixture.DEFAULT_MODEL]
  }), {code: 0})
  const st3 = await h.driver.wake()
  assert.equal(st3.mode, 'ACTIVE')
  assert.equal(st3.stage, 'peerCheck')
  assert.equal(st3.blocker, undefined)
  h.db.audit()
})
