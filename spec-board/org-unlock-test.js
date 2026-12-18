'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { approvalLockId, createOrgUnlockService } = require('./org-unlock')

const policy = { namespace: 'team/specs', organizationId: '101' }
const id = 'exampleID'
const lock = randomUUID()
const source = { id, namespace: policy.namespace, public: true, title: '<Test & example>', url: 'https://editor.example/exampleID',
  permission: 'locked', approvalLockId: lock, contentHash: '1'.repeat(64) }
const fields = { ...policy, csrf: 'verified', expectedHash: source.contentHash, expectedLockId: lock, action: 'unlock' }
const actor = { provider: 'github', subject: '12', login: 'alice', authenticatedAt: Date.now() }
const page = new URL('/specs/exampleID/unlock', 'https://board.example')

function fixture (overrides = {}) {
  const calls = []
  const service = createOrgUnlockService({
    session: () => actor,
    startLogin: (_req, res, next) => { res.status = 302; res.next = next },
    readBody: req => req.body,
    basicPage: (_title, html) => html,
    policies: new Map([[policy.namespace, policy]]),
    csrfToken: () => fields.csrf,
    currentSource: async () => source,
    forgetLock: async (note, previous) => {
      assert.equal(note, id)
      assert.equal(previous, lock)
      calls.push('released')
    },
    authorizeActor: async () => {},
    isMember: async () => { calls.push('member'); return true },
    withPublicationLock: async (_id, fn) => { calls.push('lock'); return fn() },
    mutateEditor: async () => {
      calls.push('write')
      return { noteId: id, permission: 'editable', applied: true, contentHash: source.contentHash, lockId: null }
    },
    ...overrides
  })
  async function request (form, method = form ? 'POST' : 'GET', url = page) {
    const res = { writeHead (status, headers) { this.status = status; this.headers = headers }, end (body) { this.body = body } }
    await service.handle({ method, body: new URLSearchParams(form).toString() }, res, url, id)
    return res
  }
  return { request, calls }
}

test('release only active approval locks that displaced public editing access', () => {
  const state = { namespace: source.namespace, locked_at: new Date(), prelock_permission: 'editable', permission_lock_id: lock }
  for (const before of ['freely', 'editable', null]) {
    assert.equal(approvalLockId(source, { ...state, prelock_permission: before }), lock)
  }
  for (const change of [{ prelock_permission: 'locked' }, { prelock_permission: 'private' }, { locked_at: null },
    { permission_intent: {} }, { permission_lock_id: null }, { permission_lock_id: 'bad' }, { superseded_at: new Date() },
    { namespace: 'another/specs' }]) {
    assert.equal(approvalLockId(source, { ...state, ...change }), null)
  }
  assert.equal(approvalLockId(source, null), null)
  assert.equal(approvalLockId({ ...source, permission: 'editable' }, state), null)
})

test('opening the confirmation discloses who can edit and makes no changes', async () => {
  const f = fixture()
  const preview = await f.request()
  assert.equal(preview.status, 200)
  assert.match(preview.body, /all signed-in users/)
  assert.match(preview.body, /&lt;Test &amp; example&gt;/)
  assert.equal(preview.headers['X-Frame-Options'], 'DENY')
  assert.deepEqual(f.calls, ['member'])
  assert.equal((await f.request(fields)).status, 200)
  assert.deepEqual(f.calls, ['member', 'member', 'lock', 'write', 'released'])
  const managed = fixture({ session: () => ({ ...actor, login: 'author_team' }) })
  assert.equal((await managed.request()).status, 200)
})

test('confirmation and return links retain board filters and drop unknown redirect targets', async () => {
  const url = new URL(page)
  url.searchParams.set('nextQuery', 'ns=team%2Fspecs&q=lease&layout=list&redirect=https://elsewhere.example')
  const f = fixture()
  for (const response of [await f.request(null, 'GET', url), await f.request(fields, 'POST', url)]) {
    assert.match(response.body, /href="\/\?ns=team%2Fspecs&amp;q=lease&amp;layout=list#spec-exampleID"/)
    assert.doesNotMatch(response.body, /elsewhere/)
  }
})

