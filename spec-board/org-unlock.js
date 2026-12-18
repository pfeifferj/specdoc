'use strict'

const { randomUUID } = require('node:crypto')
const { boardQuery } = require('./admin-edit')
const { esc } = require('./prosediff')
const { subject } = require('./security-identities')

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' }
const fail = (status, message) => Object.assign(new Error(message), { status, expose: true })
const stale = () => fail(412, 'The spec or its lock changed. Return to the board and check the current version.')

// The board can record an approval even when an owner has already locked a
// note. Only release locks that actually displaced a public editing mode.
function approvalLockId (spec, state) {
  if (spec.permission !== 'locked' || !state?.locked_at || state.permission_intent || state.superseded_at ||
      state.namespace !== spec.namespace || ![null, 'freely', 'editable'].includes(state.prelock_permission) ||
      typeof state.permission_lock_id !== 'string' || !uuid.test(state.permission_lock_id)) return null
  return state.permission_lock_id
}

function recent (who) {
  const now = Date.now()
  return who?.provider === 'github' && typeof who.subject === 'string' && subject(who.subject) &&
    typeof who.login === 'string' && /^[\w-]{1,39}$/.test(who.login) &&
    Number.isFinite(who.authenticatedAt) && who.authenticatedAt <= now && now - who.authenticatedAt < 3600000
}

function createOrgUnlockService (deps) {
  async function sourceFor (id) {
    const source = await deps.currentSource(id)
    if (!source?.public || source.id !== id || source.retired) throw fail(404, 'Spec unavailable.')
    const policy = deps.policies.get(source.namespace.toLowerCase())
    if (!policy) throw fail(404, 'Organization unlocks are disabled for this project.')
    if (source.permission !== 'locked' || !uuid.test(source.approvalLockId) ||
        !/^[a-f0-9]{64}$/.test(source.contentHash)) {
      throw fail(409, 'This spec has no approval lock that organization members can release.')
    }
    return { source, policy }
  }

  async function authorize (who, policy) {
    await deps.authorizeActor(who)
    let allowed
    try { allowed = await deps.isMember(policy, who) } catch {
      throw fail(503, 'GitHub membership could not be verified. Try again later.')
    }
    if (allowed !== true) throw fail(403, 'Only active members of the project’s GitHub organization can unlock this spec.')
  }

  async function unlock (who, id, form) {
    const { source, policy } = await sourceFor(id)
    if (form.get('namespace') !== source.namespace || form.get('organizationId') !== policy.organizationId ||
        form.get('expectedLockId') !== source.approvalLockId || form.get('expectedHash') !== source.contentHash) throw stale()
    // Never hold the publication lock across a GitHub round trip. Membership
    // is checked on each submission, even if the confirmation page is cached.
    await authorize(who, policy)
    return deps.withPublicationLock(id, async () => {
      const { source: current } = await sourceFor(id)
      if (current.namespace !== source.namespace || current.contentHash !== source.contentHash ||
          current.approvalLockId !== source.approvalLockId) throw stale()
      await deps.authorizeActor(who)
      if (!recent(who)) throw fail(403, 'Sign in again before unlocking the spec.')
      const mutation = { operation: 'permission', operationId: randomUUID(), noteId: id,
        expectedHash: current.contentHash, expectedPermission: 'locked', expectedLockId: current.approvalLockId,
        permission: 'editable' }
      let result
      try { result = await deps.mutateEditor(mutation) } catch (error) {
        if (error.status === 409) throw fail(409, 'Close any open editor tabs for this spec and try again after pending saves finish.')
        if (error.status === 412) throw stale()
        throw error
      }
      if (result?.noteId === id && result.superseded === true) {
        await deps.forgetLock(id, current.approvalLockId)
        throw stale()
      }
      if (result?.noteId !== id || result.permission !== 'editable' || result.lockId !== null ||
          result.contentHash !== current.contentHash || result.applied !== true) {
        throw fail(503, 'The editor did not confirm the unlock. Check the spec before retrying.')
      }
      await deps.forgetLock(id, current.approvalLockId)
      return current
    })
  }

  async function handle (req, res, url, id) {
    const who = deps.session(req)
    const query = boardQuery(url.searchParams.get('nextQuery'))
    const destination = url.pathname + (query ? '?' + new URLSearchParams({ nextQuery: query }) : '')
    const board = (query ? '/?' + query : '/') + '#spec-' + encodeURIComponent(id)
    const back = '<a href="' + esc(board) + '">Back to board</a>'
    const render = (status, body) => {
      res.writeHead(status, headers)
      res.end(deps.basicPage('Unlock spec', '<h1>Unlock spec</h1>' + body, { page: 'board-prose', who }))
    }
    if (req.method !== 'GET' && req.method !== 'POST') return render(405, '<p>Method not allowed.</p>')
    if (!recent(who)) {
      if (req.method === 'GET') return deps.startLogin(req, res, destination)
      return render(403, '<p>Sign in again and open a new unlock request.</p>' + back)
    }
    try {
      if (req.method === 'POST') {
        const form = new URLSearchParams(await deps.readBody(req, 2048))
        const keys = ['csrf', 'action', 'expectedHash', 'expectedLockId', 'namespace', 'organizationId']
        if (form.get('csrf') !== deps.csrfToken(who)) throw fail(403, 'Invalid form token. Reload the page.')
        if (form.get('action') !== 'unlock' || form.size !== keys.length || !keys.every(key => form.has(key))) {
          throw fail(400, 'Invalid unlock request. Reload the page.')
        }
        const source = await unlock(who, id, form)
        return render(200, `<p>Signed-in users can now edit <a href="${esc(source.url)}">${esc(source.title)}</a>.</p>${back}`)
      }
      const { source, policy } = await sourceFor(id)
      await authorize(who, policy)
      const fields = { csrf: deps.csrfToken(who), namespace: source.namespace, organizationId: policy.organizationId,
        expectedHash: source.contentHash, expectedLockId: source.approvalLockId }
      const hidden = Object.entries(fields).map(([key, value]) => `<input type="hidden" name="${key}" value="${esc(value)}">`).join('')
      render(200, `<p><strong>${esc(source.title)}</strong> in ${esc(source.namespace)}</p>
        <p>Unlocking lets all signed-in users edit this spec, including people outside ${esc(source.namespace.split('/')[0])}.
        The current text, owner and approvals stay unchanged. Edits follow the normal review process.</p>
        <p>Close open editor tabs for this spec before unlocking it.</p>
        <form method="post" action="${esc(destination)}" data-guard>${hidden}
          <div class="form-actions"><button class="primary" name="action" value="unlock">Unlock spec</button>${back}</div>
        </form>`)
    } catch (error) {
      const status = [400, 403, 404, 409, 412, 429].includes(error.status) ? error.status : 503
      const message = error.expose ? error.message : status === 403 ? 'This action is restricted.'
        : status === 409 ? 'Review or publication is busy. Try again shortly.'
          : 'The unlock could not be confirmed. Check the spec before retrying.'
      render(status, `<p role="alert">${esc(message)}</p>${back}`)
    }
  }
  return { handle }
}

module.exports = { approvalLockId, createOrgUnlockService }
