import {requireThat as check} from '../wake/files.mjs'

export const localClients = new Set(['codex', 'agy'])
export const clientBlockerCodes = new Set(['client-drift', 'model-unavailable'])
export const pinSources = new Set(['path', 'windows-appx', 'explicit'])
export const pinModes = new Set(['explicit', 'catalog-default'])

const SHA256_HEX = /^[a-f0-9]{64}$/
const SHELL_SCRIPT_EXT = /\.(?:cmd|bat|ps1|psm1|psd1|sh|bash|zsh|dash|ksh|csh|tcsh|fish|vbs|vbe|wsf|wsh)$/i

const blockerMessages = Object.freeze({
  'client-drift': 'Pinned client changed or became unavailable; authorize a new run',
  'model-unavailable': 'Pinned model is unavailable for this client; authorize a new run'
})

export const isClientBlocker = code => typeof code === 'string' && clientBlockerCodes.has(code)

export function clientBlockerMessage(code) {
  check(isClientBlocker(code), 'Invalid client blocker')
  return blockerMessages[code]
}

export const isSha256 = x => typeof x === 'string' && SHA256_HEX.test(x)

export function isAbsoluteClientPath(value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || value.trim() !== value) return false
  if (/[\x00-\x1f]/.test(value) || /[\\/]$/.test(value) || SHELL_SCRIPT_EXT.test(value)) return false
  return /^\/(?!\/).+/.test(value) ||
    /^[A-Za-z]:[\\/].+/.test(value) ||
    /^\\\\[^\\/]+[\\/][^\\/]+[\\/].+/.test(value)
}

function normalizeClientPath(value) {
  if (/^[A-Za-z]:[\\/]/.test(value)) return value.replaceAll('/', '\\').replace(/\\+/g, '\\').toLowerCase()
  if (/^\\\\[^\\/]+[\\/][^\\/]+/.test(value)) return '\\\\' + value.slice(2).replaceAll('/', '\\').replace(/\\+/g, '\\').toLowerCase()
  return value.replace(/\/+/g, '/')
}

export const sameClientPath = (a, b) =>
  isAbsoluteClientPath(a) && isAbsoluteClientPath(b) && normalizeClientPath(a) === normalizeClientPath(b)

export const validModelId = x =>
  typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(x) && x !== 'unknown'

export const validServiceModel = x =>
  typeof x === 'string' && x.length > 0 && x.length <= 128 && !/[\x00-\x1f]/.test(x) && x.trim() === x

export const validPinVersion = x =>
  typeof x === 'string' && x.length > 0 && x.length <= 80 && !/[\x00-\x1f]/.test(x) && x.trim() === x

function validEvidence(evidence) {
  return Boolean(evidence) && typeof evidence === 'object' && !Array.isArray(evidence) &&
    Object.entries(evidence).every(([k, v]) =>
      typeof k === 'string' && k.length > 0 && k.length <= 64 &&
      typeof v === 'string' && v.length > 0 && v.length <= 128 && !/[\x00-\x1f]/.test(v))
}

export function validateClientPin(client, pin, spec) {
  check(localClients.has(client), 'Unsupported pinned client')
  check(pin && typeof pin === 'object' && !Array.isArray(pin), 'Missing pinned client identity')
  check(pin.client === client, 'Mismatched pinned client')
  check(isAbsoluteClientPath(pin.file), 'Missing pinned client executable')
  check(isSha256(pin.sha256), 'Missing pinned client digest')
  check(isSha256(pin.accountDigest), 'Missing pinned client account identity')
  check(pinSources.has(pin.source), 'Invalid pinned client source')
  check(validPinVersion(pin.version), 'Missing pinned client version')
  check(pinModes.has(pin.mode), 'Invalid pinned client mode')
  check(pin.serviceModel === 'unknown', 'Pinned service model must be unknown')
  check(validModelId(pin.effectiveModel), 'Missing pinned effective model')
  check(validEvidence(pin.evidence), 'Invalid pinned client evidence')
  check(!['unavailable', 'missing', 'unsupported'].includes(pin.evidence.account),
    'Unverified pinned client account evidence')
  if (pin.mode === 'explicit') {
    check(validModelId(pin.requestedModel) && pin.effectiveModel === pin.requestedModel,
      'Pinned explicit model mismatch')
    check(pin.catalogDefault === 'unknown' || validModelId(pin.catalogDefault),
      'Invalid catalog default pin')
  } else {
    check(client === 'codex', 'Catalog default mode only applies to codex')
    check(pin.requestedModel === 'unknown', 'Invalid requested model for catalog default mode')
    check(validModelId(pin.catalogDefault) && pin.effectiveModel === pin.catalogDefault,
      'Catalog default mode requires a unique known default model')
    check(pin.evidence.catalogDefault === undefined || pin.evidence.catalogDefault === 'unique-default',
      'Catalog default mode requires unique default evidence')
  }
  if (client === 'agy') {
    check(pin.mode === 'explicit', 'Pinned agy client requires explicit mode')
    check(/^gemini-[a-z0-9-]+$/.test(pin.effectiveModel), 'Missing pinned Gemini model')
  }
  if (spec) {
    check(spec.client === client, 'Mismatched pinned client')
    if (spec.model !== undefined && spec.model !== null) {
      check(pin.mode === 'explicit', 'Pinned client mode differs from configuration')
      check(pin.requestedModel === spec.model && pin.effectiveModel === spec.model,
        'Pinned model differs from configuration')
    } else {
      check(client === 'codex' && pin.mode === 'catalog-default' &&
        pin.requestedModel === 'unknown' && pin.effectiveModel === pin.catalogDefault,
        'Pinned default model differs from configuration')
    }
    if (spec.executable !== undefined || spec.executableSha256 !== undefined) {
      check(isAbsoluteClientPath(spec.executable) && isSha256(spec.executableSha256),
        'Invalid configured client executable pin')
      check(sameClientPath(pin.file, spec.executable),
        'Pinned client executable differs from configuration')
      check(pin.sha256 === spec.executableSha256,
        'Pinned client digest differs from configuration')
      check(pin.source === 'explicit',
        'Pinned client source differs from configuration')
    }
  }
  return pin
}

