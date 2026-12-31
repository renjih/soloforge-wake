// Offline P0 regression tests for AGY read-only identity, version, quota,
// and model-list pinning. Uses inert file fixtures and synthetic exec stubs only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {isAbsolute} from 'node:path'
import * as membership from '../tools/membership.mjs'
import {accountDigestFor, checkAgyModel, validatePinObject} from '../tools/client-pin.mjs'
import {validateClientPin} from '../src/research/client-pin.mjs'
import {createCliFixture, samePath} from './sfw-client-fixture.mjs'

const TARGET_MODEL = 'gemini-4-neon-high'
const ALT_MODEL = 'gemini-4-carbon-med'
const MISSING_MODEL = 'gemini-4-missing'
const OWNER_EMAIL = 'owner@example.invalid'
const OTHER_EMAIL = 'other@example.invalid'
const AGY_VERSION = 'agy 1.4.0-fixture'

const VALID_USAGE = Object.freeze({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {name: 'Gemini', buckets: [{remaining_fraction: 0.75}]}
      ]
    }
  }
})

const VALID_MODELS = `${TARGET_MODEL}   Gemini 4 Neon High\n${ALT_MODEL}  Gemini 4 Carbon Medium\n`
const SIM_TAB_MODEL_A = 'gemini-sim-alpha'
const SIM_TAB_MODEL_B = 'gemini-sim-beta'
const SIM_TAB_MISSING = 'gemini-sim-missing'
const AGY_PROGRESS_STDERR = 'Fetching available models...\n'
const NATIVE_TAB_MODELS_23 = [
  `${SIM_TAB_MODEL_A}\tGemini Sim Alpha`,
  `${SIM_TAB_MODEL_B}\tGemini Sim Beta`,
  ...Array.from({length: 21}, (_, i) => `fake-catalog-${String(i + 3).padStart(2, '0')}\tFake Model ${i + 3}`)
].join('\n') + '\n'

function createAgyProbes({
  loginStdout = `Signed in as ${OWNER_EMAIL} (Google OAuth).\n`,
  loginStderr = '',
  loginError = null,
  versionStdout = `${AGY_VERSION}\n`,
  versionStderr = '',
  versionError = null,
  usage = VALID_USAGE,
  usageStderr = '',
  usageError = null,
  modelsStdout = VALID_MODELS,
  modelsStderr = '',
  modelsError = null
} = {}) {
  const execCalls = []

  async function execFile(file, args = [], options = {}) {
    execCalls.push({
      file,
      args: [...args],
      shell: options?.shell,
      timeout: options?.timeout,
      windowsHide: options?.windowsHide,
      envKeys: Object.keys(options?.env ?? {})
    })
    if (args[0] === 'login' && args[1] === '--status') {
      if (loginError) throw loginError
      return {stdout: loginStdout, stderr: loginStderr}
    }
    if (args.length === 1 && args[0] === '--version') {
      if (versionError) throw versionError
      return {stdout: versionStdout, stderr: versionStderr}
    }
    if (args[0] === 'usage' && args[1] === '--json') {
      if (usageError) throw usageError
      const stdout = typeof usage === 'string' ? usage : JSON.stringify(usage)
      return {stdout, stderr: usageStderr}
    }
    if (args.length === 1 && args[0] === 'models') {
      if (modelsError) throw modelsError
      return {stdout: modelsStdout, stderr: modelsStderr}
    }
    throw Object.assign(new Error('Unexpected AGY probe command'), {args})
  }

  return {execFile, execCalls}
}

function assertAllProbesAbsolute(probes, expectedPath) {
  assert.ok(probes.execCalls.length >= 1, 'Expected at least one probe call')
  for (const call of probes.execCalls) {
    assert.equal(isAbsolute(call.file), true, 'Probe must invoke absolute path')
    assert.ok(samePath(call.file, expectedPath), 'Probe must target pinned executable')
    assert.equal(call.shell, false, 'Probe must disable shell')
    assert.equal(call.windowsHide, true)
    assert.equal(call.timeout, 20000)
  }
}

function assertNoAccountLeak(result, extras = []) {
  const serialized = JSON.stringify(result)
  for (const secret of [OWNER_EMAIL, OTHER_EMAIL, ...extras]) {
    assert.ok(!serialized.toLowerCase().includes(secret.toLowerCase()),
      `Sensitive identity detail leaked into result: ${secret}`)
  }
}

