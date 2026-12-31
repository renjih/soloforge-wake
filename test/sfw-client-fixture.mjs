// Offline fixtures and synthetic runners for client pinning (A1) and terminal
// model-failure / preflight handling (A2/A3). No real CLIs, accounts or network.
import {execFile as childExecFile} from 'node:child_process'
import {EventEmitter} from 'node:events'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync
} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter, isAbsolute, join} from 'node:path'
import {PassThrough} from 'node:stream'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import * as membership from '../tools/membership.mjs'
import {memberPort} from '../tools/member-port.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {openResearch} from '../src/research/controller.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {sha256} from '../src/research/files.mjs'
import {key} from '../src/shared/key.mjs'
import {settings} from './research-fixture.mjs'

const runChild = promisify(childExecFile)
const fakeCodexScript = fileURLToPath(new URL('./sfw-fake-codex.mjs', import.meta.url))
const restartScript = fileURLToPath(new URL('./sfw-client-restart.mjs', import.meta.url))
const cliFileName = name => name + (process.platform === 'win32' ? '.exe' : '')

export const CLOCK_JUMPS_MS = Object.freeze([60000, 120000, 240000, 900000])
export const RESTART_JUMP_MS = 900000
export const FIXTURE_VERSION = 'codex-cli 0.99.0-fixture'
export const DEFAULT_MODEL = 'gpt-fixture-a'
export const SECOND_MODEL = 'gpt-fixture-b'
export const ALT_MODEL = 'gpt-fixture-c'
export const MISSING_MODEL = 'gpt-fixture-missing'
export const DEFAULT_ACCOUNT = Object.freeze({type: 'chatgpt', email: 'owner@example.invalid'})
export const ALT_ACCOUNT = Object.freeze({type: 'chatgpt', email: 'other@example.invalid'})

// Synthetic service_error payload for fake model-unavailable failures only.
export const SERVICE_MODEL_UNAVAILABLE_PAYLOAD = Object.freeze({
  type: 'error',
  status: 400,
  error: Object.freeze({
    type: 'invalid_request_error',
    message: `The '${MISSING_MODEL}' model is not supported when using Codex with a ChatGPT account.`,
    code: 'model_not_found',
    subreason: 'model_not_in_accessible_catalog'
  })
})

export const MOCK_CODEX_CATALOG = Object.freeze({
  data: Object.freeze([
    Object.freeze({id: DEFAULT_MODEL, model: DEFAULT_MODEL, isDefault: true}),
    Object.freeze({id: SECOND_MODEL, model: SECOND_MODEL, isDefault: false})
  ]),
  nextCursor: null
})

export const PAGINATED_CODEX_CATALOG = Object.freeze([
  Object.freeze({
    data: Object.freeze([Object.freeze({id: DEFAULT_MODEL, model: DEFAULT_MODEL, isDefault: true})]),
    nextCursor: 'cursor-page-2'
  }),
  Object.freeze({
    data: Object.freeze([Object.freeze({id: SECOND_MODEL, model: SECOND_MODEL, isDefault: false})]),
    nextCursor: null
  })
])

export function canonicalPath(file) {
  try { return realpathSync(file) } catch { return file }
}

export function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const left = canonicalPath(a), right = canonicalPath(b)
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

export function resolveEffectiveTarget(file, env = {}) {
  if (typeof file !== 'string' || !file.trim()) return null
  const isRegular = p => {
    try { return existsSync(p) && lstatSync(p).isFile() } catch { return false }
  }
  if (isAbsolute(file) || file.includes('/') || file.includes('\\')) {
    return isRegular(file) ? canonicalPath(file) : null
  }
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  const exts = process.platform === 'win32'
    ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)]
    : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const name = ext && file.toLowerCase().endsWith(ext.toLowerCase()) ? file : file + ext
      const candidate = join(dir, name)
      if (isRegular(candidate)) return canonicalPath(candidate)
    }
  }
  return null
}

