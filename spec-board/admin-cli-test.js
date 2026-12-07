'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { test } = require('node:test')
const { createAdminCliService, proposalMetadata, proposalHash } = require('./admin-cli')

const hash = value => crypto.createHash('sha256').update(value).digest('hex')
const initial = '# Saved spec\n'
const content = '# Corrected spec\n'
const metadata = () => ({ noteId: 'Fixture1234', operationId: crypto.randomUUID(), namespace: 'example/specs',
  expectedHash: hash(initial), expectedETag: '"' + hash('saved version') + '"', contentHash: hash(content), reason: 'Correct the reference.' })

function fixture () {
  const state = { now: 1800000000000, rows: new Map(), admin: true, moderation: null, writes: 0,
    calls: [], receipts: new Map(), loseResponse: false, atSave: null, atModeration: null, atCodeLookup: null, dbError: null }
  state.who = { provider: 'github', subject: '42', login: 'fixture-admin', authenticatedAt: state.now - 1000 }
  const db = { async query (query, values = []) {
    if (state.dbError) throw state.dbError
    const sql = query.replace(/\s+/g, ' ').trim()
    if (sql.startsWith('DELETE ')) {
      for (const [key, row] of state.rows) if (+row.expires_at <= +values[0]) state.rows.delete(key)
      return { rows: [] }
    }
    if (sql.startsWith('INSERT ')) {
      if (state.rows.has(values[0]) || [...state.rows.values()].some(row => row.user_code_hash === values[1])) throw Object.assign(Error('Collision'), { code: '23505' })
      state.rows.set(values[0], { device_hash: values[0], user_code_hash: values[1], proposal: structuredClone(values[2]),
        request_hash: values[3], expires_at: values[4], next_poll_at: values[5], state: 'pending', actor: null })
      return { rows: [] }
    }
    if (sql.startsWith('SELECT ')) {
      if (sql.includes('user_code_hash=') && state.atCodeLookup) await state.atCodeLookup()
      const row = sql.includes('user_code_hash=')
        ? [...state.rows.values()].find(row => row.user_code_hash === values[0])
        : state.rows.get(values[0])
      return { rows: row ? [structuredClone(row)] : [] }
    }
    const row = state.rows.get(values[0])
    if (sql.includes('SET next_poll_at=')) {
      if (!row || +row.next_poll_at > +values[2]) return { rows: [] }
      row.next_poll_at = values[1]
      return { rows: [structuredClone(row)] }
    }
    if (sql.includes("SET state='denied'")) {
      if (row) row.state = 'denied'
      return { rows: [] }
    }
    if (sql.includes('SET state=$2')) {
      if (!row || row.state !== 'pending' || +row.expires_at <= +values[4]) return { rows: [] }
      Object.assign(row, { state: values[1], actor: structuredClone(values[2]), expires_at: values[3] })
      return { rows: [structuredClone(row)] }
    }
    throw Error('Unexpected fixture query: ' + sql)
  } }
  const csrf = who => 'csrf-' + who.subject + '-' + who.authenticatedAt
  const service = createAdminCliService({ db, baseUrl: 'https://board.example', now: () => state.now,
    session: () => state.who,
    isAdmin: who => state.admin && who.subject === '42',
    authorizeActor: async () => {
      if (state.atModeration) await state.atModeration()
      if (state.moderation) throw state.moderation
    },
    csrfToken: csrf,
    readBody: async (req, limit) => { if (Buffer.byteLength(req.body) > limit) throw Error('Too large'); return req.body },
    startLogin: (_req, res, next) => res.writeHead(302, { location: '/login?' + new URLSearchParams({ next }) }).end(''),
    basicPage: (_title, body) => body,
    noteUrl: id => 'https://editor.example/' + encodeURIComponent(id),
    save: async (noteId, draft, who, options) => {
      if (state.atSave) await state.atSave()
      const current = await options.authorize()
      assert.equal(current.subject, who.subject)
      state.calls.push({ noteId, draft: structuredClone(draft), who: structuredClone(who) })
      const previous = state.receipts.get(draft.operationId)
      if (previous) return previous
      state.writes++
      const result = { version: 1, noteId, applied: true, contentHash: hash(draft.content), permission: 'locked',
        audit: { operationId: draft.operationId, actor: { provider: who.provider, subject: who.subject, username: who.login }, reason: draft.reason } }
      state.receipts.set(draft.operationId, result)
      if (state.loseResponse) { state.loseResponse = false; throw Object.assign(Error('Lost response'), { status: 503 }) }
      return result
    }
  })
  async function call (path, method = 'POST', data, secret) {
    const browser = path.startsWith('/admin/cli/authorize')
    const req = { method, headers: { 'content-type': browser ? 'application/x-www-form-urlencoded' : 'application/json',
      ...(secret && { authorization: 'Bearer ' + secret }) }, body: data === undefined ? '' : browser ? new URLSearchParams(data).toString() : JSON.stringify(data) }
    const res = { writeHead (status, headers) { this.status = status; this.headers = headers; return this }, end (body) { this.body = body; return this } }
    res.handled = await service.handle(req, res, new URL(path, 'https://board.example'))
    if (res.headers?.['Content-Type']?.startsWith('application/json')) res.data = JSON.parse(res.body)
    return res
  }
  async function start (proposal = metadata()) {
    const response = await call('/api/admin/edits/authorize', 'POST', proposal)
    assert.equal(response.status, 200, response.body)
    return { proposal: proposalMetadata(proposal), ...response.data }
  }
  const consentPath = grant => '/admin/cli/authorize?' + new URLSearchParams({ code: grant.user_code })
  const decide = (grant, action = 'authorize', token = csrf(state.who)) => call('/admin/cli/authorize', 'POST', { csrf: token, code: grant.user_code, action })
  const apply = (grant, changes = {}) => {
    const { noteId, contentHash: _unused, ...body } = grant.proposal
    return call(`/api/admin/specs/${noteId}/edit`, 'POST', { ...body, content, ...changes }, grant.device_code)
  }
  return { state, service, call, start, decide, apply, consentPath, csrf }
}

