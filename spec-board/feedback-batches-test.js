const test = require('node:test')
const assert = require('node:assert/strict')
const { batchContext, batchStep, nextBatchReservation, planBatches, screenFeedback } = require('./feedback-batches')
const { containsFinalQuote } = require('./feedback')
const { jsonRequest } = require('./model-output')

const bot = { name: 'reviewer' }
const targets = [{ id: 'lease', title: 'Lease', namespace: 'team/specs', editorHash: 'editor',
  canonical: { commit: 'commit', blob: 'blob', hash: 'hash', path: 'lease.md', body: '## Renewal\nA lease can be renewed.' } }]
const groups = [{ id: 'review:1', entries: [{ id: 'review:1', body: 'Check lease expiry.' }] },
  { id: 'discussion:2', entries: [{ id: 'discussion:2', body: 'Exempt emergency leases.' }] }]
const file = name => ({ path: name, patch: '@@ -0,0 +1,2 @@\n+' + name + '\n+' + 'x'.repeat(85000) })
const source = { repo: 'team/code', number: 3, mergedAt: '2026-12-08', headSha: 'head', mergeSha: 'merge', hash: 'source',
  links: [{ ns: 'team/specs', n: 2 }], groups, files: [file('exception'), file('normal')] }
const context = batchContext(source, targets)
const questions = { claims: groups.map(g => ({ sourceId: g.entries[0].id, quote: g.entries[0].body, question: g.entries[0].body })) }
const irrelevant = id => ({ claimId: id, status: 'irrelevant', path: '', quote: '', reason: '' })
const report = (status, path) => ({ observations: [
  status === 'irrelevant' ? irrelevant('c1') : { claimId: 'c1', status, path, quote: path, reason: 'Check this branch.' },
  irrelevant('c2')
] })
const proposal = { claimId: 'c1', groupId: 'review:1', targetNote: 'lease', anchor: 'lease#Renewal',
  quote: 'A lease can be renewed.', amendment: 'Check expiry before renewal.', rationale: 'The review identified a missing condition.',
  sources: [{ id: 'review:1', quote: 'Check lease expiry.' }], finalEvidence: { path: 'normal', quote: 'normal' } }
async function step (state, response) {
  let checks = 0
  const model = async (b, system, user, name, schema, tokens, { beforeDispatch, responseSchema }) => {
    await beforeDispatch()
    assert.equal(b.budgetKey, 'team/code#3')
    assert.equal(name, 'spec_amendments')
    assert.deepEqual(b.contextIds, ['lease'])
    assert.ok(user.length <= 160000)
    assert.ok(JSON.parse(user).groups[1].entries[0].body.includes('Exempt'))
    assert.equal(JSON.parse(user).targets[0].body, targets[0].canonical.body)
    return jsonRequest(b, system, user, name, schema, tokens, { responseSchema }).validate(response)
  }
  const result = await batchStep(model, bot, source, targets, context, state, () => { checks++ })
  assert.equal(checks, 1)
  return result
}

test('claims select real entries, including thread replies, with group membership derived from evidence', async () => {
  const evidence = { ...source, groups: [{ id: 'thread:123', entries: [
    { id: 'inline:123', body: 'Keep the journal.' },
    { id: 'inline:456', body: 'Check a renewed lease.\r\nPreserve  **both** copies.', replyTo: 'inline:123' }
  ] }, groups[1]] }
  const ctx = batchContext(evidence, targets)
  const state = { phase: 'claims' }
  const reply = { sourceId: 'inline:456', quote: 'Preserve  **both** copies.', question: 'Does renewal preserve both copies?' }
  const response = { claims: [reply, questions.claims[1]] }
  for (const response_format of ['json_schema', 'json_object']) {
    const reviewer = { ...bot, response_format }
    const reserved = nextBatchReservation(reviewer, ctx, state)
    const model = async (b, system, user, name, schema, tokens, { responseSchema }) => {
      const request = jsonRequest(b, system, user, name, schema, tokens, { responseSchema })
      assert.equal(reserved, Buffer.byteLength(JSON.stringify(request.payload)) + tokens + 1024)
      assert.deepEqual(schema.properties.claims.items.properties.sourceId.enum, ['inline:123', 'inline:456', 'discussion:2'])
      assert.equal(schema.properties.claims.minItems, 2)
      assert.ok(!schema.properties.claims.items.required.includes('groupId'))
      return request.validate(response)
    }
    const { next } = await batchStep(model, reviewer, evidence, targets, ctx, state)
    assert.deepEqual(next.claims[0], { id: 'c1', groupId: 'thread:123', ...reply })
  }
  for (const [fields, message] of [
    [{ sourceId: undefined }, /unknown discussion entry/],
    [{ sourceId: 'thread:123' }, /unknown discussion entry/],
    [{ sourceId: 'inline:123' }, /does not match the cited entry/],
    [{ quote: 'Preserve **both** copies.' }, /does not match the cited entry/],
    [{ quote: undefined }, /empty or oversized quotation/],
    [{ quote: ' \t' }, /empty or oversized quotation/],
    [{ question: undefined }, /empty or oversized question/],
    [{ question: ' \n' }, /empty or oversized question/]
  ]) {
    const model = async (b, system, user, name, schema, tokens, options) => jsonRequest(b, system, user, name, schema, tokens, options)
      .validate({ claims: [{ ...reply, ...fields }, response.claims[1]] })
    await assert.rejects(batchStep(model, bot, evidence, targets, ctx, state), { code: 'batch-output', message })
  }
})