// Create inert stub CLI files in temp paths with spaces, Unicode and real Chinese dirs.
export function createCliFixture(client = 'codex') {
  const root = mkdtempSync(join(tmpdir(), 'sfw cli 测试 '))
  const desktopDir = join(root, 'Desktop CLI café α 中文目录')
  const legacyDir = join(root, 'Legacy CLI résumé Ω 旧版目录')
  const substituteDir = join(root, 'Substitute CLI 副本 β')
  for (const dir of [desktopDir, legacyDir, substituteDir]) mkdirSync(dir, {recursive: true, mode: 0o700})

  const name = cliFileName(client)
  const desktopPath = join(desktopDir, name)
  const legacyPath = join(legacyDir, name)
  const substitutePath = join(substituteDir, name)
  const desktopBytes = Buffer.from('SFW-INERT-CLI-DESKTOP-TARGET-001\n', 'utf8')
  const legacyBytes = Buffer.from('SFW-INERT-CLI-LEGACY-TARGET-002\n', 'utf8')
  const writeBin = (file, bytes) => {
    writeFileSync(file, bytes, {mode: 0o700})
    if (process.platform !== 'win32') chmodSync(file, 0o755)
  }
  writeBin(desktopPath, desktopBytes)
  writeBin(legacyPath, legacyBytes)
  writeBin(substitutePath, desktopBytes)

  const desktopSha = sha256(desktopBytes)
  const legacySha = sha256(legacyBytes)
  const schemaFile = join(root, 'turn schema 架构.json')
  writeFileSync(schemaFile, '{"type":"object"}\n', {mode: 0o600})

  const winExt = process.platform === 'win32' ? {PATHEXT: '.EXE;.CMD;.BAT'} : {}
  const makeEnv = dirs => Object.freeze({PATH: dirs.join(delimiter), ...winExt})
  const bootEnv = makeEnv([desktopDir, legacyDir])
  const handoffEnv = makeEnv([legacyDir, desktopDir])
  const substituteEnv = makeEnv([substituteDir, desktopDir])
  const substituteOnlyEnv = makeEnv([substituteDir, legacyDir])

  const makePin = (overrides = {}) => Object.freeze({
    client,
    file: canonicalPath(desktopPath),
    sha256: desktopSha,
    source: 'path',
    version: FIXTURE_VERSION,
    mode: 'catalog-default',
    requestedModel: 'unknown',
    catalogDefault: DEFAULT_MODEL,
    effectiveModel: DEFAULT_MODEL,
    serviceModel: 'unknown',
    accountDigest: sha256(JSON.stringify({
      v: 1,
      client,
      identity: {email: DEFAULT_ACCOUNT.email, kind: DEFAULT_ACCOUNT.type}
    })),
    evidence: Object.freeze({
      binary: 'path',
      version: '--version',
      account: 'account/read',
      catalog: 'model/list',
      catalogDefault: 'unique-default',
      quota: 'account/rateLimits/read'
    }),
    ...overrides
  })
  const approvedSpec = Object.freeze({client, pin: makePin()})

  return {
    root, client, desktopDir, legacyDir, substituteDir,
    desktopPath, legacyPath, substitutePath,
    desktopSha, legacySha, schemaFile,
    bootEnv, handoffEnv, substituteEnv, substituteOnlyEnv,
    makePin, approvedSpec,
    tamperDesktop() {
      const altered = Buffer.concat([desktopBytes, Buffer.from('TAMPERED\n', 'utf8')])
      writeBin(desktopPath, altered)
      return sha256(altered)
    },
    restoreDesktop() { writeBin(desktopPath, desktopBytes) },
    removeDesktop() { if (existsSync(desktopPath)) unlinkSync(desktopPath) },
    labelTarget(resolved) {
      if (!resolved) return 'none'
      if (samePath(resolved, desktopPath)) return 'desktop'
      if (samePath(resolved, legacyPath)) return 'legacy'
      if (samePath(resolved, substitutePath)) return 'substitute'
      return 'other'
    },
    cleanup() { rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}) }
  }
}

// Pure in-memory probe of whether membership enforces spec.pin without spawning.
export function supportsPinning(cli) {
  try {
    const cmd = membership.commandFor(cli.approvedSpec, cli.schemaFile, 'probe', {env: cli.handoffEnv})
    if (!isAbsolute(cmd.file) || !samePath(cmd.file, cli.desktopPath)) return false
    const badPin = cli.makePin({sha256: '0'.repeat(64)})
    try {
      membership.commandFor({client: cli.client, pin: badPin}, cli.schemaFile, 'probe', {env: cli.handoffEnv})
      return false
    } catch {
      return true
    }
  } catch {
    return false
  }
}

