// Shared offline harness for quiet-window measurement and regression tests.
// Uses actual SQLite (openResearch), researchDriver, emailPort, workspaceMail,
// and QuickJS verification with an in-memory provider and virtual clock.
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openResearch} from '../src/wake.mjs'
import {key} from '../src/runs/state.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {distribution} from '../src/research/metrics.mjs'
import {sha256} from '../src/research/files.mjs'
import {settings} from './research-fixture.mjs'
import {answerFor, sections} from './repair-fixture.mjs'
import {parseOriginal, finishTurn} from '../tools/turn-protocol.mjs'
import {emailPort, workspaceMail, resultName} from '../tools/gemini-email.mjs'
import {researchNames, reportPath} from '../tools/research-files.mjs'
import {privateResponse} from '../tools/private-response.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {fileHistory} from '../tools/file-history.mjs'

export const QUIET_CLEAN_MS = 30000
export const QUIET_EXTENDED_MS = 75000
export const READ_DURATION_MS = 250
export const ACCOUNT = 'owner@example.invalid'

export function summaryStats(numbers, unknown = 0) {
  const dist = distribution(numbers)
  const minMs = numbers.length ? Math.min(...numbers) : null
  return {samples: dist.samples, minMs, medianMs: dist.medianMs, p95Ms: dist.p95Ms, maxMs: dist.maxMs, unknown}
}

export function damageSyntax(bytes, tag = 'bad') {
  return Buffer.from(bytes.toString().replace('a=>{', 'a=>{const ' + tag + '=2h;'))
}

export function injectEditingTokens(bytes) {
  return Buffer.from(bytes.toString().replace(/^(a=>\{.*\})$/m, '\uec03$1\n\uec02'))
}

export function updateCleanDoc(doc, note = 'An independently corrected report.') {
  doc.version = key()
  doc.bytes = Buffer.from(doc.correct.toString().replace('A passage to review.', note))
}

export function extractDurableObservability(auditState, statusState, jobId) {
  const allJobs = [...auditState.jobs, auditState.current].filter(Boolean)
  const job = allJobs.find(j => j.id === jobId)
  const offer = job?.offers.at(-1)
  const staged = offer?.staged
  const preview = staged?.preview ?? null
  const capture = staged?.capture ?? null
  const observedEvents = auditState.log.filter(e => e.job === jobId && e.event === 'FILE_OBSERVED')
  const capturedEvents = auditState.log.filter(e => e.job === jobId && e.event === 'FILE_CAPTURED')
  const confirmedEvents = auditState.log.filter(e => e.event === 'SOURCE_CONFIRMED' && e.parent === jobId)
  const rereadEvents = auditState.log.filter(e => e.job === jobId &&
    (e.event === 'FILE_REREAD' || e.event === 'REREAD_STARTED' || e.event === 'FILE_RECHECK'))
  const lastObserved = observedEvents.at(-1) ?? null
  const lastCaptured = capturedEvents.at(-1) ?? null
  const confirmed = confirmedEvents.at(-1) ?? null
  const historyRow = fileHistory(auditState).rows.find(r => r.offer === offer?.id) ?? null

  const durablePreviewAt = preview?.at ?? lastObserved?.at ?? null
  const durableCaptureAt = capture?.at ?? lastCaptured?.at ?? null
  const durableConfirmAt = confirmed?.at ?? null
  const durablePreviewDue = preview?.due ?? preview?.matureAt ?? lastObserved?.due ?? null
  const durableRereadStart = capture?.startedAt ?? capture?.rereadStartedAt ?? capture?.readStartedAt ??
    lastCaptured?.startedAt ?? lastCaptured?.rereadStartedAt ?? rereadEvents.at(-1)?.startedAt ??
    rereadEvents.at(-1)?.at ?? null

  const stableCaptureMs = Number.isSafeInteger(durablePreviewAt) && Number.isSafeInteger(durableCaptureAt)
    ? durableCaptureAt - durablePreviewAt : null
  const sourceConfirmFromPreviewMs = Number.isSafeInteger(durablePreviewAt) && Number.isSafeInteger(durableConfirmAt)
    ? durableConfirmAt - durablePreviewAt : null
  const rereadStartFromPreviewMs = Number.isSafeInteger(durablePreviewAt) && Number.isSafeInteger(durableRereadStart)
    ? durableRereadStart - durablePreviewAt : null

  const countsObj = statusState?.counts ?? {}
  const hasStatusSettlementMetrics = Boolean(
    countsObj.settlement || countsObj.quiet || countsObj.reread || countsObj.quietWindow
  )

  return {
    previewAt: durablePreviewAt,
    previewDue: durablePreviewDue,
    captureAt: durableCaptureAt,
    sourceConfirmedAt: durableConfirmAt,
    rereadStartedAt: durableRereadStart,
    stableCaptureMs,
    sourceConfirmFromPreviewMs,
    rereadStartFromPreviewMs,
    historyStableMs: historyRow?.stableMs ?? null,
    historySourceConfirmed: historyRow?.sourceConfirmed ?? null,
    hasPreviewDue: durablePreviewDue !== null,
    hasDurableRereadStart: durableRereadStart !== null,
    hasStatusSettlementMetrics
  }
}

