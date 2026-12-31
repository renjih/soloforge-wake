// Machine-checkable public claim verification for bounded review referrals and
// review evidence gating. Pure, linear-time parsing with no external I/O.
import {decode, jsonHash, sha256} from '../src/research/files.mjs'

export const FINDINGS_FILE = 'referral/findings.json'
const MAX_FINDINGS_BYTES = 65536
const MAX_LINE_LENGTH = 4096

const utf8 = new TextDecoder('utf-8', {fatal: true})

const CASE_PREFIX_RE = /^[ \t]*case[ \t]+([A-Za-z0-9][A-Za-z0-9_-]{0,31})[ \t]*\.[ \t]+(.+)$/i
const CONSERVATION_RE = /^inbound[ \t]+(0|[1-9]\d{0,17})[ \t]*,[ \t]*shipped[ \t]+(0|[1-9]\d{0,17})[ \t]*,[ \t]*discarded[ \t]+(0|[1-9]\d{0,17})[ \t]*,[ \t]*remaining[ \t]+(0|-?[1-9]\d{0,17})[ \t]*\.[ \t]*$/i
const COMPLEXITY_RE = /^setup[ \t]+scans[ \t]+([A-Za-z][A-Za-z0-9_]{0,15})[ \t]+(records|items|elements|entries|rows)[ \t]+(once|twice|[1-9]\d{0,17}[ \t]+times?)(?:[ \t]*,[ \t]*then[ \t]+tests[ \t]+(zero|one|two|three|four|five|six|seven|eight|nine|ten|0|[1-9]\d{0,17})[ \t]+(flags?|checks?|bits?|conditions?))?[ \t]*\.[ \t]+total[ \t]+work[ \t]+is[ \t]+o\([ \t]*(1|[A-Za-z][A-Za-z0-9_]{0,15})[ \t]*\)[ \t]+for[ \t]+all[ \t]+([A-Za-z][A-Za-z0-9_]{0,15})[ \t]*\.[ \t]*$/i
const EARLY_EXIT_RE = /^stop[ \t]+when[ \t]+([A-Za-z][A-Za-z0-9_]{0,15})[ \t]*(>=|<=|==|!=|>|<|=)[ \t]*(0|-?[1-9]\d{0,17})[ \t]*,[ \t]*([A-Za-z][A-Za-z0-9_]{0,15})[ \t]*=[ \t]*(0|-?[1-9]\d{0,17})[ \t]*,[ \t]*exits[ \t]+(yes|no)[ \t]*\.[ \t]*$/i

const PASS_WORDS = Object.freeze({once: '1', twice: '2'})
const COUNT_WORDS = Object.freeze({
  zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10'
})
const ALLOWED_FILE_KEYS = new Set(['name', 'text', 'base64', 'size', 'sha256'])

function invalidFindings() {
  return new Error('Invalid public findings')
}

function invalidReviewClaim() {
  return new Error('Invalid public review claim')
}

function decodeUtf8File(file) {
  const bytes = decode(file)
  return {bytes, text: utf8.decode(bytes)}
}

function countJsonColons(text) {
  let colons = 0
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (inString) {
      if (c === 0x5c) i++
      else if (c === 0x22) inString = false
    } else if (c === 0x22) {
      inString = true
    } else if (c === 0x3a) {
      colons++
    }
  }
  return colons
}

// Parse findings JSON with native JSON.parse under a 64 KiB bound.
// Because valid findings are 1..limit flat objects with exactly two string
// fields each ("focus" and "anchor"), every object member in valid RFC 8259
// JSON contributes exactly one ':' token outside string literals. Requiring
// that outside-string ':' count to equal 2 * parsed.length rejects duplicate
// keys (including escaped spellings like "\u0066ocus"), overwritten members,
// nested objects, and unknown keys without maintaining a second JSON parser.
function parseFindingsJson(text, limit) {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_FINDINGS_BYTES) {
    throw invalidFindings()
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw invalidFindings()
  }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > limit) {
    throw invalidFindings()
  }
  if (countJsonColons(text) !== 2 * parsed.length) {
    throw invalidFindings()
  }
  return parsed
}

function makeEvidence(kind, focus, caseId, premises, asserted, expected, rawLine) {
  return {
    id: jsonHash(['public-claim/1', kind, focus, caseId, premises]),
    kind,
    caseId,
    premises,
    asserted,
    expected,
    lineSha256: sha256(Buffer.from(rawLine, 'utf8'))
  }
}

function parsePasses(raw) {
  const lower = raw.toLowerCase()
  if (Object.hasOwn(PASS_WORDS, lower)) return PASS_WORDS[lower]
  const digits = /^[1-9]\d{0,17}/.exec(lower)?.[0]
  return digits ? BigInt(digits).toString() : null
}