export function validateClientPins(clientPins, clientsOrRoutes) {
  check(clientPins && typeof clientPins === 'object' && !Array.isArray(clientPins), 'Missing pinned clients')
  const specs = Array.isArray(clientsOrRoutes)
    ? clientsOrRoutes.filter(c => localClients.has(c.client))
    : [...(clientsOrRoutes?.host ?? []), ...(clientsOrRoutes?.peer ?? [])]
      .filter(name => localClients.has(name)).map(client => ({client}))
  const keys = Object.keys(clientPins)
  check(specs.length > 0 && keys.length === specs.length &&
    specs.every(s => Object.hasOwn(clientPins, s.client)), 'Incomplete client pins')
  for (const spec of specs) {
    validateClientPin(spec.client, clientPins[spec.client], Array.isArray(clientsOrRoutes) ? spec : undefined)
  }
  return clientPins
}

export function pinDrifted(expected, actual) {
  if (!expected || !actual || typeof expected !== 'object' || typeof actual !== 'object') return true
  if (actual.client !== expected.client || !localClients.has(expected.client)) return true
  if (!sameClientPath(expected.file, actual.file)) return true
  if (!isSha256(expected.sha256) || actual.sha256 !== expected.sha256) return true
  if (!isSha256(expected.accountDigest) || actual.accountDigest !== expected.accountDigest) return true
  if (!validPinVersion(expected.version) || actual.version !== expected.version) return true
  if (!pinModes.has(expected.mode) || actual.mode !== expected.mode) return true
  if (actual.requestedModel !== expected.requestedModel) return true
  if (!validModelId(expected.effectiveModel) || actual.effectiveModel !== expected.effectiveModel) return true
  if (expected.mode === 'catalog-default' &&
      (actual.catalogDefault !== expected.catalogDefault ||
        (actual.evidence?.catalogDefault !== undefined && actual.evidence.catalogDefault !== 'unique-default'))) {
    return true
  }
  if (actual.serviceModel !== undefined && actual.serviceModel !== 'unknown') return true
  return false
}

export function sanitizePinSummary(pin) {
  if (!pin || typeof pin !== 'object' || Array.isArray(pin)) return null
  return {
    client: localClients.has(pin.client) ? pin.client : 'unknown',
    sha256: isSha256(pin.sha256) ? pin.sha256 : 'unknown',
    source: pinSources.has(pin.source) ? pin.source : 'unknown',
    version: validPinVersion(pin.version) ? pin.version : 'unknown',
    mode: pinModes.has(pin.mode) ? pin.mode : 'unknown',
    requestedModel: pin.requestedModel === 'unknown' || validModelId(pin.requestedModel) ? pin.requestedModel : 'unknown',
    catalogDefault: pin.catalogDefault === 'unknown' || validModelId(pin.catalogDefault) ? pin.catalogDefault : 'unknown',
    effectiveModel: validModelId(pin.effectiveModel) ? pin.effectiveModel : 'unknown',
    serviceModel: pin.serviceModel === 'unknown' || validServiceModel(pin.serviceModel) ? pin.serviceModel : 'unknown',
    accountBound: isSha256(pin.accountDigest)
  }
}
