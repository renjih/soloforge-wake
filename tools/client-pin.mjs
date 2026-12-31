// Client executable resolution, canonical SHA-256 pinning, redirect/drift
// detection, and read-only catalog/account/version parsing. No shell execution.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync} from 'node:fs'
import {delimiter, isAbsolute, join} from 'node:path'
import {sha256} from '../src/research/files.mjs'

export const CLIENT_DRIFT = 'client-drift'
export const MODEL_UNAVAILABLE = 'model-unavailable'

const SHA256_HEX = /^[a-f0-9]{64}$/
const MODEL_ID = /^[a-zA-Z0-9._-]{1,128}$/
const AGY_MODEL_ID = /^gemini-[a-z0-9-]+$/
const AGY_CATALOG_ID = /^[a-z][a-z0-9._-]*-[a-z0-9._-]+$/
const AGY_CATALOG_ERROR_PREFIX = /^(?:error|warn|warning|fatal|failed|exception|traceback|rate-limit|non-existent|service-unavailable|timeout|unavailable|invalid|unknown)(?:-|$)/i
const AGY_LOGIN_STATUS = /^Signed in as ([^\s@()<>]{1,64}@[^\s@()<>]{3,253}) \(Google OAuth\)\.$/
const AGY_MODELS_STDERR = /^(?:Fetching available models\.\.\.(?:\r?\n)?)?$/
const AGY_MODELS_CONTROL = /[\x00-\x08\x0a-\x1f\x7f]/
const AGY_EMAIL_LOCAL = /^[A-Za-z0-9._%+-]{1,64}$/
const AGY_EMAIL_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const AGY_EMAIL_TLD = /^[A-Za-z]{2,63}$/
const MAX_AGY_MODELS = 5000
const CODEX_AUTH_KEYS = ['type', 'authMode', 'auth_mode', 'method']
const CODEX_USER_ID_KEYS = ['userId', 'user_id', 'id', 'sub']
const CODEX_EMAIL_KEYS = ['email', 'emailAddress', 'email_address']
const CODEX_SCOPE_KEYS = ['accountId', 'account_id', 'workspaceId', 'workspace_id', 'orgId', 'org_id']
const CODEX_MODEL_KEYS = ['model', 'id', 'slug']
const CODEX_POSITIVE_FLAGS = ['selectable', 'available', 'supported', 'enabled']
const CODEX_DEFAULT_KEYS = ['isDefault', 'is_default']
const CODEX_HIDDEN_VISIBILITY = /^(?:hide|hidden|none)$/i
const CODEX_VISIBLE_VISIBILITY = /^(?:list|show|visible|public|default)$/i
const SAFE_TOKEN = /^[a-zA-Z0-9._/-]{1,64}$/
const ALLOWED_ENV = /^(?:PATH|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|HOMEDRIVE|HOMEPATH|HOME|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_ALL|XDG_CONFIG_HOME|XDG_RUNTIME_DIR|SHELL|PATHEXT|ComSpec|USERNAME|USER)$/i
const SHELL_SCRIPT_EXT = /\.(?:cmd|bat|ps1|psm1|psd1|sh|bash|zsh|dash|ksh|csh|tcsh|fish|vbs|vbe|wsf|wsh)$/i
const SHELL_SHEBANG = /^#!\s*(?:\/\S*\/)?(?:env(?:\s+-\S+)*\s+)?(?:sh|bash|zsh|dash|ash|ksh|csh|tcsh|fish|pwsh|powershell)(?:\s|$)/i
const APPX_CODEX_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  '$p = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Sort-Object -Property { [version]$_.Version } -Descending | Select-Object -First 1',
  'if ($p -and $p.InstallLocation) { [Console]::Out.WriteLine($p.InstallLocation) }'
].join('; ')

export function clientDriftError(message) {
  const err = new Error(message)
  err.code = CLIENT_DRIFT
  return err
}

export function modelUnavailableError(message) {
  const err = new Error(message)
  err.code = MODEL_UNAVAILABLE
  return err
}

export function privateEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env ?? {}).filter(([name]) => ALLOWED_ENV.test(name)))
}

export const isSha256 = value => typeof value === 'string' && SHA256_HEX.test(value)
export const isShellScriptPath = value => typeof value === 'string' && SHELL_SCRIPT_EXT.test(value.trim())

