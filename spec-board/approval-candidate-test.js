'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { candidate } = require('./publication-candidate')
const { headingTitle, openCommentEnds, matchesApproval, matchesReviewedCandidate } = require('./approval-candidate')

const marker = '{>>%%resolved%%<<}'
const root = '{>>@reviewer: Check the wording<<}'
const reply = '{>>@author: Which word?<<}'
const spec = { id: 'one', title: 'Review', namespace: 'team/specs', permission: 'editable',
  roles: { approvers: ['1'], authors: ['2'] } }
const current = (body, fields) => candidate({ ...spec, ...fields }, body)
const receiptFor = original => ({ candidate_hash: original.hash, policy_hash: original.policy,
  open_comment_ends: openCommentEnds(original.value.body) })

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
