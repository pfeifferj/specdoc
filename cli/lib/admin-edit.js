'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { request, digest, privateRecord } = require('./client')
const { OperationError, usage } = require('./errors')

const uuid = value => typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
const etag = value => typeof value === 'string' && value.length === 66 && /^"[a-f0-9]{64}"$/.test(value)
const safe = value => String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

function validateOptions (options) {
  for (const [key, flag] of [['state', 'state'], ['bodyFile', 'body-file'], ['reason', 'reason'], ['namespace', 'namespace'], ['operationKey', 'operation-key']]) {
    if (typeof options[key] !== 'string' || !options[key]) throw usage(`--${flag} is required`)
  }
  if (!uuid(options.operationKey)) throw usage('--operation-key must be a UUID')
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.namespace) || /[^A-Za-z0-9_./-]/.test(options.namespace) || options.namespace.length > 200) throw usage('--namespace must be an explicit owner/repository')
  if (!options.reason.trim() || options.reason.trim().length > 2000 || options.reason.includes('\0')) throw usage('--reason must contain 1 to 2000 characters without NUL')
  if (options.tokenStdin) throw usage('Admin edits use browser consent, not --token-stdin')
}

function privateDirectory (directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink() || process.platform !== 'win32' && ((stat.mode & 0o077) || stat.uid !== process.getuid())) throw new OperationError('RECOVERY_PERMISSIONS', 'Admin edit recovery directories must be owned by you with permissions 0700')
}

function readRecord (file) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > 65536 || process.platform !== 'win32' && ((stat.mode & 0o077) || stat.uid !== process.getuid())) throw new OperationError('RECOVERY_PERMISSIONS', 'Admin edit recovery records must be private files owned by you')
    return JSON.parse(fs.readFileSync(fd, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    if (error.code === 'ELOOP') throw new OperationError('RECOVERY_PERMISSIONS', 'Admin edit recovery records cannot be symbolic links')
    if (error instanceof SyntaxError) throw new OperationError('INVALID_RECOVERY', 'The admin edit recovery record is incomplete; preserve it before recovering the operation')
    throw error
  } finally { if (fd !== undefined) fs.closeSync(fd) }
}

function claimRecord (file, record) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 })
    try { fs.linkSync(temporary, file) } catch (error) { if (error.code !== 'EEXIST') throw error }
  } finally { fs.unlinkSync(temporary) }
  return readRecord(file)
}

function verificationUrl (grant, origin) {
  if (!grant || typeof grant.device_code !== 'string' || !/^[A-Za-z0-9_-]{32,512}$/.test(grant.device_code) || /[^A-Za-z0-9_-]/.test(grant.device_code) ||
      typeof grant.user_code !== 'string' || !/^[A-Za-z0-9-]{4,32}$/.test(grant.user_code) || /[^A-Za-z0-9-]/.test(grant.user_code) ||
      !Number.isInteger(grant.expires_in) || grant.expires_in < 1 || grant.expires_in > 600 ||
      !Number.isInteger(grant.interval) || grant.interval < 5 || grant.interval > 60) {
    throw new OperationError('INVALID_RESPONSE', 'The board returned an invalid admin edit authorization')
  }
  let url
  try { url = new URL(grant.verification_uri_complete) } catch {}
  if (!url || url.origin !== origin || url.username || url.password || url.hash ||
      url.href.includes(grant.device_code) || [...url.searchParams.values()].some(value => value.includes(grant.device_code)) ||
      url.pathname !== '/admin/cli/authorize' || url.searchParams.get('code') !== grant.user_code) {
    throw new OperationError('INVALID_RESPONSE', 'The admin consent link does not identify this request on the configured board')
  }
  return url.href
}

