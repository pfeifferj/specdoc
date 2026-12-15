'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { canonical, digest, candidate, candidateForPolicy, matchesCandidateHash, legacyCandidateVersions, legacyPolicyHash,
  registerFeedbackBotHistory } = require('./publication-candidate')
const { governance } = require('./security-identities')
const { headingTitle, openCommentEnds, matchesApproval, matchesReviewedCandidate } = require('./approval-candidate')

const marker = '{>>%%resolved%%<<}'
const root = '{>>@reviewer: Check the wording<<}'
const reply = '{>>@author: Which word?<<}'
const spec = { id: 'one', title: 'Review', namespace: 'team/specs', permission: 'editable',
  roles: { approvers: ['1'], authors: ['2'] } }
const current = (body, fields) => candidate({ ...spec, ...fields }, body)
const receiptFor = original => ({ candidate_hash: original.hash, policy_hash: original.policy,
  open_comment_ends: openCommentEnds(original.value.body) })

test('a trait approval binds the filename and published fields without moving comment offsets', () => {
  const trait = { slug: 'feature-flags', frontmatter: '---\ndescription: "Flags use the common reader."\nwhen: "Checking flags"\n---\n\n' }
  const body = 'Read the release flag. ' + root
  const fields = { title: trait.slug, trait }
  const reviewed = current(body, fields)
  assert.equal(reviewed.value.kind, 'trait')
  assert.equal(reviewed.value.body, body)
  const receipt = receiptFor(reviewed)
  assert.ok(matchesApproval(current(body + marker, fields), receipt))
  for (const change of [null, { ...trait, slug: 'renamed' },
    { ...trait, frontmatter: trait.frontmatter.replace('Checking', 'Reading') },
    { ...trait, frontmatter: trait.frontmatter.replace('---\n\n', 'existing: aligned\n---\n\n') }]) {
    const changed = current(body + marker, { ...fields, trait: change })
    assert.equal(matchesApproval(changed, receipt), false)
    assert.equal(matchesReviewedCandidate(changed, reviewed.value, reviewed.hash), false)
  }
})

// Reproduce the original format independently of the compatibility reader.
function legacyCandidate (body, roles, fields = {}) {
  const rules = governance(roles)
  const policy = digest(canonical({ format: 1, roles,
    authors: rules.authors.map(entry => entry.subject).sort(), approvers: rules.approvers.map(entry => entry.subject).sort() }))
  const value = { ...current(body, { ...fields, roles }).value, policy }
  return { value, policy, hash: digest(canonical(value)) }
}

test('changing the configured feedback bot preserves new votes and the original bot-absent format', () => {
  const body = '# Review'
  const original = legacyCandidate(body, spec.roles)
  const disabled = legacyCandidate(body, { ...spec.roles, 'feedback-bot': null })
  for (const roles of [spec.roles, { ...spec.roles, 'feedback-bot': 'one' }, { ...spec.roles, 'feedback-bot': 'two' },
    { ...spec.roles, 'feedback-bot': null }]) {
    const next = current(body, { roles: Object.freeze({ ...roles }) })
    assert.equal(next.hash, original.hash)
    assert.equal(next.policy, original.policy)
    assert.equal(legacyPolicyHash(roles), legacyCandidate(body, roles).policy)
    assert.ok(matchesApproval(next, receiptFor(original)))
    assert.ok(matchesApproval(next, receiptFor(disabled)))
    assert.ok(matchesApproval(next, receiptFor(legacyCandidate(body, roles))))
  }
})

test('a legacy vote requires its full policy preimage and the same reviewed note', () => {
  const body = '# Review'
  const roles = { approvers: ['1', '3'], authors: ['2'], 'approvals-required': 1, 'auto-merge': false,
    'specs-dir': 'specs', extra: { 'feedback-bot': 'keep' }, 'feedback-bot': 'former' }
  const replacement = { ...roles, 'feedback-bot': 'active' }
  const original = legacyCandidate(body, roles)
  const receipt = receiptFor(original)
  const unregistered = current(body, { roles: replacement })
  assert.equal(candidateForPolicy(unregistered, original.policy), null)
  assert.equal(matchesReviewedCandidate(unregistered, original.value, original.hash, replacement), false)
  assert.ok(matchesReviewedCandidate(unregistered, original.value, original.hash, roles))
  const history = ['former', 'former', 'active']
  registerFeedbackBotHistory(replacement, history)
  const active = current(body, { roles: replacement })
  const saved = JSON.stringify(active)
  assert.deepEqual(candidateForPolicy(active, original.policy).value, original.value)
  assert.equal(JSON.stringify(active), saved)
  assert.ok(matchesApproval(active, receipt))
  assert.equal(matchesApproval(active, { ...receipt, candidate_hash: active.hash }), false)
  const injected = { ...JSON.parse(saved), roles, hashes: [original.policy] }
  assert.equal(candidateForPolicy(injected, original.policy, roles), null)

  for (const fields of [{ id: 'another' }, { namespace: 'elsewhere/specs' }, { ownerSubject: '4' }, { title: 'Revised' },
    { permission: 'private' }, { dependsOn: ['sibling'] }]) {
    const other = current(body, { roles: replacement, ...fields })
    assert.equal(matchesApproval(other, receipt), false)
    assert.equal(matchesReviewedCandidate(other, original.value, original.hash, roles), false)
  }
  assert.equal(matchesApproval(current(body + ' edited', { roles: replacement }), receipt), false)
  for (const change of [{ approvers: ['4'] }, { authors: ['5'] }, { 'approvals-required': 2 }, { 'auto-merge': true },
    { 'specs-dir': 'other' }, { extra: { 'feedback-bot': 'changed' } }, { unknown: true }]) {
    const changed = { ...replacement, ...change }
    registerFeedbackBotHistory(changed, history)
    const next = current(body, { roles: changed })
    assert.equal(candidateForPolicy(next, original.policy, roles), null)
    assert.equal(matchesApproval(next, receipt), false)
  }
  replacement['approvals-required'] = 2
  assert.equal(matchesApproval(current(body, { roles: replacement }), receipt), false)
})

