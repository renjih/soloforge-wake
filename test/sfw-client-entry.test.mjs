// P0 integration tests for client pinning entry paths, study lifecycle blockers,
// and connected-apps / check-storage boundaries. Strictly offline and inert.
import test, {mock} from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {EventEmitter} from 'node:events'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {PassThrough} from 'node:stream'

const unexpectedCalls = []
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  mock.method(childProcess, name, (...args) => {
    unexpectedCalls.push({api: 'child_process.' + name, firstArg: args[0]})
    throw new Error('Unexpected OS child_process.' + name + ' call')
  })
}
syncBuiltinESMExports()
mock.method(globalThis, 'fetch', (...args) => {
  unexpectedCalls.push({api: 'fetch', firstArg: args[0]})
  throw new Error('Unexpected network fetch call')
})

const membership = await import('../tools/membership.mjs')
const {parseStudy} = await import('../tools/study-config.mjs')
const {main} = await import('../tools/study.mjs')
const {connectedApps} = await import('../tools/connected-apps.mjs')
const {openResearch} = await import('../src/research/controller.mjs')
const {jsonHash} = await import('../src/research/files.mjs')
const {key} = await import('../src/shared/key.mjs')
const {reproducible} = await import('../tools/reproduction.mjs')
const {parseOriginal} = await import('../tools/turn-protocol.mjs')
const {
  ALT_ACCOUNT,
  DEFAULT_ACCOUNT,
  DEFAULT_MODEL,
  SECOND_MODEL,
  allProbesTarget,
  assertNoSensitivePaths,
  canonicalPath,
  createCliFixture,
  createStubProbes,
  samePath,
  supportsPinning
} = await import('./sfw-client-fixture.mjs')

const ALLOWLISTED_TOOLS = Object.freeze([
  'gmail.get_profile',
  'gmail.search_emails',
  'gmail.read_email',
  'gmail.send_email',
  'google_drive.get_profile',
  'google_drive.search',
  'google_drive.get_file_metadata',
  'google_drive.get_document_text',
  'google_drive.get_document',
  'google_drive.create_file',
  'google_drive.batch_update_document',
  'google_drive.fetch'
])

const FAKE_SECRET = 'FAKE_STUDY_SECRET_DO_NOT_LEAK_9876543210'

function assertNoUnexpectedOsCalls() {
  assert.deepEqual(unexpectedCalls, [], 'No real OS child_process or fetch calls may occur')
}

function assertPinningApiPresent(cli) {
  assert.equal(typeof membership.resolveClient, 'function', 'membership.resolveClient API required')
  assert.equal(typeof membership.assertDispatchPin, 'function', 'membership.assertDispatchPin API required')
  assert.equal(typeof membership.checkCodexModel, 'function', 'membership.checkCodexModel API required')
  assert.equal(typeof membership.hasClientPin, 'function', 'membership.hasClientPin API required')
  assert.equal(supportsPinning(cli), true, 'Client pinning enforcement API required')
  assert.equal(connectedApps.length >= 2, true, 'Pinned connectedApps(cwd, spec, env, probes) API required')
}

function makeSandbox(t, prefix = 'sfw-entry-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => {
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50})
  })
  return dir
}

const inspectWith = probes => (spec, env) => membership.inspectReady(spec, env, probes)

function setupFixture(t, prefix) {
  const cli = createCliFixture('codex')
  t.after(() => cli.cleanup())
  assertPinningApiPresent(cli)
  const dir = makeSandbox(t, prefix)
  return {cli, dir}
}

async function createAuthorizedStudy(t, prefix, {codex = {}, email = {}, extra = {}} = {}) {
  const {cli, dir} = setupFixture(t, prefix)
  const run = key()
  const rawConfig = makeStudyConfig({run, codex, email, extra})
  const cfgFile = writeStudyConfig(dir, 'study.json', rawConfig)
  const study = parseStudy(cfgFile)
  await study.create(run, {
    inspect: inspectWith(createStubProbes()),
    env: cli.bootEnv
  })
  return {cli, dir, run, rawConfig, cfgFile, study}
}

function makeStudyConfig({run = key(), codex = {}, email = {}, extra = {}} = {}) {
  return {
    project: 'SfwEntryStudy',
    run,
    cap: 1,
    autoRepair: true,
    durationMinutes: 60,
    wrapMinutes: 5,
    funding: 'included-quota-only',
    brief: {
      objective: 'Synthetic offline integration fixture.',
      baseline: 'Deterministic fixture baseline.',
      acceptance: 'Verify pinned client and ledger invariants.'
    },
    clients: [
      {client: 'codex', ...codex},
      {
        client: 'gemini-email',
        account: 'replacewithowner@gmail.com',
        mailLink: 'link_replace',
        handoff: 'research-files',
        channelEnabled: true,
        ...email
      }
    ],
    inputs: [],
    ...extra
  }
}

function writeStudyConfig(dir, name, config) {
  const file = join(dir, name)
  writeFileSync(file, JSON.stringify(config, null, 2), {mode: 0o600})
  return file
}

function assertPublicOutputClean(output, cli, extraForbidden = []) {
  const serialized = JSON.stringify(output)
  assert.equal(serialized.includes('accountDigest'), false, 'Public output must not expose accountDigest key')
  assert.equal(
    serialized.includes(cli.approvedSpec.pin.accountDigest),
    false,
    'Public output must not expose accountDigest value'
  )
  assert.equal(serialized.includes(FAKE_SECRET), false, 'Public output must not expose secrets')
  assertNoSensitivePaths(output, [
    cli.root,
    cli.desktopDir,
    cli.desktopPath,
    cli.legacyPath,
    cli.substitutePath,
    FAKE_SECRET,
    ...extraForbidden
  ])
}

