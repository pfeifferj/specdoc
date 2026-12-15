const assert = require('assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const Module = require('module')
const { Pool } = require('pg')
const { createReviewStore } = require('./review-store')
const { createReviewService } = require('./review-service')
const { pendingReviewers } = require('./review-reminders')

const connectionString = process.env.REVIEW_TEST_DATABASE_URL
if (!connectionString) { console.error('Set REVIEW_TEST_DATABASE_URL to an explicit PostgreSQL test database.'); process.exit(1) }

async function main () {
  const schema = 'review_server_test_' + crypto.randomBytes(12).toString('hex')
  const admin = new Pool({ connectionString, max: 1 })
  const originalFetch = global.fetch
  let db
  let roleFetches = 0
  const initialRoles = JSON.stringify({ approvers: [{ id: '201', login: 'approver' }, { id: '202', login: 'fresh-reviewer' }], authors: ['101'], 'approvals-required': 1 })
  let roleDocument = initialRoles
  process.env.NAMESPACES = 'team/specs'
  process.env.DEFAULT_NAMESPACE = 'team/specs'
  process.env.BOARD_ADMIN_IDS = '900'
  process.env.GITHUB_TOKEN = 'review-server-fixture'
  process.env.GITHUB_APP_ID = ''
  process.env.SMTP_HOST = ''
  process.env.WEBHOOK_URL = ''
  process.env.SPEC_BOARD_BASE_URL = 'https://board.example.test'
  process.env.BOARD_OAUTH_CLIENT_ID = 'review-fixture'
  process.env.BOARD_OAUTH_CLIENT_SECRET = 'review-fixture-secret'
  process.env.SESSION_SECRET = 'review-fixture-session'
  process.env.EDITOR_SECRET = 'review-fixture-editor'
  global.fetch = async (url, options) => {
    assert.equal(String(url), 'https://api.github.com/repos/team/specs/contents/.specs/roles.yml', 'only the fixture roles lookup may request a URL')
    assert.equal(options.method, 'GET')
    roleFetches++
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({
      content: Buffer.from(roleDocument).toString('base64')
    }) }
  }
  try {
    await admin.query(`CREATE SCHEMA ${schema}`)
    db = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 })
    await db.query('CREATE TABLE "Users" (id text PRIMARY KEY, profile text, profileid text, email text)')
    await db.query(`CREATE TABLE "Notes" (id uuid PRIMARY KEY, shortid text UNIQUE, alias text,
      title text, content text, authorship text, permission text, "lastchangeAt" timestamptz DEFAULT now(),
      "ownerId" text, "lastchangeuserId" text)`)
    const file = path.join(__dirname, 'server.js')
    const fixture = new Module(file + '.review-fixture', module)
    fixture.filename = file
    fixture.paths = Module._nodeModulePaths(__dirname)
    const realRequire = fixture.require.bind(fixture)
    fixture.require = name => name === 'pg' ? { Pool: class { constructor () { return db } } } : realRequire(name)
    fixture._compile(fs.readFileSync(file, 'utf8') + `
      Object.assign(module.exports, { ensureState, attachOpenDiscussions, authorizeSummary, reviewLimited, diffLimited, recordFeedbackDiscussion,
        authorizeCheckpoint, checkpointSection, checkpointPreview: async () => {
          const state = await loadState()
          const roles = await feedbackRoles('team/specs', true)
          setSnapshot(specsFromRows(await queryNotes(), state).map(source => applyRoles(source, roles)), state)
          return checkpointState('team/specs')
        } })
    `, file)
    const server = fixture.exports
    await server.ensureState()
    const user = async (id, subject, login, provider = 'github', profileid = `github:${subject}`, email = `${login}@example.test`) => {
      await db.query('INSERT INTO "Users" VALUES ($1,$2,$3,$4)', [id,
        JSON.stringify({ provider, id: subject, username: login, displayName: login, emails: [{ value: email, verified: true }] }), profileid, email])
    }
    await user('owner', '101', 'real-owner')
    await user('approver', '201', 'approver')
    await user('fresh', '202', 'fresh-reviewer')
    await user('collision', '202', 'fresh-reviewer', 'google', '202', 'collision@example.test')
    await user('mismatch', '202', 'fresh-reviewer', 'github', 'github:999', 'mismatch@example.test')
    const content = '---\ntags: [spec, ready-for-review]\nnamespace: team/specs\nowner: impostor\napproved-by: [impostor]\n---\n\n# Requirements\n\nThe checkpoint remains available.\n'
    await db.query(`INSERT INTO "Notes" (id, shortid, title, content, permission, "ownerId", "lastchangeuserId")
      VALUES ($1,'proposal','Checkpoint behavior',$2,'editable','owner','owner')`, [crypto.randomUUID(), content])
    await db.query("INSERT INTO spec_board_state(note_id,namespace) VALUES ('proposal','team/specs')")
    const store = createReviewStore(db)
    await store.migrate()
    for (const name of ['reviewCurrentSource', 'pendingReviewRecipients', 'reviewRecord', 'pendingReviewSource']) {
      assert.equal(typeof server[name], 'function', `server must export ${name} for the independent wiring fixture`)
    }
    const { reviewCurrentSource, pendingReviewRecipients, reviewRecord, pendingReviewSource, canApprove, publishedHash } = server
    const source = () => reviewCurrentSource('proposal', db)
    let current = await source()
    assert.equal(current.ownerSubject, '101')
    assert.equal(current.ownerLogin, 'real-owner', 'editable owner frontmatter cannot choose the proposer')
    for (const invalid of [
      { approvers: ['approver'], 'approvals-required': 1 },
      { approvers: ['201'], 'approvals-required': 7 },
      { approvers: ['201'], 'approvals-required': '2' }
    ]) {
      roleDocument = JSON.stringify(invalid)
      assert.equal((await pendingReviewSource('proposal', db, { refreshPolicy: true })).policyKnown, false,
        'invalid or login-only governance never authorizes review reminders')
    }
    roleDocument = initialRoles
    const prepared = await pendingReviewSource('proposal', db, { refreshPolicy: true })
    const beforePreparedReads = roleFetches
    const transaction = await db.connect()
    try {
      await transaction.query('BEGIN')
      const reminder = await pendingReviewSource('proposal', transaction, { policySnapshot: prepared.policySnapshot })
      assert.equal(reminder.policyKnown, true)
      assert.equal(reminder.candidateHash, prepared.candidateHash)
      const ownerPolicy = { namespace: 'team/specs', roles: { approvers: ['101', '201'], 'approvals-required': 1 } }
      const owned = await pendingReviewSource('proposal', transaction, { policySnapshot: ownerPolicy })
      assert.deepEqual(pendingReviewers(owned), ['201'], 'the linked owner is excluded even with a forged owner field')
      const removed = { namespace: 'team/specs', roles: { approvers: ['201'], 'approvals-required': 1 } }
      assert.equal(await pendingReviewSource('proposal', transaction, { policySnapshot: removed }), null,
        'a project that no longer admits the owner cannot send a queued reminder')
      await transaction.query("UPDATE \"Notes\" SET content=replace(content,'ready-for-review','approved') WHERE shortid='proposal'")
      assert.deepEqual(pendingReviewers(await pendingReviewSource('proposal', transaction, { policySnapshot: ownerPolicy })), [],
        'an approved note with no matching votes cannot request reviews')
      assert.equal((await pendingReviewSource('proposal', transaction, { policySnapshot: undefined })).policyKnown, false)
      assert.equal((await pendingReviewSource('proposal', transaction,
        { policySnapshot: { ...prepared.policySnapshot, namespace: 'other/specs' } })).policyKnown, false)
      assert.equal(roleFetches, beforePreparedReads, 'prepared reminder policies never refresh under database locks')
      await transaction.query("UPDATE spec_board_state SET implemented_at=now() WHERE note_id='proposal'")
      assert.equal((await pendingReviewSource('proposal', transaction, { policySnapshot: prepared.policySnapshot })).status, 'implemented')
    } finally {
      await transaction.query('ROLLBACK')
      transaction.release()
    }
    const visitor = { provider: 'github', subject: '303', login: 'visitor' }
    const visitorAuthorization = { namespace: current.namespace, subject: visitor.subject, approver: false }
    assert.equal(await server.authorizeReview({ actor: visitor, action: 'thread', source: current, authorization: visitorAuthorization }), true)
    for (const sealed of [{ ...current, permission: 'locked' }, { ...current, status: 'approved' }]) {
      await assert.rejects(server.authorizeReview({ actor: visitor, action: 'thread', source: sealed, authorization: visitorAuthorization }), { status: 403, code: 'review-sealed' },
        'an unrelated participant cannot add blockers to a locked or approved spec')
      assert.equal(await server.authorizeReview({ actor: { ...visitor, subject: '101' }, action: 'thread', source: sealed }), true)
    }
    const resolvedThread = { starter: visitor, resolved: true, resolvedBy: { subject: '201' } }
    assert.equal(await server.authorizeReview({ actor: visitor, action: 'reopen', source: current,
      thread: resolvedThread, authorization: visitorAuthorization }), false, 'a starter cannot reverse another resolver')
    resolvedThread.resolvedBy = visitor
    assert.equal(await server.authorizeReview({ actor: visitor, action: 'reopen', source: current,
      thread: resolvedThread, authorization: visitorAuthorization }), true)
    await assert.rejects(server.authorizeReview({ actor: { ...visitor, login: 'approver' }, action: 'thread',
      source: { ...current, permission: 'locked' } }), { code: 'review-sealed' }, 'reusing an approver login grants no permission')
    assert.equal(await server.authorizeReview({ actor: { provider: 'github', subject: '201', login: 'renamed-reviewer' },
      action: 'thread', source: { ...current, permission: 'locked' } }), true, 'a renamed approver retains numeric authorization')
    const beforeAncillaryRequests = roleFetches
    for (let i = 0; i < 20; i++) {
      assert.equal((await server.prepareReviewAuthorization({ actor: visitor, action: 'resolve', noteId: 'proposal' })).approver, false)
      assert.equal(await server.authorizeSummary({ ...visitor, exp: Date.now() + 60000 }, current), false)
      assert.equal(await server.authorizeSummary({ provider: 'github', subject: '201', login: 'approver', exp: Date.now() + 60000 }, current), true)
    }
    assert.equal(roleFetches, beforeAncillaryRequests, 'repeated unauthorized actions and eligible summary requests share the bounded policy refresh')
    assert.equal(await server.authorizeSummary({ provider: 'github', subject: '101', exp: Date.now() - 1 }, current), false)
    await db.query("INSERT INTO spec_board_moderation_accounts(provider,subject,state,actor,reason) VALUES ('github','201','suspended','900','fixture restriction')")
    await assert.rejects(server.prepareReviewAuthorization({ actor: { provider: 'github', subject: '201', login: 'approver' }, action: 'resolve', noteId: 'proposal' }), { status: 403 })
    await assert.rejects(server.authorizeSummary({ provider: 'github', subject: '201', exp: Date.now() + 60000 }, current), { status: 403 })
    assert.equal(roleFetches, beforeAncillaryRequests, 'suspended actors are rejected before remote policy reads')
    await db.query("DELETE FROM spec_board_moderation_accounts WHERE subject='201'")
    const request = ip => ({ socket: { remoteAddress: ip }, headers: {} })
    const frequent = request('203.0.113.200')
    for (let i = 0; i < 4; i++) assert.equal(server.diffLimited(frequent), false)
    assert.equal(server.diffLimited(frequent), true)
    assert.equal(server.reviewLimited(frequent), false, 'exhausting diff work does not block discussion reads')
    for (let i = 0; i < 45; i++) {
      for (let j = 0; j < 6; j++) assert.equal(server.reviewLimited(request(`198.51.100.${i}`)), false)
    }
    for (let i = 0; i < 29; i++) assert.equal(server.reviewLimited(frequent), false)
    assert.equal(server.reviewLimited(frequent), true, 'discussion reads retain a per-IP ceiling')
    assert.equal(server.reviewLimited(request('203.0.113.201')), true, 'discussion reads retain an independent global ceiling')
    assert.equal((await reviewRecord(current, await store.status('proposal'), db)).approvedBy.length, 0, 'frontmatter is not recorded approval activity')
    assert.equal((await store.read('proposal')).activity.length, 0, 'existing snapshots are not invented as historical events')
    await db.query('UPDATE "Users" SET profileid=\'github:999\' WHERE id=\'owner\'')
    assert.equal((await source()).ownerSubject, null)
    await db.query('UPDATE "Users" SET profileid=\'github:101\', profile=$1 WHERE id=\'owner\'',
      [JSON.stringify({ provider: 'local', id: '101', username: 'real-owner' })])
    assert.equal((await source()).ownerSubject, null, 'profile provider and stored provider identity must both agree')
    await db.query('UPDATE "Users" SET profile=$1 WHERE id=\'owner\'',
      [JSON.stringify({ provider: 'github', id: '101', username: 'real-owner' })])
    for (const permission of ['private', 'limited', 'protected']) {
      await db.query('UPDATE "Notes" SET permission=$1 WHERE shortid=\'proposal\'', [permission])
      assert.equal(await source(), null)
    }
    await db.query('UPDATE "Notes" SET permission=\'locked\' WHERE shortid=\'proposal\'')
    assert.equal((await source()).permission, 'locked', 'locked public notes stay readable')
    await db.query('UPDATE "Notes" SET content=\'An ordinary note.\' WHERE shortid=\'proposal\'')
    assert.equal(await source(), null)
    await db.query('UPDATE "Notes" SET content=$1,permission=\'editable\' WHERE shortid=\'proposal\'', [content])
    const moved = content.replace('namespace: team/specs', 'namespace: another/specs')
    await db.query('UPDATE "Notes" SET content=$1 WHERE shortid=\'proposal\'', [moved])
    assert.equal(await source(), null, 'an unconfigured namespace cannot expose review actions')
    await db.query("UPDATE spec_board_state SET pr_number=42,pr_state='merged' WHERE note_id='proposal'")
    assert.equal((await source()).namespace, 'team/specs', 'publication pins the namespace despite edited frontmatter')
    await db.query('UPDATE "Notes" SET content=$1 WHERE shortid=\'proposal\'', [content])
    current = await source()
    server.applyRoles(current.spec, (await server.reviewPolicy(current, true)).roles)
    await server.takeSnapshot('proposal', 'approval', 'approver', current.body, publishedHash(current.body), db,
      { receipt: { provider: 'github', subject: '201', candidate_hash: current.spec.candidate.hash, policy_hash: current.spec.candidate.policy } })
    await pendingReviewSource('proposal', db)
    assert.equal((await reviewRecord(current, await store.status('proposal'), db)).approvals, 1)
    await db.query("INSERT INTO spec_board_moderation_accounts(provider,subject,state,actor,reason) VALUES ('github','201','suspended','900','fixture restriction')")
    assert.equal((await reviewRecord(current, await store.status('proposal'), db)).approvals, 0, 'suspended reviewers do not appear to satisfy quorum')
    await db.query("DELETE FROM spec_board_moderation_accounts WHERE subject='201'")
    await reviewRecord(current, await store.status('proposal'), db)
    assert.equal(canApprove(current.spec), true)
    const service = createReviewService({ store, loadSource: (id, client = db, options) => reviewCurrentSource(id, client, options),
      authorize: async () => true })
    const actor = { provider: 'github', subject: '201', login: 'approver' }
    const state = new Map()
    const assertReviewLane = async (cached, expected) => {
      const id = cached.id
      const specs = await server.attachOpenDiscussions([cached], db)
      assert.equal(server.noteRecord(id, specs, state).status, expected, 'the public note record follows current discussions')
      assert.deepEqual(server.specList(specs, state, { status: expected }).map(spec => [spec.id, spec.status]), [[id, expected]])
      const live = await reviewCurrentSource(id, db)
      assert.equal(live.reviewStatus, expected, 'review actions see the current status')
      assert.equal((await reviewRecord(live, await store.status(id), db)).status, expected, 'Discussion agrees with the board')
      return specs[0]
    }
    let cached = await assertReviewLane(current.spec, 'ready-for-review')
    const thread = await service.act('proposal', actor, 'thread', { body: 'How does recovery work?', requestId: crypto.randomUUID() })
    cached = await assertReviewLane(cached, 'in-review')
    current = await source()
    const blocked = await reviewRecord(current, await store.status('proposal'), db)
    assert.equal(blocked.openDiscussions, 1)
    assert.equal(canApprove(current.spec), false, 'a fresh general-discussion count blocks publication despite quorum')
    const remaining = await service.act('proposal', actor, 'thread', { body: 'When does the checkpoint expire?', requestId: crypto.randomUUID() })
    await service.act('proposal', actor, 'resolve', { threadId: thread.threadId, version: thread.version, requestId: crypto.randomUUID() })
    cached = await assertReviewLane(cached, 'in-review')
    await service.act('proposal', actor, 'resolve', { threadId: remaining.threadId, version: remaining.version, requestId: crypto.randomUUID() })
    await assertReviewLane(cached, 'ready-for-review')
    current = await source()
    assert.equal(current.content, content, 'opening and resolving discussions leaves note tags and text intact')
    await reviewRecord(current, await store.status('proposal'), db)
    assert.equal(canApprove(current.spec), true)
    for (const tag of ['draft', 'in-review', 'approved']) {
      const id = 'tagged-' + tag
      await db.query(`INSERT INTO "Notes" (id, shortid, title, content, permission, "ownerId")
        VALUES ($1,$2,$2,$3,'editable','owner')`, [crypto.randomUUID(), id, content.replace('ready-for-review', tag)])
      const tagged = await reviewCurrentSource(id, db)
      const thread = await service.act(id, actor, 'thread', { body: 'Who can retry a checkpoint?', requestId: crypto.randomUUID() })
      const open = await assertReviewLane(tagged.spec, tag)
      await service.act(id, actor, 'resolve', { threadId: thread.threadId, version: thread.version, requestId: crypto.randomUUID() })
      await assertReviewLane(open, tag)
    }
    let pending = await pendingReviewSource('proposal', db)
    assert.deepEqual(pending.approved, ['201'])
    await db.query('UPDATE "Notes" SET content=$1 WHERE shortid=\'proposal\'', [content.replace('remains available', 'expires after recovery')])
    pending = await pendingReviewSource('proposal', db)
    assert.deepEqual(pending.approved, [], 'old approval text cannot suppress a new review reminder')
    const oldApprovalHash = publishedHash(current.body)
    const event = { noteId: 'proposal', actor: { subject: '201', login: 'approver' }, action: 'retract', requestId: 'approval-token-fixture' }
    const withdrawal = await db.connect()
    try {
      await withdrawal.query('BEGIN')
      await withdrawal.query('SELECT 1 FROM "Notes" WHERE shortid=\'proposal\' FOR UPDATE')
      await server.retractApprovalRecord(withdrawal, event)
      await withdrawal.query('COMMIT')
    } finally { withdrawal.release() }
    const history = (await store.read('proposal')).activity
    assert.equal(history.at(-1).action, 'retract')
    assert.equal(history.at(-1).bodyHash, oldApprovalHash, 'withdrawal identifies the reviewed text, not the later edit')
    assert.notEqual(history.at(-1).bodyHash, publishedHash(pending.body))
    assert.ok(roleFetches > 0)
    let addresses = await pendingReviewRecipients(pending, '202', db)
    assert.deepEqual(addresses.map(row => row.email), ['fresh-reviewer@example.test'],
      'a configured approver needs no previous participation, and provider collisions do not add recipients')
    await db.query("INSERT INTO spec_board_subscriptions VALUES ('fresh','team/specs','disabled')")
    assert.deepEqual(await pendingReviewRecipients(pending, '202', db), [])
    await db.query('DELETE FROM spec_board_subscriptions')
    await db.query("INSERT INTO spec_board_notify_email VALUES ('fresh','','default@example.test'),('fresh','team/specs','project@example.test')")
    addresses = await pendingReviewRecipients(pending, '202', db)
    assert.deepEqual(addresses.map(row => row.email), ['fresh-reviewer@example.test'], 'an unverified preference cannot replace a verified address')
    await db.query('UPDATE "Users" SET profile=$1 WHERE id=\'fresh\'', [JSON.stringify({
      provider: 'github', id: '202', username: 'renamed-reviewer', emails: [{ value: 'project@example.test', verified: true }]
    })])
    addresses = await pendingReviewRecipients(pending, '202', db)
    assert.deepEqual(addresses.map(row => row.email), ['project@example.test'], 'account renames preserve numeric reviewer identity')
    await db.query('INSERT INTO spec_board_optout VALUES ($1)', [crypto.createHash('sha256').update('project@example.test').digest('hex')])
    assert.deepEqual(await pendingReviewRecipients(pending, '202', db), [])
    const participants = createReviewService({ store,
      loadSource: (id, client = db, options) => reviewCurrentSource(id, client, options),
      prepareAuthorize: async ({ actor }) => ({ namespace: 'team/specs', subject: actor.subject, approver: false }),
      authorize: server.authorizeReview })
    const startRequest = { body: 'Can the transition be retried?', requestId: crypto.randomUUID() }
    const started = await participants.act('proposal', visitor, 'thread', startRequest)
    const resolved = await participants.act('proposal', visitor, 'resolve', {
      threadId: started.threadId, version: started.version, requestId: crypto.randomUUID() })
    const reopenRequest = { threadId: started.threadId, version: resolved.version, requestId: crypto.randomUUID() }
    const reopened = await participants.act('proposal', visitor, 'reopen', reopenRequest)
    const replayed = await participants.act('proposal', visitor, 'reopen', reopenRequest)
    assert.equal(replayed.replayed, true, 'a starter can recover the receipt after reopening cleared resolvedBy')
    assert.equal(replayed.eventId, reopened.eventId)
    await db.query("INSERT INTO spec_board_moderation_accounts(provider,subject,state,actor,reason) VALUES ('github','303','suspended','900','fixture restriction')")
    await assert.rejects(participants.act('proposal', visitor, 'reopen', reopenRequest), { status: 403 }, 'replayed actions still enforce current moderation')
    await db.query("DELETE FROM spec_board_moderation_accounts WHERE subject='303'")
    await db.query("UPDATE \"Notes\" SET permission='locked' WHERE shortid='proposal'")
    assert.equal((await participants.act('proposal', visitor, 'thread', startRequest)).eventId, started.eventId,
      'locking a note cannot hide a previously completed thread request from its actor')
    await assert.rejects(participants.act('proposal', visitor, 'thread', { ...startRequest, requestId: crypto.randomUUID() }), { status: 403, code: 'review-sealed' })
    await participants.act('proposal', { provider: 'github', subject: '101', login: 'real-owner' }, 'resolve', {
      threadId: started.threadId, version: reopened.version, requestId: crypto.randomUUID() })
    await db.query("UPDATE \"Notes\" SET permission='editable' WHERE shortid='proposal'")
    await db.query(`INSERT INTO spec_board_snapshots (note_id,kind,label,hash,taken_at) VALUES
      ('proposal','approval','approver',$1,now()-interval '2 minutes'),
      ('proposal','status','approved',$1,now()-interval '1 minute')`, [publishedHash(current.body)])
    await db.query('UPDATE "Notes" SET permission=\'private\',content=$1 WHERE shortid=\'proposal\'',
      [content.replace('ready-for-review', 'draft')])
    assert.equal(await source(), null, 'private notes remain unavailable to public review reads')
    const round = await db.connect()
    try {
      await round.query('BEGIN')
      assert.equal(await server.endApprovalRound('proposal', {}, round), 1)
      await round.query('COMMIT')
    } finally { round.release() }
    assert.equal((await db.query("SELECT count(*)::integer AS n FROM spec_board_snapshots WHERE kind='approval'")).rows[0].n, 0,
      'a private note leaving approved loses the previous round approvals')
    assert.equal((await store.read('proposal')).activity.at(-1).action, 'approval-round-ended')
    await db.query('DELETE FROM "Notes" WHERE shortid=\'proposal\'')
    assert.equal(await source(), null)

    const checkpointNotes = [
      ['manifest', 'approved', 'team/specs', 51, 'merged'],
      ['amended', 'in-review', 'team/specs', 52, 'merged'],
      ['retired', 'in-review', 'team/specs', 53, 'merged'],
      ['unmerged', 'in-review', 'team/specs', 54, 'open'],
      ['foreign', 'in-review', 'another/specs', 55, 'merged']
    ]
    for (const [id, tag, namespace, number, prState] of checkpointNotes) {
      await db.query(`INSERT INTO "Notes" (id,shortid,title,content,permission,"ownerId","lastchangeuserId")
        VALUES ($1,$2,$2,$3,'editable','owner','owner')`, [crypto.randomUUID(), id, content
        .replace('ready-for-review', tag).replace('team/specs', namespace)])
      await db.query(`INSERT INTO spec_board_state(note_id,namespace,pr_number,pr_state,spec_path)
        VALUES($1,$2,$3,$4,$5)`, [id, namespace, number, prState, id + '.md'])
    }
    const head = 'a'.repeat(40)
    const files = ['manifest.md', 'amended.md', 'retired.md']
    const policyFetch = global.fetch
    roleDocument = JSON.stringify({ ...JSON.parse(initialRoles), 'specs-dir': '.' })
    global.fetch = async (url, options) => {
      const route = new URL(url).pathname
      const repo = '/repos/team/specs'
      let result
      if (route === repo) result = { default_branch: 'main' }
      else if (route === repo + '/git/ref/heads/main') result = { object: { sha: head } }
      else if (route === repo + '/git/trees/' + head) result = { tree: files.map(path => ({ type: 'blob', path })) }
      else if (route === repo + '/git/matching-refs/tags/specs/v') result = []
      else if (route === repo + '/contents/retired.md') result = { content: Buffer.from('> **Superseded by #51**').toString('base64') }
      else return policyFetch(url, options)
      assert.equal(options.method, 'GET')
      return Response.json(result)
    }
    const proposal = (id, targetNote, targetNamespace = 'team/specs') => ({ id, targetNote, targetNamespace, botName: 'reviewer',
      anchor: 'Requirements', quote: 'The checkpoint remains available.', amendment: 'Keep checkpoints available.', rationale: 'Clarify retention.' })
    for (const [id, noteId, namespace] of [[1, 'retired', 'team/specs'], [2, 'unmerged', 'team/specs'], [3, 'foreign', 'another/specs']]) {
      await server.withTx(client => store.recordAmendment(client, proposal(id, noteId, namespace), async () => {}), db)
    }
    await db.query("UPDATE spec_board_state SET superseded_at=now(),supersession_receipt=$1 WHERE note_id='retired'", [{ noteId: 'manifest' }])
    const clear = await server.checkpointPreview()
    assert.deepEqual(clear.sources.map(spec => spec.id), ['manifest'])
    assert.deepEqual(clear.amendmentTargets, [{ id: 'amended', number: 52, path: 'amended.md' }])
    assert.deepEqual(clear.discussions, [], 'retired, unmerged and other-project amendments do not block this checkpoint')
    assert.deepEqual(clear.blockers, [])
    const administrator = { provider: 'github', subject: '900', authenticatedAt: Date.now() }
    const writer = await db.connect()
    let amendment
    try {
      await writer.query('BEGIN')
      amendment = await server.recordFeedbackDiscussion(writer, proposal(4, 'amended'))
      await assert.rejects(server.authorizeCheckpoint(clear, administrator), { code: 'review-busy' },
        'checkpoint authorization takes the same note lock as an amendment arriving after the preview')
      await writer.query('COMMIT')
    } catch (error) {
      await writer.query('ROLLBACK')
      throw error
    } finally { writer.release() }
    const blockedCheckpoint = await server.checkpointPreview()
    assert.equal(blockedCheckpoint.discussions.length, 1)
    const [discussion] = blockedCheckpoint.discussions
    assert.deepEqual([discussion.id, discussion.amendment, discussion.restricted], [amendment.id, true, false])
    assert.ok(discussion.url.endsWith('/amended'))
    const displayed = server.checkpointSection('csrf', blockedCheckpoint)
    assert.ok(displayed.includes('/amended#discussion-' + amendment.id))
    assert.match(displayed, /disabled[^>]*>Cut specs\/v1/)
    await assert.rejects(server.authorizeCheckpoint(clear, administrator), /open discussions/,
      'an amendment committed after a clean preview still blocks the final cut')
    await db.query("UPDATE spec_board_state SET spec_path='renamed.md' WHERE note_id='amended'")
    await assert.rejects(server.authorizeCheckpoint(clear, administrator), /published spec changed/)
    await db.query("UPDATE spec_board_state SET spec_path='amended.md' WHERE note_id='amended'")
    await db.query("UPDATE spec_board_state SET superseded_at=now(),supersession_receipt=$1 WHERE note_id='amended'", [{ noteId: 'manifest' }])
    assert.equal((await server.authorizeCheckpoint(blockedCheckpoint, administrator)).head, head,
      'the final authorization excludes targets retired after its preview')
    await db.query("UPDATE spec_board_state SET superseded_at=NULL,supersession_receipt=NULL WHERE note_id='amended'")
    await service.act('amended', actor, 'thread', { body: 'A general discussion on a note outside the manifest.', requestId: crypto.randomUUID() })
    await participants.act('amended', { provider: 'github', subject: '101', login: 'real-owner' }, 'resolve',
      { threadId: amendment.id, version: amendment.version, requestId: crypto.randomUUID() })
    const resolvedCheckpoint = await server.checkpointPreview()
    assert.deepEqual(resolvedCheckpoint.discussions, [], 'the remaining general discussion is outside the manifest')
    assert.doesNotMatch(server.checkpointSection('csrf', resolvedCheckpoint), /disabled[^>]*>Cut specs\/v1/)
    assert.deepEqual((await server.authorizeCheckpoint(resolvedCheckpoint, administrator)).referencedNoteIds, ['manifest'])
    await assert.rejects(server.authorizeCheckpoint(resolvedCheckpoint, actor), /administrator/)
    files.splice(files.indexOf('manifest.md'), 1)
    const missingFile = await server.checkpointPreview()
    assert.ok(missingFile.blockers.some(blocker => blocker.kind === 'missing-file' && blocker.path === 'manifest.md'))
    assert.match(server.checkpointSection('csrf', missingFile), /disabled[^>]*>Cut specs\/v1/,
      'resolving an amendment leaves the normal checkpoint file gate in force')
    const revision = 'revision-fixture'
    const approved = content.replace('ready-for-review', 'approved')
    await db.query('INSERT INTO "Notes" (id, shortid, content, permission, "ownerId") VALUES ($1,$2,$3,$4,$5)',
      [crypto.randomUUID(), revision, approved, 'locked', 'owner'])
    await db.query(`INSERT INTO spec_board_state(note_id,namespace,pr_number,pr_state,implemented_at)
      VALUES($1,'team/specs',73,'merged',now())`, [revision])
    const revisionSource = () => reviewCurrentSource(revision, db)
    const initial = await revisionSource()
    await db.query('UPDATE spec_board_state SET published_hash=$2 WHERE note_id=$1', [revision, publishedHash(initial.body)])
    await reviewRecord(initial, await store.status(revision), db)
    await server.takeSnapshot(revision, 'approval', 'approver', initial.body, publishedHash(initial.body), db,
      { receipt: { provider: 'github', subject: '201', candidate_hash: initial.spec.candidate.hash, policy_hash: initial.spec.candidate.policy } })
    const revisionParticipants = createReviewService({ store,
      loadSource: (id, client = db, options) => reviewCurrentSource(id, client, options),
      prepareAuthorize: server.prepareReviewAuthorization, authorize: server.authorizeReview })
    const create = who => revisionParticipants.act(revision, who, 'thread',
      { kind: 'revision-request', body: 'Clarify when recovery stops.', requestId: crypto.randomUUID() })
    const dismiss = (request, who = actor) => revisionParticipants.act(revision, who, 'resolve',
      { threadId: request.threadId, version: request.version, requestId: crypto.randomUUID() })
    await assert.rejects(create(visitor), { status: 403 })
    const [firstRequest, secondRequest] = [await create(actor), await create(actor)]
    assert.equal((await store.status(revision)).openRevisionRequests, 2)
    const requested = await revisionSource()
    assert.equal(requested.reviewStatus, 'implemented')
    assert.equal(requested.contentHash, initial.contentHash)
    assert.equal(requested.permission, 'locked')
    const openReview = await reviewRecord(requested, await store.status(revision), db)
    assert.equal(openReview.status, 'implemented', 'opening Discussion preserves the recorded implementation')
    assert.equal(openReview.approvals, 1)
    await dismiss(firstRequest)
    assert.equal((await store.status(revision)).openRevisionRequests, 1)
    await dismiss(secondRequest)
    assert.equal((await store.status(revision)).openRevisionRequests, 0)
    const dismissed = await revisionSource()
    assert.equal(dismissed.contentHash, initial.contentHash)
    assert.equal((await reviewRecord(dismissed, await store.status(revision), db)).approvals, 1)

    roleDocument = JSON.stringify({ ...JSON.parse(initialRoles), 'approvals-required': 0 })
    const withThread = approved + '{>>@approver: Confirm the recovery case.<<}'
    await db.query('UPDATE "Notes" SET content=$2 WHERE shortid=$1', [revision, withThread])
    const published = await revisionSource()
    const { policySnapshot } = await pendingReviewSource(revision, db, { refreshPolicy: true })
    const candidate = server.applyRoles(published.spec, policySnapshot.roles).candidate
    await server.withTx(async client => {
      const intent = await require('./publication-intent').createIntent(client, { id: revision,
        namespace: published.namespace, publicationBody: published.body }, candidate, [], {})
      await client.query('UPDATE spec_board_publication_intents SET pr_number=73 WHERE id=$1', [intent.id])
      await client.query('UPDATE spec_board_state SET published_candidate_hash=$2,published_hash=$3 WHERE note_id=$1',
        [revision, candidate.hash, publishedHash(published.body)])
    }, db)
    const cleanup = await create(actor)
    const closedThread = withThread + '{>>%%resolved%%<<}'
    await db.query('UPDATE "Notes" SET content=$2 WHERE shortid=$1', [revision, closedThread])
    await dismiss(cleanup)
    assert.equal((await store.status(revision)).openRevisionRequests, 0,
      'closing a published inline thread allows dismissal of the last revision request on a zero-quorum spec')
    const kept = await create(actor)
    const changed = closedThread.replace('remains available', 'expires after recovery')
    await db.query('UPDATE "Notes" SET content=$2 WHERE shortid=$1', [revision, changed])
    await assert.rejects(dismiss(kept), { status: 409, code: 'review-source-changed' },
      'dismissing the last request must not publish other edits on a zero-quorum spec')
    const submitted = await create(actor)
    const operationId = crypto.randomUUID()
    await store.withPublicationLock(revision, lease => lease.transaction(async client => {
      const owner = { subject: '101', login: 'real-owner' }
      await store.prepareRevision(client, { noteId: revision, threadId: submitted.threadId, version: submitted.version,
        operationId, actor: owner, fingerprint: 'fixture', mutation: { content: changed } })
      await store.finishRevision(client, { noteId: revision, operationId, receipt: { contentHash: (await revisionSource()).contentHash } })
    }))
    await dismiss(kept)
    assert.equal((await store.status(revision)).openRevisionRequests, 0,
      'a separate dismissal does not undo the owner-confirmed revision')

    console.log('review server database tests passed')
  } finally {
    global.fetch = originalFetch
    if (db) await db.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin.end()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
