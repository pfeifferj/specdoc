'use strict'

const crypto = require('crypto')
const { governance } = require('./security-identities')
const { traitPath } = require('./trait')

const digest = value => crypto.createHash('sha256').update(value).digest('hex')
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
const canonical = value => JSON.stringify(stable(value))
const sortedRefs = refs => (refs || []).map(stable).sort((a, b) => canonical(a).localeCompare(canonical(b)))
const publicPermission = permission => ['freely', 'editable', 'locked'].includes(permission)

function hashRoles (roles, policy) {
  return digest(canonical({ format: 1, roles, approvers: policy.approvers.map(p => p.subject).sort(), authors: policy.authors.map(p => p.subject).sort() }))
}

// Old receipts include the feedback bot in the policy digest. Rebuild possible
// digests from protected roles, keeping every other field bound to its value.
const rolePolicies = new WeakMap()
const candidatePolicies = new WeakMap()

function policyEvidence (roles, botNames = []) {
  const rules = governance(roles)
  if (!rules) return null
  const reviewed = { ...roles }
  delete reviewed['feedback-bot']
  const policy = hashRoles(reviewed, rules)
  const prior = Object.hasOwn(roles, 'feedback-bot') ? hashRoles(roles, rules) : policy
  const hashes = new Set([prior])
  // An empty YAML value represented a disabled bot as an explicit null.
  for (const name of new Set([null, ...botNames])) {
    if ((typeof name === 'string' || name === null) && name !== roles['feedback-bot']) {
      hashes.add(hashRoles({ ...reviewed, 'feedback-bot': name }, rules))
    }
  }
  return { policy, prior, hashes }
}

function registerFeedbackBotHistory (roles, botNames) {
  const evidence = policyEvidence(roles, botNames)
  if (evidence) rolePolicies.set(roles, { snapshot: JSON.stringify(roles), evidence })
  return roles
}

function currentPolicy (roles) {
  const registered = rolePolicies.get(roles)
  if (registered && registered.snapshot === JSON.stringify(roles)) return registered.evidence
  return policyEvidence(roles)
}

function policyHash (roles) {
  return currentPolicy(roles)?.policy || null
}

function legacyPolicyHash (roles) {
  return currentPolicy(roles)?.prior || null
}

function candidate (spec, rawBody) {
  const evidence = currentPolicy(spec.roles)
  const policy = evidence?.policy || null
  const value = { format: 1, noteId: spec.id, namespace: spec.namespace, title: spec.title,
    owner: spec.ownerSubject || null, area: spec.category || '', kind: spec.topLevel ? 'top-level' : '',
    dependsOn: sortedRefs(spec.dependsOn), supersedes: spec.supersedes || null,
    public: publicPermission(spec.permission), policy, body: rawBody }
  // Keep comment offsets relative to the stripped body. A vote also covers
  // every field of the exported trait, including an otherwise empty body.
  if (spec.trait) {
    value.kind = 'trait'
    value.trait = { slug: spec.trait.slug, frontmatter: spec.trait.frontmatter }
  }
  const result = { hash: digest(canonical(value)), policy, value, titleFromHeading: spec.titleFromHeading === true }
  if (evidence) candidatePolicies.set(result, evidence)
  return result
}

function verifiedCandidatePolicy (current) {
  const evidence = candidatePolicies.get(current)
  if (!evidence || evidence.policy !== current.policy || current.value?.policy !== current.policy) return null
  return digest(canonical(current.value)) === current.hash ? evidence : null
}

function withCandidatePolicy (current, policy) {
  const value = { ...current.value, policy }
  return { ...current, policy, value, hash: digest(canonical(value)) }
}