function parseCount(raw) {
  const lower = raw.toLowerCase()
  if (Object.hasOwn(COUNT_WORDS, lower)) return COUNT_WORDS[lower]
  return BigInt(lower).toString()
}

function singularUnit(raw) {
  const lower = raw.toLowerCase()
  return lower.endsWith('s') ? lower.slice(0, -1) : lower
}

function evalComparison(value, op, threshold) {
  if (op === '>=') return value >= threshold
  if (op === '<=') return value <= threshold
  if (op === '>') return value > threshold
  if (op === '<') return value < threshold
  if (op === '==' || op === '=') return value === threshold
  if (op === '!=') return value !== threshold
  return null
}

function parseClaimLine(rawLine) {
  if (rawLine.length < 20 || rawLine.length > MAX_LINE_LENGTH) return null
  const prefix = CASE_PREFIX_RE.exec(rawLine)
  if (!prefix) return null
  const caseId = prefix[1]
  const body = prefix[2]

  let m = CONSERVATION_RE.exec(body)
  if (m) {
    const inbound = BigInt(m[1])
    const shipped = BigInt(m[2])
    const discarded = BigInt(m[3])
    const assertedVal = BigInt(m[4])
    const expectedVal = inbound - shipped - discarded
    const premises = {
      inbound: inbound.toString(),
      shipped: shipped.toString(),
      discarded: discarded.toString()
    }
    const asserted = assertedVal.toString()
    const expected = expectedVal.toString()
    return {
      focus: 'accounting',
      contradiction: assertedVal !== expectedVal,
      evidence: makeEvidence('conservation', 'accounting', caseId, premises, asserted, expected, rawLine)
    }
  }

  m = COMPLEXITY_RE.exec(body)
  if (m) {
    const variable = m[1]
    const noun = m[2].toLowerCase()
    const passes = parsePasses(m[3])
    const tests = m[4] !== undefined ? parseCount(m[4]) : null
    const unit = m[5] !== undefined ? singularUnit(m[5]) : null
    const bound = m[6]
    const quantVar = m[7]
    if (!passes || variable !== quantVar) return null
    if (bound !== '1' && bound !== variable) return null
    const premises = {variable, noun, passes, tests, unit}
    const asserted = bound === '1' ? 'O(1)' : `O(${variable})`
    const expected = `O(${variable})`
    return {
      focus: 'complexity',
      contradiction: asserted !== expected,
      evidence: makeEvidence('complexity', 'complexity', caseId, premises, asserted, expected, rawLine)
    }
  }

  m = EARLY_EXIT_RE.exec(body)
  if (m) {
    const variable = m[1]
    const op = m[2]
    const threshold = BigInt(m[3])
    const valueVar = m[4]
    const value = BigInt(m[5])
    if (variable !== valueVar) return null
    const truth = evalComparison(value, op, threshold)
    if (truth === null) return null
    const premises = {
      variable,
      op,
      threshold: threshold.toString(),
      value: value.toString()
    }
    const asserted = m[6].toLowerCase()
    const expected = truth ? 'yes' : 'no'
    return {
      focus: 'ties',
      contradiction: asserted !== expected,
      evidence: makeEvidence('early-exit', 'ties', caseId, premises, asserted, expected, rawLine)
    }
  }

  return null
}

function scanReport(text, name, fileSha256) {
  const claims = []
  const byLine = new Map()
  const byId = new Map()
  let lineNo = 1
  let start = 0
  const len = text.length

  while (start <= len) {
    let end = text.indexOf('\n', start)
    const atEnd = end === -1
    if (atEnd) end = len
    const rawLine = end > start && text.charCodeAt(end - 1) === 0x0d
      ? text.slice(start, end - 1)
      : text.slice(start, end)
    const parsed = parseClaimLine(rawLine)
    if (parsed) {
      const claim = {
        focus: parsed.focus,
        contradiction: parsed.contradiction,
        location: {name, sha256: fileSha256, line: lineNo},
        evidence: parsed.evidence
      }
      claims.push(claim)
      byLine.set(lineNo, claim)
      const list = byId.get(claim.evidence.id)
      if (list) list.push(claim)
      else byId.set(claim.evidence.id, [claim])
    }
    if (atEnd) break
    start = end + 1
    lineNo++
  }

  return {claims, byLine, byId}
}

function countNewlinesBefore(text, index) {
  let count = 0
  let pos = text.indexOf('\n')
  while (pos !== -1 && pos < index) {
    count++
    pos = text.indexOf('\n', pos + 1)
  }
  return count
}