export function isAbsolutePath(value) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f]/.test(value)) return false
  if (!isAbsolute(value)) return false
  if (process.platform === 'win32') {
    return /^[A-Za-z]:[\\/]|^\\\\[^\\/]+[\\/][^\\/]+/.test(value)
  }
  return true
}

export function isAbsoluteExecutablePath(value) {
  return isAbsolutePath(value) && !/[\\/]$/.test(value) && !isShellScriptPath(value)
}

export function samePathSpelling(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b
}

export function hasClientPin(spec) {
  if (!spec || typeof spec !== 'object') return false
  return (spec.pin !== undefined && spec.pin !== null) ||
    spec.executable !== undefined || spec.executableSha256 !== undefined
}

function sameFileState(a, b) {
  return a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
}

function inspectRegularFile(target) {
  if (!isAbsolutePath(target) || /[\\/]$/.test(target)) return {error: 'invalid-path'}
  if (isShellScriptPath(target)) return {error: 'script'}
  let real
  try {
    real = realpathSync(target)
  } catch (e) {
    return {error: e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? 'missing' : 'unreadable'}
  }
  if (isShellScriptPath(real)) return {error: 'script'}
  let fd
  try {
    const linfo = lstatSync(real, {bigint: true})
    if (!linfo.isFile()) return {error: 'not-regular'}
    fd = openSync(real, 'r')
    const before = fstatSync(fd, {bigint: true})
    if (!before.isFile()) return {error: 'not-regular'}
    if (!sameFileState(linfo, before)) return {error: 'changed'}
    const hash = createHash('sha256')
    const buf = Buffer.allocUnsafe(65536)
    let n, first = true, total = 0n
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) {
      if (first) {
        const line = buf.subarray(0, Math.min(n, 256)).toString('utf8').split(/\r?\n/, 1)[0]
        if (SHELL_SHEBANG.test(line)) return {error: 'script'}
        first = false
      }
      total += BigInt(n)
      hash.update(n === buf.length ? buf : buf.subarray(0, n))
    }
    const after = fstatSync(fd, {bigint: true})
    if (!after.isFile() || total !== before.size || !sameFileState(before, after)) {
      return {error: 'changed'}
    }
    const realAfter = realpathSync(target)
    if (!samePathSpelling(real, realAfter)) return {error: 'changed'}
    const linfoAfter = lstatSync(realAfter, {bigint: true})
    if (!linfoAfter.isFile() || !sameFileState(after, linfoAfter)) {
      return {error: 'changed'}
    }
    return {file: real, sha256: hash.digest('hex')}
  } catch (e) {
    return {error: e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? 'missing' : 'unreadable'}
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// Verify exact canonical path spelling (detecting symlink/junction redirects) and SHA-256.
export function verifyClientFile(target, expectedSha256) {
  if (!isAbsoluteExecutablePath(target)) throw clientDriftError('Pinned client executable path is invalid')
  if (!isSha256(expectedSha256)) throw clientDriftError('Pinned client executable sha256 digest is invalid')
  const inspected = inspectRegularFile(target)
  if (inspected.error === 'missing') throw clientDriftError('Pinned client executable missing')
  if (inspected.error === 'script') throw clientDriftError('Pinned client executable cannot be a shell script')
  if (inspected.error === 'changed') throw clientDriftError('Pinned client executable changed during verification')
  if (inspected.error) throw clientDriftError('Pinned client executable is not a readable regular file')
  if (!samePathSpelling(target, inspected.file)) {
    throw clientDriftError('Pinned client executable path redirected')
  }
  if (inspected.sha256 !== expectedSha256) {
    throw clientDriftError('Pinned client executable sha256 digest mismatch')
  }
  return {file: inspected.file, sha256: inspected.sha256}
}

function isValidEvidence(evidence, client) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false
  const required = client === 'codex'
    ? ['binary', 'version', 'account', 'catalog', 'catalogDefault', 'quota']
    : ['binary', 'version', 'account', 'catalog', 'quota']
  for (const key of required) {
    if (typeof evidence[key] !== 'string' || !SAFE_TOKEN.test(evidence[key])) return false
  }
  return Object.values(evidence).every(v => typeof v === 'string' && SAFE_TOKEN.test(v))
}

