'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { Readable } = require('node:stream')
const { main } = require('../lib/main')
const { schema } = require('../lib/registry')

const editor = 'https://editor.example.org'
const board = 'https://board.example.org'
const link = editor + '/sample#discussion-42'
const requestId = 'discussion-12345678'
const auth = 'private-author-token'
const signed = 'short-lived.assertion'
const discovery = { protocolVersion: 1, role: 'editor', editorOrigin: editor, boardOrigin: board, capabilities: { discussionActions: true } }
const thread = {
  id: '42', resolved: false, version: 2, nextMessageCursor: '50',
  messages: [{ actor: { login: 'author' }, body: 'Fixed in FR-004.', createdAt: '2026-10-09' }]
}
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

function fixture (t, override = () => {}) {
  const calls = []
  const env = { SPECDOC_EDITOR_URL: editor, SPECDOC_BOARD_URL: board, SPECDOC_CONFIG_DIR: '/does/not/exist',
    SPECDOC_TOKEN: auth, SPECDOC_BOT_TOKEN: 'unrelated-bot-token' }
  t.mock.method(global, 'fetch', async (url, init) => {
    const call = { url: url.href, method: init.method, redirect: init.redirect, auth: init.headers.authorization, body: init.body && JSON.parse(init.body) }
    calls.push(call)
    const custom = override(call)
    if (custom) return custom
    if (call.url === editor + '/.well-known/specdoc') return json(discovery)
    if (call.url === editor + '/api/v1/notes/sample/discussion-assertion') return json({ token: signed, boardOrigin: board })
    if (call.method === 'POST' && call.url === board + '/api/note/sample/review') {
      const { action, payload } = call.body
      return json({ noteId: 'sample', action, threadId: payload.threadId, resolved: action === 'resolve', version: payload.version + 1, replayed: false })
    }
    return json({ noteId: 'sample', openDiscussions: 1, threads: [thread], nextCursor: '42' })
  })
  async function run (...args) {
    let out = ''; let err = ''
    const code = await main(['discussion', ...args], { env, stdin: Readable.from(['from-stdin']),
      stdout: { write: s => { out += s } }, stderr: { write: s => { err += s } } })
    for (const secret of [auth, signed, env.SPECDOC_BOT_TOKEN, 'from-stdin']) assert.ok(!(out + err).includes(secret))
    return { code, out, err }
  }
  return { run, calls }
}

test('offline commands distinguish author discussion actions from bot reviews', () => {
  assert.equal(schema('discussion.get').sideEffects, false)
  for (const action of ['resolve', 'reopen']) {
    const op = schema('discussion.' + action)
    assert.equal(op.sideEffects, true)
    assert.deepEqual(op.requiredFlags, ['version'])
    assert.ok(op.flags.thread && op.flags['request-id'])
  }
})