// Normalize logical artifact paths before reserved-name checks: NFKC folds
// compatibility aliases, stripping Unicode format/control characters removes
// zero-width and bidi overrides, and trimming each segment (including trailing
// dots/spaces) rejects spoofed reserved aliases across platforms.
function normalizedSegments(name) {
  if (typeof name !== 'string') return null
  return name
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, '')
    .replaceAll('\\', '/')
    .split('/')
    .map(part => part.trim().replace(/[.\s]+$/g, '').toLowerCase())
    .filter(Boolean)
}

export function isReferralPath(name) {
  const parts = normalizedSegments(name)
  if (!parts || parts.length === 0) return false
  return parts.includes('referral') || parts[parts.length - 1] === 'findings.json'
}

export function isReservedResearchPath(name, {success = false} = {}) {
  const parts = normalizedSegments(name)
  if (!parts || parts.length === 0) return true
  const last = parts[parts.length - 1]
  if (parts.includes('amendment')) return true
  if (last === 'unmodified.json') return true
  if (parts.length >= 2 && parts[parts.length - 2] === 'log' && last === 'wake-verification.json') {
    return true
  }
  const joined = parts.join('/')
  if (joined === 'solution/data/holdout.json' || joined.endsWith('/solution/data/holdout.json')) {
    return true
  }
  if (success) {
    if (parts.includes('referral') || parts.includes('witness') || last === 'findings.json') {
      return true
    }
  }
  return false
}

function allowedSlotsFor(header) {
  if (header.details?.verdicts !== undefined &&
      (!Array.isArray(header.details.verdicts) || !header.details.verdicts.includes('dispute'))) {
    return []
  }
  if (header.stage === 'review') return ['plan', 'answer']
  if (header.stage === 'decide') return ['plan', 'answer', 'review', 'reverse']
  return []
}

function clonePlain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

export function readFindings(request, value, slot) {
  const header = request?.header
  if (!header || header.protocol !== 2 || header.autoRepair !== true ||
      header.actor !== 'host' || header.details?.findingLimit !== 2) {
    return undefined
  }
  const submittedFiles = value?.files
  if (!Array.isArray(submittedFiles)) return undefined
  const referralFiles = submittedFiles.filter(f => isReferralPath(f?.name))
  if (referralFiles.length === 0) return undefined

  if (referralFiles.length !== 1) throw invalidFindings()
  const attachment = referralFiles[0]
  if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment) ||
      attachment.name !== FINDINGS_FILE ||
      !Object.keys(attachment).every(k => ALLOWED_FILE_KEYS.has(k))) {
    throw invalidFindings()
  }

  const allowedSlots = allowedSlotsFor(header)
  if (typeof slot !== 'string' || !allowedSlots.includes(slot)) throw invalidFindings()
  if (!value?.data || typeof value.data !== 'object' || Array.isArray(value.data)) throw invalidFindings()
  if (value.hold !== undefined && (typeof value.hold !== 'string' || !value.hold.trim())) throw invalidFindings()
  if (value.data.verdict !== `revise-${slot}`) throw invalidFindings()
  if (typeof value.data.focus !== 'string' || typeof value.data.anchor !== 'string') throw invalidFindings()

  let rawFindingsText
  try {
    const {bytes, text} = decodeUtf8File(attachment)
    if (bytes.length === 0 || bytes.length > MAX_FINDINGS_BYTES) throw invalidFindings()
    if (attachment.size !== undefined && attachment.size !== bytes.length) throw invalidFindings()
    if (attachment.sha256 !== undefined && attachment.sha256 !== sha256(bytes)) throw invalidFindings()
    rawFindingsText = text
  } catch {
    throw invalidFindings()
  }

  const parsed = parseFindingsJson(rawFindingsText, header.details.findingLimit)

  const entries = parsed.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalidFindings()
    const keys = Object.keys(entry)
    if (keys.length !== 2 || !Object.hasOwn(entry, 'focus') || !Object.hasOwn(entry, 'anchor')) {
      throw invalidFindings()
    }
    const {focus, anchor} = entry
    if (typeof focus !== 'string' || typeof anchor !== 'string') throw invalidFindings()
    if (anchor.trim().length < 6 || anchor.length > 240 || /[\r\n]/.test(anchor)) {
      throw invalidFindings()
    }
    return {focus, anchor}
  })

  if (entries[0].focus !== value.data.focus || entries[0].anchor !== value.data.anchor) {
    throw invalidFindings()
  }

  const reportName = slot === 'plan' || slot === 'answer' ? 'solution/report.md' : 'review/report.md'
  const requestName = `${slot}/${reportName}`
  if (!Array.isArray(request.files)) throw invalidFindings()
  const targetMatches = request.files.filter(f => f?.name === requestName)
  if (targetMatches.length !== 1) throw invalidFindings()
  const targetFile = targetMatches[0]

  let reportText
  let fileSha256
  try {
    const decoded = decodeUtf8File(targetFile)
    if (targetFile.size !== undefined && targetFile.size !== decoded.bytes.length) throw invalidFindings()
    reportText = decoded.text
    fileSha256 = sha256(decoded.bytes)
  } catch {
    throw invalidFindings()
  }

  if (targetFile.sha256 !== undefined && targetFile.sha256 !== fileSha256) throw invalidFindings()
  if (Array.isArray(request.manifest)) {
    const declared = request.manifest.find(m => m?.name === requestName)
    if (!declared || declared.sha256 !== fileSha256) throw invalidFindings()
  }

  const scanned = scanReport(reportText, reportName, fileSha256)
  const items = []
  const seenIds = new Set()

  for (const {focus, anchor} of entries) {
    const idx = reportText.indexOf(anchor)
    if (idx < 0 || idx !== reportText.lastIndexOf(anchor)) throw invalidFindings()
    const line = countNewlinesBefore(reportText, idx) + 1
    const claim = scanned.byLine.get(line)
    if (!claim || !claim.contradiction || claim.focus !== focus) throw invalidFindings()
    if (scanned.byId.get(claim.evidence.id).length !== 1) throw invalidFindings()
    if (seenIds.has(claim.evidence.id)) continue
    seenIds.add(claim.evidence.id)
    items.push({
      focus: claim.focus,
      location: {name: claim.location.name, sha256: claim.location.sha256, line: claim.location.line},
      evidence: clonePlain(claim.evidence)
    })
  }

  return {candidates: entries.length, items}
}

