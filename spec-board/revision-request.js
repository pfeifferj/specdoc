'use strict'

const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { contentHash } = require('./editor-client')
const { scanCritic, resolveCritic, resolvedText, literalRanges } = require('./critic-markup')
const { esc, wordDiff, diffHtml } = require('./prosediff')
const { assertNoCredentials } = require('./sensitive-content')
const { validKey, fingerprint } = require('./public-operations')
const { anchorText } = require('./feedback')
const { parseTrait, traitDocument } = require('./trait')

const fail = (status, message) => Object.assign(new Error(message), { status })
const maxNoteLength = 1000000
const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }
const owner = (actor, source) => actor?.provider === 'github' && !!source?.ownerSubject && source.ownerSubject === actor.subject
const discussionUrl = (source, id) => source.url + '#discussion-' + id
const hidden = (key, value = '') => '<input type="hidden" name="' + esc(key) + '" value="' + esc(value) + '">'
const comparable = body => {
  let out = ''
  let i = 0
  for (const span of scanCritic(body)) {
    out += body.slice(i, span.from) + resolvedText(span, false)
    i = span.to
  }
  return out + body.slice(i)
}

function splitSource (content, traitDraft = false) {
  // Use the editor's saved representation for both preview and receipt.
  content = content.replace(/\r\n?/g, '\n')
  const header = /^(?:\uFEFF)?---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/.exec(content)?.[0]
  if (!header && traitDraft) throw fail(400, 'Keep the trait fields between two --- lines.')
  if (!header) throw fail(409, 'The spec header could not be read. Use the editor to correct it first.')
  return { header, body: content.slice(header.length) }
}

function prefill (body, proposal, noteId) {
  if (!proposal?.quote || typeof proposal.replacement !== 'string') return null
  if (proposal.anchor) {
    const section = anchorText({ id: noteId, canonical: { body } }, proposal.anchor)
    if (!section || !section.includes(proposal.quote)) return null
  }
  const start = body.indexOf(proposal.quote)
  const end = start + proposal.quote.length
  const conflicts = ([a, b]) => a < end && b > start
  if (start < 0 || body.indexOf(proposal.quote, start + 1) !== -1 ||
      literalRanges(body).some(conflicts) || scanCritic(body).some(s => conflicts([s.from, s.to]))) return null
  return body.slice(0, start) + proposal.replacement + body.slice(end)
}

function normalizeDraft (draft) {
  if (typeof draft !== 'string' || draft.length > maxNoteLength || draft.includes('\0')) throw fail(413, 'The draft is too large or invalid.')
  return draft.replace(/\r\n?/g, '\n')
}

function revisionBody (current, draft) {
  draft = normalizeDraft(draft)
  const markup = text => scanCritic(text).map(s => s.raw)
  if (JSON.stringify(markup(current)) !== JSON.stringify(markup(draft))) {
    throw fail(400, 'Keep existing inline comments and suggestions intact. Settle those separately in the spec editor.')
  }
  if (!draft.trim() || comparable(current).trim() === comparable(draft).trim()) {
    throw fail(400, 'No spec text changed. To close this request as it is, dismiss it in Discussion.')
  }
  assertNoCredentials(draft)
  return draft
}

const traitFields = new Set(['description', 'when', 'paths', 'existing', 'check'])

