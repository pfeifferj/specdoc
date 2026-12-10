'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const crypto = require('node:crypto')
const { createAdminEditService } = require('./admin-edit')

const hash = text => crypto.createHash('sha256').update(text).digest('hex')
const fail = (status, message) => Object.assign(new Error(message), { status })
const admin = () => ({ provider: 'github', subject: '42', login: 'admin', authenticatedAt: Date.now() - 1000 })
const decode = value => value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
function formFields (body) {
  const form = body.match(/<form\b[^>]*>([\s\S]*?)<\/form>/)?.[1]
  assert.ok(form, body)
  return Object.fromEntries([
    ...[...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(m => [m[1], decode(m[2])]),
    ...[...form.matchAll(/<textarea name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)].map(m => [m[1], decode(m[2])])
  ])
}

function fixture () {
  const content = '---\nnamespace: team/specs\nsupersedes: #15\n---\n# Spec\n'
  const state = {
    who: admin(), source: { id: 'noteA', namespace: 'team/specs', title: 'Feature', url: 'https://editor.example/noteA', content,
      contentHash: hash(content), etag: '"' + hash('version 1') + '"', permission: 'locked' },
    reads: 0, authorizations: 0, calls: [], records: [], receipts: new Map(), lock: false, commits: 0,
    sourceError: null, authorizeError: null, mutationError: null, loseResponse: false, historyError: false, atLock: null,
    receiptMisses: 0, receiptError: null
  }
  const csrf = who => 'csrf-' + who.subject + '-' + who.authenticatedAt
  const service = createAdminEditService({
    session: () => state.who,
    isAdmin: who => who.subject === '42',
    csrfToken: csrf,
    readBody: async (req, limit) => { if (Buffer.byteLength(req.body) > limit) throw fail(413, 'Too large'); return req.body },
    startLogin: (_req, res, next) => res.writeHead(302, { location: '/login?' + new URLSearchParams({ next }) }).end(''),
    basicPage: (_title, body) => body,
    currentSource: async () => { state.reads++; if (state.sourceError) throw state.sourceError; return state.source },
    history: async () => { if (state.historyError) throw Error('Unavailable'); return state.records },
    hasReceipt: async (noteId, operationId) => {
      if (state.receiptError) throw state.receiptError
      if (state.receiptMisses > 0) { state.receiptMisses--; return false }
      return state.receipts.get(operationId)?.result.noteId === noteId
    },
    authorizeActor: async () => { state.authorizations++; if (state.authorizeError) throw state.authorizeError },
    withPublicationLock: async (_id, run) => { if (state.atLock) await state.atLock(); state.lock = true; try { return await run() } finally { state.lock = false } },
    mutateEditor: async request => {
      assert.equal(state.lock, true)
      state.calls.push(structuredClone(request))
      if (state.mutationError) throw state.mutationError
      const key = request.operationId
      const { actor, ...intent } = request
      const fingerprint = JSON.stringify([intent, actor.provider, actor.subject])
      const previous = state.receipts.get(key)
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw fail(409, 'Operation ID reused')
        if (!state.source || state.source.public === false || !['locked', 'freely', 'editable', null].includes(state.source.permission)) throw fail(404, 'Note not found')
        return previous.result
      }
      if (!state.source || state.source.public === false || state.source.permission !== 'locked' || state.source.namespace !== request.namespace) throw fail(404, 'Locked spec not found')
      if (request.expectedETag !== state.source.etag || request.expectedHash !== state.source.contentHash) throw fail(412, 'Source changed')
      const contentHash = hash(request.content)
      const result = { version: 1, noteId: request.noteId, permission: 'locked', contentHash, applied: request.content !== state.source.content,
        audit: { operationId: request.operationId, actor: { provider: actor.provider, subject: actor.subject, username: actor.username, id: 'user-uuid' },
          reason: request.reason, beforeHash: request.expectedHash, afterHash: contentHash, createdAt: new Date().toISOString(), etag: '"' + hash('saved version') + '"' } }
      state.receipts.set(key, { fingerprint, result })
      state.source = { ...state.source, content: request.content, contentHash, etag: result.audit.etag }
      state.commits++
      state.records.push(result.audit)
      if (state.loseResponse) { state.loseResponse = false; throw Error('Connection ended after commit') }
      return result
    }
  })
  async function call (method = 'GET', fields = {}, query = '') {
    const res = { writeHead (status, headers) { this.status = status; this.headers = headers; return this }, end (body) { this.body = body; return this } }
    await service.handle({ method, body: new URLSearchParams(fields).toString() }, res, new URL('/admin/edit/noteA' + query, 'https://board.example'), 'noteA')
    return res
  }
  async function draft () {
    const fields = formFields((await call()).body)
    return { ...fields, content: fields.content.replace('supersedes: #15', 'supersedes: 15'), reason: 'Correct the supersedes reference', action: 'preview' }
  }
  return { state, call, draft, csrf }
}