function loadReport(files, name, read) {
  if (!Array.isArray(files) || typeof read !== 'function') return null
  const matches = files.filter(f => f?.name === name)
  if (matches.length !== 1) return null
  const desc = matches[0]
  if (typeof desc?.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(desc.sha256)) return null
  let raw
  try {
    raw = read(desc.sha256)
  } catch {
    return null
  }
  if (!(raw instanceof Uint8Array)) return null
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
  if (sha256(bytes) !== desc.sha256) return null
  let text
  try {
    text = utf8.decode(bytes)
  } catch {
    return null
  }
  return scanReport(text, name, desc.sha256)
}

export function assessFindings(items, files, read) {
  if (!Array.isArray(items) || items.length === 0) return []
  const scannedByName = new Map()
  const trackedByName = new Map()
  const fileOrder = []

  for (const item of items) {
    const name = item?.location?.name
    if (typeof name === 'string' && !scannedByName.has(name)) {
      scannedByName.set(name, loadReport(files, name, read))
      trackedByName.set(name, new Set())
      fileOrder.push(name)
    }
    const id = item?.evidence?.id
    if (typeof name === 'string' && typeof id === 'string') {
      trackedByName.get(name).add(id)
    }
  }

  const statuses = []
  for (const item of items) {
    const focus = item.focus
    const name = item?.location?.name
    const id = item?.evidence?.id
    const scanned = typeof name === 'string' ? scannedByName.get(name) : null
    const matches = scanned && typeof id === 'string' ? scanned.byId.get(id) : null
    if (!matches || matches.length !== 1 || matches[0].focus !== focus) {
      statuses.push({
        focus,
        state: 'open',
        location: clonePlain(item.location),
        evidence: clonePlain(item.evidence)
      })
      continue
    }
    const current = matches[0]
    statuses.push({
      focus: current.focus,
      state: current.contradiction ? 'open' : 'closed',
      location: {name: current.location.name, sha256: current.location.sha256, line: current.location.line},
      evidence: clonePlain(current.evidence)
    })
  }

  for (const name of fileOrder) {
    const scanned = scannedByName.get(name)
    if (!scanned) continue
    const tracked = trackedByName.get(name)
    const seenNew = new Set()
    for (const claim of scanned.claims) {
      if (!claim.contradiction) continue
      const id = claim.evidence.id
      if (tracked.has(id) || seenNew.has(id)) continue
      seenNew.add(id)
      statuses.push({
        focus: claim.focus,
        state: 'new',
        location: {name: claim.location.name, sha256: claim.location.sha256, line: claim.location.line},
        evidence: clonePlain(claim.evidence)
      })
    }
  }

  return statuses
}

export function assertPublicReview(files) {
  if (!Array.isArray(files)) return
  for (const file of files) {
    if (file?.name !== 'review/report.md') continue
    let text
    try {
      text = decodeUtf8File(file).text
    } catch {
      continue
    }
    let start = 0
    const len = text.length
    while (start <= len) {
      let end = text.indexOf('\n', start)
      const atEnd = end === -1
      if (atEnd) end = len
      const rawLine = end > start && text.charCodeAt(end - 1) === 0x0d
        ? text.slice(start, end - 1)
        : text.slice(start, end)
      if (parseClaimLine(rawLine)?.contradiction) {
        throw invalidReviewClaim()
      }
      if (atEnd) break
      start = end + 1
    }
  }
}
