'use strict'

const numericId = value => Number.isSafeInteger(value) && value > 0
const same = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase()

// Keep installation credentials separate for each operation's permission set.
// A cached grant says nothing about a user's current organization membership.
function createOrgInstallation ({ github, jwt, appId, enabled, now = Date.now }, { permissions, failure, verify }) {
  const tokens = new Map()
  let identity = null

  async function appIdentity (request) {
    if (identity && now() < identity.until) return identity
    const assertion = jwt()
    if (typeof assertion !== 'string' || !assertion) throw failure('credentials')
    const app = await request('GET', '/app', null, assertion)
    if (!numericId(app?.id) || (String(app.id) !== String(appId) && app.client_id !== appId) ||
        typeof app.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(app.slug)) throw failure('app_identity')
    identity = { appId: app.id, slug: app.slug, until: now() + 300000 }
    return identity
  }

  return async function authenticate (policy, assertActive = () => {}) {
    const request = (...args) => { assertActive(); return github(...args) }
    assertActive()
    if (!enabled) throw failure('credentials')
    if (typeof appId !== 'string' || !/^[A-Za-z0-9.]{1,100}$/.test(appId)) throw failure('app_identity')
    const app = await appIdentity(request)
    const key = `${policy.namespace}:${policy.organizationId}:${policy.botId}`
    const cached = tokens.get(key)
    if (cached && now() < cached.until) return cached.token

    const [owner, repository] = policy.namespace.split('/')
    const assertion = jwt()
    if (typeof assertion !== 'string' || !assertion) throw failure('credentials')
    const installation = await request('GET', `/repos/${policy.namespace}/installation`, null, assertion)
    if (!numericId(installation?.id) || installation.app_id !== app.appId || installation.suspended_at !== null ||
        installation.account?.type !== 'Organization' || !numericId(installation.account.id) ||
        String(installation.account.id) !== policy.organizationId || !same(installation.account.login, owner)) {
      throw failure('installation_identity')
    }
    for (const [name, level] of Object.entries(permissions)) {
      if (name === 'metadata') continue
      const access = installation.permissions?.[name]
      if (access !== level && !(level === 'read' && access === 'write')) throw failure('installation_permissions')
    }
    const grant = await request('POST', `/app/installations/${installation.id}/access_tokens`, {
      repositories: [repository], permissions
    }, assertion)
    if (!grant?.permissions || Object.keys(grant.permissions).length !== Object.keys(permissions).length ||
        Object.entries(permissions).some(([name, value]) => grant.permissions[name] !== value)) throw failure('token_permissions')
    const repos = grant.repositories
    if (!Array.isArray(repos) || repos.length !== 1 || !numericId(repos[0]?.id) || !same(repos[0].full_name, policy.namespace) ||
        repos[0].owner?.type !== 'Organization' || !numericId(repos[0].owner.id) || String(repos[0].owner.id) !== policy.organizationId ||
        !same(repos[0].owner?.login, owner)) throw failure('token_repositories')
    const expires = Date.parse(grant.expires_at)
    if (typeof grant.token !== 'string' || !grant.token || !Number.isFinite(expires) || expires <= now() + 60000) throw failure('token_expiry')
    if (verify) await verify({ request, app, policy, token: grant.token })
    tokens.set(key, { token: grant.token, until: Math.min(expires - 60000, now() + 300000) })
    return grant.token
  }
}

module.exports = { createOrgInstallation, numericId, same }
