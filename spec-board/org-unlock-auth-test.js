'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { parseUnlockOrgs, createUnlockAuth } = require('./org-unlock-auth')

const policy = { namespace: 'Team/Specs', organizationId: '33' }
const who = { provider: 'github', subject: '55', login: 'Test-Author' }
const unavailable = { message: 'GitHub organization membership could not be verified' }
const membershipPath = '/orgs/Team/memberships/Test-Author'

function fixture (options = {}) {
  const org = { id: 33, login: 'team', type: 'Organization' }
  const state = {
    time: Date.parse('2026-12-10T12:00:00Z'),
    app: { id: 11, slug: 'sample-app' },
    installation: { id: 22, app_id: 11, suspended_at: null, account: { ...org }, permissions: { members: 'read' } },
    grant: { token: 'fixture-grant', expires_at: '2026-12-10T13:00:00Z',
      permissions: { members: 'read', metadata: 'read' },
      repositories: [{ id: 44, full_name: 'team/specs', owner: { ...org } }] },
    membership: { state: 'active', role: 'member', user: { type: 'User', login: 'test-author', id: 55 },
      organization: { id: 33, login: 'team' } }
  }
  const calls = []
  async function github (method, path, body, token) {
    calls.push({ method, path, body, token })
    if (path === state.failedPath) throw Object.assign(new Error('Private upstream detail'), { status: state.status })
    if (path === '/app') return state.app
    if (path === '/repos/Team/Specs/installation') return state.installation
    if (path === '/app/installations/22/access_tokens') return state.grant
    if (path === membershipPath) return state.membership
    throw new Error('Unexpected request')
  }
  const check = createUnlockAuth({ github, jwt: () => 'fixture-jwt', appId: '11', enabled: true,
    now: () => state.time, ...options })
  return { calls, state, check: (actor = who, target = policy) => check(target, actor) }
}

test('unlock policy is opt-in and keyed by the configured namespace without regard to case', () => {
  const namespaces = ['team/specs', 'team/api']
  for (const raw of [undefined, '', '[]']) assert.equal(parseUnlockOrgs(raw, namespaces).size, 0)
  const entries = [policy, { ...policy, namespace: 'team/api' }]
  const configured = parseUnlockOrgs(JSON.stringify(entries), namespaces)
  assert.deepEqual([...configured.keys()], namespaces)
  assert.deepEqual(configured.get('team/specs'), policy)
  assert.ok(Object.isFrozen(configured.get('team/specs')))
})

test('invalid or ambiguous configuration fails at startup without echoing the input', () => {
  const invalid = [null, [], '{}', 'null', 'bad input', '[null]', '[{"namespace":"team/specs"}]',
    JSON.stringify([{ ...policy, extra: 'private' }]),
    JSON.stringify([policy, { ...policy, namespace: 'team/SPECS' }]),
    JSON.stringify([{ ...policy, namespace: 'other/specs' }])]
  for (const organizationId of [33, null, false, '0', '-2', '01', '1e2', ' 33', '9007199254740992']) {
    invalid.push(JSON.stringify([{ ...policy, organizationId }]))
  }
  for (const namespace of ['team/..', 'team/.', 'team/../repo', 'team/repo?x', 'team/abc#1', 'x', 'team/', null]) {
    invalid.push(JSON.stringify([{ ...policy, namespace }]))
  }
  for (const raw of invalid) assert.throws(() => parseUnlockOrgs(raw, ['team/specs', 'team/..', 'team/.', 'team/../repo',
    'team/repo?x', 'team/abc#1', 'x', 'team/']), { message: 'SPEC_UNLOCK_ORGS is invalid' })
})