test('admin edit loads escaped raw source and audit history, preserving board scope', async () => {
  const { state, call } = fixture()
  state.source.content += '</textarea><script>bad()</script> & "quote"\n'
  state.source.contentHash = hash(state.source.content)
  state.records.push({ actor: { username: '<admin>' }, reason: '<img src=x onerror=bad()>', createdAt: '2026-12-06T12:00:00Z' })
  const response = await call('GET', {}, '?' + new URLSearchParams({ nextQuery: 'ns=team%2Fspecs&q=lease&layout=list&stage=in-review&implementation=ready&redirect=https%3A%2F%2Fevil.example' }))
  assert.equal(response.status, 200)
  assert.equal(response.headers['Cache-Control'], 'no-store')
  assert.equal(formFields(response.body).content, state.source.content)
  assert.equal(formFields(response.body).expectedETag, state.source.etag)
  assert.equal(formFields(response.body).expectedHash, state.source.contentHash)
  assert.match(response.body, /data-guard/)
  assert.match(response.body, /https:\/\/editor.example\/noteA/)
  assert.match(response.body, /\/?ns=team%2Fspecs&amp;q=lease&amp;stage=in-review&amp;layout=list&amp;implementation=ready#spec-noteA/)
  assert.doesNotMatch(response.body, /<script>|<img|evil\.example/)
  assert.match(response.body, /&lt;admin&gt;: &lt;img/)
  assert.equal(state.calls.length, 0)
})

test('admin edit preserves the waiting filter after a long encoded search', async () => {
  const { call } = fixture()
  const nextQuery = new URLSearchParams({ q: '網'.repeat(256), implementation: 'waiting' }).toString()
  const response = await call('GET', {}, '?' + new URLSearchParams({ nextQuery }))
  assert.equal(response.status, 200)
  assert.equal(formFields(response.body).nextQuery, nextQuery)
  assert.match(response.body, /&amp;implementation=waiting#spec-noteA/)
})

test('GET requires a recent verified admin and does not read source for other accounts', async () => {
  for (const who of [null, { ...admin(), subject: '99' }, { ...admin(), authenticatedAt: Date.now() - 3600001 },
    { ...admin(), authenticatedAt: Date.now() + 60000 }, { ...admin(), provider: 'email' }, { ...admin(), subject: '42\n' }]) {
    const { state, call } = fixture()
    state.who = who
    const response = await call('GET', {}, '?nextQuery=ns%3Dteam%252Fspecs')
    assert.equal(response.status, who ? 403 : 302)
    assert.equal(state.reads, 0)
    if (who) assert.match(response.body, /Sign in again/)
    else assert.match(response.headers.location, /admin%2Fedit%2FnoteA/)
  }
})

test('preview compares source text safely and saves only the frozen reviewed draft', async () => {
  const { state, call, draft } = fixture()
  const fields = await draft()
  fields.content += '<img src=x onerror=bad()>\r\n'
  fields.reason = '  Correct reference  '
  const preview = await call('POST', fields)
  assert.equal(preview.status, 200)
  assert.match(preview.body, /<del>/)
  assert.match(preview.body, /<ins>/)
  assert.doesNotMatch(preview.body, /<img/)
  assert.match(preview.body, /name="content"[^>]* readonly/)
  assert.match(preview.body, /name="reason"[^>]* readonly/)
  assert.equal(formFields(preview.body).reason, 'Correct reference')
  assert.equal(formFields(preview.body).content.includes('\r'), false)
  const editable = await call('POST', { ...formFields(preview.body), action: 'edit' })
  assert.equal(editable.status, 200)
  assert.doesNotMatch(editable.body, / readonly|Save admin edit/)
  assert.deepEqual(formFields(editable.body), formFields(preview.body))
  const result = await call('POST', { ...formFields(preview.body), action: 'save' })
  assert.equal(result.status, 200, result.body)
  assert.match(result.body, /Admin edit saved/)
  assert.equal(state.commits, 1)
  assert.deepEqual(state.calls[0].actor, { provider: 'github', subject: '42', username: 'admin', authenticatedAt: state.who.authenticatedAt })
  assert.equal(state.calls[0].operation, 'admin-edit')
  assert.equal(state.calls[0].expectedPermission, 'locked')
  assert.equal(state.calls[0].content, formFields(preview.body).content)
  assert.equal(state.authorizations, 4)
})

test('preview detects changed saved source without replacing the retained draft or guard', async () => {
  const { state, call, draft } = fixture()
  const fields = await draft()
  state.source.etag = '"' + hash('other writer') + '"'
  const response = await call('POST', fields)
  assert.equal(response.status, 412)
  assert.deepEqual(formFields(response.body), Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'action')))
  assert.match(response.body, /Open current source in another tab/)
  assert.equal(state.calls.length, 0)
})

