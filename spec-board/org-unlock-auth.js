'use strict'

const { createOrgInstallation, numericId, same } = require('./org-installation')
const permissions = Object.freeze({ members: 'read', metadata: 'read' })
const invalid = () => new Error('SPEC_UNLOCK_ORGS is invalid')
const unavailable = () => new Error('GitHub organization membership could not be verified')
const id = value => typeof value === 'string' && /^[1-9]\d*$/.test(value) && numericId(Number(value))
const repository = value => typeof value === 'string' && value.length <= 200 &&
  /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(value) && !['.', '..'].includes(value.split('/')[1])

function parseUnlockOrgs (raw, namespaces) {
  const policies = new Map()
  if (raw === undefined || raw === '') return policies
  if (typeof raw !== 'string') throw invalid()
  let entries
  try { entries = JSON.parse(raw) } catch { throw invalid() }
  if (!Array.isArray(entries)) throw invalid()
  const allowed = new Set(namespaces.map(ns => ns.toLowerCase()))
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2 ||
        !repository(entry.namespace) || !id(entry.organizationId)) throw invalid()
    const key = entry.namespace.toLowerCase()
    if (!allowed.has(key) || policies.has(key)) throw invalid()
    policies.set(key, Object.freeze(entry))
  }
  return policies
}

function createUnlockAuth (options) {
  const grant = createOrgInstallation(options, { permissions, failure: unavailable })
  return async (policy, who) => {
    if (!repository(policy?.namespace) || !id(policy.organizationId) || !id(who?.subject) ||
        who.provider !== 'github' ||
        typeof who.login !== 'string' || !/^[\w-]{1,39}$/.test(who.login)) return false
    const owner = policy.namespace.split('/')[0]
    let token
    try { token = await grant(policy) } catch { throw unavailable() }
    let membership
    try {
      membership = await options.github('GET', `/orgs/${owner}/memberships/${encodeURIComponent(who.login)}`, null, token)
    } catch (error) {
      if (error?.status === 404) return false
      throw unavailable()
    }
    const user = membership?.user
    const org = membership?.organization
    if (!numericId(user?.id) || String(user.id) !== who.subject || user.type !== 'User' || !same(user.login, who.login) ||
        !numericId(org?.id) || String(org.id) !== policy.organizationId || !same(org.login, owner) ||
        !['active', 'pending'].includes(membership.state) ||
        !['admin', 'member', 'billing_manager'].includes(membership.role)) throw unavailable()
    return membership.state === 'active' && ['member', 'admin'].includes(membership.role)
  }
}

module.exports = { parseUnlockOrgs, createUnlockAuth }