function createConnectorProbes({
  account = DEFAULT_ACCOUNT,
  getAccount = null,
  accountError = null,
  accountRawResult = undefined,
  tools = ALLOWLISTED_TOOLS
} = {}) {
  const execCalls = []
  const spawnCalls = []
  const rpcMethods = []
  const rpcCalls = []
  const toolCalls = []

  function execFile(file, args = [], options = {}, cb) {
    if (typeof options === 'function') {
      cb = options
      options = {}
    }
    execCalls.push({file, args: [...args], envKeys: Object.keys(options?.env ?? {})})
    const promise = (async () => {
      if (args[0] === 'login' && args[1] === 'status') {
        return {stdout: 'Logged in using ChatGPT\n', stderr: ''}
      }
      throw Object.assign(new Error('Unexpected connector stub execFile args'), {args})
    })()
    if (typeof cb === 'function') {
      promise.then(r => cb(null, r.stdout, r.stderr), err => cb(err))
      return
    }
    return promise
  }

  function spawn(file, args = [], options = {}) {
    spawnCalls.push({file, args: [...args], envKeys: Object.keys(options?.env ?? {})})
    const child = new EventEmitter()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const stdin = new PassThrough()
    let buffer = ''
    let killed = false
    const reply = obj => {
      if (!killed) stdout.write(JSON.stringify(obj) + '\n')
    }

    stdin.on('data', chunk => {
      buffer += chunk.toString('utf8')
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        const msg = JSON.parse(line)
        if (msg.method) {
          rpcMethods.push(msg.method)
          rpcCalls.push({method: msg.method, params: msg.params ?? null})
        }
        if (msg.id == null) continue

        if (msg.method === 'initialize') {
          reply({id: msg.id, result: {userAgent: 'sfw-connector-stub'}})
        } else if (msg.method === 'account/read') {
          if (accountError) {
            reply({id: msg.id, error: accountError})
          } else if (accountRawResult !== undefined) {
            reply({id: msg.id, result: accountRawResult})
          } else {
            const current = getAccount ? getAccount() : account
            reply({id: msg.id, result: current ? {...current, account: current} : {}})
          }
        } else if (msg.method === 'thread/start') {
          reply({id: msg.id, result: {thread: {id: 'thr-connector-001'}}})
        } else if (msg.method === 'mcpServerStatus/list') {
          const toolMap = Object.fromEntries(tools.map(name => [name, {name}]))
          reply({id: msg.id, result: {data: [{name: 'codex_apps', tools: toolMap}], nextCursor: null}})
        } else if (msg.method === 'mcpServer/tool/call') {
          toolCalls.push({tool: msg.params?.tool, arguments: msg.params?.arguments ?? null})
          reply({id: msg.id, result: {structuredContent: {ok: true, tool: msg.params?.tool}}})
        } else {
          reply({id: msg.id, error: {code: -32601, message: 'Unexpected RPC method: ' + msg.method}})
        }
      }
    })

    child.stdin = stdin
    child.stdout = stdout
    child.stderr = stderr
    child.kill = () => {
      if (killed) return
      killed = true
      stdout.end()
      stderr.end()
      stdin.end()
      child.emit('exit', 0, null)
      child.emit('close', 0)
    }
    return child
  }

  return {execFile, spawn, execCalls, spawnCalls, rpcMethods, rpcCalls, toolCalls}
}

test.beforeEach(() => {
  unexpectedCalls.length = 0
})

test.afterEach(() => {
  assertNoUnexpectedOsCalls()
})

// ---------------------------------------------------------------------------
// (1) Authorization, config parsing, doctor output hygiene, pin persistence,
//     PATH flip, command line, audit, and refusal to rebind on tamper/edit.
// ---------------------------------------------------------------------------

test('(1a) fresh synthetic grant authorization is enforced before preflight and pasted/bad pins are rejected', async t => {
  const {cli, dir} = setupFixture(t, 'sfw-auth-')

  const run = key()
  const cfgFile = writeStudyConfig(dir, 'study.json', makeStudyConfig({run}))
  const parsed = parseStudy(cfgFile)
  assert.equal(typeof parsed.savedPins, 'function', 'parseStudy().savedPins API required')

  let inspectCalls = 0
  const spyInspect = async () => {
    inspectCalls++
    throw new Error('Preflight must not run on invalid authorization')
  }

  // Invalid start authorizations must fail before preflight and never create .wake or start supervisor.
  await assert.rejects(main(['start', cfgFile], {inspect: spyInspect, env: cli.bootEnv}), /Missing run authorization/)
  await assert.rejects(
    main(['start', cfgFile, '--authorize', key()], {inspect: spyInspect, env: cli.bootEnv}),
    /Authorize exactly one new run/
  )
  await assert.rejects(parsed.create(key(), {inspect: spyInspect, env: cli.bootEnv}), /Authorize exactly one new run/)

  const placeholderFile = writeStudyConfig(dir, 'placeholder.json', makeStudyConfig({run: '00000000000000000000'}))
  await assert.rejects(
    main(['start', placeholderFile, '--authorize', '00000000000000000000'], {inspect: spyInspect, env: cli.bootEnv}),
    /Authorize exactly one new run/
  )
  assert.equal(inspectCalls, 0)
  assert.equal(existsSync(join(dir, '.wake')), false)

  // Reject pasted pins (top-level or client-level) and malformed explicit executable pairs.
  const badConfigs = [
    ['top-pin.json', makeStudyConfig({extra: {pin: cli.approvedSpec.pin}})],
    ['top-pins.json', makeStudyConfig({extra: {clientPins: {codex: cli.approvedSpec.pin}}})],
    ['client-pin.json', makeStudyConfig({codex: {pin: cli.approvedSpec.pin}})],
    ['exec-only.json', makeStudyConfig({codex: {executable: cli.desktopPath}})],
    ['sha-only.json', makeStudyConfig({codex: {executableSha256: cli.desktopSha}})],
    ['rel-exec.json', makeStudyConfig({codex: {executable: './codex', executableSha256: cli.desktopSha}})],
    [
      'script-exec.json',
      makeStudyConfig({codex: {executable: join(cli.desktopDir, 'codex.cmd'), executableSha256: cli.desktopSha}})
    ],
    ['bad-sha.json', makeStudyConfig({codex: {executable: cli.desktopPath, executableSha256: 'not-a-sha'}})],
    [
      'email-exec.json',
      makeStudyConfig({email: {executable: cli.desktopPath, executableSha256: cli.desktopSha}})
    ]
  ]
  for (const [name, cfg] of badConfigs) {
    const file = writeStudyConfig(dir, name, cfg)
    assert.throws(() => parseStudy(file), 'Expected rejection for ' + name)
  }

  // Allow valid absolute executable + sha256 pair in private study config.
  const explicitFile = writeStudyConfig(
    dir,
    'explicit-pair.json',
    makeStudyConfig({codex: {executable: cli.desktopPath, executableSha256: cli.desktopSha}})
  )
  const explicitStudy = parseStudy(explicitFile)
  assert.equal(explicitStudy.clients[0].executable, cli.desktopPath)
  assert.equal(explicitStudy.clients[0].executableSha256, cli.desktopSha)
  const validated = await main(['validate', explicitFile])
  assert.equal(validated.configuration, 'valid')
  assert.equal(validated.executionVerified, false)

  const pairProbes = createStubProbes()
  const pairDoctor = await main(['doctor', explicitFile], {
    inspect: inspectWith(pairProbes),
    env: cli.handoffEnv
  })
  assert.equal(pairDoctor.modelTurns, 0)
  assert.equal(pairDoctor.messages, 0)
  assert.equal(pairDoctor.clients[0].eligible, true)
  assert.equal(allProbesTarget(pairProbes, cli.desktopPath), true)
  assertPublicOutputClean(pairDoctor, cli)
})