export function validatePinObject(pin, expectedClient) {
  if (!pin || typeof pin !== 'object' || Array.isArray(pin)) {
    throw clientDriftError('Invalid persisted client pin')
  }
  if (!['codex', 'agy'].includes(pin.client)) throw clientDriftError('Unsupported pinned client')
  if (expectedClient && pin.client !== expectedClient) {
    throw clientDriftError('Pinned client identity mismatch')
  }
  if (!isAbsoluteExecutablePath(pin.file) || !isSha256(pin.sha256)) {
    throw clientDriftError('Invalid persisted client executable pin')
  }
  if (typeof pin.source !== 'string' || !SAFE_TOKEN.test(pin.source)) {
    throw clientDriftError('Invalid persisted client source')
  }
  if (typeof pin.version !== 'string' || !pin.version || pin.version.length > 128 || /[\x00-\x1f]/.test(pin.version)) {
    throw clientDriftError('Invalid persisted client version')
  }
  if (!['explicit', 'catalog-default'].includes(pin.mode)) {
    throw clientDriftError('Invalid persisted client model mode')
  }
  if (pin.client === 'agy' && pin.mode !== 'explicit') {
    throw clientDriftError('Invalid persisted client model mode')
  }
  for (const field of ['requestedModel', 'catalogDefault', 'effectiveModel', 'serviceModel']) {
    if (pin[field] !== 'unknown' && !(typeof pin[field] === 'string' && MODEL_ID.test(pin[field]))) {
      throw clientDriftError('Invalid persisted client model binding')
    }
  }
  if (pin.effectiveModel === 'unknown') {
    throw clientDriftError('Persisted client pin requires a positive effective model')
  }
  if (pin.mode === 'explicit') {
    if (pin.requestedModel === 'unknown' || pin.effectiveModel !== pin.requestedModel) {
      throw clientDriftError('Explicit client pin model mismatch')
    }
  } else {
    if (pin.requestedModel !== 'unknown' || pin.catalogDefault === 'unknown' ||
        pin.effectiveModel !== pin.catalogDefault) {
      throw clientDriftError('Catalog-default client pin model mismatch')
    }
  }
  if (pin.client === 'agy' && !AGY_MODEL_ID.test(pin.effectiveModel)) {
    throw clientDriftError('Invalid persisted Gemini model binding')
  }
  if (!isSha256(pin.accountDigest)) {
    throw clientDriftError('Invalid persisted client account digest')
  }
  if (!isValidEvidence(pin.evidence, pin.client)) {
    throw clientDriftError('Invalid persisted client evidence')
  }
  return pin
}

function systemPowerShellPath(env) {
  const root = env.SystemRoot || env.SYSTEMROOT || process.env.SystemRoot || process.env.SYSTEMROOT
  if (!isAbsolutePath(root)) return null
  const ps = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return inspectRegularFile(ps).file ?? null
}

function discoverWindowsCodexAppx(env) {
  const ps = systemPowerShellPath(env)
  if (!ps) return null
  try {
    const out = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', APPX_CODEX_SCRIPT], {
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 256 * 1024,
      env: privateEnv(env)
    })
    const installDir = out.split(/\r?\n/).map(line => line.trim()).find(Boolean)
    if (!installDir || !isAbsolutePath(installDir)) return null
    const info = inspectRegularFile(join(installDir, 'app', 'resources', 'codex.exe'))
    return info.file ? {file: info.file, sha256: info.sha256, source: 'windows-appx'} : null
  } catch {
    return null
  }
}

function readPathVar(env) {
  if (!env || typeof env !== 'object') return ''
  if (typeof env.PATH === 'string') return env.PATH
  if (typeof env.Path === 'string') return env.Path
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === 'path' && typeof v === 'string') return v
  }
  return ''
}