test('every discussion and batch is accounted for before a final amendment', async () => {
  const start = { phase: 'claims' }
  await assert.rejects(step(start, { claims: questions.claims.slice(1) }), /omitted a review discussion group/)
  const { next: first } = await step(start, questions)
  assert.equal(first.count, 2)
  await assert.rejects(step(first, { observations: [irrelevant('c1')] }), /coverage/)
  await assert.rejects(step(first, report('supported', 'normal')), /outside its patch batch/)
  const { next: second } = await step(first, report('irrelevant', ''))
  assert.equal(second.phase, 'batch')
  assert.equal(second.reports.length, 1)
  const { next: last } = await step(second, report('supported', 'normal'))
  assert.equal(last.phase, 'reconcile')
  const { proposals } = await step(last, { proposals: [proposal] })
  assert.equal(proposals.length, 1)
  assert.equal(proposals[0].sources[0].url, 'https://github.com/team/code/pull/3#pullrequestreview-1')
  await assert.rejects(step(last, { proposals: [{ ...proposal, finalEvidence: { path: 'normal', quote: 'orma' } }] }), /unsupported review claim/)
  await assert.rejects(step(last, { proposals: [{ ...proposal, sources: [{ id: 'review:1', quote: 'Check' }] }] }), /unsupported review claim/)
  await assert.rejects(step({ ...last, reports: last.reports.slice(1) }, { proposals: [] }), /coverage is incomplete/)
})

test('an earlier exception vetoes later support and an unresolved interaction cannot finish empty', async () => {
  const { next: first } = await step({ phase: 'claims' }, questions)
  for (const status of ['opposed', 'unresolved']) {
    const { next: second } = await step(first, report(status, 'exception'))
    const { next: last } = await step(second, report('supported', 'normal'))
    if (status === 'opposed') {
      await assert.rejects(step(last, { proposals: [proposal] }), /opposed or unsupported/)
      assert.deepEqual((await step(last, { proposals: [] })).proposals, [])
    } else await assert.rejects(step(last, { proposals: [] }), { code: 'batch-incomplete' })
  }
})

test('claim and observation budgets grow with coverage and stop at a fixed maximum', async () => {
  const groups = Array.from({ length: 32 }, (_, i) => ({ id: `review:${i + 1}`, entries: [{ id: `review:${i + 1}`, body: 'Review the renewal rule.' }] }))
  const evidence = { ...source, groups }
  const claims = groups.map(g => ({ sourceId: g.id, quote: 'renewal', question: 'Does renewal require action?' }))
  const context = batchContext(evidence, targets)
  let count = 0
  const model = async (bot, system, user, name, schema, tokens) => {
    assert.equal(tokens, 16384)
    count++
    return count === 1 ? { claims } : { observations: claims.map((_, i) => irrelevant(`c${i + 1}`)) }
  }
  const first = await batchStep(model, bot, evidence, targets, context, { phase: 'claims' })
  await batchStep(model, bot, evidence, targets, context, first.next)
  assert.equal(count, 2)
  await assert.rejects(batchStep(async () => ({ claims: [{ ...claims[0], question: 'x'.repeat(241) }] }),
    bot, evidence, targets, context, { phase: 'claims' }), { code: 'batch-output' })
})

