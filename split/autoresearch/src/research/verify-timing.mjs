import {requireThat as check} from '../../../wake/files.mjs'

const isInt = x => Number.isSafeInteger(x)

const PREVIEW_TIMING_KEYS = ['readStartedAt', 'readCompletedAt', 'due']
const CAPTURE_TIMING_KEYS = ['rereadStartedAt', 'rereadCompletedAt', 'due', 'editing']
const SOURCE_TIMING_KEYS = ['sourceReadStartedAt', 'sourceReadCompletedAt']
const hasAnyKey = (obj, keys) => !!obj && keys.some(k => obj[k] !== undefined)

const basePreviewMatches = (preview, obs, offerId, sameFile) =>
  sameFile(preview, obs) &&
  preview.offer === offerId &&
  preview.at === obs.at &&
  preview.size === obs.size &&
  preview.defect === obs.defect &&
  preview.editing === obs.editing

const markedPreviewMatches = (preview, obs, offerId, sameFile) =>
  basePreviewMatches(preview, obs, offerId, sameFile) &&
  preview.readStartedAt === obs.readStartedAt &&
  preview.readCompletedAt === obs.readCompletedAt &&
  preview.due === obs.due

const captureMatches = (capture, ev, sameFile) =>
  sameFile(capture, ev) &&
  capture.at === ev.at &&
  capture.size === ev.size &&
  capture.defect === ev.defect &&
  capture.editing === ev.editing &&
  capture.rereadStartedAt === ev.rereadStartedAt &&
  capture.rereadCompletedAt === ev.rereadCompletedAt &&
  capture.due === ev.due

function checkUnmarked(s, jobs) {
  for (const e of s.log) {
    if (e.event === 'FILE_OBSERVED') check(!hasAnyKey(e, PREVIEW_TIMING_KEYS), 'Missing settlement version')
    else if (e.event === 'FILE_CAPTURED') check(!hasAnyKey(e, CAPTURE_TIMING_KEYS), 'Missing settlement version')
    else if (e.event === 'SOURCE_CONFIRMED') check(!hasAnyKey(e, SOURCE_TIMING_KEYS), 'Missing settlement version')
    else if (e.event === 'SOURCE_REOPENED' && Array.isArray(e.withdrawn)) {
      for (const w of e.withdrawn) {
        if (w?.event === 'FILE_OBSERVED') check(!hasAnyKey(w, PREVIEW_TIMING_KEYS), 'Missing settlement version')
        else if (w?.event === 'FILE_CAPTURED') check(!hasAnyKey(w, CAPTURE_TIMING_KEYS), 'Missing settlement version')
        else if (w?.event === 'SOURCE_CONFIRMED') check(!hasAnyKey(w, SOURCE_TIMING_KEYS), 'Missing settlement version')
      }
    }
  }
  for (const j of jobs.values()) {
    for (const o of j.offers) {
      check(!hasAnyKey(o.staged?.preview, PREVIEW_TIMING_KEYS) &&
        !hasAnyKey(o.staged?.capture, CAPTURE_TIMING_KEYS), 'Missing settlement version')
    }
  }
  if (s.guard?.current && Array.isArray(s.guard.current.offers)) {
    for (const o of s.guard.current.offers) {
      check(!hasAnyKey(o.staged?.preview, PREVIEW_TIMING_KEYS) &&
        !hasAnyKey(o.staged?.capture, CAPTURE_TIMING_KEYS), 'Missing settlement version')
    }
  }
}

function checkCaptureTiming(e, j, o, observations, s, sameFile) {
  const first = observations.get(e.offer)
  const until = j?.newWork ? s.cutoff : s.deadline
  check(o?.staged && first && sameFile(e, first) &&
    e.defect === first.defect && e.size === first.size && e.editing === first.editing &&
    isInt(e.at) && e.at < until &&
    isInt(e.due) && e.due === first.due &&
    isInt(e.rereadStartedAt) && isInt(e.rereadCompletedAt) &&
    e.rereadStartedAt >= e.due && e.rereadCompletedAt >= e.rereadStartedAt &&
    e.at >= e.rereadCompletedAt,
    'Invalid capture timing')
}

