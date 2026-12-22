'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { Readable } = require('node:stream')
const { Pool } = require('pg')
const { contentHash } = require('./editor-client')
const { editorNoteEtag } = require('./editor-note-etag')
const { canonical, digest } = require('./publication-candidate')

const connectionString = process.env.AUDIT_TEST_DATABASE_URL
if (!connectionString) throw new Error('Set AUDIT_TEST_DATABASE_URL to a PostgreSQL test database.')

async function main () {
  const schema = 'approval_resolution_' + crypto.randomBytes(12).toString('hex')
  const admin = new Pool({ connectionString, max: 1 })
  const savedFetch = global.fetch
  const roles = { authors: ['101'], approvers: [{ id: '201', login: 'reviewer' }], 'approvals-required': 1 }
  const approverId = crypto.randomUUID()
  const original = '---\ntags: [spec, in-review]\nnamespace: team/specs\n---\n# Example\n{>>@owner: Question<<}{>>@reviewer: Answer<<}\n{~~old~>new~~}'
  const resolved = original.replace('Answer<<}', 'Answer<<}{>>%%resolved%%<<}')
  const later = '\n{>>@owner: New question after approval<<}'
  const mutations = []
  const sources = new Map()
  let db, interfere
  try {
    await admin.query('CREATE SCHEMA ' + schema)
    db = new Pool({ connectionString, options: '-c search_path=' + schema })
    await db.query(`CREATE TABLE "Users" (id uuid PRIMARY KEY, profile text, profileid text, email text);
      CREATE TABLE "Notes" (id uuid PRIMARY KEY, shortid text UNIQUE, alias text, title text, content text,
        authorship text, permission text, "ownerId" uuid, "lastchangeuserId" uuid, "lastchangeAt" timestamptz DEFAULT now(), "updatedAt" timestamptz DEFAULT now());
      CREATE TABLE "SpecBoardMutations" ("operationId" uuid PRIMARY KEY, "noteId" uuid NOT NULL, result jsonb NOT NULL)`)
    const ownerId = crypto.randomUUID()
    for (const [id, subject, username] of [[ownerId, '101', 'owner'], [approverId, '201', 'reviewer']]) {
      await db.query('INSERT INTO "Users" VALUES ($1,$2,$3,$4)', [id,
        JSON.stringify({ provider: 'github', id: subject, username }), 'github:' + subject, username + '@example.test'])
    }
    const note = async id => (await db.query('SELECT *, "ownerId" AS owner_id FROM "Notes" WHERE shortid=$1', [id])).rows[0]
    const addComment = id => db.query('UPDATE "Notes" SET content=content || $1, "lastchangeAt"=now() WHERE shortid=$2', [later, id])
    Object.assign(process.env, { NAMESPACES: 'team/specs', DEFAULT_NAMESPACE: 'team/specs', EDITOR_SECRET: 'approval-fixture',
      HEDGEDOC_INTERNAL_URL: 'https://editor.example.test', GITHUB_TOKEN: 'approval-fixture', GITHUB_APP_ID: '', SMTP_HOST: '' })
    global.fetch = async (url, options) => {
      if (url === 'https://api.github.com/repos/team/specs/contents/.specs/roles.yml') {
        return Response.json({ content: Buffer.from(JSON.stringify(roles)).toString('base64') })
      }
      assert.equal(url, 'https://editor.example.test/internal/spec-board/v1/mutate')
      const mutation = JSON.parse(options.body)
      assert.equal(mutation.operation, 'resolve-approval-comments')
      assert.equal(mutation.actor.subject, '201')
      const target = sources.get(mutation.noteId).replace('Answer<<}', 'Answer<<}{>>%%resolved%%<<}')
      assert.equal(mutation.content, target)
      mutations.push(mutation)
      if (interfere === 'offline-before-save') return Response.json({ error: 'Editor unavailable' }, { status: 503 })
      if (interfere === 'edit-before-save') await addComment(mutation.noteId)
      const before = await note(mutation.noteId)
      if (contentHash(before.content) !== mutation.expectedHash || editorNoteEtag(before) !== mutation.expectedETag) {
        return Response.json({ error: 'Review source changed' }, { status: 412 })
      }
      const title = /^# (.+)$/m.exec(target)[1]
      await db.query('UPDATE "Notes" SET content=$1, title=$2, "lastchangeAt"=now() WHERE id=$3', [target, title, before.id])
      const afterHash = contentHash(target)
      const result = { version: 1, noteId: before.shortid, permission: before.permission, contentHash: afterHash, titleHash: contentHash(title), applied: true,
        audit: { operationId: mutation.operationId, actor: { ...mutation.actor, id: approverId }, reason: mutation.reason,
          beforeHash: mutation.expectedHash, afterHash, createdAt: new Date().toISOString(), etag: editorNoteEtag(await note(before.shortid)) } }
      if (interfere === 'older-editor') delete result.titleHash
      await db.query('INSERT INTO "SpecBoardMutations" VALUES ($1,$2,$3)', [mutation.operationId, before.id, result])
      if (interfere === 'lose-response') return Response.json({ error: 'Response unavailable' }, { status: 503 })
      return Response.json(result)
    }
    const file = path.join(__dirname, 'server.js')
    const fixture = new Module(file + '.approval-resolution-test', module)
    fixture.filename = file
    fixture.paths = Module._nodeModulePaths(__dirname)
    const realRequire = fixture.require.bind(fixture)
    fixture.require = name => name === 'pg' ? { Pool: class { constructor () { return db } } } : realRequire(name)
    fixture._compile(fs.readFileSync(file, 'utf8') + '\nObject.assign(module.exports, { ensureState, noteApprovalPost, recoverPendingApprovals });', file)
    const server = fixture.exports
    await server.ensureState()
    await db.query("INSERT INTO spec_board_bots(name,namespaces) VALUES ('old-bot','team/specs')")

    async function create (id, content = original) {
      sources.set(id, content)
      await db.query(`INSERT INTO "Notes"(id,shortid,content,permission,title,"ownerId")
        VALUES ($1,$2,$3,'editable',$4,$5)`, [crypto.randomUUID(), id, content, /^# (.+)$/m.exec(content)[1], ownerId])
      await server.upsertState({ id, namespace: 'team/specs', status: 'in-review' }, db)
      const token = server.signToken({ version: 1, purpose: 'spec-approval', provider: 'github', subject: '201', username: 'reviewer',
        noteId: id, action: 'approve', contentHash: contentHash(content), exp: Date.now() + 60000 }, process.env.EDITOR_SECRET)
      return async () => {
        const req = Readable.from([JSON.stringify({ action: 'approve', token })])
        const res = { writeHead (code) { this.code = code; return this }, end (body) { this.body = JSON.parse(body) } }
        await server.noteApprovalPost(req, res, { id, namespace: 'team/specs' })
        return res
      }
    }
    const approvals = async id => (await db.query("SELECT * FROM spec_board_snapshots WHERE note_id=$1 AND kind='approval'", [id])).rows
    const approve = await create('approval-one')
    await db.query(`WITH discussion AS (
      INSERT INTO spec_board_review_threads(note_id,starter_subject,starter_login)
      VALUES ('approval-one','101','owner') RETURNING id, note_id
    ) INSERT INTO spec_board_review_thread_notes(thread_id,note_id,namespace)
      SELECT id,note_id,'team/specs' FROM discussion`)
    const first = await approve()
    function checkApproval (response) {
      assert.equal(response.code, 200, JSON.stringify(response.body))
      assert.equal(response.body.approvedContentHash, contentHash(resolved))
      assert.equal(response.body.rolesUnknown, false)
      assert.deepEqual(response.body.approverSubjects, ['201'])
      assert.deepEqual(response.body.approvedSubjects, ['201'])
      assert.equal(response.body.approvals, 1)
      assert.equal(response.body.required, 1)
    }
    checkApproval(first)
    assert.equal(first.body.openDiscussions, 1, 'approval leaves a general discussion open')
    assert.equal((await note('approval-one')).content, resolved)
    const current = { writeHead (code) { this.code = code }, end (text) { this.text = text } }
    await server.revisionGet(current, { id: 'approval-one', content: original }, 'current')
    assert.equal(current.code, 200)
    assert.equal(current.text, resolved, 'current reads the saved source before the next poll')
    checkApproval(await approve())
    assert.equal((await approvals('approval-one')).length, 1)
    const noOpenComments = await create('already-closed', resolved)
    checkApproval(await noOpenComments())
    assert.equal(mutations.length, 1, 'replay and already resolved comments require no further edit')

    // An existing vote predates automatic closure. Exercise the same record the
    // editor reads after each save, with the note in the Approved lane.
    const legacyId = 'previously-approved'
    await create(legacyId)
    const legacy = await server.reviewCurrentSource(legacyId, db)
    await server.reviewRecord(legacy, { openDiscussions: 0 }, db)
    const candidate = legacy.spec.candidate
    await server.takeSnapshot(legacyId, 'approval', 'reviewer', legacy.body, server.publishedHash(legacy.body), db, {
      receipt: { provider: 'github', subject: '201', candidate_hash: candidate.hash, policy_hash: candidate.policy }
    })
    await server.ensureState()
    const beforeClose = (await approvals(legacyId))[0]
    assert.equal(beforeClose.open_comment_ends.length, 1)
    await server.upsertState({ id: legacyId, status: 'approved', prNumber: 21, prState: 'merged' }, db)
    const approvedSource = resolved.replace('in-review', 'approved')
    async function savedRecord (content) {
      await db.query('UPDATE "Notes" SET content=$1 WHERE shortid=$2', [content, legacyId])
      const source = await server.reviewCurrentSource(legacyId, db)
      return server.reviewRecord(source, { openDiscussions: 0 }, db)
    }
    const closed = await savedRecord(approvedSource)
    assert.equal(closed.status, 'approved')
    assert.equal(closed.prState, 'merged')
    assert.equal(closed.approvals, 1)
    assert.deepEqual(closed.approvedSubjects, ['201'])
    assert.deepEqual(closed.stale, [])
    for (const change of [approvedSource + later + '{>>%%resolved%%<<}', approvedSource.replace('Example', 'Changed')]) {
      const changed = await savedRecord(change)
      assert.equal(changed.approvals, 0)
      assert.deepEqual(changed.stale, ['reviewer'])
    }
    assert.deepEqual((await approvals(legacyId))[0], beforeClose, 'resolving or editing never rewrites the vote')

    interfere = 'edit-before-save'
    const stale = await create('approval-two')
    const conflict = await stale()
    assert.ok([409, 412].includes(conflict.code), JSON.stringify(conflict.body))
    assert.equal((await note('approval-two')).content, original + later)
    assert.equal((await approvals('approval-two')).length, 0)

    interfere = 'lose-response'
    const recover = await create('approval-three')
    assert.equal((await recover()).code, 503)
    assert.equal((await approvals('approval-three')).length, 0)
    await db.query(`UPDATE spec_board_pending_approvals SET operation=operation-'candidateMetadata' WHERE note_id='approval-three'`)
    await db.query(`UPDATE "SpecBoardMutations" SET result=result-'titleHash' WHERE "noteId"=(SELECT id FROM "Notes" WHERE shortid='approval-three')`)
    await addComment('approval-three')
    interfere = null
    await server.recoverPendingApprovals()
    assert.equal((await note('approval-three')).content, resolved + later)
    assert.equal((await approvals('approval-three')).length, 1)
    const recovered = await recover()
    assert.equal(recovered.code, 200, JSON.stringify(recovered.body))
    assert.equal(recovered.body.approvedContentHash, contentHash(resolved))
    assert.equal(recovered.body.approvals, 0, 'the recovered approval covers the resolved version before the later comment')
    assert.equal(mutations.length, 3, 'recovery reads the committed editor receipt')

    const heading = original.replace('# Example\n', '# Example ')
    const approveHeading = await create('heading', heading)
    const live = await approveHeading()
    assert.equal(live.code, 200, JSON.stringify(live.body))
    assert.equal(live.body.approvals, 1, 'closing a heading thread credits the confirmed editor title')

    interfere = 'older-editor'
    const olderEditor = await create('older-editor-heading', heading)
    assert.equal((await olderEditor()).body.approvals, 1, 'the exact saved row also binds an older editor response')

    interfere = 'lose-response'
    const recoverHeading = await create('heading-recovery', heading)
    assert.equal((await recoverHeading()).code, 503)
    const confirmed = await note('heading-recovery')
    await db.query('UPDATE "Notes" SET title=$1,content=$2,"lastchangeAt"=now() WHERE id=$3',
      ['Later title', confirmed.content.replace(/^# .+$/m, '# Later title'), confirmed.id])
    interfere = null
    await server.recoverPendingApprovals()
    assert.equal((await recoverHeading()).body.approvals, 0, 'a later heading is outside the saved approval')
    await db.query('UPDATE "Notes" SET title=$1,content=$2,"lastchangeAt"=now() WHERE id=$3',
      [confirmed.title, confirmed.content, confirmed.id])
    assert.equal((await recoverHeading()).body.approvals, 1, 'recovery credited exactly the saved heading and body')

    interfere = 'lose-response'
    const unconfirmed = await create('unconfirmed-title', heading)
    assert.equal((await unconfirmed()).code, 503)
    await db.query(`UPDATE "SpecBoardMutations" SET result=result-'titleHash' WHERE "noteId"=(SELECT id FROM "Notes" WHERE shortid='unconfirmed-title')`)
    await addComment('unconfirmed-title')
    interfere = null
    await server.recoverPendingApprovals()
    assert.equal((await unconfirmed()).code, 409)
    assert.equal((await approvals('unconfirmed-title')).length, 0, 'a later row cannot supply the missing title attestation')

    // Recreate the full-roles hashes that a previous board wrote before a restart.
    async function queueLegacyApproval (id, editorState) {
      roles['feedback-bot'] = 'old-bot'
      interfere = editorState
      const replay = await create(id)
      assert.equal((await replay()).code, 503)
      const policy = await server.reviewPolicy({ namespace: 'team/specs' }, true)
      const oldHash = digest(canonical({ format: 1, roles: policy.roles,
        approvers: policy.approvers.map(p => p.subject).sort(), authors: policy.authors.map(p => p.subject).sort() }))
      const { rows: [{ operation }] } = await db.query('SELECT operation FROM spec_board_pending_approvals WHERE note_id=$1', [id])
      operation.candidateMetadata.policy = oldHash
      const frozenHash = content => digest(canonical({ ...operation.candidateMetadata, body: server.stripFrontmatter(content) }))
      operation.beforeCandidate = frozenHash(original)
      operation.receipt.policy_hash = oldHash
      operation.receipt.candidate_hash = frozenHash(operation.mutation.content)
      await db.query('UPDATE spec_board_pending_approvals SET operation=$1 WHERE note_id=$2', [operation, id])
      interfere = null
      return { replay, receipt: operation.receipt }
    }
    const pending = await queueLegacyApproval('pending-bot-change', 'offline-before-save')
    roles['feedback-bot'] = 'new-bot'
    const attempts = mutations.length
    await server.recoverPendingApprovals()
    const accepted = await pending.replay()
    assert.equal(accepted.code, 200, JSON.stringify(accepted.body))
    assert.equal(accepted.body.approvals, 1)
    const [frozen] = await approvals('pending-bot-change')
    assert.equal(frozen.policy_hash, pending.receipt.policy_hash)
    assert.equal(frozen.candidate_hash, pending.receipt.candidate_hash)
    assert.equal(mutations.length, attempts + 1, 'replay uses the recovered approval')

    const unapplied = await queueLegacyApproval('pending-roster-change', 'offline-before-save')
    const applied = await queueLegacyApproval('saved-roster-change', 'lose-response')
    roles.approvers.push({ id: '202', login: 'second-reviewer' })
    roles['approvals-required'] = 2
    const beforeRecovery = mutations.length
    await server.recoverPendingApprovals()
    assert.equal((await unapplied.replay()).code, 409)
    assert.equal((await note('pending-roster-change')).content, original)
    assert.equal((await approvals('pending-roster-change')).length, 0)
    const staleVote = await applied.replay()
    assert.equal(staleVote.code, 200, JSON.stringify(staleVote.body))
    assert.equal(staleVote.body.approvals, 0)
    assert.deepEqual(staleVote.body.stale, ['reviewer'])
    const [priorVote] = await approvals('saved-roster-change')
    assert.equal(priorVote.policy_hash, applied.receipt.policy_hash)
    assert.equal(priorVote.candidate_hash, applied.receipt.candidate_hash)
    assert.equal(mutations.length, beforeRecovery, 'a changed roster cannot authorize another edit')
    console.log('Approval resolution, replay, conflict and recovery checks passed.')
  } finally {
    global.fetch = savedFetch
    if (db) await db.end()
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE') } finally { await admin.end() }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
