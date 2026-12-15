'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { contentHash } = require('./editor-client')
const { createRevisionRequestService, prefill, revisionBody } = require('./revision-request')
const { frontmatter, retagSubmittedRevision } = require('./server')
const { parseTrait, traitDocument } = require('./trait')

const id = 'specaaaa'
const threadId = '14'
const who = { provider: 'github', login: 'author', subject: '42' }
const body = '# Fragment\n\nUse the old format.\n'
const markdown = '---\ntags: [spec, approved]\n---\n'
const changed = body.replace('old', 'new')

function fixture () {
  const state = {
    source: { id, namespace: 'team/specs', ownerSubject: '42', public: true, permission: 'locked',
      title: 'Fragment', status: 'approved', url: 'https://editor.example/' + id, content: markdown + body,
      contentHash: contentHash(markdown + body), etag: '"' + 'a'.repeat(64) + '"',
      publication: { number: 14, commit: 'ref' } },
    thread: { id: threadId, version: 1, resolved: false, associations: [{ noteId: id, namespace: 'team/specs' }],
      proposal: { quote: 'old format', replacement: 'new format' } },
    policy: { admitted: true, hash: 'policy-a', required: 1 },
    operations: new Map(), mutations: 0, phase: 'approved', receipt: null
  }
  const store = {
    async revisionThread () { return structuredClone(state.thread) },
    async pendingRevision () { return [...state.operations.values()].find(o => o.status === 'prepared') },
    async withPublicationLock (_, run) {
      assert.equal(state.lease, undefined)
      state.lease = true
      try {
        return await run({ assertHeld: () => assert.ok(state.lease), transaction: fn => fn({}) })
      } finally { delete state.lease }
    },
    async revisionOperation (_, key) { return state.operations.get(key) },
    async prepareRevision (_, data) {
      assert.ok(state.lease)
      assert.equal(state.thread.version, data.version)
      assert.equal(state.thread.resolved, false)
      const record = { ...data, status: 'prepared' }
      state.operations.set(data.operationId, record)
      return record
    },
    async finishRevision (_, { operationId, receipt }) {
      assert.ok(state.lease)
      const record = state.operations.get(operationId)
      Object.assign(record, { status: 'applied', receipt })
      state.thread.resolved = true
      state.thread.version++
    },
    async cancelRevision (_, { operationId }) { state.operations.get(operationId).status = 'canceled' }
  }
  const service = createRevisionRequestService({
    store, session: req => req.who, basicPage: (_, html) => html, csrfToken: () => 'fixture-csrf',
    startLogin: (_req, res, path) => res.writeHead(302, { Location: '/login?next=' + path }).end(),
    readBody: async req => req.body, sign: p => Buffer.from(JSON.stringify(p)).toString('base64url'),
    verify: token => token ? JSON.parse(Buffer.from(token, 'base64url').toString()) : null,
    loadSource: async () => structuredClone(state.source),
    authorizeActor: async () => {}, policy: async () => structuredClone(state.policy),
    frontmatter, toReview: retagSubmittedRevision,
    readReceipt: async (_, key) => state.receipt?.audit.operationId === key ? state.receipt : null,
    mutateEditor: async input => {
      assert.ok(state.lease)
      state.mutations++
      if (state.failBeforeWrite) throw Object.assign(new Error('save refused'), { status: state.failBeforeWrite })
      assert.equal(state.source.contentHash, input.expectedHash)
      state.source.content = input.content
      state.source.contentHash = contentHash(input.content)
      state.phase = input.content.includes('in-review') ? 'in-review' : 'approved'
      state.receipt = { applied: true, noteId: id, permission: input.expectedPermission, contentHash: state.source.contentHash,
        audit: { actor: input.actor, operationId: input.operationId, beforeHash: input.expectedHash, afterHash: state.source.contentHash } }
      if (state.loseReply) throw new Error('RPC reply lost')
      return state.receipt
    }
  })
  const url = new URL('https://board.example/revision/' + id + '/' + threadId)
  const page = async (method = 'GET', fields, actor = who) => {
    const res = { writeHead (status, headers) { this.status = status; this.headers = headers; return this },
      end (html) { this.html = html || '' } }
    await service.handle({ method, who: actor, body: new URLSearchParams(fields).toString() }, res, url, id, threadId)
    return res
  }
  const viewed = async () => {
    const result = await page()
    assert.equal(result.status, 200)
    return /name="viewed" value="([^"]+)"/.exec(result.html)[1]
  }
  const prepare = async (draft = changed) => service.prepare(id, threadId, who, draft, await viewed())
  const submit = result => service.submit(id, threadId, who, result.preview.operationId, result.body, result.token)
  return { state, service, page, prepare, submit, viewed }
}

