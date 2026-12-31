// Offline P0 regression tests for client pinning (A1), terminal model-unavailable
// holding across restart & expiry (A2), and negative controls / preflight (A3).
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import * as membership from '../tools/membership.mjs'
import {checkBindings} from '../tools/study-bindings.mjs'
import {sha256} from '../src/research/files.mjs'
import {
  ALT_ACCOUNT,
  ALT_MODEL,
  CLOCK_JUMPS_MS,
  DEFAULT_MODEL,
  MISSING_MODEL,
  MOCK_CODEX_CATALOG,
  PAGINATED_CODEX_CATALOG,
  SECOND_MODEL,
  allProbesTarget,
  buildCodexStream,
  createCliFixture,
  createStubProbes,
  resolveEffectiveTarget,
  runModelFailureScenario,
  runPreflightUnavailableScenario,
  samePath,
  supportsPinning
} from './sfw-client-fixture.mjs'

function requirePinApi(cli) {
  assert.equal(supportsPinning(cli), true,
    'Expected commandFor(spec.pin) and inspectReady(spec, env, probes) pinning support')
}

function assertPinShape(pin, cli, {
  mode = 'catalog-default',
  requestedModel = 'unknown',
  effectiveModel = DEFAULT_MODEL,
  catalogDefault = DEFAULT_MODEL
} = {}) {
  assert.ok(pin && typeof pin === 'object', 'Expected structured pin object')
  assert.equal(pin.client, 'codex')
  assert.equal(isAbsolute(pin.file), true)
  assert.ok(samePath(pin.file, cli.desktopPath))
  assert.equal(pin.sha256, cli.desktopSha)
  assert.ok(typeof pin.source === 'string' && pin.source.length > 0)
  assert.ok(typeof pin.version === 'string' && pin.version.includes('0.99.0-fixture'))
  assert.equal(pin.mode, mode)
  assert.ok(['catalog-default', 'explicit'].includes(pin.mode))
  assert.equal(pin.requestedModel, requestedModel)
  assert.equal(pin.catalogDefault, catalogDefault)
  assert.equal(pin.effectiveModel, effectiveModel)
  assert.equal(pin.serviceModel, 'unknown', 'Preflight must never claim an observed serviceModel')
  assert.match(pin.accountDigest, /^[a-f0-9]{64}$/)
  assert.ok(pin.evidence && typeof pin.evidence === 'object')
  assert.ok(!JSON.stringify(pin).includes('owner@example.invalid'), 'Raw email must not appear in pin')
}

test('A1: unpinned PATH drifts (control), while positive identity pin holds across PATH flip and Unicode/Chinese dirs', async t => {
  const cli = createCliFixture('codex')
  t.after(() => cli.cleanup())

  assert.notEqual(cli.desktopSha, cli.legacySha)
  assert.match(cli.desktopPath, /Desktop CLI café α 中文目录/)
  assert.match(cli.legacyPath, /Legacy CLI résumé Ω 旧版目录/)

  // Control demonstration only: resolve basename in-memory, never launch.
  const unqBoot = resolveEffectiveTarget(membership.commandFor({client: 'codex'}, cli.schemaFile, 'boot', {env: cli.bootEnv}).file, cli.bootEnv)
  const unqHandoff = resolveEffectiveTarget(membership.commandFor({client: 'codex'}, cli.schemaFile, 'handoff', {env: cli.handoffEnv}).file, cli.handoffEnv)
  assert.ok(samePath(unqBoot, cli.desktopPath))
  assert.ok(samePath(unqHandoff, cli.legacyPath))
  assert.throws(
    () => membership.commandFor({client: 'codex'}, cli.schemaFile, 'unpinned', {env: cli.handoffEnv, requirePin: true}),
    err => err?.code === 'client-drift'
  )

  requirePinApi(cli)
  const bootProbes = createStubProbes()
  const ready = await membership.inspectReady({client: 'codex'}, cli.bootEnv, bootProbes)
  assert.equal(ready.eligible, true)
  assertPinShape(ready.pin, cli)
  assert.equal(allProbesTarget(bootProbes, cli.desktopPath), true)
  assert.ok(bootProbes.rpcMethods.includes('account/read'))
  assert.ok(bootProbes.rpcMethods.includes('model/list'))
  assert.ok(!bootProbes.rpcMethods.includes('thread/start') && !bootProbes.rpcMethods.includes('turn/start'))

  // Subsequent spec.pin stays pinned on desktop CLI even after PATH flips.
  const pinnedSpec = {client: 'codex', pin: ready.pin}
  const cmd = membership.commandFor(pinnedSpec, cli.schemaFile, 'handoff', {env: cli.handoffEnv})
  assert.equal(isAbsolute(cmd.file), true)
  assert.ok(samePath(cmd.file, cli.desktopPath))
  assert.equal(sha256(readFileSync(cmd.file)), cli.desktopSha)

  const handoffProbes = createStubProbes()
  const rechecked = await membership.inspectReady(pinnedSpec, cli.handoffEnv, handoffProbes)
  assert.equal(rechecked.eligible, true)
  assertPinShape(rechecked.pin, cli)
  assert.equal(allProbesTarget(handoffProbes, cli.desktopPath), true)
})