test('AGY approved login pins full identity, holds across PATH flip, and commandFor requirePin disables credits', async t => {
  const cli = createCliFixture('agy')
  t.after(() => cli.cleanup())

  const probes = createAgyProbes()
  const ready = await membership.inspectReady(
    {client: 'agy', model: TARGET_MODEL},
    {...cli.bootEnv, UNRELATED_SECRET: 'do-not-pass'},
    probes
  )

  assert.equal(ready.eligible, true)
  assert.equal(ready.client, 'agy')
  assert.equal(ready.model, TARGET_MODEL)
  assert.equal(ready.executionVerified, false)
  assertNoAccountLeak(ready)
  assertAllProbesAbsolute(probes, cli.desktopPath)
  assert.equal(probes.execCalls.every(c => !c.envKeys.includes('UNRELATED_SECRET')), true)

  const expectedDigest = accountDigestFor('agy', {email: OWNER_EMAIL, kind: 'google-oauth'})
  const pin = ready.pin
  validateClientPin('agy', pin, {client: 'agy', model: TARGET_MODEL})
  validatePinObject(pin, 'agy')

  assert.equal(pin.client, 'agy')
  assert.equal(isAbsolute(pin.file), true)
  assert.ok(samePath(pin.file, cli.desktopPath))
  assert.equal(pin.sha256, cli.desktopSha)
  assert.equal(pin.source, 'path')
  assert.equal(pin.version, AGY_VERSION)
  assert.equal(pin.mode, 'explicit')
  assert.equal(pin.requestedModel, TARGET_MODEL)
  assert.equal(pin.effectiveModel, TARGET_MODEL)
  assert.equal(pin.catalogDefault, 'unknown')
  assert.equal(pin.serviceModel, 'unknown')
  assert.equal(pin.accountDigest, expectedDigest)
  assert.deepEqual(pin.evidence, {
    binary: 'path',
    version: '--version',
    account: 'login-status',
    catalog: 'models-list',
    quota: 'usage'
  })

  // Case-insensitive email canonicalizes to the exact same digest.
  const upper = await membership.inspectReady(
    {client: 'agy', model: TARGET_MODEL},
    cli.bootEnv,
    createAgyProbes({loginStdout: 'Signed in as Owner@Example.INVALID (Google OAuth).\r\n'})
  )
  assert.equal(upper.eligible, true)
  assert.equal(upper.pin.accountDigest, expectedDigest)

  // PATH flip keeps pinned executable on both inspectReady and commandFor(requirePin: true).
  const pinnedSpec = {client: 'agy', model: TARGET_MODEL, pin}
  const handoffProbes = createAgyProbes()
  const rechecked = await membership.inspectReady(pinnedSpec, cli.handoffEnv, handoffProbes)
  assert.equal(rechecked.eligible, true)
  assert.equal(rechecked.pin.accountDigest, expectedDigest)
  assertAllProbesAbsolute(handoffProbes, cli.desktopPath)

  const cmd = membership.commandFor(pinnedSpec, cli.schemaFile, 'turn payload', {
    env: cli.handoffEnv,
    requirePin: true
  })
  assert.equal(isAbsolute(cmd.file), true)
  assert.ok(samePath(cmd.file, cli.desktopPath))
  const modelIdx = cmd.args.indexOf('--model')
  assert.equal(cmd.args[modelIdx + 1], TARGET_MODEL)
  const settingsIdx = cmd.args.indexOf('--settings')
  const parsedSettings = JSON.parse(cmd.args[settingsIdx + 1])
  assert.equal(parsedSettings.useG1Credits, false)
  assert.ok(Array.isArray(parsedSettings.permissions?.deny) && parsedSettings.permissions.deny.length > 0)

  // Native AGY models format: 23 tab-separated lines + exact progress line on stderr.
  const tabProbes = createAgyProbes({
    modelsStdout: NATIVE_TAB_MODELS_23,
    modelsStderr: AGY_PROGRESS_STDERR
  })
  const tabReady = await membership.inspectReady({client: 'agy', model: SIM_TAB_MODEL_A}, cli.bootEnv, tabProbes)
  assert.equal(tabReady.eligible, true)
  assert.equal(tabReady.model, SIM_TAB_MODEL_A)
  assert.equal(tabReady.pin.effectiveModel, SIM_TAB_MODEL_A)
  assertNoAccountLeak(tabReady)
  assertAllProbesAbsolute(tabProbes, cli.desktopPath)

  // CRLF variant on both stdout and progress stderr succeeds for another fake model.
  const crlfReady = await membership.inspectReady(
    {client: 'agy', model: SIM_TAB_MODEL_B},
    cli.bootEnv,
    createAgyProbes({
      modelsStdout: NATIVE_TAB_MODELS_23.replaceAll('\n', '\r\n'),
      modelsStderr: 'Fetching available models...\r\n'
    })
  )
  assert.equal(crlfReady.eligible, true)
  assert.equal(crlfReady.model, SIM_TAB_MODEL_B)

  // Strict ID membership still rejects absent models on valid 23-line tab catalog.
  const tabMissing = await membership.inspectReady(
    {client: 'agy', model: SIM_TAB_MISSING},
    cli.bootEnv,
    createAgyProbes({modelsStdout: NATIVE_TAB_MODELS_23, modelsStderr: AGY_PROGRESS_STDERR})
  )
  assert.equal(tabMissing.eligible, false)
  assert.equal(tabMissing.code, 'model-unavailable')

  // Unpinned dispatch must fail closed when requirePin is true.
  assert.throws(
    () => membership.commandFor({client: 'agy', model: TARGET_MODEL}, cli.schemaFile, 'unpinned', {
      env: cli.handoffEnv,
      requirePin: true
    }),
    err => err?.code === 'client-drift'
  )
})