test('(1b) doctor, persisted pin binding, PATH flip, command line, audit, and no rebind on config or file change', async t => {
  const {cli, dir} = setupFixture(t, 'sfw-pin-persist-')

  const run = key()
  const rawConfig = makeStudyConfig({run})
  const cfgFile = writeStudyConfig(dir, 'study.json', rawConfig)
  const originalConfigBytes = readFileSync(cfgFile)
  const secretEnv = {...cli.bootEnv, WAKE_PROXY_SECRET: FAKE_SECRET}

  // Pre-authorization doctor with fake Codex + research-files channel.
  const doctorProbes = createStubProbes()
  const doctor = await main(['doctor', cfgFile], {
    inspect: inspectWith(doctorProbes),
    env: secretEnv
  })
  assert.equal(doctor.modelTurns, 0)
  assert.equal(doctor.messages, 0)
  assert.equal(doctor.clients.length, 2)
  assert.equal(doctor.clients[0].client, 'codex')
  assert.equal(doctor.clients[0].eligible, true)
  assert.equal(doctor.clients[0].executionVerified, false)
  assert.equal(doctor.clients[0].model, DEFAULT_MODEL)
  assert.equal(doctor.clients[1].client, 'gemini-email')
  assert.equal(doctor.clients[1].channelConfigured, true)
  assert.equal(doctor.clients[1].externalChecks, 'not attempted')
  assert.equal(allProbesTarget(doctorProbes, cli.desktopPath), true)
  assert.equal(doctorProbes.rpcMethods.includes('thread/start'), false)
  assert.equal(doctorProbes.rpcMethods.includes('turn/start'), false)
  assertPublicOutputClean(doctor, cli)

  // Authorize via parseStudy().create() with injected inspect + bootEnv.
  const bootProbes = createStubProbes()
  const study = parseStudy(cfgFile)
  const started = await study.create(run, {
    inspect: inspectWith(bootProbes),
    env: secretEnv
  })
  assert.equal(started.mode, 'ACTIVE')
  assert.equal(allProbesTarget(bootProbes, cli.desktopPath), true)
  assert.equal(bootProbes.rpcMethods.includes('thread/start'), false)
  assert.equal(bootProbes.rpcMethods.includes('turn/start'), false)

  // Verify persisted pin and cryptographic config+pin binding hash.
  const saved = study.savedPins()
  assert.equal(saved.exists, true)
  assert.equal(samePath(saved.pins.codex.file, cli.desktopPath), true)
  assert.equal(saved.pins.codex.sha256, cli.desktopSha)
  assert.equal(saved.pins.codex.effectiveModel, DEFAULT_MODEL)
  assert.equal(saved.pins.codex.accountDigest, cli.approvedSpec.pin.accountDigest)
  const db = study.open()
  try {
    assert.equal(typeof db.grant, 'function', 'db.grant API required')
    const grant = db.grant()
    assert.equal(grant.binding, jsonHash({configHash: jsonHash(rawConfig), clientPins: saved.pins}))
  } finally {
    db.close()
  }

  // Reopen after PATH flip (legacy first on PATH): all probes + command line use exact saved path + effectiveModel.
  const flippedProbes = createStubProbes()
  const doctorFlipped = await main(['doctor', cfgFile], {
    inspect: inspectWith(flippedProbes),
    env: {...cli.handoffEnv, WAKE_PROXY_SECRET: FAKE_SECRET}
  })
  assert.equal(doctorFlipped.clients[0].eligible, true)
  assert.equal(doctorFlipped.clients[0].pinned, true)
  assert.equal(allProbesTarget(flippedProbes, cli.desktopPath), true)
  assert.equal(flippedProbes.rpcMethods.includes('thread/start'), false)
  assert.equal(flippedProbes.rpcMethods.includes('turn/start'), false)
  assertPublicOutputClean(doctorFlipped, cli)

  const cmd = membership.commandFor(
    {client: 'codex', pin: saved.pins.codex},
    cli.schemaFile,
    'synthetic-prompt',
    {env: cli.handoffEnv, requirePin: true}
  )
  assert.equal(samePath(cmd.file, cli.desktopPath), true)
  const modelFlagIdx = cmd.args.indexOf('--model')
  assert.ok(modelFlagIdx >= 0 && cmd.args[modelFlagIdx + 1] === DEFAULT_MODEL)

  const status = await main(['status', cfgFile])
  assert.equal(status.mode, 'ACTIVE')
  assert.equal(status.environment, 'member')
  assertPublicOutputClean(status, cli)

  const audit = await main(['audit', cfgFile])
  assert.equal(audit.verified, 'stored bytes and manifests')
  assert.equal(audit.environment, 'member')
  assertPublicOutputClean(audit, cli)

  // Config mutation must be refused (no rebind).
  writeStudyConfig(dir, 'study.json', makeStudyConfig({run, codex: {model: SECOND_MODEL}}))
  assert.throws(() => parseStudy(cfgFile).open(), /Study configuration changed/)
  assert.throws(() => parseStudy(cfgFile).savedPins(), /Study configuration changed/)
  await assert.rejects(main(['status', cfgFile]), /Study configuration changed/)
  writeFileSync(cfgFile, originalConfigBytes, {mode: 0o600})

  // Binary file tamper must report client-drift without running probes or silently rebinding.
  cli.tamperDesktop()
  const tamperProbes = createStubProbes()
  const doctorTampered = await main(['doctor', cfgFile], {
    inspect: inspectWith(tamperProbes),
    env: cli.handoffEnv
  })
  assert.equal(doctorTampered.clients[0].eligible, false)
  assert.equal(doctorTampered.clients[0].code, 'client-drift')
  assert.equal(tamperProbes.execCalls.length, 0)
  assert.equal(tamperProbes.spawnCalls.length, 0)
  assert.throws(
    () => membership.commandFor({client: 'codex', pin: saved.pins.codex}, cli.schemaFile, 'probe', {
      env: cli.handoffEnv,
      requirePin: true
    }),
    e => e.code === 'client-drift'
  )
  assert.equal(parseStudy(cfgFile).savedPins().pins.codex.sha256, cli.desktopSha)
  cli.restoreDesktop()
})