test('A1: paginated catalogs, explicit missing model, dropped default, and account change', async t => {
  const cli = createCliFixture('codex')
  t.after(() => cli.cleanup())
  requirePinApi(cli)

  // Paginated catalog finds SECOND_MODEL on page 2.
  const pageProbes = createStubProbes({catalogPages: PAGINATED_CODEX_CATALOG})
  const paged = await membership.inspectReady({client: 'codex', model: SECOND_MODEL}, cli.bootEnv, pageProbes)
  assert.equal(paged.eligible, true)
  assertPinShape(paged.pin, cli, {mode: 'explicit', requestedModel: SECOND_MODEL, effectiveModel: SECOND_MODEL})
  assert.equal(allProbesTarget(pageProbes, cli.desktopPath), true)
  assert.ok(pageProbes.rpcCalls.some(c => c.method === 'model/list' && c.params?.cursor === 'cursor-page-2'))

  // Explicit missing model -> model-unavailable, zero turns.
  const missProbes = createStubProbes()
  const missing = await membership.inspectReady({client: 'codex', model: MISSING_MODEL}, cli.bootEnv, missProbes)
  assert.equal(missing.eligible, false)
  assert.equal(missing.code, 'model-unavailable')
  assert.equal(allProbesTarget(missProbes, cli.desktopPath), true)
  assert.ok(!missProbes.rpcMethods.includes('thread/start') && !missProbes.rpcMethods.includes('turn/start'))

  // Establish baseline pin, then test dropped default and account change.
  const base = await membership.inspectReady({client: 'codex'}, cli.bootEnv, createStubProbes())
  assert.equal(base.eligible, true)

  const droppedCatalog = {data: [{id: ALT_MODEL, model: ALT_MODEL, isDefault: true}], nextCursor: null}
  const dropped = await membership.inspectReady({client: 'codex', pin: base.pin}, cli.handoffEnv, createStubProbes({catalog: droppedCatalog}))
  assert.equal(dropped.eligible, false)
  assert.ok(['model-unavailable', 'client-drift'].includes(dropped.code))

  const changedAccount = await membership.inspectReady({client: 'codex', pin: base.pin}, cli.handoffEnv, createStubProbes({account: ALT_ACCOUNT}))
  assert.equal(changedAccount.eligible, false)
  assert.equal(changedAccount.code, 'client-drift')

  const apiKeyAuth = await membership.inspectReady({client: 'codex'}, cli.bootEnv, createStubProbes({account: {type: 'api_key', email: 'owner@example.invalid'}}))
  assert.equal(apiKeyAuth.eligible, false)
})