test('AGY changed identity, binary tamper, version drift, and model drift fail with client-drift', async t => {
  const cli = createCliFixture('agy')
  t.after(() => cli.cleanup())

  const base = await membership.inspectReady({client: 'agy', model: TARGET_MODEL}, cli.bootEnv, createAgyProbes())
  assert.equal(base.eligible, true)
  const pinnedSpec = {client: 'agy', model: TARGET_MODEL, pin: base.pin}

  // Changed Google OAuth account -> client-drift even if models list is also missing target.
  const changedProbes = createAgyProbes({
    loginStdout: `Signed in as ${OTHER_EMAIL} (Google OAuth).\n`,
    modelsStdout: `${ALT_MODEL}\n`
  })
  const changed = await membership.inspectReady(pinnedSpec, cli.handoffEnv, changedProbes)
  assert.equal(changed.eligible, false)
  assert.equal(changed.code, 'client-drift')
  assertNoAccountLeak(changed)
  assertAllProbesAbsolute(changedProbes, cli.desktopPath)

  // Version mismatch -> client-drift.
  const driftedVersion = await membership.inspectReady(
    pinnedSpec,
    cli.handoffEnv,
    createAgyProbes({versionStdout: 'agy 2.0.0-fixture\n'})
  )
  assert.equal(driftedVersion.eligible, false)
  assert.equal(driftedVersion.code, 'client-drift')

  // Requested model mismatch against persisted pin -> client-drift.
  const driftedModel = await membership.inspectReady(
    {client: 'agy', model: ALT_MODEL, pin: base.pin},
    cli.handoffEnv,
    createAgyProbes()
  )
  assert.equal(driftedModel.eligible, false)
  assert.equal(driftedModel.code, 'client-drift')

  // Tampered binary fences before any probe or command.
  cli.tamperDesktop()
  const tamperProbes = createAgyProbes()
  const tampered = await membership.inspectReady(pinnedSpec, cli.handoffEnv, tamperProbes)
  assert.equal(tampered.eligible, false)
  assert.equal(tampered.code, 'client-drift')
  assert.equal(tamperProbes.execCalls.length, 0)
  assert.throws(
    () => membership.commandFor(pinnedSpec, cli.schemaFile, 'tampered', {env: cli.handoffEnv, requirePin: true}),
    err => err?.code === 'client-drift'
  )
  cli.restoreDesktop()
})