// ---------------------------------------------------------------------------
// (2) PAUSED drift -> immutable blocker, blocked revise on held revision,
//     staff cannot bypass or restore stopped run, worker re-entry only on
//     stopped/blocked grants, and legacy unpinned ledgers.
// ---------------------------------------------------------------------------

test('(2a) PAUSED client drift on resume creates immutable blocker preserving budget; stop/audit valid and worker/staff cannot bypass', async t => {
  const {cli, cfgFile, study} = await createAuthorizedStudy(t, 'sfw-paused-drift-')

  const before = await main(['status', cfgFile])
  const paused = await main(['pause', cfgFile])
  assert.equal(paused.mode, 'PAUSED')

  // Resume under account drift -> immutable HOLD blocker preserving original budget.
  const driftProbes = createStubProbes({account: ALT_ACCOUNT})
  const blocked = await main(['resume', cfgFile], {
    inspect: inspectWith(driftProbes),
    env: cli.handoffEnv
  })
  assert.equal(blocked.mode, 'HOLD')
  assert.equal(blocked.blocker?.code, 'client-drift')
  assert.equal(blocked.blocker?.client, 'codex')
  assert.equal(blocked.recheckDue, false)
  assert.deepEqual(blocked.amendable, [])
  assert.equal(blocked.cap, before.cap)
  assert.equal(blocked.deadline, before.deadline)
  assert.equal(blocked.cutoff, before.cutoff)
  assert.equal(blocked.attempts, before.attempts)
  assert.equal(allProbesTarget(driftProbes, cli.desktopPath), true)

  // Restoring healthy probes still cannot bypass blocker via worker, resume, or direct controller calls.
  let healthyProbeCalls = 0
  const healthyInspect = async (spec, env) => {
    healthyProbeCalls++
    return membership.inspectReady(spec, env, createStubProbes())
  }
  const workerBlocked = await main(['worker', cfgFile], {inspect: healthyInspect, env: cli.bootEnv})
  assert.equal(workerBlocked.mode, 'HOLD')
  assert.equal(workerBlocked.blocker?.code, 'client-drift')
  assert.equal(workerBlocked.revision, blocked.revision)

  const resumeBlocked = await main(['resume', cfgFile], {inspect: healthyInspect, env: cli.bootEnv})
  assert.equal(resumeBlocked.mode, 'HOLD')
  assert.equal(resumeBlocked.blocker?.code, 'client-drift')
  assert.equal(resumeBlocked.revision, blocked.revision)
  assert.equal(healthyProbeCalls, 0)

  const db = study.open()
  try {
    assert.equal(typeof db.blockClient, 'function', 'db.blockClient API required')
    assert.throws(() => db.control('resume'), /Invalid transition|Client blocker/)
    assert.equal(db.recoverReview(), false)
    assert.equal(db.autoRecheck(), false)
    assert.equal(db.offer(), null)
    assert.equal(db.status().mode, 'HOLD')
    assert.equal(db.status().revision, blocked.revision)
  } finally {
    db.close()
  }

  assert.equal((await main(['status', cfgFile])).mode, 'HOLD')
  assert.equal((await main(['audit', cfgFile])).verified, 'stored bytes and manifests')

  // Stopping a blocked run is valid; stopped run cannot be restored by worker, resume, or staff controller.
  const stopped = await main(['stop', cfgFile])
  assert.equal(stopped.mode, 'STOPPED')
  assert.equal((await main(['status', cfgFile])).mode, 'STOPPED')
  assert.equal((await main(['audit', cfgFile])).verified, 'stored bytes and manifests')

  const workerStopped = await main(['worker', cfgFile], {inspect: healthyInspect, env: cli.bootEnv})
  assert.equal(workerStopped.mode, 'STOPPED')
  assert.equal(workerStopped.revision, stopped.revision)

  const resumeStopped = await main(['resume', cfgFile], {inspect: healthyInspect, env: cli.bootEnv})
  assert.equal(resumeStopped.mode, 'STOPPED')
  assert.equal(resumeStopped.revision, stopped.revision)
  assert.equal(healthyProbeCalls, 0)

  const reopened = study.open()
  try {
    assert.equal(reopened.control('resume'), 'STOPPED')
    const afterControl = reopened.status()
    assert.equal(afterControl.mode, 'STOPPED')
    assert.equal(afterControl.revision, stopped.revision)
    assert.equal(reopened.offer(), null)
    const afterOffer = reopened.status()
    assert.equal(afterOffer.mode, 'STOPPED')
    assert.equal(afterOffer.revision, stopped.revision)
  } finally {
    reopened.close()
  }
})

