// Independent offline edge tests for membership resolveClient, terminalFailure, clientEvidence.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as membership from '../tools/membership.mjs'
import * as fixture from './sfw-client-fixture.mjs'
import {sha256} from '../src/research/files.mjs'

const REJECT = {type: 'invalid_request_error', code: 'model_not_found', subreason: 'model_not_in_accessible_catalog'}
const CATALOG_ERR = {type: 'error', status: 400, error: REJECT}
const ndjson = events => events.map(e => JSON.stringify(e)).join('\n') + '\n'
const binName = process.platform === 'win32' ? 'codex.exe' : 'codex'
const started = id => [{type: 'thread.started', thread_id: id}, {type: 'turn.started'}]

test('resolveClient: symlink/junction redirect throws client-drift and rejects unsafe paths/identities', t => {
  assert.equal(typeof membership.resolveClient, 'function')
  const root = mkdtempSync(join(tmpdir(), 'sfw-edge-'))
  t.after(() => rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}))

  const [dirA, dirB] = [join(root, 'orig'), join(root, 'copy')]
  mkdirSync(dirA, {recursive: true}); mkdirSync(dirB, {recursive: true})
  const bytes = Buffer.from('SFW-EDGE-BINARY-BYTES\n', 'utf8')
  const digest = sha256(bytes)
  const [fileA, fileB] = [join(dirA, binName), join(dirB, binName)]
  writeFileSync(fileA, bytes); writeFileSync(fileB, bytes)
  const persisted = realpathSync(fileA)
  const scriptFile = join(root, process.platform === 'win32' ? 'codex.cmd' : 'codex.sh')
  writeFileSync(scriptFile, '#!/bin/sh\necho hi\n')

  for (const badSpec of [
    {client: 'codex', pin: {client: 'codex', file: binName, sha256: digest}},
    {client: 'codex', pin: {client: 'codex', file: scriptFile, sha256: sha256('#!/bin/sh\necho hi\n')}},
    {client: 'codex', pin: {client: 'codex', file: persisted + '\0', sha256: digest}},
    {client: 'codex', pin: {client: 'agy', file: persisted, sha256: digest}},
    {client: 'codex', pin: {client: 'codex', file: persisted, sha256: digest, mode: 'default'}},
    {client: 'codex', pin: {client: 'codex', file: persisted, sha256: digest, requestedModel: null}},
    {client: 'codex', pin: {client: 'codex', file: persisted, sha256: digest, accountDigest: 'owner@example.invalid'}}
  ]) {
    assert.throws(() => membership.resolveClient(badSpec, {}), err => err?.code === 'client-drift')
  }
  assert.throws(() => membership.resolveClient({client: 'other'}, {}))

  // Directory symlink/junction redirect of persisted canonical path to byte-identical copy.
  rmSync(dirA, {recursive: true, force: true})
  symlinkSync(dirB, dirA, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(
    () => membership.resolveClient({client: 'codex', pin: {client: 'codex', file: persisted, sha256: digest}}, {}),
    err => err?.code === 'client-drift'
  )
})

test('terminalFailure: structured catalog rejections across direct, string, object, and nested wrappers', () => {
  assert.equal(typeof membership.terminalFailure, 'function')
  const raw = JSON.stringify(CATALOG_ERR)
  const nested3 = JSON.stringify({message: JSON.stringify({message: raw})})
  for (const tail of [
    {type: 'turn.failed', status: 400, error: REJECT},
    {type: 'turn.failed', error: raw},
    {type: 'turn.failed', error: {message: raw}},
    {type: 'turn.failed', message: CATALOG_ERR},
    {type: 'turn.failed', error: {message: nested3}}
  ]) {
    assert.equal(membership.terminalFailure('codex', ndjson([...started('t-pos'), tail]), 1, ''), 'model-unavailable')
  }
})