function candidateForPolicy (current, priorHash, historicalRoles) {
  if (!current?.hash || !current.policy || !priorHash) return null
  if (current.policy === priorHash) return current
  const evidence = verifiedCandidatePolicy(current)
  if (!evidence) return null
  if (!evidence.hashes.has(priorHash)) {
    // An immutable publication may carry its original roles even after a bot
    // was deleted. Authenticate the complete legacy preimage and its policy.
    const frozen = policyEvidence(historicalRoles)
    if (!frozen || frozen.prior !== priorHash || frozen.policy !== current.policy) return null
  }
  return withCandidatePolicy(current, priorHash)
}

// Delivery markers commit to a candidate or its policy and hash together.
// Rebuild only exact versions of the current value for those comparisons.
function * legacyCandidateVersions (current) {
  const evidence = verifiedCandidatePolicy(current)
  if (!evidence) return
  for (const policy of evidence.hashes) {
    if (policy !== current.policy) yield { policy, hash: withCandidatePolicy(current, policy).hash }
  }
}

function matchesCandidateHash (current, hash) {
  if (!hash || !current?.hash) return false
  if (current.hash === hash) return true
  for (const version of legacyCandidateVersions(current)) {
    if (version.hash === hash) return true
  }
  return false
}

function publicationDocument (body, metadata) {
  const marker = 'specdoc-publication:' + Buffer.from(canonical(metadata)).toString('base64url')
  if (metadata.trait === undefined) return `<!-- ${marker} -->\n\n${body}`
  // A trait must start with YAML and can have no Markdown body at all.
  const end = body.indexOf('\n---\n')
  if (!traitPath(metadata.trait) || !body.startsWith('---\n') || end < 4) throw new Error('Invalid trait publication')
  return body.slice(0, end) + '\n# ' + marker + body.slice(end)
}

function parsePublication (text) {
  if (typeof text !== 'string') return null
  const yaml = text.startsWith('---\n')
  const match = yaml ? /^# specdoc-publication:([A-Za-z0-9_-]{1,32768})\n(?=---\n)/m.exec(text)
    : /^<!-- specdoc-publication:([A-Za-z0-9_-]{1,32768}) -->\n\n/.exec(text)
  if (!match) return null
  try {
    const meta = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'))
    const body = text.slice(0, match.index) + text.slice(match.index + match[0].length)
    if (meta.format !== 1 || typeof meta.noteId !== 'string' || typeof meta.namespace !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(meta.submission || '') || !/^[0-9a-f]{64}$/.test(meta.candidate || '') ||
        !/^[0-9a-f]{64}$/.test(meta.bodyHash || '') || digest(body) !== meta.bodyHash) return null
    // A YAML marker belongs only at the end of the first trait header.
    if (yaml !== Object.hasOwn(meta, 'trait') || (yaml && publicationDocument(body, meta) !== text)) return null
    return { meta, body }
  } catch { return null }
}

const publicationMetadata = text => parsePublication(text)?.meta || null
const stripPublicationMetadata = text => parsePublication(text)?.body ?? text

function receiptMatches (receipt, intent, namespace, noteId) {
  const meta = receipt && publicationMetadata(receipt.body)
  return !!(meta && intent && !intent.redacted_at && receipt.state === 'merged' && receipt.commit && meta.submission === intent.id &&
    intent.path && intent.pr_number && intent.base_branch && receipt.path === intent.path &&
    (!meta.trait || intent.path === traitPath(meta.trait)) &&
    receipt.number === intent.pr_number && receipt.base === intent.base_branch && receipt.namespace === namespace &&
    meta.noteId === noteId && meta.namespace === namespace && intent.note_id === noteId && intent.namespace === namespace &&
    meta.candidate === intent.candidate_hash && digest(receipt.body) === intent.document_hash &&
    canonical(meta.relations) === canonical(intent.relations))
}

module.exports = { canonical, digest, candidate, policyHash, legacyPolicyHash, candidateForPolicy, matchesCandidateHash,
  legacyCandidateVersions, registerFeedbackBotHistory, publicPermission, publicationDocument, publicationMetadata, stripPublicationMetadata, receiptMatches }
