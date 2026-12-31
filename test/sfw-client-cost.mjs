// Offline diagnostic cost measurement for 32 MiB pinned binary verification
// and optional synthetic preflight. No real CLIs, accounts, commands, or network.
import {strict as assert} from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chmodSync, closeSync, existsSync, lstatSync, openSync, writeSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import * as membership from '../tools/membership.mjs'
import {
  DEFAULT_MODEL, allProbesTarget, assertNoSensitivePaths, createCliFixture,
  createStubProbes, resolveEffectiveTarget, samePath, supportsPinning
} from './sfw-client-fixture.mjs'

const BYTES_32_MIB = 32 * 1024 * 1024
const WARMUP = 1
const SAMPLES = 20

function writeDeterministicBinary(file, totalBytes = BYTES_32_MIB) {
  const chunk = Buffer.alloc(1024 * 1024)
  for (let i = 0; i < chunk.length; i++) chunk[i] = (i * 31 + 17) & 0xff
  const header = Buffer.from('SFW-INERT-32MIB-FIXTURE\n', 'utf8')
  const hash = createHash('sha256')
  const fd = openSync(file, 'w', 0o700)
  try {
    for (let remaining = totalBytes, first = true; remaining > 0; first = false) {
      const slice = remaining >= chunk.length ? chunk : chunk.subarray(0, remaining)
      const out = first ? Buffer.concat([header, slice.subarray(header.length)]) : slice
      for (let off = 0; off < out.length;) off += writeSync(fd, out, off, out.length - off)
      hash.update(out)
      remaining -= out.length
    }
  } finally {
    closeSync(fd)
  }
  if (process.platform !== 'win32') chmodSync(file, 0o755)
  assert.equal(lstatSync(file).size, totalBytes)
  return {bytes: totalBytes, sha256: hash.digest('hex')}
}

function summarize(rawMs) {
  const sorted = [...rawMs].sort((a, b) => a - b)
  const n = sorted.length
  const mid = Math.floor(n / 2)
  const medianMs = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  const p95Index = Math.min(n - 1, Math.max(0, Math.ceil(0.95 * n) - 1))
  return {count: n, rawMs, minMs: sorted[0], medianMs, p95NearestRankMs: sorted[p95Index], maxMs: sorted[n - 1]}
}

function canInjectPreflightProbes(pinSupported) {
  return Boolean(
    pinSupported &&
    typeof membership.inspectReady === 'function' &&
    typeof membership.hasClientPin === 'function' &&
    typeof membership.resolveClient === 'function' &&
    typeof membership.assertDispatchPin === 'function' &&
    typeof membership.checkCodexModel === 'function' &&
    membership.CLIENT_DRIFT === 'client-drift'
  )
}

