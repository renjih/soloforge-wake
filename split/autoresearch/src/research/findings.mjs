// Pure obligation evaluation for batched review referrals.
// Rederives active obligations strictly from the committed top-level log prefix
// so runtime checks and offline ledger audits agree across restarts and reopens.
import {requireThat as check} from '../../../wake/files.mjs'

const hex64 = /^[a-f0-9]{64}$/
const utf8 = new TextDecoder('utf-8', {fatal: true})
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

function checkItem(item) {
  check(isObj(item) && typeof item.focus === 'string' && item.focus.length > 0 && item.focus !== 'none',
    'Invalid finding item')
  const loc = item.location
  check(isObj(loc) && typeof loc.name === 'string' && loc.name.length > 0 &&
    typeof loc.sha256 === 'string' && hex64.test(loc.sha256) && Number.isSafeInteger(loc.line) && loc.line >= 1,
    'Invalid finding location')
  check(isObj(item.evidence) && typeof item.evidence.id === 'string' && hex64.test(item.evidence.id),
    'Invalid finding evidence')
  return item.evidence.id
}

function addObligation(map, item) {
  const id = checkItem(item)
  if (!map.has(id)) map.set(id, {
    focus: item.focus, location: structuredClone(item.location), evidence: structuredClone(item.evidence)
  })
}

function readSubmissionData(j, read, data) {
  if (data !== undefined) {
    check(isObj(data), 'Invalid findings submission data')
    return data
  }
  check(typeof read === 'function', 'Missing findings reader')
  check(typeof j.result.dataSha === 'string' && hex64.test(j.result.dataSha), 'Invalid findings submission data')
  const raw = read(j.result.dataSha)
  check(raw instanceof Uint8Array, 'Invalid findings submission data')
  const parsed = JSON.parse(utf8.decode(raw))
  check(isObj(parsed), 'Invalid findings submission data')
  return parsed
}

export function evaluation(log, j, policy, read, data) {
  if (!Array.isArray(log) || !j?.result || j.result.repair || !j.stage || j.stage.endsWith('Check')) return null

  const obligations = new Map()
  let latest = null
  for (const e of log) {
    if (!e || e.round !== j.round || e.slot !== j.stage) continue
    if (e.event === 'AUTO_RECHECK' && e.items !== undefined) {
      check(Array.isArray(e.items) && e.items.length > 0, 'Invalid findings batch')
      for (const item of e.items) addObligation(obligations, item)
      latest = e
    } else if (e.event === 'FINDINGS_CHECKED') {
      check(Array.isArray(e.statuses), 'Invalid prior findings statuses')
      for (const st of e.statuses) if (st?.state === 'new') addObligation(obligations, st)
    }
  }
  if (!obligations.size || !latest) return null

  const parsed = readSubmissionData(j, read, data)
  if (typeof parsed.hold === 'string' && parsed.hold.trim()) return null

  check(typeof policy?.assessFindings === 'function', 'Missing findings assessment hook')
  check(typeof read === 'function', 'Missing findings reader')
  check(Array.isArray(j.result.files) && j.result.files.every(f =>
    isObj(f) && typeof f.name === 'string' && f.name.length > 0 &&
    typeof f.sha256 === 'string' && hex64.test(f.sha256) &&
    (f.size === undefined || (Number.isSafeInteger(f.size) && f.size >= 0))),
    'Invalid findings submission files')

  const items = [...obligations.values()]
  const rawStatuses = policy.assessFindings(structuredClone(items), j.result.files, read)
  check(Array.isArray(rawStatuses) && rawStatuses.length >= items.length, 'Incomplete findings assessment result')

  const seen = new Set()
  const statuses = rawStatuses.map((st, i) => {
    const id = checkItem(st)
    if (i < items.length) {
      const ob = items[i]
      check(st.state === 'open' || st.state === 'closed', 'Invalid tracked finding state')
      check(id === ob.evidence.id && st.focus === ob.focus && st.location.name === ob.location.name,
        'Mismatched finding status')
    } else {
      check(st.state === 'new', 'Untracked finding status')
      check(!seen.has(id), 'Duplicate finding status')
    }
    seen.add(id)
    return {focus: st.focus, state: st.state, location: structuredClone(st.location), evidence: structuredClone(st.evidence)}
  })

  return {round: j.round, slot: j.stage, target: latest.target, referral: latest.job, statuses}
}