function discoverFromPath(client, env) {
  const raw = readPathVar(env)
  if (!raw) return null
  let cwd = null
  try { cwd = realpathSync(process.cwd()) } catch { cwd = null }
  const binaryName = client + (process.platform === 'win32' ? '.exe' : '')
  for (const entry of raw.split(delimiter)) {
    let dir = entry
    if (process.platform === 'win32' && dir.length >= 2 && dir.startsWith('"') && dir.endsWith('"')) {
      dir = dir.slice(1, -1)
    }
    if (!dir || !dir.trim() || !isAbsolutePath(dir)) continue
    let realDir = dir
    try { realDir = realpathSync(dir) } catch { continue }
    if (cwd && samePathSpelling(realDir, cwd)) continue
    const info = inspectRegularFile(join(dir, binaryName))
    if (info.file) return {file: info.file, sha256: info.sha256, source: 'path'}
  }
  return null
}

export function resolveClient(spec, env = process.env) {
  if (!spec || typeof spec !== 'object' || !['codex', 'agy'].includes(spec.client)) {
    throw new Error('Unsupported client')
  }
  const hasExplicit = spec.executable !== undefined || spec.executableSha256 !== undefined
  const hasPersisted = spec.pin !== undefined && spec.pin !== null

  if (hasExplicit || hasPersisted) {
    let targetFile, targetSha256, source
    if (hasExplicit) {
      if (spec.executable === undefined || spec.executableSha256 === undefined) {
        throw clientDriftError('Executable pin requires both executable and executableSha256')
      }
      if (!isAbsoluteExecutablePath(spec.executable)) {
        throw clientDriftError('Pinned client executable path is invalid')
      }
      if (!isSha256(spec.executableSha256)) {
        throw clientDriftError('Pinned client executable sha256 digest is invalid')
      }
      targetFile = spec.executable
      targetSha256 = spec.executableSha256
      source = 'explicit'
    }
    if (hasPersisted) {
      const pin = validatePinObject(spec.pin, spec.client)
      if (hasExplicit) {
        if (!samePathSpelling(spec.executable, pin.file)) {
          throw clientDriftError('Pinned client executable path mismatch')
        }
        if (spec.executableSha256 !== pin.sha256) {
          throw clientDriftError('Pinned client executable sha256 digest mismatch')
        }
      }
      targetFile = pin.file
      targetSha256 = pin.sha256
      source = pin.source
    }
    const verified = verifyClientFile(targetFile, targetSha256)
    return {
      file: verified.file,
      sha256: verified.sha256,
      source
    }
  }

  // Only perform Windows desktop AppX discovery for real process.env at initial resolution.
  if (process.platform === 'win32' && spec.client === 'codex' && env === process.env) {
    const desktop = discoverWindowsCodexAppx(env)
    if (desktop) return desktop
  }
  const found = discoverFromPath(spec.client, env)
  if (found) return found
  const err = new Error('Client executable missing')
  err.code = 'ENOENT'
  throw err
}

export function assertDispatchPin(spec, env = process.env) {
  if (!spec || typeof spec !== 'object' || !['codex', 'agy'].includes(spec.client)) {
    throw clientDriftError('Unsupported client for pinned dispatch')
  }
  if (!spec.pin) throw clientDriftError('Live dispatch requires a verified persisted client pin')
  const pin = validatePinObject(spec.pin, spec.client)
  const resolved = resolveClient(spec, env)
  if (spec.model !== undefined && spec.model !== null) {
    if (pin.mode !== 'explicit' || pin.requestedModel !== spec.model || pin.effectiveModel !== spec.model) {
      throw clientDriftError('Requested model differs from pinned client binding')
    }
  } else if (spec.client === 'codex' && pin.mode !== 'catalog-default') {
    throw clientDriftError('Pinned client model mode mismatch')
  }
  return {
    file: resolved.file,
    sha256: resolved.sha256,
    source: resolved.source,
    effectiveModel: pin.effectiveModel,
    accountDigest: pin.accountDigest,
    pin
  }
}