test('A1: tamper, missing solid binding, same-byte path substitution, and unknown probe failure fence before external calls', async t => {
  const cli = createCliFixture('codex')
  t.after(() => cli.cleanup())
  requirePinApi(cli)

  // Tamper: modified bytes must fence before any probe or command.
  cli.tamperDesktop()
  assert.throws(() => membership.commandFor(cli.approvedSpec, cli.schemaFile, 'tampered', {env: cli.handoffEnv}))
  const tamperProbes = createStubProbes()
  const tampered = await membership.inspectReady(cli.approvedSpec, cli.handoffEnv, tamperProbes)
  assert.equal(tampered.eligible, false)
  assert.equal(tampered.code, 'client-drift')
  assert.equal(tamperProbes.execCalls.length + tamperProbes.spawnCalls.length, 0)
  cli.restoreDesktop()

  // Same-byte path substitution: identical sha256 at another path must not substitute.
  const subCmd = membership.commandFor(cli.approvedSpec, cli.schemaFile, 'sub', {env: cli.substituteEnv})
  assert.ok(samePath(subCmd.file, cli.desktopPath))
  cli.removeDesktop()
  assert.throws(() => membership.commandFor(cli.approvedSpec, cli.schemaFile, 'sub-missing', {env: cli.substituteOnlyEnv}))
  const subProbes = createStubProbes()
  const subRes = await membership.inspectReady(cli.approvedSpec, cli.substituteOnlyEnv, subProbes)
  assert.equal(subRes.eligible, false)
  assert.equal(subRes.code, 'client-drift')
  assert.equal(subProbes.execCalls.length + subProbes.spawnCalls.length, 0)
  cli.restoreDesktop()

  // Missing solid binding: incomplete or malformed pin/executable rejected by commandFor, inspectReady, checkBindings.
  const peer = {client: 'agy', model: 'gemini-4-neon-high'}
  assert.doesNotThrow(() => checkBindings([{client: 'codex', executable: cli.desktopPath, executableSha256: cli.desktopSha}, peer], 'SfwPin'))
  for (const badExec of [
    {client: 'codex', executable: 'codex.exe', executableSha256: cli.desktopSha},
    {client: 'codex', executable: cli.desktopPath, executableSha256: 'not-a-sha256'},
    {client: 'codex', executableSha256: cli.desktopSha},
    {client: 'codex', executable: cli.desktopPath}
  ]) {
    assert.throws(() => checkBindings([badExec, peer], 'SfwPin'))
  }
  for (const badPin of [
    {...cli.makePin(), file: 'codex.exe'},
    {...cli.makePin(), sha256: 'not-a-sha256'},
    {client: 'codex', sha256: cli.desktopSha},
    {client: 'codex', file: cli.desktopPath}
  ]) {
    assert.throws(() => membership.commandFor({client: 'codex', pin: badPin}, cli.schemaFile, 'bad', {env: cli.bootEnv}))
    const p = createStubProbes()
    const res = await membership.inspectReady({client: 'codex', pin: badPin}, cli.bootEnv, p)
    assert.equal(res.eligible, false)
    assert.equal(res.code, 'client-drift')
    assert.equal(p.execCalls.length + p.spawnCalls.length, 0)
  }

  // Unknown / unverifiable catalog or account failure -> ineligible, zero turns.
  const errProbes = createStubProbes({catalogError: {code: -32000, message: 'catalog unavailable'}})
  const unknown = await membership.inspectReady({client: 'codex'}, cli.bootEnv, errProbes)
  assert.equal(unknown.eligible, false)
  assert.ok(!errProbes.rpcMethods.includes('thread/start') && !errProbes.rpcMethods.includes('turn/start'))
})

test('A2: terminalFailure classifies direct, wrapped, and pre-turn model_not_found as model-unavailable', () => {
  for (const [kind, turnStarted] of [
    ['direct-model-unavailable', true],
    ['wrapped-model-unavailable', true],
    ['direct-model-unavailable', false]
  ]) {
    const stream = buildCodexStream(kind, {threadId: `thr-${kind}-${turnStarted}`, turnStarted})
    assert.equal(membership.terminalFailure('codex', stream, 1, ''), 'model-unavailable')
  }
})

for (const scenario of ['direct-model-unavailable', 'wrapped-model-unavailable']) {
  test(`A2: ${scenario} holds on attempt 1 across clock jumps, separate-process restart, and grant expiry`, async () => {
    const obs = await runModelFailureScenario({scenario, clockJumps: CLOCK_JUMPS_MS})

    assert.equal(obs.restartSeparateProcess, true, 'Restart check must execute in a separate Node child process')
    assert.equal(obs.memberExecutions, 0)
    assert.equal(obs.modeAfterFirstAttempt, 'HOLD')
    assert.equal(obs.modeAfterClockJumps, 'HOLD')
    assert.equal(obs.modeAfterRestart, 'HOLD')
    assert.equal(obs.modeAfterExpiry, 'EXPIRED', 'Ordinary EXPIRED must take precedence past grant deadline')
    assert.equal(obs.recheckDue, false)
    assert.ok(typeof obs.holdReason === 'string' && obs.holdReason.trim().length > 0)

    assert.equal(obs.actualInvocations, 1)
    assert.equal(obs.retriesSpawned, 0)
    assert.equal(obs.durableAttempts, 1)
    assert.equal(obs.pendingAttemptsReserved, 0)
    assert.equal(obs.preflightChecks, 1)
    assert.equal(obs.peerSends, 0)
    assert.equal(obs.postExpirySpawns, 0)
    assert.equal(obs.postExpiryPreflights, 0)
    assert.equal(obs.postExpiryPeerSends, 0)
    assert.equal(obs.currentJobAttempt, 1)
    assert.equal(obs.firstFailureKind, 'model-unavailable')

    assert.equal(obs.rawStreamPreserved, true)
    assert.equal(obs.rawStreamHasTurnStarted, true)
    assert.equal(obs.claimPreserved, true)
    assert.equal(obs.offerClosedReason, null)
    assert.equal(obs.executionStartRecorded, true)
    assert.equal(obs.counts.executions, 1)
    assert.equal(obs.counts.timedStarts, 0)
    assert.equal(obs.auditOk, true)
    assert.equal(obs.auditOkAfterExpiry, true)
  })
}