test('(2b) isolated synthetic held revision blocks revise on drift and prevents staff bypass', async t => {
  const {cli, cfgFile, study} = await createAuthorizedStudy(t, 'sfw-held-revise-')

  // Produce a genuine HOLD with a recorded result on hostCheck without any external call.
  let heldJobId
  const db = study.open()
  try {
    const ticket = db.offer()
    assert.ok(ticket)
    const claim = db.take(ticket, 'fixture-worker')
    assert.ok(claim)
    heldJobId = claim.ticket.job
    const execId = key()
    const raw = JSON.stringify({
      challenge: claim.request.header.challenge,
      hold: 'Synthetic review hold for revise test',
      data: {},
      files: []
    })
    const receipt = parseOriginal(claim.request, {
      source: 'execution-log',
      id: key(),
      execution: execId,
      raw
    })
    receipt.original = {bytes: Buffer.from(raw)}
    receipt.modelEvidence = {
      client: 'codex',
      attempt: claim.request.header.attempt,
      started: true,
      serviceModel: DEFAULT_MODEL,
      threadId: execId
    }
    assert.equal(db.receive(claim.ticket, receipt), 'RECEIVED')
    db.process()
    const heldStatus = db.status()
    assert.equal(heldStatus.mode, 'HOLD')
    assert.equal(heldStatus.blocker, undefined)
    assert.equal(Object.hasOwn(heldStatus, 'blocker'), false)
    assert.equal(heldStatus.job, heldJobId)
  } finally {
    db.close()
  }

  // Revise under client drift records blocker and rejects without creating a new attempt or entering supervisor.
  const driftProbes = createStubProbes({account: ALT_ACCOUNT})
  await assert.rejects(
    main(['revise', cfgFile, '--job', heldJobId, '--kind', 'revision', '--reason', 'Retry held check'], {
      inspect: inspectWith(driftProbes),
      env: cli.handoffEnv
    }),
    e => e.code === 'client-drift'
  )

  const blocked = await main(['status', cfgFile])
  assert.equal(blocked.mode, 'HOLD')
  assert.equal(blocked.blocker?.code, 'client-drift')
  assert.deepEqual(blocked.amendable, [])
  assert.equal(blocked.job, heldJobId)

  // Staff cannot bypass blocker via CLI revise, direct db.revise, or worker re-entry even with healthy probes.
  let probeCalls = 0
  const healthyInspect = async (spec, env) => {
    probeCalls++
    return membership.inspectReady(spec, env, createStubProbes())
  }
  await assert.rejects(
    main(['revise', cfgFile, '--job', heldJobId, '--kind', 'revision', '--reason', 'Bypass attempt'], {
      inspect: healthyInspect,
      env: cli.bootEnv
    }),
    /Client blocker prevents revision/
  )
  const workerAfter = await main(['worker', cfgFile], {inspect: healthyInspect, env: cli.bootEnv})
  assert.equal(workerAfter.mode, 'HOLD')
  assert.equal(workerAfter.blocker?.code, 'client-drift')
  assert.equal(workerAfter.revision, blocked.revision)
  assert.equal(probeCalls, 0)

  const reopened = study.open()
  try {
    assert.throws(
      () => reopened.revise({job: heldJobId, kind: 'revision', reason: 'Direct bypass attempt'}),
      /Client blocker prevents revision/
    )
  } finally {
    reopened.close()
  }
  assert.equal((await main(['audit', cfgFile])).verified, 'stored bytes and manifests')
})

test('(2c) legacy ledger without clientPins allows status/audit but denies worker, resume, revise with zero probes', async t => {
  const {cli, dir} = setupFixture(t, 'sfw-legacy-unpinned-')

  const run = key()
  const cfgFile = writeStudyConfig(dir, 'study.json', makeStudyConfig({run}))
  const study = parseStudy(cfgFile)
  assert.equal(typeof study.savedPins, 'function', 'parseStudy().savedPins API required')

  // Create a legacy member ledger bound only to configHash (no clientPins).
  const legacySettings = study.initial(Date.now())
  assert.equal(legacySettings.clientPins, undefined)
  mkdirSync(study.root, {recursive: true, mode: 0o700})
  const dbPath = join(study.root, 'study.wake.sqlite')
  const db = openResearch(dbPath, study.ref, {policy: reproducible})
  try {
    db.start(legacySettings)
  } finally {
    db.close()
  }

  assert.deepEqual(study.savedPins(), {exists: true, pins: null})

  const status = await main(['status', cfgFile])
  assert.equal(status.mode, 'ACTIVE')
  assert.equal(status.environment, 'member')

  const audit = await main(['audit', cfgFile])
  assert.equal(audit.verified, 'stored bytes and manifests')
  assert.equal(audit.environment, 'member')

  let probeCalls = 0
  const spyInspect = async () => {
    probeCalls++
    throw new Error('Legacy unpinned grant must not invoke probes')
  }

  const doctor = await main(['doctor', cfgFile], {inspect: spyInspect, env: cli.bootEnv})
  assert.equal(doctor.clients[0].eligible, false)
  assert.equal(doctor.clients[0].code, 'unpinned-grant')

  await assert.rejects(
    main(['worker', cfgFile], {inspect: spyInspect, env: cli.bootEnv}),
    /Legacy grant has no pinned client identity/
  )
  await assert.rejects(
    main(['resume', cfgFile], {inspect: spyInspect, env: cli.bootEnv}),
    /Legacy grant has no pinned client identity/
  )
  await assert.rejects(
    main(['revise', cfgFile, '--job', status.job, '--kind', 'revision', '--reason', 'Legacy'], {
      inspect: spyInspect,
      env: cli.bootEnv
    }),
    /Legacy grant has no pinned client identity/
  )
  assert.equal(probeCalls, 0)
})