export function comparePinObservations(persisted, observed) {
  const pin = validatePinObject(persisted, observed.client)
  if (!samePathSpelling(pin.file, observed.file)) {
    throw clientDriftError('Pinned client executable path mismatch')
  }
  if (pin.sha256 !== observed.sha256) {
    throw clientDriftError('Pinned client executable sha256 digest mismatch')
  }
  if (pin.version !== 'unknown' && (!observed.version || observed.version === 'unknown' || pin.version !== observed.version)) {
    throw clientDriftError('Pinned client version drifted')
  }
  if (observed.accountDigest !== undefined && observed.accountDigest !== pin.accountDigest) {
    throw clientDriftError('Account identity differs from pinned client binding')
  }
  if (observed.mode !== undefined && pin.mode !== observed.mode) {
    throw clientDriftError('Client model selection mode differs from pinned binding')
  }
  if (observed.requestedModel !== undefined && pin.requestedModel !== observed.requestedModel) {
    throw clientDriftError('Requested model differs from pinned client binding')
  }
  if (pin.mode === 'catalog-default' && observed.catalogDefault !== undefined &&
      pin.catalogDefault !== observed.catalogDefault) {
    throw clientDriftError('Codex catalog default drifted from pinned binding')
  }
  if (observed.effectiveModel !== undefined && pin.effectiveModel !== observed.effectiveModel) {
    throw clientDriftError('Effective model drifted from pinned binding')
  }
  return pin
}

export function accountDigestFor(client, fields) {
  if (!fields || typeof fields !== 'object') return 'unknown'
  const entries = Object.entries(fields)
    .filter(([, v]) => typeof v === 'string' && v.trim())
    .sort(([a], [b]) => a.localeCompare(b))
  if (!entries.length) return 'unknown'
  return sha256(JSON.stringify({v: 1, client, identity: Object.fromEntries(entries)}))
}

function isStableId(raw) {
  return typeof raw === 'string' && raw.length >= 1 && raw.length <= 128 && !/[\x00-\x1f\x7f\s]/.test(raw)
}

function collectConsistentAlias(objects, keys, normalize, validate) {
  let value = null
  for (const obj of objects) {
    for (const key of keys) {
      if (!Object.hasOwn(obj, key) || obj[key] === undefined || obj[key] === null) continue
      if (typeof obj[key] !== 'string') return {invalid: true, value: null}
      const normalized = normalize(obj[key])
      if (!normalized || !validate(normalized)) return {invalid: true, value: null}
      if (value !== null && value !== normalized) return {invalid: true, value: null}
      value = normalized
    }
  }
  return {invalid: false, value}
}

export function parseCodexAccount(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return {status: 'missing', digest: 'unknown'}
  }
  const hasNested = Object.hasOwn(result, 'account')
  const acct = hasNested ? result.account : result
  if (acct === null) return {status: 'unauthenticated', digest: 'unknown'}
  if (!acct || typeof acct !== 'object' || Array.isArray(acct)) {
    return {status: 'missing', digest: 'unknown'}
  }
  const sources = hasNested ? [acct, result] : [acct]
  const auth = collectConsistentAlias(sources, CODEX_AUTH_KEYS, s => s.trim().toLowerCase(), Boolean)
  if (auth.invalid || !auth.value) return {status: 'missing', digest: 'unknown'}
  if (auth.value !== 'chatgpt') return {status: 'forbidden-auth', digest: 'unknown'}

  const email = collectConsistentAlias(sources, CODEX_EMAIL_KEYS, s => s.trim().toLowerCase(), isStrictEmail)
  const userId = collectConsistentAlias(sources, CODEX_USER_ID_KEYS, s => s.trim(), isStableId)
  if (email.invalid || userId.invalid || (!email.value && !userId.value)) {
    return {status: 'missing', digest: 'unknown'}
  }
  const identity = {kind: 'chatgpt'}
  if (email.value) identity.email = email.value
  if (userId.value) identity.userId = userId.value
  for (const key of CODEX_SCOPE_KEYS) {
    if (!Object.hasOwn(acct, key) || acct[key] === undefined || acct[key] === null) continue
    if (typeof acct[key] !== 'string' || !isStableId(acct[key].trim())) {
      return {status: 'missing', digest: 'unknown'}
    }
    if (!identity.accountId) identity.accountId = acct[key].trim()
  }
  return {status: 'verified', digest: accountDigestFor('codex', identity)}
}

export function parseVersionOutput(stdout = '', stderr = '') {
  const combined = [stdout, stderr].filter(x => typeof x === 'string').join('\n')
  const line = combined.split(/\r?\n/).map(s => s.trim()).find(Boolean)
  if (!line || line.length > 80 || /[\x00-\x1f\\/@]/.test(line)) {
    return {version: 'unknown', evidence: 'unavailable'}
  }
  if (/^(?:error|usage|unknown|unexpected|unrecognized|invalid)\b/i.test(line)) {
    return {version: 'unknown', evidence: 'unsupported'}
  }
  return {version: line, evidence: '--version'}
}

