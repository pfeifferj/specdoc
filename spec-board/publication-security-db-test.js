const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { Pool } = require('pg')
const intents = require('./publication-intent')
const { canonical, digest } = require('./publication-candidate')
const { openCommentEnds } = require('./approval-candidate')
const { installEditorFunctions } = require('./database-admin')
const { migrateModeration, moderate } = require('./moderation')
const { createReviewStore } = require('./review-store')

const connectionString = process.env.AUDIT_TEST_DATABASE_URL
if (!connectionString) { console.error('Set AUDIT_TEST_DATABASE_URL to a disposable PostgreSQL database.'); process.exit(1) }

async function main () {
  const schema = 'publication_security_' + crypto.randomBytes(12).toString('hex')
  const admin = new Pool({ connectionString, max: 1 })
  const oldFetch = global.fetch
  let db, server
  const roles = { approvers: [{ id: '42', login: 'reviewer' }], authors: ['10'], 'approvals-required': 1, 'feedback-bot': 'review-bot',
    'auto-merge': { method: 'merge', checks: [{ name: 'validate', 'app-id': 15368 }] } }
  const text = '---\ntags: [spec, approved]\nnamespace: team/specs\nsupersedes: 7\n---\nReviewed requirement.\n'
  const note = { id: crypto.randomUUID(), shortid: 'note', title: 'Requirement', content: text, permission: 'editable',
    owner_id: crypto.randomUUID(), owner_profileid: 'github:10', owner_profile: JSON.stringify({ provider: 'github', id: '10', username: 'writer' }) }
  try {
    await admin.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(connectionString)
    Object.assign(process.env, { PGHOST: url.hostname, PGPORT: url.port, PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1), PGOPTIONS: `-c search_path=${schema}`,
      GITHUB_TOKEN: 'publication-fixture-token', NAMESPACES: 'team/specs,other/specs', BOARD_ADMIN_IDS: '99', HEDGEDOC_BASE_URL: 'https://editor.test' })
    delete process.env.GITHUB_APP_ID
    delete process.env.GITHUB_APP_PRIVATE_KEY
    db = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 })
    await db.query('CREATE TABLE "Users" (id uuid PRIMARY KEY, profile text, profileid text, email text)')
    await db.query('CREATE TABLE "Notes" (id uuid PRIMARY KEY, shortid text UNIQUE, title text, content text, permission text, alias text, authorship text, "lastchangeAt" timestamptz, "updatedAt" timestamptz, "lastchangeuserId" uuid, "ownerId" uuid)')
    await db.query(`CREATE TABLE spec_board_state(note_id text PRIMARY KEY, namespace text, pr_number integer, pr_state text,
      category text,spec_path text,published_hash text,published_commit text,revision integer,revision_pr integer,
      status text,comment_count integer,approvals integer,locked_at timestamptz,prelock_permission text,
      permission_intent text,permission_lock_id uuid,discussion_hashes jsonb,
      publication_generation bigint NOT NULL DEFAULT 0,superseded_at timestamptz,implemented_at timestamptz)`)
    await db.query('CREATE TABLE spec_board_bots(name text PRIMARY KEY, namespaces text NOT NULL)')
    await db.query("INSERT INTO spec_board_bots VALUES ('review-bot','other/specs, team/specs')")
    await db.query('CREATE TABLE spec_board_snapshot_bodies(hash text PRIMARY KEY,body text NOT NULL)')
    await db.query(`CREATE TABLE spec_board_snapshots(id serial PRIMARY KEY,note_id text NOT NULL,kind text NOT NULL,label text NOT NULL,
      hash text NOT NULL REFERENCES spec_board_snapshot_bodies(hash),notified_hash text,taken_at timestamptz DEFAULT now())`)
    await db.query("CREATE UNIQUE INDEX spec_board_snapshots_one ON spec_board_snapshots(note_id,kind,lower(label)) WHERE kind <> 'status'")
    await intents.migrate(db)
    await migrateModeration(db)
    const reviewStore = createReviewStore(db)
    await reviewStore.migrate()
    await installEditorFunctions(db)
    await db.query('INSERT INTO "Users" VALUES ($1,$2,$3,$4)', [note.owner_id, note.owner_profile, note.owner_profileid, 'writer@example.test'])
    await db.query('INSERT INTO "Notes"(id,shortid,title,content,permission,"ownerId") VALUES ($1,$2,$3,$4,$5,$6)', [note.id, note.shortid, note.title, note.content, note.permission, note.owner_id])
    await db.query("INSERT INTO spec_board_state(note_id,namespace) VALUES ('note','team/specs')")
    global.fetch = async url => {
      assert.equal(String(url), 'https://api.github.com/repos/team/specs/contents/.specs/roles.yml')
      return new Response(JSON.stringify({ content: Buffer.from(JSON.stringify(roles)).toString('base64') }), { status: 200 })
    }
    const file = path.join(__dirname, 'server.js')
    const mod = new Module(file + '.publication-security-test', module)
    mod.filename = file
    mod.paths = Module._nodeModulePaths(__dirname)
    mod._compile(fs.readFileSync(file, 'utf8') + '\ncommitIdentities=async()=>({author:null,reviewers:[]}); enqueueEmails=async()=>{}; module.exports.fixture={pool,matchesPublishedCandidate,authorizePublication,replaceReviewedPublication,recordPublication,recordOpenedRevision,authorizePublicationMerge,publicationMergeArtifacts,authorizeCheckpoint,authorizeMap,prepareApproval,reviewCurrentSource,reviewRecord,feedbackRoles,rolesCache,readBoard:async()=>{await refreshSnapshot();return snapshot.specs}};\n', file)
    server = mod.exports
    const spec = () => server.applyRoles(server.specsFromRows([note])[0], { ...roles, 'specs-dir': 'specs' })
    const approve = async s => {
      const receipt = { provider: 'github', subject: '42', candidate_hash: s.candidate.hash, policy_hash: s.candidate.policy,
        open_comment_ends: openCommentEnds(s.candidate.value.body) }
      await server.withTx(client => server.takeSnapshot(s.id, 'approval', 'reviewer', server.publishedBody(s), digest(server.publishedBody(s)), client, { receipt }), db)
      s.approvalReceipts = (await server.loadNoteSnapshots(s.id, db)).filter(r => r.kind === 'approval')
      server.countApprovals(s)
      return s
    }
    const readState = async () => (await db.query("SELECT * FROM spec_board_state WHERE note_id='note'")).rows[0]
    const authorize = async s => server.fixture.authorizePublication(s, await readState())
    const openDiscussion = async () => (await db.query(`WITH thread AS (
      INSERT INTO spec_board_review_threads(note_id,starter_subject,starter_login)
      VALUES ('note','42','reviewer') RETURNING id)
      INSERT INTO spec_board_review_thread_notes(thread_id,note_id,namespace)
      SELECT id,'note','team/specs' FROM thread RETURNING thread_id`)).rows[0].thread_id
    // Record a vote through the approval handler's transaction, then advance the note to Approved.
    const reviewText = text.replace('spec, approved', 'spec, in-review')
    await db.query('UPDATE "Notes" SET content=$1 WHERE shortid=$2', [reviewText, note.shortid])
    const reviewer = { subject: '42', login: 'reviewer' }
    const event = { action: 'approve', actor: reviewer, noteId: note.shortid, requestId: crypto.randomUUID() }
    const currentRoles = () => server.fixture.feedbackRoles('team/specs', true)
    const reviewedRoles = await currentRoles()
    const decision = await server.withTx(client => server.fixture.prepareApproval(client, event, 'team/specs',
      { contentHash: digest(reviewText) }, reviewedRoles), db)
    assert.equal(decision.saved.changed, true)
    await db.query('UPDATE "Notes" SET content=$1 WHERE shortid=$2', [text, note.shortid])
    const original = spec()
    server.fixture.rolesCache.clear()
    const [startupNote] = await server.fixture.readBoard()
    const [startupVote] = startupNote.approvalReceipts
    assert.equal(startupNote.rolesUnknown, true)
    assert.equal(startupNote.approvals, 0)
    assert.ok(Number.isSafeInteger(startupVote.id), 'startup retains receipt IDs from PostgreSQL')
    await currentRoles()
    const [warmNote] = await server.fixture.readBoard()
    const counted = server.countApprovals(warmNote)
    assert.equal(warmNote.approvals, 1)
    assert.equal(counted[0].id, startupVote.id)
    assert.equal(server.approvalCountEvent(warmNote, 0, counted, startupNote).kind, 'activity', 'a cold startup cannot account for the previous vote total')
    const reviewRecord = async id => server.fixture.reviewRecord(await server.fixture.reviewCurrentSource(id, db), { openDiscussions: 0 }, db)
    roles['feedback-bot'] = 'replacement-bot'
    await currentRoles()
    assert.deepEqual((await reviewRecord(note.shortid)).approvedSubjects, ['42'])
    await openDiscussion()
    await assert.rejects(authorize(original), /quorum/, 'a current unresolved discussion blocks a correctly approved candidate')
    assert.equal((await db.query('SELECT count(*)::integer AS count FROM spec_board_publication_intents')).rows[0].count, 0)
    await db.query("UPDATE spec_board_review_threads SET resolved=true WHERE note_id='note'")
    const claim = await authorize(original)
    assert.equal(claim.intent.candidate_hash, original.candidate.hash)
    assert.ok(claim.intent.document.endsWith('Reviewed requirement.\n'))
    const retry = await authorize(original)
    assert.equal(retry.intent.id, claim.intent.id, 'same candidate resumes its durable submission')
    assert.notEqual(retry.generation, claim.generation)
    await assert.rejects(db.query("UPDATE spec_board_publication_intents SET document='tampered' WHERE id=$1", [claim.intent.id]), /immutable/)

    note.content = text + '{>>@reviewer: I checked the wording.<<}'
    await db.query('UPDATE "Notes" SET content=$1', [note.content])
    const discussed = await approve(spec())
    await assert.rejects(authorize(discussed), /quorum/)
    note.content += '{>>%%resolved%%<<}'
    await db.query('UPDATE "Notes" SET content=$1', [note.content])
    const closed = spec()
    closed.approvalReceipts = await server.loadNoteSnapshots(closed.id, db)
    server.countApprovals(closed)
    assert.deepEqual(server.noteRecord(closed.id, [closed], new Map()).approvedSubjects, ['42'])
    const afterClosure = await authorize(closed)
    assert.equal(afterClosure.intent.approvals[0].candidate, discussed.candidate.hash)
    assert.equal(afterClosure.intent.candidate_hash, closed.candidate.hash)
    assert.notEqual(closed.candidate.hash, discussed.candidate.hash)
    const legacyIntent = await server.withTx(client => intents.createIntent(client,
      { ...discussed, publicationBody: server.publishedBody(discussed) }, discussed.candidate, [], {}), db)
    await db.query('UPDATE spec_board_publication_intents SET pr_number=77 WHERE id=$1', [legacyIntent.id])
    const published = { pr_number: 77, published_candidate_hash: discussed.candidate.hash }
    assert.equal(await server.fixture.matchesPublishedCandidate(closed, published, db), true)
    assert.equal(await server.fixture.matchesPublishedCandidate(closed, { ...published, pr_number: 78 }, db), false)
    assert.equal(await server.fixture.matchesPublishedCandidate(closed, { pr_number: 77 }, db), false)
    note.content = text
    await db.query('UPDATE "Notes" SET content=$1', [text])
    await approve(original)

    await db.query('UPDATE "Notes" SET content=$1', [text + 'Owner edit after authorization.'])
    assert.equal((await db.query('SELECT document FROM spec_board_publication_intents WHERE id=$1', [claim.intent.id])).rows[0].document, claim.intent.document)
    await assert.rejects(authorize(original), /changed before publication/)
    await db.query('UPDATE "Notes" SET content=$1', [text])
    await db.query("DELETE FROM spec_board_snapshots WHERE kind='approval'")
    await assert.rejects(authorize(original), /quorum/)
    await approve(original)

    for (const permission of ['private', 'protected', 'limited']) {
      await db.query('UPDATE "Notes" SET permission=$1', [permission])
      await assert.rejects(authorize(original), /quorum/)
    }
    await db.query("UPDATE \"Notes\" SET permission='editable'")
    roles.approvers = [{ id: '43', login: 'reviewer' }]
    await assert.rejects(authorize(original), /quorum/)
    roles.approvers = [{ id: '42', login: 'reviewer' }]

    const blocker = await db.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query("SELECT * FROM \"Notes\" WHERE shortid='note' FOR UPDATE")
      await blocker.query("DELETE FROM spec_board_snapshots WHERE kind='approval'")
      const pending = authorize(original).then(value => ({ value }), error => ({ error }))
      await new Promise(resolve => setTimeout(resolve, 40))
      await blocker.query('COMMIT')
      assert.match((await pending).error.message, /quorum/, 'a retraction committed while claim waits is observed')
    } finally { await blocker.query('ROLLBACK'); blocker.release() }
    await approve(original)

    await moderate(db, { provider: 'github', subject: '99' }, 'hide', 'note', 'Reported sensitive material')
    await assert.rejects(authorize(original), { status: 403 })
    await moderate(db, { provider: 'github', subject: '99' }, 'restore', 'note', 'Reviewed and allowed')
    await moderate(db, { provider: 'github', subject: '99' }, 'suspend', '10', 'Automated posting abuse')
    await assert.rejects(authorize(original), { status: 403 })
    await moderate(db, { provider: 'github', subject: '99' }, 'unsuspend', '10', 'Account recovered safely')
    await moderate(db, { provider: 'github', subject: '99' }, 'suspend', '42', 'Approval abuse under investigation')
    await assert.rejects(authorize(original), /quorum/, 'suspended approvers cannot authorize another publication')
    await moderate(db, { provider: 'github', subject: '99' }, 'unsuspend', '42', 'Approval investigation complete')

    await db.query("UPDATE spec_board_publication_intents SET path='specs/008-requirement.md',base_sha=$2,base_branch='main',pr_number=8 WHERE id=$1", [claim.intent.id, 'a'.repeat(40)])
    await db.query("UPDATE spec_board_state SET pr_number=8,pr_state='open' WHERE note_id='note'")
    const submitted = (await db.query('SELECT * FROM spec_board_publication_intents WHERE id=$1', [claim.intent.id])).rows[0]
    const mergeAuthorization = evidence => server.fixture.authorizePublicationMerge(submitted, evidence, reviewStore)
    delete roles['feedback-bot']
    assert.equal((await mergeAuthorization()).authorized, true, 'removing the replacement bot preserves an open submission')
    await intents.recordEvent(db, 'note', 'service', 'publication-superseded', { submission: submitted.id, replacement: crypto.randomUUID() })
    await assert.rejects(mergeAuthorization(), /submission was superseded/)
    await db.query("DELETE FROM spec_board_governance_events WHERE action='publication-superseded' AND evidence->>'submission'=$1", [submitted.id])
    await openDiscussion()
    await assert.rejects(mergeAuthorization(), /resolved discussion/, 'new discussion blocks the existing publication PR')
    await db.query("UPDATE spec_board_review_threads SET resolved=true WHERE note_id='note'")
    await db.query('UPDATE "Notes" SET content=$1', [text + 'Unapproved change.'])
    await assert.rejects(mergeAuthorization(), /Current candidate/)
    await db.query('UPDATE "Notes" SET content=$1', [text])
    roles['auto-merge'].checks[0].name = 'different-check'
    await assert.rejects(mergeAuthorization(), /Current candidate/, 'changing merge checks invalidates existing approval')
    roles['auto-merge'].checks[0].name = 'validate'
    await db.query("DELETE FROM spec_board_snapshots WHERE kind='approval'")
    await assert.rejects(mergeAuthorization(), /approval quorum/)
    await approve(original)
    await moderate(db, { provider: 'github', subject: '99' }, 'suspend', '42', 'Approval abuse under investigation')
    await assert.rejects(mergeAuthorization(), /approval quorum/)
    await moderate(db, { provider: 'github', subject: '99' }, 'unsuspend', '42', 'Approval investigation complete')
    await db.query("UPDATE spec_board_state SET pr_number=9 WHERE note_id='note'")
    await assert.rejects(mergeAuthorization(), /identity changed/)
    await db.query("UPDATE spec_board_state SET pr_number=8 WHERE note_id='note'")
    const mergeEvidence = { operation: 'merge', head: 'b'.repeat(40), checks: [{ id: 5, name: 'validate', appId: 15368, head: 'b'.repeat(40) }] }
    assert.equal((await mergeAuthorization(mergeEvidence)).candidate.hash, submitted.candidate_hash)
    const savedMerge = (await db.query("SELECT evidence FROM spec_board_governance_events WHERE action='publication-merge-authorized'")).rows[0].evidence
    assert.equal(savedMerge.submission, submitted.id)
    assert.equal(savedMerge.head, mergeEvidence.head)
    assert.deepEqual(savedMerge.checks, mergeEvidence.checks)
    assert.deepEqual(savedMerge.approvals, [{ subject: '42', provider: 'github', label: 'reviewer',
      candidate: submitted.candidate_hash, policy: submitted.policy_hash }])
    const mapReceipt = { namespace: submitted.namespace, submission: submitted.id, branch: submitted.branch,
      path: 'specs/README.md', documentHash: digest('Old map') }
    await intents.recordEvent(db, 'map:team/specs', 'service', 'map-authorized', mapReceipt)
    const latestMap = { ...mapReceipt, documentHash: digest('Current map') }
    await intents.recordEvent(db, 'map:team/specs', 'service', 'map-authorized', latestMap)
    assert.deepEqual(await server.fixture.publicationMergeArtifacts(submitted), [{ ...latestMap, previousHashes: [digest('Old map')] }])
    await db.query("DELETE FROM spec_board_governance_events WHERE action='map-authorized'")
    await assert.rejects(server.fixture.authorizePublication(original, await readState(), null, submitted), /changed candidate/)
    note.content = text + 'Revised while the initial PR is pending.\n'
    await db.query('UPDATE "Notes" SET content=$1', [note.content])
    const updated = spec()
    const authorizeReplacement = async () => server.fixture.authorizePublication(updated, await readState(), null, submitted)
    await assert.rejects(authorizeReplacement(), /quorum/, 'replacement needs fresh approvals for the changed candidate')
    await approve(updated)
    const replacement = await authorizeReplacement()
    assert.notEqual(replacement.intent.id, submitted.id)
    assert.equal(replacement.replacement.id, submitted.id)
    assert.equal(replacement.intent.candidate_hash, updated.candidate.hash)
    assert.equal(replacement.intent.path, submitted.path, 'replacing a pending candidate keeps its allocated specification path')
    assert.equal((await authorizeReplacement()).intent.id, replacement.intent.id, 'a failed close resumes the same replacement intent')
    await openDiscussion()
    await assert.rejects(authorizeReplacement(), /quorum/, 'discussion reopened during replacement blocks authorization')
    await db.query("UPDATE spec_board_review_threads SET resolved=true WHERE note_id='note'")
    await db.query("UPDATE spec_board_state SET pr_state='merged' WHERE note_id='note'")
    await assert.rejects(authorizeReplacement(), /identity changed/, 'a publication completed by another worker cannot be replaced')
    await db.query("UPDATE spec_board_state SET pr_state='open' WHERE note_id='note'")
    const rolesFetch = global.fetch
    const pendingPr = { number: 8, state: 'open', body: `<!-- specdoc-intent:${submitted.id};candidate:${submitted.candidate_hash};note:note -->`,
      head: { sha: 'a'.repeat(40), ref: submitted.branch, repo: { full_name: 'team/specs' } },
      base: { ref: 'main', repo: { full_name: 'team/specs' } } }
    global.fetch = async (url, options) => {
      const route = new URL(url).pathname
      if (route.endsWith('/roles.yml')) return rolesFetch(url, options)
      if (route === '/repos/team/specs/pulls/8') {
        if (options.method === 'PATCH') Object.assign(pendingPr, { state: 'closed', merged_at: '2026-11-07T00:00:00Z', merge_commit_sha: 'b'.repeat(40) })
        return new Response(JSON.stringify(pendingPr), { status: 200 })
      }
      assert.equal(route, '/repos/team/specs/contents/specs/008-requirement.md')
      return new Response(JSON.stringify({ encoding: 'base64', content: Buffer.from(submitted.document).toString('base64') }), { status: 200 })
    }
    const pendingState = await readState()
    const raced = await server.fixture.replaceReviewedPublication(updated, pendingState, {})
    assert.equal(raced.opened.number, 8)
    assert.equal(raced.opened.state, 'merged')
    assert.equal(raced.authorization.intent.id, submitted.id, 'a merge while closing records the original submission')
    const recordedRace = await server.fixture.recordPublication(updated, pendingState, raced.authorization.generation, client =>
      server.upsertState({ id: 'note', prState: 'merged', publishedHash: raced.opened.hash, publishedCommit: raced.opened.commit,
        publishedCandidateHash: submitted.candidate_hash }, client))
    assert.equal(recordedRace.applied, true)
    assert.equal(recordedRace.state.pr_number, 8)
    assert.deepEqual(server.revisionPlan({ ...recordedRace.state, published_hash: submitted.candidate_hash }, updated.candidate.hash, () => undefined), { n: 1 })
    assert.equal((await db.query('SELECT base_sha FROM spec_board_publication_intents WHERE id=$1', [replacement.intent.id])).rows[0].base_sha, null,
      'a replacement abandoned after the original merges has no remote branch base')
    global.fetch = rolesFetch
    note.content = text
    await db.query('UPDATE "Notes" SET content=$1', [text])
    await approve(original)
    const recovered = { number: 8, namespace: 'team/specs', base: 'main', path: 'specs/008-requirement.md', state: 'merged', commit: 'b'.repeat(40), body: claim.intent.document }
    assert.equal(await intents.verifiedReceipt(db, { ...recovered, number: 9 }, 'team/specs', 'note'), null)
    assert.equal(await intents.verifiedReceipt(db, { ...recovered, body: recovered.body + 'edit' }, 'team/specs', 'note'), null)
    const verified = await intents.verifiedReceipt(db, recovered, 'team/specs', 'note')
    assert.equal(verified.submission, claim.intent.id)
    await db.query("UPDATE spec_board_state SET publication_receipt=$1 WHERE note_id='note'", [JSON.stringify(verified)])
    note.content = text + 'Revised while the initial PR is pending.\n'
    await db.query('UPDATE "Notes" SET content=$1', [note.content])
    await approve(updated)
    const revisionState = await readState()
    const revisionAuthorization = await server.fixture.authorizePublication(updated, revisionState, { n: 1, path: submitted.path })
    await db.query("UPDATE spec_board_publication_intents SET base_sha=$2,base_branch='main' WHERE id=$1", [revisionAuthorization.intent.id, recovered.commit])
    const revisionOpened = { number: 9, namespace: 'team/specs', base: 'main', path: submitted.path,
      state: 'open', body: revisionAuthorization.intent.document, hash: revisionAuthorization.intent.document_hash, commit: null }
    const recordRevision = opened => server.fixture.recordOpenedRevision(updated, revisionState,
      { revision: 1, opened, authorization: revisionAuthorization, line: 'Revision publication' })
    await recordRevision(revisionOpened)
    assert.equal((await readState()).publication_receipt.submission, verified.submission,
      'a pending revision retains the last merged receipt')
    const mergedRevision = { ...revisionOpened, state: 'merged', commit: 'c'.repeat(40) }
    const recordedRevision = await recordRevision(mergedRevision)
    assert.equal(recordedRevision.applied, true)
    const savedRevision = await readState()
    assert.equal(savedRevision.publication_receipt.submission, revisionAuthorization.intent.id,
      'recovering an already merged revision advances its publication receipt')
    assert.equal(savedRevision.publication_receipt.commit, mergedRevision.commit)
    assert.equal(revisionState.publication_receipt.commit, mergedRevision.commit, 'the poll state uses the same recovered baseline')
    assert.equal((await db.query('SELECT merged_commit FROM spec_board_publication_intents WHERE id=$1', [revisionAuthorization.intent.id])).rows[0].merged_commit,
      mergedRevision.commit)
    await assert.rejects(recordRevision({ ...mergedRevision, body: mergedRevision.body + 'Unverified edit' }), /receipt/)
    note.content = text
    await db.query('UPDATE "Notes" SET content=$1', [text])
    await db.query("INSERT INTO spec_board_state(note_id,namespace,pr_number) VALUES ('old','team/specs',7),('other','other/specs',7)")
    const tx = fn => server.withTx(fn, db)
    assert.equal(await tx(client => intents.retire(client, 'other', verified)), false)
    await db.query("UPDATE spec_board_state SET superseded_at='2020-01-01T00:00:00Z' WHERE note_id='old'")
    assert.equal(await tx(client => intents.retire(client, 'old', verified)), true)
    assert.equal((await db.query("SELECT evidence->>'previousAt' AS previous FROM spec_board_governance_events WHERE note_id='old' AND action='superseded'")).rows[0].previous, '2020-01-01T00:00:00.000Z')
    assert.equal(await tx(client => intents.unretire(client, 'old', '99', 'The replacement was merged in error')), true)
    assert.equal(await tx(client => intents.retire(client, 'old', verified)), false, 'polling cannot undo a recorded reversal')
    assert.equal((await db.query("SELECT count(*)::integer AS n FROM spec_board_governance_events WHERE note_id='old'")).rows[0].n, 2)

    const cp = { ns: 'team/specs', next: 'specs/v1', head: 'b'.repeat(40), sources: [original],
      graph: [{ id: 'note', ns: 'team/specs', n: 8, area: '', title: 'Requirement' }], overlap: null, changes: null, summary: null }
    const actor = { provider: 'github', subject: '99', authenticatedAt: Date.now() }
    const sharedThread = await openDiscussion()
    await db.query(`INSERT INTO spec_board_review_thread_notes(thread_id,note_id,namespace)
      VALUES($1,'draft-peer','team/specs')`, [sharedThread])
    await assert.rejects(server.fixture.authorizeCheckpoint(cp, actor), /open discussions/,
      'the locked checkpoint authorization rejects a shared thread on a manifest spec')
    assert.equal((await db.query("SELECT count(*)::integer AS n FROM spec_board_governance_events WHERE action='checkpoint-authorized'")).rows[0].n, 0)
    await db.query('UPDATE spec_board_review_threads SET resolved=true WHERE id=$1', [sharedThread])
    const checkpoint = await server.fixture.authorizeCheckpoint(cp, actor)
    assert.match(checkpoint.message, /Requirement/)
    const map = await server.fixture.authorizeMap('team/specs', [original], { path: 'specs/README.md', branch: 'map-claim', head: cp.head }, actor, { spec: original, number: 8 })
    assert.match(map.document, /Requirement/)
    assert.equal(map.documentHash, digest(map.document))
    await assert.rejects(server.fixture.authorizeCheckpoint(cp, { ...actor, subject: '42' }), /administrator/)
    await db.query("UPDATE \"Notes\" SET permission='private'")
    await assert.rejects(server.fixture.authorizeCheckpoint(cp, actor), /visibility changed/)
    await assert.rejects(server.fixture.authorizeMap('team/specs', [original], { path: map.path, branch: map.branch, head: cp.head }, actor), /visibility changed/)
    await db.query("UPDATE \"Notes\" SET permission='editable',content=$1", [text + 'Later change.'])
    await assert.rejects(server.fixture.authorizeCheckpoint(cp, actor), /source or admission changed/)
    const savedCheckpoint = (await db.query("SELECT evidence FROM spec_board_governance_events WHERE action='checkpoint-authorized'")).rows[0].evidence
    assert.equal(savedCheckpoint.message, checkpoint.message, 'post-authorization edits cannot replace the durable tag manifest')
    assert.equal((await db.query("SELECT evidence->>'document' AS document FROM spec_board_governance_events WHERE action='map-authorized'")).rows[0].document, map.document)
    await db.query('UPDATE "Notes" SET content=$1', [text])
    roles.authors = []
    await assert.rejects(server.fixture.authorizeCheckpoint(cp, actor), /source or admission changed/)
    roles.authors = ['10']
    await moderate(db, actor, 'hide', 'note', 'Hidden before checkpoint authorization')
    await assert.rejects(server.fixture.authorizeCheckpoint(cp, actor), { status: 403 })
    await moderate(db, actor, 'restore', 'note', 'Checkpoint source reviewed')

    await db.query("UPDATE spec_board_state SET pr_number=8 WHERE note_id='note'")
    const snapshotsBeforeDeletion = (await db.query("SELECT id,hash,kind FROM spec_board_snapshots WHERE note_id='note' ORDER BY id")).rows
    await db.query('DELETE FROM "Notes"')
    await intents.collectSnapshots(db)
    assert.deepEqual((await db.query("SELECT id,hash,kind FROM spec_board_snapshots WHERE note_id='note' ORDER BY id")).rows, snapshotsBeforeDeletion)
    const auditBody = digest(server.publishedBody({ content: reviewText }))
    assert.deepEqual((await db.query('SELECT hash FROM spec_board_snapshot_bodies')).rows.map(row => row.hash).sort(),
      [...new Set([...snapshotsBeforeDeletion.map(row => row.hash), auditBody])].sort())

    // The wrapper's last published version needs the bridge; its edited draft does not.
    const dependencyNote = async (id, references) => {
      const row = { ...note, id: crypto.randomUUID(), shortid: id,
        content: `---\nnamespace: team/specs\ntags: [spec, approved]\ndepends-on: [${references}]\n---\nRequirement.\n` }
      await db.query('INSERT INTO "Notes"(id,shortid,title,content,permission,"ownerId") VALUES ($1,$2,$3,$4,$5,$6)',
        [row.id, id, row.title, row.content, row.permission, row.owner_id])
      await db.query('INSERT INTO spec_board_state(note_id,namespace) VALUES ($1,$2)', [id, 'team/specs'])
      return server.applyRoles(server.specsFromRows([row])[0], { ...roles, 'specs-dir': 'specs' })
    }
    await dependencyNote('foundation', '')
    await dependencyNote('bridge', 'foundation')
    await dependencyNote('wrapper', '')
    const wrapperReceipt = { noteId: 'wrapper', namespace: 'team/specs', number: 18, commit: 'd'.repeat(40),
      relations: { dependsOn: [{ noteId: 'bridge' }], supersedes: null } }
    await db.query("UPDATE spec_board_state SET pr_number=18,pr_state='merged',publication_receipt=$1 WHERE note_id='wrapper'", [wrapperReceipt])
    const dependent = await approve(await dependencyNote('dependent', 'foundation, 18'))
    const dependentState = (await db.query("SELECT * FROM spec_board_state WHERE note_id='dependent'")).rows[0]
    const authorizeDependent = () => server.fixture.authorizePublication(dependent, dependentState)
    await assert.rejects(authorizeDependent(), { code: 'invalid-spec-relations' })
    assert.equal((await db.query("SELECT count(*)::integer AS count FROM spec_board_publication_intents WHERE note_id='dependent'")).rows[0].count, 0)

    await moderate(db, actor, 'hide', 'bridge', 'Restricted dependency note')
    const dependentIntent = (await authorizeDependent()).intent
    assert.deepEqual(dependentIntent.relations.dependsOn, dependent.candidate.value.dependsOn)
    await db.query("UPDATE spec_board_publication_intents SET path='specs/dependent.md',base_sha=$2,base_branch='main',pr_number=19 WHERE id=$1",
      [dependentIntent.id, 'a'.repeat(40)])
    await db.query("UPDATE spec_board_state SET pr_number=19,pr_state='open' WHERE note_id='dependent'")
    const submission = (await db.query('SELECT * FROM spec_board_publication_intents WHERE id=$1', [dependentIntent.id])).rows[0]
    const mergeDependent = () => server.fixture.authorizePublicationMerge(submission, null, reviewStore)
    assert.equal((await mergeDependent()).authorized, true)
    await moderate(db, actor, 'restore', 'bridge', 'Dependency now visible')
    await assert.rejects(mergeDependent(), { code: 'invalid-spec-relations' }, 'a newly provable inherited edge blocks a pending merge')
    await db.query(`UPDATE "Notes" SET permission='private' WHERE shortid='bridge'`)
    assert.equal((await mergeDependent()).authorized, true, 'authorization does not traverse a private dependency')
    const bridgeOwner = crypto.randomUUID()
    await db.query('INSERT INTO "Users"(id,profile,profileid) VALUES ($1,$2,$3)', [
      bridgeOwner, JSON.stringify({ provider: 'github', id: '60' }), 'github:60'
    ])
    await db.query(`UPDATE "Notes" SET permission='editable',"ownerId"=$1 WHERE shortid='bridge'`, [bridgeOwner])
    await moderate(db, actor, 'suspend', '60', 'Account under review')
    assert.equal((await mergeDependent()).authorized, true, 'a suspended account cannot establish a publication blocker')
    await moderate(db, actor, 'unsuspend', '60', 'Account restored')
    await assert.rejects(mergeDependent(), { code: 'invalid-spec-relations' })
    const bridgeHeader = '---\ntags: [spec]\nnamespace: team/specs\ndepends-on: [foundation]\n#'
    const boundaryHeader = bridgeHeader.padEnd(8192, 'x')
    const setBridgeSource = source => db.query('UPDATE "Notes" SET content=$1 WHERE shortid=\'bridge\'', [source])
    for (const valid of [`\uFEFF${boundaryHeader}\n---\n`, `\uFEFF{>>${'x'.repeat(9000)}<<}\n${bridgeHeader}\n---\n`]) {
      await setBridgeSource(valid)
      await assert.rejects(mergeDependent(), { code: 'invalid-spec-relations' }, 'the graph honors maximum-size and legacy headers')
    }
    for (const invalid of [`${boundaryHeader}x\n---\n`, `${bridgeHeader}\n`, `${bridgeHeader.replace('[foundation]', '[foundation')}\n---\n`,
      `${bridgeHeader.replace('team/specs', 'unknown/project')}\n---\n`]) {
      await setBridgeSource(invalid)
      assert.equal((await mergeDependent()).authorized, true, 'an unreadable or unconfigured intermediary cannot establish a dependency')
    }

    // Before bot-independent policies, the vote and its publication marker both carried
    // a digest of the complete protected roles file. Construct that released format.
    const legacyApproval = async (id, botName) => {
      roles['feedback-bot'] = botName
      const spec = await dependencyNote(id, '')
      const policy = digest(canonical({ format: 1, roles: spec.roles, approvers: ['42'], authors: ['10'] }))
      const value = { ...spec.candidate.value, policy }
      spec.candidate = { ...spec.candidate, value, policy, hash: digest(canonical(value)) }
      return approve(spec)
    }
    const legacy = await legacyApproval('legacy-policy', 'review-bot')
    const deletedBot = await legacyApproval('deleted-bot-vote', 'retired-bot')
    const otherProject = await legacyApproval('other-bot-vote', 'other-project-bot')
    const frozenOnly = await legacyApproval('frozen-bot-vote', 'replacement-bot')
    assert.equal(claim.intent.spec.roles['feedback-bot'], 'replacement-bot')
    await intents.recordEvent(db, '@bots', 'github:99', 'bot-configured', { name: 'retired-bot', namespaces: ['team/specs'] })
    await intents.recordEvent(db, '@bots', 'github:99', 'bot-deleted', { name: 'retired-bot' })
    await intents.recordEvent(db, '@bots', 'github:99', 'bot-configured', { name: 'other-project-bot', namespaces: ['other/specs'] })
    await intents.recordEvent(db, otherProject.id, 'github:99', 'bot-configured', { name: 'other-project-bot', namespaces: ['team/specs'] })
    roles['feedback-bot'] = 'another-bot'
    server.fixture.rolesCache.clear()
    await currentRoles()
    assert.deepEqual((await reviewRecord(legacy.id)).approvedSubjects, ['42'], 'a registered bot recovers an unpublished vote')
    assert.deepEqual((await reviewRecord(deletedBot.id)).approvedSubjects, ['42'], 'a deleted bot is known from its project configuration event')
    assert.deepEqual((await reviewRecord(otherProject.id)).approvedSubjects, [], 'another project or a note event cannot supply bot history')
    assert.deepEqual((await reviewRecord(frozenOnly.id)).approvedSubjects, ['42'], 'a prior submission retains its protected bot name')
    const votes = await server.loadNoteSnapshots(legacy.id, db)
    const receipts = [{ provider: 'github', subject: '42', label: 'reviewer', candidate: legacy.candidate.hash, policy: legacy.candidate.policy }]
    legacy.publicationBody = server.publishedBody(legacy)
    const frozen = await tx(client => intents.createIntent(client, legacy, legacy.candidate, receipts, {}))
    const { rows: [pending] } = await db.query(`UPDATE spec_board_publication_intents SET path='specs/legacy.md',
      base_sha=$2,base_branch='main',pr_number=20 WHERE id=$1 RETURNING *`, [frozen.id, 'c'.repeat(40)])
    await db.query("UPDATE spec_board_state SET pr_state='open',pr_number=20 WHERE note_id=$1", [legacy.id])
    const mergeLegacy = evidence => server.fixture.authorizePublicationMerge(pending, evidence, reviewStore)
    const mapLegacy = async () => {
      const { spec } = await server.fixture.reviewCurrentSource(legacy.id, db)
      server.applyRoles(spec, await currentRoles())
      return server.fixture.authorizeMap(spec.namespace, [spec], { path: map.path, branch: pending.branch, head: pending.base_sha },
        actor, { spec: pending.spec, number: pending.pr_number })
    }
    assert.match((await mapLegacy()).document, /Requirement/)
    assert.equal((await mergeLegacy(mergeEvidence)).authorized, true)
    const { rows: [merge] } = await db.query(`SELECT evidence FROM spec_board_governance_events
      WHERE note_id=$1 AND action='publication-merge-authorized'`, [legacy.id])
    assert.equal(merge.evidence.candidate, frozen.candidate_hash)
    assert.deepEqual(merge.evidence.approvals, receipts)
    assert.deepEqual(await server.loadNoteSnapshots(legacy.id, db), votes)

    for (const [key, change] of [['approvals-required', 0], ['authors', ['10', '11']],
      ['approvers', [{ id: '43', login: 'reviewer' }]], ['implementation-repos', ['team/another']]]) {
      const previous = roles[key]
      roles[key] = change
      await currentRoles()
      assert.deepEqual((await reviewRecord(legacy.id)).approvedSubjects, [], key)
      await assert.rejects(mergeLegacy(), /Current candidate/, key)
      if (previous === undefined) delete roles[key]
      else roles[key] = previous
    }
    await db.query('UPDATE "Notes" SET content=$1 WHERE shortid=$2', [legacy.content + 'Unreviewed addition.', legacy.id])
    await assert.rejects(mergeLegacy(), /Current candidate/)
    await assert.rejects(mapLegacy(), /Publication map candidate changed/)
    await db.query('UPDATE "Notes" SET content=$1 WHERE shortid=$2', [legacy.content, legacy.id])
    assert.equal((await mergeLegacy()).authorized, true)
    await server.takeSnapshot(legacy.id, 'approval', 'reviewer', legacy.publicationBody, digest(legacy.publicationBody), db)
    assert.deepEqual((await reviewRecord(legacy.id)).approvedSubjects, [], 'an unbound approval snapshot contributes no vote')
    await assert.rejects(mergeLegacy(), /approval quorum/, 'a frozen list of voters cannot replace the missing receipt')
    assert.deepEqual((await db.query('SELECT * FROM spec_board_publication_intents WHERE id=$1', [frozen.id])).rows[0], pending)

    console.log('publication security database: immutable claims, retraction races, confidentiality, moderation, verified retirement, reversal and checkpoint manifests passed')
  } finally {
    global.fetch = oldFetch
    if (server) await server.fixture.pool.end()
    if (db) await db.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.end()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