function receipt (result, proposal, subject) {
  const audit = result?.audit
  if (result?.version !== 1 || result.noteId !== proposal.noteId || result.permission !== 'locked' ||
      typeof result.applied !== 'boolean' || result.contentHash !== proposal.contentHash ||
      audit?.operationId !== proposal.operationId || audit.reason !== proposal.reason ||
      audit.beforeHash !== proposal.expectedHash || audit.afterHash !== proposal.contentHash ||
      audit.actor?.provider !== 'github' || !/^[1-9][0-9]{0,19}$/.test(audit.actor?.subject || '') || /\D/.test(audit.actor.subject) ||
      subject && audit.actor.subject !== subject || !uuid(audit.actor?.id) ||
      typeof audit.actor?.username !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(audit.actor.username) || /[^A-Za-z0-9-]/.test(audit.actor.username) ||
      !etag(audit.etag) || typeof audit.createdAt !== 'string' || !Number.isFinite(Date.parse(audit.createdAt))) {
    throw new OperationError('INVALID_RESPONSE', 'The board response did not confirm this exact admin edit')
  }
  return { version: 1, noteId: result.noteId, permission: result.permission, applied: result.applied, contentHash: result.contentHash,
    audit: { operationId: audit.operationId, actor: { provider: 'github', subject: audit.actor.subject, username: audit.actor.username, id: audit.actor.id },
      reason: audit.reason, beforeHash: audit.beforeHash, afterHash: audit.afterHash, createdAt: audit.createdAt, etag: audit.etag } }
}

function openBrowser (url, context) {
  if (context.openBrowser) return context.openBrowser(url)
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  const child = spawn(command, args, { stdio: 'ignore', detached: true, shell: false })
  child.on('error', () => context.stderr.write('Could not open the browser. Open the displayed link manually.\n'))
  child.on('exit', code => { if (code) context.stderr.write('Browser opening failed. Open the displayed link manually.\n') })
  child.unref()
}