test('AGY refuses missing proof, wrong auth method, mixed/extra lines, and malformed emails without leaking accounts', async t => {
  const cli = createCliFixture('agy')
  t.after(() => cli.cleanup())

  const rejectedCases = [
    {name: 'empty output', loginStdout: ''},
    {name: 'not signed in', loginStdout: 'Not signed in.\n'},
    {name: 'api key method', loginStdout: `Signed in as ${OWNER_EMAIL} (API Key).\n`},
    {name: 'bare signed in', loginStdout: 'Signed in.\n'},
    {name: 'name without email', loginStdout: 'Signed in as Alice Example (Google OAuth).\n'},
    {name: 'missing final period', loginStdout: `Signed in as ${OWNER_EMAIL} (Google OAuth)\n`},
    {name: 'substring trailing text', loginStdout: `Signed in as ${OWNER_EMAIL} (Google OAuth). extra\n`},
    {name: 'extra line after', loginStdout: `Signed in as ${OWNER_EMAIL} (Google OAuth).\nDebug: token=tok_secret\n`},
    {name: 'extra line before', loginStdout: `Notice: cached\nSigned in as ${OWNER_EMAIL} (Google OAuth).\n`},
    {name: 'extra blank line', loginStdout: `Signed in as ${OWNER_EMAIL} (Google OAuth).\n\n`},
    {name: 'stderr noise', loginStdout: `Signed in as ${OWNER_EMAIL} (Google OAuth).\n`, loginStderr: `warn ${OWNER_EMAIL}\n`},
    {name: 'models progress on login stderr', loginStdout: `Signed in as ${OWNER_EMAIL} (Google OAuth).\n`, loginStderr: AGY_PROGRESS_STDERR},
    {name: 'tab in login stdout', loginStdout: `Signed in as ${OWNER_EMAIL}\t(Google OAuth).\n`},
    {name: 'no tld email', loginStdout: 'Signed in as owner@localhost (Google OAuth).\n'},
    {name: 'double dot email', loginStdout: 'Signed in as a..b@example.invalid (Google OAuth).\n'},
    {name: 'overlong local part', loginStdout: `Signed in as ${'a'.repeat(65)}@example.invalid (Google OAuth).\n`},
    {name: 'login error with secret', loginError: new Error(`failed for ${OWNER_EMAIL} token=tok_secret`)}
  ]

  for (const tc of rejectedCases) {
    const probes = createAgyProbes(tc)
    const res = await membership.inspectReady({client: 'agy', model: TARGET_MODEL}, cli.bootEnv, probes)
    assert.equal(res.eligible, false, `Expected refusal for ${tc.name}`)
    assert.equal(res.code, undefined, `Ambiguous/unverified login (${tc.name}) must not emit blocker code`)
    assertNoAccountLeak(res, ['tok_secret', 'Alice'])
    assertAllProbesAbsolute(probes, cli.desktopPath)
  }
})