test('missing or expired sign-in returns to confirmation only and never authorizes submission', async () => {
  for (const who of [null, { ...actor, authenticatedAt: Date.now() - 3600000 }, { ...actor, authenticatedAt: Date.now() + 50000 },
    { ...actor, provider: 'other' }, { ...actor, subject: 'unknown' }]) {
    const f = fixture({ session: () => who })
    assert.equal((await f.request()).next, page.pathname)
    assert.equal((await f.request(fields)).status, 403)
    assert.deepEqual(f.calls, [])
  }
})

test('bind the operation to the exact source, project, organization and lock before contacting GitHub', async () => {
  const f = fixture()
  for (const change of [{ namespace: 'team/other' }, { organizationId: '202' }, { expectedHash: '2'.repeat(64) },
    { expectedLockId: randomUUID() }]) assert.equal((await f.request({ ...fields, ...change })).status, 412)
  for (const change of [{ permission: 'freely' }, { action: 'approve' }, { content: 'replace' }]) {
    assert.equal((await f.request({ ...fields, ...change })).status, 400)
  }
  assert.equal((await f.request([...Object.entries(fields), ['action', 'unlock']])).status, 400)
  assert.equal((await f.request(fields, 'PUT')).status, 405)
  assert.deepEqual(f.calls, [])
})

test('private, retired or moved notes and unavailable membership fail closed', async () => {
  for (const changed of [{ public: false }, { retired: true }, { id: 'otherSpec' }, { namespace: 'unknown/repo' },
    { approvalLockId: null }, { permission: 'private' }]) {
    const f = fixture({ currentSource: async () => ({ ...source, ...changed }) })
    assert.ok([404, 409].includes((await f.request(fields)).status))
    assert.deepEqual(f.calls, [])
  }
  const f = fixture({ isMember: async () => { throw new Error('internal secret') } })
  const failed = await f.request(fields)
  assert.equal(failed.status, 503)
  assert.doesNotMatch(failed.body, /internal secret/)
  assert.deepEqual(f.calls, [])
})

test('recheck the note, moderation and session after GitHub authorization', async () => {
  for (const change of [{ namespace: 'other/repo' }, { approvalLockId: randomUUID() },
    { contentHash: '3'.repeat(64) }, { public: false }]) {
    let reads = 0
    const f = fixture({ currentSource: async () => ++reads === 1 ? source : { ...source, ...change } })
    assert.ok([404, 412].includes((await f.request(fields)).status))
    assert.deepEqual(f.calls, ['member', 'lock'])
  }
  let attempt = 0
  const suspended = fixture({ authorizeActor: async () => {
    if (++attempt > 1) throw Object.assign(new Error('moderated'), { status: 403 })
  } })
  assert.equal((await suspended.request(fields)).status, 403)
  assert.deepEqual(suspended.calls, ['member', 'lock'])
  const who = { ...actor }
  const expired = fixture({ session: () => who, isMember: async () => { who.authenticatedAt = 0; return true } })
  assert.equal((await expired.request(fields)).status, 403)
  assert.deepEqual(expired.calls, ['lock'])
})

test('require the editor to attest the release and handle open tabs and owner relocks', async () => {
  for (const [change, status] of [[{ superseded: true }, 412], [{ lockId: lock }, 503], [{ applied: false }, 503],
    [{ permission: 'freely' }, 503], [{ contentHash: '0'.repeat(64) }, 503], [{ noteId: 'otherSpec' }, 503]]) {
    const f = fixture({ mutateEditor: async () => ({ noteId: id, permission: 'editable', applied: true,
      lockId: null, contentHash: source.contentHash, ...change }) })
    assert.equal((await f.request(fields)).status, status)
    assert.equal(f.calls.includes('released'), !!change.superseded)
  }
  for (const status of [409, 412]) {
    const f = fixture({ mutateEditor: async () => { throw Object.assign(new Error('editor refused'), { status }) } })
    const result = await f.request(fields)
    assert.equal(result.status, status)
    assert.match(result.body, status === 409 ? /editor tabs/ : /lock changed/)
  }
})
