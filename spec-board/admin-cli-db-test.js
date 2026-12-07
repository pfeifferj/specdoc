'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { test } = require('node:test')
const { Pool } = require('pg')
const { createAdminCliService, migrate, proposalMetadata, proposalHash } = require('./admin-cli')

const connectionString = process.env.AUDIT_TEST_DATABASE_URL
if (!connectionString) throw new Error('AUDIT_TEST_DATABASE_URL must point to an explicit disposable PostgreSQL test database')
const hash = value => crypto.createHash('sha256').update(value).digest('hex')

test('administrator CLI grants with PostgreSQL role separation', async t => {
  const suffix = crypto.randomBytes(8).toString('hex')
  const schema = `admin_cli_${suffix}`
  const migrator = `admin_cli_migrate_${suffix}`
  const runtime = `admin_cli_runtime_${suffix}`
  const admin = new Pool({ connectionString, max: 1 })
  let migration, serviceDb
  let clock = Date.now()
  const source = 'source content must never be stored in a terminal authorization'
  const state = { beforeSave: null, accepted: [], suspended: new Set() }
  const actor = subject => ({ provider: 'github', subject, login: `admin-${subject}`, authenticatedAt: clock - 1000 })
  const csrf = who => `csrf:${who.subject}:${who.authenticatedAt}`
  const metadata = () => proposalMetadata({ noteId: 'note12345', operationId: crypto.randomUUID(), namespace: 'example/specs',
    expectedHash: hash('before'), expectedETag: '"' + hash('saved version') + '"', contentHash: hash(source), reason: 'Correct the agreed requirement.' })
  let service

  async function call (pathname, { who = null, body, secret, method = 'POST' } = {}) {
    const req = { method, who, raw: typeof body === 'string' ? body : JSON.stringify(body || {}),
      headers: { 'content-type': 'application/json', ...(secret ? { authorization: 'Bearer ' + secret } : {}) } }
    const res = { writeHead (status, headers) { this.status = status; this.headers = headers; return this }, end (body) { this.body = body } }
    assert.equal(await service.handle(req, res, new URL(pathname, 'https://board.example')), true)
    if (res.headers['Content-Type'].startsWith('application/json')) res.data = JSON.parse(res.body)
    return res
  }

  async function start (proposal = metadata()) {
    const response = await call('/api/admin/edits/authorize', { body: proposal })
    assert.equal(response.status, 200, response.body)
    return { proposal, grant: response.data }
  }

  async function decide (grant, who, action = 'authorize') {
    return call('/admin/cli/authorize', { who, body: new URLSearchParams({ code: grant.user_code, csrf: csrf(who), action }).toString() })
  }

  async function row (grant) {
    return (await serviceDb.query('SELECT * FROM spec_board_admin_cli_grants WHERE device_hash=$1', [hash(grant.device_code)])).rows[0]
  }

  const editBody = proposal => ({ operationId: proposal.operationId, namespace: proposal.namespace,
    expectedHash: proposal.expectedHash, expectedETag: proposal.expectedETag, content: source, reason: proposal.reason })

  try {
    for (const role of [migrator, runtime]) await admin.query(`CREATE ROLE ${role}`)
    await admin.query(`CREATE SCHEMA ${schema} AUTHORIZATION ${migrator}`)
    migration = new Pool({ connectionString, options: `-c role=${migrator} -c search_path=${schema}`, max: 2 })
    await migrate(migration)
    await migrate(migration)
    await migration.query(`GRANT USAGE ON SCHEMA ${schema} TO ${runtime}`)
    await migration.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON spec_board_admin_cli_grants TO ${runtime}`)
    serviceDb = new Pool({ connectionString, options: `-c role=${runtime} -c search_path=${schema}`, max: 4 })
    service = createAdminCliService({ pool: serviceDb, now: () => clock, baseUrl: 'https://board.example',
      session: req => req.who, isAdmin: who => ['42', '43'].includes(who.subject), csrfToken: csrf,
      readBody: async req => req.raw, basicPage: (_title, body) => body,
      startLogin: (_req, res, destination) => res.writeHead(302, { location: '/login?next=' + encodeURIComponent(destination) }).end(''),
      noteUrl: id => 'https://editor.example/' + id,
      authorizeActor: async who => {
        if (state.suspended.has(who.subject)) throw Object.assign(new Error('Suspended account'), { status: 403 })
      },
      save: async (noteId, draft, who, { authorize }) => {
        if (state.beforeSave) await state.beforeSave()
        await authorize()
        state.accepted.push({ noteId, draft, who })
        return { accepted: true }
      }
    })

    await t.test('runtime uses grants without schema ownership and stores only hashed secrets and proposal metadata', async () => {
      const { proposal, grant } = await start()
      const stored = await row(grant)
      assert.equal(stored.device_hash, hash(grant.device_code))
      assert.equal(stored.user_code_hash, hash(grant.user_code.replace('-', '')))
      assert.equal(stored.request_hash, proposalHash(proposal))
      assert.deepEqual(stored.proposal, proposal)
      assert.equal(stored.actor, null)
      const serialized = JSON.stringify(stored)
      for (const absent of [grant.device_code, grant.user_code, source]) assert.equal(serialized.includes(absent), false)
      assert.equal(Object.hasOwn(stored.proposal, 'content'), false)
      const { rows: [owner] } = await serviceDb.query(`SELECT current_user,pg_get_userbyid(relowner) AS owner
        FROM pg_class WHERE oid='spec_board_admin_cli_grants'::regclass`)
      assert.equal(owner.current_user, runtime)
      assert.equal(owner.owner, migrator)
      await assert.rejects(serviceDb.query('CREATE TABLE forbidden_creation (id integer)'), { code: '42501' })
      await assert.rejects(serviceDb.query('ALTER TABLE spec_board_admin_cli_grants ADD COLUMN forbidden text'), { code: '42501' })
      await assert.rejects(serviceDb.query(`UPDATE spec_board_admin_cli_grants SET proposal=proposal || $1::jsonb
        WHERE device_hash=$2`, [JSON.stringify({ content: source }), stored.device_hash]), { code: '23514' })
    })

    await t.test('concurrent consent and denial choose one durable decision and retries cannot replace its actor', async () => {
      const { grant } = await start()
      const first = actor('42'), other = actor('43')
      const responses = await Promise.all([decide(grant, first), decide(grant, other, 'deny')])
      for (const response of responses) assert.equal(response.status, 200, response.body)
      const decided = await row(grant)
      assert.ok(['approved', 'denied'].includes(decided.state))
      assert.deepEqual(decided.actor, decided.state === 'approved' ? first : other)
      await decide(grant, first, 'deny')
      await decide(grant, other)
      assert.deepEqual(await row(grant), decided)
    })

    await t.test('matching retries reuse consent while another operation, target, payload or actor cannot replace it', async () => {
      const { proposal, grant } = await start()
      const who = actor('42')
      assert.equal((await decide(grant, who)).status, 200)
      const decided = await row(grant)
      assert.deepEqual(await service.authenticate(grant.device_code, proposal), who)
      assert.deepEqual(await service.authenticate(grant.device_code, proposal), who)
      for (const changes of [{ noteId: 'other1234' }, { operationId: crypto.randomUUID() }, { contentHash: hash('different text') },
        { reason: 'Another reason' }, { expectedHash: hash('another source') }, { namespace: 'other/specs' }]) {
        await assert.rejects(service.authenticate(grant.device_code, { ...proposal, ...changes }), { status: 409, code: 'proposal_changed' })
      }
      await decide(grant, actor('43'))
      assert.deepEqual(await row(grant), decided)
      assert.deepEqual(await service.authenticate(grant.device_code, proposal), who)
    })

    await t.test('cancellation or expiry while waiting for publication prevents admission to the editor', async () => {
      for (const mode of ['cancel', 'expire']) {
        const { proposal, grant } = await start()
        assert.equal((await decide(grant, actor('42'))).status, 200)
        const before = state.accepted.length
        state.beforeSave = async () => {
          if (mode === 'expire') clock += 600001
          else assert.equal((await call('/api/admin/edits/cancel', { secret: grant.device_code })).status, 200)
        }
        try {
          const refused = await call('/api/admin/specs/note12345/edit', { secret: grant.device_code, body: editBody(proposal) })
          assert.equal(refused.status, mode === 'cancel' ? 403 : 410, refused.body)
          assert.equal(state.accepted.length, before)
        } finally { state.beforeSave = null }
      }
    })

    await t.test('current administrator moderation is checked again before editor admission', async () => {
      const { proposal, grant } = await start()
      assert.equal((await decide(grant, actor('42'))).status, 200)
      const before = state.accepted.length
      state.beforeSave = async () => { state.suspended.add('42') }
      try {
        const refused = await call('/api/admin/specs/note12345/edit', { secret: grant.device_code, body: editBody(proposal) })
        assert.equal(refused.status, 403, refused.body)
        assert.equal(state.accepted.length, before)
      } finally { state.beforeSave = null; state.suspended.clear() }
    })

    await t.test('concurrent polls consume one interval and expired or cancelled grants never report approval', async () => {
      const { grant } = await start()
      assert.equal((await call('/api/admin/edits/status', { secret: grant.device_code })).status, 429)
      clock += 5001
      const polled = await Promise.all([call('/api/admin/edits/status', { secret: grant.device_code }),
        call('/api/admin/edits/status', { secret: grant.device_code })])
      assert.deepEqual(polled.map(response => response.status).sort(), [200, 429])
      assert.equal((await decide(grant, actor('42'))).status, 200)
      await call('/api/admin/edits/cancel', { secret: grant.device_code })
      clock += 5001
      assert.equal((await call('/api/admin/edits/status', { secret: grant.device_code })).data.state, 'denied')
      clock += 600001
      assert.equal((await call('/api/admin/edits/status', { secret: grant.device_code })).data.state, 'expired')
    })

    await t.test('cleanup removes expired grants while preserving current proposal metadata', async () => {
      const { grant } = await start()
      await service.cleanup()
      assert.ok(await row(grant))
      assert.equal((await serviceDb.query('SELECT count(*)::integer AS count FROM spec_board_admin_cli_grants WHERE expires_at <= $1', [new Date(clock)])).rows[0].count, 0)
      clock += 600001
      await service.cleanup()
      assert.equal((await serviceDb.query('SELECT count(*)::integer AS count FROM spec_board_admin_cli_grants')).rows[0].count, 0)
    })
  } finally {
    if (serviceDb) await serviceDb.end()
    if (migration) await migration.end()
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    for (const role of [runtime, migrator]) await admin.query(`DROP ROLE IF EXISTS ${role}`)
    await admin.end()
  }
})