const cli = createCliFixture('codex')
let report
try {
  const pinSupported = supportsPinning(cli)
  const preflightInjectable = canInjectPreflightProbes(pinSupported)
  const binary = writeDeterministicBinary(cli.desktopPath, BYTES_32_MIB)
  const spec = Object.freeze({client: cli.client, pin: cli.makePin({sha256: binary.sha256})})

  for (let w = 0; w < WARMUP; w++) {
    membership.commandFor(spec, cli.schemaFile, 'cost-warmup', {env: cli.handoffEnv})
  }
  const cmdRawMs = []
  let allAbsolute = true, allDirectDesktop = true, allEffectiveDesktop = true
  const targetCounts = {bootEnv: {}, handoffEnv: {}}
  for (let i = 0; i < SAMPLES; i++) {
    const envName = i % 2 === 0 ? 'handoffEnv' : 'bootEnv'
    const env = envName === 'handoffEnv' ? cli.handoffEnv : cli.bootEnv
    const t0 = process.hrtime.bigint()
    const cmd = membership.commandFor(spec, cli.schemaFile, 'cost-sample-' + i, {env})
    const t1 = process.hrtime.bigint()
    cmdRawMs.push(Number(t1 - t0) / 1e6)
    const abs = isAbsolute(cmd.file)
    const direct = abs && samePath(cmd.file, cli.desktopPath)
    const effective = cli.labelTarget(resolveEffectiveTarget(cmd.file, env))
    allAbsolute = allAbsolute && abs
    allDirectDesktop = allDirectDesktop && direct
    allEffectiveDesktop = allEffectiveDesktop && effective === 'desktop'
    targetCounts[envName][effective] = (targetCounts[envName][effective] ?? 0) + 1
  }
  if (pinSupported) {
    assert.equal(allAbsolute, true)
    assert.equal(allDirectDesktop, true)
    assert.equal(allEffectiveDesktop, true)
  } else {
    assert.equal(allAbsolute, false)
    assert.equal(targetCounts.bootEnv.desktop, SAMPLES / 2)
    assert.equal(targetCounts.handoffEnv.legacy, SAMPLES / 2)
  }

  let preflight
  if (preflightInjectable) {
    for (let w = 0; w < WARMUP; w++) {
      const warmProbes = createStubProbes()
      const warmRes = await membership.inspectReady(spec, cli.handoffEnv, warmProbes)
      assert.equal(warmRes.eligible, true)
      assert.equal(allProbesTarget(warmProbes, cli.desktopPath), true)
    }
    const preRawMs = []
    const probeCounts = {version: 0, loginStatus: 0, appServer: 0, accountRead: 0, modelList: 0, rateLimits: 0}
    let allEligible = true, allExpectedModel = true, allExpectedAccount = true, allTargetsExpected = true
    for (let i = 0; i < SAMPLES; i++) {
      const probes = createStubProbes()
      const t0 = process.hrtime.bigint()
      const res = await membership.inspectReady(spec, cli.handoffEnv, probes)
      const t1 = process.hrtime.bigint()
      preRawMs.push(Number(t1 - t0) / 1e6)
      allEligible = allEligible && res.eligible === true
      allExpectedModel = allExpectedModel && res.model === DEFAULT_MODEL && res.pin?.effectiveModel === DEFAULT_MODEL
      allExpectedAccount = allExpectedAccount && res.pin?.accountDigest === spec.pin.accountDigest
      allTargetsExpected = allTargetsExpected && allProbesTarget(probes, cli.desktopPath)
      probeCounts.version += probes.execCalls.filter(c => c.args.includes('--version')).length
      probeCounts.loginStatus += probes.execCalls.filter(c => c.args[0] === 'login' && c.args[1] === 'status').length
      probeCounts.appServer += probes.spawnCalls.filter(c => c.args[0] === 'app-server').length
      probeCounts.accountRead += probes.rpcMethods.filter(m => m === 'account/read').length
      probeCounts.modelList += probes.rpcMethods.filter(m => m === 'model/list').length
      probeCounts.rateLimits += probes.rpcMethods.filter(m => m === 'account/rateLimits/read').length
    }
    assert.equal(allEligible, true)
    assert.equal(allExpectedModel, true)
    assert.equal(allExpectedAccount, true)
    assert.equal(allTargetsExpected, true)
    assert.deepEqual(probeCounts, {
      version: SAMPLES, loginStatus: SAMPLES, appServer: SAMPLES,
      accountRead: SAMPLES, modelList: SAMPLES, rateLimits: SAMPLES
    })
    preflight = {
      available: true,
      warmup: WARMUP,
      timing: summarize(preRawMs),
      positiveAccountStatus: allEligible && allExpectedAccount,
      positiveModelStatus: allEligible && allExpectedModel,
      allTargetsExpected,
      probeCounts,
      turns: 0,
      noExternalIo: true
    }
  } else {
    preflight = {
      available: false,
      reason: 'unavailable: baseline membership.inspectReady lacks an injectable probe path and would spawn real OS tools',
      turns: 0,
      noExternalIo: true
    }
  }

  const rootDir = cli.root
  cli.cleanup()
  const cleanupVerified = !existsSync(rootDir)
  assert.equal(cleanupVerified, true)

  report = {
    schema: 'sfw-client-cost-v1',
    mode: pinSupported ? 'patched' : 'baseline',
    platform: process.platform,
    nodeVersion: process.version,
    fixtureBytes: binary.bytes,
    commandFor: {
      warmup: WARMUP,
      timing: summarize(cmdRawMs),
      fileAbsolute: allAbsolute,
      fileDirectDesktop: allDirectDesktop,
      fileEffectiveDesktop: allEffectiveDesktop,
      pathFlipTargets: targetCounts
    },
    preflight,
    cleanupVerified,
    unknowns: [
      'Cold OS page-cache disk read latency for a real binary is not measured because the 32 MiB fixture is newly written in temp storage.',
      'Real OS process launch, live CLI startup, TLS/network RTT, and remote account/catalog/quota latencies are excluded (in-memory stubs only).',
      'Live connector and turn-execution overhead are not benchmarked (turns=0).',
      ...(preflightInjectable ? [] : ['Baseline inspectReady preflight timing is unavailable without a safe injectable probe path.'])
    ]
  }
  assertNoSensitivePaths(report, [rootDir, 'SFW-INERT-'])
} finally {
  if (existsSync(cli.root)) cli.cleanup()
}

process.stdout.write(JSON.stringify(report, null, 2) + '\n')
