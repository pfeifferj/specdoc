'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { Pool } = require('pg')
const intents = require('./publication-intent')
const { candidate, canonical, digest, publicationDocument, stripPublicationMetadata } = require('./publication-candidate')
const { parseTrait, traitDocument } = require('./trait')
const { supersedePendingPublication, pendingInitialIntents } = require('./publication-replacement')

const connectionString = process.env.AUDIT_TEST_DATABASE_URL
if (!connectionString) { console.error('Set AUDIT_TEST_DATABASE_URL to a disposable PostgreSQL database.'); process.exit(1) }

async function main () {
  const schema = 'publication_replacement_' + crypto.randomBytes(12).toString('hex')
  const admin = new Pool({ connectionString, max: 1 })
  let db
  try {
    await admin.query(`CREATE SCHEMA ${schema}`)
    db = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 5 })
    await db.query(`CREATE TABLE spec_board_state(note_id text PRIMARY KEY,namespace text,pr_number integer,
      pr_state text,spec_path text,published_hash text,published_commit text,implemented_at timestamptz,
      revision integer,revision_pr integer,publication_generation bigint NOT NULL DEFAULT 0)`)
    await db.query('CREATE TABLE spec_board_snapshots(id integer)')
    await intents.migrate(db)
    await db.query('ALTER TABLE spec_board_publication_intents ADD UNIQUE (note_id,candidate_hash,revision)')
    await intents.migrate(db)
    assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid='spec_board_publication_intents'::regclass AND contype='u'")).rows[0].n, 0,
      'migration removes the original constraint using its columns, including PostgreSQL-truncated names')
    await db.query("INSERT INTO spec_board_state(note_id,namespace) VALUES ('note','team/specs')")
    const tx = async fn => {
      const client = await db.connect()
      try { await client.query('BEGIN'); const value = await fn(client); await client.query('COMMIT'); return value } catch (error) {
        await client.query('ROLLBACK'); throw error
      } finally { client.release() }
    }
    const spec = text => ({ id: 'note', namespace: 'team/specs', title: 'Requirement', permission: 'editable',
      ownerSubject: '10', publicationBody: text, roles: { authors: ['10'], approvers: ['42'], 'approvals-required': 1 } })
    const create = text => tx(client => intents.createIntent(client, spec(text), candidate(spec(text), text), [], {}))
    const first = await create('A')
    const pending = await Promise.all([create('B'), create('B'), create('B')])
    assert.equal(new Set(pending.map(row => row.id)).size, 1, 'concurrent retries share one active intent')
    const next = pending[0]
    await db.query("UPDATE spec_board_publication_intents SET pr_number=1,path='specs/001.md',base_sha=$2,base_branch='main' WHERE id=$1", [first.id, 'a'.repeat(40)])
    first.pr_number = 1
    const setPrevious = () => db.query(`UPDATE spec_board_state SET namespace='team/specs',pr_number=1,pr_state='open',published_hash=$1,
      published_candidate_hash=$2,published_commit=NULL,publication_receipt=NULL,publication_generation=5 WHERE note_id='note'`, [first.document_hash, first.candidate_hash])
    const closed = { submission: first.id, namespace: first.namespace, number: 1, head: 'b'.repeat(40) }
    const replace = generation => tx(client => supersedePendingPublication(client, first, next, generation, closed))
    await setPrevious()
    assert.equal((await replace(4)).applied, false, 'an older worker cannot reset the current publication')
    assert.equal((await db.query("SELECT count(*)::int AS n FROM spec_board_governance_events WHERE action='publication-superseded'")).rows[0].n, 0)
    for (const change of ["pr_state='merged'", "published_commit='merged'", "publication_receipt='{}'::jsonb", "pr_number=2", "namespace='other/specs'"]) {
      await setPrevious()
      await db.query('UPDATE spec_board_state SET ' + change + " WHERE note_id='note'")
      await assert.rejects(replace(5), /verified unmerged/)
    }
    await db.query("UPDATE spec_board_state SET namespace='team/specs' WHERE note_id='note'")
    await setPrevious()
    const blocker = await db.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query("SELECT * FROM spec_board_state WHERE note_id='note' FOR UPDATE")
      const waiting = replace(5)
      await blocker.query("UPDATE spec_board_state SET publication_generation=6 WHERE note_id='note'")
      await blocker.query('COMMIT')
      assert.equal((await waiting).applied, false, 'a claim committed while replacement waits wins')
    } finally { await blocker.query('ROLLBACK'); blocker.release() }
    await setPrevious()
    const replaced = await replace(5)
    assert.equal(replaced.applied, true)
    assert.equal(replaced.state.pr_number, null)
    const event = (await db.query("SELECT evidence FROM spec_board_governance_events WHERE action='publication-superseded'")).rows[0].evidence
    assert.equal(event.submission, first.id)
    assert.equal(event.replacement, next.id)
    assert.equal((await db.query('SELECT document FROM spec_board_publication_intents WHERE id=$1', [first.id])).rows[0].document, first.document)
    assert.deepEqual(await pendingInitialIntents(db, 'note'), [], 'recovery after closing cannot restore the superseded PR')
    await db.query("UPDATE spec_board_publication_intents SET pr_number=2,path='specs/002.md',base_sha=$2,base_branch='main' WHERE id=$1", [next.id, 'a'.repeat(40)])
    assert.deepEqual((await pendingInitialIntents(db, 'note')).map(row => row.id), [next.id], 'a lost replacement response recovers only the new submission')
    const reverted = await create('A')
    assert.notEqual(reverted.id, first.id, 'reapproving a superseded candidate creates a fresh submission')
    assert.equal((await create('A')).id, reverted.id, 'retrying the fresh candidate resumes it')
    await assert.rejects(tx(client => intents.createIntent(client, { ...spec('A'), id: 'missing' }, candidate(spec('A'), 'A'), [], {})), /Publication state is required/)

    await db.query("INSERT INTO spec_board_state(note_id,namespace) VALUES ('pattern','team/specs')")
    const trait = parseTrait({ kind: 'trait', title: 'feature-flags', description: 'Flags use a common reader.', when: 'Reading a flag' })
    const pattern = { ...spec(traitDocument(trait)), id: 'pattern', title: trait.slug, trait }
    const reviewed = candidate(pattern, '')
    const submit = (source, path) => tx(client => intents.createIntent(client, source, reviewed, [], {}, 0, path))
    const path = 'traits/feature-flags.md'
    const proposal = await submit(pattern)
    assert.equal(stripPublicationMetadata(proposal.document), pattern.publicationBody)
    await assert.rejects(submit(pattern, 'traits/renamed.md'), /reviewed candidate/)
    await assert.rejects(submit({ ...pattern, publicationBody: pattern.publicationBody.replace('Reading', 'Writing') }, path), /reviewed candidate/)
    await db.query("UPDATE spec_board_publication_intents SET pr_number=3,path=$2,base_sha=$3,base_branch='main' WHERE id=$1",
      [proposal.id, path, 'a'.repeat(40)])
    const recovered = { number: 3, state: 'merged', namespace: pattern.namespace, path, base: 'main', commit: 'b'.repeat(40), body: proposal.document }
    const receipt = await intents.verifiedReceipt(db, recovered, pattern.namespace, pattern.id)
    assert.deepEqual(receipt.metadata.trait, { slug: trait.slug })
    assert.equal(receipt.metadata.topLevel, false)

    // The old candidate digest included the feedback bot in the complete roles document.
    const body = 'Reviewed revision.'
    const oldSpec = spec(body)
    Object.assign(oldSpec.roles, { 'specs-dir': 'specs', 'feedback-bot': 'previous-bot' })
    const policy = digest(canonical({ format: 1, roles: oldSpec.roles, authors: ['10'], approvers: ['42'] }))
    const value = { ...candidate(oldSpec, body).value, policy }
    const hash = digest(canonical(value))
    const approvals = [{ provider: 'github', subject: '42', label: 'reviewer', policy, candidate: hash }]
    oldSpec.candidate = { value, hash, policy, titleFromHeading: false }
    const id = crypto.randomUUID()
    const relations = { dependsOn: [], supersedes: null }
    const document = publicationDocument(body, { format: 1, namespace: oldSpec.namespace, noteId: oldSpec.id,
      submission: id, candidate: hash, bodyHash: digest(body), relations })
    const { rows: [frozen] } = await db.query(`INSERT INTO spec_board_publication_intents
      (id,note_id,namespace,candidate_hash,policy_hash,revision,candidate,approvals,relations,document,document_hash,spec,identities,path,branch)
      VALUES ($1,$2,$3,$4,$5,2,$6,$7,$8,$9,$10,$11,'{}','specs/001.md',$12) RETURNING *`,
    [id, oldSpec.id, oldSpec.namespace, hash, policy, value, JSON.stringify(approvals), relations, document,
      digest(document), oldSpec, `specdoc/${oldSpec.id}-${id}`])
    const retryRevision = (text, overrides = {}) => {
      const current = spec(text)
      Object.assign(current.roles, { 'specs-dir': 'specs', 'feedback-bot': 'renamed-bot' }, overrides)
      return tx(client => intents.createIntent(client, current, candidate(current, text), [], {}, 2, frozen.path))
    }
    assert.deepEqual(await retryRevision(body), frozen, 'a bot rename resumes the original revision and its frozen evidence')
    assert.notEqual((await retryRevision('Edited revision.')).id, id, 'changed source needs its own submission')
    assert.notEqual((await retryRevision(body, { approvers: ['43'] })).id, id, 'changing the roster needs its own submission')
    await intents.recordEvent(db, 'note', 'service', 'publication-superseded', { submission: id, replacement: next.id })
    const fresh = await retryRevision(body)
    assert.notEqual(fresh.id, id, 'a superseded legacy candidate cannot be resumed')
    const insertRow = row => db.query(`INSERT INTO spec_board_publication_intents
      SELECT (jsonb_populate_record(NULL::spec_board_publication_intents,$1)).*`, [row])
    await insertRow({ ...fresh, id: crypto.randomUUID(), redacted_at: new Date(), document: '',
      candidate: { redacted: true }, spec: { redacted: true } })
    assert.deepEqual(await retryRevision(body), fresh, 'redacted and superseded rows do not compete with the active submission')
    const corruptId = crypto.randomUUID()
    await insertRow({ ...fresh, id: corruptId, candidate: { ...fresh.candidate, body: 'Mismatched evidence.' } })
    await assert.rejects(retryRevision(body), /Stored publication candidate does not match its digest/)
    await db.query('DELETE FROM spec_board_publication_intents WHERE id=$1', [corruptId])
    await db.query("DELETE FROM spec_board_governance_events WHERE action='publication-superseded' AND evidence->>'submission'=$1", [id])
    await assert.rejects(retryRevision(body), /ambiguous active submissions/, 'matching active legacy and current intents require reconciliation')
    console.log('pending publication replacement database checks passed')
  } finally {
    if (db) await db.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.end()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