test('busy editor retains the exact save for retry instead of offering a changed request', async () => {
  const { state, call, draft } = fixture()
  const fields = { ...await draft(), action: 'save' }
  state.mutationError = fail(409, 'Connected editors have pending changes')
  const busy = await call('POST', fields)
  assert.equal(busy.status, 409)
  assert.match(busy.body, /Retry save/)
  assert.match(busy.body, /name="content"[^>]* readonly/)
  assert.deepEqual(formFields(busy.body), Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'action')))
  state.mutationError = null
  const saved = await call('POST', { ...formFields(busy.body), action: 'save' })
  assert.equal(saved.status, 200)
  assert.deepEqual(state.calls[0], state.calls[1])
  assert.equal(state.commits, 1)
})

test('lost response recovers the original receipt after sign-in and CSRF renewal despite changed ETag', async () => {
  const { state, call, draft } = fixture()
  state.loseResponse = true
  const original = { ...await draft(), action: 'save' }
  const lost = await call('POST', original)
  assert.equal(lost.status, 503)
  assert.equal(state.commits, 1)
  assert.notEqual(state.source.etag, original.expectedETag)
  state.who = { ...state.who, authenticatedAt: Date.now() - 3600001 }
  const expired = await call('POST', { ...formFields(lost.body), action: 'save' })
  assert.equal(expired.status, 403)
  assert.match(expired.body, /target="_blank"[^>]*>Sign in again/)
  assert.match(expired.body, /value="save">Retry after signing in/)
  assert.equal(state.calls.length, 1)
  state.who = { ...admin(), login: 'admin-renamed' }
  const renewed = await call('POST', { ...formFields(expired.body), action: 'save' })
  assert.equal(renewed.status, 403)
  assert.match(renewed.body, /Retry save/)
  const recovered = await call('POST', { ...formFields(renewed.body), action: 'save' })
  assert.equal(recovered.status, 200, recovered.body)
  assert.match(recovered.body, /Recorded for admin\./)
  assert.equal(state.calls.length, 2)
  assert.equal(state.calls[1].expectedETag, original.expectedETag)
  assert.equal(state.calls[1].operationId, original.operationId)
  assert.equal(state.calls[1].actor.username, 'admin-renamed')
  assert.equal(state.commits, 1)
})

test('committed retries survive changed namespace, removed spec tags and later unlocking', async () => {
  for (const mode of ['namespace', 'spec-tag', 'permission', 'receipt-read-race']) {
    const { state, call, draft } = fixture()
    state.loseResponse = true
    const fields = { ...await draft(), action: 'save' }
    const lost = await call('POST', fields)
    assert.equal(lost.status, 503)
    assert.equal(state.commits, 1)
    if (mode === 'namespace' || mode === 'receipt-read-race') state.source.namespace = 'other/specs'
    if (mode === 'spec-tag') state.sourceError = fail(404, 'This note no longer has the spec tag')
    if (mode === 'permission') state.source.permission = 'editable'
    if (mode === 'receipt-read-race') state.receiptMisses = 1
    state.source.content += '\nA later owner correction.\n'
    state.source.contentHash = hash(state.source.content)
    state.source.etag = '"' + hash('owner version') + '"'
    const latest = structuredClone(state.source)
    const recovered = await call('POST', { ...formFields(lost.body), action: 'save' })
    assert.equal(recovered.status, 200, mode + ': ' + recovered.body)
    assert.match(recovered.body, /Admin edit saved/)
    assert.equal(state.commits, 1)
    assert.deepEqual(state.source, latest)
    assert.equal(state.calls.length, 2)
    assert.deepEqual(state.calls[1], state.calls[0])
  }
})

