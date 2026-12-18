'use strict'

const { createOrgInstallation, numericId, same } = require('./org-installation')
const permissions = Object.freeze({ members: 'read', pull_requests: 'write', metadata: 'read' })

function failure (code) {
  return Object.assign(new Error('PR intake authentication could not be verified'), { code: `intake.${code}` })
}

async function verifyBot ({ request, app, policy, token }) {
  const login = `${app.slug}[bot]`
  const bot = await request('GET', `/users/${encodeURIComponent(login)}`, null, token)
  if (bot?.type !== 'Bot' || !numericId(bot.id) || String(bot.id) !== policy.botId ||
      !same(bot.login, login)) throw failure('bot_identity')
}

function createPrIntakeAuth (options) {
  const grant = createOrgInstallation(options, { permissions, failure, verify: verifyBot })
  return async (policy, assertActive) => ({ token: await grant(policy, assertActive), botId: policy.botId })
}

module.exports = { createPrIntakeAuth }