test('anonymous start stores bounded commitments and hashed codes, never source or device secret', async () => {
  const f = fixture()
  f.state.who = null
  const proposal = metadata()
  const grant = await f.start(proposal)
  assert.equal(grant.device_code.length, 64)
  assert.match(grant.user_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  assert.equal(grant.verification_uri_complete, 'https://board.example' + f.consentPath(grant))
  const row = f.state.rows.get(hash(grant.device_code))
  assert.equal(row.user_code_hash, hash(grant.user_code.replace('-', '')))
  assert.deepEqual(row.proposal, proposal)
  assert.equal(Object.hasOwn(row.proposal, 'content'), false)
  assert.equal(JSON.stringify(row).includes(grant.device_code), false)
  assert.equal(JSON.stringify(row).includes(grant.user_code), false)
  const refused = await f.call('/api/admin/edits/authorize', 'POST', { ...proposal, content: 'Do not store source.' })
  assert.equal(refused.status, 400)
  assert.equal(f.state.rows.size, 1)
})

test('proposal validation rejects weak IDs, boundary strings, extra identity and missing bindings', () => {
  const base = metadata()
  for (const change of [{ noteId: 'short' }, { noteId: 'Fixture1234\n' }, { operationId: '0'.repeat(36) },
    { operationId: crypto.randomUUID() + '\n' }, { namespace: '../specs' }, { namespace: 'example/specs\n' },
    { expectedHash: base.expectedHash + '\n' }, { expectedETag: base.expectedETag + '\n' },
    { contentHash: 'x'.repeat(64) }, { reason: '   ' }, { reason: 'x'.repeat(2001) }, { reason: 'x\0' },
    { actor: { subject: '42' } }]) assert.throws(() => proposalMetadata({ ...base, ...change }), { status: 400 })
  const { expectedHash: _unused, ...missing } = base
  assert.throws(() => proposalMetadata(missing), { status: 400 })
  assert.equal(proposalHash({ ...base, reason: '  ' + base.reason + '  ', operationId: base.operationId.toUpperCase() }), proposalHash(base))
  assert.equal(proposalHash(Object.fromEntries(Object.entries(base).reverse())), proposalHash(base))
})

test('browser consent shows exact account, target, reason and terminal review limits without device secret', async () => {
  const f = fixture()
  const grant = await f.start({ ...metadata(), reason: '</dd><script>bad()</script>' })
  const page = await f.call(f.consentPath(grant), 'GET')
  assert.equal(page.status, 200)
  assert.match(page.body, /Signed in as <strong>fixture-admin<\/strong>/)
  assert.match(page.body, /Check the exact diff in your terminal/)
  assert.match(page.body, /does not show the proposed text/)
  assert.match(page.body, /https:\/\/editor.example\/Fixture1234/)
  assert.match(page.body, /&lt;script&gt;bad/)
  assert.doesNotMatch(page.body, /<script>/)
  assert.equal(page.body.includes(grant.device_code), false)
  assert.equal(page.headers['Cache-Control'], 'no-store')
  assert.equal(page.headers['Referrer-Policy'], 'no-referrer')
  assert.equal(f.state.writes, 0)
})

test('real recent administrator and CSRF are required; changed sign-in retains the same code', async () => {
  for (const variation of ['anonymous', 'outsider', 'expired', 'future', 'provider', 'newline', 'csrf', 'suspended']) {
    const f = fixture()
    const grant = await f.start()
    const originalCsrf = f.csrf(f.state.who)
    if (variation === 'anonymous') f.state.who = null
    if (variation === 'outsider') f.state.who.subject = '99'
    if (variation === 'expired') f.state.who.authenticatedAt = f.state.now - 3600000
    if (variation === 'future') f.state.who.authenticatedAt = f.state.now + 1
    if (variation === 'provider') f.state.who.provider = 'email'
    if (variation === 'newline') f.state.who.subject = '42\n'
    if (variation === 'csrf') f.state.who.authenticatedAt++
    if (variation === 'suspended') f.state.moderation = Object.assign(Error('This account is suspended.'), { status: 403 })
    const refused = await f.decide(grant, 'authorize', originalCsrf)
    assert.equal(refused.status, variation === 'anonymous' ? 401 : 403, variation)
    assert.equal(f.state.rows.get(hash(grant.device_code)).state, 'pending')
    if (variation !== 'suspended') assert.equal(refused.body.includes(grant.user_code), true)
    assert.equal(f.state.writes, 0)
  }
  const f = fixture()
  const grant = await f.start()
  f.state.who = null
  const login = await f.call(f.consentPath(grant), 'GET')
  assert.equal(login.status, 302)
  assert.match(decodeURIComponent(login.headers.location), /next=\/admin\/cli\/authorize\?code=/)
})

test('consent refuses sign-in expiring during request lookup and rejects unbounded login destinations', async () => {
  const f = fixture()
  const grant = await f.start()
  f.state.who.authenticatedAt = f.state.now - 3599000
  f.state.atCodeLookup = () => { f.state.now += 1000 }
  const refused = await f.decide(grant)
  assert.equal(refused.status, 403)
  assert.match(refused.body, /sign-in expired/)
  assert.equal(f.state.rows.get(hash(grant.device_code)).state, 'pending')
  f.state.who = null
  const invalid = await f.call('/admin/cli/authorize?code=' + 'x'.repeat(2000), 'GET')
  assert.equal(invalid.status, 400)
  assert.equal(invalid.headers.location, undefined)
  assert.equal(invalid.body.includes('x'.repeat(2000)), false)
})

test('pending requests cannot apply, polling waits five seconds and does not consume approval', async () => {
  const f = fixture()
  const grant = await f.start()
  assert.equal((await f.apply(grant)).data.code, 'authorization_pending')
  assert.equal((await f.call('/api/admin/edits/status', 'POST', undefined, grant.device_code)).status, 429)
  f.state.now += 5000
  assert.equal((await f.call('/api/admin/edits/status', 'POST', undefined, grant.device_code)).data.state, 'pending')
  assert.equal((await f.decide(grant)).status, 200)
  f.state.now += 5000
  const approved = await f.call('/api/admin/edits/status', 'POST', undefined, grant.device_code)
  assert.deepEqual(approved.data.actor, { provider: 'github', subject: '42', username: 'fixture-admin' })
  assert.equal(approved.data.authenticatedAt, f.state.who.authenticatedAt)
  assert.equal((await f.apply(grant)).status, 200)
  assert.equal((await f.apply(grant)).status, 200)
  assert.equal(f.state.writes, 1)
})

test('every proposal field and route identity is bound before admission', async () => {
  const f = fixture()
  const grant = await f.start()
  await f.decide(grant)
  for (const change of [{ noteId: 'Other1234' }, { operationId: crypto.randomUUID() }, { namespace: 'other/specs' },
    { expectedHash: hash('changed base') }, { expectedETag: '"' + hash('other metadata') + '"' },
    { contentHash: hash('other content') }, { reason: 'A different reason.' }]) {
    await assert.rejects(f.service.authenticate(grant.device_code, { ...grant.proposal, ...change }), { status: 409, code: 'proposal_changed' })
  }
  assert.equal((await f.apply(grant, { content: 'A different proposal.' })).status, 409)
  assert.equal((await f.apply(grant, { actor: { subject: '42' } })).status, 400)
  assert.equal((await f.apply(grant, { reason: '  Correct the reference. ' })).status, 200)
  assert.equal(f.state.calls[0].who.subject, '42')
  assert.equal(f.state.calls[0].draft.reason, 'Correct the reference.')
})

test('normalized source hash agrees with the submitted editor source', async () => {
  const f = fixture()
  const grant = await f.start()
  await f.decide(grant)
  const saved = await f.apply(grant, { content: content.replaceAll('\n', '\r\n') })
  assert.equal(saved.status, 200)
  assert.equal(f.state.calls[0].draft.content, content)
  assert.equal(saved.data.contentHash, grant.proposal.contentHash)
})

test('approved actor and expiry cannot be renewed by another browser consent', async () => {
  const f = fixture()
  f.state.who.authenticatedAt = f.state.now - 3590000
  const grant = await f.start()
  await f.decide(grant)
  const original = structuredClone(f.state.rows.get(hash(grant.device_code)))
  assert.equal(+original.expires_at, f.state.now + 10000)
  f.state.who = { ...f.state.who, login: 'renamed', authenticatedAt: f.state.now }
  await f.decide(grant)
  const repeated = f.state.rows.get(hash(grant.device_code))
  assert.deepEqual(repeated.actor, original.actor)
  assert.equal(+repeated.expires_at, +original.expires_at)
  f.state.now += 10000
  await assert.rejects(f.service.authenticate(grant.device_code, grant.proposal), { status: 410 })
})

test('expiry, revoked admin membership and moderation prevent admission', async () => {
  for (const mode of ['expired', 'membership', 'suspended', 'expires-during-moderation']) {
    const f = fixture()
    const grant = await f.start()
    await f.decide(grant)
    if (mode === 'expired') f.state.now += 600001
    if (mode === 'membership') f.state.admin = false
    if (mode === 'suspended') f.state.moderation = Object.assign(Error('Suspended'), { status: 403 })
    if (mode === 'expires-during-moderation') f.state.atModeration = () => { f.state.now += 600001 }
    const result = await f.apply(grant)
    assert.equal(result.status, mode.startsWith('expire') ? 410 : 403, mode)
    assert.equal(f.state.writes, 0)
  }
})

test('denial and cancellation stop future admission, including the publication-lock recheck', async () => {
  const f = fixture()
  const denied = await f.start()
  await f.decide(denied, 'deny')
  assert.equal((await f.apply(denied)).status, 403)
  const grant = await f.start()
  await f.decide(grant)
  f.state.atSave = () => f.call('/api/admin/edits/cancel', 'POST', undefined, grant.device_code)
  assert.equal((await f.apply(grant)).status, 403)
  assert.equal(f.state.writes, 0)
  assert.equal((await f.call('/api/admin/edits/cancel', 'POST', undefined, grant.device_code)).data.cancelled, true)
})

test('lost save response retries the original operation and cancellation never undoes its receipt', async () => {
  const f = fixture()
  const grant = await f.start()
  await f.decide(grant)
  f.state.loseResponse = true
  assert.equal((await f.apply(grant)).status, 503)
  assert.equal(f.state.writes, 1)
  assert.equal((await f.apply(grant)).status, 200)
  assert.equal(f.state.writes, 1)
  assert.deepEqual(f.state.calls[0], f.state.calls[1])
  await f.call('/api/admin/edits/cancel', 'POST', undefined, grant.device_code)
  assert.equal((await f.apply(grant)).status, 403)
  assert.equal(f.state.receipts.size, 1)
})

test('cleanup drops expired metadata and malformed bearer input never authenticates', async () => {
  const f = fixture()
  const grant = await f.start()
  f.state.now += 600001
  await f.start()
  assert.equal(f.state.rows.has(hash(grant.device_code)), false)
  await assert.rejects(f.service.authenticate(grant.device_code, grant.proposal), { status: 410 })
  const unknown = await f.call('/api/admin/edits/status', 'POST', undefined, crypto.randomBytes(32).toString('hex'))
  assert.equal(unknown.data.state, 'expired')
  for (const secret of [undefined, 'short', grant.device_code + '\n']) {
    assert.equal((await f.call('/api/admin/edits/status', 'POST', undefined, secret)).status, 401)
  }
})

test('wrong methods, oversized requests and storage failures do not leak source or secrets', async () => {
  const f = fixture()
  assert.equal((await f.call('/api/admin/edits/authorize', 'GET')).status, 405)
  assert.equal((await f.call('/api/admin/edits/authorize', 'POST', { ...metadata(), reason: 'x'.repeat(20000) })).status, 413)
  const grant = await f.start()
  await f.decide(grant)
  assert.equal((await f.apply(grant, { content: 'x'.repeat(1000000) })).status, 413)
  f.state.dbError = Error('Private connection string, ' + grant.device_code)
  const failed = await f.call('/api/admin/edits/status', 'POST', undefined, grant.device_code)
  assert.equal(failed.status, 503)
  assert.equal(failed.body.includes(grant.device_code), false)
  assert.doesNotMatch(failed.body, /Private connection/)
  assert.equal((await f.call('/unrelated', 'GET')).handled, false)
})