function readOptionalBoolean(entry, key) {
  if (!Object.hasOwn(entry, key) || entry[key] === undefined || entry[key] === null) return undefined
  if (typeof entry[key] !== 'boolean') throw new Error('Invalid Codex model catalog entry')
  return entry[key]
}

function parseCodexCatalogEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid Codex model catalog entry')
  }
  const primaryRes = collectConsistentAlias([raw], CODEX_MODEL_KEYS, s => s.trim(), v => MODEL_ID.test(v))
  if (primaryRes.invalid || !primaryRes.value) {
    throw new Error('Invalid Codex model catalog entry')
  }

  const hidden = readOptionalBoolean(raw, 'hidden')
  let visHidden
  if (Object.hasOwn(raw, 'visibility') && raw.visibility !== undefined && raw.visibility !== null) {
    if (typeof raw.visibility !== 'string' || !raw.visibility.trim()) {
      throw new Error('Invalid Codex model catalog entry')
    }
    const vis = raw.visibility.trim()
    if (CODEX_HIDDEN_VISIBILITY.test(vis)) visHidden = true
    else if (CODEX_VISIBLE_VISIBILITY.test(vis)) visHidden = false
    else throw new Error('Invalid Codex model catalog entry')
  }
  if (hidden !== undefined && visHidden !== undefined && hidden !== visHidden) {
    throw new Error('Invalid Codex model catalog entry')
  }

  const positiveFlags = CODEX_POSITIVE_FLAGS.map(k => readOptionalBoolean(raw, k)).filter(v => v !== undefined)
  const hasExplicitFalse = positiveFlags.includes(false)
  const hasExplicitTrue = positiveFlags.includes(true)
  const isHidden = hidden === true || visHidden === true
  if ((isHidden && hasExplicitTrue) || (hasExplicitFalse && hasExplicitTrue)) {
    throw new Error('Invalid Codex model catalog entry')
  }
  const selectable = !isHidden && !hasExplicitFalse

  const defaultFlags = CODEX_DEFAULT_KEYS.map(k => readOptionalBoolean(raw, k)).filter(v => v !== undefined)
  if (defaultFlags.length > 1 && defaultFlags.some(v => v !== defaultFlags[0])) {
    throw new Error('Invalid Codex model catalog entry')
  }
  const isDefault = defaultFlags[0] === true
  if (isDefault && !selectable) {
    throw new Error('Invalid Codex model catalog entry')
  }
  return {primary: primaryRes.value, selectable, isDefault}
}

export function parseCodexCatalog(catalog) {
  const rawList = Array.isArray(catalog) ? catalog
    : (catalog && typeof catalog === 'object' && Array.isArray(catalog.data) ? catalog.data
      : (catalog && typeof catalog === 'object' && Array.isArray(catalog.models) ? catalog.models : null))
  if (!Array.isArray(rawList)) throw new Error('Invalid Codex model catalog')

  const entries = []
  const byPrimary = new Map()
  const selectableIds = new Set()
  const defaults = new Set()

  for (const raw of rawList) {
    const entry = parseCodexCatalogEntry(raw)
    const prev = byPrimary.get(entry.primary)
    if (prev) {
      if (prev.selectable !== entry.selectable || prev.isDefault !== entry.isDefault) {
        throw new Error('Invalid Codex model catalog entry')
      }
      continue
    }
    byPrimary.set(entry.primary, entry)
    entries.push(entry)
    if (entry.selectable) {
      selectableIds.add(entry.primary)
      if (entry.isDefault) defaults.add(entry.primary)
    }
  }

  let defaultModel = 'unknown'
  let defaultEvidence = 'missing'
  if (defaults.size === 1) {
    defaultModel = [...defaults][0]
    defaultEvidence = 'unique-default'
  } else if (defaults.size > 1) {
    defaultEvidence = 'ambiguous-defaults'
  }

  return {entries, selectableIds, defaultModel, defaultEvidence}
}