// In-memory stub probes for inspectReady(spec, env, probes); never spawns OS binaries.
export function createStubProbes({
  version = FIXTURE_VERSION,
  versionError = null,
  loginStdout = 'Logged in using ChatGPT\n',
  loginError = null,
  account = DEFAULT_ACCOUNT,
  accountError = null,
  catalog = MOCK_CODEX_CATALOG,
  catalogPages = null,
  catalogError = null,
  rateLimits = {planType: 'pro', limitId: 'codex', primary: {usedPercent: 12}, secondary: {usedPercent: 4}},
  rateLimitsError = null
} = {}) {
  const execCalls = []
  const spawnCalls = []
  const rpcMethods = []
  const rpcCalls = []

  function execFile(file, args = [], options = {}, cb) {
    if (typeof options === 'function') { cb = options; options = {} }
    execCalls.push({file, args: [...args], envKeys: Object.keys(options?.env ?? {})})
    const finish = async () => {
      if (args.includes('--version')) {
        if (versionError) throw versionError
        return {stdout: `${version}\n`, stderr: ''}
      }
      if (args[0] === 'login' && args[1] === 'status') {
        if (loginError) throw loginError
        return {stdout: loginStdout, stderr: ''}
      }
      throw Object.assign(new Error('Unexpected stub execFile args'), {args})
    }
    const promise = finish()
    if (typeof cb === 'function') {
      promise.then(r => cb(null, r.stdout, r.stderr), err => cb(err))
      return
    }
    return promise
  }

  function pageFor(cursor) {
    if (!catalogPages) return catalog
    if (!cursor) return catalogPages[0]
    const idx = catalogPages.findIndex(p => p.nextCursor === cursor)
    return idx >= 0 && catalogPages[idx + 1] ? catalogPages[idx + 1] : {data: [], nextCursor: null}
  }

  function spawn(file, args = [], options = {}) {
    spawnCalls.push({file, args: [...args], envKeys: Object.keys(options?.env ?? {})})
    const child = new EventEmitter()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const stdin = new PassThrough()
    let buffer = ''
    const reply = obj => stdout.write(JSON.stringify(obj) + '\n')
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
          reply({id: msg.id, result: {userAgent: 'sfw-stub'}})
        } else if (msg.method === 'account/read') {
          if (accountError) reply({id: msg.id, error: accountError})
          else reply({id: msg.id, result: account ? {...account, account} : {}})
        } else if (msg.method === 'account/rateLimits/read') {
          if (rateLimitsError) reply({id: msg.id, error: rateLimitsError})
          else reply({id: msg.id, result: {rateLimits}})
        } else if (msg.method === 'model/list') {
          if (catalogError) reply({id: msg.id, error: catalogError})
          else reply({id: msg.id, result: pageFor(msg.params?.cursor ?? null)})
        } else {
          reply({id: msg.id, error: {code: -32601, message: 'Unexpected RPC method: ' + msg.method}})
        }
      }
    })
    child.stdin = stdin
    child.stdout = stdout
    child.stderr = stderr
    child.kill = () => {
      stdout.end()
      stderr.end()
      stdin.end()
      child.emit('close', 0)
    }
    return child
  }

  return {execFile, spawn, execCalls, spawnCalls, rpcMethods, rpcCalls}
}

export function allProbesTarget(probes, expectedPath) {
  return probes.execCalls.length >= 1 &&
    probes.spawnCalls.length >= 1 &&
    probes.execCalls.every(c => samePath(c.file, expectedPath)) &&
    probes.spawnCalls.every(c => samePath(c.file, expectedPath))
}

