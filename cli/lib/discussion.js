'use strict'

const { randomUUID } = require('node:crypto')
const { request, credential, originFor } = require('./client')
const { OperationError, usage } = require('./errors')
const { boardId } = require('./operations')

const validId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n
const validNote = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)

function threadFor (reference, options) {
  let thread = options.thread
  if (/^https?:\/\//i.test(reference)) {
    let hash
    try { hash = new URL(reference).hash } catch { throw usage('Invalid discussion URL') }
    if (hash && hash !== '#discussion') {
      const match = /^#discussion-(\d+)$/.exec(hash)
      if (!match) throw usage('Use a general discussion link ending in #discussion-ID')
      if (thread && thread !== match[1]) throw usage('--thread does not match the discussion link')
      thread = match[1]
    }
  }
  for (const [label, value] of [['thread', thread], ['after', options.after], ['message-after', options.messageAfter]]) {
    if (value !== undefined && !validId(value)) throw usage(`--${label} must be a positive discussion ID`)
  }
  if (thread && options.after) throw usage('Choose a single thread or a page with --after')
  if (!thread && options.messageAfter) throw usage('--message-after requires a thread')
  return thread
}

function pageText (page) {
  const lines = [`${page.source?.title || page.noteId} (${page.noteId})`]
  if (!page.threads.length) lines.push('No discussions on this page.')
  for (const thread of page.threads) {
    lines.push('', `#${thread.id}  ${thread.resolved ? 'Resolved' : 'Open'}  version ${thread.version}`)
    if (thread.restricted) lines.push('Restricted discussion. A linked source is unavailable.')
    if (thread.kind === 'revision-request') lines.push('Revision request')
    if (thread.associations?.length > 1) lines.push('Shared with ' + thread.associations.filter(s => s.noteId !== page.noteId).map(s => s.title).join(', '))
    for (const message of thread.messages) lines.push(`@${message.actor.login}  ${message.createdAt}\n${message.body}`)
    if (thread.nextMessageCursor) lines.push(`More messages with --thread ${thread.id} --message-after ${thread.nextMessageCursor}`)
  }
  if (page.nextCursor) lines.push('', `More discussions with --after ${page.nextCursor}`)
  return lines.join('\n')
}

async function readPage (board, id, thread, options) {
  const query = new URLSearchParams()
  if (thread) query.set('threadId', thread)
  if (options.after) query.set('after', options.after)
  if (options.messageAfter) query.set('messageAfter', options.messageAfter)
  const { data } = await request(board, `/api/note/${id}/review${query.size ? '?' + query : ''}`)
  if (!validNote(data?.noteId) || !Array.isArray(data.threads) || data.threads.some(item =>
    !validId(item?.id) || !Number.isSafeInteger(item.version) || item.version < 1 ||
    typeof item.resolved !== 'boolean' || !Array.isArray(item.messages))) {
    throw new OperationError('INVALID_RESPONSE', 'The board returned an invalid discussion page')
  }
  if (thread && (data.threads.length !== 1 || data.threads[0].id !== thread)) {
    throw new OperationError('NOT_FOUND', 'The requested discussion is unavailable on this spec')
  }
  const page = { noteId: data.noteId, source: data.source, openDiscussions: data.openDiscussions, threads: data.threads, nextCursor: data.nextCursor ?? null }
  return options.format === 'json' ? page : { ...page, text: pageText(page) }
}

function checkEditor (data, config) {
  if (data?.protocolVersion !== 1 || data.role !== 'editor' || data.capabilities?.discussionActions !== true) {
    throw new OperationError('DISCUSSION_UNAVAILABLE', 'This editor does not support CLI discussion actions. Update the editor and check its board configuration.')
  }
  if (data.editorOrigin !== config.editorOrigin || !config.boardOrigin || data.boardOrigin !== config.boardOrigin) {
    throw new OperationError('ORIGIN_MISMATCH', 'The editor and board must match the configured service origins')
  }
}

async function signAction (config, id, action, payload) {
  const editor = originFor(config, 'author')
  checkEditor((await request(editor, '/.well-known/specdoc')).data, config)
  let result
  try {
    result = await request(editor, `/api/v1/notes/${id}/discussion-assertion`, {
      method: 'POST', token: await credential(config, 'author'), body: { action, payload }
    })
  } catch (error) {
    if (error.status === 403 && error.message === 'Token requires discussions:write') {
      throw new OperationError('SCOPE_REQUIRED', 'Run specdoc auth login --discussions to enable discussion actions', undefined, 403)
    }
    throw error
  }
  if (result.data?.boardOrigin !== config.boardOrigin || typeof result.data.token !== 'string' || !result.data.token) {
    throw new OperationError('INVALID_RESPONSE', 'No valid discussion authorization was returned for this board')
  }
  return result.data.token
}

async function discussion (action, reference, options, config) {
  const threadId = threadFor(reference, options)
  if (action !== 'get') {
    if (!['resolve', 'reopen'].includes(action)) throw usage('Unsupported discussion action')
    if (!threadId) throw usage('Provide --thread or a #discussion-ID link')
    if (!Number.isSafeInteger(options.version) || options.version < 1 || options.version >= 2147483647) throw usage('Provide the reviewed thread version with --version')
    if (options.requestId !== undefined && !/^[\w-]{16,128}$/.test(options.requestId)) throw usage('--request-id must contain 16 to 128 letters, digits, underscores or hyphens')
  }
  const board = originFor(config, 'bot')
  const id = await boardId(reference, config)
  if (!validNote(id)) throw usage('Provide a spec ID or link')
  if (action === 'get') return readPage(board, id, threadId, options)

  const payload = { threadId, version: options.version, requestId: options.requestId || randomUUID() }
  const token = await signAction(config, id, action, payload)
  // Only the editor receives the author credential. The board verifies the
  // signed action and records retries under this exact payload and request ID.
  try {
    const { data } = await request(board, `/api/note/${id}/review`, {
      method: 'POST', body: { action, payload, token }
    })
    if (!validNote(data?.noteId) || data.action !== action || data.threadId !== threadId ||
        data.version !== payload.version + 1 || data.resolved !== (action === 'resolve') || typeof data.replayed !== 'boolean') {
      throw new OperationError('INVALID_RESPONSE', 'Unconfirmed discussion result')
    }
    const receipt = { noteId: data.noteId, action, threadId, version: data.version, resolved: data.resolved, replayed: data.replayed, requestId: payload.requestId }
    if (options.format !== 'json') receipt.text = `${data.resolved ? 'Resolved' : 'Reopened'} discussion #${threadId} on ${data.noteId} (version ${data.version}).${data.replayed ? ' This is the original result of an earlier request.' : ''}\nRequest ID ${payload.requestId}`
    return receipt
  } catch (error) {
    const retry = { ...payload, recovery: `Repeat the same command with --request-id ${payload.requestId}` }
    if (error.status >= 400 && error.status < 500) {
      const code = /^review-[a-z-]+$|^[A-Z_]+$/.test(error.code) ? error.code : 'DISCUSSION_FAILED'
      throw new OperationError(code, error.message.replaceAll(token, '[REDACTED]'), error.status === 429 || code === 'review-busy' ? retry : undefined, error.status)
    }
    throw new OperationError('OUTCOME_UNKNOWN', 'The board did not confirm the discussion action', retry)
  }
}

module.exports = { discussion, checkEditor }