test('A3: negative controls distinguish turn-started vs pre-turn and never misclassify as model-unavailable', () => {
  for (const kind of ['http-400-alone', 'free-text-keywords', 'conflicting-failures', 'quota-429', 'network', 'author-refusal-failed']) {
    const started = buildCodexStream(kind, {threadId: 'thr-started-' + kind, turnStarted: true})
    assert.equal(membership.terminalFailure('codex', started, 1, ''), 'failed', `${kind} after turn.started must stay 'failed'`)
  }

  for (const kind of ['http-400-alone', 'quota-429', 'network']) {
    const preTurn = buildCodexStream(kind, {threadId: 'thr-pre-' + kind, turnStarted: false})
    assert.equal(membership.terminalFailure('codex', preTurn, 1, ''), 'not-started', `${kind} before turn.started must be 'not-started'`)
  }

  assert.equal(membership.terminalFailure('codex', buildCodexStream('incomplete-stream', {threadId: 'thr-inc'}), 1, ''), null)

  // Unknown or malformed service streams must never classify as model-unavailable.
  for (const raw of ['{malformed-json\n{"type":"turn.failed"}\n', '"scalar-event"\n', 'not-json-at-all']) {
    assert.equal(membership.terminalFailure('codex', raw, 1, ''), null)
  }
  const missingSubreason = [
    JSON.stringify({type: 'thread.started', thread_id: 'thr-malformed-1'}),
    JSON.stringify({type: 'turn.started'}),
    JSON.stringify({type: 'turn.failed', status: 400, error: {type: 'invalid_request_error', code: 'model_not_found'}})
  ].join('\n') + '\n'
  assert.equal(membership.terminalFailure('codex', missingSubreason, 1, ''), 'failed')
  assert.equal(membership.terminalFailure('unknown-client', missingSubreason, 1, ''), null)

  for (const kind of ['success-with-error-json', 'author-refusal-completed']) {
    const stream = buildCodexStream(kind, {threadId: 'thr-ok-' + kind, challenge: 'CHALLENGE_A3'})
    assert.equal(membership.terminalFailure('codex', stream, 0, ''), null)
    assert.equal(membership.finalEvent('codex', stream)?.id, 'thr-ok-' + kind)
  }
})

test('A3: unavailable model preflight holds with zero turns across clock jumps, separate-process restart, and grant expiry', async () => {
  const obs = await runPreflightUnavailableScenario({
    model: MISSING_MODEL,
    catalog: MOCK_CODEX_CATALOG,
    clockJumps: CLOCK_JUMPS_MS
  })

  assert.equal(obs.restartSeparateProcess, true)
  assert.equal(obs.memberExecutions, 0)
  assert.equal(obs.actualTurnInvocations, 0)
  assert.equal(obs.peerSends, 0)
  assert.equal(obs.pickups, 0)
  assert.equal(obs.executions, 0)
  assert.equal(obs.modeAfterPreflight, 'HOLD')
  assert.equal(obs.modeAfterClockJumps, 'HOLD')
  assert.equal(obs.modeAfterRestart, 'HOLD')
  assert.equal(obs.modeAfterExpiry, 'EXPIRED')
  assert.equal(obs.preflightChecks, 1)
  assert.equal(obs.postExpiryPreflights, 0)
  assert.equal(obs.postExpiryTurnInvocations, 0)
  assert.equal(obs.postExpiryPeerSends, 0)
  assert.equal(obs.auditOk, true)
  assert.equal(obs.auditOkAfterExpiry, true)
})