test('(2d) worker turns replaced pinned binary into durable HOLD before any claim, connector, process, or message', async t => {
  const {cli, cfgFile, study} = await createAuthorizedStudy(t, 'sfw-worker-replace-')

  const before = await main(['status', cfgFile])
  assert.equal(before.mode, 'ACTIVE')
  assert.equal(before.blocker, undefined)
  assert.equal(before.counts.pickups, 0)
  assert.equal(before.counts.executions, 0)
  assert.equal(before.counts.communications, 0)

  // Replace the saved pinned binary with different inert bytes before worker runs on the unclaimed job.
  cli.tamperDesktop()
  const workerProbes = createStubProbes()
  let connectorCalls = 0
  let timedOut = false
  const stopTimer = setTimeout(() => {
    timedOut = true
    void main(['stop', cfgFile]).catch(() => {})
  }, 2000)
  stopTimer.unref?.()

  let workerResult
  try {
    workerResult = await main(['worker', cfgFile], {
      inspect: inspectWith(workerProbes),
      env: cli.handoffEnv,
      connectedApps: async () => {
        connectorCalls++
        throw new Error('Connector must not open on replaced pinned binary')
      }
    })
  } finally {
    clearTimeout(stopTimer)
  }

  assert.equal(timedOut, false, 'Worker must halt on pinned binary drift without hitting bounded timeout')
  assert.equal(workerResult.mode, 'HOLD')
  assert.equal(workerResult.blocker?.code, 'client-drift')
  assert.equal(workerResult.blocker?.client, 'codex')
  assert.equal(workerResult.recheckDue, false)
  assert.deepEqual(workerResult.amendable, [])
  assert.equal(workerResult.counts.pickups, 0, 'No claim may occur after pinned binary replacement')
  assert.equal(workerResult.counts.executions, 0, 'No client process may execute after binary replacement')
  assert.equal(workerResult.counts.notifications, 0, 'No message notification may be sent')
  assert.equal(workerResult.counts.communications, 0, 'No communication may occur')
  assert.equal(connectorCalls, 0, 'No connector may be opened')
  assert.equal(workerProbes.execCalls.length, 0)
  assert.equal(workerProbes.spawnCalls.length, 0)
  assertNoUnexpectedOsCalls()

  const persisted = await main(['status', cfgFile])
  assert.equal(persisted.mode, 'HOLD')
  assert.equal(persisted.blocker?.code, 'client-drift')
  assert.equal(persisted.blocker?.client, 'codex')
  assert.equal(persisted.counts.pickups, 0)
  assert.equal(persisted.counts.executions, 0)
  assert.equal(persisted.counts.communications, 0)
  assert.equal((await main(['audit', cfgFile])).verified, 'stored bytes and manifests')

  // Restoring original bytes does not clear the durable HOLD blocker or allow re-entry.
  cli.restoreDesktop()
  assert.equal(study.savedPins().pins.codex.sha256, cli.desktopSha)
  let followUpProbes = 0
  const afterRestore = await main(['worker', cfgFile], {
    inspect: async (spec, env) => {
      followUpProbes++
      return membership.inspectReady(spec, env, createStubProbes())
    },
    env: cli.bootEnv
  })
  assert.equal(afterRestore.mode, 'HOLD')
  assert.equal(afterRestore.blocker?.code, 'client-drift')
  assert.equal(afterRestore.revision, persisted.revision)
  assert.equal(followUpProbes, 0)

  const db = study.open()
  try {
    assert.equal(db.offer(), null)
    assert.equal(db.pending(), null)
  } finally {
    db.close()
  }
})