test('public thread and message pages support deep links and preserve cursor precision', async t => {
  const { run, calls } = fixture(t)
  const result = await run('get', link, '--message-after', '9007199254740993', '--format=json')
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(JSON.parse(result.out).data.threads[0], thread)
  assert.equal(calls[0].url, board + '/api/note/sample/review?threadId=42&messageAfter=9007199254740993')
  const page = await run('get', 'sample', '--after', '41')
  assert.match(page.out, /#42 +Open +version 2/)
  assert.match(page.out, /@author.*\nFixed in FR-004/)
  assert.match(page.out, /--thread 42 --message-after 50/)
  assert.match(page.out, /--after 42/)
  assert.equal(calls[1].url, board + '/api/note/sample/review?after=41')
  assert.ok(calls.every(c => !c.auth && c.method === 'GET'))
  const missing = await run('get', 'sample', '--thread', '43')
  assert.match(missing.err, /NOT_FOUND/)
})

test('rejects ambiguous targets, invalid IDs, versions and inline anchors before network use', async t => {
  const { run, calls } = fixture(t)
  for (const args of [
    ['resolve', 'sample', '--version', '2'], ['resolve', link],
    ['resolve', link, '--thread', '43', '--version', '2'],
    ['reopen', link, '--version', '2147483647'], ['resolve', link, '--version', '0'],
    ['resolve', link, '--version', '2', '--request-id', 'short'],
    ['resolve', 'https://elsewhere.example.org/sample#discussion-42', '--version', '2'],
    ['get', editor + '/sample#comment-abc123'], ['get', link, '--after', '7'],
    ['get', 'sample', '--message-after', '8'], ['get', 'sample', '--thread', '9223372036854775808'],
    ['get', 'sample', '--thread', '-1'], ['get', 'sample', '--thread', '0'], ['get', '../other']
  ]) {
    const result = await run(...args)
    assert.equal(result.code, 2, args.join(' '))
  }
  assert.equal(calls.length, 0)
})

test('only the editor gets the author credential and only the matching board gets the signed action', async t => {
  const { run, calls } = fixture(t)
  const result = await run('resolve', link, '--version', '2', '--request-id', requestId, '--format=json')
  assert.equal(result.code, 0, result.err)
  const payload = { threadId: '42', version: 2, requestId }
  assert.deepEqual(JSON.parse(result.out).data, { noteId: 'sample', action: 'resolve', threadId: '42', resolved: true, version: 3, requestId, replayed: false })
  assert.deepEqual(calls.map(c => c.url), [editor + '/.well-known/specdoc', editor + '/api/v1/notes/sample/discussion-assertion', board + '/api/note/sample/review'])
  assert.deepEqual(calls.map(c => c.auth), [undefined, 'Bearer ' + auth, undefined])
  assert.deepEqual(calls[1].body, { action: 'resolve', payload })
  assert.deepEqual(calls[2].body, { action: 'resolve', payload, token: signed })
  assert.equal(JSON.stringify(calls[1].body.payload), JSON.stringify(calls[2].body.payload))
  const reopened = await run('reopen', 'sample', '--thread', '42', '--version', '3', '--token-stdin')
  assert.match(reopened.out, /Reopened discussion #42 on sample \(version 4\)/)
  assert.equal(calls[4].auth, 'Bearer from-stdin')
  assert.equal(calls[5].body.action, 'reopen')
  assert.match(calls[5].body.payload.requestId, /^[a-f\d-]{36}$/)
  assert.ok(calls.every(c => c.redirect === 'error'))
})

test('an unsupported editor or mismatched board cannot receive an action', async t => {
  let reply = { ...discovery, capabilities: {} }
  const { run, calls } = fixture(t, call => call.url.endsWith('/specdoc') ? json(reply) : json({ token: signed, boardOrigin: 'https://other.example.org' }))
  const write = () => run('resolve', link, '--version', '2')
  assert.match((await write()).err, /DISCUSSION_UNAVAILABLE/)
  reply = { ...discovery, boardOrigin: 'https://other.example.org' }
  assert.match((await write()).err, /ORIGIN_MISMATCH/)
  assert.ok(calls.every(c => !c.auth))
  reply = discovery
  assert.match((await write()).err, /INVALID_RESPONSE/)
  assert.ok(calls.every(c => c.url.startsWith(editor)))
})

test('a stale thread is never silently retried and board errors do not disclose the assertion', async t => {
  const { run, calls } = fixture(t, call => call.url.startsWith(board) && json({ code: 'review-version', error: 'Changed ' + signed, token: signed }, 409))
  const result = await run('resolve', link, '--version', '2', '--format=json')
  assert.equal(result.code, 1)
  assert.equal(JSON.parse(result.err).error.code, 'review-version')
  assert.equal(calls.length, 3)
})

test('an interrupted or invalid receipt preserves the original request ID for safe replay', async t => {
  let state = 'lost'
  const { run, calls } = fixture(t, call => {
    if (!call.url.startsWith(board)) return
    if (state === 'lost') throw new Error('dropped connection')
    return json({ noteId: 'sample', action: 'resolve', threadId: state === 'wrong' ? '41' : '42', version: 3, resolved: true, replayed: true })
  })
  const write = (...args) => run('resolve', link, '--version', '2', '--format=json', ...args)
  const error = JSON.parse((await write()).err).error
  assert.equal(error.code, 'OUTCOME_UNKNOWN')
  const id = error.details.requestId
  assert.ok(id && id === calls[2].body.payload.requestId)
  state = 'wrong'
  assert.equal(JSON.parse((await write('--request-id', id)).err).error.code, 'OUTCOME_UNKNOWN')
  state = 'replayed'
  assert.equal(JSON.parse((await write('--request-id', id)).out).data.replayed, true)
  assert.deepEqual(calls[2].body.payload, calls[8].body.payload)
})

test('legacy credentials get a specific upgrade path before the CLI contacts the board', async t => {
  const { run, calls } = fixture(t, call => call.method === 'POST' && json({ error: 'Token requires discussions:write' }, 403))
  const result = await run('resolve', link, '--version', '2')
  assert.equal(result.code, 1)
  assert.match(result.err, /auth login --discussions/)
  assert.equal(calls.length, 2)
})
