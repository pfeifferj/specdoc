'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const Module = require('node:module')
const { Readable } = require('node:stream')
const { test } = require('node:test')
const { contentHash } = require('./editor-client')

const policy = { namespace: 'team/specs', organizationId: '100' }
const editorSecret = 'fixture-editor-secret'
const actor = { provider: 'github', subject: '66', login: 'member', authenticatedAt: Date.now() }
const note = { id: crypto.randomUUID(), shortid: 'source123', title: 'Policy', permission: 'locked',
  owner_profileid: 'github:42', owner_profile: JSON.stringify({ provider: 'github', id: '42', username: 'author' }),
  lastchangeAt: new Date(), content: '---\ntags: [spec, approved]\nnamespace: team/specs\n---\nPolicy.\n' }
const state = { note_id: note.shortid, namespace: policy.namespace, locked_at: new Date(), permission_lock_id: crypto.randomUUID(),
  prelock_permission: 'editable', permission_intent: null, pr_state: 'merged', pr_number: 7 }

function loadServer () {
  class Pool extends EventEmitter {
    async connect () { return this }
    release () {}
    async query (sql, args) {
      if (sql.startsWith('UPDATE spec_board_state SET permission_lock_id=NULL')) {
        assert.match(sql, /WHERE note_id=\$1 AND permission_lock_id=\$2 AND permission_intent IS NULL/)
        assert.deepEqual(args, [note.shortid, state.permission_lock_id])
        state.permission_lock_id = null
        return { rowCount: 1 }
      }
      if (sql.startsWith('SELECT n.id, n.shortid') || sql.startsWith('SELECT 1 FROM "Notes"')) return { rows: [note] }
      if (sql.includes('FROM spec_board_state WHERE note_id')) return { rows: [state] }
      if (sql.startsWith('SELECT pg_try_advisory_lock')) return { rows: [{ locked: true }] }
      if (/^(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory_|SELECT 1 FROM spec_board_moderation_notes)/.test(sql)) return { rows: [] }
      throw new Error('Unexpected fixture query: ' + sql)
    }
  }
  const values = { NAMESPACES: policy.namespace, DEFAULT_NAMESPACE: policy.namespace, SPEC_UNLOCK_ORGS: JSON.stringify([policy]),
    GITHUB_APP_ID: '11', GITHUB_APP_PRIVATE_KEY: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
    BOARD_OAUTH_CLIENT_ID: 'fixture', BOARD_OAUTH_CLIENT_SECRET: 'fixture', SESSION_SECRET: 'fixture-session',
    EDITOR_SECRET: editorSecret, SPEC_BOARD_BASE_URL: 'https://board.example', HEDGEDOC_INTERNAL_URL: 'https://editor.example',
    BOARD_ADMIN_IDS: '', PR_INTAKE: '', DOCUMENTATION_FOLLOWUPS: '', SMTP_HOST: '' }
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
  const file = require.resolve('./server')
  const fixture = new Module(file + '.org-unlock-test', module)
  fixture.filename = file
  fixture.paths = Module._nodeModulePaths(__dirname)
  const real = fixture.require.bind(fixture)
  fixture.require = name => name === 'pg' ? { Pool } : real(name)
  try {
    Object.assign(process.env, values)
    fixture._compile(fs.readFileSync(file, 'utf8') + '\nmodule.exports.handleRequest = handleRequest', file)
    return fixture.exports
  } finally {
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : (process.env[key] = value)
  }
}