test('a bot change and resolved H1 comment preserve the original approval only with exact resolution proof', () => {
  const body = '# Review ' + root
  const roles = { ...spec.roles, 'feedback-bot': 'old' }
  const original = legacyCandidate(body, roles, { title: headingTitle(body) })
  const receipt = receiptFor(original)
  const active = { ...spec.roles, 'feedback-bot': 'new' }
  const closing = (text, fields = {}) => current(text, { roles: active, title: headingTitle(text), titleFromHeading: true, ...fields })
  const closed = body + marker
  assert.ok(matchesReviewedCandidate(closing(closed), original.value, original.hash, roles))
  registerFeedbackBotHistory(active, ['old'])
  assert.ok(matchesApproval(closing(closed), receipt))
  assert.equal(matchesApproval(closing(closed), { ...receipt, open_comment_ends: [] }), false)
  for (const changed of [closing(closed + reply), closing(closed, { titleFromHeading: false }), closing(closed + '\nMore.')]) {
    assert.equal(matchesApproval(changed, receipt), false)
    assert.equal(matchesReviewedCandidate(changed, original.value, original.hash, roles), false)
  }
})

test('a recorded stale notice covers the same edited candidate across bot policy formats', () => {
  const oldRoles = { ...spec.roles, 'feedback-bot': 'former' }
  const receipt = receiptFor(legacyCandidate('Approved text', oldRoles))
  const edited = 'Edited text ' + root
  const notified = legacyCandidate(edited, oldRoles).hash
  const roles = { ...spec.roles, 'feedback-bot': 'active' }
  assert.equal(matchesCandidateHash(current(edited, { roles }), notified), false)
  registerFeedbackBotHistory(roles, ['former'])
  const next = current(edited, { roles })
  const historical = legacyCandidate(edited, oldRoles)
  assert.ok([...legacyCandidateVersions(next)].some(pair => pair.hash === historical.hash && pair.policy === historical.policy))
  assert.deepEqual([...legacyCandidateVersions(JSON.parse(JSON.stringify(next)))], [])
  assert.ok(matchesCandidateHash(next, notified))
  assert.ok(matchesCandidateHash(next, next.hash))
  assert.equal(matchesCandidateHash(next, null), false)
  assert.equal(matchesCandidateHash(next, receipt.candidate_hash), false)
  assert.equal(matchesCandidateHash(JSON.parse(JSON.stringify(next)), notified), false)
  assert.equal(matchesApproval(next, { ...receipt, notified_hash: notified }), false)
  const changedPolicy = { ...roles, authors: ['3'] }
  registerFeedbackBotHistory(changedPolicy, ['former'])
  for (const other of [current(edited + '!', { roles }), current(edited + marker, { roles }),
    current(edited, { roles, ownerSubject: '5' }), current(edited, { roles: changedPolicy })]) {
    assert.equal(matchesCandidateHash(other, notified), false)
  }
})

test('derived titles use the text of the first rendered H1, as in the editor', () => {
  for (const [body, title] of [
    ['# [**Heading**](https://example.com) ' + root, 'Heading ' + root],
    ['Term &amp; use ' + root + '\n===========', 'Term & use ' + root],
    ['> # Child ' + root, 'Child ' + root],
    ['# ![image-alt](https://example.com) ' + root, root],
    ['# Already `' + marker + '` ' + root, 'Already ' + marker + ' ' + root],
    ['Line one\nLine two ' + root + '\n===========\n\n# Later', 'Untitled'],
    ['```\n# Example\n```\n\n## Section', 'Untitled']
  ]) assert.equal(headingTitle(body), title)
})

