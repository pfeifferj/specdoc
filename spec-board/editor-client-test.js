'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const crypto = require('node:crypto')
const { createEditorClient, contentHash } = require('./editor-client')
const { editorNoteEtag } = require('./editor-note-etag')

function adminMutation () {
  return { operationId: crypto.randomUUID(), noteId: 'source123', operation: 'admin-edit',
    expectedHash: contentHash('before'), expectedPermission: 'locked', expectedETag: '"' + 'a'.repeat(64) + '"',
    namespace: 'example/specs', content: 'after', reason: 'Correct the predecessor reference.',
    actor: { provider: 'github', subject: '42', username: 'maintainer', authenticatedAt: Date.now() } }
}

function receipt (mutation) {
  const afterHash = contentHash(mutation.content)
  return { version: 1, noteId: mutation.noteId, contentHash: afterHash, permission: 'locked', applied: true,
    audit: { operationId: mutation.operationId,
      actor: { provider: 'github', subject: '42', username: 'maintainer', id: '20000000-0000-4000-8000-000000000001' },
      reason: mutation.reason, beforeHash: mutation.expectedHash, afterHash,
      createdAt: new Date().toISOString(), etag: '"' + 'b'.repeat(64) + '"' } }
}

test('admin mutation binds authority, reason and original version to the signed wire body', async () => {
  const mutation = adminMutation()
  let captured
  const client = createEditorClient({ url: 'https://editor.example/', secret: 'fixture-secret',
    fetch: async (url, request) => { captured = { url, ...request }; return { ok: true, json: async () => receipt(mutation) } } })
  const result = await client(mutation)
  assert.equal(result.audit.operationId, mutation.operationId)
  assert.equal(captured.url, 'https://editor.example/internal/spec-board/v1/mutate')
  assert.equal(captured.redirect, 'error')
  assert.deepEqual(JSON.parse(captured.body), { version: 1, ...mutation })
  const [encoded, signature] = captured.headers.authorization.slice(7).split('.')
  const assertion = JSON.parse(Buffer.from(encoded, 'base64url'))
  assert.equal(assertion.bodyHash, contentHash(captured.body))
  assert.equal(assertion.purpose, 'spec-board-mutation')
  assert.equal(signature, crypto.createHmac('sha256', 'fixture-secret').update(encoded).digest('base64url'))
})

test('admin success requires a matching durable receipt', async () => {
  const mutation = adminMutation()
  const alterations = [
    response => { delete response.audit },
    response => { response.permission = 'editable' },
    response => { response.audit.operationId = crypto.randomUUID() },
    response => { response.audit.actor.subject = '99' },
    response => { response.audit.reason = 'A different reason.' },
    response => { response.audit.beforeHash = 'c'.repeat(64) },
    response => { response.audit.afterHash = 'c'.repeat(64) },
    response => { response.audit.etag = 'weak-version' }
  ]
  for (const alter of alterations) {
    const response = receipt(mutation)
    alter(response)
    const client = createEditorClient({ url: 'https://editor.example', secret: 'fixture-secret',
      fetch: async () => ({ ok: true, json: async () => response }) })
    await assert.rejects(client(mutation), /incompatible admin edit receipt/)
  }
})

test('admin conflicts retain the editor refusal while ordinary mutations keep their protocol', async () => {
  const client = createEditorClient({ url: 'https://editor.example', secret: 'fixture-secret',
    fetch: async () => ({ ok: false, status: 412, json: async () => ({ error: 'Note has changed; read it again before updating' }) }) })
  await assert.rejects(client(adminMutation()), { status: 412, message: 'Note has changed; read it again before updating' })
  await assert.rejects(client({ operation: 'review' }), { status: 412, message: 'Editor mutation refused (412)' })
  const review = { operation: 'review', operationId: 'review-fixture', noteId: 'source123',
    expectedHash: contentHash('before'), expectedPermission: 'editable', content: 'after' }
  const ordinary = createEditorClient({ url: 'https://editor.example', secret: 'fixture-secret',
    fetch: async () => ({ ok: true, json: async () => ({ version: 1, noteId: review.noteId,
      contentHash: contentHash('after'), permission: 'editable', applied: true }) }) })
  assert.equal((await ordinary(review)).applied, true)
})

test('board source version includes editor identity, permission and saved source fields', () => {
  const row = { id: 'note-uuid', alias: null, title: 'State', content: 'before', permission: 'locked',
    owner_id: 'owner-uuid', lastchangeAt: new Date('2026-12-01T10:00:00Z'), updatedAt: new Date('2026-12-01T11:00:00Z') }
  const version = editorNoteEtag(row)
  const editorRepresentation = JSON.stringify([row.id, row.alias, row.title, row.content,
    row.permission, row.owner_id, row.lastchangeAt])
  assert.equal(version, '"' + contentHash(editorRepresentation) + '"')
  for (const [key, value] of [['alias', 'new-alias'], ['title', 'Revised'], ['content', 'after'],
    ['owner_id', 'another-owner'], ['permission', 'private'], ['lastchangeAt', new Date('2026-12-02T10:00:00Z')]]) {
    assert.notEqual(editorNoteEtag({ ...row, [key]: value }), version)
  }
})