test('terminalFailure: negative controls prevent false catalog holds', () => {
  assert.equal(typeof membership.terminalFailure, 'function')
  const raw = JSON.stringify(CATALOG_ERR)
  const cases = [
    [...started('n1'), {type: 'turn.failed', error: {message: `failed: ${raw} retry`}}],
    [...started('n2'), {type: 'item.completed', item: {type: 'notice', error: CATALOG_ERR}}, {type: 'turn.failed', error: {message: 'aborted'}}],
    [...started('n3'), {type: 'turn.failed', status: 400, error: {type: 'rate_limit_error', code: 'rate_limit_exceeded', message: raw}}],
    [...started('n4'), {type: 'turn.failed', status: 400, error: {message: JSON.stringify({...CATALOG_ERR, status: 429})}}],
    [...started('n5'), {type: 'turn.failed', status: 400, error: REJECT}, {type: 'turn.failed', status: 400, error: REJECT}],
    [...started('n6'), {type: 'turn.started'}, {type: 'turn.failed', status: 400, error: REJECT}],
    [...started('n7'), {type: 'error', status: 400, message: 'unrelated'}, {type: 'turn.failed', error: REJECT}],
    [...started('n8'), {type: 'error', status: 500, message: 'upstream'}, {type: 'turn.failed', status: 400, error: REJECT}]
  ]
  for (const events of cases) {
    const kind = membership.terminalFailure('codex', ndjson(events), 1, '')
    assert.notEqual(kind, 'model-unavailable')
    assert.equal(kind, 'failed')
  }
})

test('clientEvidence: captures structured serviceModel only, with no prose/default fallback', () => {
  assert.equal(typeof membership.clientEvidence, 'function')
  assert.deepEqual(
    membership.clientEvidence('codex', ndjson([
      ...started('thr-ev-1'),
      {type: 'response.completed', response: {model: 'gpt-5.4-actual'}},
      {type: 'turn.completed'}
    ])),
    {started: true, threadId: 'thr-ev-1', serviceModel: 'gpt-5.4-actual'}
  )
  assert.deepEqual(
    membership.clientEvidence('codex', ndjson([
      ...started('thr-ev-2'),
      {type: 'item.completed', item: {type: 'agent_message', phase: 'final_answer', text: '{"model":"gpt-quoted-fake"}'}},
      {type: 'turn.completed'}
    ])),
    {started: true, threadId: 'thr-ev-2', serviceModel: 'unknown'}
  )
  assert.equal(
    membership.clientEvidence('codex', ndjson([
      {type: 'thread.started', thread_id: 'thr-ev-3', model: 'gpt-a'},
      {type: 'turn.started', model: 'gpt-b'}
    ])).serviceModel,
    'unknown'
  )
  assert.deepEqual(
    membership.clientEvidence('codex', '{not-json\n'),
    {started: false, threadId: null, serviceModel: 'unknown'}
  )
})

test('codex identity proof: requires user-level identity, rejects auth/identity alias mismatches, and avoids drift on unknown probes', async t => {
  const cli = fixture.createCliFixture('codex')
  t.after(() => cli.cleanup())

  const transientAccounts = [
    {type: 'chatgpt', orgId: 'org-only-01'},
    {type: 'chatgpt', workspaceId: 'ws-only-01'},
    {type: 'chatgpt', accountId: 'acct-only-01'},
    {type: 'chatgpt', email: 'not-an-email'},
    {type: 'chatgpt', authMode: 'apikey', email: 'owner@example.invalid'},
    {type: 'chatgpt', email: 'a@example.invalid', emailAddress: 'b@example.invalid'},
    {type: 'chatgpt', userId: 'usr-1', sub: 'usr-2'}
  ]

  for (const account of transientAccounts) {
    const res = await membership.inspectReady(
      {client: 'codex', model: fixture.DEFAULT_MODEL},
      cli.bootEnv,
      fixture.createStubProbes({account})
    )
    assert.equal(res.eligible, false)
    assert.equal(res.code, undefined)
  }

  // Positive user-level identity via stable userId succeeds without email.
  const userIdReady = await membership.inspectReady(
    {client: 'codex', model: fixture.DEFAULT_MODEL},
    cli.bootEnv,
    fixture.createStubProbes({account: {type: 'chatgpt', userId: 'usr-fixture-01', orgId: 'org-1'}})
  )
  assert.equal(userIdReady.eligible, true)
  assert.match(userIdReady.pin.accountDigest, /^[a-f0-9]{64}$/)

  // Unknown identity evidence during a transient probe must never fabricate client-drift or replace prior pin.
  const pinnedSpec = {client: 'codex', model: fixture.DEFAULT_MODEL, pin: userIdReady.pin}
  for (const account of [
    {type: 'chatgpt', workspaceId: 'ws-only-01'},
    {type: 'chatgpt', authMode: 'apikey', userId: 'usr-fixture-01'}
  ]) {
    const res = await membership.inspectReady(pinnedSpec, cli.handoffEnv, fixture.createStubProbes({account}))
    assert.equal(res.eligible, false)
    assert.equal(res.code, undefined)
    assert.equal(res.pin, undefined)
  }
})