test('only a proven change to a derived H1 title can follow a marker-only resolution', () => {
  const body = '# **Heading** `' + marker + '` ' + root + '\n\nBody.'
  const before = 'Heading ' + marker + ' ' + root
  const original = current(body, { title: before })
  const receipt = receiptFor(original)
  assert.equal(receipt.open_comment_ends.length, 1)
  const closed = body.replace(root, root + marker)
  const after = before + marker
  const derived = (body, title, fields = {}) => current(body, { title, titleFromHeading: true, ...fields })
  assert.equal(derived(body, before).hash, original.hash)
  assert.equal(matchesApproval(derived(closed, after), receipt), true)
  assert.equal(matchesReviewedCandidate(derived(closed, after), original.value, original.hash), true)
  for (const changed of [current(closed, { title: after }), derived(closed, 'Renamed'),
    derived(closed + ' New text.', after), derived(closed, after, { namespace: 'another/project' })]) {
    assert.equal(matchesApproval(changed, receipt), false)
    assert.equal(matchesReviewedCandidate(changed, original.value, original.hash), false)
  }
  assert.equal(matchesApproval(derived(closed, after), { ...receipt, open_comment_ends: null }), false)
})

test('any subset of the original open threads can close, including duplicate roots and reopened threads', () => {
  const parts = [root, root, root + marker + reply, root + marker, '{>>@author: %%resolved%%<<}']
  const body = parts.join(' 🐈\r\n')
  const original = current(body)
  const receipt = receiptFor(original)
  assert.deepEqual(receipt.open_comment_ends, parts.flatMap((part, i) => i === 3 ? [] : [parts.slice(0, i + 1).join(' 🐈\r\n').length]))
  for (let mask = 0; mask < 32; mask++) {
    if (mask & (1 << 3)) continue
    const changed = current(parts.map((part, i) => part + (mask & (1 << i) ? marker : '')).join(' 🐈\r\n'))
    assert.ok(matchesApproval(changed, receipt))
    assert.ok(matchesReviewedCandidate(changed, original.value, original.hash))
  }
})

test('reopens, replies, other review markup, prose, semantic metadata and policy still invalidate votes', () => {
  const body = [root + reply, root + marker, '{~~one~>two~~}', 'Must listen.'].join('\n')
  const original = current(body)
  const receipt = receiptFor(original)
  const closed = body.replace(reply, reply + marker)
  for (const next of [
    current(closed.replace(reply, '')),
    current(closed.replace(reply, '{>>@author: Agreed<<}')),
    current(closed.replace(reply + marker, reply + marker + reply)),
    current(closed + '\n' + root + marker),
    current(closed.replace(root + marker, root)),
    current(closed.replace('Must', 'May')),
    current(closed.replace('{~~one~>two~~}', 'two')),
    current(closed, { title: 'New title' }),
    current(closed, { namespace: 'elsewhere/specs' }),
    current(closed, { permission: 'private' }),
    current(closed, { roles: { approvers: ['3'], authors: ['2'] } })
  ]) {
    assert.equal(matchesApproval(next, receipt), false)
    assert.equal(matchesReviewedCandidate(next, original.value, original.hash), false)
  }
})

test('only the exact marker at the end of a rendered, open thread can be ignored', () => {
  const code = '`' + root + '`'
  const fence = '```\n' + root + '\n```'
  const suggestion = '{++nested ' + root + '++}'
  const escaped = '\\' + root
  const header = '---\ntags: [spec]\nexample: "' + root + '"\n---\n'
  const thread = root + reply
  const body = [header, code, fence, suggestion, escaped, thread, marker].join('\n')
  const original = current(body)
  const receipt = receiptFor(original)
  assert.deepEqual(receipt.open_comment_ends, [body.indexOf(thread) + thread.length])
  for (const changed of [
    body + marker,
    body.replace(reply, marker + reply),
    body.replace(thread, thread + marker + marker),
    body.replace(thread, thread + '{>> %%resolved%% <<}'),
    body.replace(thread, thread + ' ' + marker),
    ...[code, fence, suggestion, escaped, header].map(part => body.replace(part, part.replace(root, root + marker)))
  ]) assert.equal(matchesApproval(current(changed), receipt), false)
})

test('missing or corrupt proof gives no exception to exact candidate matching', () => {
  const body = root + '\n' + root + '\nPlain text'
  const original = current(body)
  const receipt = receiptFor(original)
  const closed = current(body.replace(root, root + marker))
  const [a, b] = receipt.open_comment_ends
  for (const proof of [undefined, null, '', [], [a], [a, a], [b, a], [0, b], [a, b + 100],
    [a, -1], [a, 1.1], [a, null], [String(a), b], [a, b + 1]]) {
    assert.equal(matchesApproval(closed, { ...receipt, open_comment_ends: proof }), false)
  }
  assert.ok(matchesApproval(original, { ...receipt, open_comment_ends: null }))
  const badProof = { ...receipt, open_comment_ends: [body.length] }
  assert.equal(matchesApproval(current(body + marker), badProof), false)
  assert.equal(matchesApproval(closed, { ...receipt, candidate_hash: null }), false)
  assert.equal(matchesApproval(closed, { ...receipt, policy_hash: null }), false)
  assert.equal(matchesReviewedCandidate(closed, { ...original.value, title: 'Forged' }, original.hash), false)
  assert.equal(matchesReviewedCandidate(original, null, original.hash), false)
})