test('a read-only grant on one repository checks private membership afresh before every unlock', async () => {
  const f = fixture()
  assert.equal(await f.check(), true)
  assert.deepEqual(f.calls, [
    { method: 'GET', path: '/app', body: null, token: 'fixture-jwt' },
    { method: 'GET', path: '/repos/Team/Specs/installation', body: null, token: 'fixture-jwt' },
    { method: 'POST', path: '/app/installations/22/access_tokens', token: 'fixture-jwt',
      body: { repositories: ['Specs'], permissions: { members: 'read', metadata: 'read' } } },
    { method: 'GET', path: membershipPath, body: null, token: 'fixture-grant' }
  ])
  f.state.membership.role = 'admin'
  assert.equal(await f.check(), true)
  f.state.membership.state = 'pending'
  assert.equal(await f.check(), false)
  f.state.membership.state = 'active'
  f.state.membership.role = 'billing_manager'
  assert.equal(await f.check(), false)
  f.state.failedPath = membershipPath
  f.state.status = 404
  assert.equal(await f.check(), false)
  assert.deepEqual(f.calls.slice(4), Array(4).fill(f.calls[3]))
})

test('only valid GitHub accounts and complete policies can start a membership check', async () => {
  const f = fixture()
  for (const actor of [null, {}, { ...who, provider: undefined }, { ...who, provider: 'local' }, { ...who, subject: 55 },
    { ...who, subject: '0' }, { ...who, login: '' }, { ...who, login: '../test' }, { ...who, login: 'app[bot]' }]) {
    assert.equal(await f.check(actor), false)
  }
  for (const target of [null, {}, { ...policy, namespace: 'test/../specs' }, { ...policy, organizationId: 33 }]) {
    assert.equal(await f.check(who, target), false)
  }
  assert.equal(f.calls.length, 0)
})

test('membership claims must bind the account and the organization to their numeric IDs and logins', async () => {
  for (const change of [
    { user: null }, { user: { id: 98 } }, { user: { id: '55' } }, { user: { type: 'Bot' } },
    { user: { login: 'other' } }, { organization: null }, { organization: { login: 'other' } },
    { organization: { id: '33' } }, { organization: { id: 99 } }, { role: 'unknown' }, { state: 'unknown' }
  ]) {
    const f = fixture()
    for (const [key, value] of Object.entries(change)) {
      f.state.membership[key] = value && typeof value === 'object' ? { ...f.state.membership[key], ...value } : value
    }
    await assert.rejects(f.check(), unavailable)
  }
})

test('missing credentials and malformed or overly broad grants cannot authorize membership', async () => {
  for (const options of [{ enabled: false }, { appId: '' }, { jwt: () => null }, { jwt: () => { throw new Error('private') } }]) {
    const f = fixture(options)
    await assert.rejects(f.check(), unavailable)
    assert.deepEqual(f.calls, [])
  }
  for (const change of [
    s => { s.app.id++ }, s => { s.installation.account.id++ }, s => { s.installation.suspended_at = 'yesterday' },
    s => { delete s.installation.permissions.members }, s => { s.grant.permissions.pull_requests = 'write' },
    s => { s.grant.permissions.members = 'write' }, s => { s.grant.repositories[0].owner.id++ },
    s => { s.grant.repositories[0].full_name = 'team/other' }, s => { s.grant.token = '' }
  ]) {
    const f = fixture()
    change(f.state)
    await assert.rejects(f.check(), unavailable)
    assert.ok(!f.calls.some(call => call.path === membershipPath))
  }
})

test('a missing membership is a denial, while service failures give a generic unavailable result', async () => {
  for (const path of ['/app', '/repos/Team/Specs/installation', '/app/installations/22/access_tokens', membershipPath]) {
    for (const status of [401, 403, 404, 429, 503, undefined]) {
      const f = fixture()
      Object.assign(f.state, { failedPath: path, status })
      if (path === membershipPath && status === 404) assert.equal(await f.check(), false)
      else await assert.rejects(f.check(), unavailable)
      assert.equal(f.calls.at(-1).path, path)
      assert.equal(f.calls.filter(c => c.path === path).length, 1)
    }
  }
})

test('the installation is rechecked before a cached token expires and cannot move to another owner', async () => {
  const f = fixture()
  f.state.installation.permissions.members = 'write'
  assert.equal(await f.check(), true)
  await assert.rejects(f.check(who, { ...policy, organizationId: '99' }), unavailable)
  f.state.time += 300000
  f.state.installation.account.id = 99
  await assert.rejects(f.check(), unavailable)
  assert.equal(f.calls.filter(c => c.path === membershipPath).length, 1)
})
