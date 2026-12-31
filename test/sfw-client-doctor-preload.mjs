// Isolated ESM preload for doctor checks via NODE_OPTIONS=--import=...
import cp from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import {EventEmitter} from 'node:events'
import {lstatSync, realpathSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {isAbsolute, relative, sep} from 'node:path'
import {createInterface} from 'node:readline'
import {PassThrough} from 'node:stream'
import {promisify} from 'node:util'

const SCRIPT_EXT = /\.(?:cmd|bat|ps1|psm1|psd1|sh|bash|zsh|dash|ksh|csh|tcsh|fish|vbs|vbe|wsf|wsh)$/i
const SAFE_METHOD = /^[a-zA-Z0-9_./-]{1,64}$/
const ALLOWED_RPC = new Set(['initialize', 'initialized', 'account/rateLimits/read', 'account/read', 'model/list'])
const RPC_RESULTS = {
  initialize: {userAgent: 'fake-codex/0.0.0'},
  'account/rateLimits/read': {rateLimits: {limitId: 'codex', planType: 'plus', primary: {usedPercent: 10}, secondary: {usedPercent: 5}}},
  'account/read': {account: {type: 'chatgpt', accountId: 'fake-account', userId: 'fake-user'}},
  'model/list': {data: [{id: 'gpt-5.4', model: 'gpt-5.4', isDefault: true}, {id: 'gpt-5.3-codex', model: 'gpt-5.3-codex', isDefault: false}, {id: 'gpt-5.2-codex', model: 'gpt-5.2-codex', isDefault: false}, {id: 'gpt-5', model: 'gpt-5', isDefault: false}]}
}
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

function resolveApprovedTarget(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || raw.trim() !== raw || /[\x00-\x1f]/.test(raw)) return null
  if (!isAbsolute(raw) || /[\\/]$/.test(raw) || SCRIPT_EXT.test(raw)) return null
  try {
    const real = realpathSync(raw)
    if (!samePath(raw, real) || SCRIPT_EXT.test(real) || !lstatSync(real).isFile()) return null
    const rel = relative(realpathSync(tmpdir()), real)
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return null
    return real
  } catch { return null }
}

const approvedTarget = process.argv[2] === 'doctor' ? resolveApprovedTarget(process.env.SFW_FAKE_DOCTOR) : null
if (!approvedTarget) throw new Error('Fake doctor preload requires doctor mode and canonical inert temp SFW_FAKE_DOCTOR')

const stats = {
  probes: {execFile: 0, loginStatus: 0, version: 0, spawn: 0},
  targetMatch: true, absolute: true, shellFalse: true, methods: [], unexpected: 0
}

function verifyCall(file, options) {
  const abs = typeof file === 'string' && isAbsolute(file)
  let matched = false
  if (abs && !SCRIPT_EXT.test(file)) {
    try { const real = realpathSync(file); matched = samePath(file, real) && samePath(real, approvedTarget) } catch {}
  }
  const shellOk = options?.shell === false
  stats.absolute &&= abs; stats.targetMatch &&= matched; stats.shellFalse &&= shellOk
  return abs && matched && shellOk
}

async function runFakeExecFile(file, args, options) {
  stats.probes.execFile++
  const ok = verifyCall(file, options)
  const isLogin = Array.isArray(args) && args.length === 2 && args[0] === 'login' && args[1] === 'status'
  const isVersion = Array.isArray(args) && args.length === 1 && args[0] === '--version'
  if (!ok || (!isLogin && !isVersion)) { stats.unexpected++; throw new Error('Blocked unexpected execFile') }
  if (isLogin) { stats.probes.loginStatus++; return {stdout: 'Logged in using ChatGPT\n', stderr: ''} }
  stats.probes.version++
  return {stdout: 'codex-cli 0.0.0-fake\n', stderr: ''}
}

function fakeExecFile(file, args, options, cb) {
  if (typeof options === 'function') { cb = options; options = {} }
  else if (typeof args === 'function') { cb = args; args = []; options = {} }
  runFakeExecFile(file, args, options).then(r => cb?.(null, r.stdout, r.stderr), e => cb?.(e))
}
fakeExecFile[promisify.custom] = runFakeExecFile

function fakeSpawn(file, args, options) {
  stats.probes.spawn++
  const ok = verifyCall(file, options)
  const valid = Array.isArray(args) && args.length === 3 &&
    args[0] === 'app-server' && args[1] === '-c' && args[2] === 'forced_login_method="chatgpt"'
  if (!ok || !valid) { stats.unexpected++; throw new Error('Blocked unexpected spawn') }
  const child = Object.assign(new EventEmitter(), {stdin: new PassThrough(), stdout: new PassThrough(), stderr: null, killed: false})
  let closed = false
  const rl = createInterface({input: child.stdin})
  const reply = p => queueMicrotask(() => { if (!closed) child.stdout.write(JSON.stringify(p) + '\n') })
  rl.on('line', line => {
    let msg
    try { msg = JSON.parse(line) } catch { stats.unexpected++; return }
    const method = typeof msg?.method === 'string' ? msg.method : ''
    stats.methods.push(SAFE_METHOD.test(method) ? method : 'invalid')
    if (!ALLOWED_RPC.has(method)) {
      stats.unexpected++
      if (msg?.id != null) reply({id: msg.id, error: {code: -32601, message: 'Method disabled'}})
      return
    }
    if (method !== 'initialized') reply({id: msg.id, result: RPC_RESULTS[method]})
  })
  child.kill = () => {
    if (closed) return true
    closed = child.killed = true
    rl.close(); child.stdin.end(); child.stdout.end()
    queueMicrotask(() => { child.emit('exit', 0, null); child.emit('close', 0, null) })
    return true
  }
  return child
}

const block = label => () => { stats.unexpected++; throw new Error('Blocked ' + label + ' in fake doctor preload') }
cp.execFile = fakeExecFile; cp.spawn = fakeSpawn
for (const fn of ['execFileSync', 'exec', 'execSync', 'spawnSync', 'fork']) cp[fn] = block(fn)
globalThis.fetch = async () => { stats.unexpected++; throw new Error('Blocked fetch in fake doctor preload') }
http.request = http.get = block('http'); https.request = https.get = block('https')
net.connect = net.createConnection = block('net'); tls.connect = block('tls')
syncBuiltinESMExports()

process.on('exit', () => {
  const seen = stats.probes.execFile + stats.probes.spawn
  process.stderr.write(JSON.stringify({
    fakeDoctor: true, probes: stats.probes, targetMatch: seen > 0 && stats.targetMatch,
    absolute: seen > 0 && stats.absolute, shellFalse: seen > 0 && stats.shellFalse,
    methods: stats.methods, unexpected: stats.unexpected
  }) + '\n')
})