test('receipt discovery cannot bypass source admission for unrelated or absent operations', async () => {
  for (const mode of ['absent', 'other-note', 'other-operation']) {
    const { state, call, draft } = fixture()
    const fields = { ...await draft(), action: 'save' }
    state.source.namespace = 'other/specs'
    if (mode !== 'absent') {
      state.receipts.set(mode === 'other-operation' ? crypto.randomUUID() : fields.operationId,
        { fingerprint: 'another request', result: { noteId: mode === 'other-note' ? 'noteB' : 'noteA' } })
    }
    const refused = await call('POST', fields)
    assert.equal(refused.status, 412, mode)
    assert.equal(state.calls.length, 0)
    assert.equal(state.commits, 0)
    assert.equal(formFields(refused.body).content, fields.content)
  }
})

test('the editor validates discovered receipts against the same logical request and current visibility', async () => {
  for (const mode of ['content', 'reason', 'actor', 'private', 'deleted', 'hidden']) {
    const { state, call, draft } = fixture()
    state.loseResponse = true
    const fields = { ...await draft(), action: 'save' }
    const lost = await call('POST', fields)
    const retry = { ...formFields(lost.body), action: 'save' }
    if (mode === 'content') retry.content += '\nDifferent correction'
    if (mode === 'reason') retry.reason = 'Different reason'
    if (mode === 'actor') state.receipts.get(fields.operationId).fingerprint = 'Another actor submitted this operation'
    if (mode === 'private') state.source.permission = 'private'
    if (mode === 'deleted') state.source = null
    if (mode === 'hidden') state.mutationError = fail(404, 'Note not found')
    const refused = await call('POST', retry)
    assert.equal(refused.status, ['content', 'reason', 'actor'].includes(mode) ? 409 : 404, mode)
    assert.equal(state.calls.length, 2)
    assert.equal(state.commits, 1)
    assert.equal(formFields(refused.body).operationId, fields.operationId)
  }
})

test('receipt lookup failures retain the draft and do not start a new mutation', async () => {
  const { state, call, draft } = fixture()
  const fields = { ...await draft(), action: 'save' }
  state.receiptError = Error('Audit storage unavailable')
  const response = await call('POST', fields)
  assert.equal(response.status, 503)
  assert.equal(state.calls.length, 0)
  assert.equal(state.commits, 0)
  assert.equal(formFields(response.body).content, fields.content)
  assert.match(response.body, /Retry save/)
})

test('source visibility, unlocked state and moderation refusals preserve drafts without editor writes', async () => {
  for (const mode of ['private', 'missing', 'unlocked', 'moderated', 'source-error']) {
    const { state, call, draft } = fixture()
    const fields = { ...await draft(), action: 'save' }
    if (mode === 'private') state.source.public = false
    if (mode === 'missing') state.source = null
    if (mode === 'unlocked') state.source.permission = 'editable'
    if (mode === 'moderated') state.authorizeError = fail(403, 'Your account is suspended from this action.')
    if (mode === 'source-error') state.sourceError = Error('Database unavailable')
    const response = await call('POST', fields)
    assert.equal(response.status, ({ private: 404, missing: 404, unlocked: 409, moderated: 403, 'source-error': 503 })[mode])
    assert.equal(formFields(response.body).content, fields.content)
    assert.equal(formFields(response.body).expectedETag, fields.expectedETag)
    assert.equal(state.calls.length, 0)
    if (mode === 'moderated') { assert.match(response.body, /account is suspended/); assert.doesNotMatch(response.body, /Sign in again/) }
    if (mode === 'unlocked') { assert.match(response.body, /not locked/); assert.doesNotMatch(response.body, /Retry save/) }
  }
})

