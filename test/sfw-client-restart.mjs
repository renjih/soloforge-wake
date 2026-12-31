// Separate Node child process for confirming durable restart & expiry behavior.
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {reproducible} from '../tools/reproduction.mjs'
import {openResearch} from '../src/research/controller.mjs'
import {
  attachSyntheticHost,
  buildCodexStream,
  inspectMockCatalog,
  snapshotLedger
} from './sfw-client-fixture.mjs'

const fakeCodexScript = fileURLToPath(new URL('./sfw-fake-codex.mjs', import.meta.url))
const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'))
let clock = cfg.clock
const now = () => clock
let callSeq = cfg.callSeqStart ?? 0

const db = openResearch(cfg.dbPath, cfg.ref, {policy: reproducible, now})
const active = attachSyntheticHost({
  db,
  turnsRoot: cfg.turnsRoot,
  spec: {client: 'codex', model: cfg.model},
  now,
  inspect: cfg.kind === 'preflight-unavailable'
    ? spec => inspectMockCatalog(cfg.catalog, spec)
    : () => ({eligible: true}),
  command: cfg.kind === 'preflight-unavailable'
    ? () => { throw new Error('Unexpected turn after unavailable model preflight') }
    : (_spec, _schemaFile, stdin) => {
        const id = ++callSeq === 1 ? cfg.threadId : `${cfg.threadId}-r${callSeq}`
        return {file: process.execPath, args: [fakeCodexScript, cfg.scenario, cfg.ledgerFile, id, '1'], stdin}
      }
})

try {
  const expectedStream = cfg.kind === 'model-failure'
    ? buildCodexStream(cfg.scenario, {threadId: cfg.threadId})
    : null
  const snapOpts = {expectedStream, threadId: cfg.threadId ?? null}

  clock += cfg.restartJumpMs
  const stRestart = cfg.kind === 'model-failure' ? await active.settle() : await active.driver.wake()
  const metricsAfterRestart = active.metrics()
  const afterRestart = snapshotLedger(db, stRestart, snapOpts)

  clock = Math.max(clock, cfg.expiryClock)
  const stExpiry = cfg.kind === 'model-failure' ? await active.settle() : await active.driver.wake()
  const metricsAfterExpiry = active.metrics()
  const afterExpiry = snapshotLedger(db, stExpiry, snapOpts)

  process.stdout.write(JSON.stringify({
    pid: process.pid,
    afterRestart,
    afterExpiry,
    metricsAfterRestart,
    postExpiryDelta: {
      preflightChecks: metricsAfterExpiry.preflightChecks - metricsAfterRestart.preflightChecks,
      commandCalls: metricsAfterExpiry.commandCalls - metricsAfterRestart.commandCalls,
      peerSends: metricsAfterExpiry.peerSends - metricsAfterRestart.peerSends
    },
    errors: active.errors
  }))
} finally {
  active.hostPort.stop()
  if (!db.closed) db.close()
}