test('reconciliation growth stops before another patch batch is dispatched', async () => {
  const groups = Array.from({ length: 8 }, (_, i) => ({ id: `review:${i + 1}`, entries: [{ id: `review:${i + 1}`, body: 'Check renewal.' }] }))
  const files = ['one', 'two', 'three'].map(path => ({ path, patch: '@@ -0,0 +1 @@\n+' + 'x'.repeat(5000) }))
  const evidence = { ...source, body: 'd'.repeat(150000), files, groups }
  const context = batchContext(evidence, targets)
  const claims = groups.map(g => ({ sourceId: g.id, quote: 'renewal', question: 'Check renewal?' }))
  const { next } = await batchStep(async () => ({ claims }), bot, evidence, targets, context, { phase: 'claims' })
  assert.equal(next.count, 3)
  let calls = 0
  const model = async () => {
    calls++
    return { observations: claims.map((_, i) => ({ claimId: `c${i + 1}`, status: 'supported', path: 'one',
      quote: 'x'.repeat(1800), reason: 'Matches the final patch.' })) }
  }
  await assert.rejects(batchStep(model, bot, evidence, targets, context, next), { code: 'batch-incomplete' })
  assert.equal(calls, 1)
})

test('one large hunk splits at original coordinates with enough overlap for a 2000-character final quote', () => {
  const lines = Array.from({ length: 5200 }, (_, i) => `${i} "quoted" \\ 🦋 ${'x'.repeat(30)}`)
  const patch = '@@ -12,1 +12,5200 @@ detail\n-old\n+' + lines.join('\n+')
  const batches = planBatches(context, [], [{ path: 'file', patch }])
  assert.ok(batches.length > 1)
  const covered = new Set()
  for (const files of batches) {
    assert.ok(JSON.stringify({ ...context, claims: [], files }).length <= 160000)
    const fragment = files[0].patch
    const [, start, count] = /^@@ -\d+,\d+ \+(\d+),(\d+) @@ detail/.exec(fragment)
    const text = fragment.split('\n').filter(line => line.startsWith('+')).map(s => s.slice(1))
    assert.deepEqual(text, lines.slice(+start - 12, +start - 12 + +count))
    for (const line of text) covered.add(line)
    if (+start !== 12) {
      const boundary = +start - 12 + 8
      const quote = lines.slice(boundary).join('\n').slice(0, 2000)
      assert.ok(containsFinalQuote(fragment, quote))
      assert.ok(containsFinalQuote(patch, quote))
    }
  }
  const end = Number(batches[0][0].patch.match(/ \+12,(\d+) @@/)[1])
  const quote = lines.slice(end - 15).join('\n').slice(0, 2000)
  assert.ok(!containsFinalQuote(batches[0][0].patch, quote) && containsFinalQuote(batches[1][0].patch, quote))
  assert.equal(covered.size, lines.length)
})

test('whole hunks stay intact when possible and indivisible input fails explicitly', () => {
  const hunks = ['@@ -0,0 +1 @@\n+' + 'a'.repeat(90000), '@@ -4,0 +5 @@\n+' + 'b'.repeat(90000)]
  assert.deepEqual(planBatches(context, [], [{ path: 'f', patch: hunks.join('\n') }]).map(b => b[0].patch), hunks)
  assert.throws(() => planBatches(context, [], [{ path: 'f', patch: '@@ -0,0 +1 @@\n+' + 'a'.repeat(160000) }]), /single diff line/)
  assert.throws(() => planBatches(context, [], [{ path: 'f', patch: '@@ -0,0 +1,2 @@\n+only one' }]), /missing lines/)
  assert.throws(() => batchContext({ ...source, body: 'x'.repeat(160000) }, targets), { code: 'batch-incomplete' })
  const removed = '@@ -1,4001 +1,1 @@\n context\n' + Array.from({ length: 4000 }, () => '-' + 'x'.repeat(55)).join('\n')
  assert.ok(planBatches(context, [], [{ path: 'f', patch: removed }]).length > 1)
  assert.throws(() => planBatches(context, [], Array.from({ length: 33 }, (_, i) => file(String(i)))), /batch limit/)
  const raw = { ...source, groups: [{ entries: [{ body: '\n' + 'ghp_' + 'q'.repeat(36) + '\n' }] }] }
  assert.throws(() => screenFeedback(raw), { code: 'SENSITIVE_CONTENT' })
})
