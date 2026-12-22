'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { main } = require('../lib/main')
const { digest } = require('../lib/client')
const { schema } = require('../lib/registry')

const editor = 'https://editor.example'
const board = 'https://board.example'
const noteId = 'sample-id'
const source = '---\ntags: [spec, in-review]\n---\n# Café\n'
const expectedHash = digest(source)
const discovery = { protocolVersion: 1, role: 'editor', editorOrigin: editor, boardOrigin: board, capabilities: { specApprovals: true } }
const receipt = { noteId, login: 'alice', counted: true, approvals: 1, required: 2, approved: false, expectedHash, contentHash: digest('saved') }
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

function fixture (t, override = () => {}) {
  const calls = []
  const env = { SPECDOC_EDITOR_URL: editor, SPECDOC_BOARD_URL: board, SPECDOC_CONFIG_DIR: '/does/not/exist',
    SPECDOC_TOKEN: 'author-secret', SPECDOC_BOT_TOKEN: 'bot-secret' }
  t.mock.method(global, 'fetch', async (url, init) => {
    const call = { url: url.href, auth: init.headers.authorization, method: init.method, body: init.body && JSON.parse(init.body) }
    calls.push(call)
    assert.equal(init.redirect, 'error')
    const response = override(call)
    if (response) return response
    if (call.url === editor + '/.well-known/specdoc') return json(discovery)
    if (call.url === board + '/api/specs/alias/revisions/current') return new Response(source)
    if (call.url === board + '/api/note/alias/review') return json({ noteId, source: { id: noteId, contentHash: expectedHash } })
    if (call.url === editor + '/api/v1/notes/sample-id/approval') return json(receipt)
    throw new Error('Unexpected request')
  })
  async function run (...args) {
    let out = ''; let err = ''
    const code = await main(['spec', ...args], { env,
      stdout: { write: s => { out += s } }, stderr: { write: s => { err += s } } })
    assert.doesNotMatch(out + err, /author-secret|bot-secret/)
    return { code, out, err }
  }
  return { calls, run, approve: () => run('approve', 'alias', '--expected-hash', expectedHash) }
}

test('review and approve the same raw revision using only the editor credential', async t => {
  assert.equal(schema('spec.approve').sideEffects, true)
  assert.deepEqual(schema('spec.approve').requiredFlags, ['expected-hash'])
  assert.match(schema('spec.approve').precondition, /reviewed.*automatically/)
  const { run, calls } = fixture(t)
  const read = await run('get', 'alias', '--revision', 'current', '--format=json')
  const { content, contentHash } = JSON.parse(read.out).data
  assert.equal(content, source)
  assert.equal(contentHash, expectedHash)
  assert.equal((await run('get', 'alias', '--revision=current', '--format=markdown')).out, source)
  const result = await run('approve', editor + '/alias', '--expected-hash', contentHash, '--format=json')
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(JSON.parse(result.out).data, receipt)
  assert.ok(calls.slice(0, -1).every(c => !c.auth && c.method === 'GET'))
  assert.deepEqual(calls.at(-1), { method: 'POST', url: editor + '/api/v1/notes/sample-id/approval', auth: 'Bearer author-secret', body: { expectedHash } })
})

test('requires explicit review and matching origins before sending any personal token', async t => {
  let metadata = { ...discovery, capabilities: {} }
  const { run, calls, approve } = fixture(t, call => {
    if (call.url.startsWith(editor)) return json(metadata)
    return json({ noteId, source: { id: noteId, contentHash: digest('changed') } })
  })
  assert.equal((await run('approve', 'alias')).code, 2)
  assert.equal((await run('approve', 'alias', '--expected-hash', 'current')).code, 2)
  assert.equal(calls.length, 0)
  assert.match((await approve()).err, /APPROVAL_UNAVAILABLE/)
  metadata = { ...discovery, boardOrigin: 'https://different.example' }
  assert.match((await approve()).err, /ORIGIN_MISMATCH/)
  metadata = discovery
  assert.match((await approve()).err, /PRECONDITION_FAILED/)
  assert.ok(calls.every(c => !c.auth && c.method === 'GET'))
})

test('stops before sending a vote if the board cannot confirm the source', async t => {
  let offline = false
  const { calls, approve } = fixture(t, call => {
    if (call.url.startsWith(board)) {
      if (offline) throw new Error('Offline')
      return json({ noteId, source: { id: 'different', contentHash: expectedHash } })
    }
  })
  assert.match((await approve()).err, /INVALID_RESPONSE/)
  offline = true
  assert.match((await approve()).err, /NETWORK_ERROR/)
  assert.ok(calls.every(call => !call.auth && call.method === 'GET'))
})

test('distinguishes counted votes, approval, missing scope, conflicts and unknown outcomes', async t => {
  let response
  const { approve, calls } = fixture(t, call => call.method === 'POST' && response)
  assert.match((await approve()).out, /1\/2.*Quorum not met/)
  response = json({ ...receipt, required: 1, approved: true })
  assert.match((await approve()).out, /1\/1.*Spec approved/)
  response = json({ ...receipt, required: 0, approved: true })
  assert.match((await approve()).out, /No approvals required/)
  response = json({ error: 'Token requires specs:approve', code: 'SCOPE_REQUIRED' }, 403)
  assert.match((await approve()).err, /SCOPE_REQUIRED.*auth login --approvals/)
  response = json({ error: 'This account cannot approve specs in this project.' }, 403)
  assert.match((await approve()).err, /FORBIDDEN.*cannot approve/)
  response = json({ error: 'Check the approved-by list.' }, 422)
  assert.match((await approve()).err, /INVALID_APPROVAL_SOURCE.*approved-by/)
  for (const [status, code] of [[409, 'APPROVAL_RECORDED'], [409, 'REVIEW_BUSY'], [503, 'APPROVAL_UNAVAILABLE']]) {
    response = json({ error: 'Check approval status', code }, status)
    assert.match((await approve()).err, new RegExp(code))
  }
  for (response of [json({ ...receipt, noteId: 'other' }), json({ ...receipt, counted: false }), json({ ...receipt, approved: true }), json({}, 503)]) {
    assert.match((await approve()).err, /OUTCOME_UNKNOWN/)
  }
  assert.equal(calls.filter(c => c.method === 'POST').length, 13)
})