test('authorization is rechecked after waiting for publication lock', async () => {
  const { state, call, draft } = fixture()
  const fields = { ...await draft(), action: 'save' }
  state.atLock = async () => { state.authorizeError = fail(403, 'Your account is now suspended.') }
  const refused = await call('POST', fields)
  assert.equal(refused.status, 403)
  assert.equal(state.authorizations, 2)
  assert.equal(state.calls.length, 0)
  assert.equal(formFields(refused.body).content, fields.content)
  assert.match(refused.body, /Retry save/)
})

test('a changed source after preview reaches editor CAS and keeps the original version for comparison', async () => {
  const { state, call, draft } = fixture()
  const preview = await call('POST', await draft())
  const reviewed = formFields(preview.body)
  state.source.etag = '"' + hash('later saved source') + '"'
  const response = await call('POST', { ...reviewed, action: 'save' })
  assert.equal(response.status, 412)
  assert.equal(state.calls.length, 1)
  assert.equal(state.commits, 0)
  assert.deepEqual(formFields(response.body), reviewed)
  assert.match(response.body, /Compare your retained draft/)
})

test('expiry while waiting for the lock preserves the submitted save for renewed authorization', async () => {
  const { state, call, draft } = fixture()
  const fields = { ...await draft(), action: 'save' }
  state.atLock = async () => { state.who.authenticatedAt = Date.now() - 3600001 }
  const response = await call('POST', fields)
  assert.equal(response.status, 403)
  assert.equal(state.calls.length, 0)
  assert.match(response.body, /value="save">Retry after signing in/)
  assert.equal(formFields(response.body).operationId, fields.operationId)
})

test('a signed-out POST keeps its full draft and next destination without redirecting', async () => {
  const { state, call, draft } = fixture()
  const fields = { ...await draft(), nextQuery: 'ns=team%2Fspecs&q=lease&layout=list&implementation=ready' }
  state.who = null
  const response = await call('POST', fields)
  assert.equal(response.status, 401)
  assert.equal(response.headers.location, undefined)
  assert.equal(formFields(response.body).content, fields.content)
  assert.equal(formFields(response.body).reason, fields.reason)
  assert.match(response.body, /value="preview">Retry after signing in/)
  assert.match(response.body, /ns=team%2Fspecs&amp;q=lease&amp;layout=list&amp;implementation=ready#spec-noteA/)
  assert.equal(state.calls.length, 0)
})

test('namespace changes and unusable source guards stop before invoking the editor', async () => {
  for (const changes of [{ namespace: 'other/specs' }, { etag: 'not-an-etag' }, { contentHash: hash('different content') }]) {
    const { state, call, draft } = fixture()
    const fields = { ...await draft(), action: 'save' }
    Object.assign(state.source, changes)
    const response = await call('POST', fields)
    assert.equal(response.status, 'namespace' in changes ? 412 : 503)
    assert.equal(formFields(response.body).expectedETag, fields.expectedETag)
    assert.equal(state.calls.length, 0)
  }
})

test('malformed fields, missing reason and CSRF fail before mutation and retain source', async () => {
  for (const changes of [{ csrf: 'wrong' }, { reason: ' ' }, { reason: 'x'.repeat(2001) }, { operationId: 'wrong' },
    { operationId: crypto.randomUUID() + '\n' }, { expectedETag: '"' + 'a'.repeat(64) + '"\n' },
    { expectedHash: 'a'.repeat(64) + '\n' }, { namespace: 'team/specs\n' }]) {
    const { state, call, draft } = fixture()
    const fields = { ...await draft(), action: 'save', ...changes }
    const response = await call('POST', fields)
    assert.equal(response.status, 'csrf' in changes ? 403 : 400)
    assert.equal(formFields(response.body).content, fields.content)
    assert.equal(state.calls.length, 0)
  }
})

test('history failure is distinguished from no history and unsupported methods cannot mutate', async () => {
  const { state, call } = fixture()
  state.historyError = true
  const response = await call()
  assert.equal(response.status, 200)
  assert.match(response.body, /Admin edit history is unavailable/)
  assert.equal((await call('PUT')).status, 405)
  assert.equal(state.calls.length, 0)
})
