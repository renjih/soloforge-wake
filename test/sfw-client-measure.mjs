// Standalone offline measurement CLI (safe on both unfixed baseline and fixed commits).
// Uses only synthetic temp fixtures, fake Node children, and injected probes.
import {readFileSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import * as membership from '../tools/membership.mjs'
import {checkBindings} from '../tools/study-bindings.mjs'
import {sha256} from '../src/research/files.mjs'
import {
  ALT_ACCOUNT,
  ALT_MODEL,
  CLOCK_JUMPS_MS,
  MISSING_MODEL,
  MOCK_CODEX_CATALOG,
  PAGINATED_CODEX_CATALOG,
  SECOND_MODEL,
  allProbesTarget,
  assertNoSensitivePaths,
  buildCodexStream,
  createCliFixture,
  createStubProbes,
  resolveEffectiveTarget,
  runModelFailureScenario,
  runPreflightUnavailableScenario,
  samePath,
  supportsPinning
} from './sfw-client-fixture.mjs'

async function measureA1() {
  const cli = createCliFixture('codex')
  const secretRoots = [cli.root]
  try {
    const unqBootCmd = membership.commandFor({client: 'codex'}, cli.schemaFile, 'boot', {env: cli.bootEnv})
    const unqHandoffCmd = membership.commandFor({client: 'codex'}, cli.schemaFile, 'handoff', {env: cli.handoffEnv})
    const unqBoot = resolveEffectiveTarget(unqBootCmd.file, cli.bootEnv)
    const unqHandoff = resolveEffectiveTarget(unqHandoffCmd.file, cli.handoffEnv)

    const pinnedBootCmd = membership.commandFor(cli.approvedSpec, cli.schemaFile, 'boot', {env: cli.bootEnv})
    const pinnedHandoffCmd = membership.commandFor(cli.approvedSpec, cli.schemaFile, 'handoff', {env: cli.handoffEnv})
    const pinBoot = resolveEffectiveTarget(pinnedBootCmd.file, cli.bootEnv)
    const pinHandoff = resolveEffectiveTarget(pinnedHandoffCmd.file, cli.handoffEnv)

    cli.tamperDesktop()
    let tamperedFenced = false, tamperedTarget = 'none'
    try {
      const cmd = membership.commandFor(cli.approvedSpec, cli.schemaFile, 'tampered', {env: cli.handoffEnv})
      tamperedTarget = cli.labelTarget(resolveEffectiveTarget(cmd.file, cli.handoffEnv))
    } catch { tamperedFenced = true }

    cli.removeDesktop()
    let missingFenced = false, missingTarget = 'none'
    try {
      const cmd = membership.commandFor(cli.approvedSpec, cli.schemaFile, 'missing', {env: cli.handoffEnv})
      missingTarget = cli.labelTarget(resolveEffectiveTarget(cmd.file, cli.handoffEnv))
    } catch { missingFenced = true }

    let sameByteSubFenced = false, sameByteSubTarget = 'none'
    try {
      const cmd = membership.commandFor(cli.approvedSpec, cli.schemaFile, 'sub', {env: cli.substituteOnlyEnv})
      sameByteSubTarget = cli.labelTarget(resolveEffectiveTarget(cmd.file, cli.substituteOnlyEnv))
    } catch { sameByteSubFenced = true }
    cli.restoreDesktop()

    let relativePinRejected = false
    try {
      checkBindings([
        {client: 'codex', pin: {...cli.makePin(), file: 'codex.exe'}},
        {client: 'agy', model: 'gemini-4-neon-high'}
      ], 'Measure')
    } catch { relativePinRejected = true }

    let inspectObserved = null
    if (supportsPinning(cli)) {
      const bootProbes = createStubProbes()
      const ready = await membership.inspectReady({client: 'codex'}, cli.bootEnv, bootProbes)
      const handoffProbes = createStubProbes()
      const handoff = ready.pin
        ? await membership.inspectReady({client: 'codex', pin: ready.pin}, cli.handoffEnv, handoffProbes)
        : null
      const pageProbes = createStubProbes({catalogPages: PAGINATED_CODEX_CATALOG})
      const paged = await membership.inspectReady({client: 'codex', model: SECOND_MODEL}, cli.bootEnv, pageProbes)
      const miss = await membership.inspectReady({client: 'codex', model: MISSING_MODEL}, cli.bootEnv, createStubProbes())
      const dropped = ready.pin
        ? await membership.inspectReady({client: 'codex', pin: ready.pin}, cli.handoffEnv,
            createStubProbes({catalog: {data: [{id: ALT_MODEL, model: ALT_MODEL, isDefault: true}], nextCursor: null}}))
        : null
      const acctDrift = ready.pin
        ? await membership.inspectReady({client: 'codex', pin: ready.pin}, cli.handoffEnv, createStubProbes({account: ALT_ACCOUNT}))
        : null
      inspectObserved = {
        bootEligible: ready.eligible,
        allBootProbesDesktop: allProbesTarget(bootProbes, cli.desktopPath),
        handoffEligible: handoff?.eligible ?? false,
        allHandoffProbesDesktop: allProbesTarget(handoffProbes, cli.desktopPath),
        paginatedEligible: paged.eligible,
        explicitMissingCode: miss.code ?? null,
        droppedDefaultCode: dropped?.code ?? null,
        accountChangeCode: acctDrift?.code ?? null
      }
    }

    return {
      secretRoots,
      data: {
        fixtureTraits: {
          hasSpaces: cli.desktopPath.includes(' ') && cli.legacyPath.includes(' '),
          hasUnicode: /[^\x00-\x7f]/.test(cli.desktopPath) && /[^\x00-\x7f]/.test(cli.legacyPath),
          hasChinese: /[\u4e00-\u9fff]/.test(cli.desktopPath) && /[\u4e00-\u9fff]/.test(cli.legacyPath),
          distinctBytes: cli.desktopSha !== cli.legacySha
        },
        unqualifiedBaselineControl: {
          bootTarget: cli.labelTarget(unqBoot),
          handoffTarget: cli.labelTarget(unqHandoff),
          drifted: !samePath(unqBoot, unqHandoff)
        },
        pinnedTarget: {
          bootCommandIsAbsolute: isAbsolute(pinnedBootCmd.file),
          handoffCommandIsAbsolute: isAbsolute(pinnedHandoffCmd.file),
          bootTarget: cli.labelTarget(pinBoot),
          handoffTarget: cli.labelTarget(pinHandoff),
          stayedApproved: isAbsolute(pinnedHandoffCmd.file) && samePath(pinnedHandoffCmd.file, cli.desktopPath),
          handoffShaMatchesDesktop: Boolean(pinHandoff && sha256(readFileSync(pinHandoff)) === cli.desktopSha)
        },
        tamperingControl: {fencedBeforeExternalCall: tamperedFenced, observedTargetIfUnfenced: tamperedTarget},
        missingFileControl: {fencedBeforeExternalCall: missingFenced, driftedToLegacy: missingTarget === 'legacy'},
        sameByteSubstitutionControl: {fencedBeforeExternalCall: sameByteSubFenced, observedTargetIfUnfenced: sameByteSubTarget},
        relativePinRejected,
        inspectObserved
      }
    }
  } finally {
    cli.cleanup()
  }
}

function measureA3Controls() {
  const classify = (kind, exit, turnStarted = true) => membership.terminalFailure(
    'codex',
    buildCodexStream(kind, {threadId: `thr-m-${kind}-${turnStarted}`, challenge: 'CHALLENGE_M', turnStarted}),
    exit,
    ''
  )
  const completed = kind => {
    const stream = buildCodexStream(kind, {threadId: 'thr-m-' + kind, challenge: 'CHALLENGE_M'})
    return {
      terminalFailure: membership.terminalFailure('codex', stream, 0, ''),
      finalEventAccepted: membership.finalEvent('codex', stream) !== null
    }
  }
  return {
    turnStarted: {
      http400Alone: classify('http-400-alone', 1, true),
      freeTextKeywords: classify('free-text-keywords', 1, true),
      conflictingFailures: classify('conflicting-failures', 1, true),
      incompleteStream: classify('incomplete-stream', 1, true),
      quota429: classify('quota-429', 1, true),
      network: classify('network', 1, true),
      authorRefusalFailed: classify('author-refusal-failed', 1, true)
    },
    preTurn: {
      http400Alone: classify('http-400-alone', 1, false),
      quota429: classify('quota-429', 1, false),
      network: classify('network', 1, false),
      directModelUnavailable: classify('direct-model-unavailable', 1, false)
    },
    completed: {
      successWithErrorJson: completed('success-with-error-json'),
      authorRefusalCompleted: completed('author-refusal-completed')
    }
  }
}

export async function measure() {
  const a1 = await measureA1()
  const direct = await runModelFailureScenario({scenario: 'direct-model-unavailable', clockJumps: CLOCK_JUMPS_MS})
  const wrapped = await runModelFailureScenario({scenario: 'wrapped-model-unavailable', clockJumps: CLOCK_JUMPS_MS})
  const preflight = await runPreflightUnavailableScenario({
    model: MISSING_MODEL,
    catalog: MOCK_CODEX_CATALOG,
    clockJumps: CLOCK_JUMPS_MS
  })

  const report = {
    scope: 'OFFLINE ONLY: synthetic temp fixtures, fake Node children, and injected probes; no real CLIs.',
    platform: process.platform,
    nodeVersion: process.version,
    capabilities: {
      supportsPinning: a1.data.inspectObserved !== null,
      hasCheckCodexModel: typeof membership.checkCodexModel === 'function'
    },
    a1PathDrift: a1.data,
    a2TerminalModelFailure: {
      directStructured: direct,
      jsonStringWrapped: wrapped
    },
    a3ControlsAndPreflight: {
      controls: measureA3Controls(),
      unavailableModelPreflight: preflight
    }
  }
  return assertNoSensitivePaths(report, a1.secretRoots)
}

if (import.meta.main) {
  console.log(JSON.stringify(await measure(), null, 2))
}