test('AGY distinguishes complete-list model-unavailable from empty/malformed lists, quota failures, and unknowns', async t => {
  const cli = createCliFixture('agy')
  t.after(() => cli.cleanup())

  // Complete list missing target -> model-unavailable.
  const missing = await membership.inspectReady(
    {client: 'agy', model: MISSING_MODEL},
    cli.bootEnv,
    createAgyProbes({modelsStdout: `${TARGET_MODEL}\n${ALT_MODEL}\n`})
  )
  assert.equal(missing.eligible, false)
  assert.equal(missing.code, 'model-unavailable')

  // Non-exact / non-Gemini model identifier -> model-unavailable.
  for (const badModel of ['', 'gpt-5', 'gemini_bad', null, undefined]) {
    const res = await membership.inspectReady({client: 'agy', model: badModel}, cli.bootEnv, createAgyProbes())
    assert.equal(res.eligible, false)
    assert.equal(res.code, 'model-unavailable')
  }

  // Empty, malformed, or failed model list must NOT claim model-unavailable.
  for (const badCatalog of [
    {modelsStdout: ''},
    {modelsStdout: '   \n  \n'},
    {modelsStdout: 'Error: upstream unavailable\n'},
    {modelsStdout: '{"models":[]}\n'},
    {modelsStdout: `${ALT_MODEL}\nError: truncated stream\n`},
    {modelsStdout: `${ALT_MODEL}\n`, modelsStderr: 'warning: partial list\n'},
    {modelsStdout: NATIVE_TAB_MODELS_23, modelsStderr: `${AGY_PROGRESS_STDERR}warning: partial\n`},
    {modelsStdout: NATIVE_TAB_MODELS_23, modelsStderr: 'Fetching available models... extra\n'},
    {modelsStdout: `${SIM_TAB_MODEL_A}\t\n`, modelsStderr: AGY_PROGRESS_STDERR},
    {modelsStdout: `\t${SIM_TAB_MODEL_A}\n`, modelsStderr: AGY_PROGRESS_STDERR},
    {modelsStdout: `${SIM_TAB_MODEL_A}\tDisplay\tExtra\n`, modelsStderr: AGY_PROGRESS_STDERR},
    {modelsStdout: `${SIM_TAB_MODEL_A}\tDisplay\x1b[0m\n`, modelsStderr: AGY_PROGRESS_STDERR},
    {modelsError: new Error(`models failed for ${OWNER_EMAIL}`)}
  ]) {
    const res = await membership.inspectReady(
      {client: 'agy', model: TARGET_MODEL},
      cli.bootEnv,
      createAgyProbes(badCatalog)
    )
    assert.equal(res.eligible, false)
    assert.equal(res.code, undefined)
    assertNoAccountLeak(res)
  }

  // Direct checkAgyModel must never emit a permanent refusal for whitespace, unknown stderr, or malformed data.
  for (const [stdout, stderr] of [
    ['   \t  \n \r\n', ''],
    [NATIVE_TAB_MODELS_23, 'unexpected stderr\n'],
    [NATIVE_TAB_MODELS_23, `${AGY_PROGRESS_STDERR}extra line\n`],
    [`${SIM_TAB_MODEL_A}\t\n`, AGY_PROGRESS_STDERR],
    [`${SIM_TAB_MODEL_A}\tName\tExtra\n`, AGY_PROGRESS_STDERR],
    [`${SIM_TAB_MODEL_A}\tName\x1b[31m\n`, AGY_PROGRESS_STDERR]
  ]) {
    assert.throws(
      () => checkAgyModel(stdout, SIM_TAB_MODEL_A, stderr),
      err => err instanceof Error && err.code === undefined
    )
  }

  // Quota failures must NOT claim model-unavailable or client-drift.
  for (const badQuota of [
    {usageError: new Error(`quota timeout for ${OWNER_EMAIL}`)},
    {usage: 'not-json'},
    {usage: {status: 'ERROR', command: {name: 'usage'}}},
    {usage: {status: 'SUCCESS', command: {name: 'usage', data: {groups: [{name: 'Gemini', buckets: [{remaining_fraction: 0}]}]}}}},
    {usage: {status: 'SUCCESS', command: {name: 'usage', data: {groups: [{name: 'Other', buckets: [{remaining_fraction: 1}]}]}}}}
  ]) {
    const res = await membership.inspectReady(
      {client: 'agy', model: TARGET_MODEL},
      cli.bootEnv,
      createAgyProbes(badQuota)
    )
    assert.equal(res.eligible, false)
    assert.equal(res.code, undefined)
    assertNoAccountLeak(res)
  }

  // Unknown --version is tolerated on initial probe with explicit 'unsupported' evidence.
  const unknownVer = await membership.inspectReady(
    {client: 'agy', model: TARGET_MODEL},
    cli.bootEnv,
    createAgyProbes({versionError: new Error('unknown flag --version')})
  )
  assert.equal(unknownVer.eligible, true)
  assert.equal(unknownVer.pin.version, 'unknown')
  assert.equal(unknownVer.pin.evidence.version, 'unsupported')
  validateClientPin('agy', unknownVer.pin, {client: 'agy', model: TARGET_MODEL})
})

test('AGY rejects external billing overrides before running any probe', async t => {
  const cli = createCliFixture('agy')
  t.after(() => cli.cleanup())

  for (const key of [
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'ANTIGRAVITY_API_KEY',
    'GOOGLE_GENAI_USE_VERTEXAI',
    'GOOGLE_CLOUD_PROJECT',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'CLOUDSDK_CORE_PROJECT'
  ]) {
    const probes = createAgyProbes()
    const res = await membership.inspectReady(
      {client: 'agy', model: TARGET_MODEL},
      {...cli.bootEnv, [key]: 'override-value'},
      probes
    )
    assert.equal(res.eligible, false, `Expected billing override rejection for ${key}`)
    assert.equal(res.code, undefined)
    assert.equal(probes.execCalls.length, 0, `Billing override ${key} must fence before probing`)
  }
})