function revisionDraft (source, body, policy, deps) {
  const base = splitSource(source.content)
  const trait = source.spec?.trait
  if (!trait) {
    const draft = revisionBody(base.body, body)
    return { before: base.body, draft, content: deps.toReview(base.header + draft, source, policy) }
  }
  const proposed = splitSource(normalizeDraft(body), true)
  const { meta, end } = deps.frontmatter(proposed.header)
  if (end !== proposed.header.lastIndexOf('\n---') || Object.keys(meta).some(key => !traitFields.has(key))) {
    throw fail(400, 'Use only description, when, paths, existing and check in the trait header.')
  }
  const updated = parseTrait({ kind: 'trait', title: trait.slug, ...meta }, resolveCritic(proposed.body))
  if (updated.error) throw fail(400, updated.error)
  const before = traitDocument(trait, base.body)
  const draft = revisionBody(before, traitDocument(updated, proposed.body))

  // Keep project fields, quoting and comments as authored. Only replace the
  // trait fields if parsing the result confirms every other value survived.
  const board = deps.frontmatter(base.header).meta
  for (const key of traitFields) delete board[key]
  let omit = false
  const kept = base.header.replace(/\n---[ \t]*\n?$/, '\n').split('\n').filter(line => {
    if (/^[^\s#-]/.test(line)) omit = traitFields.has(line.split(':', 1)[0].trim())
    return !omit || !line || line.startsWith('#')
  }).join('\n')
  const content = kept + draft.slice(4)
  if (!isDeepStrictEqual(deps.frontmatter(content).meta, { ...board, ...meta })) {
    throw fail(400, 'The spec header could not be preserved. Check the trait fields and header size.')
  }
  return { before, draft, content: deps.toReview(content, source, policy) }
}

function createRevisionRequestService (deps) {
  const { store } = deps
  async function target (id, threadId, who) {
    const source = await deps.loadSource(id)
    if (!source?.public || source.retired) throw fail(404, 'This spec is not available for revision.')
    if (!owner(who, source)) throw fail(403, 'Only the spec owner can submit a revision.')
    await deps.authorizeActor(who)
    const thread = await store.revisionThread(id, threadId)
    if (!thread || thread.associations.some(a => a.noteId !== id || a.namespace !== source.namespace)) {
      throw fail(404, 'This revision request is not available in the current project.')
    }
    return { source, thread }
  }

  async function forDispatch ({ source, thread }) {
    if (source.spec?.traitError) throw fail(409, source.spec.traitError)
    if (thread.amendment && (!thread.amendment.repo || !thread.amendment.number)) {
      throw fail(409, 'The source pull request is no longer available. Return to Discussion to settle this request.')
    }
    const policy = await deps.policy(source)
    if (!policy || !policy.admitted) throw fail(503, 'Current project review policy is required. Try again after it is available.')
    return { source, thread, policy }
  }

  const targetKey = ({ source, thread, policy }) => {
    const { number, revision, revisionPr, commit, path, hash, candidate, state } = source.publication
    return fingerprint([source.id, source.namespace, source.ownerSubject, source.contentHash, source.etag,
      number, revision, revisionPr, commit, path, hash, candidate, state, thread.id, thread.version, policy.hash])
  }

  async function prepare (id, threadId, who, body, viewed) {
    const info = await forDispatch(await target(id, threadId, who))
    const { source, thread, policy } = info
    if (thread.resolved || viewed !== targetKey(info)) throw fail(409, 'The request, source, or review policy changed. Compare your draft with the current version.')
    const { before, draft, content } = revisionDraft(source, body, policy, deps)
    assertNoCredentials(content)
    const preview = { purpose: 'revision-preview', noteId: id, threadId, subject: who.subject,
      viewed, bodyHash: contentHash(draft), contentHash: contentHash(content), operationId: randomUUID(), exp: Date.now() + 15 * 60000 }
    return { info, body: draft, preview, token: deps.sign(preview), diff: diffHtml(wordDiff(before, draft)) }
  }

  async function submit (id, threadId, who, operationId, body, token, resume = false) {
    if (!validKey(operationId)) throw fail(400, 'Open the revision preview before submitting it.')
    return store.withPublicationLock(id, async lease => {
      const info = await target(id, threadId, who)
      const { source, thread } = info
      let operation = await store.revisionOperation(id, operationId)
      let receipt
      if (operation) {
        if (operation.threadId !== threadId) throw fail(404, 'No submission matches this request.')
        if (operation.status === 'applied') return { source, receipt: operation.receipt }
        if (operation.status !== 'prepared') throw fail(409, 'This submission was refused. Preview the current request before trying again.')
        if (operation.mutation.namespace !== source.namespace) throw fail(409, 'The spec moved to a different project.')
        receipt = await deps.readReceipt(id, operationId)
        if (!receipt && source.etag !== operation.mutation.expectedETag) {
          // The editor records its receipt with the save. An advanced source
          // without that receipt cannot still accept the original guarded write.
          lease.assertHeld()
          await lease.transaction(db => store.cancelRevision(db, { noteId: id, operationId }))
          throw fail(409, 'The saved spec changed before the submission could apply. Preview the current request again.')
        }
        if (!receipt && operation.actor.subject !== who.subject) {
          throw fail(409, 'The previous owner’s submission has not been confirmed. It will not be submitted again.')
        }
        if (!receipt && operation.fingerprint !== targetKey(await forDispatch(info))) {
          throw fail(409, 'The request or review policy changed while the save was pending. Resume to check for its receipt. The old draft will not be submitted again.')
        }
      } else {
        if (resume) throw fail(404, 'No pending submission matches this request.')
        const eligible = await forDispatch(info)
        const { policy } = eligible
        const preview = deps.verify(token)
        if (!preview || preview.purpose !== 'revision-preview' || preview.operationId !== operationId ||
            preview.noteId !== id || preview.threadId !== threadId || preview.subject !== who.subject) {
          throw fail(409, 'This preview expired. Preview your retained draft again.')
        }
        if (thread.resolved || preview.viewed !== targetKey(eligible)) {
          throw fail(409, 'The request, source, or review policy changed. Compare your draft with the current version.')
        }
        const { draft, content } = revisionDraft(source, body, policy, deps)
        if (draft !== normalizeDraft(body) || preview.bodyHash !== contentHash(draft) || preview.contentHash !== contentHash(content)) {
          throw fail(409, 'This version differs from the preview. Preview the retained draft again.')
        }
        assertNoCredentials(content)
        const mutation = { operation: 'submit-revision', noteId: id, operationId, namespace: source.namespace,
          expectedHash: source.contentHash, expectedETag: source.etag, expectedPermission: source.permission,
          content, reason: 'Submit revision request ' + threadId,
          actor: { provider: 'github', subject: who.subject, username: who.login } }
        operation = await lease.transaction(db => store.prepareRevision(db, { noteId: id, threadId,
          version: thread.version, operationId, actor: { subject: who.subject, login: who.login }, fingerprint: preview.viewed, mutation }))
      }
      try {
        lease.assertHeld()
        if (!receipt) receipt = await deps.mutateEditor(operation.mutation)
        if (!receipt?.applied || receipt.contentHash !== contentHash(operation.mutation.content) ||
            receipt.noteId !== id || receipt.permission !== operation.mutation.expectedPermission ||
            receipt.audit?.operationId !== operationId || receipt.audit.actor?.subject !== operation.actor.subject ||
            receipt.audit.beforeHash !== operation.mutation.expectedHash || receipt.audit.afterHash !== receipt.contentHash) {
          throw fail(503, 'The editor did not confirm the save. Resume this submission to recover its result.')
        }
      } catch (error) {
        if ([400, 403, 404, 409, 412, 413, 422, 428].includes(error.status)) {
          lease.assertHeld()
          await lease.transaction(db => store.cancelRevision(db, { noteId: id, operationId }))
        }
        throw error
      }
      lease.assertHeld()
      await lease.transaction(db => store.finishRevision(db, { noteId: id, operationId, receipt }))
      return { source, receipt }
    })
  }

  async function handle (req, res, url, id, threadId) {
    if (!['GET', 'POST'].includes(req.method)) { res.writeHead(405, headers).end(); return }
    const who = deps.session(req)
    const page = url.pathname
    if (!who && req.method === 'GET') { deps.startLogin(req, res, page); return }
    let info, draft, viewed, preview, pending, saved, message, frozen = false
    function render (status) {
      const source = info?.source || saved?.source
      const back = source ? discussionUrl(source, threadId) : '/'
      const title = source?.title ? 'Revise ' + source.title : 'Preview revision'
      const csrf = who ? hidden('csrf', deps.csrfToken(who)) : ''
      const action = '<form method="post" action="' + esc(page) + '">'
      const buttons = preview
        ? hidden('preview', preview.token) + hidden('operationId', preview.preview.operationId) +
          '<button class="primary" name="action" value="submit">Submit revision</button><button name="action" value="edit">Edit draft</button>'
        : '<button class="primary" name="action" value="preview">Preview changes</button>'
      let html = '<h1>' + esc(title) + '</h1>'
      if (message) html += '<p role="alert">' + esc(message) + '</p>'
      if (saved) html += '<p>Revision submitted. The previous publication remains in force until the revision merges.</p>'
      else if (pending) html += '<p>A submission is awaiting confirmation from the editor. Resuming checks the same save.</p>' +
        action + csrf + hidden('operationId', pending.operationId) +
        '<button class="primary" name="action" value="resume">Resume submission</button></form>'
      else if (typeof draft === 'string') {
        html += '<p>The saved spec will stay unchanged until you submit this revision.</p>'
        const proposal = info?.thread.proposal
        if (proposal) html += '<details><summary>Proposed wording</summary><pre>' + esc(proposal.replacement) + '</pre></details>'
        html += action + csrf + hidden('viewed', viewed || '') +
          '<label>' + (source?.spec?.trait ? 'Trait file' : 'Spec body') + '<textarea name="body" rows="23"' + (preview || frozen ? ' readonly' : '') + '>' + esc(draft) + '</textarea></label>'
        if (preview) html += '<section><h2>Changes to submit</h2><pre class="diff">' + preview.diff + '</pre></section>'
        if (preview && preview.info.policy.required === 0) html += '<p>This project does not require reviewer approval. Publication can start once all blocking feedback is settled.</p>'
        html += buttons + '</form>'
      }
      if (!who || status === 401) html += '<p><a href="/login?next=' + encodeURIComponent(page) +
        '" target="_blank" rel="noopener">Sign in in another tab</a> and retry here to keep your draft.</p>'
      if (draft != null && !preview && !saved && status >= 400) html += '<p><a href="' + esc(page) +
        '" target="_blank" rel="noopener">Open the current request in another tab</a></p>'
      html += '<p><a href="' + esc(back) + '">Back to discussion</a></p>'
      res.writeHead(status, headers).end(deps.basicPage(title, html, { who, ns: source?.namespace || '', page: 'changes' }))
    }
    try {
      if (req.method === 'GET') {
        info = await target(id, threadId, who)
        pending = await store.pendingRevision(id, threadId)
        if (!pending && info.thread.resolved) throw fail(409, 'This revision request is already closed.')
        if (!pending) {
          info = await forDispatch(info)
          const before = splitSource(info.source.content).body
          draft = traitDocument(info.source.spec?.trait, prefill(before, info.thread.proposal, id) ?? before)
          viewed = targetKey(info)
        }
      } else {
        const form = new URLSearchParams(await deps.readBody(req, maxNoteLength * 12 + 8192))
        draft = form.get('body')
        viewed = form.get('viewed')
        if (!who) throw fail(401, 'Sign in to submit the revision. Your draft is still here.')
        if (form.get('csrf') !== deps.csrfToken(who)) throw fail(403, 'Your sign-in changed. Preview the retained draft before submitting.')
        const action = form.get('action')
        if (action === 'preview') {
          preview = await prepare(id, threadId, who, draft, viewed)
          info = preview.info
          draft = preview.body
        } else if (action === 'submit' || action === 'resume') {
          try {
            saved = await submit(id, threadId, who, form.get('operationId'), draft, form.get('preview'), action === 'resume')
          } catch (error) {
            info = await target(id, threadId, who).catch(() => null)
            pending = info ? await store.pendingRevision(id, threadId).catch(() => null) : null
            frozen = !!pending
            throw error
          }
        } else if (action === 'edit') info = await target(id, threadId, who)
        else throw fail(400, 'Unknown revision action.')
      }
      render(200)
    } catch (error) {
      const status = error.status || 503
      message = status < 500 ? error.message : null
      message ||= 'The action could not be confirmed. Keep the draft and retry.'
      render(status)
    }
  }

  return { prepare, submit, handle }
}

module.exports = { createRevisionRequestService, prefill, revisionBody, splitSource }