export function buildCodexStream(kind, {threadId = 'thr-sfw-001', challenge = 'CHALLENGE', turnStarted = true} = {}) {
  const lines = []
  const push = obj => lines.push(JSON.stringify(obj))
  const wrapped = JSON.stringify(SERVICE_MODEL_UNAVAILABLE_PAYLOAD)
  push({type: 'thread.started', thread_id: threadId})
  if (turnStarted) push({type: 'turn.started'})
  switch (kind) {
    case 'direct-model-unavailable':
      push(SERVICE_MODEL_UNAVAILABLE_PAYLOAD)
      push({type: 'turn.failed', status: 400, error: {...SERVICE_MODEL_UNAVAILABLE_PAYLOAD.error}})
      break
    case 'wrapped-model-unavailable':
      push({type: 'error', message: wrapped})
      push({type: 'turn.failed', error: {message: wrapped}})
      break
    case 'http-400-alone':
      push({type: 'error', status: 400, error: {type: 'invalid_request_error', message: 'malformed parameter', code: 'invalid_value'}})
      push({type: 'turn.failed', status: 400, error: {type: 'invalid_request_error', message: 'malformed parameter', code: 'invalid_value'}})
      break
    case 'free-text-keywords':
      push({type: 'error', message: 'plain failure mentioning model_not_found and model_not_in_accessible_catalog and not supported when using Codex with a ChatGPT account'})
      push({type: 'turn.failed', error: {message: 'free text with model_not_found and unsupported model keywords'}})
      break
    case 'conflicting-failures':
      push(SERVICE_MODEL_UNAVAILABLE_PAYLOAD)
      push({type: 'turn.failed', status: 503, error: {type: 'server_error', message: 'upstream gateway reset', code: 'network_error'}})
      break
    case 'incomplete-stream':
      push(SERVICE_MODEL_UNAVAILABLE_PAYLOAD)
      break
    case 'quota-429':
      push({type: 'error', status: 429, error: {type: 'insufficient_quota', message: 'You exceeded your current quota', code: 'rate_limit_exceeded'}})
      push({type: 'turn.failed', status: 429, error: {type: 'insufficient_quota', message: 'You exceeded your current quota', code: 'rate_limit_exceeded'}})
      break
    case 'network':
      push({type: 'error', status: 503, error: {type: 'server_error', message: 'ECONNRESET upstream network reset', code: 'network_error'}})
      push({type: 'turn.failed', error: {message: 'network connection reset by peer'}})
      break
    case 'success-with-error-json': {
      const answer = JSON.stringify({
        challenge,
        hold: '',
        data: {note: 'Embedded service error JSON in final text', rawError: wrapped},
        files: []
      })
      push({type: 'item.completed', item: {type: 'agent_message', phase: 'final_answer', text: answer}})
      push({type: 'turn.completed'})
      break
    }
    case 'author-refusal-completed': {
      const answer = JSON.stringify({
        challenge,
        hold: 'Author refusal: request declined; notes mention model_not_found.',
        data: {},
        files: []
      })
      push({type: 'item.completed', item: {type: 'agent_message', phase: 'final_answer', text: answer}})
      push({type: 'turn.completed'})
      break
    }
    case 'author-refusal-failed':
      push({type: 'error', status: 400, error: {type: 'invalid_request_error', message: 'author refusal: content policy declined', code: 'content_policy_violation'}})
      push({type: 'turn.failed', status: 400, error: {type: 'invalid_request_error', message: 'author refusal: content policy declined', code: 'content_policy_violation'}})
      break
    default:
      throw new Error('Unknown Codex stream fixture kind: ' + kind)
  }
  return lines.join('\n') + '\n'
}

export function readLedger(file) {
  if (!file || !existsSync(file)) return []
  const text = readFileSync(file, 'utf8').trim()
  return text ? text.split(/\r?\n/).map(line => JSON.parse(line)) : []
}

export function inspectMockCatalog(catalog, spec) {
  if (typeof membership.checkCodexModel === 'function') {
    try {
      membership.checkCodexModel(catalog, spec.model)
      return {eligible: true, client: spec.client, model: spec.model, executionVerified: false}
    } catch (e) {
      return {eligible: false, client: spec.client, model: spec.model, code: 'model-unavailable', executionVerified: false, reason: e.message}
    }
  }
  const entries = Array.isArray(catalog) ? catalog : (catalog?.data ?? catalog?.models ?? [])
  const found = entries.some(item => (typeof item === 'string' ? item : item?.id ?? item?.model ?? item?.slug) === spec.model)
  return found
    ? {eligible: true, client: spec.client, model: spec.model, executionVerified: false}
    : {eligible: false, client: spec.client, model: spec.model, code: 'model-unavailable', executionVerified: false, reason: 'Pinned Codex model unavailable'}
}

