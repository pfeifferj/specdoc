'use strict'

const crypto = require('node:crypto')
const { esc } = require('./prosediff')

const TABLE_NAME = 'spec_board_admin_cli_grants'
const fields = ['noteId', 'operationId', 'namespace', 'expectedHash', 'expectedETag', 'contentHash', 'reason']
const hash = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex')
const fail = (status, code, message) => Object.assign(new Error(message), { status, code })
const digest = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value)
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const ttl = 600000
const interval = 5
const consentPath = '/admin/cli/authorize'
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' }

function proposalMetadata (input) {
  if (!exactKeys(input, fields) || typeof input.noteId !== 'string' ||
      !/^[A-Za-z0-9_-]{7,14}$/.test(input.noteId) || /[^A-Za-z0-9_-]/.test(input.noteId) ||
      typeof input.operationId !== 'string' || input.operationId.length !== 36 ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.operationId) ||
      typeof input.namespace !== 'string' || input.namespace.length > 256 ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.namespace) || /[^A-Za-z0-9_./-]/.test(input.namespace) ||
      input.namespace.split('/').some(part => part === '.' || part === '..') ||
      !digest(input.expectedHash) || !digest(input.contentHash) ||
      typeof input.expectedETag !== 'string' || input.expectedETag.length !== 66 || !/^"[a-f0-9]{64}"$/.test(input.expectedETag) ||
      typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 2000 || input.reason.includes('\0')) {
    throw fail(400, 'invalid_request', 'A fixed proposal, saved version and reason are required.')
  }
  return { ...Object.fromEntries(fields.map(key => [key, input[key]])),
    operationId: input.operationId.toLowerCase(), reason: input.reason.trim() }
}

function proposalHash (input) {
  const proposal = proposalMetadata(input)
  return hash(JSON.stringify(fields.map(key => proposal[key])))
}

async function migrate (db) {
  await db.query(`CREATE TABLE IF NOT EXISTS spec_board_admin_cli_grants (
    device_hash text PRIMARY KEY CHECK (device_hash ~ '^[a-f0-9]{64}$'),
    user_code_hash text NOT NULL UNIQUE CHECK (user_code_hash ~ '^[a-f0-9]{64}$'),
    proposal jsonb NOT NULL CHECK (jsonb_typeof(proposal) = 'object' AND NOT (proposal ? 'content')),
    request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','denied')),
    actor jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    next_poll_at timestamptz NOT NULL,
    CHECK (state <> 'approved' OR actor IS NOT NULL)
  )`)
  await db.query('CREATE INDEX IF NOT EXISTS spec_board_admin_cli_grants_expiry ON spec_board_admin_cli_grants (expires_at)')
}