function traitFixture () {
  const f = fixture()
  const content = '---\ntitle: record-order\ndescription: "Records keep their order."\n' +
    'tags: [spec, approved] # phase\nkind: trait\nwhen: "Removing a record"\n' +
    'paths:\n  - "src/*.rs"\nowner: author\nnamespace: team/specs\n---\n\n' +
    '## Pattern\n\nKeep the sequence. {>>@reader: check this<<}\n'
  const trait = parseTrait(frontmatter(content).meta)
  Object.assign(f.state.source, { title: trait.slug, spec: { trait }, content, contentHash: contentHash(content) })
  const file = traitDocument(trait, content.split('\n---\n')[1])
  return { ...f, file }
}

test('a trait revision previews and submits changes to the pattern metadata alone', async () => {
  const f = traitFixture()
  const form = await f.page()
  assert.match(form.html, /Trait file<textarea[^>]*>---\ndescription:/)
  assert.doesNotMatch(form.html, /namespace:|title:|tags:|owner:|kind:/)
  const proposed = f.file.replace('Removing', 'Deleting').replace('paths: ["src/*.rs"]',
    'existing: aligned\ncheck:\n  test: "tests/order"\n  covers: "The sequence remains ordered."')
  const preview = await f.prepare(proposed)
  assert.match(preview.diff, /Removing<\/del>/)
  assert.doesNotMatch(preview.diff, /tags:|owner:|kind:/)
  const before = frontmatter(f.state.source.content).meta
  delete before.paths
  await f.submit(preview)
  assert.deepEqual(frontmatter(f.state.source.content).meta, { ...before,
    ...frontmatter(proposed).meta, tags: ['spec', 'in-review'] })
  assert.match(f.state.source.content, /# phase\n/)
  assert.match(f.state.source.content, /Keep the sequence\. \{>>@reader: check this<<\}\n$/)
})

test('a trait without sections can be revised without adding a body or losing its review status', async () => {
  const f = traitFixture()
  f.state.policy.required = 0
  const { source } = f.state
  source.content = source.content.split('\n---\n')[0] + '\n---'
  source.contentHash = contentHash(source.content)
  const file = f.file.split('\n---\n')[0] + '\n---'
  const p = await f.prepare(file.replace('Records keep', 'Records retain'))
  await f.submit(p)
  assert.deepEqual(frontmatter(source.content).meta.tags, ['spec', 'approved'])
  assert.equal(frontmatter(source.content).meta.description, 'Records retain their order.')
  assert.equal(source.content.split('\n---\n')[1].trim(), '')
})

test('a trait revision cannot change routing, hide a comment, introduce invalid fields or submit a different file', async () => {
  const f = traitFixture()
  const proposal = f.file.replace('Records keep', 'Records retain')
  for (const field of ['title: renamed', 'kind: feature', 'owner: other', 'namespace: o/r', 'tags: [spec, approved]',
    'description: "Duplicate"', 'check: { test: missing-covers }', 'existing: yes', 'extra: true']) {
    await assert.rejects(f.prepare(proposal.replace('---\n', '---\n' + field + '\n')), { status: 400 })
  }
  for (const invalid of [proposal.slice(4), proposal.replace('## Pattern', '# Wrong'),
    proposal.replace('\n---\n', '\n---extra\nowner: other\n---\n'),
    proposal.replace('{>>@reader: check this<<}', ''), f.file.replace('"Removing a record"', 'Removing a record')]) {
    await assert.rejects(f.prepare(invalid), { status: 400 })
  }
  const p = await f.prepare(proposal)
  p.body = p.body.replace('retain', 'preserve')
  await assert.rejects(f.submit(p), { status: 409 })
  assert.equal(f.state.mutations, 0)
})

test('preview is owner-only, matches the exact body, and writes nothing', async () => {
  const f = fixture()
  const forbidden = await f.page('GET', {}, { ...who, subject: '11' })
  assert.equal(forbidden.status, 403)
  assert.doesNotMatch(forbidden.html, /new format/)
  const display = await f.page('GET', {})
  assert.match(display.html, /Use the new format/)
  const preview = await f.page('POST', { action: 'preview', csrf: 'fixture-csrf', body: changed, viewed: await f.viewed() })
  assert.equal(preview.status, 200)
  assert.match(preview.html, /Changes to submit/)
  assert.match(preview.html, /<del>old<\/del>/)
  assert.equal(f.state.source.content, markdown + body)
  assert.equal(f.state.mutations, 0)
  assert.equal(f.state.thread.resolved, false)
})

test('submitting transitions only the selected request after the author save', async () => {
  const f = fixture()
  const originalPublication = f.state.source.publication
  const preview = await f.prepare()
  f.state.source.publication.generation = 2
  const saved = await f.submit(preview)
  assert.equal(saved.receipt.audit.actor.subject, who.subject)
  assert.equal(f.state.phase, 'in-review')
  assert.equal(f.state.thread.resolved, true)
  assert.equal(f.state.source.permission, 'locked')
  assert.equal(f.state.source.content, markdown.replace('approved', 'in-review') + changed)
  assert.deepEqual(f.state.source.publication, originalPublication)
  await f.submit(preview)
  assert.equal(f.state.mutations, 1)
})

test('a submitted revision writes the required phase even when discussion already moved the ready spec into review', async () => {
  for (const [required, next] of [[0, 'approved'], [1, 'in-review']]) {
    const f = fixture()
    const header = '---\ntags: [spec, ready-for-review-tools, "ready-for-review", "ready-for-review, notes"] # ready-for-review\nowner: ready-for-review\n---\n'
    f.state.source.content = header + body
    f.state.source.contentHash = contentHash(f.state.source.content)
    f.state.source.status = 'in-review'
    f.state.policy.required = required
    await f.submit(await f.prepare())
    assert.equal(f.state.source.content, header.replace('"ready-for-review"', '"' + next + '"') + changed)
    assert.equal(f.state.thread.resolved, true)
  }
})

test('a missing or unsupported authored phase cannot be submitted', async () => {
  for (const tag of ['draft', 'custom']) {
    const f = fixture()
    f.state.source.content = markdown.replace('approved', tag) + body
    f.state.source.contentHash = contentHash(f.state.source.content)
    f.state.source.status = 'in-review'
    await assert.rejects(f.prepare(), { status: 409 })
    assert.equal(f.state.mutations, 0)
  }
})

test('revision preview asks the owner to leave one lifecycle tag before signing', async () => {
  for (const required of [0, 2]) {
    for (const phases of ['ready-for-review, approved', 'in-review, in-review']) {
      const f = fixture()
      f.state.policy.required = required
      f.state.source.content = markdown.replace('approved', phases) + body
      f.state.source.contentHash = contentHash(f.state.source.content)
      await assert.rejects(f.prepare(), { status: 409, message: /leave one lifecycle tag/i })
      assert.equal(f.state.mutations, 0)
      assert.equal(f.state.thread.resolved, false)
    }
  }
})

test('dismissal, policy edits, and edited preview bytes invalidate a preview', async () => {
  for (const mutate of [f => { f.state.thread.resolved = true }, f => { f.state.policy.hash = 'policy-b' },
    f => { f.state.source.etag = '"different"' }, (_f, p) => { p.body += 'Changed without preview.' }]) {
    const f = fixture()
    const p = await f.prepare()
    mutate(f, p)
    await assert.rejects(f.submit(p), { status: 409 })
    assert.equal(f.state.mutations, 0)
    assert.equal(f.state.operations.size, 0)
  }
})

test('lost editor replies finalize the same durable save once, even after policy changes', async () => {
  const f = fixture()
  const p = await f.prepare()
  f.state.loseReply = true
  await assert.rejects(f.submit(p), /RPC reply lost/)
  assert.equal(f.state.thread.resolved, false)
  assert.equal((await f.page()).status, 200)
  assert.match((await f.page()).html, /Resume submission/)
  f.state.policy = null
  f.state.thread.amendment = {}
  await f.service.submit(id, threadId, who, p.preview.operationId, null, null, true)
  assert.equal(f.state.thread.resolved, true)
  assert.equal(f.state.mutations, 1)
})

test('editor CAS refusal leaves the request open, and zero-quorum requires explicit submit', async () => {
  const f = fixture()
  f.state.policy.required = 0
  const p = await f.prepare()
  f.state.failBeforeWrite = 412
  await assert.rejects(f.submit(p), { status: 412 })
  assert.equal(f.state.thread.resolved, false)
  assert.equal(f.state.operations.get(p.preview.operationId).status, 'canceled')
  f.state.failBeforeWrite = false
  await f.submit(await f.prepare())
  assert.equal(f.state.phase, 'approved')
  assert.equal(f.state.thread.resolved, true)
})

test('a busy editor leaves the revision request open for a fresh preview', async () => {
  const f = fixture()
  const preview = await f.prepare()
  f.state.failBeforeWrite = 409
  await assert.rejects(f.submit(preview), { status: 409 })
  assert.equal(f.state.operations.get(preview.preview.operationId).status, 'canceled')
  assert.equal(f.state.thread.resolved, false)
  f.state.failBeforeWrite = false
  f.state.source.etag = '"new-version"'
  await f.submit(await f.prepare())
  assert.equal(f.state.thread.resolved, true)
})

test('an uncertain submission cannot strand a request once its editor version advances', async () => {
  const f = fixture()
  const preview = await f.prepare()
  f.state.failBeforeWrite = 503
  await assert.rejects(f.submit(preview), { status: 503 })
  assert.equal(f.state.operations.get(preview.preview.operationId).status, 'prepared')
  f.state.source.etag = '"new-version"'
  await assert.rejects(f.service.submit(id, threadId, who, preview.preview.operationId, null, null, true),
    { status: 409, message: /saved spec changed/ })
  assert.equal(f.state.operations.get(preview.preview.operationId).status, 'canceled')
  assert.equal(f.state.mutations, 1, 'the stale save must not be replayed')
  assert.equal(f.state.thread.resolved, false)
})

test('a new owner can settle a former owner’s pending submission without replaying it', async () => {
  const nextOwner = { ...who, subject: '73', login: 'next-author' }
  for (const written of [false, true]) {
    const f = fixture()
    const preview = await f.prepare()
    if (written) f.state.loseReply = true
    else f.state.failBeforeWrite = 503
    await assert.rejects(f.submit(preview))
    f.state.source.ownerSubject = nextOwner.subject
    f.state.source.etag = '"transferred"'
    const resume = f.service.submit(id, threadId, nextOwner, preview.preview.operationId, null, null, true)
    if (written) assert.equal((await resume).receipt.audit.actor.subject, who.subject)
    else await assert.rejects(resume, { status: 409, message: /saved spec changed/ })
    assert.equal(f.state.thread.resolved, written)
    assert.equal(f.state.operations.get(preview.preview.operationId).status, written ? 'applied' : 'canceled')
    assert.equal(f.state.mutations, 1)
  }
})

test('preview and receipt use the editor’s normalized line endings', async () => {
  const f = fixture()
  f.state.source.content = f.state.source.content.replace(/\n/g, '\r\n')
  f.state.source.contentHash = contentHash(f.state.source.content)
  await f.submit(await f.prepare())
  assert.equal(f.state.source.content, markdown.replace('approved', 'in-review') + changed)
})

test('prefill avoids wrong sections, literals and pending review markup', () => {
  const text = '## Wrong\n\nSentence\n\n## Right\n\nAnother sentence\n'
  const proposal = { anchor: id + '#Right', quote: 'Sentence', replacement: 'New line' }
  assert.equal(prefill(text, proposal, id), null)
  assert.equal(prefill(text, { ...proposal, quote: 'Another sentence' }, id),
    text.replace('Another sentence', 'New line'))
  assert.equal(prefill('Sentence\n\nSentence\n', { quote: 'Sentence', replacement: 'New line' }), null)
  assert.equal(prefill('~~~txt\nSentence\n~~~\n', { quote: 'Sentence', replacement: 'New line' }), null)
  assert.equal(prefill('{~~Sentence~>replacement~~}\n', { quote: 'Sentence', replacement: 'New line' }), null)
  assert.throws(() => revisionBody(body, body), /No spec text changed/)
  assert.throws(() => revisionBody(body, body + '{>>comment<<}'), /Keep existing inline/)
  assert.equal(revisionBody(body + '{>>comment<<}', changed + '{>>comment<<}'), changed + '{>>comment<<}')
})