async function adminEdit (reference, options, context) {
  validateOptions(options)
  const { stateFile, input, refIdentifier } = require('./operations')
  const { origin } = require('./config')
  const config = context.config
  const board = origin(config.boardOrigin); const editor = origin(config.editorOrigin)
  if (!board || !editor) throw usage('Configure both --board-url and --editor-url before an admin edit')
  const state = stateFile(options.state)
  if (state.origin !== editor) throw usage('Checkout state belongs to a different editor origin')
  if (!etag(state.etag)) throw usage('Checkout state must contain an exact strong ETag')
  const ref = refIdentifier(reference, config, 'bot')
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(ref) || /[^A-Za-z0-9_-]/.test(ref)) throw usage('Use an exact note ID, alias, or configured note URL for an admin edit')
  const content = await input(options.bodyFile, context)
  const metadata = { operationId: options.operationKey.toLowerCase(), namespace: options.namespace,
    expectedHash: state.digest, expectedETag: state.etag, contentHash: digest(content), reason: options.reason.trim() }
  const body = { operationId: metadata.operationId, namespace: metadata.namespace, expectedHash: metadata.expectedHash,
    expectedETag: metadata.expectedETag, content, reason: metadata.reason }
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 1000000) throw usage('The admin edit request exceeds the 1,000,000-byte limit, including source, reason and JSON encoding')
  const file = path.join(config.configDir, 'admin-edits', digest(JSON.stringify([config.profile, board, metadata.operationId])) + '.json')
  privateDirectory(config.configDir); privateDirectory(path.dirname(file))
  let record = readRecord(file)
  const fingerprint = noteId => digest(JSON.stringify({ version: 1, board, editor, noteId, canonicalId: state.id, ...metadata }))
  if (record && (record.version !== 1 || !record.noteId || record.fingerprint !== fingerprint(record.noteId) ||
      ![record.reference, record.noteId, state.id].includes(ref))) throw new OperationError('IDEMPOTENCY_CONFLICT', 'This operation key already belongs to a different admin edit; retain its original source, reason and checkout state')
  let proposal = record && { noteId: record.noteId, ...metadata }
  if (record?.state === 'completed') return { ...receipt(record.result, proposal, record.subject), operationKey: metadata.operationId, recovered: true, historical: true }
  const aborter = new AbortController()
  const interrupt = () => aborter.abort()
  if (context.signals !== false) process.once('SIGINT', interrupt)
  if (context.signal) context.signal.addEventListener('abort', interrupt, { once: true })
  if (context.signal?.aborted) interrupt()
  const now = context.now || Date.now
  let saveStarted = record?.saveStarted === true
  const recovery = { operationKey: metadata.operationId, noteId: record?.noteId || ref,
    recovery: 'Run the same note admin-edit command with the same operation key, body file, reason and checkout state.' }
  const call = async (route, settings = {}, cancellable = true) => {
    const fetcher = context.fetch || global.fetch
    try {
      return (await (context.request || request)(board, route, { ...settings,
        fetch: (url, init) => fetcher(url, { ...init, signal: cancellable ? AbortSignal.any([init.signal, aborter.signal]) : init.signal }) })).data
    } catch (error) {
      if (cancellable && aborter.signal.aborted) throw new OperationError('INTERRUPTED', 'Admin edit interrupted', recovery)
      throw error
    }
  }
  const persist = changes => { record = { ...record, ...changes }; privateRecord(file, record) }
  try {
    let discovery
    try { discovery = await call('/.well-known/specdoc') } catch (error) {
      if (![404, 405, 501].includes(error.status)) throw error
    }
    if (discovery?.protocolVersion !== 1 || discovery.capabilities?.adminEdits !== true) throw new OperationError('UNSUPPORTED_FEATURE', 'The configured board does not support CLI admin edits; deploy the updated board before retrying')
    if (discovery.boardOrigin !== board || discovery.editorOrigin !== editor) throw new OperationError('ORIGIN_MISMATCH', 'Board discovery does not match the configured board and checkout editor origins')
    if (!record) {
      if (options.nonInteractive) throw new OperationError('INTERACTION_REQUIRED', 'This admin edit needs browser consent; run it interactively first', recovery)
      const spec = await call(`/api/specs/${encodeURIComponent(ref)}`)
      if (!spec || typeof spec.id !== 'string' || !/^[A-Za-z0-9_-]{7,14}$/.test(spec.id) || /[^A-Za-z0-9_-]/.test(spec.id) || spec.urlId !== state.id || spec.namespace !== metadata.namespace) throw new OperationError('TARGET_MISMATCH', 'The public spec does not match the checkout identity and requested namespace')
      proposal = { noteId: spec.id, ...metadata }
      record = claimRecord(file, { version: 1, noteId: spec.id, reference: ref, fingerprint: fingerprint(spec.id), state: 'prepared', createdAt: new Date(now()).toISOString() })
      if (record.fingerprint !== fingerprint(spec.id)) throw new OperationError('IDEMPOTENCY_CONFLICT', 'Another command reserved this operation key for different content')
      recovery.noteId = spec.id
    }
    context.stderr.write(`Admin edit: ${safe(proposal.noteId)} (${safe(proposal.namespace)})\nOperation: ${metadata.operationId}\nReason: ${safe(proposal.reason)}\n${safe(require('diff').createTwoFilesPatch('original', options.bodyFile, state.source, content))}\n`)
    let started = false
    if (!record.grant) {
      if (options.nonInteractive) throw new OperationError('INTERACTION_REQUIRED', 'Browser consent is required for this admin edit', recovery)
      const grant = await call('/api/admin/edits/authorize', { method: 'POST', body: proposal })
      const url = verificationUrl(grant, board)
      persist({ grant: { device_code: grant.device_code, user_code: grant.user_code, verification_uri_complete: url, expires_in: grant.expires_in, interval: grant.interval }, state: 'pending' })
      started = true
    }
    const url = verificationUrl(record.grant, board)
    const token = record.grant.device_code
    const deadline = now() + record.grant.expires_in * 1000
    const wait = ms => (context.sleep || delay)(Math.min(ms, Math.max(1, deadline - now())), undefined, { signal: aborter.signal })
    const showConsent = () => {
      context.stderr.write(`Review the diff above, then authorize this edit:\n${url}\nConfirm code: ${record.grant.user_code}\nWaiting for browser approval.\n`)
      if (options.openBrowser) openBrowser(url, context)
    }
    const poll = async () => {
      while (true) {
        try { return await call('/api/admin/edits/status', { method: 'POST', token }) } catch (error) {
          if ([401, 410].includes(error.status)) return { state: 'expired' }
          if (error.status !== 429 || now() >= deadline || (error.retryAfter || 0) >= deadline - now()) throw error
          await wait(Math.max(record.grant.interval * 1000, error.retryAfter || 0))
        }
      }
    }
    if (started) { showConsent(); await wait(record.grant.interval * 1000) }
    let status = await poll()
    if (status?.state === 'pending') {
      if (options.nonInteractive) throw new OperationError('INTERACTION_REQUIRED', 'The saved admin edit is still awaiting browser consent; run the same command interactively', recovery)
      if (!started) showConsent()
      while (status.state === 'pending' && now() < deadline) {
        await wait(record.grant.interval * 1000)
        status = await poll()
      }
    }
    if (status?.state === 'expired' || status?.state === 'pending') {
      persist({ grant: null, state: saveStarted ? 'unknown' : 'expired' })
      throw new OperationError('AUTH_EXPIRED', 'Admin consent expired; run the same command to authorize the same operation again', recovery)
    }
    if (status?.state === 'denied') {
      persist({ grant: null, state: saveStarted ? 'unknown' : 'denied' })
      throw new OperationError('AUTH_DENIED', 'The browser declined this admin edit', recovery)
    }
    if (status?.state !== 'approved') throw new OperationError('INVALID_RESPONSE', 'The board returned an invalid authorization state', recovery)
    const subject = status.actor?.subject
    if (typeof subject !== 'string' || !/^[1-9][0-9]{0,19}$/.test(subject) || /\D/.test(subject) || status.actor.provider !== 'github') throw new OperationError('INVALID_RESPONSE', 'The board did not identify the administrator who approved this edit', recovery)
    persist({ state: 'saving', subject, saveStarted: true })
    saveStarted = true
    let result
    try {
      result = receipt(await call(`/api/admin/specs/${encodeURIComponent(proposal.noteId)}/edit`, {
        method: 'POST', token, body
      }), proposal, subject)
    } catch (error) {
      const uncertain = aborter.signal.aborted || ['NETWORK_ERROR', 'INVALID_RESPONSE', 'RESPONSE_TOO_LARGE'].includes(error.code) || error.status >= 500
      try { persist({ state: uncertain ? 'unknown' : 'failed' }) } catch {}
      if (uncertain) throw new OperationError('OUTCOME_UNKNOWN', 'The admin edit outcome is unknown; retry this exact operation to recover its receipt', { ...recovery, cause: error.code })
      if ([401, 410].includes(error.status)) persist({ grant: null })
      error.details = { ...error.details, ...recovery }
      throw error
    }
    let warning
    try { persist({ state: 'completed', grant: null, result, completedAt: new Date(now()).toISOString() }) } catch { warning = 'The edit succeeded, but the local recovery record could not be updated; retain this receipt and operation key' }
    return { ...result, operationKey: metadata.operationId, ...(warning ? { warning } : {}) }
  } catch (error) {
    if (aborter.signal.aborted && !saveStarted) {
      if (record?.grant) {
        try { await call('/api/admin/edits/cancel', { method: 'POST', token: record.grant.device_code }, false); persist({ grant: null, state: 'cancelled' }) } catch {}
      }
      throw new OperationError('INTERRUPTED', 'Admin edit interrupted before saving; any unconfirmed consent remains limited to this operation', recovery)
    }
    throw error
  } finally {
    if (context.signals !== false) process.removeListener('SIGINT', interrupt)
    if (context.signal) context.signal.removeEventListener('abort', interrupt)
  }
}

module.exports = { adminEdit, validateOptions }
