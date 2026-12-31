// Synthetic local fake Codex child for offline tests only.
import {appendFileSync, readFileSync} from 'node:fs'
import {buildCodexStream} from './sfw-client-fixture.mjs'

const [scenario, ledgerFile, threadId = 'thr-sfw-fake-1', exitCodeStr = '1', turnStartedStr = 'true'] = process.argv.slice(2)
let challenge = 'CHALLENGE'
try {
  const body = readFileSync(0, 'utf8')
  const index = body.lastIndexOf('\nRequest ')
  if (index >= 0) challenge = JSON.parse(body.slice(index + 9)).header?.challenge ?? challenge
} catch { /* Empty or closed stdin is valid for synthetic failure fixtures. */ }

if (ledgerFile) {
  appendFileSync(ledgerFile, JSON.stringify({scenario, threadId, pid: process.pid, at: Date.now()}) + '\n')
}

const turnStarted = turnStartedStr !== 'false' && turnStartedStr !== '0'
process.stdout.write(buildCodexStream(scenario, {threadId, challenge, turnStarted}))
process.exitCode = Number(exitCodeStr)