export function createQuietSession(cleanup, {
  baseTime = 1700000000000,
  readDurationMs = READ_DURATION_MS,
  protocol = 2,
  autoRepair = true,
  cutoff = 3600000,
  cap = 1,
  pickupMs = 250,
  recoveryMs = 500,
  routes = {host: ['codex'], peer: ['gemini-email']},
  policy = reproducible,
  handoff = 'research-files',
  validation,
  edit = () => {},
  change = bytes => bytes,
  alterHost = () => {},
  beforeRelease,
  beforeConfirm,
  onFetch,
  onReceive,
  onProcess,
  onSubmit,
  onSent,
  onError = e => { throw e }
} = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sfw-quiet-'))
  const dbPath = join(folder, 'case.wake.sqlite')
  const run = key()
  const ref = {project: 'QuietFixture', run}
  let at = baseTime
  const now = () => at
  const advance = ms => {
    assert.ok(Number.isSafeInteger(ms) && ms >= 0, 'Virtual clock advance must be a non-negative safe integer: ' + ms)
    at += ms
  }
  const advanceTo = target => {
    assert.ok(Number.isSafeInteger(target) && target >= at, 'Cannot move virtual clock backwards: ' + target + ' < ' + at)
    at = target
  }

  let db, reader, driver, closed = false, shared = false, activeRead = null
  const docs = new Map()
  const requests = new Map()
  const sends = []
  const providerReads = []
  const counts = {
    emailPortReads: 0,
    peerNotifies: 0,
    confirmCalls: 0,
    hostNotifies: 0,
    hostReads: 0,
    driveSearches: 0,
    driveFetches: 0,
    submitCalls: 0,
    sentLookups: 0
  }
  const spec = {client: routes.peer[0], account: ACCOUNT, handoff: handoff || undefined}
  const current = () => docs.get(db.pending()?.ticket.offer)

  const api = {
    async call(tool, args) {
      if (tool === 'google_drive.search') {
        counts.driveSearches++
        const hits = [...docs.values()].filter(file =>
          !file.hidden && !file.trashed &&
          args.special_filter_query_str?.includes("'" + file.name + "'")
        )
        return {results: hits.map(f => ({title: f.name, id: f.id}))}
      }
      const f = [...docs.values()].find(file =>
        args.fileId === file.id || args.document_id === file.id || args.url?.includes('/' + file.id + '/')
      )
      if (!f) throw Error('Drive object not found for ' + tool)
      if (f.accessError) throw Error(f.accessError)
      if (tool === 'google_drive.get_file_metadata') {
        return {
          title: f.name,
          id: f.id,
          shared: f.shared ?? shared,
          trashed: !!f.trashed,
          permissions: [
            {type: 'user', role: 'owner', emailAddress: f.owner ?? ACCOUNT},
            ...(f.extraPermissions ?? [])
          ],
          mime_type: 'application/vnd.google-apps.document',
          created_time: f.created,
          modified_time: f.modified ?? f.created
        }
      }
      if (tool === 'google_drive.get_document') {
        return {documentId: f.id, revisionId: f.version}
      }
      if (tool === 'google_drive.fetch') {
        counts.driveFetches++
        if (activeRead) activeRead.full = true
        if (readDurationMs > 0) advance(readDurationMs)
        if (onFetch) await onFetch(f, activeRead)
        return {b64_string: f.bytes.toString('base64')}
      }
      throw Error('Unexpected Drive operation ' + tool)
    }
  }

  function bind(first = false) {
    db = openResearch(dbPath, ref, {policy, now})
    if (first) {
      db.start(settings(at, {
        autoRepair,
        protocol,
        ...(validation && {validation}),
        cap,
        deadline: at + cutoff + 10000,
        cutoff: at + cutoff,
        routes,
        pickupMs,
        recoveryMs
      }))
    }
    const g = workspaceMail(spec, api)
    const email = {
      fixture: true,
      verify() {},
      close() {},
      async original(ticket, earliest, request, record) {
        if (!record) {
          counts.confirmCalls++
          if (beforeConfirm) await beforeConfirm(ticket, docs, db)
        }
        const start = now()
        const entry = {
          index: providerReads.length,
          offer: ticket.offer,
          job: ticket.job,
          stage: ticket.job.split(':')[2],
          purpose: record ? 'read' : 'confirm',
          start,
          end: null,
          durationMs: 0,
          full: false,
          resultId: null,
          error: null
        }
        activeRead = entry
        try {
          const res = await g.original(ticket, earliest, request, record)
          entry.end = now()
          entry.durationMs = entry.end - entry.start
          entry.resultId = res?.id ?? null
          providerReads.push(entry)
          return res
        } catch (e) {
          entry.end = now()
          entry.durationMs = entry.end - entry.start
          entry.error = e.message
          providerReads.push(entry)
          throw e
        } finally {
          activeRead = null
        }
      },
      async input(ticket, req) {
        requests.set(ticket.offer, req)
        await beforeRelease?.(req, docs, db)
        return key()
      },
      submit(ticket, inputId, stage) {
        counts.submitCalls++
        if (onSubmit) {
          const handled = onSubmit(ticket, inputId, stage, {docs, requests, sends, db, now})
          if (handled !== undefined) return handled
        }
        const req = requests.get(ticket.offer)
        const h = req.header
        const answer = answerFor(req)
        edit(answer, req)
        const path = reportPath(h.stage)
        const body = answer.files.find(f => f.name === path)?.text ?? '# Ready'
        if (handoff && !protocol) answer.files = answer.files.filter(f => f.name !== path)
        const control = JSON.stringify({final: true, offer: ticket.offer, answer})
        const raw = protocol ? sections(ticket, answer) : handoff ? body + '\nWAKE-BEGIN\n' + control + '\nWAKE-END' : control
        const bytes = change(Buffer.from(raw), req, ticket)
        const name = handoff ? researchNames(ticket)[0] : resultName(ticket.offer)
        assert.ok(!docs.has(ticket.offer), 'Duplicate doc submission for offer ' + ticket.offer)
        docs.set(ticket.offer, {
          id: key(),
          name,
          bytes,
          correct: Buffer.from(raw),
          created: new Date(at).toISOString(),
          version: key(),
          shared: false,
          owner: ACCOUNT,
          extraPermissions: [],
          trashed: false,
          hidden: false,
          accessError: null
        })
        sends.push(h.id)
        return key()
      },
      sent(ticket, inputId, stage) {
        counts.sentLookups++
        if (onSent) return onSent(ticket, inputId, stage, {docs, requests, db, now})
        throw Error('Pending offer must not be resubmitted')
      }
    }

    reader = emailPort({db, spec, now}, email)
    const peerPort = {
      async notify(ticket) {
        counts.peerNotifies++
        return reader.notify(ticket)
      },
      async read(p) {
        counts.emailPortReads++
        return reader.read(p)
      },
      async confirm(ticket) {
        return reader.confirm(ticket)
      },
      close() {
        return reader.close()
      }
    }

    const hostPort = {
      async notify(ticket) {
        counts.hostNotifies++
        if (protocol) await beforeRelease?.({header: {stage: ticket.job.split(':')[2]}}, docs, db)
        const proof = await peerPort.confirm(ticket)
        if (proof === false) return
        const claim = db.take(ticket, 'fixture', proof)
        if (claim) requests.set(ticket.offer, claim.request)
      },
      read(p) {
        counts.hostReads++
        if (!p.claimed) return now() < p.due ? null : {proof: {kind: 'undelivered', id: key()}}
        const req = requests.get(p.ticket.offer) ?? db.claimed(p.ticket)?.request
        const answer = answerFor(req)
        alterHost(answer, req)
        const raw = JSON.stringify(answer)
        const receipt = parseOriginal(req, {source: 'execution-log', id: key(), execution: key(), raw})
        receipt.original = {bytes: Buffer.from(raw)}
        return {receipt}
      }
    }

    const controller = (onReceive || onProcess) ? {
      ...db,
      receive(ticket, receipt) {
        onReceive?.(ticket, receipt, db)
        return db.receive(ticket, receipt)
      },
      process() {
        onProcess?.(db)
        return db.process()
      }
    } : db

    driver = researchDriver(controller, {
      [routes.host[0]]: hostPort,
      [routes.peer[0]]: peerPort
    }, {now, onError})
  }

  bind(true)

  function close() {
    if (closed) return
    closed = true
    try { db?.close() } finally { rmSync(folder, {recursive: true, force: true}) }
  }

  if (cleanup && typeof cleanup.after === 'function') cleanup.after(close)
  else if (Array.isArray(cleanup)) cleanup.push(close)

  async function until(done, maxSteps = 120 * cap) {
    for (let n = 0; n < maxSteps; n++) {
      const s = await driver.wake()
      if (done(s)) return s
      if (s.mode !== 'ACTIVE') throw Error('Unexpected stop ' + s.mode + ' ' + s.hold)
      advance(Math.max(1, s.due - at))
    }
    throw Error('Bounded loop exceeded (' + maxSteps + ' steps)')
  }

  // Directly invoke db.captureFile at the current virtual time without going
  // through emailPort's due coalescing, for testing exact controller boundaries.
  async function observeDirect(...args) {
    const timing = args.length ? args[0] : {readStartedAt: now(), readCompletedAt: now()}
    const p = db.pending()
    assert.ok(p, 'Expected a pending offer')
    const doc = docs.get(p.ticket.offer)
    assert.ok(doc, 'Expected a fake Drive document for offer ' + p.ticket.offer)
    const request = db.stage(p.ticket)
    assert.ok(request, 'Expected staged request')
    db.signal(p.ticket, {type: 'artifact', id: doc.id})
    const body = privateResponse(doc.bytes, p.ticket.offer, request.header, true, request)
    assert.ok(body, 'Expected parseable private response')
    const original = {
      id: doc.id,
      execution: doc.id,
      version: 'study-file/' + doc.version,
      bytes: doc.bytes,
      source: 'private-file',
      ...body,
      evidence: {name: doc.name, modified: Date.parse(doc.modified ?? doc.created), sha256: sha256(doc.bytes)}
    }
    const receipt = await finishTurn({request}, original)
    receipt.original = {bytes: original.bytes, version: original.version}
    return args.length && timing === undefined
      ? db.captureFile(p.ticket, receipt, original.evidence)
      : db.captureFile(p.ticket, receipt, original.evidence, timing)
  }

  function auditAndVerify(expectedAccepted = 1) {
    const s = db.audit()
    assert.equal(s.mode, 'COMPLETE')
    assert.equal(s.work.accepted.length, expectedAccepted)
    assert.equal(s.guard, undefined)
    const outDir = join(folder, 'evidence-' + key())
    exportStudy(db, outDir)
    const report = verifyExport(outDir)
    assert.equal(report.replayedAcceptances, expectedAccepted)
    assert.equal(report.reproducedPrograms, 4 * expectedAccepted)
    return {audit: s, exportReport: report}
  }

  return {
    folder,
    dbPath,
    ref,
    run,
    now,
    advance,
    advanceTo,
    get db() { return db },
    get reader() { return reader },
    get driver() { return driver },
    current,
    docs,
    requests,
    sends,
    providerReads,
    counts,
    set shared(v) { shared = v },
    reopen() { db.close(); bind(false) },
    read() {
      counts.emailPortReads++
      return reader.read(db.pending())
    },
    wake() { return driver.wake() },
    until,
    finish(maxSteps = 120 * cap) { return until(s => s.mode !== 'ACTIVE', maxSteps) },
    observeDirect,
    auditAndVerify,
    close
  }
}