test('(2e) transient quota/account RPC failure during paused resume leaves grant PAUSED without launching work or fabricating catalog refusal', async t => {
  const {cli, cfgFile, study} = await createAuthorizedStudy(t, 'sfw-paused-transient-')

  const paused = await main(['pause', cfgFile])
  assert.equal(paused.mode, 'PAUSED')
  assert.equal(paused.blocker, undefined)
  assert.equal(Object.hasOwn(paused, 'blocker'), false)

  const cases = [
    {
      label: 'quota RPC failure',
      makeProbes: () => createStubProbes({rateLimitsError: {code: -32000, message: 'temporary quota rpc timeout'}})
    },
    {
      label: 'account RPC failure',
      makeProbes: () => createStubProbes({accountError: {code: -32000, message: 'temporary account rpc timeout'}})
    }
  ]

  for (const c of cases) {
    const doctorProbes = c.makeProbes()
    const doctor = await main(['doctor', cfgFile], {
      inspect: inspectWith(doctorProbes),
      env: cli.handoffEnv
    })
    assert.equal(doctor.clients[0].eligible, false, c.label + ' must not report eligible')
    assert.equal(doctor.clients[0].code, undefined, c.label + ' must not fabricate a blocker/catalog code')
    assert.equal(/model.?unavailable|catalog/i.test(doctor.clients[0].reason ?? ''), false)
    assert.equal(allProbesTarget(doctorProbes, cli.desktopPath), true)
    assert.equal(doctorProbes.rpcMethods.includes('model/list'), false)

    const resumeProbes = c.makeProbes()
    let resumed, resumeError
    try {
      resumed = await main(['resume', cfgFile], {
        inspect: inspectWith(resumeProbes),
        env: cli.handoffEnv
      })
    } catch (e) {
      resumeError = e
    }
    assertNoUnexpectedOsCalls()
    assert.equal(allProbesTarget(resumeProbes, cli.desktopPath), true)
    assert.equal(resumeProbes.rpcMethods.includes('model/list'), false)
    assert.equal(resumeProbes.rpcMethods.includes('thread/start'), false)
    assert.equal(resumeProbes.rpcMethods.includes('turn/start'), false)

    if (resumeError) {
      assert.notEqual(resumeError.code, 'model-unavailable', c.label + ' must not become a catalog refusal')
      assert.notEqual(resumeError.code, 'client-drift', c.label + ' must not become a client-drift blocker')
      assert.equal(/model.?unavailable|catalog/i.test(resumeError.message ?? ''), false)
    } else {
      assert.equal(resumed.mode, 'PAUSED', c.label + ' must keep grant PAUSED')
      assert.equal(resumed.blocker, undefined)
      assert.equal(resumed.revision, paused.revision)
      assert.equal(resumed.workerExit, undefined, c.label + ' must not launch supervisor work')
    }

    const after = await main(['status', cfgFile])
    assert.equal(after.mode, 'PAUSED', c.label + ' must not move grant out of PAUSED')
    assert.equal(after.blocker, undefined, c.label + ' must not persist a blocker')
    assert.equal(Object.hasOwn(after, 'blocker'), false)
    assert.equal(after.revision, paused.revision, c.label + ' must not advance grant revision')
    assert.equal(after.counts.pickups, 0)
    assert.equal(after.counts.executions, 0)
    assert.equal(after.counts.communications, 0)
  }

  const db = study.open()
  try {
    assert.equal(db.offer(), null)
  } finally {
    db.close()
  }
  assert.equal((await main(['audit', cfgFile])).verified, 'stored bytes and manifests')
})

test('(2f) explicit executable+sha pair remains readable on status/audit when missing or replaced and worker blocks before claims/probes', async t => {
  for (const mode of ['missing', 'replaced']) {
    const {cli, dir} = setupFixture(t, 'sfw-explicit-' + mode + '-')
    const explicitExec = canonicalPath(cli.desktopPath)
    const run = key()
    const cfgFile = writeStudyConfig(
      dir,
      'study.json',
      makeStudyConfig({
        run,
        codex: {executable: explicitExec, executableSha256: cli.desktopSha}
      })
    )
    const study = parseStudy(cfgFile)
    await study.create(run, {
      inspect: inspectWith(createStubProbes()),
      env: cli.handoffEnv
    })

    if (mode === 'missing') rmSync(explicitExec, {force: true})
    else cli.tamperDesktop()

    const preStatus = await main(['status', cfgFile])
    assert.equal(preStatus.mode, 'ACTIVE', mode + ': status must remain readable')
    assert.equal(preStatus.environment, 'member')
    const preAudit = await main(['audit', cfgFile])
    assert.equal(preAudit.verified, 'stored bytes and manifests', mode + ': audit must remain readable')

    const workerProbes = createStubProbes()
    let connectorCalls = 0
    let timedOut = false
    const stopTimer = setTimeout(() => {
      timedOut = true
      void main(['stop', cfgFile]).catch(() => {})
    }, 2000)
    stopTimer.unref?.()

    let workerResult
    try {
      workerResult = await main(['worker', cfgFile], {
        inspect: inspectWith(workerProbes),
        env: cli.handoffEnv,
        connectedApps: async () => {
          connectorCalls++
          throw new Error('Connector must not open on missing/replaced explicit pair')
        }
      })
    } finally {
      clearTimeout(stopTimer)
    }

    assert.equal(timedOut, false, mode + ': worker must halt without hitting bounded timeout')
    assert.equal(workerResult.mode, 'HOLD')
    assert.equal(workerResult.blocker?.code, 'client-drift')
    assert.equal(workerResult.blocker?.client, 'codex')
    assert.equal(workerResult.counts.pickups, 0)
    assert.equal(workerResult.counts.executions, 0)
    assert.equal(workerResult.counts.notifications, 0)
    assert.equal(workerResult.counts.communications, 0)
    assert.equal(connectorCalls, 0)
    assert.equal(workerProbes.execCalls.length, 0)
    assert.equal(workerProbes.spawnCalls.length, 0)
    assertNoUnexpectedOsCalls()

    const blockedStatus = await main(['status', cfgFile])
    assert.equal(blockedStatus.mode, 'HOLD')
    assert.equal(blockedStatus.blocker?.code, 'client-drift')

    const stopped = await main(['stop', cfgFile])
    assert.equal(stopped.mode, 'STOPPED')
    const postAudit = await main(['audit', cfgFile])
    assert.equal(postAudit.verified, 'stored bytes and manifests')
  }
})

// ---------------------------------------------------------------------------
// (3) Direct connectedApps verification, account-switch denial on reused
//     connector, and check-storage bound codex spec + sentinel error.
// ---------------------------------------------------------------------------