export function attachSyntheticHost({db, turnsRoot, spec, now, inspect, command}) {
  const waiters = new Set()
  const pulse = () => { for (const fn of waiters) fn() }
  let peerSends = 0, preflightChecks = 0, commandCalls = 0
  const peerPort = {
    notify() {
      peerSends++
      return {type: 'delivered', id: key(), triggerAt: now()}
    },
    read() { return null }
  }
  const hostPort = memberPort({
    db,
    root: turnsRoot,
    spec,
    now,
    onChange: (_ticket, source) => {
      if (source === 'closed' || source === 'absent' || source === 'output') pulse()
    }
  }, {
    fixture: true,
    inspect: async s => { preflightChecks++; return inspect(s) },
    command: (s, schemaFile, stdin) => { commandCalls++; return command(s, schemaFile, stdin) }
  })
  const errors = []
  const driver = researchDriver(db, {codex: hostPort, 'peer-mock': peerPort}, {
    now,
    onError: e => errors.push(e.message)
  })
  async function waitForClose(offer) {
    const doneFile = join(turnsRoot, offer, 'closed')
    const absentFile = join(turnsRoot, offer, 'not-started')
    const limit = Date.now() + 10000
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
  return {
    hostPort, driver, errors, settle,
    metrics: () => ({peerSends, preflightChecks, commandCalls})
  }
}

export function snapshotLedger(db, status, {expectedStream = null, threadId = null} = {}) {
  let auditOk = false, audit = null
  try { audit = db.audit(); auditOk = true } catch { auditOk = false }
  const allJobs = audit ? [...audit.jobs, audit.current].filter(Boolean) : []
  const hostJobs = allJobs.filter(j => j.stage === 'hostCheck')
  const firstJob = hostJobs[0] ?? null
  const rawBytes = firstJob?.failure?.sha256 ? db.bytes(firstJob.failure.sha256) : null
  const rawText = rawBytes ? rawBytes.toString('utf8') : ''
  return {
    mode: status.mode,
    holdReason: status.hold ?? null,
    recheckDue: status.recheckDue,
    durableAttempts: hostJobs.length,
    currentJobAttempt: audit?.current?.header?.attempt ?? null,
    currentJobStage: audit?.current?.stage ?? null,
    firstFailureKind: firstJob?.failure?.kind ?? null,
    rawStreamPreserved: expectedStream !== null ? rawText === expectedStream : null,
    rawStreamBytes: rawBytes?.length ?? 0,
    rawStreamHasTurnStarted: rawText.includes('"thread.started"') && rawText.includes('"turn.started"'),
    claimPreserved: Boolean(firstJob?.claim?.offer && !firstJob.offers?.[0]?.closed),
    offerClosedReason: firstJob?.offers?.[0]?.closed ?? null,
    executionStartRecorded: threadId ? Boolean(firstJob?.execution?.id === threadId) : false,
    counts: {
      pickups: status.counts.pickups,
      executions: status.counts.executions,
      timedStarts: status.counts.timedStarts,
      interruptions: status.counts.interruptions
    },
    memberExecutions: Object.values(status.memberEvidence).reduce((a, b) => a + b, 0),
    auditOk
  }
}

async function runSeparateRestartChild(root, config) {
  const cfgPath = join(root, 'restart-config.json')
  writeFileSync(cfgPath, JSON.stringify(config), {mode: 0o600})
  const {stdout} = await runChild(process.execPath, [restartScript, cfgPath], {
    windowsHide: true,
    timeout: 20000,
    maxBuffer: 2 * 1024 * 1024
  })
  return JSON.parse(stdout)
}

export async function runModelFailureScenario({
  scenario = 'direct-model-unavailable',
  clockJumps = CLOCK_JUMPS_MS,
  model = MISSING_MODEL
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sfw a2 '))
  const dbPath = join(root, 'study.wake.sqlite')
  const turnsRoot = join(root, 'turns')
  const ledgerFile = join(root, 'invocations.ndjson')
  const threadId = 'thr-sfw-' + scenario.replace(/[^a-z0-9]/gi, '-').slice(0, 24) + '-1'
  let clock = 1_700_000_000_000
  const deadline = clock + 8 * 3600000
  const now = () => clock
  const ref = {project: 'SfwModelHold', run: key()}
  let callSeq = 0
  let db = openResearch(dbPath, ref, {policy: reproducible, now})
  let active = null
  try {
    db.start(settings(now(), {
      routes: {host: ['codex'], peer: ['peer-mock']},
      cap: 2,
      deadline,
      pickupMs: 20000,
      recoveryMs: 30000
    }))
    active = attachSyntheticHost({
      db, turnsRoot, spec: {client: 'codex', model}, now,
      inspect: () => ({eligible: true}),
      command: (_spec, _schemaFile, stdin) => {
        const id = ++callSeq === 1 ? threadId : threadId + '-r' + callSeq
        return {file: process.execPath, args: [fakeCodexScript, scenario, ledgerFile, id, '1'], stdin}
      }
    })
    const afterFirst = await active.settle()
    const jumpSnapshots = []
    for (const jumpMs of clockJumps) {
      clock += jumpMs
      const st = await active.settle()
      jumpSnapshots.push({jumpMs, mode: st.mode, invocations: readLedger(ledgerFile).length, attempts: st.attempts})
    }
    const modeAfterClockJumps = jumpSnapshots.at(-1)?.mode ?? afterFirst.mode
    const initialMetrics = active.metrics()
    const initialErrors = [...active.errors]
    active.hostPort.stop()
    active = null
    db.close()

    const restarted = await runSeparateRestartChild(root, {
      kind: 'model-failure',
      dbPath, turnsRoot, ledgerFile, ref,
      clock,
      restartJumpMs: RESTART_JUMP_MS,
      expiryClock: deadline + 60000,
      scenario, threadId, callSeqStart: callSeq, model
    })
    const invocations = readLedger(ledgerFile)
    const afterRestart = restarted.afterRestart
    const afterExpiry = restarted.afterExpiry
    const expectedStream = buildCodexStream(scenario, {threadId})
    return {
      scenario,
      threadId,
      terminalFailureClassification: membership.terminalFailure('codex', expectedStream, 1, ''),
      modeAfterFirstAttempt: afterFirst.mode,
      modeAfterClockJumps,
      modeAfterRestart: afterRestart.mode,
      modeAfterExpiry: afterExpiry.mode,
      restartSeparateProcess: restarted.pid !== process.pid,
      holdReason: afterRestart.holdReason,
      recheckDue: afterRestart.recheckDue,
      actualInvocations: invocations.length,
      retriesSpawned: Math.max(0, invocations.length - 1),
      durableAttempts: afterRestart.durableAttempts,
      pendingAttemptsReserved: Math.max(0, afterRestart.durableAttempts - invocations.length),
      preflightChecks: initialMetrics.preflightChecks + restarted.metricsAfterRestart.preflightChecks,
      peerSends: initialMetrics.peerSends + restarted.metricsAfterRestart.peerSends,
      postExpirySpawns: restarted.postExpiryDelta.commandCalls,
      postExpiryPreflights: restarted.postExpiryDelta.preflightChecks,
      postExpiryPeerSends: restarted.postExpiryDelta.peerSends,
      currentJobAttempt: afterRestart.currentJobAttempt,
      currentJobStage: afterRestart.currentJobStage,
      firstFailureKind: afterRestart.firstFailureKind,
      rawStreamPreserved: afterRestart.rawStreamPreserved && afterExpiry.rawStreamPreserved,
      rawStreamBytes: afterRestart.rawStreamBytes,
      rawStreamHasTurnStarted: afterRestart.rawStreamHasTurnStarted,
      claimPreserved: afterRestart.claimPreserved && afterExpiry.claimPreserved,
      offerClosedReason: afterRestart.offerClosedReason,
      executionStartRecorded: afterRestart.executionStartRecorded && afterExpiry.executionStartRecorded,
      counts: afterRestart.counts,
      jumpSnapshots,
      errors: [...initialErrors, ...restarted.errors],
      auditOk: afterRestart.auditOk,
      auditOkAfterExpiry: afterExpiry.auditOk,
      memberExecutions: afterExpiry.memberExecutions
    }
  } finally {
    active?.hostPort.stop()
    if (db && !db.closed) db.close()
    rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 50})
  }
}

