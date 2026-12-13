'use strict'

const { scanCritic, RESOLVED_MARK } = require('./critic-markup')
const { canonical, digest, candidateForPolicy } = require('./publication-candidate')

const marker = '{>>' + RESOLVED_MARK + '<<}'
const titleMarkdown = require('markdown-it')()

// HedgeDoc reads textContent from the first H1 rendered by plain markdown-it.
// Image alt text and formatting tags contribute no text. A line break or an
// empty heading gives Untitled even if another heading follows.
function headingTitle (body) {
  const tokens = titleMarkdown.parse(body, {})
  const first = tokens.findIndex(token => token.type === 'heading_open' && token.tag === 'h1')
  if (first < 0) return 'Untitled'
  const inline = tokens[first + 1]
  if (inline?.type !== 'inline' || !Array.isArray(inline.children)) return null
  let title = ''
  for (const token of inline.children) {
    if (token.type === 'text' || token.type === 'code_inline') title += token.content
    else if (token.type === 'softbreak' || token.type === 'hardbreak') return 'Untitled'
    else if (token.type !== 'image' && !token.nesting) return null
  }
  return /[\r\n]/.test(title) ? 'Untitled' : title.trim() || 'Untitled'
}

// Work in the same frontmatter-stripped source coordinates as candidate.value.body.
function openCommentEnds (body) {
  return scanCritic(body)
    .filter(span => span.type === 'comment' && !span.resolved && span.messages.length)
    .map(span => span.to)
}

function matchesApproval (current, receipt) {
  if (!receipt?.candidate_hash) return false
  current = candidateForPolicy(current, receipt.policy_hash)
  if (!current) return false
  if (current.hash === receipt.candidate_hash) return true

  const body = current.value?.body
  const ends = receipt.open_comment_ends
  if (typeof body !== 'string' || !Array.isArray(ends) || !ends.length) return false

  // Removing one exact Resolve insertion shifts every subsequent offset back
  // by its length. Earlier replies and markers stay in the hashed source.
  const parts = []
  let from = 0
  let previous = 0
  let added = 0
  for (const end of ends) {
    if (!Number.isSafeInteger(end) || end <= previous || end > body.length - added) return false
    previous = end
    const at = end + added
    if (body.startsWith(marker, at)) {
      parts.push(body.slice(from, at))
      from = at + marker.length
      added += marker.length
    }
  }
  if (!added) return false
  parts.push(body.slice(from))
  const original = parts.join('')
  const previousValue = { ...current.value, body: original }
  if (digest(canonical(previousValue)) !== receipt.candidate_hash) {
    if (current.titleFromHeading !== true || typeof current.value.title !== 'string' || headingTitle(body) !== current.value.title) return false
    previousValue.title = headingTitle(original)
    if (previousValue.title === null || digest(canonical(previousValue)) !== receipt.candidate_hash) return false
  }

  // A corrupt offset could point into example code or an already closed thread.
  // Authenticate the offsets against the exact source recovered from the receipt.
  const expected = openCommentEnds(original)
  return expected.length === ends.length && expected.every((end, i) => end === ends[i])
}

function matchesReviewedCandidate (current, original, originalHash, historicalRoles) {
  if (typeof original?.body !== 'string') return false
  if (digest(canonical(original)) !== originalHash) return false
  current = candidateForPolicy(current, original.policy, historicalRoles)
  if (!current) return false
  if (current.hash === originalHash) return true
  return matchesApproval(current, { candidate_hash: originalHash, policy_hash: original.policy, open_comment_ends: openCommentEnds(original.body) })
}

module.exports = { headingTitle, openCommentEnds, matchesApproval, matchesReviewedCandidate }
