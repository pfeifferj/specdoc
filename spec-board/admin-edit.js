'use strict'

const crypto = require('crypto')
const { esc, wordDiff, diffHtml } = require('./prosediff')

const hash = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex')
const fail = (status, message) => Object.assign(new Error(message), { status })
const uuid = value => typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
const digest = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value)
const guard = value => typeof value === 'string' && value.length === 66 && /^"[a-f0-9]{64}"$/.test(value)
const hidden = (name, value) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' }

function boardQuery (raw) {
  // Allow space for filters after a fully escaped board search.
  const input = new URLSearchParams(String(raw || '').slice(0, 4096))
  const output = new URLSearchParams()
  for (const key of ['ns', 'q', 'milestone', 'implementer', 'stage', 'person', 'chips', 'layout', 'implemented']) {
    const value = input.get(key)
    if (value) output.set(key, value.slice(0, 500))
  }
  const implementation = input.get('implementation')
  if (implementation === 'ready' || implementation === 'waiting') output.set('implementation', implementation)
  return output.toString()
}

function createAdminEditService (deps) {
  const recentAdmin = who => who?.provider === 'github' && typeof who.subject === 'string' &&
    /^[1-9]\d{0,19}$/.test(who.subject) && !/\D/.test(who.subject) &&
    typeof who.login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(who.login) && !/[^A-Za-z0-9-]/.test(who.login) &&
    Number.isFinite(who.authenticatedAt) && who.authenticatedAt > 0 && who.authenticatedAt <= Date.now() &&
    Date.now() - who.authenticatedAt < 3600000 && deps.isAdmin(who)

  async function sourceFor (noteId) {
    const source = await deps.currentSource(noteId)
    if (!source || source.id !== noteId || source.public === false) throw fail(404, 'This spec is no longer publicly available.')
    if (source.permission !== 'locked') throw Object.assign(fail(409, 'This spec is not locked. Use its normal editor.'), { sourceUnavailable: true })
    if (typeof source.content !== 'string' || !guard(source.etag) || !digest(source.contentHash) ||
        hash(source.content) !== source.contentHash || typeof source.namespace !== 'string') {
      throw fail(503, 'The saved source could not be read. Try again.')
    }
    return source
  }

  function validateDraft (draft) {
    if (!draft || typeof draft.content !== 'string' || typeof draft.reason !== 'string' ||
        !uuid(draft.operationId) || !guard(draft.expectedETag) || !digest(draft.expectedHash) ||
        typeof draft.namespace !== 'string' ||
        !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(draft.namespace) || /[^A-Za-z0-9_./-]/.test(draft.namespace) ||
        draft.content.includes('\u0000') || draft.content.includes('\r')) {
      throw fail(400, 'The edit request is incomplete or invalid. Open the current source and compare your draft.')
    }
    if (!draft.reason.trim() || draft.reason !== draft.reason.trim() || draft.reason.length > 2000) {
      throw fail(400, 'Enter a reason between 1 and 2000 characters.')
    }
  }

  async function save (noteId, draft, who, { authorize } = {}) {
    if (!/^[\w-]{1,128}$/.test(noteId) || /[^\w-]/.test(noteId)) throw fail(404, 'Spec not found.')
    validateDraft(draft)
    if (!recentAdmin(who)) throw fail(403, 'Recent board administrator sign-in is required.')
    if (deps.authorizeActor) await deps.authorizeActor(who)
    const result = await deps.withPublicationLock(noteId, async () => {
      if (!recentAdmin(who)) throw Object.assign(fail(403, 'Your administrator sign-in expired. Sign in again before retrying.'), { reauthenticate: true })
      if (authorize) await authorize()
      if (deps.authorizeActor) await deps.authorizeActor(who)
      if (!await deps.hasReceipt(noteId, draft.operationId)) {
        try {
          const source = await sourceFor(noteId)
          if (source.namespace !== draft.namespace) throw fail(412, 'The spec moved to another project. Compare your draft with the current source.')
        } catch (error) {
          if (!await deps.hasReceipt(noteId, draft.operationId)) throw error
        }
      }
      return deps.mutateEditor({ operation: 'admin-edit', operationId: draft.operationId, noteId,
        expectedHash: draft.expectedHash, expectedPermission: 'locked', expectedETag: draft.expectedETag,
        namespace: draft.namespace, content: draft.content, reason: draft.reason,
        actor: { provider: 'github', subject: who.subject, username: who.login, authenticatedAt: who.authenticatedAt } })
    })
    if (result?.noteId !== noteId || result.permission !== 'locked' || typeof result.applied !== 'boolean' ||
        result.contentHash !== hash(draft.content) || result.audit?.operationId !== draft.operationId ||
        result.audit.actor?.subject !== who.subject || result.audit.reason !== draft.reason) {
      throw fail(503, 'The editor response could not confirm this edit. Retry the same save to recover its receipt.')
    }
    return result
  }

  function savedHistory (events) {
    if (!events.length) return ''
    return `<section><h2>Previous admin edits</h2><ul>${events.map(event => `<li>${esc(event.actor?.username || event.actor?.subject || 'Administrator')}: ${esc(event.reason)} <time>${esc(event.createdAt)}</time></li>`).join('')}</ul></section>`
  }

  async function handle (req, res, url, noteId) {
    const who = deps.session(req)
    let source, draft, preview = null, events = [], historyUnavailable = false, action = 'preview'
    const nextQuery = boardQuery(url.searchParams.get('nextQuery'))
    const path = url.pathname
    const returnTo = query => {
      const safe = boardQuery(query)
      return `${safe ? '/?' + safe : '/'}#spec-${encodeURIComponent(noteId)}`
    }
    const destination = query => path + (query ? '?' + new URLSearchParams({ nextQuery: query }) : '')
    const render = (status, { error = '', frozen = false, reauthenticate = false, saved = null } = {}) => {
      const carried = boardQuery(draft?.nextQuery || nextQuery)
      const title = source?.title || noteId
      const noteUrl = source?.url || (saved && deps.noteUrl ? deps.noteUrl(noteId) : '')
      const links = `${noteUrl ? `<a href="${esc(noteUrl)}" target="_blank" rel="noopener">Open spec</a>` : ''}<a href="${esc(returnTo(carried))}">Back to board</a>`
      const opening = `<h1>Admin edit: ${esc(title)}</h1><p>Save a correction to this locked spec. The edit records your identity and reason. Changes may require fresh approval.</p><p class="form-actions">${links}</p>`
      const signIn = `<a href="/login?${esc(new URLSearchParams({ next: destination(carried) }).toString())}" target="_blank" rel="noopener">Sign in again</a>`
      let body = reauthenticate && !draft ? signIn : ''
      if (saved) {
        body = `<h2>${saved.applied ? 'Admin edit saved' : 'No source change'}</h2><p>${esc(saved.audit.reason)}</p><p>Recorded for ${esc(saved.audit.actor.username)}.</p>`
      } else if (draft) {
        const fields = ['operationId', 'expectedETag', 'expectedHash', 'namespace', 'nextQuery'].map(key => hidden(key, draft[key] || '')).join('')
        const readonly = frozen || reauthenticate || preview !== null
        const sourceInput = `<label>Spec source<textarea name="content" rows="24" spellcheck="false"${readonly ? ' readonly' : ''}>${esc(draft.content)}</textarea></label>`
        const reasonInput = `<label>Reason<textarea name="reason" rows="3" required maxlength="2000"${readonly ? ' readonly' : ''}>${esc(draft.reason)}</textarea></label>`
        const controls = reauthenticate
          ? `<p>Sign in again in another tab, then retry here. Keep this page open to retain your draft.</p>${signIn}<button name="action" value="${action === 'save' ? 'save' : 'preview'}">Retry after signing in</button>`
          : frozen
            ? '<button class="primary" name="action" value="save">Retry save</button>'
            : preview !== null
              ? '<button class="primary" name="action" value="save">Save admin edit</button><button name="action" value="edit">Edit draft</button>'
              : '<button class="primary" name="action" value="preview">Preview changes</button>'
        const comparison = preview === null ? '' : `<section><h2>Changes to save</h2>${preview ? `<pre class="diff">${preview}</pre>` : '<p>No source changes.</p>'}</section>`
        body = `<form method="post" action="${esc(path)}" data-guard>${who ? hidden('csrf', deps.csrfToken(who)) : ''}${fields}
          <div class="field-grid"><div class="full">${sourceInput}</div><div class="full">${reasonInput}</div></div>${comparison}
          <div class="form-actions">${controls}<a href="${esc(returnTo(carried))}">Cancel</a></div></form>`
        if (error && !frozen && !reauthenticate) body += `<p><a href="${esc(destination(carried))}" target="_blank" rel="noopener">Open current source in another tab</a></p>`
      }
      res.writeHead(status, headers)
      res.end(deps.basicPage('Admin edit', `${opening}${error ? `<p class="warn" role="alert">${esc(error)}</p>` : ''}${body}${historyUnavailable ? '<p>Admin edit history is unavailable. Try again later.</p>' : savedHistory(events)}`, { page: 'changes', who, ns: source?.namespace || '' }))
    }

    if (!/^[\w-]{1,128}$/.test(noteId) || /[^\w-]/.test(noteId)) { render(404, { error: 'Spec not found.' }); return }
    if (!['GET', 'POST'].includes(req.method)) { render(405, { error: 'Method not allowed.' }); return }
    if (req.method === 'GET') {
      if (!who) { deps.startLogin(req, res, destination(nextQuery)); return }
      if (!recentAdmin(who)) { render(403, { error: 'Recent board administrator sign-in is required.', reauthenticate: true }); return }
      try {
        source = await sourceFor(noteId)
        draft = { content: source.content, reason: '', expectedETag: source.etag, expectedHash: source.contentHash,
          namespace: source.namespace, operationId: crypto.randomUUID(), nextQuery }
        try { events = await deps.history(noteId) } catch (_) { historyUnavailable = true }
        render(200)
      } catch (error) { render(error.status || 503, { error: error.status ? error.message : 'The source could not be loaded. Try again.' }) }
      return
    }

    let form
    try { form = new URLSearchParams(await deps.readBody(req, deps.requestLimit || 1000000)) } catch (_) {
      render(413, { error: 'The edit request is too large or could not be read. Return to your draft and try a smaller edit.' })
      return
    }
    draft = Object.fromEntries(['content', 'reason', 'expectedETag', 'expectedHash', 'namespace', 'operationId', 'nextQuery']
      .map(key => [key, form.get(key) || '']))
    draft.content = draft.content.replace(/\r\n?/g, '\n')
    draft.reason = draft.reason.trim()
    draft.nextQuery = boardQuery(draft.nextQuery)
    action = form.get('action')
    if (!recentAdmin(who)) {
      render(who ? 403 : 401, { error: 'Recent board administrator sign-in is required. Your draft is retained.', reauthenticate: true })
      return
    }
    if (form.get('csrf') !== deps.csrfToken(who)) {
      render(403, { error: action === 'save' ? 'Your sign-in changed. Retry the same save to recover its result.' : 'Your sign-in changed. Preview the retained draft before saving.', frozen: action === 'save' })
      return
    }
    try {
      if (!['preview', 'save', 'edit'].includes(action) || !form.has('content')) {
        throw fail(400, 'The edit request is incomplete or invalid. Open the current source and compare your draft.')
      }
      validateDraft(draft)
      if (action !== 'save') {
        if (deps.authorizeActor) await deps.authorizeActor(who)
        source = await sourceFor(noteId)
        if (source.etag !== draft.expectedETag || source.contentHash !== draft.expectedHash || source.namespace !== draft.namespace) {
          throw fail(412, 'The saved source changed. Compare your draft with the current source before starting a new edit.')
        }
        if (action === 'preview') preview = source.content === draft.content ? '' : diffHtml(wordDiff(source.content, draft.content))
        render(200)
        return
      }
      const result = await save(noteId, draft, who)
      if (!source) {
        try { source = await sourceFor(noteId) } catch (_) {}
      }
      render(200, { saved: result })
    } catch (error) {
      const status = error.status || error.statusCode || 503
      const uncertain = action === 'save' && status !== 400 && status !== 412 && !error.sourceUnavailable
      const message = error.sourceUnavailable ? error.message : status === 409
        ? 'The spec is busy or its edit state changed. Retry the same save shortly.'
        : status === 412
          ? 'The saved source changed. Compare your retained draft with the current source before starting a new edit.'
          : status >= 500
            ? action === 'save' ? 'The save could not be confirmed. Retry the same save to recover its result.' : 'The current source could not be loaded. Your draft is retained.'
            : error.message
      render(status, { error: message, frozen: uncertain, reauthenticate: error.reauthenticate === true || status === 401 })
    }
  }

  return { handle, save, recentAdmin }
}

module.exports = { createAdminEditService, boardQuery }