export async function runPreflightUnavailableScenario({
  model = MISSING_MODEL,
  catalog = MOCK_CODEX_CATALOG,
  clockJumps = CLOCK_JUMPS_MS
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sfw a3 '))
  const dbPath = join(root, 'study.wake.sqlite')
  const turnsRoot = join(root, 'turns')
  let clock = 1_700_000_000_000
  const deadline = clock + 8 * 3600000
  const now = () => clock
  const ref = {project: 'SfwPreflight', run: key()}
  let db = openResearch(dbPath, ref, {policy: reproducible, now})
  let active = null
  try {
    db.start(settings(now(), {
      routes: {host: ['codex'], peer: ['peer-mock']},
      cap: 2,
      deadline,
      pickupMs: 20000,
      recoveryMs: 30000
    }))
    active = attachSyntheticHost({
      db, turnsRoot, spec: {client: 'codex', model}, now,
      inspect: spec => inspectMockCatalog(catalog, spec),
      command: () => { throw new Error('Unexpected turn after unavailable model preflight') }
    })
    const afterPreflight = await active.driver.wake()
    let lastStatus = afterPreflight
    for (const jumpMs of clockJumps) {
      clock += jumpMs
      lastStatus = await active.driver.wake()
    }
    const initialMetrics = active.metrics()
    const initialErrors = [...active.errors]
    active.hostPort.stop()
    active = null
    db.close()

    const restarted = await runSeparateRestartChild(root, {
      kind: 'preflight-unavailable',
      dbPath, turnsRoot, ref,
      clock,
      restartJumpMs: RESTART_JUMP_MS,
      expiryClock: deadline + 60000,
      model, catalog
    })
    return {
      model,
      checkCodexModelAvailable: typeof membership.checkCodexModel === 'function',
      modeAfterPreflight: afterPreflight.mode,
      modeAfterClockJumps: lastStatus.mode,
      modeAfterRestart: restarted.afterRestart.mode,
      modeAfterExpiry: restarted.afterExpiry.mode,
      restartSeparateProcess: restarted.pid !== process.pid,
      holdReason: restarted.afterRestart.holdReason,
      preflightChecks: initialMetrics.preflightChecks + restarted.metricsAfterRestart.preflightChecks,
      actualTurnInvocations: initialMetrics.commandCalls + restarted.metricsAfterRestart.commandCalls,
      peerSends: initialMetrics.peerSends + restarted.metricsAfterRestart.peerSends,
      postExpiryPreflights: restarted.postExpiryDelta.preflightChecks,
      postExpiryTurnInvocations: restarted.postExpiryDelta.commandCalls,
      postExpiryPeerSends: restarted.postExpiryDelta.peerSends,
      pickups: restarted.afterRestart.counts.pickups,
      executions: restarted.afterRestart.counts.executions,
      errors: [...initialErrors, ...restarted.errors],
      auditOk: restarted.afterRestart.auditOk,
      auditOkAfterExpiry: restarted.afterExpiry.auditOk,
      memberExecutions: restarted.afterExpiry.memberExecutions
    }
  } finally {
    active?.hostPort.stop()
    if (db && !db.closed) db.close()
    rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 50})
  }
}

export function assertNoSensitivePaths(report, extraSecrets = []) {
  const serialized = JSON.stringify(report)
  const candidates = [tmpdir(), process.cwd(), DEFAULT_ACCOUNT.email, ALT_ACCOUNT.email, ...extraSecrets].filter(Boolean)
  for (const raw of candidates) {
    const normalized = raw.replaceAll('\\', '/')
    if (serialized.includes(raw) || serialized.includes(normalized)) {
      throw new Error('Sensitive local path or account detail leaked into output')
    }
  }
  return report
}