function createAdminCliService (deps) {
  const db = deps.db || deps.pool
  const now = deps.now || Date.now
  const recentAdmin = who => who?.provider === 'github' && typeof who.subject === 'string' &&
    /^[1-9]\d{0,19}$/.test(who.subject) && !/\D/.test(who.subject) &&
    typeof who.login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(who.login) && !/[^A-Za-z0-9-]/.test(who.login) &&
    Number.isSafeInteger(who.authenticatedAt) && who.authenticatedAt > 0 && who.authenticatedAt <= now() &&
    now() - who.authenticatedAt < 3600000 && deps.isAdmin(who)

  function deviceHash (secret) {
    if (!digest(secret)) throw fail(401, 'authorization_required', 'The terminal authorization is required.')
    return hash(secret)
  }

  function bearer (req) {
    const authorization = req.headers?.authorization
    const match = typeof authorization === 'string' && authorization.length === 71 && /^Bearer ([a-f0-9]{64})$/i.exec(authorization)
    if (!match || !digest(match[1])) throw fail(401, 'authorization_required', 'The terminal authorization is required.')
    return match[1]
  }

  function normalizedCode (value) {
    if (typeof value !== 'string' || value.length > 12) throw fail(400, 'invalid_request', 'Enter the code shown in your terminal.')
    const code = value.trim().toUpperCase().replace('-', '')
    if (code.length !== 8 || !/^[BCDFGHJKLMNPQRSTVWXYZ23456789]{8}$/.test(code)) {
      throw fail(400, 'invalid_request', 'Enter the code shown in your terminal.')
    }
    return code
  }

  async function cleanup () {
    await db.query('DELETE FROM spec_board_admin_cli_grants WHERE expires_at <= $1', [new Date(now())])
  }

  async function start (input) {
    const proposal = proposalMetadata(input)
    let base
    try {
      base = new URL(deps.baseUrl || deps.origin)
      if (base.username || base.password || base.search || base.hash ||
          (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname)))) throw Error('Invalid origin')
    } catch (_) { throw fail(503, 'unavailable', 'The board authorization URL is unavailable.') }
    await cleanup()
    const alphabet = 'BCDFGHJKLMNPQRSTVWXYZ23456789'
    for (let attempt = 0; attempt < 4; attempt++) {
      const secret = crypto.randomBytes(32).toString('hex')
      const code = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('')
      const created = now()
      try {
        await db.query(`INSERT INTO spec_board_admin_cli_grants
          (device_hash,user_code_hash,proposal,request_hash,expires_at,next_poll_at)
          VALUES ($1,$2,$3,$4,$5,$6)`, [hash(secret), hash(code), proposal, proposalHash(proposal),
          new Date(created + ttl), new Date(created + interval * 1000)])
      } catch (error) {
        if (error.code === '23505') continue
        throw error
      }
      const userCode = code.slice(0, 4) + '-' + code.slice(4)
      const uri = new URL(consentPath, base)
      uri.searchParams.set('code', userCode)
      return { device_code: secret, user_code: userCode, verification_uri_complete: uri.href,
        expires_in: 600, interval }
    }
    throw fail(503, 'unavailable', 'A terminal authorization could not be created. Try again.')
  }

  async function findDevice (secret) {
    const { rows: [row] } = await db.query('SELECT * FROM spec_board_admin_cli_grants WHERE device_hash=$1', [deviceHash(secret)])
    return row
  }

  async function findCode (code) {
    const { rows: [row] } = await db.query('SELECT * FROM spec_board_admin_cli_grants WHERE user_code_hash=$1', [hash(normalizedCode(code))])
    if (!row || +new Date(row.expires_at) <= now()) throw fail(410, 'expired_token', 'This request expired. Start a new authorization in your terminal.')
    return row
  }

  async function authenticate (secret, input) {
    const proposal = proposalMetadata(input)
    const row = await findDevice(secret)
    if (!row || +new Date(row.expires_at) <= now()) throw fail(410, 'expired_token', 'The terminal authorization expired. Authorize the same proposal again.')
    if (row.state === 'denied') throw fail(403, 'access_denied', 'This terminal request was denied or cancelled.')
    if (row.state !== 'approved') throw fail(409, 'authorization_pending', 'Authorize this proposal in the browser first.')
    if (row.request_hash !== proposalHash(proposal)) throw fail(409, 'proposal_changed', 'This authorization belongs to a different proposal or saved version.')
    const who = row.actor
    if (!recentAdmin(who)) throw fail(403, 'access_denied', 'Recent administrator authorization is required.')
    if (deps.authorizeActor) await deps.authorizeActor(who)
    if (!recentAdmin(who) || +new Date(row.expires_at) <= now()) throw fail(410, 'expired_token', 'The terminal authorization expired. Authorize the same proposal again.')
    return { provider: who.provider, subject: who.subject, login: who.login, authenticatedAt: who.authenticatedAt }
  }

  async function status (secret) {
    const hashed = deviceHash(secret)
    const time = now()
    const { rows: [row] } = await db.query(`UPDATE spec_board_admin_cli_grants SET next_poll_at=$2
      WHERE device_hash=$1 AND next_poll_at <= $3 RETURNING *`, [hashed, new Date(time + interval * 1000), new Date(time)])
    if (!row) {
      const current = await findDevice(secret)
      if (!current || +new Date(current.expires_at) <= now()) return { state: 'expired', interval }
      throw fail(429, 'slow_down', 'Wait five seconds before checking this authorization again.')
    }
    if (+new Date(row.expires_at) <= now()) return { state: 'expired', interval }
    if (row.state !== 'approved') return { state: row.state, interval }
    if (!recentAdmin(row.actor)) return { state: 'denied', interval }
    if (deps.authorizeActor) await deps.authorizeActor(row.actor)
    if (!recentAdmin(row.actor) || +new Date(row.expires_at) <= now()) return { state: 'expired', interval }
    return { state: 'approved', interval, actor: { provider: row.actor.provider, subject: row.actor.subject, username: row.actor.login },
      authenticatedAt: row.actor.authenticatedAt, expiresAt: new Date(row.expires_at).toISOString() }
  }

  async function cancel (secret) {
    await db.query("UPDATE spec_board_admin_cli_grants SET state='denied' WHERE device_hash=$1", [deviceHash(secret)])
    return { cancelled: true, state: 'denied' }
  }

  async function jsonBody (req, limit) {
    if (String(req.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw fail(415, 'unsupported_media_type', 'Use application/json.')
    }
    let raw
    try { raw = await deps.readBody(req, limit) } catch (_) { throw fail(413, 'request_too_large', 'The request is too large or could not be read.') }
    try { return JSON.parse(raw) } catch (_) { throw fail(400, 'invalid_request', 'The request must contain valid JSON.') }
  }

  function send (res, statusCode, body) {
    res.writeHead(statusCode, { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...(statusCode === 429 ? { 'Retry-After': String(interval) } : {}) })
    res.end(JSON.stringify(body))
  }

  async function browser (req, res, url) {
    const who = deps.session(req)
    let code = url.searchParams.get('code') || ''
    let form, grant
    const destination = () => consentPath + (code ? '?' + new URLSearchParams({ code }) : '')
    const render = (statusCode, message = '', reauthenticate = false) => {
      const login = `<a href="/login?${esc(new URLSearchParams({ next: destination() }).toString())}" target="_blank" rel="noopener">Sign in again</a>`
      let body = '<h1>Authorize a terminal edit</h1>'
      if (message) body += `<p class="warn" role="alert">${esc(message)}</p>`
      if (reauthenticate) {
        body += `<p>Sign in as a board administrator in another tab, then return to this request. Code: <strong>${esc(code)}</strong>.</p><p>${login} <a href="${esc(destination())}">Return to this request</a></p>`
      } else if (grant) {
        const proposal = grant.proposal
        body += `<p>Signed in as <strong>${esc(who.login)}</strong>.</p><dl><dt>Code</dt><dd>${esc(code)}</dd><dt>Spec</dt><dd><a href="${esc(deps.noteUrl(proposal.noteId))}" target="_blank" rel="noopener">${esc(proposal.noteId)}</a></dd><dt>Project</dt><dd>${esc(proposal.namespace)}</dd><dt>Reason</dt><dd>${esc(proposal.reason)}</dd></dl>`
        if (grant.state === 'pending') {
          body += `<p>Check the exact diff in your terminal before authorizing. Confirm that this code, spec and reason match your request. This page does not show the proposed text.</p><p>Authorization covers this one fixed edit and expires within ten minutes. It does not grant general administrator access.</p><form method="post" action="${consentPath}"><input type="hidden" name="csrf" value="${esc(deps.csrfToken(who))}"><input type="hidden" name="code" value="${esc(code)}"><div class="form-actions"><button class="primary" name="action" value="authorize">Authorize terminal edit</button><button name="action" value="deny">Deny</button></div></form>`
        } else body += `<p>${grant.state === 'approved' ? 'This request is authorized. Return to your terminal to finish the edit.' : 'This request was denied or cancelled. The terminal cannot use it.'}</p>`
      } else {
        body += `<form method="get" action="${consentPath}"><label>Code from your terminal<input name="code" value="${esc(code)}" maxlength="9" required></label><button>Review request</button></form>`
      }
      res.writeHead(statusCode, { ...headers, 'Content-Type': 'text/html; charset=utf-8' })
      res.end(deps.basicPage('Authorize terminal edit', body, { page: 'changes', who, ns: grant?.proposal.namespace || '' }))
    }
    try {
      if (!['GET', 'POST'].includes(req.method)) throw fail(405, 'method_not_allowed', 'Method not allowed.')
      if (req.method === 'POST') {
        try { form = new URLSearchParams(await deps.readBody(req, 4096)) } catch (_) { throw fail(413, 'request_too_large', 'The request could not be read. Open the terminal link again.') }
        code = form.get('code') || ''
      }
      if (code) {
        try { code = normalizedCode(code) } catch (error) { code = ''; throw error }
        code = code.slice(0, 4) + '-' + code.slice(4)
      }
      if (!who && req.method === 'GET') { deps.startLogin(req, res, destination()); return }
      if (!recentAdmin(who)) { render(who ? 403 : 401, 'Recent board administrator sign-in is required.', true); return }
      if (deps.authorizeActor) await deps.authorizeActor(who)
      if (!recentAdmin(who)) { render(403, 'Your administrator sign-in expired.', true); return }
      if (!code && req.method === 'GET') { render(200); return }
      code = normalizedCode(code)
      code = code.slice(0, 4) + '-' + code.slice(4)
      grant = await findCode(code)
      if (req.method === 'GET') { render(200); return }
      if (form.get('csrf') !== deps.csrfToken(who)) { render(403, 'Your sign-in changed. Check the request and choose an action again.'); return }
      if (!['authorize', 'deny'].includes(form.get('action'))) throw fail(400, 'invalid_request', 'Choose Authorize terminal edit or Deny.')
      if (grant.state !== 'pending') { render(200); return }
      if (!recentAdmin(who)) { render(403, 'Your administrator sign-in expired.', true); return }
      const actor = { provider: who.provider, subject: who.subject, login: who.login, authenticatedAt: who.authenticatedAt }
      const expiry = Math.min(now() + ttl, actor.authenticatedAt + 3600000)
      const { rows: [decided] } = await db.query(`UPDATE spec_board_admin_cli_grants SET state=$2,actor=$3,expires_at=$4
        WHERE device_hash=$1 AND state='pending' AND expires_at>$5 RETURNING *`,
      [grant.device_hash, form.get('action') === 'authorize' ? 'approved' : 'denied', actor, new Date(expiry), new Date(now())])
      grant = decided || await findCode(code)
      render(200)
    } catch (error) {
      const statusCode = [400, 401, 403, 405, 410, 413, 429].includes(error.status) ? error.status : 503
      render(statusCode, statusCode === 503 ? 'This authorization could not be completed. Keep the terminal request and try again.' : error.message)
    }
  }

  async function handle (req, res, url) {
    const edit = /^\/api\/admin\/specs\/([A-Za-z0-9_-]{7,14})\/edit$/.exec(url.pathname)
    if (url.pathname === consentPath) { await browser(req, res, url); return true }
    if (!edit && !['/api/admin/edits/authorize', '/api/admin/edits/status', '/api/admin/edits/cancel'].includes(url.pathname)) return false
    try {
      if (req.method !== 'POST') throw fail(405, 'method_not_allowed', 'Use POST for this operation.')
      if (url.pathname.endsWith('/authorize')) send(res, 200, await start(await jsonBody(req, 16384)))
      else if (url.pathname.endsWith('/status')) send(res, 200, await status(bearer(req)))
      else if (url.pathname.endsWith('/cancel')) send(res, 200, await cancel(bearer(req)))
      else {
        const secret = bearer(req)
        const body = await jsonBody(req, 1000000)
        if (!exactKeys(body, ['operationId', 'namespace', 'expectedHash', 'expectedETag', 'content', 'reason']) ||
            typeof body.content !== 'string' || body.content.includes('\0')) throw fail(400, 'invalid_request', 'A fixed edit, reason and original saved version are required.')
        const content = body.content.replace(/\r\n?/g, '\n')
        const metadata = proposalMetadata({ noteId: edit[1], operationId: body.operationId, namespace: body.namespace,
          expectedHash: body.expectedHash, expectedETag: body.expectedETag, contentHash: hash(content), reason: body.reason })
        const who = await authenticate(secret, metadata)
        const draft = { operationId: metadata.operationId, namespace: metadata.namespace, expectedHash: metadata.expectedHash,
          expectedETag: metadata.expectedETag, content, reason: metadata.reason }
        send(res, 200, await deps.save(edit[1], draft, who, { authorize: () => authenticate(secret, metadata) }))
      }
    } catch (error) {
      const statusCode = [400, 401, 403, 404, 405, 409, 410, 412, 413, 415, 429].includes(error.status) ? error.status : 503
      send(res, statusCode, { code: typeof error.code === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(error.code) ? error.code : statusCode === 503 ? 'unavailable' : 'edit_refused',
        error: statusCode === 503 ? 'The request could not be completed. Retry the same proposal and operation.' : error.message })
    }
    return true
  }

  return { handle, authenticate, cleanup }
}

module.exports = { createAdminCliService, proposalMetadata, proposalHash, migrate, TABLE_NAME }