function validWithdrawn(e, isMarked) {
  if (!Array.isArray(e.withdrawn) || !e.withdrawn.length) return false
  let hasAbandoned = false
  for (let k = 0; k < e.withdrawn.length; k++) {
    const x = e.withdrawn[k]
    if (!x) return false
    if (x.event === 'OFFER_RESERVED' && x.offer === e.abandoned) hasAbandoned = true
    if (x.event === 'ACCEPTED' || x.event === 'SOURCE_CONFIRMED' ||
      (x.job !== e.job && (x.type === 'marker-dispatch' || x.event === 'PICKUP' || x.type === 'sent')))
      return false
    if (isMarked && k > 0 && (x.event === 'FILE_OBSERVED' || x.event === 'FILE_CAPTURED' ||
      x.event === 'SOURCE_REOPENED'))
      return false
  }
  return hasAbandoned
}

export function verifyTiming(s, jobs, policy, read, {quietMs, sameFile}) {
  for (const j of jobs.values())
    check(j.header?.settlementVersion === undefined, 'Unexpected header settlement version')
  if (s.protocol !== 2) {
    check(s.settlementVersion === undefined, 'Unexpected settlement version')
    return
  }
  const isMarked = s.settlementVersion !== undefined
  if (isMarked) check(s.settlementVersion === 1, 'Unsupported settlement version')
  else checkUnmarked(s, jobs)

  const observations = new Map()
  const lastReset = new Map()
  const captured = new Map()
  let pending

  const settled = e => {
    const first = observations.get(e.offer)
    return sameFile(e, first) && first.defect === e.defect && first.size === e.size &&
      e.at - first.at >= quietMs(e.defect || first.editing)
  }

  for (const [i, e] of s.log.entries()) {
    const j = jobs.get(e.job)
    const o = j?.offers.find(x => x.id === e.offer)
    if (e.event === 'PICKUP' || e.type === 'marker-dispatch')
      check(!pending || pending.job === e.job, 'Missing release fence')
    if (e.event === 'FILE_OBSERVED') {
      const until = j?.newWork ? s.cutoff : s.deadline
      const validFile = o?.staged && isInt(o.staged.attempted) &&
        isInt(e.at) && e.at >= o.staged.attempted && e.at < until &&
        typeof e.version === 'string' && e.version && typeof e.id === 'string' && e.id &&
        /^[a-f0-9]{64}$/.test(e.sha256) && isInt(e.size) && e.size > 0
      if (isMarked) {
        const prev = observations.get(e.offer)
        const resetAt = lastReset.get(e.offer)
        check(validFile &&
          isInt(e.readStartedAt) && isInt(e.readCompletedAt) &&
          e.readStartedAt >= o.staged.attempted &&
          (!prev || e.readStartedAt >= prev.at) &&
          (resetAt === undefined || e.readStartedAt >= resetAt) &&
          e.readCompletedAt >= e.readStartedAt && e.at >= e.readCompletedAt &&
          (e.editing === undefined || typeof e.editing === 'boolean'),
          'Invalid file observation timing')
      } else {
        check(validFile, 'Invalid file observation')
      }
      if (read && policy?.extendedRead)
        check(!!e.editing === policy.extendedRead(j.header, read(e.sha256)), 'Wrong observation window')
      if (isMarked)
        check(isInt(e.due) && e.due === e.at + quietMs(Boolean(e.defect || e.editing)), 'Invalid observation due')
      observations.set(e.offer, e)
    } else if (e.event === 'FILE_RESET') {
      const prev = observations.get(e.offer)
      check(o && prev && observations.delete(e.offer), 'Invalid candidate reset')
      if (isMarked) {
        check(isInt(e.at) && e.at >= prev.at, 'Invalid candidate reset')
        lastReset.set(e.offer, e.at)
      }
    } else if (e.event === 'FILE_CAPTURED') {
      if (isMarked) {
        check(!pending, 'Missing release fence')
        check(!captured.has(e.offer), 'Duplicate file capture')
        checkCaptureTiming(e, j, o, observations, s, sameFile)
        captured.set(e.offer, e)
      } else {
        check(!pending && o && settled(e), 'Unsettled source')
      }
      pending = e
    } else if (e.event === 'SOURCE_REOPENED') {
      if (isMarked) check(!pending, 'Missing release fence')
      const c = e.withdrawn?.[0]
      check((isMarked || !pending) && c?.event === 'FILE_CAPTURED' && c.job === e.job &&
        validWithdrawn(e, isMarked) &&
        (isMarked ? isInt(e.at) && e.at >= c.at : settled(c)),
        'Invalid source withdrawal')
      if (isMarked) {
        const co = j?.offers.find(x => x.id === c.offer)
        checkCaptureTiming(c, j, co, observations, s, sameFile)
      }
    } else if (e.event === 'SOURCE_CONFIRMED') {
      // The confirmation and the next pickup or dispatch share one commit.
      // Matching timestamps elsewhere in the ledger are insufficient.
      const next = s.log[i + 1]
      check(o && pending && pending.job === e.parent && e.parent !== e.job && sameFile(pending, e) &&
        pending.at <= e.at && next?.job === e.job && next.offer === e.offer && next.at === e.at &&
        (o.staged ? next.event === 'SIGNAL' && next.type === 'marker-dispatch' && e.at === o.staged.attempted :
          next.event === 'PICKUP'),
        'Unbound source confirmation')
      if (isMarked) {
        check(isInt(e.at) && isInt(e.sourceReadStartedAt) && isInt(e.sourceReadCompletedAt) &&
          e.sourceReadStartedAt >= pending.at && e.sourceReadStartedAt >= o.created &&
          e.sourceReadCompletedAt >= e.sourceReadStartedAt && e.at >= e.sourceReadCompletedAt,
          'Invalid source confirmation timing')
      }
      pending = undefined
    }
  }

  for (const j of jobs.values()) {
    for (const o of j.offers) {
      const first = observations.get(o.id)
      const p = o.staged
      check(first ?
        (isMarked ? markedPreviewMatches(p?.preview, first, o.id, sameFile) :
          basePreviewMatches(p?.preview, first, o.id, sameFile)) :
        !p?.preview, 'Wrong provisional file')
      if (isMarked) {
        const cap = captured.get(o.id)
        check(cap ? captureMatches(p?.capture, cap, sameFile) : !p?.capture, 'Wrong captured file timing')
      }
    }
  }

  const g = s.guard
  if (g) {
    const gj = jobs.get(g.job)
    check(pending?.job === g.job && g.job === g.current?.id && !g.current.claim &&
      gj && g.current.digest === gj.digest && pending === s.log[g.index] &&
      (!isMarked || (Array.isArray(g.current.offers) && g.current.offers.length === gj.offers.length)),
      'Missing release fence')
    if (isMarked) {
      const go = g.current.offers.at(-1)
      const jo = gj.offers.at(-1)
      const first = observations.get(jo?.id)
      check(go && jo && go.id === jo.id && go.staged?.attempted === jo.staged?.attempted &&
        !go.staged?.capture && first && markedPreviewMatches(go.staged?.preview, first, jo.id, sameFile),
        'Invalid guard checkpoint')
      for (let k = 0; k < g.current.offers.length - 1; k++) {
        const prevGo = g.current.offers[k]
        const prevJo = gj.offers[k]
        check(prevGo?.id === prevJo?.id && !prevGo.staged?.preview && !prevGo.staged?.capture,
          'Invalid guard checkpoint')
      }
    }
  } else {
    check(!pending, 'Missing release fence')
  }
}
