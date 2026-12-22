'use strict'

const { request, credential, originFor, validNote, checkEditor } = require('./client')
const { OperationError, usage } = require('./errors')
const { boardId } = require('./operations')

const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

async function approve (reference, options, config) {
  const { expectedHash } = options
  if (!sha256(expectedHash)) throw usage('Supply --expected-hash with the contentHash from spec get --revision current --format json')
  const editor = originFor(config, 'author')
  const board = originFor(config, 'bot')
  const id = await boardId(reference, config)
  if (!validNote(id)) throw usage('Provide a spec ID or link')
  checkEditor((await request(editor, '/.well-known/specdoc')).data, config, 'specApprovals')

  // Resolve aliases publicly. Never substitute a newer hash for the reviewed one.
  const { data: page } = await request(board, `/api/note/${id}/review`)
  const noteId = page?.noteId
  if (typeof noteId !== 'string' || !/^[\w-]{7,14}$/.test(noteId) || page.source?.id !== noteId || !sha256(page.source.contentHash)) {
    throw new OperationError('INVALID_RESPONSE', 'The board did not identify the current source')
  }
  if (page.source.contentHash !== expectedHash) {
    throw new OperationError('PRECONDITION_FAILED', 'The spec changed. Review the current source before approving.', undefined, 412)
  }
  const token = await credential(config, 'author')
  const unknown = () => new OperationError('OUTCOME_UNKNOWN', 'Approval was not confirmed. Check the approvals menu in the editor before retrying.')
  let result
  try {
    result = await request(editor, `/api/v1/notes/${noteId}/approval`, {
      method: 'POST', token, body: { expectedHash }, timeout: 105000
    })
  } catch (error) {
    if (error.status === 403 && error.code === 'SCOPE_REQUIRED') {
      throw new OperationError('SCOPE_REQUIRED', 'Use a token with specs:approve or run specdoc auth login --approvals.', undefined, 403)
    }
    if (error.status === 503 && error.code === 'APPROVAL_UNAVAILABLE') throw error
    if (error.status === 422) throw new OperationError('INVALID_APPROVAL_SOURCE', error.message, undefined, 422)
    if (error.status >= 400 && error.status < 500) throw error
    throw unknown()
  }
  const data = result.data
  if (data?.noteId !== noteId || data.expectedHash !== expectedHash || !sha256(data.contentHash) ||
      typeof data.login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(data.login) || data.counted !== true ||
      !Number.isSafeInteger(data.approvals) || data.approvals < 1 || !Number.isSafeInteger(data.required) || data.required < 0 ||
      typeof data.approved !== 'boolean' || data.approved !== (data.approvals >= data.required)) throw unknown()
  const { login, approvals, required, approved, contentHash } = data
  const receipt = { noteId, login, counted: true, approvals, required, approved, expectedHash, contentHash }
  if (options.format !== 'json') {
    const count = required ? `${approvals}/${required}` : 'No approvals required'
    receipt.text = `Approval counted for @${login} on ${noteId} (${count}). ${approved ? 'Spec approved.' : 'Quorum not met yet.'}`
  }
  return receipt
}

module.exports = { approve }
