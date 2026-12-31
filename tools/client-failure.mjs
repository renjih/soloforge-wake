// Structural terminal output, failure classification, and execution evidence
// parsing for Codex and AGY streams.
//
// Trust boundary: only structural NDJSON protocol fields emitted by the service
// are parsed. Streamed agent prose, local AGY init echoes, and configured-only
// session fields are never treated as service model evidence, and status/code
// proofs are never merged across sibling branches or separate events.

const EXECUTION_ID = /^[A-Za-z0-9_.-]{1,256}$/
const MODEL_NAME = /^[a-zA-Z0-9._:-]{1,128}$/
const MAX_WRAPPER_DEPTH = 6

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseWholeJsonObject(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  try {
    const parsed = JSON.parse(trimmed)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function isCatalogRejectionObject(node) {
  return isPlainObject(node) &&
    node.type === 'invalid_request_error' &&
    node.code === 'model_not_found' &&
    node.subreason === 'model_not_in_accessible_catalog'
}

// Evaluate one error/turn.failed chain without merging status or code across
// sibling branches or separate events. Returns 'matched', 'conflict', or 'other'.
function classifyErrorChain(obj, depth = 0, inheritedStatuses = new Set()) {
  if (!isPlainObject(obj) || depth > MAX_WRAPPER_DEPTH) return 'other'
  const statuses = new Set(inheritedStatuses)
  for (const field of ['status', 'statusCode', 'status_code']) {
    if (typeof obj[field] === 'number' && Number.isInteger(obj[field])) {
      statuses.add(obj[field])
    }
  }
  for (const code of statuses) {
    if (code !== 400) return 'conflict'
  }

  if (isCatalogRejectionObject(obj)) {
    return statuses.size === 1 && statuses.has(400) ? 'matched' : 'other'
  }

  if (typeof obj.code === 'string' && obj.code.length > 0) return 'conflict'
  if (typeof obj.subreason === 'string' && obj.subreason.length > 0) return 'conflict'
  if (typeof obj.type === 'string' && obj.type.length > 0 &&
      !['error', 'turn.failed'].includes(obj.type)) {
    return 'conflict'
  }

  const children = []
  for (const key of ['error', 'message']) {
    const val = obj[key]
    if (isPlainObject(val)) children.push(val)
    else if (typeof val === 'string') {
      const parsed = parseWholeJsonObject(val)
      if (parsed) children.push(parsed)
    }
  }
  if (!children.length) return 'other'

  let matched = false
  for (const child of children) {
    const outcome = classifyErrorChain(child, depth + 1, statuses)
    if (outcome === 'conflict') return 'conflict'
    if (outcome === 'matched') matched = true
  }
  return matched ? 'matched' : 'other'
}

function isUnambiguousCodexModelUnavailable(events) {
  if (!events.length) return false
  if (events.at(-1)?.type !== 'turn.failed') return false
  if (events.some(e => e?.type === 'turn.completed')) return false

  let turnFailedCount = 0
  let turnStartedCount = 0
  let threadStartedCount = 0
  for (const e of events) {
    if (e?.type === 'turn.failed') turnFailedCount++
    if (e?.type === 'turn.started') turnStartedCount++
    if (e?.type === 'thread.started') threadStartedCount++
    if (e?.type === 'item.completed' && e.item?.type === 'agent_message') return false
  }
  if (turnFailedCount !== 1 || turnStartedCount > 1 || threadStartedCount > 1) return false

  for (const e of events) {
    if (e?.type !== 'error' && e?.type !== 'turn.failed') continue
    if (classifyErrorChain(e) !== 'matched') return false
  }
  return true
}

// Parse only terminal outputs. Streamed prose, tools and authentication cards do not count.
export function finalEvent(client, text) {
  const lines = text.split(/\r?\n/).filter(x => x.trim())
  let id, message, finished = false, started = false, final = false, unphased = 0
  for (const line of lines) {
    if (finished) return null
    let e
    try { e = JSON.parse(line) } catch { return null }
    if (!isPlainObject(e)) return null
    if (client === 'codex') {
      if (e.type === 'thread.started' && (id || started)) return null
      if (e.type === 'thread.started') id = e.thread_id
      if (e.type === 'turn.started') {
        if (started || message) return null
        started = true
      }
      if (e.type === 'item.completed' && e.item?.type === 'agent_message') {
        const {phase, text: itemText} = e.item
        if (phase && phase !== 'final_answer') continue
        if (!started) return null
        // A single legacy message is usable only if no explicit final was emitted.
        if (phase === 'final_answer') {
          if (final) return null
          final = true
          message = itemText
        } else if (!final) {
          unphased++
          message = unphased === 1 ? itemText : undefined
        }
      }
      if (e.type === 'turn.failed') return null
      if (e.type === 'turn.completed') finished = true
    } else if ((client === 'agy' || client === 'agy-web') && e.event === 'result') {
      const r = e.result
      if (r?.status !== 'SUCCESS') return null
      id = r.conversation_id
      // The display buffer may include multiple drafts. Never splice or extract
      // fragments. The normal envelope parser handles a malformed raw final.
      if (r.structured_output != null) {
        if (!isPlainObject(r.structured_output)) return null
        message = JSON.stringify(r.structured_output)
      } else message = r.response
      finished = true
    }
  }
  return finished && typeof id === 'string' && EXECUTION_ID.test(id) &&
    typeof message === 'string' && message.trim() ? {id, raw: message} : null
}

// Only a closed, exclusively bound client stream can prove a failed turn.
// An empty reply, a timeout or a search miss cannot establish non-execution.
export function terminalFailure(client, text, exit, diagnostic = '') {
  if (typeof text !== 'string' || !text.trim()) {
    return exit === 2 && /^(?:error: )?(?:unsupported option|unexpected argument|unknown flag)\b/i
      .test(String(diagnostic ?? '').trim()) ? 'not-started' : null
  }
  let events
  try {
    events = text.trim().split(/\r?\n/).map(line => JSON.parse(line))
  } catch { return null }
  if (!events.length || !events.every(isPlainObject)) return null
  const last = events.at(-1)
  if (client === 'codex' && last?.type === 'turn.failed' &&
      !events.some(e => e?.type === 'turn.completed')) {
    if (isUnambiguousCodexModelUnavailable(events)) return 'model-unavailable'
    if (events.every(e => ['thread.started', 'error', 'turn.failed'].includes(e?.type))) {
      return 'not-started'
    }
    return 'failed'
  }
  if (client === 'agy' && last?.event === 'result' && last.result?.status === 'ERROR' &&
      events.filter(e => e?.event === 'result').length === 1) {
    const r = last.result
    if (r.num_turns === 0 && r.usage?.total_tokens === 0 && !r.response &&
        events.every(e => ['init', 'result', 'error'].includes(e?.event))) return 'not-started'
    return 'failed'
  }
  return null
}

function parseClientStream(client, text) {
  const models = new Set()
  if (typeof text !== 'string' || !text.trim()) {
    return {started: false, threadId: null, models}
  }
  let started = false
  let threadId = null
  let threadConflict = false
  let agyZeroTurnError = false
  let agyInitSeen = false

  const recordThread = candidate => {
    if (typeof candidate !== 'string' || !EXECUTION_ID.test(candidate)) return
    if (threadId === null) threadId = candidate
    else if (threadId !== candidate) threadConflict = true
  }
  const recordModel = candidate => {
    if (typeof candidate === 'string' && MODEL_NAME.test(candidate.trim())) {
      models.add(candidate.trim())
    }
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let e
    try { e = JSON.parse(line) } catch { continue }
    if (!isPlainObject(e)) continue

    if (client === 'codex') {
      if (e.type === 'thread.started') {
        recordThread(e.thread_id)
        recordModel(e.model)
        recordModel(e.thread?.model)
      } else if (e.type === 'turn.started') {
        started = true
        recordModel(e.model)
        recordModel(e.turn?.model)
      } else if (e.type === 'turn.completed' || e.type === 'turn.failed') {
        recordModel(e.model)
        recordModel(e.turn?.model)
      } else if (e.type === 'response.created' || e.type === 'response.completed') {
        recordModel(e.model)
        recordModel(e.response?.model)
      }
    } else if (client === 'agy' || client === 'agy-web') {
      if (e.event === 'init') {
        agyInitSeen = true
        recordThread(e.session_id ?? e.conversation_id)
      } else if (e.event === 'result' && isPlainObject(e.result)) {
        const r = e.result
        recordThread(r.conversation_id)
        recordModel(r.model)
        if (r.status === 'SUCCESS' || (typeof r.num_turns === 'number' && r.num_turns > 0)) {
          started = true
        } else if (r.status === 'ERROR' && r.num_turns === 0 && r.usage?.total_tokens === 0 && !r.response) {
          agyZeroTurnError = true
        }
      }
    }
  }

  if ((client === 'agy' || client === 'agy-web') && agyInitSeen && !agyZeroTurnError) {
    started = true
  }

  return {started, threadId: threadConflict ? null : threadId, models}
}

export function clientEvidence(client, text) {
  const {started, threadId, models} = parseClientStream(client, text)
  return {
    started,
    threadId,
    serviceModel: models.size === 1 ? [...models][0] : 'unknown'
  }
}

export function hasModelConflict(client, text, expectedModel) {
  const {models} = parseClientStream(client, text)
  if (models.size === 0) return false
  if (models.size > 1) return true
  if (typeof expectedModel === 'string' && expectedModel && expectedModel !== 'unknown') {
    return [...models][0] !== expectedModel
  }
  return false
}
