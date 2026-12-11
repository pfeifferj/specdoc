'use strict'

const assert = require('node:assert/strict')
const { randomBytes, randomUUID } = require('node:crypto')
const DiffMatchPatch = require('diff-match-patch')
const { Pool } = require('pg')
const board = require('./server')
const { canonical, digest } = require('./publication-candidate')
const { headingTitle, openCommentEnds } = require('./approval-candidate')
const { backfillApprovalCandidates } = require('./approval-candidate-backfill')

const connectionString = process.env.AUDIT_TEST_DATABASE_URL
if (!connectionString) throw new Error('Set AUDIT_TEST_DATABASE_URL to a PostgreSQL test database.')

async function main () {
  const schema = 'approval_backfill_' + randomBytes(12).toString('hex')
  const admin = new Pool({ connectionString, max: 1 })
  let db
  try {
    await admin.query('CREATE SCHEMA ' + schema)
    db = new Pool({ connectionString, options: '-c search_path=' + schema })
    await db.query(`CREATE TABLE "Notes" (id uuid PRIMARY KEY,shortid text UNIQUE,title text,permission text,
      content text,"ownerId" uuid,"deletedAt" timestamptz);
      CREATE TABLE "Users" (id uuid PRIMARY KEY,profile text,profileid text);
      CREATE TABLE "Revisions" (id uuid PRIMARY KEY,"noteId" uuid,"createdAt" timestamptz,content text,"lastContent" text,patch text,length int);
      CREATE TABLE spec_board_state (note_id text,pr_number int,namespace text,category text);
      CREATE TABLE spec_board_moderation_notes (note_id text,state text);
      CREATE TABLE spec_board_snapshots (note_id text,hash text,kind text,candidate_hash text,policy_hash text,
        provider text,subject text,open_comment_ends integer[]);
      CREATE TABLE spec_board_snapshot_bodies (hash text PRIMARY KEY,redacted_at timestamptz);
      CREATE TABLE spec_board_publication_intents (note_id text,candidate_hash text,candidate jsonb,created_at timestamptz DEFAULT now(),redacted_at timestamptz)`)
    const owner = randomUUID()
    await db.query('INSERT INTO "Users" VALUES ($1,$2,$3)', [owner, '{"id":"11","provider":"github"}', 'github:11'])
    const roles = { authors: ['11'], approvers: ['42'], areas: ['design'] }
    const header = '---\ntags: [spec, design]\nnamespace: team/specs\n---\n'
    const body = '# **Requirement** 😀{>>first<<}\n\nAnother {>>second<<}{>>%%resolved%%<<}\n'
    const approved = header + body
    const resolved = approved.replace('{>>first<<}', '{>>first<<}{>>%%resolved%%<<}')
    const dmp = new DiffMatchPatch()
    const patch = (from, to) => dmp.patch_toText(dmp.patch_make(from, to))
    const baseline = openCommentEnds(body)
    assert.equal(baseline.length, 1)
    assert.equal(headingTitle(body), 'Requirement 😀{>>first<<}')
    assert.equal(headingTitle(board.stripFrontmatter(resolved)), 'Requirement 😀{>>first<<}{>>%%resolved%%<<}')

    async function fixture (id, current = approved, permission = 'editable') {
      const noteId = randomUUID()
      await db.query('INSERT INTO "Notes" (id,shortid,title,permission,content,"ownerId") VALUES ($1,$2,$3,$4,$5,$6)',
        [noteId, id, headingTitle(board.stripFrontmatter(current)), permission, current, owner])
      const [spec] = board.specsFromRows([{ shortid: id, title: headingTitle(body), permission: 'editable', content: approved,
        owner_profile: '{"id":"11","provider":"github"}', owner_profileid: 'github:11' }])
      const { candidate } = board.applyRoles(spec, roles)
      const hash = digest('snapshot-' + id)
      await db.query('INSERT INTO spec_board_snapshot_bodies(hash) VALUES ($1)', [hash])
      await db.query(`INSERT INTO spec_board_snapshots(note_id,hash,kind,candidate_hash,policy_hash,provider,subject)
        VALUES ($1,$2,'approval',$3,$4,'github','42')`, [id, hash, candidate.hash, candidate.policy])
      return { noteId, candidate, hash }
    }

    await fixture('current')
    const historical = await fixture('historical', resolved)
    const first = header + '# Earlier'
    // The approved intermediate revision exists only as a forward patch.
    await db.query(`INSERT INTO "Revisions" VALUES
      ($1,$4,'2025-01-01','null',$5,null,$8),
      ($2,$4,'2025-01-02','null',null,$6,$9),
      ($3,$4,'2025-01-03',$7,null,$10,$11)`,
    [randomUUID(), randomUUID(), randomUUID(), historical.noteId, first, patch(first, approved),
      resolved, first.length, approved.length, patch(approved, resolved), resolved.length])
    const intent = await fixture('intent', header + '# Changed')
    await db.query('INSERT INTO spec_board_publication_intents (note_id,candidate_hash,candidate) VALUES ($1,$2,$3)',
      ['intent', intent.candidate.hash, canonical(intent.candidate.value)])
    const forged = await fixture('mismatch', resolved)
    await db.query('INSERT INTO spec_board_publication_intents (note_id,candidate_hash,candidate) VALUES ($1,$2,$3)',
      ['mismatch', forged.candidate.hash, canonical({ ...forged.candidate.value, body: body + 'extra' })])
    const redacted = await fixture('redacted')
    await db.query('UPDATE spec_board_snapshot_bodies SET redacted_at=now() WHERE hash=$1', [redacted.hash])
    await fixture('restricted', approved, 'private')
    await fixture('hidden')
    await db.query("INSERT INTO spec_board_moderation_notes VALUES ('hidden','hidden')")
    await fixture('policy')
    await db.query("UPDATE spec_board_snapshots SET policy_hash=$1 WHERE note_id='policy'", [digest('other policy')])
    await fixture('unsigned')
    await db.query("UPDATE spec_board_snapshots SET candidate_hash=null WHERE note_id='unsigned'")

    assert.equal(await backfillApprovalCandidates(db, board), 3)
    assert.equal(await backfillApprovalCandidates(db, board), 0)
    const { rows } = await db.query('SELECT note_id,open_comment_ends FROM spec_board_snapshots')
    for (const row of rows) {
      assert.deepEqual(row.open_comment_ends, ['current', 'historical', 'intent'].includes(row.note_id) ? baseline : null, row.note_id)
    }
    await fixture('schema-version')
    await db.query('CREATE TABLE spec_board_schema (singleton boolean PRIMARY KEY,version int); INSERT INTO spec_board_schema VALUES (true,14)')
    assert.equal(await backfillApprovalCandidates(db, board), 0)
    assert.equal((await db.query("SELECT open_comment_ends FROM spec_board_snapshots WHERE note_id='schema-version'")).rows[0].open_comment_ends, null)
    await db.query('UPDATE spec_board_schema SET version=13')
    assert.equal(await backfillApprovalCandidates(db, board), 1)
    console.log('historical approval backfill passed')
  } finally {
    if (db) await db.end()
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
    await admin.end()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