test('the board rechecks membership before unlocking only the confirmed editor lock', async t => {
  const org = { id: 100, login: 'team', type: 'Organization' }
  const permissions = { members: 'read', metadata: 'read' }
  const edits = []
  let membership = 'active'
  let checks = 0
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (url === 'https://editor.example/internal/spec-board/v1/mutate') {
      assert.equal(options.method, 'POST')
      const claims = server.verifyToken(options.headers.authorization.slice(7), editorSecret)
      assert.equal(claims.purpose, 'spec-board-mutation')
      assert.equal(claims.bodyHash, contentHash(options.body))
      edits.push(JSON.parse(options.body))
      return Response.json({ version: 1, noteId: note.shortid, applied: true, lockId: null,
        contentHash: contentHash(note.content), permission: 'editable' })
    }
    assert.equal(new URL(url).origin, 'https://api.github.com')
    switch (new URL(url).pathname) {
      case '/app': return Response.json({ id: 11, slug: 'fixture' })
      case '/repos/team/specs/installation': return Response.json({ id: 22, app_id: 11, account: org, permissions, suspended_at: null })
      case '/app/installations/22/access_tokens':
        assert.deepEqual(JSON.parse(options.body), { repositories: ['specs'], permissions })
        return Response.json({ token: 'fixture-installation', permissions, expires_at: new Date(Date.now() + 3600000),
          repositories: [{ id: 33, owner: org, full_name: policy.namespace }] })
      case '/orgs/team/memberships/member':
        assert.equal(options.method, 'GET')
        assert.equal(options.headers.authorization, 'Bearer fixture-installation')
        checks++
        return Response.json({ state: membership, role: 'member', organization: org, user: { id: 66, login: 'member', type: 'User' } })
      default: throw new Error('Unexpected fixture URL: ' + url)
    }
  })
  const server = loadServer()
  const cookie = 'sb_session=' + server.signToken({ ...actor, purpose: 'board-session', exp: Date.now() + 60000 })
  async function request (fields) {
    const req = Readable.from(fields ? [new URLSearchParams(fields).toString()] : [])
    req.method = fields ? 'POST' : 'GET'
    req.url = '/specs/source123/unlock'
    req.headers = { cookie, host: 'board.example', origin: 'https://board.example', 'content-type': 'application/x-www-form-urlencoded' }
    const res = { writeHead (status, headers) { this.status = status; this.headers = headers; return this }, end (body) { this.body = body } }
    await server.handleRequest(req, res)
    return res
  }

  const preview = await request()
  assert.equal(preview.status, 200, preview.body)
  assert.equal(preview.headers['Cache-Control'], 'no-store')
  assert.doesNotMatch(preview.body, /src="\/board\.js/)
  const form = /<form method="post" action="\/specs\/source123\/unlock"[^>]*>([\s\S]+?)<\/form>/.exec(preview.body)
  assert.ok(form)
  const fields = Object.fromEntries([...form[1].matchAll(/name="(\w+)" value="([^"]+)"/g)].map(([, name, value]) => [name, value]))
  assert.ok(fields.csrf)
  assert.deepEqual(fields, { ...policy, csrf: fields.csrf, action: 'unlock', expectedLockId: state.permission_lock_id, expectedHash: contentHash(note.content) })
  assert.equal(checks, 1)
  assert.equal((await request({ ...fields, csrf: 'invalid' })).status, 403)
  assert.equal((await request({ ...fields, expectedLockId: crypto.randomUUID() })).status, 412)
  membership = 'pending'
  assert.equal((await request(fields)).status, 403)
  assert.equal(edits.length, 0)
  membership = 'active'
  const original = { ...state }
  const saved = await request(fields)
  assert.equal(saved.status, 200, saved.body)
  assert.equal(checks, 3)
  assert.equal(edits.length, 1)
  assert.ok(edits[0].operationId)
  assert.deepEqual(edits[0], { version: 1, operationId: edits[0].operationId, noteId: note.shortid, operation: 'permission',
    expectedPermission: 'locked', expectedLockId: original.permission_lock_id, permission: 'editable', expectedHash: fields.expectedHash })
  assert.deepEqual(state, { ...original, permission_lock_id: null })
  assert.equal((await request()).status, 409)

  const states = new Map([[note.shortid, state]])
  const [spec] = server.specsFromRows([note], states)
  server.applyRoles(spec, { authors: ['42'], approvers: [], 'approvals-required': 0 })
  const card = who => server.render(server.buildBoard([spec], states), '', policy.namespace, { who })
  assert.doesNotMatch(card(actor), /data-org-unlock/)
  states.set(note.shortid, original)
  assert.match(card(actor), /data-org-unlock[^>]+href="\/specs\/source123\/unlock/)
  assert.doesNotMatch(card(null), /data-org-unlock/)
  states.set(note.shortid, { ...original, prelock_permission: 'locked' })
  assert.doesNotMatch(card(actor), /data-org-unlock/)
})