test('codex catalog hazards: contradictory metadata, conflicting duplicates, bad cursors/booleans, and ambiguous defaults stay transient', async t => {
  const cli = fixture.createCliFixture('codex')
  t.after(() => cli.cleanup())

  const badCatalogCases = [
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.SECOND_MODEL, isDefault: true}], nextCursor: null}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: true, is_default: false}], nextCursor: null}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, hidden: true, isDefault: true}], nextCursor: null}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, hidden: true, selectable: true}], nextCursor: null}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, hidden: false, visibility: 'hidden'}], nextCursor: null}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, hidden: 'true'}], nextCursor: null}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: 'true'}], nextCursor: null}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, selectable: 'false'}], nextCursor: null}},
    {catalog: {data: [
      {id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, hidden: false, isDefault: true},
      {id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, hidden: true, isDefault: false}
    ], nextCursor: null}},
    {catalog: {data: [
      {id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: true},
      {id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: false}
    ], nextCursor: null}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: true}], nextCursor: 0}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: true}], nextCursor: false}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: true}], nextCursor: ''}},
    {catalog: {data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: true}], nextCursor: 'p2', next_cursor: 'p3'}}
  ]

  for (const opts of badCatalogCases) {
    const res = await membership.inspectReady(
      {client: 'codex', model: fixture.DEFAULT_MODEL},
      cli.bootEnv,
      fixture.createStubProbes(opts)
    )
    assert.equal(res.eligible, false)
    assert.equal(res.code, undefined)
  }

  // Ambiguous defaults fail as transient unavailable in both unpinned and pinned catalog-default modes.
  const ambiguousCatalog = {
    data: [
      {id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, isDefault: true},
      {id: fixture.SECOND_MODEL, model: fixture.SECOND_MODEL, isDefault: true}
    ],
    nextCursor: null
  }
  const unpinnedAmbiguous = await membership.inspectReady(
    {client: 'codex'},
    cli.bootEnv,
    fixture.createStubProbes({catalog: ambiguousCatalog})
  )
  assert.equal(unpinnedAmbiguous.eligible, false)
  assert.equal(unpinnedAmbiguous.code, undefined)

  const pinnedAmbiguous = await membership.inspectReady(
    cli.approvedSpec,
    cli.handoffEnv,
    fixture.createStubProbes({catalog: ambiguousCatalog})
  )
  assert.equal(pinnedAmbiguous.eligible, false)
  assert.equal(pinnedAmbiguous.code, undefined)

  // Real id/model + hidden + nextCursor pagination succeeds and preserves model-unavailable on absent/hidden models.
  const paginatedWithHidden = [
    {
      data: [{id: fixture.DEFAULT_MODEL, model: fixture.DEFAULT_MODEL, hidden: false, isDefault: true}],
      nextCursor: 'cursor-page-2'
    },
    {
      data: [
        {id: fixture.SECOND_MODEL, model: fixture.SECOND_MODEL, hidden: false, isDefault: false},
        {id: fixture.ALT_MODEL, model: fixture.ALT_MODEL, hidden: true, isDefault: false}
      ],
      nextCursor: null
    }
  ]
  const okPaginated = await membership.inspectReady(
    {client: 'codex', model: fixture.SECOND_MODEL},
    cli.bootEnv,
    fixture.createStubProbes({catalogPages: paginatedWithHidden})
  )
  assert.equal(okPaginated.eligible, true)
  assert.equal(okPaginated.model, fixture.SECOND_MODEL)

  for (const unavailableModel of [fixture.ALT_MODEL, fixture.MISSING_MODEL]) {
    const rejected = await membership.inspectReady(
      {client: 'codex', model: unavailableModel},
      cli.bootEnv,
      fixture.createStubProbes({catalogPages: paginatedWithHidden})
    )
    assert.equal(rejected.eligible, false)
    assert.equal(rejected.code, 'model-unavailable')
  }
})