test('(3a) connectedApps binds matching absolute path + account and denies mismatch, absent proof, or pair-only spec', async t => {
  const {cli, dir} = setupFixture(t, 'sfw-connector-')

  // Positive fake account on matching absolute path (even when PATH has legacy first).
  const okProbes = createConnectorProbes({account: DEFAULT_ACCOUNT})
  const conn = await connectedApps(dir, cli.approvedSpec, cli.handoffEnv, okProbes)
  try {
    assert.equal(allProbesTarget(okProbes, cli.desktopPath), true)
    assert.equal(samePath(conn.pin.file, cli.desktopPath), true)
    assert.equal(conn.pin.sha256, cli.desktopSha)
    assert.equal(conn.pin.accountDigest, cli.approvedSpec.pin.accountDigest)
    assert.ok(okProbes.rpcMethods.includes('initialize'))
    assert.ok(okProbes.rpcMethods.includes('account/read'))
    assert.ok(okProbes.rpcMethods.includes('thread/start'))
    assert.ok(okProbes.rpcMethods.includes('mcpServerStatus/list'))

    const profile = await conn.call('gmail.get_profile', {link_id: 'link_replace'})
    assert.deepEqual(profile, {ok: true, tool: 'gmail.get_profile'})
    await assert.rejects(conn.call('gmail.delete_email', {}), /Unsupported connector method/)
  } finally {
    conn.close()
  }
  assert.equal(conn.closed, true)

  // Account mismatch prevents thread/start and tool calls.
  const mismatchProbes = createConnectorProbes({account: ALT_ACCOUNT})
  await assert.rejects(
    connectedApps(dir, cli.approvedSpec, cli.handoffEnv, mismatchProbes),
    e => e.code === 'client-drift'
  )
  assert.equal(mismatchProbes.rpcMethods.includes('thread/start'), false)
  assert.equal(mismatchProbes.rpcMethods.includes('mcpServerStatus/list'), false)
  assert.equal(mismatchProbes.toolCalls.length, 0)

  // Absent account proof (empty result or unsupported RPC) prevents thread/start and tool calls.
  const emptyProofProbes = createConnectorProbes({accountRawResult: {}})
  await assert.rejects(
    connectedApps(dir, cli.approvedSpec, cli.handoffEnv, emptyProofProbes),
    e => e.code === 'client-drift'
  )
  assert.equal(emptyProofProbes.rpcMethods.includes('thread/start'), false)
  assert.equal(emptyProofProbes.toolCalls.length, 0)

  const unsupportedProofProbes = createConnectorProbes({
    accountError: {code: -32601, message: 'method not found'}
  })
  await assert.rejects(
    connectedApps(dir, cli.approvedSpec, cli.handoffEnv, unsupportedProofProbes),
    e => e.code === 'client-drift'
  )
  assert.equal(unsupportedProofProbes.rpcMethods.includes('thread/start'), false)
  assert.equal(unsupportedProofProbes.toolCalls.length, 0)

  // Executable+sha pair without full pin must be denied before thread/start or tool calls.
  const pairOnlyProbes = createConnectorProbes({account: DEFAULT_ACCOUNT})
  await assert.rejects(
    connectedApps(
      dir,
      {client: 'codex', executable: cli.desktopPath, executableSha256: cli.desktopSha},
      cli.handoffEnv,
      pairOnlyProbes
    ),
    e => e.code === 'client-drift'
  )
  assert.equal(pairOnlyProbes.rpcMethods.includes('thread/start'), false)
  assert.equal(pairOnlyProbes.toolCalls.length, 0)
})

test('(3b) reused connector denies account switch on call() before any Workspace tool invocation', async t => {
  const {cli, dir} = setupFixture(t, 'sfw-connector-switch-')

  let activeAccount = DEFAULT_ACCOUNT
  const probes = createConnectorProbes({getAccount: () => activeAccount})
  const conn = await connectedApps(dir, cli.approvedSpec, cli.handoffEnv, probes)
  try {
    assert.equal(probes.toolCalls.length, 0)
    // Switch account mid-session on the reused connector before invoking a Workspace tool.
    activeAccount = ALT_ACCOUNT
    await assert.rejects(
      conn.call('gmail.get_profile', {link_id: 'link_replace'}),
      e => e.code === 'client-drift'
    )
    assert.equal(conn.closed, true)
    assert.equal(probes.toolCalls.length, 0, 'Workspace tool call must not execute after account switch')
  } finally {
    conn.close()
  }
})

test('(3c) check-storage passes bound codex spec to injected connectedApps and stops on sentinel before storage calls', async t => {
  const {cli, cfgFile} = await createAuthorizedStudy(t, 'sfw-check-storage-')

  const sentinel = Object.assign(new Error('SENTINEL_CONNECTOR_ABORT'), {code: 'SENTINEL_CONNECTOR'})
  const connectCalls = []
  const flippedProbes = createStubProbes()
  await assert.rejects(
    main(['check-storage', cfgFile], {
      inspect: inspectWith(flippedProbes),
      env: cli.handoffEnv,
      connectedApps: async (cwd, codexSpec) => {
        connectCalls.push({cwd, codexSpec})
        throw sentinel
      }
    }),
    err => err === sentinel
  )

  assert.equal(connectCalls.length, 1)
  assert.equal(samePath(connectCalls[0].cwd, dirname(canonicalPath(cfgFile))), true)
  assert.equal(connectCalls[0].codexSpec.client, 'codex')
  assert.equal(samePath(connectCalls[0].codexSpec.pin.file, cli.desktopPath), true)
  assert.equal(connectCalls[0].codexSpec.pin.sha256, cli.desktopSha)
  assert.equal(connectCalls[0].codexSpec.pin.effectiveModel, DEFAULT_MODEL)
  assert.equal(connectCalls[0].codexSpec.pin.accountDigest, cli.approvedSpec.pin.accountDigest)
  assert.equal(allProbesTarget(flippedProbes, cli.desktopPath), true)

  // If the pinned binary drifts, check-storage rejects before invoking connectedApps.
  cli.tamperDesktop()
  const afterTamperCalls = []
  await assert.rejects(
    main(['check-storage', cfgFile], {
      inspect: inspectWith(createStubProbes()),
      env: cli.handoffEnv,
      connectedApps: async (cwd, codexSpec) => {
        afterTamperCalls.push({cwd, codexSpec})
        throw sentinel
      }
    }),
    e => e.code === 'client-drift'
  )
  assert.equal(afterTamperCalls.length, 0)
  cli.restoreDesktop()
})