export function checkCodexModel(catalog, model) {
  if (typeof model !== 'string' || !MODEL_ID.test(model.trim())) {
    throw new Error('Invalid Codex model identifier')
  }
  const target = model.trim()
  const parsed = parseCodexCatalog(catalog)
  if (!parsed.entries.length) {
    throw new Error('Codex model catalog is empty')
  }
  const match = parsed.entries.find(e => e.selectable && e.primary === target)
  if (!match) {
    throw modelUnavailableError('Codex model unavailable in account catalog')
  }
  return {model: match.primary, isDefault: match.isDefault, selectable: true}
}

function isStrictEmail(raw) {
  if (typeof raw !== 'string' || raw.length < 5 || raw.length > 254 || /[\x00-\x1f\s]/.test(raw)) {
    return false
  }
  const at = raw.indexOf('@')
  if (at <= 0 || at !== raw.lastIndexOf('@')) return false
  const local = raw.slice(0, at)
  const domain = raw.slice(at + 1)
  if (!AGY_EMAIL_LOCAL.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return false
  }
  if (domain.length < 3 || domain.length > 253) return false
  const labels = domain.split('.')
  if (labels.length < 2) return false
  if (!labels.every(label => AGY_EMAIL_LABEL.test(label))) return false
  return AGY_EMAIL_TLD.test(labels[labels.length - 1])
}

export function parseAgyLoginStatus(stdout = '', stderr = '') {
  if (typeof stdout !== 'string' || (stderr !== undefined && stderr !== null && typeof stderr !== 'string')) {
    return {status: 'unverified', digest: 'unknown'}
  }
  if (typeof stderr === 'string' && stderr.trim().length > 0) {
    return {status: 'unverified', digest: 'unknown'}
  }
  const singleLine = stdout.replace(/\r?\n$/, '')
  if (!singleLine || /[\r\n\x00-\x1f]/.test(singleLine)) {
    return {status: 'unverified', digest: 'unknown'}
  }
  const match = AGY_LOGIN_STATUS.exec(singleLine)
  if (!match || !isStrictEmail(match[1])) {
    return {status: 'unverified', digest: 'unknown'}
  }
  const email = match[1].toLowerCase()
  return {
    status: 'verified',
    digest: accountDigestFor('agy', {email, kind: 'google-oauth'})
  }
}

export function parseAgyModels(stdout = '', stderr = '') {
  if (typeof stdout !== 'string' || (stderr !== undefined && stderr !== null && typeof stderr !== 'string')) {
    throw new Error('AGY model catalog temporarily unavailable')
  }
  if (typeof stderr === 'string' && !AGY_MODELS_STDERR.test(stderr)) {
    throw new Error('AGY model catalog temporarily unavailable')
  }
  const rawLines = stdout.split(/\r?\n/).filter(line => line.trim().length > 0)
  if (!rawLines.length || rawLines.length > MAX_AGY_MODELS) {
    throw new Error('AGY model catalog temporarily unavailable')
  }
  const models = new Set()
  const entries = []
  for (const rawLine of rawLines) {
    if (AGY_MODELS_CONTROL.test(rawLine)) {
      throw new Error('AGY model catalog temporarily unavailable')
    }
    let id
    if (rawLine.includes('\t')) {
      const parts = rawLine.split('\t')
      if (parts.length !== 2 || !parts[0] || parts[0] !== parts[0].trim() || !parts[1].trim()) {
        throw new Error('AGY model catalog temporarily unavailable')
      }
      id = parts[0]
    } else {
      id = rawLine.trim().split(/ +/)[0]
    }
    if (!id || id.length > 128 || !AGY_CATALOG_ID.test(id) || AGY_CATALOG_ERROR_PREFIX.test(id)) {
      throw new Error('AGY model catalog temporarily unavailable')
    }
    if (!models.has(id)) {
      models.add(id)
      entries.push(id)
    }
  }
  return {models, entries}
}

export function checkAgyModel(stdout, model, stderr = '') {
  if (typeof model !== 'string' || !AGY_MODEL_ID.test(model)) {
    throw modelUnavailableError('Pinned Gemini model unavailable')
  }
  const parsed = parseAgyModels(stdout, stderr)
  if (!parsed.models.has(model)) {
    throw modelUnavailableError('Pinned Gemini model unavailable')
  }
  return {model, selectable: true}
}
